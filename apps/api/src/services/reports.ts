import { randomBytes } from 'node:crypto';
import {
  isValidGtin,
  REPORT_STATUSES,
  type ItemStatus,
  type ReportCategory,
  type ReportStatus,
  type Verdict,
} from '@authentrace/core';
import type { Database } from '../db/client.js';
import type { Actor } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { AppError, forbidden, notFound } from '../lib/errors.js';
import { iso, normalizeCountry, reportVisibility } from './util.js';
import type { WebhookService } from './webhooks.js';

export interface ReportInput {
  gtin: string;
  lot?: string | undefined;
  serial?: string | undefined;
  category: ReportCategory;
  description: string;
  purchasePlace?: string | undefined;
  purchasedOn?: string | undefined;
  contact?: string | undefined;
  lang: 'en' | 'bn';
  /** The same anonymous device identifier the verification page sends; only its hash is kept. */
  deviceId: string;
  country?: string | undefined;
}

export interface ReportReceipt {
  reference: string;
  status: ReportStatus;
  createdAt: string;
  /** True when the same device already reported the same problem with this code today. */
  duplicate: boolean;
}

export interface ReportUpdateView {
  status: ReportStatus;
  note: string | null;
  by: string;
  at: string;
}

export interface ReportView {
  id: string;
  reference: string;
  category: ReportCategory;
  description: string;
  status: ReportStatus;
  gtin: string;
  lot: string | null;
  serial: string | null;
  productName: string | null;
  lotId: string | null;
  itemStatus: ItemStatus | null;
  verdict: Verdict | null;
  purchasePlace: string | null;
  purchasedOn: string | null;
  /** Shown only to those who handle reports (the brand owner, regulators, the platform operator). */
  contact: string | null;
  country: string | null;
  lang: 'en' | 'bn';
  createdAt: string;
  updatedAt: string;
  updates: ReportUpdateView[];
  /** Whether the caller may change the report's status. */
  canHandle: boolean;
}

interface ReportRow {
  id: string;
  reference: string;
  category: ReportCategory;
  description: string;
  status: ReportStatus;
  gtin: string;
  lot: string | null;
  serial: string | null;
  manufacturer_org_id: string | null;
  item_id: string | null;
  product_name: string | null;
  lot_id: string | null;
  item_status: ItemStatus | null;
  verdict: Verdict | null;
  purchase_place: string | null;
  purchased_on: string | null;
  contact: string | null;
  country: string | null;
  lang: 'en' | 'bn';
  created_at: Date;
  updated_at: Date;
  updates: Array<{ status: ReportStatus; note: string | null; by: string; at: string }>;
}

/** Crockford's base32: no I, L, O or U, so a reference survives being read over the phone. */
const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function newReference(): string {
  return `R-${Array.from(randomBytes(8), (byte) => REFERENCE_ALPHABET[byte & 31]).join('')}`;
}

/** Reports one device may file per day, whatever its IP address. */
const DAILY_DEVICE_LIMIT = 10;

const SELECT_REPORTS = `
  SELECT r.id, r.reference, r.category, r.description, r.status, r.gtin, r.lot, r.serial, r.manufacturer_org_id,
         r.item_id, r.verdict, r.purchase_place, r.purchased_on, r.contact, r.country, r.lang, r.created_at, r.updated_at,
         p.name AS product_name, i.batch_id AS lot_id, i.status AS item_status,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('status', u.status, 'note', u.note, 'by', us.name,
                                                       'at', u.created_at) ORDER BY u.id)
                   FROM report_updates u JOIN users us ON us.id = u.user_id
                   WHERE u.report_id = r.id), '[]'::jsonb) AS updates
  FROM reports r
  LEFT JOIN products p ON p.id = r.product_id
  LEFT JOIN items i ON i.id = r.item_id`;

/**
 * Consumer problem reports: filed anonymously from the verification page, routed to the brand
 * owner (and visible to regulators and the platform operator), and worked through with an
 * append-only status history.
 */
