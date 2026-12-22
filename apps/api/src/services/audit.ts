import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { forbidden } from '../lib/errors.js';
import { iso } from './util.js';

export const AUDIT_ACTIONS = [
  'login',
  'signed_out',
  'login_failed',
  'account_locked',
  'password_changed',
  'password_reset_requested',
  'password_reset_by_email',
  'sessions_revoked',
  'mfa_enabled',
  'mfa_disabled',
  'recovery_codes_regenerated',
  'recovery_code_used',
  'user_created',
  'user_updated',
  'password_reset',
  'api_key_created',
  'api_key_revoked',
  'webhook_created',
  'webhook_updated',
  'webhook_deleted',
  'nfc_tags_paired',
  'nfc_keys_exported',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  orgId: string | null;
  userId: string | null;
  action: AuditAction;
  targetUserId?: string | null | undefined;
  details?: Record<string, string | number | boolean | null> | undefined;
  ip?: string | null | undefined;
}

export interface AuditView {
  id: number;
  action: AuditAction;
  at: string;
  ip: string | null;
  details: Record<string, unknown>;
  user: { id: string; name: string; email: string } | null;
  target: { id: string; name: string; email: string } | null;
}

/**
 * Append-only record of security-relevant actions (the table rejects updates and deletes), so an
 * organisation's administrators can see who signed in, changed a second factor or a teammate's
 * access, and when.
 */
export class AuditLog {
  constructor(private readonly db: Queryable) {}

  async record(entry: AuditEntry, db: Queryable = this.db): Promise<void> {
    await db.query(
      `INSERT INTO audit_log (org_id, user_id, action, target_user_id, details, ip)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [
        entry.orgId,
        entry.userId,
        entry.action,
        entry.targetUserId ?? null,
        JSON.stringify(entry.details ?? {}),
        entry.ip?.slice(0, 64) ?? null,
      ],
    );
  }

  /** The organisation's recent entries, newest first. Administrators only. */
  async list(actor: Actor, query: { limit: number; offset: number }): Promise<{ entries: AuditView[] }> {
    if (actor.role !== 'admin') throw forbidden('Only administrators can see the security log.');
    const { rows } = await this.db.query<{
      id: number;
      action: AuditAction;
      created_at: Date;
      ip: string | null;
      details: Record<string, unknown>;
      user_id: string | null;
      user_name: string | null;
      user_email: string | null;
      target_id: string | null;
      target_name: string | null;
      target_email: string | null;
    }>(
      `SELECT a.id, a.action, a.created_at, a.ip, a.details,
              u.id AS user_id, u.name AS user_name, u.email AS user_email,
              t.id AS target_id, t.name AS target_name, t.email AS target_email
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN users t ON t.id = a.target_user_id
       WHERE a.org_id = $1
       ORDER BY a.id DESC LIMIT $2 OFFSET $3`,
      [actor.orgId, query.limit, query.offset],
    );
    return {
      entries: rows.map((row) => ({
        id: row.id,
        action: row.action,
        at: iso(row.created_at),
        ip: row.ip,
        details: row.details,
        user:
          row.user_id && row.user_name && row.user_email
            ? { id: row.user_id, name: row.user_name, email: row.user_email }
            : null,
        target:
          row.target_id && row.target_name && row.target_email
            ? { id: row.target_id, name: row.target_name, email: row.target_email }
            : null,
      })),
    };
  }
}
