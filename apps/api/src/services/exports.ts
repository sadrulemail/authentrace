import type { EventLocation, EventType, JsonObject } from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { unprocessable } from '../lib/errors.js';
import { lotVisibility } from './util.js';

/** The most rows one export may hold; FDA requests are scoped to a product and a date range. */
export const MAX_EXPORT_ROWS = 50_000;

/** AuthenTrace events that are FSMA 204 Critical Tracking Events (21 CFR 1.1340, 1.1345, 1.1350). */
const CTE: Partial<Record<EventType, string>> = {
  commissioned: 'Transformation',
  shipped: 'Shipping',
  received: 'Receiving',
};

/** Event data keys that name a reference document, and the document type they stand for. */
const REFERENCE_DOCUMENTS: ReadonlyArray<[key: string, type: string]> = [
  ['billOfLading', 'Bill of lading'],
  ['bol', 'Bill of lading'],
  ['invoice', 'Invoice'],
  ['purchaseOrder', 'Purchase order'],
  ['po', 'Purchase order'],
  ['asn', 'Advance shipping notice'],
  ['reference', 'Reference'],
];

export const FSMA_204_COLUMNS = [
  'Traceability Lot Code (TLC)',
  'Product Description',
  'GTIN',
  'Lot',
  'Critical Tracking Event',
  'Event Date',
  'Event Time (UTC)',
  'Quantity',
  'Unit of Measure',
  'Event Location',
  'Immediate Previous Source',
  'Immediate Subsequent Recipient',
  'TLC Source Location',
  'Reference Document Type',
  'Reference Document Number',
  'Case or Pallet (SSCC)',
  'Recorded By',
  'Event ID',
  'Event Hash',
] as const;

interface EventRow {
  id: string;
  type: EventType;
  occurred_at: Date;
  item_count: number;
  hash: string;
  location: Partial<EventLocation> | null;
  data: JsonObject | null;
  lot: string;
  facility: string | null;
  origin_country: string | null;
  gtin: string;
  product_name: string;
  manufacturer_name: string;
  actor_name: string;
  actor_country: string;
  recipient_name: string | null;
  recipient_country: string | null;
  source_name: string | null;
  source_country: string | null;
  source_location: Partial<EventLocation> | null;
  cancelled_units: number;
}

/**
 * A spreadsheet cell: quoted when needed (RFC 4180), and text that a spreadsheet would run as a
 * formula (=, +, -, @, tab, carriage return) is prefixed with an apostrophe (OWASP CSV injection).
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * "Organisation, place, CC": the location description the rule asks for, as far as it is recorded.
 * A place already named after the organisation ("FreshMart Superstore, Gulshan") is not prefixed again.
 */
function place(org: string, country: string | null, location: Partial<EventLocation> | null): string {
  const name = location?.name?.trim();
  const named = name ? (name.toLowerCase().includes(org.toLowerCase()) ? [name] : [org, name]) : [org];
  return [...named, (name && location?.country) || country].filter(Boolean).join(', ');
}

function referenceDocument(data: JsonObject | null): [string, string] | [null, null] {
  for (const [key, type] of REFERENCE_DOCUMENTS) {
    const value = data?.[key];
    if (typeof value === 'string' && value.trim()) return [type, value.trim()];
    if (typeof value === 'number') return [type, String(value)];
  }
  return [null, null];
}

/**
 * Regulatory exports. FSMA 204 (the FDA Food Traceability Rule) requires covered firms to give
 * FDA, on request and within 24 hours, an electronic sortable spreadsheet of the Key Data
 * Elements for each Critical Tracking Event (21 CFR 1.1455(c)(3)(ii)).
 */
export class ExportService {
  constructor(private readonly db: Queryable) {}

