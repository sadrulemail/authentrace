import { EventEmitter } from 'node:events';
import { parseProductCode, type Hex } from '@authentrace/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDatabase } from '../src/db/client.js';
import { serialQueue } from '../src/lib/serial-queue.js';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, FakeChain, silentLog, TEST_ENV, type TestApp } from './helpers.js';

/**
 * Regression tests for defects found in the December 2026 audit. Each one failed before its fix.
 */

const ACCOUNTS = {
  platform: 'admin@authentrace.test',
  riverstone: 'qa@riverstone.test',
  harvest: 'ops@harvestvalley.test',
  delta: 'warehouse@deltapharma.test',
  citycare: 'store@citycare.test',
  freshmart: 'store@freshmart.test',
} as const;
type Account = keyof typeof ACCOUNTS;

/** A chain whose recall transactions fail while `down` is set, like an RPC node that is offline. */
class FlakyChain extends FakeChain {
  down = false;
  override async publishRecall(lotKey: Hex, reason: string) {
    if (this.down) throw new Error('RPC node unreachable');
    return super.publishRecall(lotKey, reason);
  }
}

const chain = new FlakyChain();
let t: TestApp;
const token = {} as Record<Account, string>;
const org = {} as Record<Account, string>;

const as = (who: Account) => ({
  get: (url: string) => t.request('GET', url, { token: token[who] }),
  post: (url: string, body: unknown = {}) => t.request('POST', url, { token: token[who], body }),
});

async function lotId(lot: string): Promise<string> {
  const { rows } = await t.db.query<{ id: string }>('SELECT id FROM batches WHERE lot = $1', [lot]);
  return rows[0]!.id;
}

async function productId(name: string): Promise<string> {
  const { rows } = await t.db.query<{ id: string }>('SELECT id FROM products WHERE name LIKE $1', [
    `${name}%`,
  ]);
  return rows[0]!.id;
}

const isoDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

async function createLot(lot: string, overrides: Record<string, unknown> = {}) {
  return as('riverstone').post('/v1/lots', {
    productId: await productId('Napacet'),
    lot,
    quantity: 4,
    manufacturedOn: isoDay(-10),
    expiresOn: isoDay(700),
    facility: 'Plant 2, Gazipur',
    originCountry: 'BD',
    ...overrides,
  });
}

beforeAll(async () => {
  t = await createTestApp({ chain });
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
    org[account] = (await t.request('GET', '/v1/auth/me', { token: token[account] })).body.organization.id;
  }
}, 120_000);

afterAll(async () => {
  await t?.close();
});

describe('client addresses behind the reverse proxy', () => {
  it('reads TRUST_PROXY as a count or a list of addresses, and nothing else', () => {
    const parse = (value: string) => loadConfig({ ...TEST_ENV, TRUST_PROXY: value }).trustProxy;
    expect(['false', '0', 'true', '1', '2'].map(parse)).toEqual([false, false, 1, 1, 2]);
    expect(parse('10.0.0.0/8, 2001:db8::1')).toEqual(['10.0.0.0/8', '2001:db8::1']);
    for (const bad of ['yes', '-1', '10.0.0.0/33', '10.0.0.0/8,nginx', '10.0.0.1/8/8']) {
      expect(() => parse(bad), bad).toThrow(/TRUST_PROXY/);
    }
  });

  it('ignores addresses the client writes into X-Forwarded-For itself', async () => {
    const app = await createTestApp({ env: { TRUST_PROXY: 'true', RATE_LIMIT_LOGIN: '3' } });
    try {
      const statuses: number[] = [];
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const response = await app.request('POST', '/v1/auth/login', {
          body: { email: 'nobody@example.test', password: 'wrong' },
          // nginx appends the real address to whatever the client sent.
          headers: { 'x-forwarded-for': `198.51.100.${attempt}, 203.0.113.7` },
        });
        statuses.push(response.status);
      }
      expect(statuses).toEqual([401, 401, 401, 429, 429]);
    } finally {
      await app.close();
    }
  });

  it('does not believe the header at all when a client reaches the API directly', async () => {
    const app = await createTestApp({ env: { TRUST_PROXY: '1', RATE_LIMIT_LOGIN: '2' } });
    try {
      const statuses: number[] = [];
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const response = await app.app.inject({
          method: 'POST',
          url: '/v1/auth/login',
          remoteAddress: '8.8.4.4',
          headers: { 'x-forwarded-for': `198.51.100.${attempt}` },
          payload: { email: 'nobody@example.test', password: 'wrong' },
        });
        statuses.push(response.statusCode);
      }
      expect(statuses).toEqual([401, 401, 429, 429]);
    } finally {
      await app.close();
    }
  });

  it('tells clients behind the proxy apart', async () => {
    const app = await createTestApp({ env: { TRUST_PROXY: 'true', RATE_LIMIT_LOGIN: '1' } });
    try {
      for (const client of ['203.0.113.7', '203.0.113.8']) {
        const response = await app.request('POST', '/v1/auth/login', {
          body: { email: 'nobody@example.test', password: 'wrong' },
          headers: { 'x-forwarded-for': client },
        });
        expect(response.status).toBe(401);
      }
    } finally {
      await app.close();
    }
  });
});

