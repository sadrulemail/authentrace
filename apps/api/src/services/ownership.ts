import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Database, Queryable } from '../db/client.js';
import { normalizeCode, randomCode, type KeyVault } from '../lib/crypto.js';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import type { EventLedger } from './ledger.js';
import { lockLot } from './lots.js';
import type { OrganizationService, Signer } from './organizations.js';
import { iso, isoOrNull } from './util.js';

/** How long a transfer code stays valid. */
const TRANSFER_DAYS = 7;
/** Wrong transfer codes tried before the pending transfer is cancelled. */
const MAX_TRANSFER_FAILURES = 5;

export interface UnitCode {
  gtin: string;
  lot: string;
  serial: string;
}

/** What anyone scanning a unit may know about its ownership: never who the owners are. */
export interface OwnershipSummary {
  registered: boolean;
  /** The current owner's number: 1 for the first buyer, 2 for the next, and so on. */
  ownerNo: number | null;
  /** Owners so far, the current one included. */
  owners: number;
  /** When the current owner registered or took over the unit. */
  since: string | null;
  stolen: boolean;
}

/** What the current owner sees. */
export interface OwnerView extends OwnershipSummary {
  transfer: { expiresAt: string } | null;
}

/** Ownership as a scan sees it. */
export interface ScanOwnership extends OwnershipSummary {
  youOwn: boolean;
  /** The scanning phone belonged to an earlier owner of the unit. */
  previousOwnerDevice: boolean;
  /** The pending transfer, shown to the owner only. */
  transfer: { expiresAt: string } | null;
}

interface OwnershipRow {
  id: string;
  owner_no: number;
  token_hash: string;
  device_hash: string;
  started_at: Date;
  ended_at: Date | null;
  stolen_at: Date | null;
  transfer_code_hash: string | null;
  transfer_expires_at: Date | null;
  transfer_failures: number;
}

interface LockedItem {
  id: string;
  serial: string;
  status: string;
  claimed_device_hash: string | null;
  batch_id: string;
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The consumer ownership registry. A buyer registers a sold unit with its scratch-off PIN (proof
 * they hold the pack) and gets a random owner key, kept on their phone; the key, not a name or a
 * phone number, is what makes them the owner. The owner can pass the unit on with a one-time
 * transfer code, report it stolen, or move to a new phone with the key.
 *
 * Every registration and transfer is a ledger event signed by the platform's registry (the
 * platform operator's organisation), so a unit's chain of owners is as tamper-evident and as
 * anchored as its supply chain. Owners appear in it by number only.
 */
export class OwnershipService {
  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly ledger: EventLedger,
    private readonly organizations: OrganizationService,
  ) {}

  /** Registers the first owner of a sold unit. */
  async register(
    code: UnitCode,
    input: { pin?: string | undefined; deviceId: string },
  ): Promise<OwnerView & { ownerKey: string }> {
    const device = this.vault.deviceHash(input.deviceId);
    return this.db.transaction(async (tx) => {
      const item = await this.lockItem(tx, code);
      if (item.status !== 'sold') {
        throw unprocessable(
          item.status === 'decommissioned'
            ? 'This unit was taken out of circulation and cannot be registered.'
            : 'Only a sold unit can be registered. If you bought it, ask the shop to record the sale first.',
        );
      }
      if (await this.current(tx, item.id)) {
        throw conflict('This unit already has a registered owner. Ask them for a transfer code.');
      }
      if (input.pin !== undefined && !this.vault.verifyPin(item.id, input.pin)) {
        throw unprocessable('The PIN does not match this unit.');
      }
      if (item.claimed_device_hash && item.claimed_device_hash !== device) {
        throw conflict("This unit's PIN was first used on another phone. Register it from that phone.");
      }
      if (input.pin === undefined && item.claimed_device_hash !== device) {
        throw unprocessable('Enter the PIN from under the scratch panel to show you hold the unit.');
      }
      if (!item.claimed_device_hash) {
        await tx.query('UPDATE items SET claimed_at = now(), claimed_device_hash = $2 WHERE id = $1', [
          item.id,
          device,
        ]);
      }
      return this.start(tx, item, device, 'owner_registered');
    });
  }

