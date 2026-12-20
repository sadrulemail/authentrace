import type { ContainerKind, EventLocation, JsonObject } from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import { CUSTODIAN_TYPES, type Actor } from '../domain.js';
import { badRequest, notFound, unprocessable } from '../lib/errors.js';
import type { ContainerService } from './containers.js';
import type { CustodyService } from './custody.js';
import { iso } from './util.js';

export type ShipmentDirection = 'incoming' | 'outgoing' | 'all';

export interface ShipmentInput {
  /** Part of the shipment: the rest stays on its way. Not for cases, which move as one. */
  serials?: string[] | undefined;
  occurredAt?: string | undefined;
  location?: EventLocation | undefined;
  data?: JsonObject | undefined;
}

interface ShipmentRow {
  id: string;
  container_id: string | null;
  sscc: string | null;
  kind: ContainerKind | null;
  from_id: string;
  from_name: string;
  to_id: string;
  to_name: string;
  units: number;
  lots: Array<{
    lotId: string;
    lot: string;
    gtin: string;
    productName: string;
    expiresOn: string | null;
    recalled: boolean;
    units: number;
  }>;
  shipped_at: Date;
  reference: string | null;
  overdue: boolean;
  total: number;
  total_overdue: number;
}

/**
 * Goods on their way between two partners. A shipment is what one partner sent in one go and has
 * not arrived yet: loose units of a lot (identified by the `shipped` event) or a case or pallet
 * (identified by the container). It is read from the units themselves, so it shrinks as parts of
 * it are received and is gone when everything has arrived or the sender cancelled it.
 */
export class ShipmentService {
  constructor(
    private readonly db: Queryable,
    private readonly custody: CustodyService,
    private readonly containers: ContainerService,
    private readonly options: { overdueDays: number },
  ) {}

  private visible(actor: Actor, direction: ShipmentDirection): string {
    if (direction === 'incoming') return 'i.pending_recipient_org_id = $1';
    if (direction === 'outgoing') return 'i.custodian_org_id = $1';
    if (actor.orgType === 'platform' || actor.orgType === 'regulator') return '$1::uuid IS NOT NULL';
    return '(i.pending_recipient_org_id = $1 OR i.custodian_org_id = $1)';
  }

  private async rows(
    actor: Actor,
    direction: ShipmentDirection,
    query: { id?: string; limit: number; offset: number },
  ): Promise<ShipmentRow[]> {
    const { rows } = await this.db.query<ShipmentRow>(
      `WITH units AS (
         SELECT i.batch_id, i.container_id, i.custodian_org_id, i.pending_recipient_org_id,
                (SELECT e.id FROM event_items ei JOIN events e ON e.id = ei.event_id
                 WHERE ei.item_id = i.id AND e.type = 'shipped' ORDER BY e.seq DESC LIMIT 1) AS event_id
         FROM items i
         WHERE i.status = 'in_transit' AND ${this.visible(actor, direction)}
       ), per_lot AS (
         SELECT COALESCE(container_id, event_id) AS id, container_id, custodian_org_id, pending_recipient_org_id,
                batch_id, min(event_id::text) AS event_id, count(*)::int AS units
         FROM units GROUP BY 1, 2, 3, 4, 5
       ), shipments AS (
         SELECT l.id, l.container_id, l.custodian_org_id, l.pending_recipient_org_id,
                min(l.event_id) AS event_id, sum(l.units)::int AS units,
                jsonb_agg(jsonb_build_object(
                  'lotId', b.id, 'lot', b.lot, 'gtin', p.gtin, 'productName', p.name, 'expiresOn', b.expires_on,
                  'recalled', b.status = 'recalled', 'units', l.units) ORDER BY p.name, b.lot) AS lots
         FROM per_lot l JOIN batches b ON b.id = l.batch_id JOIN products p ON p.id = b.product_id
         GROUP BY 1, 2, 3, 4
       )
       SELECT s.id, s.container_id, c.sscc, c.kind, s.units, s.lots,
              f.id AS from_id, f.name AS from_name, t.id AS to_id, t.name AS to_name,
              e.occurred_at AS shipped_at,
              COALESCE(e.payload -> 'data' ->> 'reference', e.payload -> 'data' ->> 'asn',
                       e.payload -> 'data' ->> 'billOfLading', e.payload -> 'data' ->> 'invoice',
                       e.payload -> 'data' ->> 'purchaseOrder') AS reference,
              e.occurred_at < now() - make_interval(days => $2::int) AS overdue,
              count(*) OVER ()::int AS total,
              count(*) FILTER (WHERE e.occurred_at < now() - make_interval(days => $2::int)) OVER ()::int AS total_overdue
       FROM shipments s
       JOIN events e ON e.id = s.event_id::uuid
       JOIN organizations f ON f.id = s.custodian_org_id
       JOIN organizations t ON t.id = s.pending_recipient_org_id
       LEFT JOIN containers c ON c.id = s.container_id
       WHERE $3::uuid IS NULL OR s.id = $3::uuid
       ORDER BY e.occurred_at, s.id LIMIT $4 OFFSET $5`,
      [actor.orgId, this.options.overdueDays, query.id ?? null, query.limit, query.offset],
    );
    return rows;
  }

