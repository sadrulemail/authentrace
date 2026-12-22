import {
  AFTER_SALE_EVENTS,
  EVENT_TYPE_INFO,
  requiresCustody,
  type ContainerKind,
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
import type { Notifier } from './notifier.js';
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

const DAY_MS = 86_400_000;
/** Dates carry no time zone, and a calendar day starts and ends up to 14 hours apart around the world. */
const ZONE_SLACK_MS = 14 * 3_600_000;

const NOT_FINAL: readonly ItemStatus[] = ['commissioned', 'in_transit', 'in_stock'];

/** Units packed in a case only move (or are sold) with the case, through the case workflow. */
const CASE_BOUND: readonly EventType[] = ['shipped', 'received', 'sold', 'unpacked', 'shipment_cancelled'];

/** Which units of the lot the actor may apply an event of this type to. */
function eligibility(type: EventType, actor: Actor): { sql: string; statuses: readonly ItemStatus[] } {
  // Work on a sold unit a customer brings in: nobody in the supply chain holds it any more.
  if (isAfterSale(type)) return { sql: '$2::uuid IS NOT NULL', statuses: ['sold'] };
  if (type === 'received') return { sql: 'i.pending_recipient_org_id = $2', statuses: ['in_transit'] };
  if (!requiresCustody(type, actor.orgType)) return { sql: '$2::uuid IS NOT NULL', statuses: NOT_FINAL };
  if (type === 'sold') return { sql: 'i.custodian_org_id = $2', statuses: ['in_stock'] };
  // The sender holds goods until they are received, and a shop stays the last holder of what it sold.
  if (type === 'shipment_cancelled') return { sql: 'i.custodian_org_id = $2', statuses: ['in_transit'] };
  if (type === 'returned') return { sql: 'i.custodian_org_id = $2', statuses: ['sold'] };
  return { sql: 'i.custodian_org_id = $2', statuses: HANDLED_STATUSES };
}

function isAfterSale(type: EventType): boolean {
  return (AFTER_SALE_EVENTS as readonly EventType[]).includes(type);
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
  repaired: 'Only sold units can be repaired after sale.',
  recycled: 'Only sold units can be recycled: decommission unsold stock instead.',
  shipment_cancelled: 'Your organisation has no units of this lot on their way.',
};

/** Keys of `data` that name the shipment's paperwork, the most general first. */
const REFERENCE_KEYS = ['reference', 'asn', 'billOfLading', 'invoice', 'purchaseOrder'];

/** Keys of `data` that only the platform's own workflows may set. */
const RESERVED_DATA_KEYS = ['sscc'];

/** A unit an event was recorded for, with its holder and recipient as they were before the event. */
export interface AffectedItem {
  id: string;
  serial: string;
  custodian_org_id: string;
  pending_recipient_org_id: string | null;
}

/** Goods that were sent, arrived or were called back, as told to the other party. */
export interface ShipmentNotice {
  from: string;
  to: string;
  lots: Array<{ lotId: string; units: number }>;
  occurredAt: string;
  data?: JsonObject | undefined;
  /** The ledger event of loose units; a case has several, one per lot. */
  eventId?: string;
  container?: { id: string; sscc: string; kind: ContainerKind };
}

function countBy(items: AffectedItem[], key: 'custodian_org_id' | 'pending_recipient_org_id') {
  const counts = new Map<string, number>();
  for (const item of items) {
    const org = item[key];
    if (org) counts.set(org, (counts.get(org) ?? 0) + 1);
  }
  return [...counts];
}

/**
 * Records custody and handling events. Enforces who may do what: an organisation can only ship,
 * store, sell or decommission units it currently holds; only the named recipient can receive a
 * shipment, and only its sender cancel it; retailers sell, and take back what they sold;
 * regulators may inspect or seize goods held by anyone. Units packed in a case or pallet move
 * with it (see ContainerService) until it is unpacked.
 */
export class CustodyService {
  constructor(
    private readonly db: Database,
    private readonly organizations: OrganizationService,
    private readonly ledger: EventLedger,
    private readonly notifier: Notifier,
  ) {}

  async record(actor: Actor, lotId: string, input: RecordEventInput): Promise<EventView> {
    const eventId = await this.db.transaction((tx) => this.recordLoose(tx, actor, lotId, input));
    return this.ledger.get(this.db, eventId);
  }

  /**
   * Checks and records an event about loose units inside the caller's transaction, and tells the
   * other party about shipments. Returns the event's id.
   */
  async recordLoose(tx: Queryable, actor: Actor, lotId: string, input: RecordEventInput): Promise<string> {
    const info = EVENT_TYPE_INFO[input.type];
    if (!info.recordable) throw badRequest(`"${info.label}" events are created by their own workflow.`);
    const reserved = RESERVED_DATA_KEYS.filter((key) => input.data && key in input.data);
    if (reserved.length)
      throw badRequest(`"${reserved.join('", "')}" is set by the platform, not in event data.`);
    this.assertMayRecord(actor, input.type);
    // A customer brings back (or in) particular units: "every unit we sold" is never what is meant.
    if ((input.type === 'returned' || isAfterSale(input.type)) && !input.serials?.length) {
      throw badRequest(`List the serial numbers of the ${input.type} units.`);
    }
    if (input.type === 'repaired' && !(typeof input.data?.work === 'string' && input.data.work.trim())) {
      throw badRequest('Describe the work done in data.work, e.g. "Replaced the zip".');
    }
    const occurredAt = this.eventTime(input.occurredAt);

    const recipient = info.requiresRecipient
      ? await this.resolveRecipient(tx, actor, input.recipientOrgId)
      : null;
    const { eventId, items } = await this.recordIn(tx, actor, lotId, { ...input, occurredAt }, { recipient });

    const notice = (from: string, to: string, units: number): ShipmentNotice => ({
      from,
      to,
      lots: [{ lotId, units }],
      occurredAt,
      data: input.data,
      eventId,
    });
    if (input.type === 'shipped') {
      await this.announce(tx, 'shipment.sent', notice(actor.orgId, recipient!.id, items.length));
    } else if (input.type === 'received') {
      for (const [sender, units] of countBy(items, 'custodian_org_id')) {
        await this.announce(tx, 'shipment.received', notice(sender, actor.orgId, units));
      }
    } else if (input.type === 'shipment_cancelled') {
      for (const [receiver, units] of countBy(items, 'pending_recipient_org_id')) {
        await this.announce(tx, 'shipment.cancelled', notice(actor.orgId, receiver, units));
      }
    }
    return eventId;
  }

  /** Tells the other party about a shipment: the receiver when it is sent or cancelled, the sender when it arrives. */
  async announce(
    tx: Queryable,
    type: 'shipment.sent' | 'shipment.received' | 'shipment.cancelled',
    shipment: ShipmentNotice,
  ): Promise<void> {
    const { rows: parties } = await tx.query<{ id: string; name: string }>(
      'SELECT id, name FROM organizations WHERE id = ANY ($1::uuid[])',
      [[shipment.from, shipment.to]],
    );
    const party = (id: string) => ({ id, name: parties.find((org) => org.id === id)?.name ?? '' });
    const { rows } = await tx.query<{ id: string; lot: string; gtin: string; name: string }>(
      `SELECT b.id, b.lot, p.gtin, p.name FROM batches b JOIN products p ON p.id = b.product_id
       WHERE b.id = ANY ($1::uuid[]) ORDER BY p.name, b.lot`,
      [shipment.lots.map((lot) => lot.lotId)],
    );
    const unitsOf = new Map(shipment.lots.map((lot) => [lot.lotId, lot.units]));
    const reference = REFERENCE_KEYS.map((key) => shipment.data?.[key]).find(
      (value) => typeof value === 'string' && value.trim() !== '',
    );
    await this.notifier.publish(
      tx,
      {
        type,
        data: {
          eventId: shipment.eventId ?? null,
          containerId: shipment.container?.id ?? null,
          sscc: shipment.container?.sscc ?? null,
          kind: shipment.container?.kind ?? 'units',
          from: party(shipment.from),
          to: party(shipment.to),
          units: shipment.lots.reduce((sum, lot) => sum + lot.units, 0),
          summary: rows.length === 1 ? `${rows[0]!.name}, lot ${rows[0]!.lot}` : `${rows.length} lots`,
          lots: rows.map((row) => ({
            lotId: row.id,
            lot: row.lot,
            gtin: row.gtin,
            productName: row.name,
            units: unitsOf.get(row.id) ?? 0,
          })),
          reference: reference ?? null,
          occurredAt: shipment.occurredAt,
        },
        portalPath: type === 'shipment.received' ? '/app/shipments?direction=outgoing' : '/app/shipments',
      },
      { orgIds: [type === 'shipment.received' ? shipment.from : shipment.to] },
    );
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
  ): Promise<{ eventId: string; items: AffectedItem[] }> {
    const lot = await lockLot(tx, lotId);
    const recipient = options.recipient ?? null;
    if (lot.status === 'recalled') this.assertAllowedWhileRecalled(input.type, lot, recipient?.id);
    this.assertPlausibleTime(input.type, lot, input.occurredAt);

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

  /** Nothing happens to a unit before it is made, and nobody sells one after its expiry date. */
  private assertPlausibleTime(type: EventType, lot: LockedLot, occurredAt: string) {
    const at = Date.parse(occurredAt);
    if (at < Date.parse(lot.manufacturedOn) - ZONE_SLACK_MS) {
      throw unprocessable(
        `Lot ${lot.lot} was made on ${lot.manufacturedOn}: an event cannot have happened before that.`,
      );
    }
    if (type === 'sold' && lot.expiresOn && at >= Date.parse(lot.expiresOn) + DAY_MS + ZONE_SLACK_MS) {
      throw unprocessable(
        `Lot ${lot.lot} expired on ${lot.expiresOn}: expired units cannot be sold. Return or decommission them.`,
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
    const { rows: eligible } = await tx.query<AffectedItem>(
      `SELECT i.id, i.serial, i.custodian_org_id, i.pending_recipient_org_id FROM items i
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
      case 'shipment_cancelled':
        // Back to what it was: new goods, unless a partner received the unit before.
        await tx.query(
          `UPDATE items i SET pending_recipient_org_id = NULL, status = CASE WHEN EXISTS (
             SELECT 1 FROM event_items ei JOIN events e ON e.id = ei.event_id
             WHERE ei.item_id = i.id AND e.type = 'received') THEN 'in_stock' ELSE 'commissioned' END
           WHERE i.id = ANY($1::uuid[])`,
          [itemIds],
        );
        break;
      case 'returned':
        // The next customer can register the unit with its PIN again; the last one owns it no more.
        await tx.query(
          `UPDATE items SET status = 'in_stock', claimed_at = NULL, claimed_device_hash = NULL
           WHERE id = ANY($1::uuid[])`,
          [itemIds],
        );
        await endOwnership(tx, itemIds, 'returned');
        break;
      case 'recycled':
        // The end of the unit's life: its code must never be seen again.
        await tx.query(
          `UPDATE items SET status = 'decommissioned', pending_recipient_org_id = NULL, container_id = NULL
           WHERE id = ANY($1::uuid[])`,
          [itemIds],
        );
        await endOwnership(tx, itemIds, 'recycled');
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
        // stored, inspected and repaired record what happened; custody does not change.
        break;
    }
  }
}

/** Ends the registered ownership of units that left their owners for good. */
async function endOwnership(tx: Queryable, itemIds: string[], reason: 'returned' | 'recycled') {
  await tx.query(
    `UPDATE ownerships SET ended_at = now(), end_reason = $2, transfer_code_hash = NULL, transfer_expires_at = NULL
     WHERE item_id = ANY($1::uuid[]) AND ended_at IS NULL`,
    [itemIds, reason],
  );
}