  /** The owner's own view, for their phone. */
  async status(code: UnitCode, ownerKey: string): Promise<OwnerView> {
    return this.db.transaction(async (tx) => {
      const item = await this.lockItem(tx, code);
      await this.asOwner(tx, item.id, ownerKey);
      return this.ownerView(tx, item.id);
    });
  }

  /** Issues a one-time code the owner gives to the next owner. A new code replaces the last one. */
  async createTransfer(
    code: UnitCode,
    ownerKey: string,
  ): Promise<OwnerView & { transferCode: string; transfer: { expiresAt: string } }> {
    return this.db.transaction(async (tx) => {
      const item = await this.lockItem(tx, code);
      const owner = await this.asOwner(tx, item.id, ownerKey);
      if (owner.stolen_at) {
        throw unprocessable('You reported this unit stolen. Mark it as found before you transfer it.');
      }
      const transferCode = randomCode(10);
      const expiresAt = new Date(Date.now() + TRANSFER_DAYS * 86_400_000);
      await tx.query(
        `UPDATE ownerships SET transfer_code_hash = $2, transfer_expires_at = $3, transfer_failures = 0
         WHERE id = $1`,
        [owner.id, this.transferHash(item.id, transferCode), expiresAt],
      );
      const view = await this.ownerView(tx, item.id);
      return { ...view, transferCode, transfer: { expiresAt: expiresAt.toISOString() } };
    });
  }

  async cancelTransfer(code: UnitCode, ownerKey: string): Promise<OwnerView> {
    return this.db.transaction(async (tx) => {
      const item = await this.lockItem(tx, code);
      const owner = await this.asOwner(tx, item.id, ownerKey);
      await tx.query(
        'UPDATE ownerships SET transfer_code_hash = NULL, transfer_expires_at = NULL WHERE id = $1',
        [owner.id],
      );
      return this.ownerView(tx, item.id);
    });
  }

  /** The next owner takes the unit over with the code: the PIN binding moves to their phone. */
  async accept(
    code: UnitCode,
    input: { transferCode: string; deviceId: string },
  ): Promise<OwnerView & { ownerKey: string }> {
    const device = this.vault.deviceHash(input.deviceId);
    const result = await this.db.transaction(async (tx) => {
      const item = await this.lockItem(tx, code);
      const owner = await this.current(tx, item.id);
      const pending =
        owner?.transfer_code_hash &&
        owner.transfer_expires_at &&
        owner.transfer_expires_at.getTime() > Date.now();
      if (!owner || !pending) {
        throw unprocessable('This unit has no transfer waiting. Ask its owner for a new transfer code.');
      }
      if (!sameHash(owner.transfer_code_hash!, this.transferHash(item.id, input.transferCode))) {
        const failures = owner.transfer_failures + 1;
        const cancel = failures >= MAX_TRANSFER_FAILURES;
        await tx.query(
          `UPDATE ownerships SET transfer_failures = $2,
             transfer_code_hash = CASE WHEN $3 THEN NULL ELSE transfer_code_hash END,
             transfer_expires_at = CASE WHEN $3 THEN NULL ELSE transfer_expires_at END
           WHERE id = $1`,
          [owner.id, failures, cancel],
        );
        return { wrongCode: true as const, cancelled: cancel };
      }
      if (owner.device_hash === device) {
        throw unprocessable('This phone already holds the unit: open the transfer on the new owner’s phone.');
      }
      await tx.query(
        `UPDATE ownerships SET ended_at = now(), end_reason = 'transferred', transfer_code_hash = NULL,
           transfer_expires_at = NULL WHERE id = $1`,
        [owner.id],
      );
      // The new owner can register the pack's PIN on their own phone from now on.
      await tx.query('UPDATE items SET claimed_at = now(), claimed_device_hash = $2 WHERE id = $1', [
        item.id,
        device,
      ]);
      return this.start(tx, item, device, 'ownership_transferred');
    });
    // A wrong code is counted even though the request fails: the count must survive the error.
    if ('wrongCode' in result) {
      throw unprocessable(
        result.cancelled
          ? 'Too many wrong codes: the transfer was cancelled. Ask the owner for a new code.'
          : 'This transfer code is not valid. Check it and try again.',
      );
    }
    return result;
  }

