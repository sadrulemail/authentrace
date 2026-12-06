import {
  buildDigitalLink,
  isValidLotOrSerial,
  ITEM_STATUSES,
  lotKey,
  signItemCode,
  toEpcisDocument,
  verifyEventChain,
  verifyMerkleProof,
  ZERO_HASH,
  type Hex,
  type ItemStatus,
  type OrgType,
  type ProductCategory,
} from '@authentrace/core';
import QRCode from 'qrcode';
import type { ChainGateway } from '../chain/index.js';
import { isUniqueViolation, type Database, type Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import type { EventLedger, EventView, LockedLot } from './ledger.js';
import type { OrganizationService } from './organizations.js';
import type { Attributes } from './products.js';
import { assertCanWrite, HANDLED_STATUSES, iso, lotVisibility, type Logger } from './util.js';
import type { WebhookService } from './webhooks.js';

export interface CreateLotInput {
  productId: string;
  lot: string;
  quantity: number;
  manufacturedOn: string;
  expiresOn?: string | null | undefined;
  facility: string;
  originCountry: string;
  targetMarket?: string | null | undefined;
  serialPrefix?: string | undefined;
  attributes?: Attributes | undefined;
  location?: { lat?: number | undefined; lng?: number | undefined } | undefined;
  occurredAt?: string | undefined;
}

export interface LotSummary {
  id: string;
  lot: string;
  status: 'active' | 'recalled';
  quantity: number;
  manufacturedOn: string;
  expiresOn: string | null;
  facility: string;
  originCountry: string;
  targetMarket: string | null;
  eventCount: number;
  soldCount: number;
  createdAt: string;
  product: { id: string; name: string; gtin: string; category: ProductCategory };
  manufacturer: { id: string; name: string };
  /** With `packable`: loose units your organisation holds that can go into a case or pallet. */
  packableUnits?: number;
}

export interface LotDetail extends LotSummary {
  attributes: Attributes;
  headHash: Hex;
  recall: { reason: string; recalledAt: string; txHash: string | null } | null;
  statusCounts: Record<ItemStatus, number>;
  custody: Array<{ orgId: string; orgName: string; orgType: OrgType; status: ItemStatus; count: number }>;
  events: EventView[];
  permissions: { recordEvents: boolean; printLabels: boolean; recall: boolean };
}

interface LotRow {
  id: string;
  lot: string;
  status: 'active' | 'recalled';
  quantity: number;
  manufactured_on: string;
  expires_on: string | null;
  facility: string;
  origin_country: string;
  target_market: string | null;
  event_count: number;
  sold_count: number;
  created_at: Date;
  attributes: Attributes;
  head_hash: Hex;
  recall_reason: string | null;
  recalled_at: Date | null;
  recall_tx_hash: string | null;
  product_id: string;
  product_name: string;
  gtin: string;
  category: ProductCategory;
  manufacturer_id: string;
  manufacturer_name: string;
}

const LOT_SELECT = `
  SELECT b.id, b.lot, b.status, b.quantity, b.manufactured_on, b.expires_on, b.facility, b.origin_country,
         b.target_market, b.event_count, b.created_at, b.attributes, b.head_hash, b.recall_reason, b.recalled_at,
         b.recall_tx_hash,
         (SELECT count(*)::int FROM items si WHERE si.batch_id = b.id AND si.status = 'sold') AS sold_count,
         p.id AS product_id, p.name AS product_name, p.gtin, p.category,
         o.id AS manufacturer_id, o.name AS manufacturer_name
  FROM batches b
  JOIN products p ON p.id = b.product_id
  JOIN organizations o ON o.id = p.org_id`;

function toSummary(row: LotRow): LotSummary {
  return {
    id: row.id,
    lot: row.lot,
    status: row.status,
    quantity: row.quantity,
    manufacturedOn: row.manufactured_on,
    expiresOn: row.expires_on,
    facility: row.facility,
    originCountry: row.origin_country,
    targetMarket: row.target_market,
    eventCount: row.event_count,
    soldCount: row.sold_count,
    createdAt: iso(row.created_at),
    product: { id: row.product_id, name: row.product_name, gtin: row.gtin, category: row.category },
    manufacturer: { id: row.manufacturer_id, name: row.manufacturer_name },
  };
}

/** Serial numbers `<prefix><zero-padded counter>`, e.g. SN000001. */
export function makeSerials(prefix: string, quantity: number): string[] {
  const width = Math.max(6, String(quantity).length);
  return Array.from({ length: quantity }, (_, i) => `${prefix}${String(i + 1).padStart(width, '0')}`);
}

/** Locks a lot row for the rest of the transaction; every ledger append goes through this. */
export async function lockLot(tx: Queryable, lotId: string): Promise<LockedLot> {
  const { rows } = await tx.query<{
    id: string;
    lot: string;
    status: 'active' | 'recalled';
    head_hash: Hex;
    gtin: string;
    manufacturer_id: string;
  }>(
    `SELECT b.id, b.lot, b.status, b.head_hash, p.gtin, p.org_id AS manufacturer_id
     FROM batches b JOIN products p ON p.id = b.product_id
     WHERE b.id = $1 FOR UPDATE OF b`,
    [lotId],
  );
  const row = rows[0];
  if (!row) throw notFound('Lot');
  return {
    id: row.id,
    lot: row.lot,
    gtin: row.gtin,
    status: row.status,
    manufacturerId: row.manufacturer_id,
    headHash: row.head_hash,
  };
}

export class LotService {
  constructor(
    private readonly db: Database,
    private readonly organizations: OrganizationService,
    private readonly ledger: EventLedger,
    private readonly vault: KeyVault,
    private readonly chain: ChainGateway,
    private readonly webhooks: WebhookService,
    private readonly options: { publicVerifyUrl: string; maxLotQuantity: number },
    private readonly log: Logger,
  ) {}

  /**
   * Registers a production lot: serialises every unit, signs each unit's identity with the
   * manufacturer's key (this signature goes into the QR code) and writes the first event of
   * the lot's hash chain, all in one transaction.
   */
  async create(actor: Actor, input: CreateLotInput): Promise<LotDetail> {
    if (actor.orgType !== 'manufacturer') throw forbidden('Only manufacturers register production lots.');
    assertCanWrite(actor);
    if (input.quantity > this.options.maxLotQuantity) {
      throw unprocessable(`A lot can hold at most ${this.options.maxLotQuantity} serialised units.`);
    }
    if (input.expiresOn && input.expiresOn <= input.manufacturedOn) {
      throw unprocessable('The expiry date must be after the manufacturing date.');
    }
    const serials = makeSerials(input.serialPrefix ?? 'SN', input.quantity);
    if (!serials.every(isValidLotOrSerial)) {
      throw unprocessable(
        'The serial prefix is too long for this quantity (serials are limited to 20 characters).',
      );
    }

    const lotId = await this.db.transaction(async (tx) => {
      const { rows: products } = await tx.query<{ id: string; gtin: string; org_id: string }>(
        'SELECT id, gtin, org_id FROM products WHERE id = $1',
        [input.productId],
      );
      const product = products[0];
      if (!product || product.org_id !== actor.orgId) throw notFound('Product');

      let lotId: string;
      try {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO batches (product_id, lot, quantity, manufactured_on, expires_on, facility, origin_country,
                                target_market, attributes, head_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10) RETURNING id`,
          [
            product.id,
            input.lot,
            input.quantity,
            input.manufacturedOn,
            input.expiresOn ?? null,
            input.facility.trim(),
            input.originCountry.toUpperCase(),
            input.targetMarket?.toUpperCase() ?? null,
            JSON.stringify(input.attributes ?? {}),
            ZERO_HASH,
          ],
        );
        lotId = rows[0]!.id;
      } catch (error) {
        if (isUniqueViolation(error)) throw conflict(`Lot ${input.lot} already exists for this product.`);
        throw error;
      }

      const signer = await this.organizations.signer(actor.orgId, tx);
      const signatures = serials.map((serial) =>
        signItemCode(product.gtin, input.lot, serial, signer.secretKey),
      );
      const { rows: items } = await tx.query<{ id: string; serial: string }>(
        `INSERT INTO items (batch_id, serial, status, custodian_org_id, signature)
         SELECT $1, s.serial, 'commissioned', $2, s.signature
         FROM unnest($3::text[], $4::text[]) AS s(serial, signature)
         RETURNING id, serial`,
        [lotId, actor.orgId, serials, signatures],
      );

      const lot = await lockLot(tx, lotId);
      await this.ledger.append(tx, {
        lot,
        type: 'commissioned',
        actor: signer,
        recipient: null,
        occurredAt: input.occurredAt ?? new Date().toISOString(),
        location: {
          name: input.facility.trim(),
          country: input.originCountry.toUpperCase(),
          ...(input.location?.lat !== undefined ? { lat: input.location.lat } : {}),
          ...(input.location?.lng !== undefined ? { lng: input.location.lng } : {}),
        },
        data: {
          quantity: input.quantity,
          manufacturedOn: input.manufacturedOn,
          expiresOn: input.expiresOn ?? null,
          targetMarket: input.targetMarket?.toUpperCase() ?? null,
        },
        items,
        recordedBy: actor.userId,
      });
      return lotId;
    });
    return this.get(actor, lotId);
  }

  async list(
    actor: Actor,
    filters: {
      status?: 'active' | 'recalled' | undefined;
      productId?: string | undefined;
      packable?: boolean | undefined;
    },
  ): Promise<LotSummary[]> {
    const params: unknown[] = [actor.orgId];
    const where = [lotVisibility(actor, '$1')];
    if (filters.status) {
      params.push(filters.status);
      where.push(`b.status = $${params.length}`);
    }
    if (filters.productId) {
      params.push(filters.productId);
      where.push(`p.id = $${params.length}`);
    }
    // Loose units the actor holds and may pack: the same rule as a `packed` event (CustodyService).
    const packable = (statuses: string) =>
      `pi.custodian_org_id = $1 AND pi.container_id IS NULL AND pi.status = ANY(${statuses}::text[])`;
    if (filters.packable) {
      params.push(HANDLED_STATUSES);
      where.push(
        `EXISTS (SELECT 1 FROM items pi WHERE pi.batch_id = b.id AND ${packable(`$${params.length}`)})`,
      );
    }
    const { rows } = await this.db.query<LotRow>(
      `${LOT_SELECT} WHERE ${where.join(' AND ')} ORDER BY b.created_at DESC LIMIT 500`,
      params,
    );
    const lots = rows.map(toSummary);
    if (!filters.packable || lots.length === 0) return lots;

    const { rows: counts } = await this.db.query<{ batch_id: string; count: number }>(
      `SELECT pi.batch_id, count(*)::int AS count FROM items pi
       WHERE pi.batch_id = ANY($3::uuid[]) AND ${packable('$2')} GROUP BY pi.batch_id`,
      [actor.orgId, HANDLED_STATUSES, lots.map((lot) => lot.id)],
    );
    const byLot = new Map(counts.map((row) => [row.batch_id, row.count]));
    return lots.map((lot) => ({ ...lot, packableUnits: byLot.get(lot.id) ?? 0 }));
  }

  private async getRow(actor: Actor, lotId: string, db: Queryable = this.db): Promise<LotRow> {
    const { rows } = await db.query<LotRow>(
      `${LOT_SELECT} WHERE b.id = $2 AND ${lotVisibility(actor, '$1')}`,
      [actor.orgId, lotId],
    );
    if (!rows[0]) throw notFound('Lot');
    return rows[0];
  }

  async get(actor: Actor, lotId: string): Promise<LotDetail> {
    const row = await this.getRow(actor, lotId);
    const { rows: custodyRows } = await this.db.query<{
      org_id: string;
      org_name: string;
      org_type: OrgType;
      status: ItemStatus;
      count: number;
    }>(
      `SELECT o.id AS org_id, o.name AS org_name, o.type AS org_type, i.status, count(*)::int AS count
       FROM items i JOIN organizations o ON o.id = i.custodian_org_id
       WHERE i.batch_id = $1 GROUP BY o.id, o.name, o.type, i.status ORDER BY count DESC`,
      [lotId],
    );
    const statusCounts = Object.fromEntries(ITEM_STATUSES.map((status) => [status, 0])) as Record<
      ItemStatus,
      number
    >;
    for (const entry of custodyRows) statusCounts[entry.status] += entry.count;

    const isOwner = row.manufacturer_id === actor.orgId;
    const canWrite = actor.role !== 'viewer';
    return {
      ...toSummary(row),
      attributes: row.attributes,
      headHash: row.head_hash,
      recall:
        row.recall_reason && row.recalled_at
          ? { reason: row.recall_reason, recalledAt: iso(row.recalled_at), txHash: row.recall_tx_hash }
          : null,
      statusCounts,
      custody: custodyRows.map((entry) => ({
        orgId: entry.org_id,
        orgName: entry.org_name,
        orgType: entry.org_type,
        status: entry.status,
        count: entry.count,
      })),
      events: await this.ledger.listForLot(this.db, lotId),
      permissions: {
        recordEvents: canWrite && actor.orgType !== 'platform',
        printLabels: isOwner,
        recall: canWrite && row.status === 'active' && (isOwner || actor.orgType === 'regulator'),
      },
    };
  }

  async items(
    actor: Actor,
    lotId: string,
    query: { status?: ItemStatus | undefined; heldByMe?: boolean | undefined; limit: number; offset: number },
  ) {
    await this.getRow(actor, lotId);
    const params: unknown[] = [lotId];
    const where = ['i.batch_id = $1'];
    if (query.status) {
      params.push(query.status);
      where.push(`i.status = $${params.length}`);
    }
    if (query.heldByMe) {
      params.push(actor.orgId);
      where.push(
        `(i.custodian_org_id = $${params.length} OR i.pending_recipient_org_id = $${params.length})`,
      );
    }
    const filter = where.join(' AND ');
    const { rows: totalRows } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM items i WHERE ${filter}`,
      params,
    );
    const { rows } = await this.db.query<{
      serial: string;
      status: ItemStatus;
      claimed_at: Date | null;
      custodian_id: string;
      custodian_name: string;
      pending_name: string | null;
      scan_count: number;
      flagged_count: number;
    }>(
      `SELECT i.serial, i.status, i.claimed_at, c.id AS custodian_id, c.name AS custodian_name, r.name AS pending_name,
              (SELECT count(*)::int FROM scans s WHERE s.item_id = i.id) AS scan_count,
              (SELECT count(*)::int FROM scans s WHERE s.item_id = i.id
                 AND s.verdict IN ('suspicious', 'counterfeit')) AS flagged_count
       FROM items i
       JOIN organizations c ON c.id = i.custodian_org_id
       LEFT JOIN organizations r ON r.id = i.pending_recipient_org_id
       WHERE ${filter} ORDER BY i.serial LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, query.offset],
    );
    return {
      total: totalRows[0]?.total ?? 0,
      items: rows.map((row) => ({
        serial: row.serial,
        status: row.status,
        claimed: row.claimed_at !== null,
        custodian: { id: row.custodian_id, name: row.custodian_name },
        pendingRecipient: row.pending_name,
        scanCount: row.scan_count,
        flaggedScanCount: row.flagged_count,
      })),
    };
  }

  /**
   * Print-ready labels: the signed GS1 Digital Link URL, its QR code (SVG) and the one-time PIN
   * for the scratch panel. Only the manufacturer that owns the product may print them.
   */
  async labels(actor: Actor, lotId: string, page: { limit: number; offset: number }) {
    const row = await this.getRow(actor, lotId);
    if (row.manufacturer_id !== actor.orgId)
      throw forbidden('Only the manufacturer can print labels for this lot.');
    const { rows } = await this.db.query<{
      id: string;
      serial: string;
      signature: string;
      status: ItemStatus;
    }>(
      'SELECT id, serial, signature, status FROM items WHERE batch_id = $1 ORDER BY serial LIMIT $2 OFFSET $3',
      [lotId, page.limit, page.offset],
    );
    const labels = await Promise.all(
      rows.map(async (item) => {
        const url = buildDigitalLink(
          this.options.publicVerifyUrl,
          { gtin: row.gtin, lot: row.lot, serial: item.serial },
          item.signature,
        );
        return {
          serial: item.serial,
          status: item.status,
          url,
          pin: this.vault.itemPin(item.id),
          qrSvg: await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 }),
        };
      }),
    );
    return {
      lot: { id: row.id, lot: row.lot, manufacturedOn: row.manufactured_on, expiresOn: row.expires_on },
      product: { name: row.product_name, gtin: row.gtin, manufacturer: row.manufacturer_name },
      total: row.quantity,
      labels,
    };
  }

  /**
   * Recalls a lot: a signed `recalled` event in the ledger, the lot marked recalled (consumers
   * scanning any unit are told not to use it) and the recall published on-chain when enabled.
   */
  async recall(actor: Actor, lotId: string, reason: string): Promise<LotDetail> {
    assertCanWrite(actor);
    const row = await this.getRow(actor, lotId);
    if (row.manufacturer_id !== actor.orgId && actor.orgType !== 'regulator') {
      throw forbidden('Only the manufacturer or a regulator can recall a lot.');
    }
    await this.db.transaction(async (tx) => {
      const lot = await lockLot(tx, lotId);
      if (lot.status === 'recalled') throw conflict('This lot is already recalled.');
      const signer = await this.organizations.signer(actor.orgId, tx);
      const { rows: items } = await tx.query<{ id: string; serial: string }>(
        'SELECT id, serial FROM items WHERE batch_id = $1',
        [lotId],
      );
      await this.ledger.append(tx, {
        lot,
        type: 'recalled',
        actor: signer,
        recipient: null,
        occurredAt: new Date().toISOString(),
        location: null,
        data: { reason },
        items,
        recordedBy: actor.userId,
      });
      const { rows: recalled } = await tx.query<{ recalled_at: Date }>(
        `UPDATE batches SET status = 'recalled', recall_reason = $2, recalled_at = now() WHERE id = $1
         RETURNING recalled_at`,
        [lotId, reason],
      );
      await this.webhooks.publish(
        tx,
        {
          type: 'lot.recalled',
          data: {
            lotId,
            lot: row.lot,
            gtin: row.gtin,
            productName: row.product_name,
            manufacturer: { id: row.manufacturer_id, name: row.manufacturer_name },
            reason,
            units: items.length,
            recalledAt: iso(recalled[0]!.recalled_at),
            recalledBy: { id: signer.id, name: signer.name },
          },
          portalPath: `/app/lots/${lotId}`,
        },
        { lotId },
      );
    });

    if (this.chain.info.mode === 'evm') {
      try {
        const receipt = await this.chain.publishRecall(lotKey(row.gtin, row.lot), reason);
        await this.db.query('UPDATE batches SET recall_tx_hash = $2 WHERE id = $1', [lotId, receipt.txHash]);
      } catch (error) {
        // The recall is in force on the platform either way; the on-chain notice can be retried.
        this.log.error({ err: error, lotId }, 'Publishing the recall on-chain failed');
      }
    }
    return this.get(actor, lotId);
  }

  /**
   * Full integrity audit of a lot: recomputes every event hash from its payload, checks the
   * chain links and signatures, that each signer key is the organisation's registered key,
   * that the stored head matches, and that every anchored event's Merkle proof leads to its root
   * (and, with a chain configured, that the root really is on-chain).
   */
  async integrity(actor: Actor, lotId: string) {
    const row = await this.getRow(actor, lotId);
    const events = await this.ledger.listForLot(this.db, lotId);
    const chain = verifyEventChain(
      events.map(({ payload, hash, signature }) => ({ payload, hash, signature })),
    );
    const keyMismatches = events
      .filter((event) => event.payload.actor.publicKey !== event.actor.publicKey)
      .map((event) => event.hash);
    const anchored = events.filter((event) => event.anchor !== null);
    const badProofs = anchored
      .filter(
        (event) =>
          !event.merkleProof || !verifyMerkleProof(event.hash, event.merkleProof, event.anchor!.merkleRoot),
      )
      .map((event) => event.hash);

    let rootsOnChain: boolean | null = null;
    if (this.chain.info.mode === 'evm') {
      const roots = [
        ...new Set(anchored.filter((e) => e.anchor!.status === 'onchain').map((e) => e.anchor!.merkleRoot)),
      ];
      try {
        rootsOnChain = (await Promise.all(roots.map((root) => this.chain.isAnchored(root)))).every(Boolean);
      } catch (error) {
        this.log.warn({ err: error }, 'Could not reach the chain to confirm anchors');
      }
    }
    const headMatches = chain.headHash === row.head_hash;
    return {
      valid:
        chain.valid &&
        headMatches &&
        keyMismatches.length === 0 &&
        badProofs.length === 0 &&
        rootsOnChain !== false,
      checkedAt: new Date().toISOString(),
      events: events.length,
      chain: {
        valid: chain.valid,
        issues: chain.issues,
        headHash: chain.headHash,
        storedHeadHash: row.head_hash,
        headMatches,
      },
      signerKeys: { valid: keyMismatches.length === 0, mismatches: keyMismatches },
      anchors: {
        anchoredEvents: anchored.length,
        pendingEvents: events.length - anchored.length,
        proofsValid: badProofs.length === 0,
        invalidProofs: badProofs,
        rootsOnChain,
      },
    };
  }

  /** The lot's ledger as a GS1 EPCIS 2.0 JSON-LD document. */
  async epcis(actor: Actor, lotId: string) {
    await this.getRow(actor, lotId);
    const events = await this.ledger.listForLot(this.db, lotId);
    return toEpcisDocument(
      events.map(({ id, payload, hash, signature }) => ({ id, payload, hash, signature })),
      new Date().toISOString(),
    );
  }
}