describe('text the database cannot store', () => {
  it('answers 400, not a server error, on public and signed-in endpoints', async () => {
    const verify = await t.request('POST', '/v1/verify', {
      body: { gtin: '02000010000012', lot: 'A\u0000B', serial: 'SN1', deviceId: 'device-00000001' },
    });
    expect(verify.status).toBe(400);
    const report = await t.request('POST', '/v1/reports', {
      body: {
        gtin: '02000010000012',
        category: 'other',
        description: 'A description with a \u0000 character in it',
        deviceId: 'device-00000001',
      },
    });
    expect(report.status).toBe(400);
    expect((await as('riverstone').get('/v1/products?search=%00')).status).toBe(400);
    const product = await as('riverstone').post('/v1/products', {
      gtin: '02000010000777',
      name: 'Broken text',
      category: 'other',
      attributes: { note: 'half a character: \ud83d' },
    });
    expect(product.status).toBe(400);
    // Complete characters outside the basic plane stay welcome.
    const emoji = await t.request('POST', '/v1/verify', {
      body: { gtin: '02000010000012', lot: '📦', serial: 'SN1', deviceId: 'device-00000001' },
    });
    expect(emoji.status).toBe(200);
  });

  it('does not accept names made of spaces', async () => {
    const partner = await as('platform').post('/v1/organizations', {
      name: '   ',
      type: 'distributor',
      country: 'BD',
      admin: { name: 'Someone', email: 'blank@example.test', password: 'a-long-test-password' },
    });
    expect(partner.status).toBe(400);
    expect((await createLot('BLANK-1', { facility: '    ' })).status).toBe(400);
    expect(
      (await as('riverstone').post(`/v1/lots/${await lotId('NPC-2611A')}/recall`, { reason: '       ' }))
        .status,
    ).toBe(400);
  });
});

describe('what a unit’s scan history says', () => {
  let code: { gtin: string; lot: string; serial: string; signature?: string | undefined };
  const verify = (device: string, extra: Record<string, unknown> = {}) =>
    t.request('POST', '/v1/verify', { body: { ...code, deviceId: device, country: 'BD', ...extra } });

  beforeAll(async () => {
    const created = await createLot('HISTORY-1');
    const labels = await as('riverstone').get(`/v1/lots/${created.body.id}/labels`);
    const parsed = parseProductCode(labels.body.labels[0].url)!;
    code = { gtin: parsed.gtin, lot: parsed.lot!, serial: parsed.serial!, signature: parsed.signature };
  });

  it('is not changed by forged copies of the code', async () => {
    await verify('genuine-buyer-01');
    for (let i = 0; i < 8; i += 1) {
      const forged = await verify(`forger-device-${i}`, {
        signature: 'A'.repeat(86),
        lat: i % 2 ? 52.5 : 23.7,
        lng: i % 2 ? 13.4 : 90.4,
      });
      expect(forged.body.verdict).toBe('counterfeit');
    }
    const genuine = await verify('genuine-buyer-01');
    const codes = genuine.body.reasons.map((reason: { code: string }) => reason.code);
    expect(codes).not.toContain('CLONE_SUSPECTED');
    expect(codes).not.toContain('IMPOSSIBLE_TRAVEL');
    expect(genuine.body.scans).toMatchObject({ totalScans: 2, distinctDevices: 1 });
  });

  it('counts every scan, however many there are', async () => {
    const { rows } = await t.db.query<{ id: string }>(
      'SELECT i.id FROM items i JOIN batches b ON b.id = i.batch_id WHERE b.lot = $1 AND i.serial = $2',
      [code.lot, code.serial],
    );
    await t.db.query(
      `INSERT INTO scans (item_id, gtin, lot, serial, verdict, reasons, signature_status, device_hash, created_at)
       SELECT $1, $2, $3, $4, 'authentic', '[]', 'valid', 'old-device-' || (n % 7),
              timestamptz '2026-01-01T00:00:00Z' + n * interval '1 minute'
       FROM generate_series(0, 699) AS n`,
      [rows[0]!.id, code.gtin, code.lot, code.serial],
    );
    const result = await verify('genuine-buyer-01');
    expect(result.body.scans).toMatchObject({
      totalScans: 703,
      distinctDevices: 8,
      firstScannedAt: '2026-01-01T00:00:00.000Z',
      previousScansOnThisDevice: 2,
    });
  });
});