  /** The owner reports the unit stolen (anyone scanning it is warned) or found again. */
  async setStolen(code: UnitCode, ownerKey: string, stolen: boolean): Promise<OwnerView> {
    return this.db.transaction(async (tx) => {
      const item = await this.lockItem(tx, code);
      const owner = await this.asOwner(tx, item.id, ownerKey);
      await tx.query(
        `UPDATE ownerships SET stolen_at = CASE WHEN $2 THEN COALESCE(stolen_at, now()) END,
           transfer_code_hash = CASE WHEN $2 THEN NULL ELSE transfer_code_hash END,
           transfer_expires_at = CASE WHEN $2 THEN NULL ELSE transfer_expires_at END
         WHERE id = $1`,
        [owner.id, stolen],
      );
      return this.ownerView(tx, item.id);
    });
  }

  /**
   * Ownership as a scan of the unit sees it. A valid owner key from a new phone moves the owner
   * (and the PIN binding) to that phone, so the owner's own PIN check does not look like a copy.
   */
  async forScan(itemId: string, ownerKey: string | undefined, deviceHash: string): Promise<ScanOwnership> {
    const { rows } = await this.db.query<OwnershipRow & { ended_at: Date | null }>(
      `SELECT id, owner_no, token_hash, device_hash, started_at, ended_at, stolen_at, transfer_code_hash,
              transfer_expires_at, transfer_failures
       FROM ownerships WHERE item_id = $1 ORDER BY owner_no`,
      [itemId],
    );
    const current = rows.find((row) => row.ended_at === null) ?? null;
    const youOwn = Boolean(
      ownerKey && current && sameHash(current.token_hash, this.vault.secretHash('owner', ownerKey)),
    );
    if (youOwn && current!.device_hash !== deviceHash) {
      await this.db.transaction(async (tx) => {
        await tx.query('UPDATE ownerships SET device_hash = $2 WHERE id = $1', [current!.id, deviceHash]);
        await tx.query(
          'UPDATE items SET claimed_device_hash = $2, claimed_at = COALESCE(claimed_at, now()) WHERE id = $1',
          [itemId, deviceHash],
        );
      });
      current!.device_hash = deviceHash;
    }
    const transferOpen =
      current?.transfer_code_hash &&
      current.transfer_expires_at &&
      current.transfer_expires_at.getTime() > Date.now();
    return {
      ...this.summarize(rows, current),
      youOwn,
      previousOwnerDevice:
        current?.device_hash !== deviceHash &&
        rows.some((row) => row.ended_at !== null && row.device_hash === deviceHash),
      transfer: youOwn && transferOpen ? { expiresAt: iso(current!.transfer_expires_at) } : null,
    };
  }

  /** The ownership summary partners see in the portal. */
  async summary(db: Queryable, itemId: string): Promise<OwnershipSummary> {
    const rows = await this.rows(db, itemId);
    return this.summarize(rows, rows.find((row) => row.ended_at === null) ?? null);
  }

  private summarize(rows: OwnershipRow[], current: OwnershipRow | null): OwnershipSummary {
    return {
      registered: current !== null,
      ownerNo: current?.owner_no ?? null,
      owners: rows.length,
      since: isoOrNull(current?.started_at),
      stolen: Boolean(current?.stolen_at),
    };
  }

  private async ownerView(db: Queryable, itemId: string): Promise<OwnerView> {
    const rows = await this.rows(db, itemId);
    const current = rows.find((row) => row.ended_at === null) ?? null;
    const open =
      current?.transfer_code_hash &&
      current.transfer_expires_at &&
      current.transfer_expires_at.getTime() > Date.now();
    return {
      ...this.summarize(rows, current),
      transfer: open ? { expiresAt: iso(current!.transfer_expires_at) } : null,
    };
  }

