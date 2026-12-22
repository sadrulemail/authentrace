import {
  EVENT_TYPE_INFO,
  type EventLocation,
  type ItemStatus,
  type JsonObject,
  type OrgType,
  type ProductCategory,
} from '@authentrace/core';
import type { Database } from '../db/client.js';
import type { Actor } from '../domain.js';
import { notFound } from '../lib/errors.js';
import type { CustodyService } from './custody.js';
import type { EventLedger, EventView } from './ledger.js';
import type { NfcService, NfcTagView } from './nfc.js';
import type { OwnershipService, OwnershipSummary, UnitCode } from './ownership.js';
import { iso, isoOrNull, lotVisibility } from './util.js';

export interface UnitView {
  id: string;
  serial: string;
  status: ItemStatus;
  holder: { id: string; name: string; type: OrgType };
  pendingRecipient: { id: string; name: string } | null;
  container: { id: string; sscc: string } | null;
  /** A consumer registered the scratch-off PIN on their phone. */
  pinRegistered: boolean;
  product: { id: string; name: string; gtin: string; category: ProductCategory };
  manufacturer: { id: string; name: string };
  lot: {
    id: string;
    lot: string;
    status: 'active' | 'recalled';
    expiresOn: string | null;
    recall: { reason: string; recalledAt: string } | null;
  };
  ownership: OwnershipSummary;
  /** The unit's secure NFC tag; shown to its manufacturer, regulators and the platform. */
  nfc: Omit<NfcTagView, 'serial'> | null;
  scans: { total: number; devices: number; flagged: number; lastAt: string | null };
  events: EventView[];
  permissions: { recordService: boolean; viewLot: boolean };
}

interface UnitRow {
  id: string;
  serial: string;
  status: ItemStatus;
  holder_id: string;
  holder_name: string;
  holder_type: OrgType;
  pending_id: string | null;
  pending_name: string | null;
  container_id: string | null;
  sscc: string | null;
  claimed_at: Date | null;
  lot_id: string;
  lot: string;
  lot_status: 'active' | 'recalled';
  expires_on: string | null;
  recall_reason: string | null;
  recalled_at: Date | null;
  product_id: string;
  product_name: string;
  gtin: string;
  category: ProductCategory;
  manufacturer_id: string;
  manufacturer_name: string;
  visible: boolean;
  lot_visible: boolean;
}

/** Who may record work on a unit after sale. */
const SERVICE_TYPES: readonly OrgType[] = EVENT_TYPE_INFO.repaired.allowedOrgTypes;

/**
 * One unit, looked up by the code on it: the portal's answer to "what is this pack?" for any
 * partner, and the workplace of repair and recycling partners, who record what they do to
 * units customers bring them.
 */
export class UnitService {
  constructor(
    private readonly db: Database,
    private readonly ledger: EventLedger,
    private readonly custody: CustodyService,
    private readonly ownership: OwnershipService,
    private readonly nfc: NfcService,
  ) {}

  async lookup(actor: Actor, code: UnitCode): Promise<UnitView> {
    // Repair and recycling partners see the sold units brought to them and those they worked on;
    // everybody else sees the units of the lots they can see.
    const serviceVisibility = `(i.status = 'sold' OR EXISTS (
        SELECT 1 FROM event_items vei JOIN events ve ON ve.id = vei.event_id
        WHERE vei.item_id = i.id AND ve.actor_org_id = $4::uuid))`;
    const visible = actor.orgType === 'service' ? serviceVisibility : lotVisibility(actor, '$4');
    const { rows } = await this.db.query<UnitRow>(
      `SELECT i.id, i.serial, i.status, i.claimed_at,
              h.id AS holder_id, h.name AS holder_name, h.type AS holder_type,
              r.id AS pending_id, r.name AS pending_name,
              c.id AS container_id, c.sscc,
              b.id AS lot_id, b.lot, b.status AS lot_status, b.expires_on, b.recall_reason, b.recalled_at,
              p.id AS product_id, p.name AS product_name, p.gtin, p.category,
              m.id AS manufacturer_id, m.name AS manufacturer_name,
              ${visible} AS visible, ${lotVisibility(actor, '$4')} AS lot_visible
       FROM items i
       JOIN batches b ON b.id = i.batch_id
       JOIN products p ON p.id = b.product_id
       JOIN organizations m ON m.id = p.org_id
       JOIN organizations h ON h.id = i.custodian_org_id
       LEFT JOIN organizations r ON r.id = i.pending_recipient_org_id
       LEFT JOIN containers c ON c.id = i.container_id
       WHERE p.gtin = $1 AND b.lot = $2 AND i.serial = $3`,
      [code.gtin, code.lot, code.serial, actor.orgId],
    );
    const row = rows[0];
    if (!row?.visible) throw notFound('Unit');

    const [events, ownership, scans] = await Promise.all([
      this.ledger.listForItem(this.db, row.id),
      this.ownership.summary(this.db, row.id),
      this.db.query<{ total: number; devices: number; flagged: number; last_at: Date | null }>(
        `SELECT count(*)::int AS total, count(DISTINCT device_hash)::int AS devices,
                count(*) FILTER (WHERE verdict IN ('suspicious', 'counterfeit'))::int AS flagged,
                max(created_at) AS last_at
         FROM scans WHERE item_id = $1`,
        [row.id],
      ),
    ]);
    const keyHolder =
      row.manufacturer_id === actor.orgId || actor.orgType === 'platform' || actor.orgType === 'regulator';
    const scan = scans.rows[0]!;
    return {
      id: row.id,
      serial: row.serial,
      status: row.status,
      holder: { id: row.holder_id, name: row.holder_name, type: row.holder_type },
      pendingRecipient:
        row.pending_id && row.pending_name ? { id: row.pending_id, name: row.pending_name } : null,
      container: row.container_id && row.sscc ? { id: row.container_id, sscc: row.sscc } : null,
      pinRegistered: row.claimed_at !== null,
      product: { id: row.product_id, name: row.product_name, gtin: row.gtin, category: row.category },
      manufacturer: { id: row.manufacturer_id, name: row.manufacturer_name },
      lot: {
        id: row.lot_id,
        lot: row.lot,
        status: row.lot_status,
        expiresOn: row.expires_on,
        recall:
          row.recall_reason && row.recalled_at
            ? { reason: row.recall_reason, recalledAt: iso(row.recalled_at) }
            : null,
      },
      ownership,
      nfc: keyHolder ? await this.nfc.forItem(this.db, row.id) : null,
      scans: {
        total: scan.total,
        devices: scan.devices,
        flagged: scan.flagged,
        lastAt: isoOrNull(scan.last_at),
      },
      events,
      permissions: {
        recordService:
          SERVICE_TYPES.includes(actor.orgType) && actor.role !== 'viewer' && row.status === 'sold',
        viewLot: row.lot_visible,
      },
    };
  }

  /** Records a repair, or the recycling of a unit at the end of its life. */
  async recordService(
    actor: Actor,
    code: UnitCode,
    input: {
      type: 'repaired' | 'recycled';
      occurredAt?: string | undefined;
      location?: EventLocation | undefined;
      data?: JsonObject | undefined;
    },
  ): Promise<UnitView> {
    const unit = await this.lookup(actor, code);
    await this.custody.record(actor, unit.lot.id, {
      type: input.type,
      serials: [unit.serial],
      occurredAt: input.occurredAt,
      location: input.location,
      data: input.data,
    });
    return this.lookup(actor, code);
  }
}