describe('dates that cannot be right', () => {
  it('refuses a lot made in the future', async () => {
    expect((await createLot('FUTURE-1', { manufacturedOn: isoDay(5) })).status).toBe(422);
  });

  it('refuses events from before the lot was made', async () => {
    const created = await createLot('EARLY-1');
    const store = (days: number) =>
      as('riverstone').post(`/v1/lots/${created.body.id}/events`, {
        type: 'stored',
        occurredAt: new Date(Date.now() + days * 86_400_000).toISOString(),
      });
    expect((await store(-400)).status).toBe(422);
    expect((await store(-5)).status).toBe(201);
  });

  it('does not let an expired unit be sold', async () => {
    const created = await createLot('EXPIRED-1', { manufacturedOn: isoDay(-60), expiresOn: isoDay(-5) });
    const id = created.body.id;
    await as('riverstone').post(`/v1/lots/${id}/events`, { type: 'shipped', recipientOrgId: org.citycare });
    await as('citycare').post(`/v1/lots/${id}/events`, { type: 'received' });
    const sold = await as('citycare').post(`/v1/lots/${id}/events`, {
      type: 'sold',
      serials: [created.body.events[0].payload.serials[0]],
    });
    expect(sold.status).toBe(422);
    expect(sold.body.error.message).toMatch(/expired/i);
    // A sale made before the expiry date can still be recorded late.
    const late = await as('citycare').post(`/v1/lots/${id}/events`, {
      type: 'sold',
      serials: [created.body.events[0].payload.serials[0]],
      occurredAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
    });
    expect(late.status).toBe(201);
  });

  it('writes country codes into the ledger in one form', async () => {
    const created = await createLot('COUNTRY-1');
    const event = await as('riverstone').post(`/v1/lots/${created.body.id}/events`, {
      type: 'stored',
      location: { name: 'Warehouse', country: 'bd' },
    });
    expect(event.body.payload.location.country).toBe('BD');
  });
});

