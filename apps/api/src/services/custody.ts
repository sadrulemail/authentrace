import {
  EVENT_TYPE_INFO,
  requiresCustody,
  type EventLocation,
  type EventType,
  type ItemStatus,
  type JsonObject,
} from '@authentrace/core';
import type { Database, Queryable } from '../db/client.js';
import { CUSTODIAN_TYPES, type Actor } from '../domain.js';
import { badRequest, forbidden, unprocessable } from '../lib/errors.js';
import type { EventLedger, EventView, LockedLot } from './ledger.js';
import { lockLot } from './lots.js';
import type { OrganizationService } from './organizations.js';
import { assertCanWrite, HANDLED_STATUSES } from './util.js';

export interface RecordEventInput {
  type: EventType;
  recipientOrgId?: string | undefined;
  serials?: string[] | undefined;
  occurredAt?: string | undefined;
  location?: EventLocation | undefined;
  data?: JsonObject | undefined;
}

/** How a workflow (cases and pallets) narrows an event it appends inside its own transaction. */
export interface RecordInOptions {
  /** The recipient, already resolved by the caller (required for shipments). */
  recipient?: { id: string; name: string } | null;
  /**
   * The case or pallet the event is about. A `packed` event moves eligible loose units into it;
   * every other event applies only to the units inside it.
   */
  containerId?: string | undefined;
  /** Take only the first N eligible units (by serial) instead of all of them. */
  quantity?: number | undefined;
}

const NOT_FINAL: readonly ItemStatus[] = ['commissioned', 'in_transit', 'in_stock'];

/** Units packed in a case only move (or are sold) with the case, through the case workflow. */
const CASE_BOUND: readonly EventType[] = ['shipped', 'received', 'sold', 'unpacked'];

/** Which units of the lot the actor may apply an event of this type to. */
function eligibility(type: EventType, actor: Actor): { sql: string; statuses: readonly ItemStatus[] } {
  if (type === 'received') return { sql: 'i.pending_recipient_org_id = $2', statuses: ['in_transit'] };
  if (!requiresCustody(type, actor.orgType)) return { sql: '$2::uuid IS NOT NULL', statuses: NOT_FINAL };
  if (type === 'sold') return { sql: 'i.custodian_org_id = $2', statuses: ['in_stock'] };
  return { sql: 'i.custodian_org_id = $2', statuses: HANDLED_STATUSES };
}

/** The condition on `i.container_id`, and its parameter when it needs one. */
function containerRule(type: EventType, containerId: string | null): { sql: string; param?: string } {
  if (type === 'packed') return { sql: 'i.container_id IS NULL' };
  if (containerId) return { sql: 'i.container_id = $4', param: containerId };
  return { sql: CASE_BOUND.includes(type) ? 'i.container_id IS NULL' : 'TRUE' };
}

const NONE_ELIGIBLE: Partial<Record<EventType, string>> = {
  received: 'Nothing from this lot is in transit to your organisation.',
  sold: 'Your organisation holds no units of this lot in stock. Receive them first.',
};

/** Keys of `data` that only the platform's own workflows may set. */
const RESERVED_DATA_KEYS = ['sscc'];

/**
 * Records custody and handling events. Enforces who may do what: an organisation can only ship,
 * store, sell or decommission units it currently holds; only the named recipient can receive a
 * shipment; retailers sell; regulators may inspect or seize goods held by anyone. Units packed in
 * a case or pallet move with it (see ContainerService) until it is unpacked.
 */
export class CustodyService {
  constructor(
    private readonly db: Database,
    private readonly organizations: OrganizationService,
    private readonly ledger: EventLedger,
  ) {}

  async record(actor: Actor, lotId: string, input: RecordEventInput): Promise<EventView> {
    const info = EVENT_TYPE_INFO[input.type];
    if (!info.recordable) throw badRequest(`"${info.label}" events are created by their own workflow.`);
    const reserved = RESERVED_DATA_KEYS.filter((key) => input.data && key in input.data);
    if (reserved.length)
      throw badRequest(`"${reserved.join('", "')}" is set by the platform, not in event data.`);
    this.assertMayRecord(actor, input.type);
    const occurredAt = this.eventTime(input.occurredAt);

    const eventId = await this.db.transaction(async (tx) => {
      const recipient = info.requiresRecipient
        ? await this.resolveRecipient(tx, actor, input.recipientOrgId)
        : null;
      const { eventId: id } = await this.recordIn(tx, actor, lotId, { ...input, occurredAt }, { recipient });
      return id;
    });
    return this.ledger.get(this.db, eventId);
  }

