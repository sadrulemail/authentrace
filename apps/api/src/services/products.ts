import { normalizeGtin, type ProductCategory } from '@authentrace/core';
import { isUniqueViolation, type Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { assertCanWrite, iso } from './util.js';

export type Attributes = Record<string, string | number | boolean>;

export interface ProductView {
  id: string;
  gtin: string;
  name: string;
  category: ProductCategory;
  description: string;
  attributes: Attributes;
  imageUrl: string | null;
  manufacturer: { id: string; name: string; country: string };
  lotCount: number;
  createdAt: string;
}

export interface CreateProductInput {
  gtin: string;
  name: string;
  category: ProductCategory;
  description?: string | undefined;
  attributes?: Attributes | undefined;
  imageUrl?: string | null | undefined;
}

interface ProductRow {
  id: string;
  gtin: string;
  name: string;
  category: ProductCategory;
  description: string;
  attributes: Attributes;
  image_url: string | null;
  org_id: string;
  org_name: string;
  org_country: string;
  lot_count: number;
  created_at: Date;
}

const SELECT = `
  SELECT p.id, p.gtin, p.name, p.category, p.description, p.attributes, p.image_url, p.created_at,
         o.id AS org_id, o.name AS org_name, o.country AS org_country,
         (SELECT count(*)::int FROM batches b WHERE b.product_id = p.id) AS lot_count
  FROM products p JOIN organizations o ON o.id = p.org_id`;

function toView(row: ProductRow): ProductView {
  return {
    id: row.id,
    gtin: row.gtin,
    name: row.name,
    category: row.category,
    description: row.description,
    attributes: row.attributes,
    imageUrl: row.image_url,
    manufacturer: { id: row.org_id, name: row.org_name, country: row.org_country },
    lotCount: row.lot_count,
    createdAt: iso(row.created_at),
  };
}

export class ProductService {
  constructor(private readonly db: Queryable) {}

  async create(actor: Actor, input: CreateProductInput): Promise<ProductView> {
    if (actor.orgType !== 'manufacturer') throw forbidden('Only manufacturers register products.');
    assertCanWrite(actor);

    let gtin: string;
    try {
      gtin = normalizeGtin(input.gtin);
    } catch {
      throw unprocessable(`"${input.gtin}" is not a valid GTIN: check the length and the check digit.`);
    }
    const { rows: orgRows } = await this.db.query<{ gs1_company_prefix: string | null }>(
      'SELECT gs1_company_prefix FROM organizations WHERE id = $1',
      [actor.orgId],
    );
    const prefix = orgRows[0]?.gs1_company_prefix;
    // GTIN-14 = indicator digit + GTIN-13, which starts with the company prefix.
    if (prefix && !gtin.slice(1).startsWith(prefix)) {
      throw unprocessable(`GTIN ${gtin} is outside your GS1 company prefix ${prefix}.`);
    }

    try {
      const { rows } = await this.db.query<{ id: string }>(
        `INSERT INTO products (org_id, gtin, name, category, description, attributes, image_url)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) RETURNING id`,
        [
          actor.orgId,
          gtin,
          input.name.trim(),
          input.category,
          input.description?.trim() ?? '',
          JSON.stringify(input.attributes ?? {}),
          input.imageUrl ?? null,
        ],
      );
      return this.get(actor, rows[0]!.id);
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`A product with GTIN ${gtin} is already registered.`);
      throw error;
    }
  }

  /** Manufacturers see their own catalogue; every other partner sees all products. */
  async list(actor: Actor, filters: { category?: ProductCategory | undefined; search?: string | undefined }) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (actor.orgType === 'manufacturer') {
      params.push(actor.orgId);
      where.push(`p.org_id = $${params.length}`);
    }
    if (filters.category) {
      params.push(filters.category);
      where.push(`p.category = $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search.replace(/[%_\\]/g, (char) => `\\${char}`)}%`);
      where.push(`(p.name ILIKE $${params.length} OR p.gtin LIKE $${params.length})`);
    }
    const { rows } = await this.db.query<ProductRow>(
      `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.created_at DESC LIMIT 500`,
      params,
    );
    return rows.map(toView);
  }

  async get(actor: Actor, id: string): Promise<ProductView> {
    const { rows } = await this.db.query<ProductRow>(`${SELECT} WHERE p.id = $1`, [id]);
    const row = rows[0];
    if (!row || (actor.orgType === 'manufacturer' && row.org_id !== actor.orgId)) throw notFound('Product');
    return toView(row);
  }
}