describe('serial numbers', () => {
  it('are unique across all lots of a product, as a GS1 SGTIN must be', async () => {
    const first = await createLot('SERIAL-1');
    const second = await createLot('SERIAL-2');
    const serials = [first, second].flatMap((lot) => lot.body.events[0].payload.serials as string[]);
    expect(new Set(serials).size).toBe(8);
    const { rows } = await t.db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (
         SELECT b.product_id, i.serial FROM items i JOIN batches b ON b.id = i.batch_id
         GROUP BY b.product_id, i.serial HAVING count(*) > 1) duplicates`,
    );
    expect(rows[0]!.count).toBe(0);
    // Each prefix counts on its own.
    const other = await createLot('SERIAL-3', { serialPrefix: 'NPX' });
    expect(other.body.events[0].payload.serials[0]).toBe('NPX000001');
  });
});

describe('scratch-off PINs', () => {
  it('are not readable with a read-only account, but are with a label-printing key', async () => {
    const id = await lotId('NPC-2611A');
    const viewer = await as('riverstone').post('/v1/users', {
      name: 'Read Only',
      email: 'viewer@riverstone.test',
      role: 'viewer',
      password: 'a-temporary-password',
    });
    expect(viewer.status).toBe(201);
    await t.db.query('UPDATE users SET must_change_password = false WHERE id = $1', [viewer.body.id]);
    const viewerToken = await t.login('viewer@riverstone.test', 'a-temporary-password');
    expect((await t.request('GET', `/v1/lots/${id}/labels`, { token: viewerToken })).status).toBe(403);
    const lot = await t.request('GET', `/v1/lots/${id}`, { token: viewerToken });
    expect(lot.body.permissions.printLabels).toBe(false);

    const key = await as('riverstone').post('/v1/api-keys', { name: 'Printer', scopes: ['labels:read'] });
    expect((await t.request('GET', `/v1/lots/${id}/labels`, { token: key.body.key })).status).toBe(200);
  });
});

describe('recalls and the blockchain', () => {
  it('publishes a recall later when the chain was unreachable', async () => {
    const created = await createLot('RECALL-1');
    chain.down = true;
    const recalled = await as('riverstone').post(`/v1/lots/${created.body.id}/recall`, {
      reason: 'Stability test failed',
    });
    expect(recalled.status).toBe(200);
    expect(recalled.body.recall.txHash).toBeNull();

    chain.down = false;
    await t.services.anchors.anchorPending();
    const later = await as('riverstone').get(`/v1/lots/${created.body.id}`);
    expect(later.body.recall.txHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('does not call a lot tampered because the platform moved to another registry', async () => {
    const id = await lotId('NPC-2611A');
    expect((await as('riverstone').get(`/v1/lots/${id}/integrity`)).body).toMatchObject({
      valid: true,
      anchors: { rootsOnChain: true },
    });
    const moved = new FakeChain();
    Object.assign(moved.info, { contractAddress: `0x${'cd'.repeat(20)}` });
    const { app } = await buildApp({ config: t.config, db: t.db, chain: moved });
    try {
      const response = await app.inject({
        method: 'GET',
        url: `/v1/lots/${id}/integrity`,
        headers: { authorization: `Bearer ${token.riverstone}` },
      });
      expect(response.json()).toMatchObject({ valid: true, anchors: { rootsOnChain: null } });
    } finally {
      await app.close();
    }
  });
});

describe('the append-only ledger', () => {
  it('refuses changes to every recorded column, and to emptying a table', async () => {
    const id = await lotId('NPC-2611A');
    for (const change of [
      "type = 'stored'",
      `actor_org_id = '${org.freshmart}'`,
      `recipient_org_id = '${org.freshmart}'`,
      'item_count = 1',
      "created_at = now() - interval '1 day'",
      'recorded_by = NULL',
    ]) {
      await expect(
        t.db.query(`UPDATE events SET ${change} WHERE batch_id = $1 AND type = 'shipped'`, [id]),
        change,
      ).rejects.toThrow(/append-only/);
    }
    for (const table of ['events', 'event_items', 'anchors', 'audit_log', 'reports']) {
      await expect(t.db.exec(`TRUNCATE ${table} CASCADE`), table).rejects.toThrow(/cannot be/);
    }
    await expect(t.db.exec('UPDATE anchors SET event_count = event_count + 1')).rejects.toThrow(/cannot be/);
    await expect(t.db.exec('UPDATE event_items SET item_id = item_id')).rejects.toThrow(/cannot be/);
  });

  it('catches a relabelled event even when the guard is bypassed', async () => {
    const created = await createLot('TAMPER-1');
    const id = created.body.id;
    await as('riverstone').post(`/v1/lots/${id}/events`, { type: 'shipped', recipientOrgId: org.delta });
    expect((await as('riverstone').get(`/v1/lots/${id}/integrity`)).body.valid).toBe(true);

    await t.db.exec('ALTER TABLE events DISABLE TRIGGER events_append_only');
    await t.db.query(
      `UPDATE events SET recipient_org_id = $2, type = 'stored' WHERE batch_id = $1 AND type = 'shipped'`,
      [id, org.citycare],
    );
    await t.db.exec('ALTER TABLE events ENABLE TRIGGER events_append_only');

    const audit = await as('riverstone').get(`/v1/lots/${id}/integrity`);
    expect(audit.body.valid).toBe(false);
    expect(audit.body.records).toMatchObject({ valid: false });
    // What is shown comes from the signed record, not from the changed column.
    const lot = await as('riverstone').get(`/v1/lots/${id}`);
    expect(lot.body.events.map((event: { type: string }) => event.type)).toEqual(['commissioned', 'shipped']);
  });
});

describe('anchoring on demand', () => {
  it('is rate limited: every run can cost a transaction', async () => {
    const statuses = new Set<number>();
    for (let i = 0; i < 12; i += 1) statuses.add((await as('riverstone').post('/v1/anchors/run')).status);
    expect([...statuses].sort()).toEqual([200, 429]);
  });
});

describe('transactions on-chain', () => {
  it('are sent one at a time, and a failed one does not stop the rest', async () => {
    const inTurn = serialQueue();
    const log: string[] = [];
    const job = (name: string, fails = false) =>
      inTurn(async () => {
        log.push(`${name} starts`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.push(`${name} ends`);
        if (fails) throw new Error(name);
        return name;
      });
    const results = await Promise.allSettled([job('a'), job('b', true), job('c')]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  });
});

describe('a PostgreSQL connection that drops', () => {
  /** Stands in for pg's client: the server closes the connection while a transaction is open. */
  class DroppingClient extends EventEmitter {
    released: unknown = 'not released';
    async query(text: string) {
      if (text === 'BEGIN') return { rows: [] };
      const error = new Error('terminating connection due to administrator command');
      this.emit('error', error);
      throw error;
    }
    release(error?: Error) {
      this.released = error;
    }
  }

  it('fails the request, not the process, and does not go back into the pool', async () => {
    const client = new DroppingClient();
    const connect = vi.spyOn(pg.Pool.prototype, 'connect').mockImplementation(async () => client);
    const on = vi.spyOn(pg.Pool.prototype, 'on');
    try {
      const db = await createDatabase({ url: 'postgres://localhost/none', pgliteDataDir: '' });
      await expect(db.transaction((tx) => tx.query('SELECT 1'))).rejects.toThrow(/terminating connection/);
      expect(client.released).toBeInstanceOf(Error);
      expect(client.listenerCount('error')).toBe(0);
      // Idle connections report their loss to the pool.
      expect(on.mock.calls.map(([event]) => event)).toContain('error');
    } finally {
      connect.mockRestore();
      on.mockRestore();
    }
  });
});