  /** Whether the actor's organisation type and role allow recording this type of event at all. */
  assertMayRecord(actor: Actor, type: EventType): void {
    const info = EVENT_TYPE_INFO[type];
    if (!info.allowedOrgTypes.includes(actor.orgType)) {
      throw forbidden(`A ${actor.orgType} cannot record "${info.label}" events.`);
    }
    assertCanWrite(actor);
  }

  /** The event's time as ISO 8601: now when not given, and never in the future. */
  eventTime(value: string | undefined): string {
    const occurredAt = value ?? new Date().toISOString();
    if (Date.parse(occurredAt) > Date.now() + 5 * 60_000)
      throw unprocessable('An event cannot happen in the future.');
    return new Date(occurredAt).toISOString();
  }

  /**
   * Appends one event to a lot inside the caller's transaction and applies its custody change.
   * The caller has checked `assertMayRecord`, resolved the recipient and validated the time.
   */
  async recordIn(
    tx: Queryable,
    actor: Actor,
    lotId: string,
    input: RecordEventInput & { occurredAt: string },
    options: RecordInOptions = {},
  ): Promise<{ eventId: string; items: Array<{ id: string; serial: string }> }> {
    const lot = await lockLot(tx, lotId);
    const recipient = options.recipient ?? null;
    if (lot.status === 'recalled') this.assertAllowedWhileRecalled(input.type, lot, recipient?.id);

    const containerId = options.containerId ?? null;
    const items = await this.selectItems(tx, lot, actor, input, containerId, options.quantity);
    const signer = await this.organizations.signer(actor.orgId, tx);
    const { id } = await this.ledger.append(tx, {
      lot,
      type: input.type,
      actor: signer,
      recipient: recipient && { id: recipient.id, name: recipient.name },
      occurredAt: input.occurredAt,
      location: input.location ?? null,
      data: input.data ?? {},
      items,
      recordedBy: actor.userId,
    });
    await this.applyTransition(
      tx,
      input.type,
      items.map((item) => item.id),
      actor,
      recipient?.id ?? null,
      containerId,
    );
    return { eventId: id, items };
  }

  async resolveRecipient(tx: Queryable, actor: Actor, recipientId: string | undefined) {
    if (!recipientId) throw badRequest('Choose the partner the goods are shipped to.');
    if (recipientId === actor.orgId) throw unprocessable('You cannot ship to your own organisation.');
    const recipient = await this.organizations.get(recipientId, tx);
    if (!CUSTODIAN_TYPES.includes(recipient.type)) {
      throw unprocessable(
        'Goods can only be shipped to a manufacturer, distributor, logistics provider or retailer.',
      );
    }
    return recipient;
  }

  private assertAllowedWhileRecalled(type: EventType, lot: LockedLot, recipientId: string | undefined) {
    const returning = type === 'shipped' && recipientId === lot.manufacturerId;
    if (type === 'sold' || (type === 'shipped' && !returning)) {
      throw unprocessable(
        `Lot ${lot.lot} is recalled: its units can only be returned to the manufacturer, received, inspected or decommissioned.`,
      );
    }
  }

