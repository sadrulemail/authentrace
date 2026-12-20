import {
  FLAGGED_VERDICTS,
  ITEM_STATUSES,
  VERDICTS,
  type EventType,
  type ItemStatus,
  type ReasonCode,
  type Verdict,
} from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { iso, lotVisibility, reportVisibility, scanVisibility } from './util.js';

const DAY_MS = 86_400_000;
/** How many countries and products the analytics list. */
const TOP = 10;

export const ANALYTICS_PERIODS = [30, 90, 365] as const;
export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number];

interface ScanCounts {
  total: number;
  flagged: number;
}

export interface AlertView {
  id: string;
  verdict: Verdict;
  reasons: Array<{ code: string; verdict: Verdict; message: string }>;
  gtin: string;
  lot: string | null;
  serial: string | null;
  productName: string | null;
  lotId: string | null;
  itemStatus: ItemStatus | null;
  signatureStatus: string;
  country: string | null;
  lat: number | null;
  lng: number | null;
  device: string;
  scannedAt: string;
}

/** Dashboard figures, scan analytics and counterfeit alerts, scoped to what the caller's organisation may see. */
export class InsightService {
  constructor(private readonly db: Queryable) {}

  async alerts(actor: Actor, query: { verdict?: Verdict | undefined; limit: number; offset: number }) {
    const params: unknown[] = [actor.orgId, query.verdict ? [query.verdict] : FLAGGED_VERDICTS];
    const where = `s.verdict = ANY($2::text[]) AND ${scanVisibility(actor, '$1')}`;
    const { rows: totals } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM scans s WHERE ${where}`,
      params,
    );
    const { rows } = await this.db.query<{
      id: string;
      verdict: Verdict;
      reasons: AlertView['reasons'];
      gtin: string;
      lot: string | null;
      serial: string | null;
      product_name: string | null;
      lot_id: string | null;
      item_status: ItemStatus | null;
      signature_status: string;
      country: string | null;
      lat: number | null;
      lng: number | null;
      device: string;
      created_at: Date;
    }>(
      `SELECT s.id, s.verdict, s.reasons, s.gtin, s.lot, s.serial, s.signature_status, s.country, s.lat, s.lng,
              left(s.device_hash, 8) AS device, s.created_at,
              p.name AS product_name, i.batch_id AS lot_id, i.status AS item_status
       FROM scans s
       LEFT JOIN items i ON i.id = s.item_id
       LEFT JOIN products p ON p.gtin = s.gtin
       WHERE ${where}
       ORDER BY s.created_at DESC LIMIT $3 OFFSET $4`,
      [...params, query.limit, query.offset],
    );
    return {
      total: totals[0]?.total ?? 0,
      alerts: rows.map((row): AlertView => ({
        id: row.id,
        verdict: row.verdict,
        reasons: row.reasons,
        gtin: row.gtin,
        lot: row.lot,
        serial: row.serial,
        productName: row.product_name,
        lotId: row.lot_id,
        itemStatus: row.item_status,
        signatureStatus: row.signature_status,
        country: row.country,
        lat: row.lat,
        lng: row.lng,
        device: row.device,
        scannedAt: iso(row.created_at),
      })),
    };
  }

  /**
   * Consumer scans over a period: how many, when, where, of which products and why they were
   * flagged, next to the same length of time before it. Days and weeks (Monday to Sunday) are in UTC.
   */
  async scanAnalytics(actor: Actor, query: { days: AnalyticsPeriod; productId?: string | undefined }) {
    const weekly = query.days > 90;
    const stepDays = weekly ? 7 : 1;
    const steps = weekly ? Math.ceil(query.days / 7) : query.days;
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const lastStep = weekly ? today - ((now.getUTCDay() + 6) % 7) * DAY_MS : today;
    const from = lastStep - (steps - 1) * stepDays * DAY_MS;
    const before = from - (now.getTime() - from);

    const scope = `${scanVisibility(actor, '$1')}
      AND ($2::uuid IS NULL OR s.gtin = (SELECT gtin FROM products WHERE id = $2::uuid))`;
    const during = `${scope} AND s.created_at >= $3::timestamptz AND s.created_at < $4::timestamptz`;
    const counts = `count(*)::int AS total,
      count(*) FILTER (WHERE s.verdict IN ('suspicious', 'counterfeit'))::int AS flagged`;
    const who = [actor.orgId, query.productId ?? null];
    const params = [...who, new Date(from).toISOString(), now.toISOString()];

    const [totals, previous, series, countries, products, reasons] = await Promise.all([
      this.db.query<ScanCounts & { devices: number; countries: number; units: number }>(
        `SELECT ${counts}, count(DISTINCT s.device_hash)::int AS devices,
                count(DISTINCT s.country)::int AS countries, count(DISTINCT s.item_id)::int AS units
         FROM scans s WHERE ${during}`,
        params,
      ),
      this.db.query<ScanCounts>(`SELECT ${counts} FROM scans s WHERE ${during}`, [
        ...who,
        new Date(before).toISOString(),
        new Date(from).toISOString(),
      ]),
      this.db.query<ScanCounts & { start: string }>(
        `SELECT to_char(date_trunc('${weekly ? 'week' : 'day'}', s.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS start,
                ${counts}
         FROM scans s WHERE ${during} GROUP BY 1`,
        params,
      ),
      this.db.query<ScanCounts & { country: string | null }>(
        `SELECT s.country, ${counts} FROM scans s WHERE ${during}
         GROUP BY s.country ORDER BY total DESC, s.country LIMIT ${TOP}`,
        params,
      ),
      this.db.query<ScanCounts & { gtin: string; id: string | null; name: string | null }>(
        `SELECT s.gtin, p.id, p.name, ${counts} FROM scans s LEFT JOIN products p ON p.gtin = s.gtin
         WHERE ${during} GROUP BY s.gtin, p.id, p.name ORDER BY total DESC, s.gtin LIMIT ${TOP}`,
        params,
      ),
      this.db.query<{ code: ReasonCode; scans: number }>(
        `SELECT r ->> 'code' AS code, count(DISTINCT s.id)::int AS scans
         FROM scans s CROSS JOIN LATERAL jsonb_array_elements(s.reasons) r
         WHERE ${during} AND r ->> 'verdict' IN ('suspicious', 'counterfeit')
         GROUP BY 1 ORDER BY scans DESC, code`,
        params,
      ),
    ]);

    const byStart = new Map(series.rows.map((row) => [row.start, row]));
    return {
      days: query.days,
      unit: weekly ? ('week' as const) : ('day' as const),
      from: new Date(from).toISOString(),
      to: now.toISOString(),
      totals: totals.rows[0] ?? { total: 0, flagged: 0, devices: 0, countries: 0, units: 0 },
      previous: previous.rows[0] ?? { total: 0, flagged: 0 },
      series: Array.from({ length: steps }, (_, index) => {
        const start = new Date(from + index * stepDays * DAY_MS).toISOString().slice(0, 10);
        const row = byStart.get(start);
        return { start, total: row?.total ?? 0, flagged: row?.flagged ?? 0 };
      }),
      /** The ten with the most scans. `country` is null where the scan carried none. */
      countries: countries.rows,
      products: products.rows.map(({ id, ...row }) => ({ productId: id, ...row })),
      reasons: reasons.rows,
    };
  }

  async stats(actor: Actor) {
    const params = [actor.orgId];
    const lots = lotVisibility(actor, '$1');
    const scans = scanVisibility(actor, '$1');

    const [catalogue, items, events, verdicts, daily, anchors, recent, alerts, reports] = await Promise.all([
      this.db.query<{ products: number; lots: number; recalled_lots: number }>(
        `SELECT (SELECT count(*)::int FROM products p
                  WHERE ${actor.orgType === 'manufacturer' ? 'p.org_id = $1' : `EXISTS (SELECT 1 FROM batches b WHERE b.product_id = p.id AND ${lots})`}) AS products,
                count(*)::int AS lots,
                count(*) FILTER (WHERE b.status = 'recalled')::int AS recalled_lots
         FROM batches b JOIN products p ON p.id = b.product_id WHERE ${lots}`,
        params,
      ),
      this.db.query<{ status: ItemStatus; count: number }>(
        `SELECT i.status, count(*)::int AS count
         FROM items i JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
         WHERE ${lots} GROUP BY i.status`,
        params,
      ),
      this.db.query<{ total: number; last30: number }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE e.occurred_at > now() - interval '30 days')::int AS last30
         FROM events e JOIN batches b ON b.id = e.batch_id JOIN products p ON p.id = b.product_id WHERE ${lots}`,
        params,
      ),
      this.db.query<{ verdict: Verdict; count: number }>(
        `SELECT s.verdict, count(*)::int AS count FROM scans s WHERE ${scans} GROUP BY s.verdict`,
        params,
      ),
      this.db.query<{ day: string; total: number; flagged: number }>(
        `SELECT to_char(date_trunc('day', s.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
                count(*)::int AS total,
                count(*) FILTER (WHERE s.verdict IN ('suspicious', 'counterfeit'))::int AS flagged
         FROM scans s WHERE s.created_at > now() - interval '14 days' AND ${scans}
         GROUP BY 1 ORDER BY 1`,
        params,
      ),
      this.db.query<{ onchain: number; offchain: number; pending: number }>(
        `SELECT count(*) FILTER (WHERE status = 'onchain')::int AS onchain,
                count(*) FILTER (WHERE status = 'offchain')::int AS offchain,
                (SELECT count(*)::int FROM events WHERE anchor_id IS NULL) AS pending
         FROM anchors`,
      ),
      this.db.query<{
        id: string;
        type: EventType;
        occurred_at: Date;
        item_count: number;
        actor_name: string;
        recipient_name: string | null;
        product_name: string;
        lot: string;
        lot_id: string;
        anchored: boolean;
      }>(
        `SELECT e.id, e.type, e.occurred_at, e.item_count, ao.name AS actor_name, ro.name AS recipient_name,
                p.name AS product_name, b.lot, b.id AS lot_id, e.anchor_id IS NOT NULL AS anchored
         FROM events e
         JOIN batches b ON b.id = e.batch_id
         JOIN products p ON p.id = b.product_id
         JOIN organizations ao ON ao.id = e.actor_org_id
         LEFT JOIN organizations ro ON ro.id = e.recipient_org_id
         WHERE ${lots} ORDER BY e.seq DESC LIMIT 8`,
        params,
      ),
      this.alerts(actor, { limit: 5, offset: 0 }),
      this.db.query<{ open: number; new: number }>(
        `SELECT count(*) FILTER (WHERE r.status IN ('new', 'investigating'))::int AS open,
                count(*) FILTER (WHERE r.status = 'new')::int AS new
         FROM reports r WHERE ${reportVisibility(actor, '$1')}`,
        params,
      ),
    ]);

