import { randomInt } from 'node:crypto';
import { EMAIL_TOPICS, type EmailTopic } from '@authentrace/core';
import QRCode from 'qrcode';
import type { Database, Queryable } from '../db/client.js';
import { isUniqueViolation } from '../db/client.js';
import type { Actor, UserRole } from '../domain.js';
import { hashPassword, verifyPassword, type KeyVault } from '../lib/crypto.js';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized,
  unprocessable,
} from '../lib/errors.js';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../lib/totp.js';
import type { AuditAction, AuditLog } from './audit.js';
import type { EmailService } from './emails.js';
import type { OrganizationService, OrganizationView } from './organizations.js';
import { iso, isoOrNull } from './util.js';

export const PASSWORD_MIN_LENGTH = 10;
/** Consecutive failed passwords or codes before an account is locked for LOCK_MINUTES. */
export const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const PASSWORD_RESET_PURPOSE = 'password-reset';
const PASSWORD_RESET_TTL_MINUTES = 30;
/** One link in this time, so nobody can fill a mailbox by asking over and over. */
const PASSWORD_RESET_QUIET_MINUTES = 5;
const MFA_CHALLENGE_PURPOSE = 'mfa-challenge';
const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;
const TOTP_ISSUER = 'AuthenTrace';
const RECOVERY_CODE_COUNT = 10;
/** No 0/o, 1/i/l: easy to read back from paper. */
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export interface UserView {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  lastLoginAt: string | null;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  /** Platform events this person gets by email. */
  emailTopics: EmailTopic[];
  organization: OrganizationView;
}

