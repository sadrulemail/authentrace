import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../src/domain.js';
import { isPublicAddress, postJson } from '../src/lib/outbound.js';
import { verifyWebhook } from '../src/lib/webhook-signature.js';
import { seedDemoData } from '../src/seed/demo.js';
import { WebhookService } from '../src/services/webhooks.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

const ACCOUNTS = {
  riverstone: 'qa@riverstone.test',
  greenloom: 'ops@greenloom.test',
  delta: 'warehouse@deltapharma.test',
  regulator: 'inspector@ndra.test',
} as const;
type Account = keyof typeof ACCOUNTS;

let t: TestApp;
const token = {} as Record<Account, string>;
let riverstoneAdmin: Actor;
/** A Riverstone lot that Delta Pharma handled, a unit of it, and a Greenloom lot. */
let lot: { id: string; gtin: string; lot: string; serial: string; productId: string };
let greenloomLotId: string;

// ------------------------------------------------------------ a webhook receiver on localhost

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}
const received: Received[] = [];
let respond: (path: string) => number = () => 200;
let server: Server;
let receiver: string;

const messages = (path: string) =>
  received
    .filter((message) => message.path === path)
    .map((message) => ({ ...message, json: JSON.parse(message.body) }));

const signedBy = (secret: string, message: Received) =>
  verifyWebhook(
    secret,
    {
      id: String(message.headers['webhook-id']),
      timestamp: String(message.headers['webhook-timestamp']),
      signature: String(message.headers['webhook-signature']),
    },
    message.body,
  );

const deliver = () => t.services.webhooks.dispatchDue();

let reportCount = 0;
/** Files a consumer report on the Riverstone unit, from a fresh device each time. */
const fileReport = (extra: Record<string, unknown> = {}) =>
  t.request('POST', '/v1/reports', {
    body: {
      gtin: lot.gtin,
      lot: lot.lot,
      serial: lot.serial,
      category: 'quality_defect',
      description: 'The blister pack was already open when I bought it.',
      deviceId: `integration-phone-${++reportCount}`,
      lang: 'en',
      ...extra,
    },
  });

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const path = request.url ?? '';
      received.push({ path, headers: request.headers, body });
      response.statusCode = respond(path);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  receiver = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  t = await createTestApp({ env: { WEBHOOK_ALLOW_PRIVATE_NETWORKS: 'true' } });
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
  }
  const { rows: admins } = await t.db.query<{ id: string; org_id: string }>(
    `SELECT id, org_id FROM users WHERE email = $1`,
    [ACCOUNTS.riverstone],
  );
  riverstoneAdmin = {
    userId: admins[0]!.id,
    orgId: admins[0]!.org_id,
    orgType: 'manufacturer',
    role: 'admin',
  };
  const { rows: lots } = await t.db.query<typeof lot>(
    `SELECT b.id, p.gtin, b.lot, i.serial, p.id AS "productId" FROM batches b
     JOIN products p ON p.id = b.product_id
     JOIN organizations maker ON maker.id = p.org_id
     JOIN items i ON i.batch_id = b.id
     WHERE maker.name LIKE 'Riverstone%' AND b.status = 'active'
       AND EXISTS (SELECT 1 FROM events e JOIN organizations o ON o.id IN (e.actor_org_id, e.recipient_org_id)
                   WHERE e.batch_id = b.id AND o.name = 'Delta Pharma Distribution')
     ORDER BY b.lot, i.serial LIMIT 1`,
  );
  lot = lots[0]!;
  const { rows: other } = await t.db.query<{ id: string }>(
    `SELECT b.id FROM batches b JOIN products p ON p.id = b.product_id
     JOIN organizations o ON o.id = p.org_id WHERE o.name LIKE 'Greenloom%' LIMIT 1`,
  );
  greenloomLotId = other[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await new Promise((resolve) => server?.close(resolve));
});

