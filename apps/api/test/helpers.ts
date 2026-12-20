import type { Hex } from '@authentrace/core';
import { buildApp } from '../src/app.js';
import type { ChainGateway, ChainInfo, ChainReceipt } from '../src/chain/types.js';
import { loadConfig } from '../src/config.js';
import { createDatabase } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import type { EmailMessage, Mailer } from '../src/lib/mailer.js';
import { DEMO_PASSWORD } from '../src/seed/demo.js';

/** Test configuration: in-memory database, fixed test-only secrets, no scheduled anchoring. */
export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  PGLITE_DATA_DIR: 'memory://',
  JWT_SECRET: 'test-only-jwt-secret-0123456789abcdef',
  KEY_ENCRYPTION_KEY: '0f'.repeat(32),
  PUBLIC_VERIFY_URL: 'https://verify.example.test',
  PUBLIC_API_URL: 'https://api.example.test',
  ANCHOR_INTERVAL_SECONDS: '0',
  RATE_LIMIT_VERIFY: '1000',
  RATE_LIMIT_LOGIN: '1000',
  RATE_LIMIT_REPORT: '1000',
  WEBHOOK_INTERVAL_SECONDS: '0',
};

export const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

/** An in-memory stand-in for the AuthenticityRegistry contract. */
export class FakeChain implements ChainGateway {
  readonly info: ChainInfo = {
    mode: 'evm',
    network: 'Test chain',
    chainId: 31337,
    contractAddress: `0x${'ab'.repeat(20)}`,
    explorerUrl: null,
  };
  readonly roots = new Map<Hex, ChainReceipt>();
  readonly recalls = new Map<Hex, string>();
  private block = 100;

  private receipt(): ChainReceipt {
    this.block += 1;
    return { txHash: `0x${this.block.toString(16).padStart(64, '0')}`, blockNumber: this.block };
  }

  async anchorRoot(root: Hex): Promise<ChainReceipt> {
    if (this.roots.has(root)) throw new Error('AlreadyAnchored');
    const receipt = this.receipt();
    this.roots.set(root, receipt);
    return receipt;
  }

  async findAnchor(root: Hex) {
    return this.roots.get(root) ?? null;
  }

  async isAnchored(root: Hex) {
    return this.roots.has(root);
  }

  async publishRecall(lotKey: Hex, reason: string): Promise<ChainReceipt> {
    if (this.recalls.has(lotKey)) throw new Error('AlreadyRecalled');
    this.recalls.set(lotKey, reason);
    return this.receipt();
  }
}

export interface Response<T = any> {
  status: number;
  headers: Record<string, unknown>;
  body: T;
}

/** A mail server stand-in that keeps what it was given, and refuses while `failing` is set. */
export class FakeMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  failing: string | null = null;

  async send(message: EmailMessage): Promise<void> {
    if (this.failing) throw new Error(this.failing);
    this.sent.push(message);
  }

  close(): void {}
}

export async function createTestApp(
  options: { chain?: ChainGateway; env?: Record<string, string>; mailer?: Mailer } = {},
) {
  const config = loadConfig({ ...TEST_ENV, ...options.env });
  const db = await createDatabase(config.database);
  await migrate(db);
  const chain = options.chain ?? new FakeChain();
  const { app, services } = await buildApp({ config, db, chain, mailer: options.mailer });
  await app.ready();

  async function request<T = any>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response<T>> {
    const response = await app.inject({
      method,
      url,
      headers: {
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { payload: options.body as object }),
    });
    const type = String(response.headers['content-type'] ?? '');
    return {
      status: response.statusCode,
      headers: response.headers,
      body: (type.includes('json') ? response.json() : response.body) as T,
    };
  }

  async function login(email: string, password = DEMO_PASSWORD): Promise<string> {
    const response = await request<{ token: string }>('POST', '/v1/auth/login', {
      body: { email, password },
    });
    if (response.status !== 200)
      throw new Error(`Login failed for ${email}: ${JSON.stringify(response.body)}`);
    return response.body.token;
  }

  return {
    app,
    services,
    db,
    chain,
    config,
    request,
    login,
    close: async () => {
      await app.close();
      await db.close();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;
