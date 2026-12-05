import { generateKeyPair, keyFingerprint, type Hex, type OrgType } from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import type { KeyVault } from '../lib/crypto.js';
import { notFound } from '../lib/errors.js';
import { iso } from './util.js';

export interface OrganizationView {
  id: string;
  name: string;
  type: OrgType;
  country: string;
  gs1CompanyPrefix: string | null;
  publicKey: Hex;
  fingerprint: string;
  createdAt: string;
}

/** An organisation's identity with its decrypted signing key. Never leaves the process. */
export interface Signer {
  id: string;
  name: string;
  type: OrgType;
  publicKey: Hex;
  secretKey: Hex;
}

interface OrganizationRow {
  id: string;
  name: string;
  type: OrgType;
  country: string;
  gs1_company_prefix: string | null;
  public_key: Hex;
  created_at: Date;
}

const COLUMNS = 'id, name, type, country, gs1_company_prefix, public_key, created_at';

function toView(row: OrganizationRow): OrganizationView {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    country: row.country,
    gs1CompanyPrefix: row.gs1_company_prefix,
    publicKey: row.public_key,
    fingerprint: keyFingerprint(row.public_key),
    createdAt: iso(row.created_at),
  };
}

export interface CreateOrganizationInput {
  name: string;
  type: OrgType;
  country: string;
  gs1CompanyPrefix?: string | null | undefined;
}

/**
 * Every organisation gets its own Ed25519 key pair at creation. The public key is published
 * (and embedded in every event it signs); the secret key is stored encrypted under the
 * platform's master key and only decrypted in memory to sign.
 */
export class OrganizationService {
  constructor(
    private readonly db: Queryable,
    private readonly vault: KeyVault,
  ) {}

  async create(input: CreateOrganizationInput, db: Queryable = this.db): Promise<OrganizationView> {
    const keys = generateKeyPair();
    const { rows } = await db.query<OrganizationRow>(
      `INSERT INTO organizations (name, type, country, gs1_company_prefix, public_key, encrypted_secret_key)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
      [
        input.name.trim(),
        input.type,
        input.country.toUpperCase(),
        input.gs1CompanyPrefix ?? null,
        keys.publicKey,
        this.vault.encrypt(keys.secretKey),
      ],
    );
    return toView(rows[0]!);
  }

  async list(): Promise<OrganizationView[]> {
    const { rows } = await this.db.query<OrganizationRow>(
      `SELECT ${COLUMNS} FROM organizations ORDER BY type, name`,
    );
    return rows.map(toView);
  }

  async get(id: string, db: Queryable = this.db): Promise<OrganizationView> {
    const { rows } = await db.query<OrganizationRow>(`SELECT ${COLUMNS} FROM organizations WHERE id = $1`, [
      id,
    ]);
    if (!rows[0]) throw notFound('Organisation');
    return toView(rows[0]);
  }

  async signer(id: string, db: Queryable = this.db): Promise<Signer> {
    const { rows } = await db.query<{
      id: string;
      name: string;
      type: OrgType;
      public_key: Hex;
      encrypted_secret_key: string;
    }>('SELECT id, name, type, public_key, encrypted_secret_key FROM organizations WHERE id = $1', [id]);
    const row = rows[0];
    if (!row) throw notFound('Organisation');
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      publicKey: row.public_key,
      secretKey: this.vault.decrypt(row.encrypted_secret_key) as Hex,
    };
  }
}