  private toView(actor: Actor, row: ShipmentRow) {
    const canWrite = actor.role !== 'viewer' && CUSTODIAN_TYPES.includes(actor.orgType);
    return {
      id: row.id,
      kind: row.kind ?? ('units' as const),
      containerId: row.container_id,
      sscc: row.sscc,
      from: { id: row.from_id, name: row.from_name },
      to: { id: row.to_id, name: row.to_name },
      units: row.units,
      lots: row.lots,
      shippedAt: iso(row.shipped_at),
      reference: row.reference,
      overdue: row.overdue,
      permissions: {
        receive: canWrite && row.to_id === actor.orgId,
        cancel: canWrite && row.from_id === actor.orgId,
      },
    };
  }

  /** Goods on their way, the longest-travelling first. */
  async list(actor: Actor, query: { direction: ShipmentDirection; limit: number; offset: number }) {
    const rows = await this.rows(actor, query.direction, query);
    // Past the last page there is no row to read the totals from.
    const summary = rows[0] ?? (await this.rows(actor, query.direction, { limit: 1, offset: 0 }))[0];
    return {
      total: summary?.total ?? 0,
      overdue: summary?.total_overdue ?? 0,
      overdueAfterDays: this.options.overdueDays,
      shipments: rows.map((row) => this.toView(actor, row)),
    };
  }

  async get(actor: Actor, id: string) {
    const row = (await this.rows(actor, 'all', { id, limit: 1, offset: 0 }))[0];
    if (!row) throw notFound('Shipment');
    const { rows: units } = await this.db.query<{ serial: string }>(
      row.container_id
        ? `SELECT serial FROM items WHERE container_id = $1 AND status = 'in_transit' ORDER BY serial`
        : `SELECT i.serial FROM items i JOIN event_items ei ON ei.item_id = i.id
           WHERE ei.event_id = $1 AND i.status = 'in_transit' AND i.container_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM event_items li JOIN events l ON l.id = li.event_id
                             WHERE li.item_id = i.id AND l.type = 'shipped'
                               AND l.seq > (SELECT seq FROM events WHERE id = $1))
           ORDER BY i.serial`,
      [id],
    );
    return { ...this.toView(actor, row), serials: units.map((unit) => unit.serial) };
  }

  /** Receives a shipment, or the part of it that arrived. */
  async receive(actor: Actor, id: string, input: ShipmentInput): Promise<{ received: number; left: number }> {
    const shipment = await this.get(actor, id);
    if (shipment.to.id !== actor.orgId) {
      throw unprocessable('This shipment is not on its way to your organisation.');
    }
    const serials = this.part(shipment, input.serials);
    if (shipment.containerId) await this.containers.receive(actor, shipment.containerId, input);
    else await this.custody.record(actor, shipment.lots[0]!.lotId, { ...input, type: 'received', serials });
    return { received: serials.length, left: shipment.units - serials.length };
  }

  /** Takes back a shipment that has not arrived, or part of it: the sender holds the units again. */
  async cancel(actor: Actor, id: string, input: ShipmentInput): Promise<{ cancelled: number; left: number }> {
    const shipment = await this.get(actor, id);
    if (shipment.from.id !== actor.orgId) {
      throw unprocessable('Only the organisation that sent a shipment can cancel it.');
    }
    const serials = this.part(shipment, input.serials);
    if (shipment.containerId) await this.containers.cancelShipment(actor, shipment.containerId, input);
    else {
      await this.custody.record(actor, shipment.lots[0]!.lotId, {
        ...input,
        type: 'shipment_cancelled',
        serials,
      });
    }
    return { cancelled: serials.length, left: shipment.units - serials.length };
  }

  private part(
    shipment: { kind: ContainerKind | 'units'; serials: string[] },
    wanted: string[] | undefined,
  ): string[] {
    if (!wanted?.length) return shipment.serials;
    if (shipment.kind !== 'units') {
      throw badRequest(
        `A ${shipment.kind} is received or cancelled as a whole. Unpack it to handle single units.`,
      );
    }
    const known = new Set(shipment.serials);
    const missing = wanted.filter((serial) => !known.has(serial));
    if (missing.length) {
      throw unprocessable(`${missing.length} of the selected units are not part of this shipment.`, {
        serials: missing.slice(0, 50),
      });
    }
    return [...new Set(wanted)];
  }
}