describe('API keys', () => {
  let readKey: { id: string; key: string };

  const createKey = async (body: Record<string, unknown>, account: Account | string = 'riverstone') => {
    const response = await t.request('POST', '/v1/api-keys', {
      token: account in token ? token[account as Account] : account,
      body,
    });
    expect(response.status).toBe(201);
    return {
      id: response.body.apiKey.id as string,
      key: response.body.key as string,
      view: response.body.apiKey,
    };
  };
  const withKey = (method: 'GET' | 'POST' | 'PATCH', url: string, key: string, body?: unknown) =>
    t.request(method, url, { token: key, ...(body === undefined ? {} : { body }) });

  it('shows a new key once and stores only a keyed hash of it', async () => {
    const created = await createKey({
      name: 'ERP connector',
      scopes: ['read', 'labels:read'],
      expiresInDays: 90,
    });
    readKey = created;
    expect(created.key).toMatch(/^atk_[A-Za-z0-9_-]{43}$/);
    expect(created.view).toMatchObject({
      name: 'ERP connector',
      prefix: created.key.slice(0, 12),
      scopes: ['read', 'labels:read'],
      status: 'active',
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(Date.parse(created.view.expiresAt) - Date.now()).toBeGreaterThan(89 * 86_400_000);

    const { rows } = await t.db.query<{ key_hash: string }>('SELECT key_hash FROM api_keys WHERE id = $1', [
      created.id,
    ]);
    expect(rows[0]!.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.key_hash).not.toContain(created.key.slice(4));

    const list = await t.request('GET', '/v1/api-keys', { token: token.riverstone });
    expect(list.body.apiKeys.map((key: { id: string }) => key.id)).toContain(created.id);
    expect(JSON.stringify(list.body)).not.toContain(created.key);
  });

  it('opens only the endpoints its scopes allow, within its organisation', async () => {
    const { key } = readKey;
    expect((await withKey('GET', '/v1/lots', key)).status).toBe(200);
    expect((await withKey('GET', `/v1/lots/${lot.id}/labels`, key)).status).toBe(200);
    expect((await withKey('GET', `/v1/lots/${greenloomLotId}`, key)).status).toBe(404);

    const write = await withKey('POST', `/v1/lots/${lot.id}/events`, key, { type: 'inspected' });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('INSUFFICIENT_SCOPE');

    for (const url of ['/v1/auth/me', '/v1/api-keys', '/v1/webhooks', '/v1/users', '/v1/audit']) {
      const closed = await withKey('GET', url, key);
      expect(closed.status, url).toBe(403);
      expect(closed.body.error.code, url).toBe('API_KEY_NOT_ALLOWED');
    }
    expect((await withKey('POST', '/v1/auth/sessions/revoke', key)).status).toBe(403);

    const list = await t.request('GET', '/v1/api-keys', { token: token.riverstone });
    const used = list.body.apiKeys.find((entry: { id: string }) => entry.id === readKey.id);
    expect(used.lastUsedAt).toEqual(expect.any(String));
  });

  it('writes within its scopes, as its creator', async () => {
    const { key } = await createKey({ name: 'PIM sync', scopes: ['read', 'products:write'] });
    const patched = await withKey('PATCH', `/v1/products/${lot.productId}`, key, {
      description: 'Paracetamol 500 mg film-coated tablets (updated by the PIM).',
    });
    expect(patched.status).toBe(200);
    expect(patched.body.description).toContain('updated by the PIM');
    const labels = await withKey('GET', `/v1/lots/${lot.id}/labels`, key);
    expect(labels.status).toBe(403);
  });

  it('stops working when revoked or expired, and rejects unknown keys', async () => {
    const revoked = await t.request('DELETE', `/v1/api-keys/${readKey.id}`, { token: token.riverstone });
    expect(revoked.status).toBe(200);
    expect(revoked.body.status).toBe('revoked');
    expect((await withKey('GET', '/v1/lots', readKey.key)).status).toBe(401);
    // Revoking twice changes nothing and logs once.
    expect(
      (await t.request('DELETE', `/v1/api-keys/${readKey.id}`, { token: token.riverstone })).status,
    ).toBe(200);

    const expiring = await createKey({ name: 'Short-lived', scopes: ['read'], expiresInDays: 1 });
    await t.db.query(`UPDATE api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1`, [
      expiring.id,
    ]);
    expect((await withKey('GET', '/v1/lots', expiring.key)).status).toBe(401);
    const list = await t.request('GET', '/v1/api-keys', { token: token.riverstone });
    expect(list.body.apiKeys.find((entry: { id: string }) => entry.id === expiring.id).status).toBe(
      'expired',
    );

    expect((await withKey('GET', '/v1/lots', `atk_${'A'.repeat(43)}`)).status).toBe(401);
    expect((await withKey('GET', '/v1/lots', 'atk_short')).status).toBe(401);
    expect((await t.request('GET', '/v1/api-keys', { token: token.greenloom })).body.apiKeys).toEqual([]);
    expect(
      (await t.request('DELETE', `/v1/api-keys/${expiring.id}`, { token: token.greenloom })).status,
    ).toBe(404);

    const audit = await t.request('GET', '/v1/audit', { token: token.riverstone });
    const actions = audit.body.entries.map((entry: { action: string }) => entry.action);
    expect(actions.filter((action: string) => action === 'api_key_revoked')).toHaveLength(1);
    expect(actions).toContain('api_key_created');
  });

  it('suspends the keys of an administrator who is deactivated', async () => {
    const created = await t.request('POST', '/v1/users', {
      token: token.riverstone,
      body: {
        name: 'Ira Integrations',
        email: 'integrations@riverstone.test',
        role: 'admin',
        password: 'temporary-password-9',
      },
    });
    const first = await t.login('integrations@riverstone.test', 'temporary-password-9');
    const changed = await t.request('POST', '/v1/auth/password', {
      token: first,
      body: { currentPassword: 'temporary-password-9', newPassword: 'ira-picked-a-password' },
    });
    const { id, key } = await createKey({ name: 'WMS', scopes: ['read'] }, changed.body.token);
    expect((await withKey('GET', '/v1/lots', key)).status).toBe(200);

    await t.request('PATCH', `/v1/users/${created.body.id}`, {
      token: token.riverstone,
      body: { active: false },
    });
    expect((await withKey('GET', '/v1/lots', key)).status).toBe(401);
    const list = await t.request('GET', '/v1/api-keys', { token: token.riverstone });
    expect(list.body.apiKeys.find((entry: { id: string }) => entry.id === id).status).toBe('suspended');
  });

  it('is managed by administrators only', async () => {
    const operator = { ...riverstoneAdmin, role: 'operator' as const };
    await expect(t.services.apiKeys.list(operator)).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      t.services.apiKeys.create(operator, { name: 'Nope', scopes: ['read'] }),
    ).rejects.toMatchObject({ statusCode: 403 });
    const invalid = await t.request('POST', '/v1/api-keys', {
      token: token.riverstone,
      body: { name: 'Bad', scopes: ['admin'] },
    });
    expect(invalid.status).toBe(400);
  });
});

describe('webhooks', () => {
  const hook = {} as Record<
    'riverstone' | 'greenloom' | 'regulator' | 'delta',
    { id: string; secret: string }
  >;

  const addHook = async (account: keyof typeof hook, events: string[]) => {
    const response = await t.request('POST', '/v1/webhooks', {
      token: token[account],
      body: { url: `${receiver}/${account}`, description: `${account} endpoint`, events },
    });
    expect(response.status).toBe(201);
    hook[account] = { id: response.body.webhook.id, secret: response.body.secret };
    return response;
  };
  const deliveryRows = async (account: keyof typeof hook) =>
    (
      await t.db.query<{ id: string; status: string; attempts: number; last_error: string | null }>(
        'SELECT id, status, attempts, last_error FROM webhook_deliveries WHERE webhook_id = $1 ORDER BY created_at',
        [hook[account].id],
      )
    ).rows;

  it('guards against requests into private networks', async () => {
    const strict = new WebhookService(
      t.db,
      t.services.vault,
      t.services.audit,
      {
        intervalSeconds: 0,
        timeoutSeconds: 5,
        allowPrivateNetworks: false,
        portalUrl: 'https://portal.test',
      },
      silentLog,
    );
    for (const url of [
      'http://hooks.example.com/in',
      'https://127.0.0.1/in',
      'https://[::1]/in',
      'https://169.254.169.254/latest/meta-data',
      'https://10.1.2.3/in',
      'https://[::ffff:192.168.1.10]/in',
      'https://localhost:8443/in',
      'https://user:secret@hooks.example.com/in',
    ]) {
      await expect(
        strict.create(riverstoneAdmin, { url, events: ['report.created'] }),
        url,
      ).rejects.toMatchObject({ statusCode: 400 });
    }
    // At delivery time the resolved address is checked again, so DNS cannot be used to sneak in.
    const options = { timeoutMs: 2000, allowPrivateNetworks: false };
    await expect(postJson(`${receiver}/x`, '{}', {}, options)).rejects.toMatchObject({ code: 'ENONPUBLIC' });
    const port = new URL(receiver).port;
    await expect(postJson(`http://localhost:${port}/x`, '{}', {}, options)).rejects.toMatchObject({
      code: 'ENONPUBLIC',
    });
    expect(received).toHaveLength(0);

    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    for (const address of [
      '100.64.1.1',
      '192.168.0.1',
      '::ffff:10.0.0.1',
      'fd12::1',
      'fe80::1',
      'localhost',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }

    const script = await t.request('POST', '/v1/webhooks', {
      token: token.riverstone,
      body: { url: 'javascript:alert(1)', events: ['report.created'] },
    });
    expect(script.status).toBe(400);
  });

  it('signs messages the Standard Webhooks way, starting with a test message', async () => {
    const created = await addHook('riverstone', [
      'report.created',
      'report.updated',
      'scan.flagged',
      'lot.recalled',
    ]);
    expect(created.body.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(created.body.webhook).toMatchObject({ active: true, description: 'riverstone endpoint' });

    const test = await t.request('POST', `/v1/webhooks/${hook.riverstone.id}/test`, {
      token: token.riverstone,
    });
    expect(test.status).toBe(200);
    expect(test.body).toMatchObject({
      eventType: 'webhook.test',
      status: 'delivered',
      attempts: 1,
      responseStatus: 200,
    });

    const [message] = messages('/riverstone');
    expect(message!.headers['content-type']).toBe('application/json');
    expect(message!.headers['user-agent']).toMatch(/^AuthenTrace-Webhooks\//);
    expect(message!.headers['webhook-id']).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(Math.abs(Number(message!.headers['webhook-timestamp']) - Date.now() / 1000)).toBeLessThan(10);
    expect(message!.json).toMatchObject({ type: 'webhook.test', data: { webhookId: hook.riverstone.id } });
    expect(signedBy(hook.riverstone.secret, message!)).toBe(true);
    expect(signedBy(`whsec_${Buffer.alloc(32, 1).toString('base64')}`, message!)).toBe(false);
    expect(
      signedBy(hook.riverstone.secret, { ...message!, body: message!.body.replace('test', 'tost') }),
    ).toBe(false);
  });

  it('sends each event only to organisations that may see it', async () => {
    await addHook('greenloom', ['report.created']);
    await addHook('regulator', ['report.created']);
    const filed = await fileReport({ contact: 'reporter@example.com' });
    expect(filed.status).toBe(201);
    expect(await deliver()).toBe(2);

    const [riverstone] = messages('/riverstone').filter((message) => message.json.type === 'report.created');
    expect(riverstone!.json.data).toMatchObject({
      reference: filed.body.reference,
      category: 'quality_defect',
      status: 'new',
      gtin: lot.gtin,
      lot: lot.lot,
      serial: lot.serial,
      portalUrl: 'https://verify.example.test/app/reports',
    });
    expect(riverstone!.body).not.toContain('reporter@example.com');
    expect(signedBy(hook.riverstone.secret, riverstone!)).toBe(true);
    expect(messages('/regulator')).toHaveLength(1);
    expect(messages('/greenloom')).toHaveLength(0);
  });

  it('retries a failed message later, under the same message id', async () => {
    respond = (path) => (path === '/riverstone' ? 500 : 200);
    await fileReport();
    await deliver();
    const [pending] = (await deliveryRows('riverstone')).filter((row) => row.status === 'pending');
    expect(pending).toMatchObject({ attempts: 1, last_error: 'HTTP 500' });
    expect(await deliver()).toBe(0); // not due yet

    respond = () => 200;
    await t.db.query('UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = $1', [pending!.id]);
    await deliver();
    const { rows } = await t.db.query<{ status: string; attempts: number; response_status: number }>(
      'SELECT status, attempts, response_status FROM webhook_deliveries WHERE id = $1',
      [pending!.id],
    );
    expect(rows[0]).toEqual({ status: 'delivered', attempts: 2, response_status: 200 });
    const [failed, retried] = messages('/riverstone').slice(-2);
    expect(retried!.headers['webhook-id']).toBe(failed!.headers['webhook-id']);
    expect(retried!.body).toBe(failed!.body);
    expect(signedBy(hook.riverstone.secret, retried!)).toBe(true);
  });

  it('disables an endpoint that answers 410 Gone, or keeps failing for days', async () => {
    respond = (path) => (path === '/regulator' ? 410 : path === '/riverstone' ? 503 : 200);
    await fileReport();
    await t.db.query(
      `UPDATE webhook_deliveries SET attempts = 9 WHERE status = 'pending' AND webhook_id = $1`,
      [hook.riverstone.id],
    );
    await deliver();
    respond = () => 200;

    const list = async (account: Account) =>
      (await t.request('GET', '/v1/webhooks', { token: token[account] })).body.webhooks[0];
    const regulator = await list('regulator');
    expect(regulator).toMatchObject({ active: false, disabledReason: 'The endpoint answered 410 Gone' });
    const riverstone = await list('riverstone');
    expect(riverstone.active).toBe(false);
    expect(riverstone.disabledReason).toMatch(/failed for three days/);
    expect((await deliveryRows('riverstone')).at(-1)).toMatchObject({ status: 'failed', attempts: 10 });

    // Nothing is queued for a disabled endpoint.
    await fileReport();
    expect((await deliveryRows('regulator')).filter((row) => row.status === 'pending')).toHaveLength(0);

    const audit = await t.request('GET', '/v1/audit', { token: token.regulator });
    expect(audit.body.entries[0]).toMatchObject({
      action: 'webhook_updated',
      user: null,
      details: { active: false, reason: 'The endpoint answered 410 Gone' },
    });

    const enabled = await t.request('PATCH', `/v1/webhooks/${hook.riverstone.id}`, {
      token: token.riverstone,
      body: { active: true },
    });
    expect(enabled.body).toMatchObject({ active: true, disabledReason: null });
  });

  it('signs with both secrets for a day after a rotation', async () => {
    const rotated = await t.request('POST', `/v1/webhooks/${hook.riverstone.id}/rotate-secret`, {
      token: token.riverstone,
    });
    expect(rotated.status).toBe(200);
    expect(rotated.body.secret).not.toBe(hook.riverstone.secret);
    const overlap = Date.parse(rotated.body.webhook.previousSecretExpiresAt) - Date.now();
    expect(overlap).toBeGreaterThan(23 * 3_600_000);
    expect(overlap).toBeLessThanOrEqual(24 * 3_600_000);

    await t.request('POST', `/v1/webhooks/${hook.riverstone.id}/test`, { token: token.riverstone });
    const message = messages('/riverstone').at(-1)!;
    expect(String(message.headers['webhook-signature']).split(' ')).toHaveLength(2);
    expect(signedBy(hook.riverstone.secret, message)).toBe(true);
    expect(signedBy(rotated.body.secret, message)).toBe(true);
    hook.riverstone.secret = rotated.body.secret;
  });

  it('announces recalls to every partner that handled the lot, and flagged scans to the brand', async () => {
    await addHook('delta', ['lot.recalled']);
    await t.request('PATCH', `/v1/webhooks/${hook.greenloom.id}`, {
      token: token.greenloom,
      body: { events: ['report.created', 'lot.recalled'] },
    });
    const recalled = await t.request('POST', `/v1/lots/${lot.id}/recall`, {
      token: token.riverstone,
      body: { reason: 'Integration test: sealing defect' },
    });
    expect(recalled.status).toBe(200);
    await deliver();
    for (const account of ['riverstone', 'delta'] as const) {
      const recall = messages(`/${account}`).find((message) => message.json.type === 'lot.recalled');
      expect(recall?.json.data, account).toMatchObject({
        lotId: lot.id,
        lot: lot.lot,
        gtin: lot.gtin,
        reason: 'Integration test: sealing defect',
        portalUrl: `https://verify.example.test/app/lots/${lot.id}`,
      });
    }
    expect(messages('/greenloom')).toHaveLength(0);

    const forged = await t.request('POST', '/v1/verify', {
      body: {
        gtin: lot.gtin,
        lot: lot.lot,
        serial: lot.serial,
        signature: 'A'.repeat(86),
        deviceId: 'forger-1',
      },
    });
    expect(forged.body.verdict).toBe('counterfeit');
    await deliver();
    const flagged = messages('/riverstone').filter((message) => message.json.type === 'scan.flagged');
    expect(flagged).toHaveLength(1);
    expect(flagged[0]!.json.data).toMatchObject({
      verdict: 'counterfeit',
      signature: 'invalid',
      gtin: lot.gtin,
      serial: lot.serial,
      lotId: lot.id,
      portalUrl: 'https://verify.example.test/app/alerts',
    });
  });

  it('pauses, lists, redelivers and removes endpoints', async () => {
    const before = (await deliveryRows('riverstone')).length;
    await t.request('PATCH', `/v1/webhooks/${hook.riverstone.id}`, {
      token: token.riverstone,
      body: { active: false },
    });
    await fileReport();
    expect(await deliveryRows('riverstone')).toHaveLength(before);

    const history = await t.request('GET', `/v1/webhooks/${hook.riverstone.id}/deliveries?limit=5`, {
      token: token.riverstone,
    });
    expect(history.body.deliveries).toHaveLength(5);
    expect(history.body.deliveries[0].payload).toMatchObject({
      type: expect.any(String),
      data: expect.any(Object),
    });
    const delivered = history.body.deliveries.find(
      (entry: { status: string }) => entry.status === 'delivered',
    );

    const retry = () =>
      t.request('POST', `/v1/webhooks/${hook.riverstone.id}/deliveries/${delivered.id}/retry`, {
        token: token.riverstone,
      });
    expect((await retry()).status).toBe(409); // the endpoint is paused
    await t.request('PATCH', `/v1/webhooks/${hook.riverstone.id}`, {
      token: token.riverstone,
      body: { active: true },
    });
    const resent = await retry();
    expect(resent.body).toMatchObject({ status: 'delivered', attempts: delivered.attempts + 1 });
    expect(
      (await t.request('GET', `/v1/webhooks/${hook.riverstone.id}/deliveries`, { token: token.greenloom }))
        .status,
    ).toBe(404);

    expect((await t.request('DELETE', `/v1/webhooks/${hook.delta.id}`, { token: token.delta })).status).toBe(
      204,
    );
    expect((await t.request('GET', '/v1/webhooks', { token: token.delta })).body.webhooks).toEqual([]);
    expect((await deliveryRows('delta')).length).toBe(0);

    const audit = await t.request('GET', '/v1/audit', { token: token.delta });
    expect(audit.body.entries.map((entry: { action: string }) => entry.action)).toEqual(
      expect.arrayContaining(['webhook_created', 'webhook_deleted']),
    );
  });
});
