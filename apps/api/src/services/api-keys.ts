import { READ_ONLY_SCOPES, type ApiKeyScope, type OrgType } from '@authentrace/core';
import { randomBytes } from 'node:crypto';
import type { Database } from '../db/client.js';
import type { Actor, UserRole } from '../domain.js';
import type { KeyVault } from '../lib/crypto.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import type { AuditLog } from './audit.js';
import type { RequestContext } from './users.js';
import { iso, isoOrNull } from './util.js';

/** `atk_` and 32 random bytes, base64url: 256 bits, so a keyed hash is enough to store it. */
const KEY_PREFIX = 'atk_';
const KEY_PATTERN = /^atk_[A-Za-z0-9_-]{43}$/;
const HASH_SCOPE = 'api-key';
const MAX_ACTIVE_KEYS = 25;

export type ApiKeyStatus = 'active' | 'expired' | 'revoked' | 'suspended';

export interface ApiKeyView {
  id: string;
  name: string;
  /** The first characters of the key, to recognise it in logs and configuration. */
  prefix: string;
  scopes: ApiKeyScope[];
  status: ApiKeyStatus;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdBy: { id: string; name: string };
}

/** Who a request made with an API key acts as. */
export interface ApiKeyPrincipal {
  keyId: string;
  orgId: string;
  orgType: OrgType;
  userId: string;
  role: UserRole;
  scopes: ApiKeyScope[];
}

interface ApiKeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_by: string;
  creator_name: string;
  creator_active: boolean;
}

const SELECT_KEYS = /* sql */ `
  SELECT k.id, k.name, k.prefix, k.scopes, k.created_at, k.expires_at, k.last_used_at, k.revoked_at,
         k.created_by, u.name AS creator_name, u.active AS creator_active
  FROM api_keys k JOIN users u ON u.id = k.created_by`;

export function assertAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw forbidden('Only administrators can manage API keys and webhooks.');
}

/**
 * Organisation API keys for systems that integrate with the platform (ERP, WMS, label printing).
 * A key acts for the administrator who created it, never with more rights than they have and only
 * within its scopes; it stops working when it expires, is revoked, or its creator is deactivated.
 */
export class ApiKeyService {
  constructor(
    private readonly db: Database,
    private readonly vault: KeyVault,
    private readonly audit: AuditLog,
  ) {}

  /** Whether a bearer token is meant as an API key (rather than a session token). */
  static isApiKey(token: string): boolean {
    return token.startsWith(KEY_PREFIX);
  }

  async authenticate(token: string): Promise<ApiKeyPrincipal | null> {
    if (!KEY_PATTERN.test(token)) return null;
    const { rows } = await this.db.query<{
      id: string;
      org_id: string;
      org_type: OrgType;
      scopes: ApiKeyScope[];
      created_by: string;
      creator_role: UserRole;
    }>(
      `SELECT k.id, k.org_id, o.type AS org_type, k.scopes, k.created_by, u.role AS creator_role
       FROM api_keys k
       JOIN organizations o ON o.id = k.org_id
       JOIN users u ON u.id = k.created_by AND u.org_id = k.org_id
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
         AND u.active`,
      [this.vault.secretHash(HASH_SCOPE, token)],
    );
    const row = rows[0];
    if (!row) return null;
    // Last use is kept to the minute, so a busy integration does not write on every request.
    await this.db.query(
      `UPDATE api_keys SET last_used_at = now()
       WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
      [row.id],
    );
    const writes = row.scopes.some((scope) => !READ_ONLY_SCOPES.includes(scope));
    return {
      keyId: row.id,
      orgId: row.org_id,
      orgType: row.org_type,
      userId: row.created_by,
      // Never an administrator, and never more than the key's creator is allowed today.
      role: writes && row.creator_role !== 'viewer' ? 'operator' : 'viewer',
      scopes: row.scopes,
    };
  }

  async list(actor: Actor): Promise<{ apiKeys: ApiKeyView[] }> {
    assertAdmin(actor);
    const { rows } = await this.db.query<ApiKeyRow>(
      `${SELECT_KEYS} WHERE k.org_id = $1 ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC`,
      [actor.orgId],
    );
    return { apiKeys: rows.map((row) => this.toView(row)) };
  }

  async create(
    actor: Actor,
    input: { name: string; scopes: ApiKeyScope[]; expiresInDays?: number | undefined },
    context: RequestContext = {},
  ): Promise<{ apiKey: ApiKeyView; key: string }> {
    assertAdmin(actor);
    const scopes = [...new Set(input.scopes)];
    const name = input.name.trim();
    const key = `${KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    const prefix = key.slice(0, KEY_PREFIX.length + 8);
    const id = await this.db.transaction(async (tx) => {
      // Serialises key creation per organisation, so the limit holds under concurrent requests.
      await tx.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [actor.orgId]);
      const { rows: counted } = await tx.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM api_keys
         WHERE org_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
        [actor.orgId],
      );
      if ((counted[0]?.count ?? 0) >= MAX_ACTIVE_KEYS) {
        throw conflict(
          `An organisation can have at most ${MAX_ACTIVE_KEYS} active API keys. Revoke one first.`,
        );
      }
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO api_keys (org_id, name, prefix, key_hash, scopes, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6,
                 CASE WHEN $7::int IS NULL THEN NULL ELSE now() + make_interval(days => $7::int) END)
         RETURNING id`,
        [
          actor.orgId,
          name,
          prefix,
          this.vault.secretHash(HASH_SCOPE, key),
          scopes,
          actor.userId,
          input.expiresInDays ?? null,
        ],
      );
      const created = rows[0]!.id;
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'api_key_created',
          details: { key: prefix, name, scopes: scopes.join(' ') },
          ip: context.ip,
        },
        tx,
      );
      return created;
    });
    return { apiKey: await this.get(actor, id), key };
  }

  /** Revokes a key at once. Revoking a revoked key changes nothing. */
  async revoke(actor: Actor, id: string, context: RequestContext = {}): Promise<ApiKeyView> {
    assertAdmin(actor);
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ prefix: string; name: string }>(
        `UPDATE api_keys SET revoked_at = now(), revoked_by = $3
         WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL RETURNING prefix, name`,
        [id, actor.orgId, actor.userId],
      );
      const revoked = rows[0];
      if (!revoked) return;
      await this.audit.record(
        {
          orgId: actor.orgId,
          userId: actor.userId,
          action: 'api_key_revoked',
          details: { key: revoked.prefix, name: revoked.name },
          ip: context.ip,
        },
        tx,
      );
    });
    return this.get(actor, id);
  }

  private async get(actor: Actor, id: string): Promise<ApiKeyView> {
    const { rows } = await this.db.query<ApiKeyRow>(`${SELECT_KEYS} WHERE k.id = $1 AND k.org_id = $2`, [
      id,
      actor.orgId,
    ]);
    if (!rows[0]) throw notFound('API key');
    return this.toView(rows[0]);
  }

  private toView(row: ApiKeyRow): ApiKeyView {
    const expired = row.expires_at !== null && new Date(row.expires_at).getTime() <= Date.now();
    const status: ApiKeyStatus = row.revoked_at
      ? 'revoked'
      : expired
        ? 'expired'
        : row.creator_active
          ? 'active'
          : 'suspended';
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: row.scopes,
      status,
      createdAt: iso(row.created_at),
      expiresAt: isoOrNull(row.expires_at),
      lastUsedAt: isoOrNull(row.last_used_at),
      revokedAt: isoOrNull(row.revoked_at),
      createdBy: { id: row.created_by, name: row.creator_name },
    };
  }
}
