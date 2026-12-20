import {
  buildSscc,
  isValidSscc,
  ssccDigitalLink,
  type ContainerKind,
  type ContainerStatus,
  type EventLocation,
  type EventType,
  type JsonObject,
} from '@authentrace/core';
import QRCode from 'qrcode';
import { isUniqueViolation, type Database, type Queryable } from '../db/client.js';
import { CUSTODIAN_TYPES, type Actor } from '../domain.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import type { CustodyService } from './custody.js';
import { lockLot } from './lots.js';
import { iso, isoOrNull } from './util.js';

/** The most units one case or pallet may hold. */
export const MAX_CONTAINER_UNITS = 10_000;

export interface PackInput {
  kind: ContainerKind;
  label?: string | undefined;
  /** Per lot: the serials to pack, the first `quantity` units held, or (neither) every unit held. */
  contents: Array<{ lotId: string; serials?: string[] | undefined; quantity?: number | undefined }>;
  location?: EventLocation | undefined;
  occurredAt?: string | undefined;
}

export interface MoveInput {
  location?: EventLocation | undefined;
  occurredAt?: string | undefined;
  data?: JsonObject | undefined;
}

interface ContainerRow {
  id: string;
  sscc: string;
  kind: ContainerKind;
  label: string | null;
  status: ContainerStatus;
  org_id: string;
  org_name: string;
  custodian_id: string;
  custodian_name: string;
  pending_id: string | null;
  pending_name: string | null;
  unit_count: number;
  lot_count: number;
  created_at: Date;
  updated_at: Date;
  unpacked_at: Date | null;
}

const SELECT_CONTAINERS = `
  SELECT c.id, c.sscc, c.kind, c.label, c.status, c.created_at, c.updated_at, c.unpacked_at,
         o.id AS org_id, o.name AS org_name, cu.id AS custodian_id, cu.name AS custodian_name,
         pr.id AS pending_id, pr.name AS pending_name,
         (SELECT count(*)::int FROM items i WHERE i.container_id = c.id) AS unit_count,
         (SELECT count(DISTINCT i.batch_id)::int FROM items i WHERE i.container_id = c.id) AS lot_count
  FROM containers c
  JOIN organizations o ON o.id = c.org_id
  JOIN organizations cu ON cu.id = c.custodian_org_id
  LEFT JOIN organizations pr ON pr.id = c.pending_recipient_org_id`;

/** Events written by the case workflow; they carry the SSCC in `payload.data.sscc`. */
const CASE_EVENTS: readonly EventType[] = ['packed', 'shipped', 'shipment_cancelled', 'received', 'unpacked'];

/**
 * SQL condition limiting cases (`c`) to those the actor may see: platform operators and
 * regulators see all; partners the cases they packed, hold or are due to receive, and those they
 * handled earlier (shipped or received).
 */
function containerVisibility(actor: Actor, param: string): string {
  if (actor.orgType === 'platform' || actor.orgType === 'regulator') return `(${param}::uuid IS NOT NULL)`;
  return `(c.org_id = ${param}::uuid OR c.custodian_org_id = ${param}::uuid
           OR c.pending_recipient_org_id = ${param}::uuid
           OR EXISTS (SELECT 1 FROM events ce
                      WHERE ce.payload -> 'data' ? 'sscc' AND (ce.payload -> 'data' ->> 'sscc') = c.sscc
                        AND (ce.actor_org_id = ${param}::uuid OR ce.recipient_org_id = ${param}::uuid)))`;
}

/** SSCC n of a company: the serial reference counts up, then the extension digit (0-9). */
export function allocateSscc(companyPrefix: string, n: bigint): string {
  const capacity = 10n ** BigInt(16 - companyPrefix.length);
  const extension = n / capacity;
  if (extension > 9n) throw conflict('Your organisation has used every SSCC its GS1 Company Prefix allows.');
  return buildSscc(Number(extension), companyPrefix, n % capacity);
}

/**
 * Cases and pallets (GS1 logistic units, identified by an SSCC). Packing, shipping, receiving and
 * unpacking a case append one signed event per lot it holds, so each lot's hash chain still tells
 * the whole story of its units and EPCIS exports carry AggregationEvents for packing.
 *
 * Locks are taken lots first (in id order), then the case: the same order as a decommission in
 * CustodyService, so concurrent workflows cannot deadlock.
 */