export class ReportService {
  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly webhooks: WebhookService,
  ) {}

  async submit(
    input: ReportInput,
    context: { countryHint?: string | undefined } = {},
  ): Promise<ReportReceipt> {
    const gtin = isValidGtin(input.gtin) ? input.gtin.padStart(14, '0') : input.gtin.trim().slice(0, 32);
    const lot = input.lot?.trim().slice(0, 64) || null;
    const serial = input.serial?.trim().slice(0, 64) || null;
    const deviceHash = this.vault.deviceHash(input.deviceId);

    const { rows: recent } = await this.db.query<{
      reference: string;
      status: ReportStatus;
      created_at: Date;
      same: boolean;
    }>(
      `SELECT reference, status, created_at,
              (gtin = $2 AND lot IS NOT DISTINCT FROM $3 AND serial IS NOT DISTINCT FROM $4 AND category = $5) AS same
       FROM reports WHERE device_hash = $1 AND created_at > now() - interval '1 day'
       ORDER BY created_at DESC`,
      [deviceHash, gtin, lot, serial, input.category],
    );
    const duplicate = recent.find((row) => row.same);
    if (duplicate) {
      return {
        reference: duplicate.reference,
        status: duplicate.status,
        createdAt: iso(duplicate.created_at),
        duplicate: true,
      };
    }
    if (recent.length >= DAILY_DEVICE_LIMIT) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many reports from this device today. Try again tomorrow.');
    }

    const { rows: links } = await this.db.query<{
      product_id: string | null;
      product_name: string | null;
      manufacturer_org_id: string | null;
      item_id: string | null;
      scan_id: string | null;
      verdict: Verdict | null;
    }>(
      `SELECT p.id AS product_id, p.name AS product_name, p.org_id AS manufacturer_org_id,
              (SELECT i.id FROM items i JOIN batches b ON b.id = i.batch_id
               WHERE b.product_id = p.id AND b.lot = $2 AND i.serial = $3) AS item_id,
              s.id AS scan_id, s.verdict
       FROM (SELECT 1) AS one
       LEFT JOIN products p ON p.gtin = $1
       LEFT JOIN LATERAL (
         SELECT id, verdict FROM scans
         WHERE gtin = $1 AND lot IS NOT DISTINCT FROM $2 AND serial IS NOT DISTINCT FROM $3 AND device_hash = $4
         ORDER BY created_at DESC LIMIT 1
       ) s ON true`,
      [gtin, lot, serial, deviceHash],
    );
    const link = links[0]!;
    const country = normalizeCountry(context.countryHint) ?? normalizeCountry(input.country);

    for (let attempt = 0; ; attempt += 1) {
      try {
        // The report and the webhook message announcing it are written together.
        const row = await this.db.transaction(async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            reference: string;
            status: ReportStatus;
            created_at: Date;
          }>(
            `INSERT INTO reports (reference, gtin, lot, serial, product_id, manufacturer_org_id, item_id, scan_id, verdict,
                                  category, description, purchase_place, purchased_on, contact, lang, device_hash, country)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
             RETURNING id, reference, status, created_at`,
            [
              newReference(),
              gtin,
              lot,
              serial,
              link.product_id,
              link.manufacturer_org_id,
              link.item_id,
              link.scan_id,
              link.verdict,
              input.category,
              input.description.trim(),
              input.purchasePlace?.trim() || null,
              input.purchasedOn ?? null,
              input.contact?.trim() || null,
              input.lang,
              deviceHash,
              country,
            ],
          );
          const created = rows[0]!;
          await this.webhooks.publish(
            tx,
            {
              type: 'report.created',
              // The reporter's contact details stay in the portal, where access to them is controlled.
              data: {
                reportId: created.id,
                reference: created.reference,
                category: input.category,
                status: created.status,
                description: input.description.trim(),
                gtin,
                lot,
                serial,
                productName: link.product_name,
                verdict: link.verdict,
                country,
                lang: input.lang,
                createdAt: iso(created.created_at),
              },
              portalPath: '/app/reports',
            },
            { gtin, itemId: link.item_id },
          );
          return created;
        });
        return {
          reference: row.reference,
          status: row.status,
          createdAt: iso(row.created_at),
          duplicate: false,
        };
      } catch (error) {
        // A reference collision (1 in 2^40 per pair) is retried with a fresh reference.
        const collided = (error as { code?: string }).code === '23505';
        if (!collided || attempt >= 2) throw error;
      }
    }
  }

  async list(
    actor: Actor,
    query: {
      status?: ReportStatus | undefined;
      category?: ReportCategory | undefined;
      limit: number;
      offset: number;
    },
  ) {
    const conditions = [reportVisibility(actor, '$1')];
    const params: unknown[] = [actor.orgId];
    if (query.status) {
      params.push(query.status);
      conditions.push(`r.status = $${params.length}`);
    }
    if (query.category) {
      params.push(query.category);
      conditions.push(`r.category = $${params.length}`);
    }
    const where = conditions.join(' AND ');

    const [{ rows: counts }, { rows: totals }, { rows }] = await Promise.all([
      this.db.query<{ status: ReportStatus; count: number }>(
        `SELECT r.status, count(*)::int AS count FROM reports r WHERE ${reportVisibility(actor, '$1')}
         GROUP BY r.status`,
        [actor.orgId],
      ),
      this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM reports r WHERE ${where}`, params),
      this.db.query<ReportRow>(
        `${SELECT_REPORTS} WHERE ${where}
         ORDER BY r.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.limit, query.offset],
      ),
    ]);

    const byStatus = Object.fromEntries(REPORT_STATUSES.map((status) => [status, 0])) as Record<
      ReportStatus,
      number
    >;
    for (const row of counts) byStatus[row.status] = row.count;
    return {
      total: totals[0]?.total ?? 0,
      byStatus,
      reports: rows.map((row) => this.toView(actor, row)),
    };
  }

  /** Moves a report through its workflow; every change is kept with its note. */
  async update(actor: Actor, id: string, input: { status: ReportStatus; note?: string | undefined }) {
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query<ReportRow>(
        `${SELECT_REPORTS} WHERE r.id = $1 AND ${reportVisibility(actor, '$2')} FOR UPDATE OF r`,
        [id, actor.orgId],
      );
      const report = rows[0];
      if (!report) throw notFound('Report');
      if (!this.canHandle(actor, report)) {
        throw forbidden('Only the brand owner or the platform operator can handle this report.');
      }
      const note = input.note?.trim() || null;
      if (input.status === report.status && !note) return this.toView(actor, report);

      await tx.query(`UPDATE reports SET status = $2, updated_at = now() WHERE id = $1`, [id, input.status]);
      await tx.query(
        `INSERT INTO report_updates (report_id, status, note, user_id) VALUES ($1, $2, $3, $4)`,
        [id, input.status, note, actor.userId],
      );
      const { rows: updated } = await tx.query<ReportRow>(`${SELECT_REPORTS} WHERE r.id = $1`, [id]);
      const current = updated[0]!;
      await this.webhooks.publish(
        tx,
        {
          type: 'report.updated',
          data: {
            reportId: id,
            reference: current.reference,
            category: current.category,
            status: current.status,
            previousStatus: report.status,
            note,
            gtin: current.gtin,
            lot: current.lot,
            serial: current.serial,
            productName: current.product_name,
            updatedAt: iso(current.updated_at),
          },
          portalPath: '/app/reports',
        },
        { gtin: current.gtin, itemId: current.item_id },
      );
      return this.toView(actor, current);
    });
  }

  /** Open reports the actor can see, for the dashboard. */
  async openCount(actor: Actor): Promise<number> {
    const { rows } = await this.db.query<{ open: number }>(
      `SELECT count(*)::int AS open FROM reports r
       WHERE r.status IN ('new', 'investigating') AND ${reportVisibility(actor, '$1')}`,
      [actor.orgId],
    );
    return rows[0]?.open ?? 0;
  }

  private canHandle(actor: Actor, report: Pick<ReportRow, 'manufacturer_org_id'>): boolean {
    if (actor.role === 'viewer') return false;
    if (actor.orgType === 'platform') return true;
    return actor.orgType === 'manufacturer' && report.manufacturer_org_id === actor.orgId;
  }

  private toView(actor: Actor, row: ReportRow): ReportView {
    const seesContact =
      actor.orgType === 'platform' ||
      actor.orgType === 'regulator' ||
      (actor.orgType === 'manufacturer' && row.manufacturer_org_id === actor.orgId);
    return {
      id: row.id,
      reference: row.reference,
      category: row.category,
      description: row.description,
      status: row.status,
      gtin: row.gtin,
      lot: row.lot,
      serial: row.serial,
      productName: row.product_name,
      lotId: row.lot_id,
      itemStatus: row.item_status,
      verdict: row.verdict,
      purchasePlace: row.purchase_place,
      purchasedOn: row.purchased_on,
      contact: seesContact ? row.contact : null,
      country: row.country,
      lang: row.lang,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      updates: row.updates.map((update) => ({
        status: update.status,
        note: update.note,
        by: update.by,
        at: iso(update.at),
      })),
      canHandle: this.canHandle(actor, row),
    };
  }
}
