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
import { assertCanWrite } from './util.js';

export interface RecordEventInput {
  type: EventType;
  recipientOrgId?: string | undefined;
  serials?: string[] | undefined;
  occurredAt?: string | undefined;
  location?: EventLocation | undefined;
  data?: JsonObject | undefined;
}

const HANDLED: readonly ItemStatus[] = ['commissioned', 'in_stock'];
const NOT_FINAL: readonly ItemStatus[] = ['commissioned', 'in_transit', 'in_stock'];

/** Which units of the lot the actor may apply an event of this type to. */
function eligibility(type: EventType, actor: Actor): { sql: string; statuses: readonly ItemStatus[] } {
  if (type === 'received') return { sql: 'i.pending_recipient_org_id = $2', statuses: ['in_transit'] };
  if (!requiresCustody(type, actor.orgType)) return { sql: '$2::uuid IS NOT NULL', statuses: NOT_FINAL };
  if (type === 'sold') return { sql: 'i.custodian_org_id = $2', statuses: ['in_stock'] };
  return { sql: 'i.custodian_org_id = $2', statuses: HANDLED };
}

const NONE_ELIGIBLE: Partial<Record<EventType, string>> = {
  received: 'Nothing from this lot is in transit to your organisation.',
  sold: 'Your organisation holds no units of this lot in stock. Receive them first.',
};

/**
 * Records custody and handling events. Enforces who may do what: an organisation can only ship,
 * store, sell or decommission units it currently holds; only the named recipient can receive a
 * shipment; retailers sell; regulators may inspect or seize goods held by anyone.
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
    if (!info.allowedOrgTypes.includes(actor.orgType)) {
      throw forbidden(`A ${actor.orgType} cannot record "${info.label}" events.`);
    }
    assertCanWrite(actor);
    const occurredAt = input.occurredAt ?? new Date().toISOString();
    if (Date.parse(occurredAt) > Date.now() + 5 * 60_000)
      throw unprocessable('An event cannot happen in the future.');

    const eventId = await this.db.transaction(async (tx) => {
      const lot = await lockLot(tx, lotId);
      const recipient = info.requiresRecipient
        ? await this.resolveRecipient(tx, actor, input.recipientOrgId)
        : null;
      if (lot.status === 'recalled') this.assertAllowedWhileRecalled(input.type, lot, recipient?.id);

      const items = await this.selectItems(tx, lot, actor, input);
      const signer = await this.organizations.signer(actor.orgId, tx);
      const { id } = await this.ledger.append(tx, {
        lot,
        type: input.type,
        actor: signer,
        recipient: recipient && { id: recipient.id, name: recipient.name },
        occurredAt: new Date(occurredAt).toISOString(),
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
      );
      return id;
    });
    return this.ledger.get(this.db, eventId);
  }

  private async resolveRecipient(tx: Queryable, actor: Actor, recipientId: string | undefined) {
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
        'This lot is recalled: its units can only be returned to the manufacturer, received, inspected or decommissioned.',
      );
    }
  }

  private async selectItems(tx: Queryable, lot: LockedLot, actor: Actor, input: RecordEventInput) {
    const rule = eligibility(input.type, actor);
    const { rows: eligible } = await tx.query<{ id: string; serial: string }>(
      `SELECT i.id, i.serial FROM items i
       WHERE i.batch_id = $1 AND ${rule.sql} AND i.status = ANY($3::text[])
       ORDER BY i.serial`,
      [lot.id, actor.orgId, rule.statuses],
    );
    if (!input.serials?.length) {
      if (eligible.length === 0) {
        throw unprocessable(
          NONE_ELIGIBLE[input.type] ?? 'Your organisation holds no eligible units of this lot.',
        );
      }
      return eligible;
    }
    const bySerial = new Map(eligible.map((item) => [item.serial, item]));
    const wanted = [...new Set(input.serials)];
    const missing = wanted.filter((serial) => !bySerial.has(serial));
    if (missing.length) {
      throw unprocessable(
        `${missing.length} of the selected units are not eligible: they are not held by (or shipped to) your organisation, or their status does not allow this event.`,
        { serials: missing.slice(0, 50) },
      );
    }
    return wanted.map((serial) => bySerial.get(serial)!);
  }

  private async applyTransition(
    tx: Queryable,
    type: EventType,
    itemIds: string[],
    actor: Actor,
    recipientId: string | null,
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
      case 'decommissioned':
        await tx.query(
          `UPDATE items SET status = 'decommissioned', pending_recipient_org_id = NULL WHERE id = ANY($1::uuid[])`,
          [itemIds],
        );
        break;
      default:
        // stored and inspected record what happened; custody does not change.
        break;
    }
  }
}