  private async selectItems(
    tx: Queryable,
    lot: LockedLot,
    actor: Actor,
    input: RecordEventInput,
    containerId: string | null,
    quantity: number | undefined,
  ) {
    const rule = eligibility(input.type, actor);
    const inContainer = containerRule(input.type, containerId);
    const { rows: eligible } = await tx.query<{ id: string; serial: string }>(
      `SELECT i.id, i.serial FROM items i
       WHERE i.batch_id = $1 AND ${rule.sql} AND i.status = ANY($3::text[]) AND ${inContainer.sql}
       ORDER BY i.serial`,
      [lot.id, actor.orgId, rule.statuses, ...(inContainer.param ? [inContainer.param] : [])],
    );
    if (!input.serials?.length) {
      if (eligible.length === 0) throw unprocessable(await this.noneEligible(tx, lot, actor, input.type));
      if (quantity !== undefined) {
        if (eligible.length < quantity) {
          throw unprocessable(
            `Only ${eligible.length} unit${eligible.length === 1 ? '' : 's'} of lot ${lot.lot} can be packed by your organisation.`,
          );
        }
        return eligible.slice(0, quantity);
      }
      return eligible;
    }
    const bySerial = new Map(eligible.map((item) => [item.serial, item]));
    const wanted = [...new Set(input.serials)];
    const missing = wanted.filter((serial) => !bySerial.has(serial));
    if (missing.length) {
      throw unprocessable(
        `${missing.length} of the selected units are not eligible: they are not held by (or shipped to) your organisation, they are packed in a case, or their status does not allow this event.`,
        { serials: missing.slice(0, 50) },
      );
    }
    return wanted.map((serial) => bySerial.get(serial)!);
  }

  /** Why nothing is eligible: points to the case when the units are packed. */
  private async noneEligible(tx: Queryable, lot: LockedLot, actor: Actor, type: EventType): Promise<string> {
    if (CASE_BOUND.includes(type) && type !== 'unpacked') {
      const { rows } = await tx.query<{ packed: number }>(
        `SELECT count(*)::int AS packed FROM items
         WHERE batch_id = $1 AND container_id IS NOT NULL
           AND (custodian_org_id = $2 OR pending_recipient_org_id = $2)`,
        [lot.id, actor.orgId],
      );
      if ((rows[0]?.packed ?? 0) > 0) {
        return 'The units of this lot your organisation holds are packed in cases or pallets: ship, receive or unpack the case instead.';
      }
    }
    return NONE_ELIGIBLE[type] ?? 'Your organisation holds no eligible units of this lot.';
  }

  private async applyTransition(
    tx: Queryable,
    type: EventType,
    itemIds: string[],
    actor: Actor,
    recipientId: string | null,
    containerId: string | null,
  ) {
    switch (type) {
      case 'shipped':
        await tx.query(
          `UPDATE items SET status = 'in_transit', pending_recipient_org_id = $2 WHERE id = ANY($1::uuid[])`,
          [itemIds, recipientId],
        );
        break;
      case 'received':
        await tx.query(
          `UPDATE items SET status = 'in_stock', custodian_org_id = $2, pending_recipient_org_id = NULL
           WHERE id = ANY($1::uuid[])`,
          [itemIds, actor.orgId],
        );
        break;
      case 'sold':
        await tx.query(`UPDATE items SET status = 'sold' WHERE id = ANY($1::uuid[])`, [itemIds]);
        break;
      case 'packed':
        await tx.query('UPDATE items SET container_id = $2 WHERE id = ANY($1::uuid[])', [
          itemIds,
          containerId,
        ]);
        break;
      case 'unpacked':
        await tx.query('UPDATE items SET container_id = NULL WHERE id = ANY($1::uuid[])', [itemIds]);
        break;
      case 'decommissioned': {
        // A unit taken out of circulation leaves its case; a case left empty is closed.
        const { rows: cases } = await tx.query<{ container_id: string }>(
          'SELECT DISTINCT container_id FROM items WHERE id = ANY($1::uuid[]) AND container_id IS NOT NULL',
          [itemIds],
        );
        await tx.query(
          `UPDATE items SET status = 'decommissioned', pending_recipient_org_id = NULL, container_id = NULL
           WHERE id = ANY($1::uuid[])`,
          [itemIds],
        );
        if (cases.length) {
          await tx.query(
            `UPDATE containers c SET status = 'unpacked', pending_recipient_org_id = NULL, unpacked_at = now(),
                    updated_at = now()
             WHERE c.id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM items i WHERE i.container_id = c.id)`,
            [cases.map((row) => row.container_id)],
          );
        }
        break;
      }
      default:
        // stored and inspected record what happened; custody does not change.
        break;
    }
  }
}