export class ContainerService {
  constructor(
    private readonly db: Database,
    private readonly custody: CustodyService,
    private readonly options: { publicVerifyUrl: string },
  ) {}

  digitalLink(sscc: string): string {
    return ssccDigitalLink(sscc, this.options.publicVerifyUrl);
  }

  private toSummary(row: ContainerRow, actor: Actor) {
    const canWrite = actor.role !== 'viewer' && CUSTODIAN_TYPES.includes(actor.orgType);
    const holds = row.custodian_id === actor.orgId && row.status === 'in_stock';
    return {
      id: row.id,
      sscc: row.sscc,
      kind: row.kind,
      label: row.label,
      status: row.status,
      digitalLink: this.digitalLink(row.sscc),
      packedBy: { id: row.org_id, name: row.org_name },
      custodian: { id: row.custodian_id, name: row.custodian_name },
      pendingRecipient: row.pending_id ? { id: row.pending_id, name: row.pending_name! } : null,
      unitCount: row.unit_count,
      lotCount: row.lot_count,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      unpackedAt: isoOrNull(row.unpacked_at),
      permissions: {
        ship: canWrite && holds && row.unit_count > 0,
        receive: canWrite && row.status === 'in_transit' && row.pending_id === actor.orgId,
        cancelShipment: canWrite && row.status === 'in_transit' && row.custodian_id === actor.orgId,
        unpack: canWrite && holds && row.unit_count > 0,
      },
    };
  }

