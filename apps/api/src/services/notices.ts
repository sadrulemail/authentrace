import type { NoticeKind, OrgType, ProductCategory, RecallSeverity } from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { assertCanWrite, iso, isoOrNull, likePattern } from './util.js';

export interface NoticeView {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  url: string | null;
  publishedAt: string;
  withdrawnAt: string | null;
  publisher: { id: string; name: string; type: OrgType };
  product: { id: string; name: string; gtin: string };
}

/** A notice as consumers see it: who published it, not who in that organisation. */
export type PublicNotice = Pick<NoticeView, 'id' | 'kind' | 'title' | 'body' | 'url' | 'publishedAt'> & {
  publisher: { name: string; type: OrgType };
};

export interface CreateNoticeInput {
  kind: NoticeKind;
  title: string;
  body: string;
  url?: string | null | undefined;
}

/** One entry of the public safety alerts list: a recalled lot or a published notice. */
export interface PublicAlert {
  kind: 'recall' | NoticeKind;
  id: string;
  at: string;
  product: { name: string; gtin: string; category: ProductCategory };
  manufacturer: { name: string; country: string };
  /** Recalls: the lot recalled. */
  lot: string | null;
  /** Recalls: the reason. Notices: the title. */
  title: string;
  /** Recalls: what people should do. Notices: the text. */
  body: string | null;
  severity: RecallSeverity | null;
  url: string | null;
  publisher: string;
}

export interface WatchedLotStatus {
  gtin: string;
  lot: string;
  recall: {
    reason: string;
    recalledAt: string;
    severity: RecallSeverity | null;
    action: string | null;
  } | null;
  notices: Array<Pick<PublicNotice, 'kind' | 'title' | 'publishedAt'>>;
}

interface NoticeRow {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  url: string | null;
  published_at: Date;
  withdrawn_at: Date | null;
  org_id: string;
  org_name: string;
  org_type: OrgType;
  product_id: string;
  product_name: string;
  gtin: string;
}

const NOTICE_SELECT = `
  SELECT n.id, n.kind, n.title, n.body, n.url, n.published_at, n.withdrawn_at,
         o.id AS org_id, o.name AS org_name, o.type AS org_type,
         p.id AS product_id, p.name AS product_name, p.gtin
  FROM product_notices n
  JOIN organizations o ON o.id = n.org_id
  JOIN products p ON p.id = n.product_id`;

function toView(row: NoticeRow): NoticeView {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    url: row.url,
    publishedAt: iso(row.published_at),
    withdrawnAt: isoOrNull(row.withdrawn_at),
    publisher: { id: row.org_id, name: row.org_name, type: row.org_type },
    product: { id: row.product_id, name: row.product_name, gtin: row.gtin },
  };
}

function toPublic(view: NoticeView): PublicNotice {
  return {
    id: view.id,
    kind: view.kind,
    title: view.title,
    body: view.body,
    url: view.url,
    publishedAt: view.publishedAt,
    publisher: { name: view.publisher.name, type: view.publisher.type },
  };
}

/**
 * Public counterfeit warnings and safety notices about products, and the public safety alerts
 * list (recalled lots and active notices) consumers can browse without scanning anything.
 */
export class NoticeService {
  constructor(private readonly db: Queryable) {}