  async fsma204(
    actor: Actor,
    query: {
      lotId?: string | undefined;
      gtin?: string | undefined;
      from?: string | undefined;
      to?: string | undefined;
    },
  ): Promise<{ filename: string; csv: string; rows: number }> {
    const params: unknown[] = [actor.orgId, Object.keys(CTE)];
    const where = [lotVisibility(actor, '$1'), 'e.type = ANY($2::text[])'];
    if (query.lotId) {
      params.push(query.lotId);
      where.push(`b.id = $${params.length}`);
    } else {
      // The rule covers foods on the Food Traceability List; other products are left out.
      where.push(`p.category = 'food'`);
    }
    if (query.gtin) {
      params.push(query.gtin);
      where.push(`p.gtin = $${params.length}`);
    }
    if (query.from) {
      params.push(query.from);
      where.push(`e.occurred_at >= ($${params.length}::date)::timestamp AT TIME ZONE 'UTC'`);
    }
    if (query.to) {
      params.push(query.to);
      where.push(`e.occurred_at < ($${params.length}::date + 1)::timestamp AT TIME ZONE 'UTC'`);
    }
    params.push(MAX_EXPORT_ROWS + 1);

    const { rows } = await this.db.query<EventRow>(
      `SELECT e.id, e.type, e.occurred_at, e.item_count, e.hash,
              e.payload -> 'location' AS location, e.payload -> 'data' AS data,
              b.lot, b.facility, b.origin_country, p.gtin, p.name AS product_name, m.name AS manufacturer_name,
              a.name AS actor_name, a.country AS actor_country, r.name AS recipient_name, r.country AS recipient_country,
              src.name AS source_name, src.country AS source_country, src.location AS source_location,
              cancelled.units AS cancelled_units
       FROM events e
       JOIN batches b ON b.id = e.batch_id
       JOIN products p ON p.id = b.product_id
       JOIN organizations m ON m.id = p.org_id
       JOIN organizations a ON a.id = e.actor_org_id
       LEFT JOIN organizations r ON r.id = e.recipient_org_id
       -- For a receipt, the immediate previous source is whoever last shipped this lot to the receiver.
       LEFT JOIN LATERAL (
         SELECT so.name, so.country, s.payload -> 'location' AS location
         FROM events s JOIN organizations so ON so.id = s.actor_org_id
         WHERE e.type = 'received' AND s.batch_id = e.batch_id AND s.type = 'shipped'
           AND s.recipient_org_id = e.actor_org_id AND s.seq < e.seq
         ORDER BY s.seq DESC LIMIT 1
       ) src ON true
       -- Units whose shipment was cancelled before they arrived were never shipped.
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS units FROM event_items ei
         WHERE e.type = 'shipped' AND ei.event_id = e.id AND (
           SELECT n.type FROM event_items ni JOIN events n ON n.id = ni.event_id
           WHERE ni.item_id = ei.item_id AND n.seq > e.seq
             AND n.type IN ('shipped', 'received', 'shipment_cancelled')
           ORDER BY n.seq LIMIT 1) = 'shipment_cancelled'
       ) cancelled ON true
       WHERE ${where.join(' AND ')}
       ORDER BY p.gtin, b.lot, e.occurred_at, e.seq
       LIMIT $${params.length}`,
      params,
    );
    if (rows.length > MAX_EXPORT_ROWS) {
      throw unprocessable(
        `More than ${MAX_EXPORT_ROWS.toLocaleString('en')} events match: narrow the date range or choose a product.`,
      );
    }

    const lines = [FSMA_204_COLUMNS.map(csvCell).join(',')];
    for (const row of rows) {
      const units = row.item_count - row.cancelled_units;
      if (units === 0) continue;
      const occurredAt = new Date(row.occurred_at).toISOString();
      const [documentType, documentNumber] = referenceDocument(row.data);
      const tlcSource = [row.manufacturer_name, row.facility, row.origin_country].filter(Boolean).join(', ');
      const sscc = typeof row.data?.sscc === 'string' ? row.data.sscc : null;
      lines.push(
        [
          `(01)${row.gtin}(10)${row.lot}`,
          row.product_name,
          row.gtin,
          row.lot,
          CTE[row.type] ?? row.type,
          occurredAt.slice(0, 10),
          occurredAt,
          units,
          'each',
          place(row.actor_name, row.actor_country, row.location),
          row.source_name ? place(row.source_name, row.source_country, row.source_location) : null,
          row.recipient_name ? place(row.recipient_name, row.recipient_country, null) : null,
          tlcSource,
          documentType,
          documentNumber,
          sscc,
          row.actor_name,
          row.id,
          row.hash,
        ]
          .map(csvCell)
          .join(','),
      );
    }

    const scope = query.lotId && rows[0] ? `${rows[0].gtin}-${rows[0].lot}` : (query.gtin ?? 'food');
    const stamp = new Date().toISOString().slice(0, 10);
    // A byte order mark lets spreadsheet programs read UTF-8 (Bangla names, accents) correctly.
    return {
      filename: `fsma204-${scope.replace(/[^A-Za-z0-9._-]/g, '_')}-${stamp}.csv`,
      csv: `\uFEFF${lines.join('\r\n')}\r\n`,
      rows: lines.length - 1,
    };
  }
}