  async list(actor: Actor, query: { status?: ContainerStatus | undefined; limit: number; offset: number }) {
    const params: unknown[] = [actor.orgId];
    const where = [containerVisibility(actor, '$1')];
    if (query.status) {
      params.push(query.status);
      where.push(`c.status = $${params.length}`);
    }
    const filter = where.join(' AND ');
    const { rows: totals } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM containers c WHERE ${filter}`,
      params,
    );
    const { rows } = await this.db.query<ContainerRow>(
      `${SELECT_CONTAINERS} WHERE ${filter}
       ORDER BY c.updated_at DESC, c.sscc LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, query.offset],
    );
    return { total: totals[0]?.total ?? 0, containers: rows.map((row) => this.toSummary(row, actor)) };
  }

  private async row(actor: Actor, where: string, value: string, db: Queryable = this.db) {
    const { rows } = await db.query<ContainerRow>(
      `${SELECT_CONTAINERS} WHERE ${where} AND ${containerVisibility(actor, '$2')}`,
      [value, actor.orgId],
    );
    if (!rows[0]) throw notFound('Case or pallet');
    return rows[0];
  }

  async get(actor: Actor, id: string) {
    return this.detail(actor, await this.row(actor, 'c.id = $1', id));
  }

  /** A case the actor may see and the lots in it, inside the caller's transaction. */
  async contentsBySscc(tx: Queryable, actor: Actor, sscc: string): Promise<{ id: string; lotIds: string[] }> {
    const { id } = await this.row(actor, 'c.sscc = $1', sscc, tx);
    return { id, lotIds: await this.lotsOf(tx, id) };
  }

  async getBySscc(actor: Actor, sscc: string) {
    if (!isValidSscc(sscc)) throw badRequest('An SSCC has 18 digits and a valid check digit.');
    return this.detail(actor, await this.row(actor, 'c.sscc = $1', sscc));
  }

  private async detail(actor: Actor, row: ContainerRow) {
    const { rows: contents } = await this.db.query<{
      lot_id: string;
      lot: string;
      expires_on: string | null;
      gtin: string;
      product_name: string;
      units: number;
      serials: string[];
    }>(
      `SELECT b.id AS lot_id, b.lot, b.expires_on, p.gtin, p.name AS product_name, count(*)::int AS units,
              array_agg(i.serial ORDER BY i.serial) AS serials
       FROM items i JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
       WHERE i.container_id = $1
       GROUP BY b.id, b.lot, b.expires_on, p.gtin, p.name
       ORDER BY p.name, b.lot`,
      [row.id],
    );
    const { rows: history } = await this.db.query<{
      id: string;
      type: EventType;
      occurred_at: Date;
      item_count: number;
      lot_id: string;
      lot: string;
      actor_id: string;
      actor_name: string;
      recipient_id: string | null;
      recipient_name: string | null;
      location: EventLocation | null;
    }>(
      `SELECT e.id, e.type, e.occurred_at, e.item_count, b.id AS lot_id, b.lot,
              a.id AS actor_id, a.name AS actor_name, r.id AS recipient_id, r.name AS recipient_name,
              e.payload -> 'location' AS location
       FROM events e
       JOIN batches b ON b.id = e.batch_id
       JOIN organizations a ON a.id = e.actor_org_id
       LEFT JOIN organizations r ON r.id = e.recipient_org_id
       WHERE e.payload -> 'data' ? 'sscc' AND (e.payload -> 'data' ->> 'sscc') = $1
         AND e.type = ANY($2::text[])
       ORDER BY e.seq`,
      [row.sscc, CASE_EVENTS],
    );
    return {
      ...this.toSummary(row, actor),
      contents: contents.map((lot) => ({
        lotId: lot.lot_id,
        lot: lot.lot,
        gtin: lot.gtin,
        productName: lot.product_name,
        expiresOn: lot.expires_on,
        units: lot.units,
        serials: lot.serials,
      })),
      history: history.map((event) => ({
        eventId: event.id,
        type: event.type,
        occurredAt: iso(event.occurred_at),
        lotId: event.lot_id,
        lot: event.lot,
        itemCount: event.item_count,
        actor: { id: event.actor_id, name: event.actor_name },
        recipient: event.recipient_id ? { id: event.recipient_id, name: event.recipient_name! } : null,
        location: event.location,
      })),
    };
  }

  /** Packs loose units of one or more lots into a new case or pallet with a fresh SSCC. */
  async pack(actor: Actor, input: PackInput) {
    this.custody.assertMayRecord(actor, 'packed');
    const occurredAt = this.custody.eventTime(input.occurredAt);
    const lotIds = input.contents.map((content) => content.lotId);
    if (new Set(lotIds).size !== lotIds.length) throw badRequest('List each lot once.');
    const contents = [...input.contents].sort((a, b) => (a.lotId < b.lotId ? -1 : 1));

    try {
      const id = await this.db.transaction(async (tx) => {
        for (const content of contents) await lockLot(tx, content.lotId);
        const sscc = await this.nextSscc(tx, actor.orgId);
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO containers (sscc, kind, label, org_id, custodian_org_id, created_by)
           VALUES ($1, $2, $3, $4, $4, $5) RETURNING id`,
          [sscc, input.kind, input.label?.trim() || null, actor.orgId, actor.userId],
        );
        const containerId = rows[0]!.id;
        let units = 0;
        for (const content of contents) {
          const { items } = await this.custody.recordIn(
            tx,
            actor,
            content.lotId,
            {
              type: 'packed',
              serials: content.serials,
              occurredAt,
              location: input.location,
              data: { sscc, kind: input.kind },
            },
            { containerId, quantity: content.quantity },
          );
          units += items.length;
        }
        if (units > MAX_CONTAINER_UNITS) {
          throw unprocessable(`A case or pallet holds at most ${MAX_CONTAINER_UNITS} units.`);
        }
        return containerId;
      });
      return this.get(actor, id);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict('That SSCC is already in use: check that your GS1 Company Prefix is your own.');
      }
      throw error;
    }
  }

  private async nextSscc(tx: Queryable, orgId: string): Promise<string> {
    const { rows } = await tx.query<{ prefix: string | null; counter: string }>(
      `UPDATE organizations SET sscc_counter = sscc_counter + 1 WHERE id = $1
       RETURNING gs1_company_prefix AS prefix, sscc_counter::text AS counter`,
      [orgId],
    );
    const prefix = rows[0]?.prefix;
    if (!prefix) {
      throw conflict(
        'Your organisation has no GS1 Company Prefix, which SSCCs are built from. Ask the platform operator to add it.',
      );
    }
    return allocateSscc(prefix, BigInt(rows[0]!.counter));
  }

  /**
   * Locks the lots in the case (in id order), then the case itself, and returns the case and
   * the lots it holds now. Units only ever leave a case while their lot is locked, so the set
   * read after locking is final for this transaction.
   */
  private async lock(tx: Queryable, actor: Actor, id: string) {
    await this.row(actor, 'c.id = $1', id, tx);
    const lotsBefore = await this.lotsOf(tx, id);
    for (const lotId of lotsBefore) await lockLot(tx, lotId);
    const { rows } = await tx.query<{
      sscc: string;
      kind: ContainerKind;
      status: ContainerStatus;
      custodian_org_id: string;
      pending_recipient_org_id: string | null;
    }>(
      `SELECT sscc, kind, status, custodian_org_id, pending_recipient_org_id
       FROM containers WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return { container: rows[0]!, lotIds: await this.lotsOf(tx, id) };
  }

  private async lotsOf(tx: Queryable, id: string): Promise<string[]> {
    const { rows } = await tx.query<{ batch_id: string }>(
      'SELECT DISTINCT batch_id FROM items WHERE container_id = $1 ORDER BY batch_id',
      [id],
    );
    return rows.map((row) => row.batch_id);
  }

  /** Ships a case the actor holds, with everything in it, to a partner. */
  async ship(actor: Actor, id: string, input: MoveInput & { recipientOrgId: string }) {
    await this.db.transaction((tx) => this.shipIn(tx, actor, id, input));
    return this.get(actor, id);
  }

  /** `ship` inside the caller's transaction. Returns the ids of the events it appended. */
  async shipIn(
    tx: Queryable,
    actor: Actor,
    id: string,
    input: MoveInput & { recipientOrgId: string | undefined },
  ): Promise<string[]> {
    this.custody.assertMayRecord(actor, 'shipped');
    const occurredAt = this.custody.eventTime(input.occurredAt);
    const recipient = await this.custody.resolveRecipient(tx, actor, input.recipientOrgId);
    const { container, lotIds } = await this.lock(tx, actor, id);
    this.assertHeld(actor, container, 'ship');
    if (lotIds.length === 0) throw unprocessable('This case is empty.');
    const lots = await this.recordForAll(tx, actor, id, 'shipped', container, lotIds, {
      ...input,
      occurredAt,
      recipient: { id: recipient.id, name: recipient.name },
    });
    await tx.query(
      `UPDATE containers SET status = 'in_transit', pending_recipient_org_id = $2, updated_at = now()
         WHERE id = $1`,
      [id, recipient.id],
    );
    await this.custody.announce(tx, 'shipment.sent', {
      from: actor.orgId,
      to: recipient.id,
      lots,
      occurredAt,
      data: input.data,
      container: { id, sscc: container.sscc, kind: container.kind },
    });
    return lots.map((lot) => lot.eventId);
  }

  /** Appends one event per lot in the case. Returns each event and how many units it covers. */
  private async recordForAll(
    tx: Queryable,
    actor: Actor,
    containerId: string,
    type: EventType,
    container: { sscc: string },
    lotIds: string[],
    input: MoveInput & { occurredAt: string; recipient?: { id: string; name: string } },
  ): Promise<Array<{ lotId: string; units: number; eventId: string }>> {
    const lots: Array<{ lotId: string; units: number; eventId: string }> = [];
    for (const lotId of lotIds) {
      const { eventId, items } = await this.custody.recordIn(
        tx,
        actor,
        lotId,
        {
          type,
          occurredAt: input.occurredAt,
          location: input.location,
          data: { ...input.data, sscc: container.sscc },
        },
        { containerId, recipient: input.recipient ?? null },
      );
      lots.push({ lotId, units: items.length, eventId });
    }
    return lots;
  }

  /** Takes back a case that is on its way: it never left, or came back. The sender holds it again. */
  async cancelShipment(actor: Actor, id: string, input: MoveInput) {
    await this.db.transaction((tx) => this.cancelShipmentIn(tx, actor, id, input));
    return this.get(actor, id);
  }

  /** `cancelShipment` inside the caller's transaction. Returns the ids of the events it appended. */
  async cancelShipmentIn(tx: Queryable, actor: Actor, id: string, input: MoveInput): Promise<string[]> {
    this.custody.assertMayRecord(actor, 'shipment_cancelled');
    const occurredAt = this.custody.eventTime(input.occurredAt);
    const { container, lotIds } = await this.lock(tx, actor, id);
    const recipientId = container.pending_recipient_org_id;
    if (container.status !== 'in_transit' || container.custodian_org_id !== actor.orgId || !recipientId) {
      throw unprocessable('Your organisation has not sent this case, or it has already arrived.');
    }
    const lots = await this.recordForAll(tx, actor, id, 'shipment_cancelled', container, lotIds, {
      ...input,
      occurredAt,
    });
    await tx.query(
      `UPDATE containers SET status = 'in_stock', pending_recipient_org_id = NULL, updated_at = now()
         WHERE id = $1`,
      [id],
    );
    await this.custody.announce(tx, 'shipment.cancelled', {
      from: actor.orgId,
      to: recipientId,
      lots,
      occurredAt,
      data: input.data,
      container: { id, sscc: container.sscc, kind: container.kind },
    });
    return lots.map((lot) => lot.eventId);
  }

  /** Receives a case shipped to the actor's organisation; custody of its units passes with it. */
  async receive(actor: Actor, id: string, input: MoveInput) {
    await this.db.transaction((tx) => this.receiveIn(tx, actor, id, input));
    return this.get(actor, id);
  }

  /** `receive` inside the caller's transaction. Returns the ids of the events it appended. */
  async receiveIn(tx: Queryable, actor: Actor, id: string, input: MoveInput): Promise<string[]> {
    this.custody.assertMayRecord(actor, 'received');
    const occurredAt = this.custody.eventTime(input.occurredAt);
    const { container, lotIds } = await this.lock(tx, actor, id);
    if (container.status !== 'in_transit' || container.pending_recipient_org_id !== actor.orgId) {
      throw unprocessable('This case is not in transit to your organisation.');
    }
    const lots = await this.recordForAll(tx, actor, id, 'received', container, lotIds, {
      ...input,
      occurredAt,
    });
    await tx.query(
      `UPDATE containers SET status = 'in_stock', custodian_org_id = $2, pending_recipient_org_id = NULL,
                updated_at = now()
         WHERE id = $1`,
      [id, actor.orgId],
    );
    await this.custody.announce(tx, 'shipment.received', {
      from: container.custodian_org_id,
      to: actor.orgId,
      lots,
      occurredAt,
      data: input.data,
      container: { id, sscc: container.sscc, kind: container.kind },
    });
    return lots.map((lot) => lot.eventId);
  }

  /** Unpacks a case the actor holds: its units become loose stock again and the SSCC is closed. */
  async unpack(actor: Actor, id: string, input: MoveInput) {
    this.custody.assertMayRecord(actor, 'unpacked');
    const occurredAt = this.custody.eventTime(input.occurredAt);
    await this.db.transaction(async (tx) => {
      const { container, lotIds } = await this.lock(tx, actor, id);
      this.assertHeld(actor, container, 'unpack');
      await this.recordForAll(tx, actor, id, 'unpacked', container, lotIds, { ...input, occurredAt });
      await tx.query(
        `UPDATE containers SET status = 'unpacked', unpacked_at = now(), updated_at = now() WHERE id = $1`,
        [id],
      );
    });
    return this.get(actor, id);
  }

  private assertHeld(
    actor: Actor,
    container: { status: ContainerStatus; custodian_org_id: string },
    action: 'ship' | 'unpack',
  ) {
    if (container.custodian_org_id !== actor.orgId || container.status !== 'in_stock') {
      throw unprocessable(
        container.status === 'unpacked'
          ? 'This case has been unpacked.'
          : `Your organisation can only ${action} a case it holds in stock.`,
      );
    }
  }

  /** A logistic label: the SSCC as a GS1 Digital Link QR code, its human-readable form and contents. */
  async label(actor: Actor, id: string) {
    const container = await this.get(actor, id);
    const { rows } = await this.db.query<{ name: string; country: string }>(
      'SELECT name, country FROM organizations WHERE id = $1',
      [container.custodian.id],
    );
    return {
      sscc: container.sscc,
      humanReadable: `(00) ${container.sscc}`,
      kind: container.kind,
      label: container.label,
      status: container.status,
      url: container.digitalLink,
      qrSvg: await QRCode.toString(container.digitalLink, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 1,
      }),
      shipFrom: { name: rows[0]?.name ?? container.custodian.name, country: rows[0]?.country ?? null },
      shipTo: container.pendingRecipient,
      unitCount: container.unitCount,
      contents: container.contents.map((lot) => ({
        lotId: lot.lotId,
        lot: lot.lot,
        gtin: lot.gtin,
        productName: lot.productName,
        expiresOn: lot.expiresOn,
        units: lot.units,
      })),
      packedAt: container.createdAt,
    };
  }
}
