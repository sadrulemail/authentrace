import {
  normalizeGtin,
  passportProblems,
  type ProductCategory,
  type ProductLink,
  type ProductPassport,
} from '@authentrace/core';
import { isUniqueViolation, type Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { assertCanWrite, iso, isoOrNull, likePattern } from './util.js';

export type Attributes = Record<string, string | number | boolean>;

export interface ProductView {
  id: string;
  gtin: string;
  name: string;
  category: ProductCategory;
  description: string;
  attributes: Attributes;
  imageUrl: string | null;
  /** GS1 Digital Link resolver records published at /01/{gtin}. */
  links: ProductLink[];
  /** Materials, substances of concern, packaging, repair and recycling. */
  passport: ProductPassport;
  manufacturer: { id: string; name: string; country: string };
  lotCount: number;
  createdAt: string;
  updatedAt: string | null;
}

export interface CreateProductInput {
  gtin: string;
  name: string;
  category: ProductCategory;
  description?: string | undefined;
  attributes?: Attributes | undefined;
  imageUrl?: string | null | undefined;
  links?: ProductLink[] | undefined;
  passport?: ProductPassport | undefined;
}

export type UpdateProductInput = Partial<{
  name: string;
  description: string;
  attributes: Attributes;
  imageUrl: string | null;
  links: ProductLink[];
  passport: ProductPassport;
}>;

interface ProductRow {
  id: string;
  gtin: string;
  name: string;
  category: ProductCategory;
  description: string;
  attributes: Attributes;
  image_url: string | null;
  links: ProductLink[];
  passport: ProductPassport;
  org_id: string;
  org_name: string;
  org_country: string;
  lot_count: number;
  created_at: Date;
  updated_at: Date | null;
}

const SELECT = `
  SELECT p.id, p.gtin, p.name, p.category, p.description, p.attributes, p.image_url, p.links, p.passport,
         p.created_at, p.updated_at,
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
    links: row.links,
    passport: row.passport,
    manufacturer: { id: row.org_id, name: row.org_name, country: row.org_country },
    lotCount: row.lot_count,
    createdAt: iso(row.created_at),
    updatedAt: isoOrNull(row.updated_at),
  };
}

/** Leaves out empty sections, so a passport with nothing in it is stored as `{}`. */
function compactPassport(passport: ProductPassport): ProductPassport {
  const result: ProductPassport = {};
  if (passport.materials?.length) result.materials = passport.materials;
  if (passport.substances?.length) result.substances = passport.substances;
  if (passport.packaging?.length) result.packaging = passport.packaging;
  if (passport.repair && Object.keys(passport.repair).length) result.repair = passport.repair;
  if (passport.recycling && Object.keys(passport.recycling).length) result.recycling = passport.recycling;
  return result;
}

function checkPassport(passport: ProductPassport | undefined): string | null {
  if (passport === undefined) return null;
  const problems = passportProblems(passport);
  if (problems.length) throw unprocessable(problems.join(' '), { problems });
  return JSON.stringify(compactPassport(passport));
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

    const passport = checkPassport(input.passport) ?? '{}';
    try {
      const { rows } = await this.db.query<{ id: string }>(
        `INSERT INTO products (org_id, gtin, name, category, description, attributes, image_url, links, passport)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9::jsonb) RETURNING id`,
        [
          actor.orgId,
          gtin,
          input.name.trim(),
          input.category,
          input.description?.trim() ?? '',
          JSON.stringify(input.attributes ?? {}),
          input.imageUrl ?? null,
          JSON.stringify(input.links ?? []),
          passport,
        ],
      );
      return this.get(actor, rows[0]!.id);
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`A product with GTIN ${gtin} is already registered.`);
      throw error;
    }
  }

  /**
   * Edits what consumers and partners read about a product. The GTIN and category stay fixed:
   * they are part of every signed code and record already issued.
   */
  async update(actor: Actor, id: string, patch: UpdateProductInput): Promise<ProductView> {
    const current = await this.get(actor, id);
    if (current.manufacturer.id !== actor.orgId) throw forbidden('Only the manufacturer can edit a product.');
    assertCanWrite(actor);
    const passport = checkPassport(patch.passport);
    await this.db.query(
      `UPDATE products SET name = COALESCE($2, name), description = COALESCE($3, description),
                           attributes = COALESCE($4::jsonb, attributes),
                           image_url = CASE WHEN $5::boolean THEN $6 ELSE image_url END,
                           links = COALESCE($7::jsonb, links), passport = COALESCE($8::jsonb, passport),
                           updated_at = now()
       WHERE id = $1`,
      [
        id,
        patch.name?.trim() ?? null,
        patch.description?.trim() ?? null,
        patch.attributes === undefined ? null : JSON.stringify(patch.attributes),
        patch.imageUrl !== undefined,
        patch.imageUrl ?? null,
        patch.links === undefined ? null : JSON.stringify(patch.links),
        passport,
      ],
    );
    return this.get(actor, id);
  }

  /** Manufacturers see their own catalogue; every other partner sees all products. */
  async list(
    actor: Actor,
    filters: {
      category?: ProductCategory | undefined;
      search?: string | undefined;
      limit: number;
      offset: number;
    },
  ): Promise<{ total: number; products: ProductView[] }> {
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
    const search = filters.search?.trim();
    if (search) {
      params.push(likePattern(search));
      where.push(`(p.name ILIKE $${params.length} OR p.gtin LIKE $${params.length})`);
    }
    const condition = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const { rows: totals } = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM products p ${condition}`,
      params,
    );
    const { rows } = await this.db.query<ProductRow>(
      `${SELECT} ${condition}
       ORDER BY p.created_at DESC, p.id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filters.limit, filters.offset],
    );
    return { total: totals[0]?.total ?? 0, products: rows.map(toView) };
  }

  /**
   * A product's public passport by GTIN, for anyone (no unit, no scan): what the product is made
   * of and how to repair and recycle it, in machine-readable form.
   */
  async publicPassport(gtin: string) {
    let normalized: string;
    try {
      normalized = normalizeGtin(gtin);
    } catch {
      throw notFound('Product');
    }
    const { rows } = await this.db.query<ProductRow>(`${SELECT} WHERE p.gtin = $1`, [normalized]);
    const row = rows[0];
    if (!row) throw notFound('Product');
    const view = toView(row);
    return {
      gtin: view.gtin,
      name: view.name,
      category: view.category,
      description: view.description,
      imageUrl: view.imageUrl,
      manufacturer: { name: view.manufacturer.name, country: view.manufacturer.country },
      attributes: view.attributes,
      passport: view.passport,
      links: view.links,
      updatedAt: view.updatedAt ?? view.createdAt,
    };
  }

  async get(actor: Actor, id: string): Promise<ProductView> {
    const { rows } = await this.db.query<ProductRow>(`${SELECT} WHERE p.id = $1`, [id]);
    const row = rows[0];
    if (!row || (actor.orgType === 'manufacturer' && row.org_id !== actor.orgId)) throw notFound('Product');
    return toView(row);
  }
}
