import {
  assessRisk,
  computeEventHash,
  FLAGGED_VERDICTS,
  isValidGtin,
  keyFingerprint,
  verifyEventSignature,
  verifyItemCode,
  verifyMerkleProof,
  VERDICT_INFO,
  type Hex,
  type ItemStatus,
  type PinStatus,
  type ProductCategory,
  type ProductLink,
  type ProductPassport,
  type RecallSeverity,
  type RiskAssessment,
  type RiskPolicy,
  type ScanSample,
  type ScanTotals,
  type SignatureStatus,
} from '@authentrace/core';
import type { ChainGateway } from '../chain/index.js';
import type { Database, Queryable } from '../db/client.js';
import type { KeyVault } from '../lib/crypto.js';
import type { EventLedger, EventView } from './ledger.js';
import type { NfcCheck, NfcService } from './nfc.js';
import type { NoticeService, PublicNotice } from './notices.js';
import type { Notifier } from './notifier.js';
import type { OwnershipService, ScanOwnership } from './ownership.js';
import type { Attributes } from './products.js';
import { iso, isoOrNull, normalizeCountry } from './util.js';

export interface VerifyInput {
  gtin: string;
  lot: string;
  serial: string;
  /** Manufacturer signature from the QR code's `sig` parameter. Absent for typed-in codes. */
  signature?: string | undefined;
  /** One-time PIN from under the scratch panel. */
  pin?: string | undefined;
  /** The one-time code a secure NFC tag added to its URL when it was tapped. */
  nfc?: { picc: string; cmac: string } | undefined;
  /** The owner key kept on the phone of a registered owner. */
  ownerKey?: string | undefined;
  /** Anonymous, app-generated device identifier. Only its salted hash is stored. */
  deviceId: string;
  lat?: number | undefined;
  lng?: number | undefined;
  country?: string | undefined;
}

export interface VerifyContext {
  userAgent?: string | undefined;
  /** Country from a trusted edge header (e.g. Cloudflare's CF-IPCountry). Wins over the client's. */
  countryHint?: string | undefined;
  /** Verification time; defaults to now. Used by the demo seed to replay history. */
  at?: Date | undefined;
}

interface ItemRow {
  id: string;
  serial: string;
  status: ItemStatus;
  claimed_device_hash: string | null;
  lot_id: string;
  lot: string;
  manufactured_on: string;
  expires_on: string | null;
  facility: string;
  origin_country: string;
  target_market: string | null;
  lot_status: 'active' | 'recalled';
  recall_reason: string | null;
  recalled_at: Date | null;
  recall_tx_hash: string | null;
  recall_severity: RecallSeverity | null;
  recall_action: string | null;
  recall_notice_url: string | null;
  product_id: string;
  gtin: string;
  product_name: string;
  category: ProductCategory;
  description: string;
  product_attributes: Attributes;
  product_links: ProductLink[];
  product_passport: ProductPassport;
  image_url: string | null;
  org_id: string;
  org_name: string;
  org_country: string;
  public_key: Hex;
}