  private async rows(db: Queryable, itemId: string): Promise<OwnershipRow[]> {
    const { rows } = await db.query<OwnershipRow>(
      `SELECT id, owner_no, token_hash, device_hash, started_at, ended_at, stolen_at, transfer_code_hash,
              transfer_expires_at, transfer_failures
       FROM ownerships WHERE item_id = $1 ORDER BY owner_no`,
      [itemId],
    );
    return rows;
  }

  private async current(tx: Queryable, itemId: string): Promise<OwnershipRow | null> {
    const { rows } = await tx.query<OwnershipRow>(
      `SELECT id, owner_no, token_hash, device_hash, started_at, ended_at, stolen_at, transfer_code_hash,
              transfer_expires_at, transfer_failures
       FROM ownerships WHERE item_id = $1 AND ended_at IS NULL FOR UPDATE`,
      [itemId],
    );
    return rows[0] ?? null;
  }

  private async asOwner(tx: Queryable, itemId: string, ownerKey: string): Promise<OwnershipRow> {
    const owner = await this.current(tx, itemId);
    if (!owner || !sameHash(owner.token_hash, this.vault.secretHash('owner', ownerKey))) {
      throw forbidden('This owner key does not belong to the current owner of this unit.');
    }
    return owner;
  }

  /** The unit, locked after its lot (the order every ledger write takes its locks in). */
  private async lockItem(tx: Queryable, code: UnitCode): Promise<LockedItem> {
    const { rows: found } = await tx.query<{ batch_id: string }>(
      `SELECT i.batch_id FROM items i JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
       WHERE p.gtin = $1 AND b.lot = $2 AND i.serial = $3`,
      [code.gtin, code.lot, code.serial],
    );
    if (!found[0]) throw notFound('Unit');
    await tx.query('SELECT id FROM batches WHERE id = $1 FOR UPDATE', [found[0].batch_id]);
    const { rows } = await tx.query<LockedItem>(
      `SELECT i.id, i.serial, i.status, i.claimed_device_hash, i.batch_id FROM items i
       JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
       WHERE p.gtin = $1 AND b.lot = $2 AND i.serial = $3 FOR UPDATE OF i`,
      [code.gtin, code.lot, code.serial],
    );
    return rows[0]!;
  }

  private transferHash(itemId: string, transferCode: string): string {
    return this.vault.secretHash('transfer', `${itemId}|${normalizeCode(transferCode)}`);
  }

  /** The platform operator's organisation signs ownership records as the registry. */
  private async registry(tx: Queryable): Promise<Signer> {
    const { rows } = await tx.query<{ id: string }>(
      "SELECT id FROM organizations WHERE type = 'platform' ORDER BY created_at, id LIMIT 1",
    );
    if (!rows[0]) {
      throw new AppError(
        503,
        'REGISTRY_UNAVAILABLE',
        'Ownership registration is not available yet: the platform has no operator organisation.',
      );
    }
    return this.organizations.signer(rows[0].id, tx);
  }

  private async start(
    tx: Queryable,
    item: LockedItem,
    device: string,
    type: 'owner_registered' | 'ownership_transferred',
  ): Promise<OwnerView & { ownerKey: string }> {
    const { rows: numbers } = await tx.query<{ next: number }>(
      'SELECT COALESCE(max(owner_no), 0) + 1 AS next FROM ownerships WHERE item_id = $1',
      [item.id],
    );
    const ownerNo = numbers[0]!.next;
    const ownerKey = randomBytes(24).toString('base64url');
    await tx.query(
      'INSERT INTO ownerships (item_id, owner_no, token_hash, device_hash) VALUES ($1, $2, $3, $4)',
      [item.id, ownerNo, this.vault.secretHash('owner', ownerKey), device],
    );
    const lot = await lockLot(tx, item.batch_id);
    await this.ledger.append(tx, {
      lot,
      type,
      actor: await this.registry(tx),
      recipient: null,
      occurredAt: new Date().toISOString(),
      location: null,
      data: { ownerNo },
      items: [{ id: item.id, serial: item.serial }],
      recordedBy: null,
    });
    return { ...(await this.ownerView(tx, item.id)), ownerKey };
  }
}