  /** The manufacturer warns about its own products; a regulator about any product. */
  async create(actor: Actor, productId: string, input: CreateNoticeInput): Promise<NoticeView> {
    const product = await this.product(actor, productId);
    if (actor.orgType === 'manufacturer' ? product.org_id !== actor.orgId : actor.orgType !== 'regulator') {
      throw forbidden('Only the manufacturer of a product or a regulator can publish notices about it.');
    }
    assertCanWrite(actor);
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO product_notices (product_id, org_id, kind, title, body, url, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        productId,
        actor.orgId,
        input.kind,
        input.title.trim(),
        input.body.trim(),
        input.url ?? null,
        actor.userId,
      ],
    );
    return this.get(rows[0]!.id);
  }

  /** Takes a notice off the public pages. It stays on record. */
  async withdraw(actor: Actor, noticeId: string): Promise<NoticeView> {
    const notice = await this.get(noticeId);
    const { rows } = await this.db.query<{ org_id: string }>('SELECT org_id FROM products WHERE id = $1', [
      notice.product.id,
    ]);
    const allowed =
      notice.publisher.id === actor.orgId || rows[0]?.org_id === actor.orgId || actor.orgType === 'platform';
    if (!allowed) {
      if (actor.orgType === 'manufacturer') throw notFound('Notice');
      throw forbidden('Only the organisation that published a notice, or the manufacturer, can withdraw it.');
    }
    assertCanWrite(actor);
    if (notice.withdrawnAt) throw conflict('This notice was already withdrawn.');
    await this.db.query('UPDATE product_notices SET withdrawn_at = now(), withdrawn_by = $2 WHERE id = $1', [
      noticeId,
      actor.userId,
    ]);
    return this.get(noticeId);
  }

  /** Every notice about a product, withdrawn ones included, newest first. */
  async listForProduct(actor: Actor, productId: string): Promise<NoticeView[]> {
    await this.product(actor, productId);
    const { rows } = await this.db.query<NoticeRow>(
      `${NOTICE_SELECT} WHERE n.product_id = $1 ORDER BY n.published_at DESC, n.id`,
      [productId],
    );
    return rows.map(toView);
  }

  /** The notices in force for a product, as consumers see them. */
  async active(db: Queryable, productId: string): Promise<PublicNotice[]> {
    const { rows } = await db.query<NoticeRow>(
      `${NOTICE_SELECT} WHERE n.product_id = $1 AND n.withdrawn_at IS NULL ORDER BY n.published_at DESC, n.id`,
      [productId],
    );
    return rows.map((row) => toPublic(toView(row)));
  }

  /** Recalled lots and notices in force, newest first, for the public safety alerts page. */
  async publicAlerts(query: {
    q?: string | undefined;
    kind?: PublicAlert['kind'] | undefined;
    limit: number;
    offset: number;
  }): Promise<{ total: number; alerts: PublicAlert[] }> {
    const search = query.q?.trim() ? likePattern(query.q.trim()) : null;
    const alerts = `
      WITH alerts AS (
        SELECT 'recall' AS kind, b.id::text AS id, b.recalled_at AS at, p.name AS product_name, p.gtin,
               p.category, o.name AS manufacturer_name, o.country AS manufacturer_country, b.lot,
               b.recall_reason AS title, b.recall_action AS body, b.recall_severity AS severity,
               b.recall_notice_url AS url, ro.name AS publisher
        FROM batches b
        JOIN products p ON p.id = b.product_id
        JOIN organizations o ON o.id = p.org_id
        LEFT JOIN LATERAL (
          SELECT ao.name FROM events e JOIN organizations ao ON ao.id = e.actor_org_id
          WHERE e.batch_id = b.id AND e.type = 'recalled' ORDER BY e.seq DESC LIMIT 1
        ) ro ON TRUE
        WHERE b.status = 'recalled'
        UNION ALL
        SELECT n.kind, n.id::text, n.published_at, p.name, p.gtin, p.category, o.name, o.country, NULL,
               n.title, n.body, NULL, n.url, po.name
        FROM product_notices n
        JOIN products p ON p.id = n.product_id
        JOIN organizations o ON o.id = p.org_id
        JOIN organizations po ON po.id = n.org_id
        WHERE n.withdrawn_at IS NULL
      )`;
    const where = `WHERE ($1::text IS NULL OR product_name ILIKE $1 OR gtin LIKE $1 OR title ILIKE $1)
                     AND ($2::text IS NULL OR kind = $2)`;
    const { rows: totals } = await this.db.query<{ total: number }>(
      `${alerts} SELECT count(*)::int AS total FROM alerts ${where}`,
      [search, query.kind ?? null],
    );
    const { rows } = await this.db.query<{
      kind: PublicAlert['kind'];
      id: string;
      at: Date;
      product_name: string;
      gtin: string;
      category: ProductCategory;
      manufacturer_name: string;
      manufacturer_country: string;
      lot: string | null;
      title: string;
      body: string | null;
      severity: RecallSeverity | null;
      url: string | null;
      publisher: string | null;
    }>(`${alerts} SELECT * FROM alerts ${where} ORDER BY at DESC, id LIMIT $3 OFFSET $4`, [
      search,
      query.kind ?? null,
      query.limit,
      query.offset,
    ]);
    return {
      total: totals[0]?.total ?? 0,
      alerts: rows.map((row) => ({
        kind: row.kind,
        id: row.id,
        at: iso(row.at),
        product: { name: row.product_name, gtin: row.gtin, category: row.category },
        manufacturer: { name: row.manufacturer_name, country: row.manufacturer_country },
        lot: row.lot,
        title: row.title,
        body: row.body,
        severity: row.severity,
        url: row.url,
        publisher: row.publisher ?? row.manufacturer_name,
      })),
    };
  }

  /**
   * Recalls and warnings for the lots a phone keeps in its product list. It asks by product and
   * lot only: whether a particular serial exists is never revealed without a recorded scan.
   */
  async watch(lots: ReadonlyArray<{ gtin: string; lot: string }>): Promise<WatchedLotStatus[]> {
    if (lots.length === 0) return [];
    const { rows } = await this.db.query<{
      ord: number;
      product_id: string | null;
      status: 'active' | 'recalled' | null;
      recall_reason: string | null;
      recalled_at: Date | null;
      recall_severity: RecallSeverity | null;
      recall_action: string | null;
    }>(
      `SELECT c.ord::int AS ord, p.id AS product_id, b.status, b.recall_reason, b.recalled_at, b.recall_severity,
              b.recall_action
       FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS c(gtin, lot, ord)
       LEFT JOIN products p ON p.gtin = c.gtin
       LEFT JOIN batches b ON b.product_id = p.id AND b.lot = c.lot
       ORDER BY c.ord`,
      [lots.map((entry) => entry.gtin), lots.map((entry) => entry.lot)],
    );
    const productIds = [...new Set(rows.flatMap((row) => (row.product_id ? [row.product_id] : [])))];
    const { rows: notices } = productIds.length
      ? await this.db.query<{ product_id: string; kind: NoticeKind; title: string; published_at: Date }>(
          `SELECT product_id, kind, title, published_at FROM product_notices
           WHERE product_id = ANY($1::uuid[]) AND withdrawn_at IS NULL ORDER BY published_at DESC`,
          [productIds],
        )
      : { rows: [] };
    return rows.map((row, index) => ({
      gtin: lots[index]!.gtin,
      lot: lots[index]!.lot,
      recall:
        row.status === 'recalled' && row.recall_reason && row.recalled_at
          ? {
              reason: row.recall_reason,
              recalledAt: iso(row.recalled_at),
              severity: row.recall_severity,
              action: row.recall_action,
            }
          : null,
      notices: notices
        .filter((notice) => notice.product_id === row.product_id)
        .map((notice) => ({ kind: notice.kind, title: notice.title, publishedAt: iso(notice.published_at) })),
    }));
  }

  private async get(id: string): Promise<NoticeView> {
    const { rows } = await this.db.query<NoticeRow>(`${NOTICE_SELECT} WHERE n.id = $1`, [id]);
    if (!rows[0]) throw notFound('Notice');
    return toView(rows[0]);
  }

  /** Manufacturers see their own catalogue; every other partner sees all products. */
  private async product(actor: Actor, productId: string): Promise<{ id: string; org_id: string }> {
    const { rows } = await this.db.query<{ id: string; org_id: string }>(
      'SELECT id, org_id FROM products WHERE id = $1',
      [productId],
    );
    const product = rows[0];
    if (!product || (actor.orgType === 'manufacturer' && product.org_id !== actor.orgId)) {
      throw notFound('Product');
    }
    return product;
  }
}