/** A teammate as an organisation's administrators see them. */
export interface MemberView {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  locked: boolean;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/** What the API checks on every authenticated request. */
export interface SessionState {
  active: boolean;
  version: number;
  role: UserRole;
  mustChangePassword: boolean;
  /** This token was ended by signing out. */
  revoked: boolean;
}

/** A user and the session version to put in a freshly issued token. */
export interface SessionGrant {
  user: UserView;
  sessionVersion: number;
}

export type LoginResult = ({ kind: 'session' } & SessionGrant) | { kind: 'mfa'; challenge: string };

export interface RequestContext {
  ip?: string | undefined;
}

interface UserRow {
  id: string;
  org_id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  last_login_at: Date | null;
  created_at: Date;
  active: boolean;
  session_version: number;
  must_change_password: boolean;
  failed_logins: number;
  locked_until: Date | null;
  totp_secret: string | null;
  totp_pending_secret: string | null;
  totp_last_step: number | null;
  email_topics: EmailTopic[];
}

export interface CreateUserInput {
  orgId: string;
  email: string;
  name: string;
  role: UserRole;
  password: string;
  /** Ask for a new password at first sign-in (accounts set up by someone else). */
  mustChangePassword?: boolean | undefined;
}

function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function makeRecoveryCode(): string {
  let code = '';
  for (let i = 0; i < 10; i++) code += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

const invalidCredentials = () => unauthorized('Email or password is incorrect.');
const expiredChallenge = () =>
  unauthorized('This sign-in attempt has expired. Enter your email and password again.');

function lockedError(until: Date): AppError {
  const minutes = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000));
  return new AppError(
    429,
    'ACCOUNT_LOCKED',
    `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  );
}

/**
 * Accounts: sign-in with lock-out after repeated failures, optional TOTP second factor with
 * single-use recovery codes, password changes, and team management by each organisation's
 * administrators. Every security-relevant change raises the user's session version, which ends
 * the sessions issued before it.
 */
export class UserService {
  /** Hash checked for unknown emails, so a login takes as long whether or not the account exists. */
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly db: Database,
    private readonly organizations: OrganizationService,
    private readonly vault: KeyVault,
    private readonly audit: AuditLog,
    private readonly emails: EmailService,
    private readonly options: { portalUrl: string },
  ) {}

  // ---------------------------------------------------------------- accounts

  async create(input: CreateUserInput, db: Queryable = this.db): Promise<{ id: string }> {
    try {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (org_id, email, name, role, password_hash, must_change_password)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          input.orgId,
          input.email.trim().toLowerCase(),
          input.name.trim(),
          input.role,
          await hashPassword(input.password),
          input.mustChangePassword ?? false,
        ],
      );
      return rows[0]!;
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`An account for ${input.email} already exists.`);
      throw error;
    }
  }

  async get(id: string): Promise<UserView> {
    return this.toView(await this.row(id));
  }

  /** The live state of an account and of one of its session tokens (by its id), checked per request. */
  async sessionState(id: string, tokenId: string): Promise<SessionState | null> {
    const { rows } = await this.db.query<{
      active: boolean;
      session_version: number;
      role: UserRole;
      must_change_password: boolean;
      revoked: boolean;
    }>(
      `SELECT active, session_version, role, must_change_password,
              EXISTS (SELECT 1 FROM revoked_tokens WHERE jti = $2) AS revoked
       FROM users WHERE id = $1`,
      [id, tokenId],
    );
    const row = rows[0];
    return row
      ? {
          active: row.active,
          version: row.session_version,
          role: row.role,
          mustChangePassword: row.must_change_password,
          revoked: row.revoked,
        }
      : null;
  }

  /**
   * Signs out: the token is refused from now on, not only once it expires. Other sessions of the
   * user stay signed in ("sign out everywhere" ends those).
   */
  async signOut(
    actor: Actor,
    token: { id: string; expiresAt: number },
    context: RequestContext = {},
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Tokens past their expiry are refused anyway: their rows are no longer needed.
      await tx.query('DELETE FROM revoked_tokens WHERE expires_at < now()');
      await tx.query(
        `INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, $2, to_timestamp($3))
         ON CONFLICT (jti) DO NOTHING`,
        [token.id, actor.userId, token.expiresAt],
      );
      await this.audit.record(
        { orgId: actor.orgId, userId: actor.userId, action: 'signed_out', ip: context.ip },
        tx,
      );
    });
  }

  // ---------------------------------------------------------------- sign-in

  /**
   * First sign-in step. Returns a session, or, when the account has a second factor, a short-lived
   * challenge to redeem with a code at `completeMfa`.
   */
  async login(email: string, password: string, context: RequestContext = {}): Promise<LoginResult> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE lower(email) = lower($1)', [
      email.trim(),
    ]);
    const row = rows[0];
    if (!row) {
      this.dummyHash ??= hashPassword('not-a-real-password');
      await verifyPassword(password, await this.dummyHash);
      throw invalidCredentials();
    }
    if (row.locked_until && row.locked_until.getTime() > Date.now()) throw lockedError(row.locked_until);
    if (!(await verifyPassword(password, row.password_hash))) {
      await this.recordFailure(row, 'password', context);
      throw invalidCredentials();
    }
    // Checked only after the password, so it reveals nothing to someone who does not know it.
    if (!row.active) {
      throw forbidden("This account has been deactivated. Ask your organisation's administrator.");
    }
    if (row.totp_secret) {
      const challenge = this.vault.signToken(
        MFA_CHALLENGE_PURPOSE,
        { sub: row.id, ver: row.session_version },
        MFA_CHALLENGE_TTL_SECONDS,
      );
      return { kind: 'mfa', challenge };
    }
    return { kind: 'session', ...(await this.recordSuccess(row, context)) };
  }

  /** Second sign-in step: a code from the authenticator app, or one of the recovery codes. */
  async completeMfa(challenge: string, code: string, context: RequestContext = {}): Promise<SessionGrant> {
    const claims = this.vault.verifyToken(MFA_CHALLENGE_PURPOSE, challenge);
    if (!claims || typeof claims.sub !== 'string' || typeof claims.ver !== 'number') {
      throw expiredChallenge();
    }
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [claims.sub]);
    const row = rows[0];
    if (!row || !row.active || !row.totp_secret || row.session_version !== claims.ver) {
      throw expiredChallenge();
    }
    if (row.locked_until && row.locked_until.getTime() > Date.now()) throw lockedError(row.locked_until);
    const method = await this.checkSecondFactor(row, code);
    if (!method) {
      await this.recordFailure(row, 'code', context);
      throw unauthorized('That code is not correct. Enter the current code from your authenticator app.');
    }
    if (method.kind === 'recovery') {
      await this.record(row, 'recovery_code_used', context, { remaining: method.remaining });
    }
    return this.recordSuccess(row, context);
  }

  private async recordFailure(row: UserRow, reason: 'password' | 'code', context: RequestContext) {
    const { rows } = await this.db.query<{ locked: boolean }>(
      `UPDATE users SET
         failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END,
         locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + $3 * interval '1 minute'
                             ELSE locked_until END
       WHERE id = $1
       RETURNING locked_until IS NOT NULL AND locked_until > now() AS locked`,
      [row.id, MAX_FAILED_LOGINS, LOCK_MINUTES],
    );
    await this.record(row, 'login_failed', context, { reason });
    if (rows[0]?.locked) await this.record(row, 'account_locked', context, { minutes: LOCK_MINUTES });
  }

  private async recordSuccess(row: UserRow, context: RequestContext): Promise<SessionGrant> {
    await this.db.query(
      'UPDATE users SET last_login_at = now(), failed_logins = 0, locked_until = NULL WHERE id = $1',
      [row.id],
    );
    await this.record(row, 'login', context);
    return { user: await this.get(row.id), sessionVersion: row.session_version };
  }

  /**
   * A 6-digit TOTP code (each time step accepted once), or an unused recovery code (consumed).
   * Both updates are conditional, so two simultaneous requests cannot use the same code.
   */
  private async checkSecondFactor(
    row: UserRow,
    code: string,
  ): Promise<{ kind: 'totp' } | { kind: 'recovery'; remaining: number } | null> {
    if (!row.totp_secret) return null;
    const digits = code.replace(/\s/g, '');
    if (/^\d{6}$/.test(digits)) {
      const step = verifyTotp(this.vault.decrypt(row.totp_secret), digits, { afterStep: row.totp_last_step });
      if (step === null) return null;
      const { rows } = await this.db.query(
        `UPDATE users SET totp_last_step = $2
         WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id`,
        [row.id, step],
      );
      return rows.length > 0 ? { kind: 'totp' } : null;
    }
    const normalized = normalizeRecoveryCode(code);
    if (normalized.length !== 10) return null;
    const { rows } = await this.db.query<{ remaining: number }>(
      `UPDATE users SET recovery_codes = recovery_codes - $2::text
       WHERE id = $1 AND recovery_codes ? $2::text
       RETURNING jsonb_array_length(recovery_codes) AS remaining`,
      [row.id, this.recoveryHash(row.id, normalized)],
    );
    return rows[0] ? { kind: 'recovery', remaining: rows[0].remaining } : null;
  }

  private recoveryHash(userId: string, normalizedCode: string): string {
    return this.vault.secretHash(`recovery|${userId}`, normalizedCode);
  }

  // ---------------------------------------------------------------- the signed-in user's own account

  async changePassword(
    actor: Actor,
    current: string,
    next: string,
    context: RequestContext = {},
  ): Promise<SessionGrant> {
    const row = await this.row(actor.userId);
    if (!(await verifyPassword(current, row.password_hash))) {
      throw unprocessable('Your current password is not correct.');
    }
    if (current === next) throw unprocessable('Choose a new password that differs from the current one.');
    const { rows } = await this.db.query<{ session_version: number }>(
      `UPDATE users SET password_hash = $2, must_change_password = false, password_changed_at = now(),
                        session_version = session_version + 1
       WHERE id = $1 RETURNING session_version`,
      [row.id, await hashPassword(next)],
    );
    await this.record(row, 'password_changed', context);
    return { user: await this.get(row.id), sessionVersion: rows[0]!.session_version };
  }

  /**
   * Emails a link to choose a new password, if there is an active account with this address. The
   * caller is told nothing either way, so the form cannot be used to find out who has an account.
   */
  async requestPasswordReset(email: string, context: RequestContext = {}): Promise<void> {
    const { rows } = await this.db.query<UserRow>(
      'SELECT * FROM users WHERE lower(email) = lower($1) AND active',
      [email.trim()],
    );
    const row = rows[0];
    if (!row) return;
    // The session version makes the link single-use: choosing a password raises it.
    const token = this.vault.signToken(
      PASSWORD_RESET_PURPOSE,
      { sub: row.id, ver: row.session_version },
      PASSWORD_RESET_TTL_MINUTES * 60,
    );
    const queued = await this.emails.sendToUser(
      row,
      'password-reset',
      {
        subject: 'Choose a new AuthenTrace password',
        lines: [
          `Hello ${row.name},`,
          `Somebody, hopefully you, asked to reset the password of ${row.email}.`,
          `The link works once, for ${PASSWORD_RESET_TTL_MINUTES} minutes.`,
        ],
        // After the #, so the token is never sent to a server or written to its logs.
        action: {
          label: 'Choose a new password',
          url: `${this.options.portalUrl}/reset-password#token=${token}`,
        },
      },
      { quietMinutes: PASSWORD_RESET_QUIET_MINUTES, expiresInMinutes: PASSWORD_RESET_TTL_MINUTES },
    );
    if (queued) await this.record(row, 'password_reset_requested', context);
  }

  /** Sets a new password with an emailed link, ends every session and lifts a lock-out. */
  async resetPassword(token: string, next: string, context: RequestContext = {}): Promise<void> {
    const expired = () => badRequest('This link has expired or was already used. Ask for a new one.');
    const claims = this.vault.verifyToken(PASSWORD_RESET_PURPOSE, token);
    if (!claims || typeof claims.sub !== 'string' || typeof claims.ver !== 'number') throw expired();
    const { rows } = await this.db.query<UserRow>(
      `UPDATE users SET password_hash = $3, must_change_password = false, password_changed_at = now(),
                        failed_logins = 0, locked_until = NULL, session_version = session_version + 1
       WHERE id = $1 AND session_version = $2 AND active RETURNING *`,
      [claims.sub, claims.ver, await hashPassword(next)],
    );
    const row = rows[0];
    if (!row) throw expired();
    await this.record(row, 'password_reset_by_email', context);
    await this.emails.sendToUser(row, 'password-changed', {
      subject: 'Your AuthenTrace password was changed',
      lines: [
        `Hello ${row.name},`,
        `The password of ${row.email} was just changed, and every session was signed out.`,
        "If this was not you, tell your organisation's administrator at once.",
      ],
      action: { label: 'Sign in', url: `${this.options.portalUrl}/login` },
    });
  }

  /** Which platform events the user gets by email. */
  async setEmailTopics(actor: Actor, topics: EmailTopic[]): Promise<UserView> {
    await this.db.query('UPDATE users SET email_topics = $2 WHERE id = $1', [
      actor.userId,
      EMAIL_TOPICS.filter((topic) => topics.includes(topic)),
    ]);
    return this.get(actor.userId);
  }

  /** Ends every session of the user (other browsers, lost devices) and returns a fresh one. */
  async revokeSessions(actor: Actor, context: RequestContext = {}): Promise<SessionGrant> {
    const row = await this.row(actor.userId);
    const version = await this.bumpSessionVersion(row.id);
    await this.record(row, 'sessions_revoked', context);
    return { user: await this.get(row.id), sessionVersion: version };
  }

  /** Step 1 of turning on two-factor sign-in: a new secret, shown once as a QR code. */
  async startMfaSetup(actor: Actor, password: string) {
    const row = await this.row(actor.userId);
    if (!(await verifyPassword(password, row.password_hash))) {
      throw unprocessable('Your password is not correct.');
    }
    if (row.totp_secret) throw conflict('Two-factor sign-in is already on.');
    const secret = generateTotpSecret();
    await this.db.query('UPDATE users SET totp_pending_secret = $2 WHERE id = $1', [
      row.id,
      this.vault.encrypt(secret),
    ]);
    const uri = otpauthUri(secret, row.email, TOTP_ISSUER);
    return {
      secret,
      otpauthUri: uri,
      qrSvg: await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 }),
    };
  }

  /** Step 2: the first code from the app proves it holds the secret. Returns recovery codes once. */
  async enableMfa(actor: Actor, code: string, context: RequestContext = {}) {
    const row = await this.row(actor.userId);
    if (row.totp_secret) throw conflict('Two-factor sign-in is already on.');
    if (!row.totp_pending_secret) throw unprocessable('Start the set-up again: no pending secret.');
    const step = verifyTotp(this.vault.decrypt(row.totp_pending_secret), code);
    if (step === null) {
      throw unprocessable(
        'That code is not correct. Check that the time on your phone is right and try again.',
      );
    }
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, makeRecoveryCode);
    const hashes = recoveryCodes.map((value) => this.recoveryHash(row.id, normalizeRecoveryCode(value)));
    const { rows } = await this.db.query<{ session_version: number }>(
      `UPDATE users SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled_at = now(),
                        totp_last_step = $2, recovery_codes = $3::jsonb, session_version = session_version + 1
       WHERE id = $1 AND totp_secret IS NULL AND totp_pending_secret IS NOT NULL
       RETURNING session_version`,
      [row.id, step, JSON.stringify(hashes)],
    );
    if (!rows[0]) throw conflict('Two-factor sign-in was changed in another session. Reload and try again.');
    await this.record(row, 'mfa_enabled', context);
    return { user: await this.get(row.id), sessionVersion: rows[0].session_version, recoveryCodes };
  }

  async disableMfa(
    actor: Actor,
    password: string,
    code: string,
    context: RequestContext = {},
  ): Promise<SessionGrant> {
    const row = await this.row(actor.userId);
    if (!row.totp_secret) throw conflict('Two-factor sign-in is not on.');
    if (!(await verifyPassword(password, row.password_hash))) {
      throw unprocessable('Your password is not correct.');
    }
    if (!(await this.checkSecondFactor(row, code))) throw unprocessable('That code is not correct.');
    const { rows } = await this.db.query<{ session_version: number }>(
      `UPDATE users SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled_at = NULL,
                        totp_last_step = NULL, recovery_codes = '[]', session_version = session_version + 1
       WHERE id = $1 RETURNING session_version`,
      [row.id],
    );
    await this.record(row, 'mfa_disabled', context);
    return { user: await this.get(row.id), sessionVersion: rows[0]!.session_version };
  }

  async regenerateRecoveryCodes(actor: Actor, code: string, context: RequestContext = {}) {
    const row = await this.row(actor.userId);
    if (!row.totp_secret) throw conflict('Two-factor sign-in is not on.');
    if (!(await this.checkSecondFactor(row, code))) throw unprocessable('That code is not correct.');
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, makeRecoveryCode);
    const hashes = recoveryCodes.map((value) => this.recoveryHash(row.id, normalizeRecoveryCode(value)));
    await this.db.query('UPDATE users SET recovery_codes = $2::jsonb WHERE id = $1', [
      row.id,
      JSON.stringify(hashes),
    ]);
    await this.record(row, 'recovery_codes_regenerated', context);
    return { recoveryCodes };
  }

  // ---------------------------------------------------------------- team management

  /** Members of the caller's organisation (platform administrators may name any organisation). */
  async listMembers(actor: Actor, orgId: string = actor.orgId): Promise<MemberView[]> {
    if (orgId !== actor.orgId && !this.isPlatformAdmin(actor)) throw forbidden();
    const { rows } = await this.db.query<UserRow>(
      'SELECT * FROM users WHERE org_id = $1 ORDER BY active DESC, lower(name)',
      [orgId],
    );
    return rows.map((row) => this.toMember(row));
  }

  async createMember(
    actor: Actor,
    input: Omit<CreateUserInput, 'orgId' | 'mustChangePassword'> & { orgId?: string | undefined },
    context: RequestContext = {},
  ): Promise<MemberView> {
    const orgId = input.orgId ?? actor.orgId;
    this.assertCanManage(actor, orgId);
    await this.organizations.get(orgId);
    const { id } = await this.create({ ...input, orgId, mustChangePassword: true });
    await this.audit.record({
      orgId,
      userId: actor.userId,
      action: 'user_created',
      targetUserId: id,
      details: { role: input.role },
      ip: context.ip,
    });
    return this.toMember(await this.row(id));
  }

  async updateMember(
    actor: Actor,
    id: string,
    patch: { name?: string | undefined; role?: UserRole | undefined; active?: boolean | undefined },
    context: RequestContext = {},
  ): Promise<MemberView> {
    const updated = await this.db.transaction(async (tx) => {
      const target = await this.row(id, tx);
      this.assertCanManage(actor, target.org_id);
      const roleChanging = patch.role !== undefined && patch.role !== target.role;
      const deactivating = patch.active === false && target.active;
      if (id === actor.userId && (roleChanging || deactivating)) {
        throw unprocessable(
          'You cannot change your own role or deactivate yourself. Ask another administrator.',
        );
      }
      if (target.role === 'admin' && target.active && (deactivating || roleChanging)) {
        // Lock the organisation's admins so two administrators cannot remove each other at once.
        const { rows: admins } = await tx.query<{ id: string }>(
          `SELECT id FROM users WHERE org_id = $1 AND role = 'admin' AND active ORDER BY id FOR UPDATE`,
          [target.org_id],
        );
        if (admins.every((admin) => admin.id === id)) {
          throw unprocessable('Every organisation needs at least one active administrator.');
        }
      }
      await tx.query(
        `UPDATE users SET name = COALESCE($2, name), role = COALESCE($3, role), active = COALESCE($4, active),
                          session_version = session_version + $5
         WHERE id = $1`,
        [id, patch.name?.trim() ?? null, patch.role ?? null, patch.active ?? null, deactivating ? 1 : 0],
      );
      const changes: Record<string, string | boolean> = {};
      if (patch.name !== undefined && patch.name.trim() !== target.name) changes.name = patch.name.trim();
      if (roleChanging) changes.role = patch.role!;
      if (patch.active !== undefined && patch.active !== target.active) changes.active = patch.active;
      if (Object.keys(changes).length > 0) {
        await this.audit.record(
          {
            orgId: target.org_id,
            userId: actor.userId,
            action: 'user_updated',
            targetUserId: id,
            details: changes,
            ip: context.ip,
          },
          tx,
        );
      }
      return this.row(id, tx);
    });
    return this.toMember(updated);
  }

  /** Sets a temporary password (to be changed at next sign-in) and ends the member's sessions. */
  async resetMemberPassword(
    actor: Actor,
    id: string,
    input: { password: string; resetMfa?: boolean | undefined },
    context: RequestContext = {},
  ): Promise<MemberView> {
    const target = await this.row(id);
    this.assertCanManage(actor, target.org_id);
    if (id === actor.userId) throw unprocessable('Use “Change password” on your account page instead.');
    const clearMfa = input.resetMfa === true;
    await this.db.query(
      `UPDATE users SET password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = NULL,
                        session_version = session_version + 1,
                        totp_secret = CASE WHEN $3 THEN NULL ELSE totp_secret END,
                        totp_pending_secret = CASE WHEN $3 THEN NULL ELSE totp_pending_secret END,
                        totp_enabled_at = CASE WHEN $3 THEN NULL ELSE totp_enabled_at END,
                        totp_last_step = CASE WHEN $3 THEN NULL ELSE totp_last_step END,
                        recovery_codes = CASE WHEN $3 THEN '[]'::jsonb ELSE recovery_codes END
       WHERE id = $1`,
      [id, await hashPassword(input.password), clearMfa],
    );
    await this.audit.record({
      orgId: target.org_id,
      userId: actor.userId,
      action: 'password_reset',
      targetUserId: id,
      details: { mfaReset: clearMfa },
      ip: context.ip,
    });
    return this.toMember(await this.row(id));
  }

  private isPlatformAdmin(actor: Actor): boolean {
    return actor.orgType === 'platform' && actor.role === 'admin';
  }

  private assertCanManage(actor: Actor, orgId: string): void {
    if (actor.role !== 'admin') throw forbidden('Only administrators can manage the team.');
    if (orgId !== actor.orgId && !this.isPlatformAdmin(actor)) throw notFound('User');
  }

  // ---------------------------------------------------------------- helpers

  private async bumpSessionVersion(id: string): Promise<number> {
    const { rows } = await this.db.query<{ session_version: number }>(
      'UPDATE users SET session_version = session_version + 1 WHERE id = $1 RETURNING session_version',
      [id],
    );
    return rows[0]!.session_version;
  }

  private async row(id: string, db: Queryable = this.db): Promise<UserRow> {
    const { rows } = await db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    if (!rows[0]) throw notFound('User');
    return rows[0];
  }

  private record(
    row: UserRow,
    action: AuditAction,
    context: RequestContext,
    details?: Record<string, string | number | boolean>,
  ) {
    return this.audit.record({ orgId: row.org_id, userId: row.id, action, details, ip: context.ip });
  }

  private toMember(row: UserRow): MemberView {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      active: row.active,
      locked: row.locked_until !== null && row.locked_until.getTime() > Date.now(),
      mfaEnabled: row.totp_secret !== null,
      mustChangePassword: row.must_change_password,
      lastLoginAt: isoOrNull(row.last_login_at),
      createdAt: iso(row.created_at),
    };
  }

  private async toView(row: UserRow): Promise<UserView> {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      lastLoginAt: isoOrNull(row.last_login_at),
      mfaEnabled: row.totp_secret !== null,
      mustChangePassword: row.must_change_password,
      emailTopics: row.email_topics,
      organization: await this.organizations.get(row.org_id),
    };
  }
}
