import type { Queryable } from '../db/client.js';
import { isUniqueViolation } from '../db/client.js';
import type { UserRole } from '../domain.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { conflict, notFound, unauthorized } from '../lib/errors.js';
import type { OrganizationService, OrganizationView } from './organizations.js';
import { isoOrNull } from './util.js';

export interface UserView {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  lastLoginAt: string | null;
  organization: OrganizationView;
}

interface UserRow {
  id: string;
  org_id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string;
  last_login_at: Date | null;
}

export interface CreateUserInput {
  orgId: string;
  email: string;
  name: string;
  role: UserRole;
  password: string;
}

export class UserService {
  /** Hash checked for unknown emails, so a login takes as long whether or not the account exists. */
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly db: Queryable,
    private readonly organizations: OrganizationService,
  ) {}

  async create(input: CreateUserInput, db: Queryable = this.db): Promise<{ id: string }> {
    try {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          input.orgId,
          input.email.trim().toLowerCase(),
          input.name.trim(),
          input.role,
          await hashPassword(input.password),
        ],
      );
      return rows[0]!;
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`An account for ${input.email} already exists.`);
      throw error;
    }
  }

  async authenticate(email: string, password: string): Promise<UserView> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE lower(email) = lower($1)', [
      email.trim(),
    ]);
    const row = rows[0];
    if (!row) {
      this.dummyHash ??= hashPassword('not-a-real-password');
      await verifyPassword(password, await this.dummyHash);
      throw unauthorized('Email or password is incorrect.');
    }
    if (!(await verifyPassword(password, row.password_hash)))
      throw unauthorized('Email or password is incorrect.');
    await this.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [row.id]);
    return this.toView({ ...row, last_login_at: new Date() });
  }

  async get(id: string): Promise<UserView> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    if (!rows[0]) throw notFound('User');
    return this.toView(rows[0]);
  }

  private async toView(row: UserRow): Promise<UserView> {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      lastLoginAt: isoOrNull(row.last_login_at),
      organization: await this.organizations.get(row.org_id),
    };
  }
}