/** Coordinates are coarsened to ~1 km before storage: enough to spot impossible travel, no more. */
function coarse(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

function numberAttribute(attributes: Attributes, key: string): number | null {
  const value = attributes[key];
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
    return Number(value);
  return null;
}

/**
 * The public verification flow behind every QR scan. Checks the manufacturer's signature on the
 * code, the unit's and lot's state, the one-time PIN and the unit's scan history, records the
 * scan, and returns a verdict with the unit's full, independently verifiable journey.
 */
export class VerificationService {
  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly ledger: EventLedger,
    private readonly chain: ChainGateway,
    private readonly notifier: Notifier,
    private readonly policy: Partial<RiskPolicy>,
    private readonly nfc: NfcService,
    private readonly ownership: OwnershipService,
    private readonly notices: NoticeService,
  ) {}

  async verify(input: VerifyInput, context: VerifyContext = {}) {
    const now = context.at ?? new Date();
    const gtin = isValidGtin(input.gtin) ? input.gtin.padStart(14, '0') : input.gtin.trim().slice(0, 32);
    const current: ScanSample = {
      at: now.toISOString(),
      deviceHash: this.vault.deviceHash(input.deviceId),
      country: normalizeCountry(context.countryHint) ?? normalizeCountry(input.country),
      lat: coarse(input.lat),
      lng: coarse(input.lng),
    };

    const item = await this.findItem(gtin, input.lot, input.serial);
    if (!item) {
      const signature: SignatureStatus = input.signature ? 'invalid' : 'missing';
      const assessment = assessRisk({
        found: false,
        signature,
        now: current.at,
        current,
        history: [],
        policy: this.policy,
      });
      const code = { gtin, lot: input.lot, serial: input.serial };
      await this.recordScan(null, code, signature, assessment, current, context);
      return this.result(assessment, { ...code, signature }, now);
    }

    const signature: SignatureStatus = !input.signature
      ? 'missing'
      : verifyItemCode(item.gtin, item.lot, item.serial, input.signature, item.public_key)
        ? 'valid'
        : 'invalid';
    const { history, totals } = await this.history(item.id, current.deviceHash);
    const genuine = signature !== 'invalid';
    const nfc: NfcCheck | null =
      genuine && input.nfc
        ? await this.nfc.check(
            { id: item.id, manufacturerId: item.org_id },
            input.nfc,
            current.deviceHash,
            now,
          )
        : null;
    // Before the PIN check: an owner key from a new phone moves the PIN binding to it.
    const ownership: ScanOwnership | null = genuine
      ? await this.ownership.forScan(item.id, input.ownerKey, current.deviceHash)
      : null;
    const pin: PinStatus = genuine
      ? await this.checkPin(item, input.pin, current.deviceHash, now, ownership?.previousOwnerDevice ?? false)
      : 'not_provided';
    const journey = genuine ? await this.ledger.listForItem(this.db, item.id) : [];
    const notices: PublicNotice[] = genuine ? await this.notices.active(this.db, item.product_id) : [];

    const readings = journey.flatMap((event) =>
      // Several readings in one captured event are kept as the highest and the lowest.
      [event.data.temperatureC, event.data.temperatureMinC].flatMap((temperatureC) =>
        typeof temperatureC === 'number' ? [{ at: event.occurredAt, temperatureC }] : [],
      ),
    );
    const assessment = assessRisk({
      found: true,
      signature,
      pin,
      itemStatus: item.status,
      batch: {
        recalled: item.lot_status === 'recalled',
        recallReason: item.recall_reason,
        expiresOn: item.expires_on,
        targetMarket: item.target_market,
      },
      coldChain: {
        minC: numberAttribute(item.product_attributes, 'storageMinC'),
        maxC: numberAttribute(item.product_attributes, 'storageMaxC'),
        readings,
      },
      nfc,
      ownership: ownership && { youOwn: ownership.youOwn, stolen: ownership.stolen },
      endOfLife: journey.some((event) => event.type === 'recycled') ? 'recycled' : null,
      now: current.at,
      current,
      history,
      totals,
      policy: this.policy,
    });
    await this.recordScan(item.id, item, signature, assessment, current, context, item.lot_id);

    const code = { gtin: item.gtin, lot: item.lot, serial: item.serial, signature };
    if (!genuine) return this.result(assessment, code, now);
    return {
      ...this.result(assessment, code, now),
      product: {
        name: item.product_name,
        gtin: item.gtin,
        category: item.category,
        description: item.description,
        attributes: item.product_attributes,
        imageUrl: item.image_url,
        links: item.product_links,
        passport: item.product_passport,
      },
      manufacturer: {
        id: item.org_id,
        name: item.org_name,
        country: item.org_country,
        publicKey: item.public_key,
        fingerprint: keyFingerprint(item.public_key),
      },
      lot: {
        lot: item.lot,
        manufacturedOn: item.manufactured_on,
        expiresOn: item.expires_on,
        facility: item.facility,
        originCountry: item.origin_country,
        targetMarket: item.target_market,
        status: item.lot_status,
        recall: item.recall_reason
          ? {
              reason: item.recall_reason,
              recalledAt: isoOrNull(item.recalled_at),
              txHash: item.recall_tx_hash,
              severity: item.recall_severity,
              action: item.recall_action,
              noticeUrl: item.recall_notice_url,
            }
          : null,
      },
      item: {
        serial: item.serial,
        status: item.status,
        claimed: pin === 'claimed_now' || item.claimed_device_hash !== null,
      },
      journey,
      integrity: this.integrity(journey),
      notices,
      ownership,
      nfc,
    };
  }

  private result(
    assessment: RiskAssessment,
    code: { gtin: string; lot: string; serial: string; signature: SignatureStatus },
    now: Date,
  ) {
    return {
      verdict: assessment.verdict,
      label: VERDICT_INFO[assessment.verdict].label,
      summary: VERDICT_INFO[assessment.verdict].summary,
      reasons: assessment.reasons,
      scans: assessment.stats,
      code,
      product: null as null | Record<string, unknown>,
      manufacturer: null as null | Record<string, unknown>,
      lot: null as null | Record<string, unknown>,
      item: null as null | Record<string, unknown>,
      journey: [] as EventView[],
      integrity: null as null | ReturnType<VerificationService['integrity']>,
      notices: [] as PublicNotice[],
      ownership: null as ScanOwnership | null,
      nfc: null as NfcCheck | null,
      chain: {
        mode: this.chain.info.mode,
        network: this.chain.info.network,
        chainId: this.chain.info.chainId,
        contractAddress: this.chain.info.contractAddress,
      },
      checkedAt: now.toISOString(),
    };
  }

  private integrity(journey: EventView[]) {
    const anchored = journey.filter((event) => event.anchor);
    return {
      events: journey.length,
      hashesValid: journey.every((event) => computeEventHash(event.payload) === event.hash),
      signaturesValid: journey.every(
        (event) =>
          event.payload.actor.publicKey === event.actor.publicKey &&
          verifyEventSignature(event.hash, event.signature, event.actor.publicKey),
      ),
      anchoredEvents: anchored.length,
      onChainEvents: anchored.filter((event) => event.anchor!.status === 'onchain').length,
      proofsValid: anchored.every(
        (event) =>
          event.merkleProof !== null &&
          verifyMerkleProof(event.hash, event.merkleProof, event.anchor!.merkleRoot),
      ),
    };
  }

  private async findItem(gtin: string, lot: string, serial: string): Promise<ItemRow | null> {
    const { rows } = await this.db.query<ItemRow>(
      `SELECT i.id, i.serial, i.status, i.claimed_device_hash,
              b.id AS lot_id, b.lot, b.manufactured_on, b.expires_on, b.facility, b.origin_country, b.target_market,
              b.status AS lot_status, b.recall_reason, b.recalled_at, b.recall_tx_hash, b.recall_severity,
              b.recall_action, b.recall_notice_url,
              p.id AS product_id, p.gtin, p.name AS product_name, p.category, p.description,
              p.attributes AS product_attributes, p.links AS product_links, p.passport AS product_passport,
              p.image_url,
              o.id AS org_id, o.name AS org_name, o.country AS org_country, o.public_key
       FROM items i
       JOIN batches b ON b.id = i.batch_id
       JOIN products p ON p.id = b.product_id
       JOIN organizations o ON o.id = p.org_id
       WHERE p.gtin = $1 AND b.lot = $2 AND i.serial = $3`,
      [gtin, lot, serial],
    );
    return rows[0] ?? null;
  }

  /**
   * Earlier scans of a unit: totals over all of them, and the latest ones with a position (for
   * the travel check). Scans whose signature did not match are somebody's forgery: they raise
   * their own alert, but must not count against the genuine pack whose serial they copy. When a
   * customer returned the unit, or its owner passed it on, its history starts again with the next one.
   */
  private async history(
    itemId: string,
    deviceHash: string,
  ): Promise<{ history: ScanSample[]; totals: ScanTotals }> {
    const counted = `item_id = $1 AND signature_status <> 'invalid' AND created_at > COALESCE(
      (SELECT max(e.created_at) FROM event_items ei JOIN events e ON e.id = ei.event_id
       WHERE ei.item_id = $1 AND e.type IN ('returned', 'ownership_transferred')), '-infinity')`;
    const { rows: totals } = await this.db.query<{
      scans: number;
      devices: number;
      first_at: Date | null;
      on_this_device: number;
    }>(
      `SELECT count(*)::int AS scans, count(DISTINCT device_hash)::int AS devices, min(created_at) AS first_at,
              count(*) FILTER (WHERE device_hash = $2)::int AS on_this_device
       FROM scans WHERE ${counted}`,
      [itemId, deviceHash],
    );
    const { rows } = await this.db.query<{
      created_at: Date;
      device_hash: string;
      country: string | null;
      lat: number;
      lng: number;
    }>(
      `SELECT created_at, device_hash, country, lat, lng FROM scans
       WHERE ${counted} AND lat IS NOT NULL AND lng IS NOT NULL
       ORDER BY created_at DESC LIMIT 500`,
      [itemId],
    );
    const total = totals[0]!;
    return {
      totals: {
        scans: total.scans,
        distinctDevices: total.devices,
        firstScannedAt: isoOrNull(total.first_at),
        onThisDevice: total.on_this_device,
      },
      history: rows.map((row) => ({
        at: iso(row.created_at),
        deviceHash: row.device_hash,
        country: row.country,
        lat: row.lat,
        lng: row.lng,
      })),
    };
  }

  /**
   * The first correct PIN binds the unit to that device; a correct PIN from any other device means
   * a copy, unless that device belonged to an earlier owner of the unit.
   */
  private async checkPin(
    item: ItemRow,
    pin: string | undefined,
    deviceHash: string,
    now: Date,
    previousOwnerDevice: boolean,
  ): Promise<PinStatus> {
    if (!pin) return 'not_provided';
    if (!this.vault.verifyPin(item.id, pin)) return 'mismatch';
    const { rows } = await this.db.query(
      `UPDATE items SET claimed_at = $2, claimed_device_hash = $3
       WHERE id = $1 AND claimed_device_hash IS NULL RETURNING id`,
      [item.id, now, deviceHash],
    );
    if (rows.length > 0) return 'claimed_now';
    const { rows: claimed } = await this.db.query<{ claimed_device_hash: string }>(
      'SELECT claimed_device_hash FROM items WHERE id = $1',
      [item.id],
    );
    if (claimed[0]?.claimed_device_hash === deviceHash) return 'confirmed';
    return previousOwnerDevice ? 'previous_owner' : 'claimed_elsewhere';
  }

  private async recordScan(
    itemId: string | null,
    code: { gtin: string; lot: string; serial: string },
    signature: SignatureStatus,
    assessment: RiskAssessment,
    current: ScanSample,
    context: VerifyContext,
    lotId: string | null = null,
  ): Promise<void> {
    const insert = async (db: Queryable) => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO scans (item_id, gtin, lot, serial, verdict, reasons, signature_status, device_hash, country, lat,
                            lng, user_agent, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [
          itemId,
          code.gtin,
          code.lot.slice(0, 64),
          code.serial.slice(0, 64),
          assessment.verdict,
          JSON.stringify(assessment.reasons),
          signature,
          current.deviceHash,
          current.country ?? null,
          current.lat ?? null,
          current.lng ?? null,
          context.userAgent?.slice(0, 300) ?? null,
          current.at,
        ],
      );
      return rows[0]!.id;
    };
    if (!FLAGGED_VERDICTS.includes(assessment.verdict)) {
      await insert(this.db);
      return;
    }
    // A flagged scan and the webhook message announcing it are written together.
    await this.db.transaction(async (tx) => {
      const scanId = await insert(tx);
      const { rows } = await tx.query<{ name: string }>('SELECT name FROM products WHERE gtin = $1', [
        code.gtin,
      ]);
      await this.notifier.publish(
        tx,
        {
          type: 'scan.flagged',
          data: {
            scanId,
            verdict: assessment.verdict,
            reasons: assessment.reasons,
            signature,
            gtin: code.gtin,
            lot: code.lot.slice(0, 64),
            serial: code.serial.slice(0, 64),
            productName: rows[0]?.name ?? null,
            lotId,
            country: current.country ?? null,
            scannedAt: current.at,
          },
          portalPath: '/app/alerts',
        },
        { gtin: code.gtin, itemId },
      );
    });
  }
}