    const itemCounts = Object.fromEntries(ITEM_STATUSES.map((status) => [status, 0])) as Record<
      ItemStatus,
      number
    >;
    for (const row of items.rows) itemCounts[row.status] = row.count;
    const verdictCounts = Object.fromEntries(VERDICTS.map((verdict) => [verdict, 0])) as Record<
      Verdict,
      number
    >;
    for (const row of verdicts.rows) verdictCounts[row.verdict] = row.count;

    const byDay = new Map(daily.rows.map((row) => [row.day, row]));
    const last14Days = Array.from({ length: 14 }, (_, index) => {
      const day = new Date(Date.now() - (13 - index) * 86_400_000).toISOString().slice(0, 10);
      const row = byDay.get(day);
      return { day, total: row?.total ?? 0, flagged: row?.flagged ?? 0 };
    });

    return {
      products: catalogue.rows[0]?.products ?? 0,
      lots: catalogue.rows[0]?.lots ?? 0,
      recalledLots: catalogue.rows[0]?.recalled_lots ?? 0,
      items: { total: Object.values(itemCounts).reduce((a, b) => a + b, 0), byStatus: itemCounts },
      events: { total: events.rows[0]?.total ?? 0, last30Days: events.rows[0]?.last30 ?? 0 },
      scans: {
        total: Object.values(verdictCounts).reduce((a, b) => a + b, 0),
        byVerdict: verdictCounts,
        last14Days,
      },
      anchors: {
        onchain: anchors.rows[0]?.onchain ?? 0,
        offchain: anchors.rows[0]?.offchain ?? 0,
        pendingEvents: anchors.rows[0]?.pending ?? 0,
      },
      recentEvents: recent.rows.map((row) => ({
        id: row.id,
        type: row.type,
        occurredAt: iso(row.occurred_at),
        itemCount: row.item_count,
        actorName: row.actor_name,
        recipientName: row.recipient_name,
        productName: row.product_name,
        lot: row.lot,
        lotId: row.lot_id,
        anchored: row.anchored,
      })),
      recentAlerts: alerts.alerts,
      reports: { open: reports.rows[0]?.open ?? 0, new: reports.rows[0]?.new ?? 0 },
    };
  }
}
