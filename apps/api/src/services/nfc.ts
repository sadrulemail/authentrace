import { buildDigitalLink, type NfcStatus } from '@authentrace/core';
import type { Database, Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { MAX_READ_COUNTER, NFC_UID_PATTERN, verifySunMessage } from '../lib/sdm.js';
import type { AuditLog } from './audit.js';
import { assertCanWrite, iso, isoOrNull } from './util.js';

/** Placeholders the tag overwrites on every tap (AN12196 SDM mirroring). */
const PICC_PLACEHOLDER = '0'.repeat(32);
const CMAC_PLACEHOLDER = '0'.repeat(16);

/**
 * The same phone opening the same tap again soon after (a reload, the back button) is not a
 * copied link: the counter it shows is the one it just got.
 */
const REOPEN_WINDOW_MS = 30 * 60_000;

export interface NfcTagView {
  serial: string;
  uid: string;
  /** Highest tap counter accepted so far; null before the first tap. */
  lastCounter: number | null;
  lastTapAt: string | null;
  pairedAt: string;
}

/** What an NFC encoding station needs to program one tag. */
export interface NfcEncodingRow {
  serial: string;
  uid: string;
  /** The NDEF URL to write, with zero placeholders where the tag mirrors its tap code. */
  url: string;
  /** Position in `url` of the 32-character encrypted PICC data (SDM PICCDataOffset). */
  piccDataOffset: number;
  /** Position in `url` of the 16-character MAC (SDMMACOffset and SDMMACInputOffset). */
  cmacOffset: number;
  /** AES-128 keys, hex: write them to the tag as its SDM meta read and file read keys. */
  metaReadKey: string;
  fileReadKey: string;
}

export interface NfcCheck {
  status: NfcStatus;
  counter: number | null;
}

interface LotOwner {
  id: string;
  lot: string;
  gtin: string;
  manufacturer_id: string;
}

/**
 * Secure NFC tags (NXP NTAG 424 DNA) as a second carrier next to the printed QR code. A tag
 * answers every tap with a fresh one-time code (a SUN message): the platform accepts each tap
 * counter once, so a copied link or a cloned tag replaying an old tap is caught, and nobody
 * without the tag's keys can produce a new code.
 *
 * Keys are derived from the platform key, never stored: one meta read key per manufacturer and
 * one file read key per tag UID.
 */
export class NfcService {
  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly audit: AuditLog,
    private readonly options: { publicVerifyUrl: string },
  ) {}

  /** Pairs tags with units of a lot (or replaces a unit's tag, which starts its counter again). */
  async pair(
    actor: Actor,
    lotId: string,
    tags: ReadonlyArray<{ serial: string; uid: string }>,
    ip?: string,
  ): Promise<{ paired: number; tags: NfcTagView[] }> {
    const lot = await this.ownLot(actor, lotId);
    assertCanWrite(actor);
    const wanted = tags.map((tag) => ({
      serial: tag.serial,
      uid: tag.uid.replace(/[\s:-]/g, '').toUpperCase(),
    }));
    const badUid = wanted.find((tag) => !NFC_UID_PATTERN.test(tag.uid));
    if (badUid) {
      throw unprocessable(`"${badUid.uid}" is not an NTAG 424 DNA UID: it has 7 bytes (14 hex digits).`);
    }
    const repeated = (key: 'serial' | 'uid') =>
      wanted.find((tag, index) => wanted.findIndex((other) => other[key] === tag[key]) !== index);
    const twiceSerial = repeated('serial');
    if (twiceSerial) throw unprocessable(`Unit ${twiceSerial.serial} is listed twice.`);
    const twiceUid = repeated('uid');
    if (twiceUid) throw unprocessable(`Tag ${twiceUid.uid} is listed twice.`);

    await this.db.transaction(async (tx) => {
      const { rows: items } = await tx.query<{ id: string; serial: string; status: string }>(
        'SELECT id, serial, status FROM items WHERE batch_id = $1 AND serial = ANY($2::text[])',
        [lot.id, wanted.map((tag) => tag.serial)],
      );
      const bySerial = new Map(items.map((item) => [item.serial, item]));
      const missing = wanted.filter((tag) => !bySerial.has(tag.serial)).map((tag) => tag.serial);
      if (missing.length) {
        throw unprocessable(`${missing.length} serial numbers are not units of lot ${lot.lot}.`, {
          serials: missing.slice(0, 50),
        });
      }
      const retired = items.filter((item) => item.status === 'decommissioned').map((item) => item.serial);
      if (retired.length) {
        throw unprocessable('Units taken out of circulation cannot get a tag.', {
          serials: retired.slice(0, 50),
        });
      }
      // A tag sits on one unit: one already on a different unit than the one named is refused.
      const { rows: existing } = await tx.query<{ uid: string; item_id: string }>(
        'SELECT uid, item_id FROM nfc_tags WHERE uid = ANY($1::text[])',
        [wanted.map((tag) => tag.uid)],
      );
      const target = new Map(wanted.map((tag) => [tag.uid, bySerial.get(tag.serial)!.id]));
      const elsewhere = existing.filter((row) => target.get(row.uid) !== row.item_id).map((row) => row.uid);
      if (elsewhere.length) {
        throw conflict(`Tag ${elsewhere.slice(0, 5).join(', ')} is already paired with another unit.`);
      }
      await tx.query(
        `INSERT INTO nfc_tags (item_id, uid, paired_by)
         SELECT i.id, t.uid, $3 FROM unnest($1::text[], $2::text[]) AS t(serial, uid)
         JOIN items i ON i.batch_id = $4 AND i.serial = t.serial
         ON CONFLICT (item_id) DO UPDATE SET uid = EXCLUDED.uid, read_counter = -1, last_tap_at = NULL,
           last_tap_device_hash = NULL, paired_by = EXCLUDED.paired_by, paired_at = now()`,
        [wanted.map((tag) => tag.serial), wanted.map((tag) => tag.uid), actor.userId, lot.id],
      );
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'nfc_tags_paired',
          details: { lotId: lot.id, lot: lot.lot, gtin: lot.gtin, tags: wanted.length },
          ip,
        },
        tx,
      );
    });
    return { paired: wanted.length, tags: await this.list(actor, lotId) };
  }

  async list(actor: Actor, lotId: string): Promise<NfcTagView[]> {
    const lot = await this.visibleLot(actor, lotId);
    const { rows } = await this.db.query<{
      serial: string;
      uid: string;
      read_counter: number;
      last_tap_at: Date | null;
      paired_at: Date;
    }>(
      `SELECT i.serial, t.uid, t.read_counter, t.last_tap_at, t.paired_at
       FROM nfc_tags t JOIN items i ON i.id = t.item_id WHERE i.batch_id = $1 ORDER BY i.serial`,
      [lot.id],
    );
    return rows.map((row) => ({
      serial: row.serial,
      uid: row.uid,
      lastCounter: row.read_counter < 0 ? null : row.read_counter,
      lastTapAt: isoOrNull(row.last_tap_at),
      pairedAt: iso(row.paired_at),
    }));
  }

  /**
   * The encoding file for the lot's paired tags: URL template, mirror offsets and keys. It holds
   * secret keys, so only the manufacturer's administrators and operators get it, and every
   * download is in the security log.
   */
  async encoding(actor: Actor, lotId: string, ip?: string): Promise<NfcEncodingRow[]> {
    const lot = await this.ownLot(actor, lotId);
    assertCanWrite(actor);
    const { rows } = await this.db.query<{ serial: string; uid: string; signature: string }>(
      `SELECT i.serial, t.uid, i.signature FROM nfc_tags t JOIN items i ON i.id = t.item_id
       WHERE i.batch_id = $1 ORDER BY i.serial`,
      [lot.id],
    );
    await this.audit.record({
      orgId: actor.orgId,
      userId: actor.userId,
      action: 'nfc_keys_exported',
      details: { lotId: lot.id, lot: lot.lot, gtin: lot.gtin, tags: rows.length },
      ip,
    });
    return rows.map((row) => {
      const base = buildDigitalLink(
        this.options.publicVerifyUrl,
        { gtin: lot.gtin, lot: lot.lot, serial: row.serial },
        row.signature,
      );
      const url = `${base}&picc_data=${PICC_PLACEHOLDER}&cmac=${CMAC_PLACEHOLDER}`;
      const keys = this.vault.nfcKeys(lot.manufacturer_id, row.uid);
      return {
        serial: row.serial,
        uid: row.uid,
        url,
        piccDataOffset: url.indexOf('&picc_data=') + '&picc_data='.length,
        cmacOffset: url.indexOf('&cmac=') + '&cmac='.length,
        metaReadKey: keys.metaReadKey.toString('hex').toUpperCase(),
        fileReadKey: keys.fileReadKey.toString('hex').toUpperCase(),
      };
    });
  }

  /**
   * Checks a tap code for a unit and, when it is new, accepts its counter. Run for every
   * verification that carries one; `manufacturerId` owns the keys.
   */
  async check(
    item: { id: string; manufacturerId: string },
    tap: { picc: string; cmac: string },
    deviceHash: string,
    now: Date,
  ): Promise<NfcCheck> {
    const { rows } = await this.db.query<{
      uid: string;
      read_counter: number;
      last_tap_at: Date | null;
      last_tap_device_hash: string | null;
    }>('SELECT uid, read_counter, last_tap_at, last_tap_device_hash FROM nfc_tags WHERE item_id = $1', [
      item.id,
    ]);
    const tag = rows[0];
    if (!tag) return { status: 'not_paired', counter: null };

    const keys = this.vault.nfcKeys(item.manufacturerId, tag.uid);
    const reading = verifySunMessage(tap.picc, tap.cmac, keys.metaReadKey, (uid) =>
      uid === tag.uid ? keys.fileReadKey : null,
    );
    if (!reading || reading.counter > MAX_READ_COUNTER) return { status: 'invalid', counter: null };

    const { rows: accepted } = await this.db.query(
      `UPDATE nfc_tags SET read_counter = $2, last_tap_at = $3, last_tap_device_hash = $4
       WHERE item_id = $1 AND read_counter < $2 RETURNING item_id`,
      [item.id, reading.counter, now, deviceHash],
    );
    if (accepted.length > 0) return { status: 'verified', counter: reading.counter };

    const reopened =
      reading.counter === tag.read_counter &&
      tag.last_tap_device_hash === deviceHash &&
      tag.last_tap_at !== null &&
      now.getTime() - tag.last_tap_at.getTime() < REOPEN_WINDOW_MS;
    return { status: reopened ? 'verified' : 'replayed', counter: reading.counter };
  }

  /** Whether the unit has a tag, for the portal's unit view (keys are never part of it). */
  async forItem(db: Queryable, itemId: string): Promise<Omit<NfcTagView, 'serial'> | null> {
    const { rows } = await db.query<{
      uid: string;
      read_counter: number;
      last_tap_at: Date | null;
      paired_at: Date;
    }>('SELECT uid, read_counter, last_tap_at, paired_at FROM nfc_tags WHERE item_id = $1', [itemId]);
    const row = rows[0];
    if (!row) return null;
    return {
      uid: row.uid,
      lastCounter: row.read_counter < 0 ? null : row.read_counter,
      lastTapAt: isoOrNull(row.last_tap_at),
      pairedAt: iso(row.paired_at),
    };
  }

  private async lot(lotId: string): Promise<LotOwner> {
    const { rows } = await this.db.query<LotOwner>(
      `SELECT b.id, b.lot, p.gtin, p.org_id AS manufacturer_id
       FROM batches b JOIN products p ON p.id = b.product_id WHERE b.id = $1`,
      [lotId],
    );
    if (!rows[0]) throw notFound('Lot');
    return rows[0];
  }

  /** Tags go on at the factory: only the lot's manufacturer pairs them and holds their keys. */
  private async ownLot(actor: Actor, lotId: string): Promise<LotOwner> {
    const lot = await this.lot(lotId);
    if (lot.manufacturer_id !== actor.orgId) {
      if (actor.orgType === 'manufacturer') throw notFound('Lot');
      throw forbidden('Only the manufacturer pairs NFC tags with its units.');
    }
    return lot;
  }

  private async visibleLot(actor: Actor, lotId: string): Promise<LotOwner> {
    const lot = await this.lot(lotId);
    const oversight = actor.orgType === 'platform' || actor.orgType === 'regulator';
    if (!oversight && lot.manufacturer_id !== actor.orgId) throw notFound('Lot');
    return lot;
  }
}
