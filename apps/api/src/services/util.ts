import type { ItemStatus } from '@authentrace/core';
import type { Actor } from '../domain.js';
import { forbidden } from '../lib/errors.js';

/** Unit statuses in which the holder can store, inspect, pack or ship a unit. */
export const HANDLED_STATUSES: readonly ItemStatus[] = ['commissioned', 'in_stock'];

/** Minimal logger contract (satisfied by Fastify's pino logger and by `console`). */
export interface Logger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return new Date(value).toISOString();
  throw new TypeError(`Expected a timestamp, got ${typeof value}`);
}

export function isoOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : iso(value);
}

/** An ISO country code, or null for anything else (including what CDNs send for unknown and Tor). */
export function normalizeCountry(value: string | undefined | null): string | null {
  if (!value) return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'T1' ? code : null;
}

/** A LIKE pattern that finds `text` anywhere, taking its own wildcards literally. */
export function likePattern(text: string): string {
  return `%${text.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
}

/** Viewers can read; admins and operators can change things. */
export function assertCanWrite(actor: Actor): void {
  if (actor.role === 'viewer') throw forbidden('Your account has read-only access.');
}

/**
 * SQL condition that limits lots (`b` joined to products `p`) to those the actor may see:
 * platform operators and regulators see everything, manufacturers their own products, and
 * every supply chain partner the lots it holds, is due to receive, or has recorded events for.
 * `param` is the placeholder holding the actor's organisation id.
 */
export function lotVisibility(actor: Actor, param: string): string {
  const partner = `(EXISTS (SELECT 1 FROM items vi WHERE vi.batch_id = b.id
                      AND (vi.custodian_org_id = ${param}::uuid OR vi.pending_recipient_org_id = ${param}::uuid))
                    OR EXISTS (SELECT 1 FROM events ve WHERE ve.batch_id = b.id
                      AND (ve.actor_org_id = ${param}::uuid OR ve.recipient_org_id = ${param}::uuid)))`;
  switch (actor.orgType) {
    case 'platform':
    case 'regulator':
      return `(${param}::uuid IS NOT NULL)`;
    case 'manufacturer':
      return `(p.org_id = ${param}::uuid OR ${partner})`;
    case 'service':
      // Repair and recycling partners work unit by unit (see UnitService), never on whole lots.
      return `(${param}::uuid IS NULL)`;
    default:
      return partner;
  }
}

/** SQL condition that limits consumer scans (`s`) to those the actor may see. */
export function scanVisibility(actor: Actor, param: string): string {
  switch (actor.orgType) {
    case 'platform':
    case 'regulator':
      return `(${param}::uuid IS NOT NULL)`;
    case 'manufacturer':
      // Includes scans of serials that were never issued but use this manufacturer's GTINs.
      return `(s.gtin IN (SELECT gtin FROM products WHERE org_id = ${param}::uuid))`;
    default:
      return `(s.item_id IN (SELECT id FROM items WHERE custodian_org_id = ${param}::uuid))`;
  }
}

/**
 * SQL condition that limits consumer reports (`r`) to those the actor may see: platform operators
 * and regulators see all, a manufacturer the reports on its products, and other partners the
 * reports on units they hold.
 */
export function reportVisibility(actor: Actor, param: string): string {
  switch (actor.orgType) {
    case 'platform':
    case 'regulator':
      return `(${param}::uuid IS NOT NULL)`;
    case 'manufacturer':
      return `(r.manufacturer_org_id = ${param}::uuid)`;
    default:
      return `(r.item_id IN (SELECT id FROM items WHERE custodian_org_id = ${param}::uuid))`;
  }
}
