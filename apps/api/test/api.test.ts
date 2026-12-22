import { completeGtin, lotKey, parseProductCode, verifyItemCode, verifyMerkleProof } from '@authentrace/core';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, FakeChain, silentLog, type Response, type TestApp } from './helpers.js';

const ACCOUNTS = {
  platform: 'admin@authentrace.test',
  riverstone: 'qa@riverstone.test',
  greenloom: 'ops@greenloom.test',
  delta: 'warehouse@deltapharma.test',
  citycare: 'store@citycare.test',
  freshmart: 'store@freshmart.test',
  regulator: 'inspector@ndra.test',
} as const;
type Account = keyof typeof ACCOUNTS;

const chain = new FakeChain();
let t: TestApp;
const token = {} as Record<Account, string>;
const org = {} as Record<Account, string>;

const codes = (response: Response) => response.body.reasons.map((reason: { code: string }) => reason.code);
const verify = (body: Record<string, unknown>) =>
  t.request('POST', '/v1/verify', { body: { deviceId: 'test-device-0001', ...body } });

beforeAll(async () => {
  t = await createTestApp({ chain });
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
    org[account] = (await t.request('GET', '/v1/auth/me', { token: token[account] })).body.organization.id;
  }
});

afterAll(async () => {
  await t?.close();
});

describe('platform', () => {
  it('reports health and its configuration', async () => {
    expect((await t.request('GET', '/healthz')).body).toEqual({ status: 'ok' });
    const meta = await t.request('GET', '/v1/meta');
    expect(meta.body.verifyBaseUrl).toBe('https://verify.example.test');
    expect(meta.body.chain).toMatchObject({ mode: 'evm', chainId: 31337 });
  });

  it('reports the version in its package.json, the same as the release', async () => {
    const version = (path: string) =>
      (JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as { version: string }).version;
    const api = version('../package.json');
    expect(api).toMatch(/^\d+\.\d+\.\d+$/);
    expect(version('../../../package.json')).toBe(api);
    expect((await t.request('GET', '/v1/meta')).body.version).toBe(api);
    expect((await t.request('GET', '/docs/json')).body.info.version).toBe(api);
  });

  it('publishes an OpenAPI document', async () => {
    const response = await t.request('GET', '/docs/json');
    expect(response.status).toBe(200);
    expect(response.body.openapi).toMatch(/^3\./);
    expect(Object.keys(response.body.paths)).toEqual(
      expect.arrayContaining(['/v1/verify', '/v1/lots/{id}/epcis']),
    );
  });

  it('rejects wrong passwords and missing or forged tokens', async () => {
    const wrong = await t.request('POST', '/v1/auth/login', {
      body: { email: ACCOUNTS.riverstone, password: 'not-the-password' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('UNAUTHORIZED');
    expect((await t.request('GET', '/v1/lots')).status).toBe(401);
    expect((await t.request('GET', '/v1/lots', { token: 'not-a-token' })).status).toBe(401);
  });

  it('answers invalid input with field-level validation errors', async () => {
    const response = await t.request('POST', '/v1/products', {
      token: token.riverstone,
      body: { gtin: '123', category: 'pharmaceutical' },
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_FAILED');
    expect(response.body.error.details.map((detail: { field: string }) => detail.field)).toEqual(
      expect.arrayContaining(['gtin', 'name']),
    );
  });

  it('lets only platform administrators onboard partners, each with its own signing key', async () => {
    const body = {
      name: 'Test Wholesale Ltd.',
      type: 'distributor',
      country: 'BD',
      admin: { name: 'Test Admin', email: 'admin@test-wholesale.test', password: 'a-long-test-password' },
    };
    expect((await t.request('POST', '/v1/organizations', { token: token.riverstone, body })).status).toBe(
      403,
    );

    const created = await t.request('POST', '/v1/organizations', { token: token.platform, body });
    expect(created.status).toBe(201);
    expect(created.body.fingerprint).toMatch(/^[0-9A-Za-z]{4}(-[0-9A-Za-z]{4}){3}$/);
    expect(await t.login('admin@test-wholesale.test', 'a-long-test-password')).toBeTypeOf('string');

    const key = await t.request('GET', `/v1/public/organizations/${created.body.id}`);
    expect(key.body).toMatchObject({ algorithm: 'Ed25519', fingerprint: created.body.fingerprint });
    expect(key.body).not.toHaveProperty('encryptedSecretKey');
  });
});

describe('products', () => {
  const gtin = completeGtin('020000100099');

  it('registers a product inside the manufacturer’s GS1 company prefix', async () => {
    const created = await t.request('POST', '/v1/products', {
      token: token.riverstone,
      body: {
        gtin,
        name: 'Testamol 10 mg Tablets',
        category: 'pharmaceutical',
        attributes: { storageMaxC: 25 },
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ gtin, manufacturer: { id: org.riverstone } });
  });

  it('accepts a GTIN-13 and stores it as GTIN-14', async () => {
    const gtin13 = completeGtin('020000100098').slice(1);
    const created = await t.request('POST', '/v1/products', {
      token: token.riverstone,
      body: { gtin: gtin13, name: 'Testamol syrup', category: 'pharmaceutical' },
    });
    expect(created.status).toBe(201);
    expect(created.body.gtin).toBe(`0${gtin13}`);
  });

  it('refuses duplicates, foreign prefixes, wrong check digits and non-manufacturers', async () => {
    const create = (who: Account, code: string) =>
      t.request('POST', '/v1/products', {
        token: token[who],
        body: { gtin: code, name: 'Another', category: 'food' },
      });
    const wrongCheckDigit = gtin.slice(0, 13) + String((Number(gtin[13]) + 1) % 10);

    expect((await create('riverstone', gtin)).status).toBe(409);
    expect((await create('riverstone', completeGtin('020000200099'))).status).toBe(422);
    expect((await create('riverstone', wrongCheckDigit)).status).toBe(422);
    expect((await create('delta', completeGtin('020000100097'))).status).toBe(403);
  });

  it('shows each manufacturer its own catalogue', async () => {
    const list = await t.request('GET', '/v1/products', { token: token.greenloom });
    expect(list.body.length).toBeGreaterThan(0);
    expect(
      list.body.every(
        (product: { manufacturer: { id: string } }) => product.manufacturer.id === org.greenloom,
      ),
    ).toBe(true);
    const garments = await t.request('GET', '/v1/products?category=garment', { token: token.platform });
    expect(garments.body.map((product: { name: string }) => product.name)).toEqual([
      'Organic Cotton Crew T-Shirt, Indigo',
    ]);
  });
});

describe('a lot from production to a customer', () => {
  const gtin = completeGtin('020000100099');
  const LOT = 'TST-0001';
  let lotId: string;
  let labels: Array<{ serial: string; url: string; pin: string; qrSvg: string }>;
  const record = (who: Account, body: Record<string, unknown>) =>
    t.request('POST', `/v1/lots/${lotId}/events`, { token: token[who], body });
  const code = (index: number) => {
    const parsed = parseProductCode(labels[index]!.url);
    if (!parsed) throw new Error(`Label ${index} does not parse`);
    return { gtin: parsed.gtin, lot: parsed.lot, serial: parsed.serial, signature: parsed.signature };
  };

  it('registers a lot: every unit serialised and signed, one commissioning event', async () => {
    const product = (await t.request('GET', `/v1/products?search=Testamol%2010`, { token: token.riverstone }))
      .body[0];
    const created = await t.request('POST', '/v1/lots', {
      token: token.riverstone,
      body: {
        productId: product.id,
        lot: LOT,
        quantity: 6,
        manufacturedOn: '2026-11-01',
        expiresOn: '2028-11-01',
        facility: 'Test plant, Gazipur',
        originCountry: 'BD',
        targetMarket: 'BD',
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.statusCounts.commissioned).toBe(6);
    expect(created.body.events.map((event: { type: string }) => event.type)).toEqual(['commissioned']);
    expect(created.body.permissions).toMatchObject({ printLabels: true, recall: true });
    lotId = created.body.id;

    expect((await t.request('GET', `/v1/lots/${lotId}`, { token: token.delta })).status).toBe(404);
  });

  it('prints GS1 Digital Link labels whose signatures check out against the public key', async () => {
    const response = await t.request('GET', `/v1/lots/${lotId}/labels`, { token: token.riverstone });
    expect(response.status).toBe(200);
    labels = response.body.labels;
    expect(labels).toHaveLength(6);
    expect(labels[0]!.url).toMatch(
      new RegExp(`^https://verify\\.example\\.test/01/${gtin}/10/${LOT}/21/SN000001\\?sig=`),
    );
    expect(labels[0]!.pin).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(labels[0]!.qrSvg).toContain('<svg');

    const { publicKey } = (await t.request('GET', `/v1/public/organizations/${org.riverstone}`)).body;
    const first = code(0);
    expect(verifyItemCode(first.gtin, first.lot!, first.serial!, first.signature!, publicKey)).toBe(true);
    expect(verifyItemCode(first.gtin, first.lot!, 'SN000002', first.signature!, publicKey)).toBe(false);
  });

  it('enforces custody: only holders ship, only the named recipient receives', async () => {
    expect((await record('delta', { type: 'shipped', recipientOrgId: org.citycare })).status).toBe(422);
    expect((await record('riverstone', { type: 'shipped', recipientOrgId: org.riverstone })).status).toBe(
      422,
    );
    expect((await record('riverstone', { type: 'shipped', recipientOrgId: org.regulator })).status).toBe(422);
    expect((await record('riverstone', { type: 'shipped' })).status).toBe(400);

    const shipped = await record('riverstone', {
      type: 'shipped',
      recipientOrgId: org.delta,
      serials: ['SN000001', 'SN000002', 'SN000003', 'SN000004'],
      location: { name: 'Test plant, Gazipur', country: 'BD', lat: 24, lng: 90.42 },
      data: { vehicle: 'TEST-1', temperatureC: 21 },
    });
    expect(shipped.status).toBe(201);
    expect(shipped.body).toMatchObject({ type: 'shipped', itemCount: 4, recipient: { id: org.delta } });

    expect((await record('citycare', { type: 'received' })).status).toBe(422);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expect((await record('delta', { type: 'received', occurredAt: tomorrow })).status).toBe(422);

    const received = await record('delta', { type: 'received', data: { temperatureC: 22 } });
    expect(received.status).toBe(201);
    expect(received.body.itemCount).toBe(4);

    expect((await t.request('GET', `/v1/lots/${lotId}/labels`, { token: token.delta })).status).toBe(403);
    expect((await record('delta', { type: 'sold', serials: ['SN000001'] })).status).toBe(403);
  });

  it('moves units on to a retailer, who sells one', async () => {
    const toRetailer = await record('delta', {
      type: 'shipped',
      recipientOrgId: org.citycare,
      serials: ['SN000001', 'SN000002'],
    });
    expect(toRetailer.status).toBe(201);
    expect((await record('citycare', { type: 'received' })).status).toBe(201);
    expect((await record('citycare', { type: 'sold', serials: ['SN000009'] })).status).toBe(422);
    expect((await record('citycare', { type: 'sold', serials: ['SN000001'] })).status).toBe(201);

    const lot = await t.request('GET', `/v1/lots/${lotId}`, { token: token.riverstone });
    expect(lot.body.statusCounts).toMatchObject({ commissioned: 2, in_stock: 3, sold: 1 });
    expect(lot.body.events.map((event: { type: string }) => event.type)).toEqual([
      'commissioned',
      'shipped',
      'received',
      'shipped',
      'received',
      'sold',
    ]);
    const held = (orgId: string, status: string) =>
      lot.body.custody.find(
        (entry: { orgId: string; status: string }) => entry.orgId === orgId && entry.status === status,
      )?.count;
    expect(held(org.delta, 'in_stock')).toBe(2);
    expect(held(org.citycare, 'in_stock')).toBe(1);

    const partnerView = await t.request('GET', `/v1/lots/${lotId}`, { token: token.citycare });
    expect(partnerView.status).toBe(200);
    expect(partnerView.body.permissions).toMatchObject({ printLabels: false, recall: false });
    expect((await t.request('GET', `/v1/lots/${lotId}`, { token: token.freshmart })).status).toBe(404);
  });

  it('verifies a genuine unit and returns its signed journey', async () => {
    const result = await verify({ ...code(0), country: 'BD', lat: 23.75, lng: 90.37 });
    expect(result.status).toBe(200);
    expect(result.body.verdict).toBe('authentic');
    expect(codes(result)).toEqual(expect.arrayContaining(['GENUINE_CODE', 'FIRST_VERIFICATION']));
    expect(result.body.manufacturer.id).toBe(org.riverstone);
    expect(result.body.journey.map((event: { type: string }) => event.type)).toEqual([
      'commissioned',
      'shipped',
      'received',
      'shipped',
      'received',
      'sold',
    ]);
    expect(result.body.integrity).toMatchObject({ events: 6, hashesValid: true, signaturesValid: true });
  });

  it('binds the scratch-off PIN to the first device that uses it', async () => {
    const unit = { ...code(1) };
    const pin = labels[1]!.pin;

    const first = await verify({ ...unit, pin, deviceId: 'customer-phone-1' });
    expect(first.body.verdict).toBe('authentic');
    expect(codes(first)).toContain('PIN_CLAIMED');
    expect(first.body.item.claimed).toBe(true);

    expect(codes(await verify({ ...unit, pin, deviceId: 'customer-phone-1' }))).toContain('PIN_CONFIRMED');

    const wrongPin = await verify({ ...unit, pin: 'AAAA-AAAA', deviceId: 'customer-phone-2' });
    expect(wrongPin.body.verdict).toBe('suspicious');
    expect(codes(wrongPin)).toContain('PIN_MISMATCH');

    const copy = await verify({ ...unit, pin, deviceId: 'customer-phone-3' });
    expect(copy.body.verdict).toBe('counterfeit');
    expect(codes(copy)).toContain('PIN_ALREADY_CLAIMED');
  });

  it('flags forged, unknown, unreleased and number-only codes', async () => {
    const forged = await verify({ ...code(2), signature: code(3).signature });
    expect(forged.body.verdict).toBe('counterfeit');
    expect(codes(forged)).toEqual(['INVALID_SIGNATURE']);
    expect(forged.body.product).toBeNull();

    const unknown = await verify({ gtin, lot: LOT, serial: 'SN999999' });
    expect(unknown.body.verdict).toBe('counterfeit');
    expect(codes(unknown)).toEqual(['UNKNOWN_CODE']);

    const unreleased = await verify(code(4));
    expect(unreleased.body.verdict).toBe('caution');
    expect(codes(unreleased)).toContain('NOT_RELEASED_FOR_SALE');

    const { signature: _omitted, ...typedIn } = code(2);
    const numberOnly = await verify({ ...typedIn, gtin: gtin.slice(1) });
    expect(numberOnly.body.code).toMatchObject({ gtin, signature: 'missing' });
    expect(codes(numberOnly)).toContain('SIGNATURE_NOT_CHECKED');
  });

  it('anchors the ledger on-chain with a Merkle proof for every event', async () => {
    const run = await t.request('POST', '/v1/anchors/run', { token: token.riverstone });
    expect(run.status).toBe(200);
    const anchor = run.body.anchor;
    expect(anchor).toMatchObject({ status: 'onchain', chainId: 31337 });
    expect(chain.roots.get(anchor.merkleRoot)?.txHash).toBe(anchor.txHash);

    const lot = await t.request('GET', `/v1/lots/${lotId}`, { token: token.riverstone });
    for (const event of lot.body.events) {
      expect(event.anchor.merkleRoot).toBe(anchor.merkleRoot);
      expect(verifyMerkleProof(event.hash, event.merkleProof, anchor.merkleRoot)).toBe(true);
    }

    const published = await t.request('GET', `/v1/public/anchors/${anchor.merkleRoot}`);
    expect(published.status).toBe(200);
    expect(published.body.eventHashes).toEqual(
      expect.arrayContaining(lot.body.events.map((event: { hash: string }) => event.hash)),
    );

    const integrity = await t.request('GET', `/v1/lots/${lotId}/integrity`, { token: token.riverstone });
    expect(integrity.body).toMatchObject({
      valid: true,
      events: 6,
      chain: { valid: true, headMatches: true },
      anchors: { anchoredEvents: 6, pendingEvents: 0, proofsValid: true, rootsOnChain: true },
    });

    expect((await t.request('POST', '/v1/anchors/run', { token: token.riverstone })).body.anchor).toBeNull();
    const anchors = await t.request('GET', '/v1/anchors', { token: token.regulator });
    expect(anchors.body.anchors[0].merkleRoot).toBe(anchor.merkleRoot);
  });

  it('recalls the lot on-chain; recalled units can only go back to the manufacturer', async () => {
    const reason = 'Test recall: label misprint';
    expect(
      (await t.request('POST', `/v1/lots/${lotId}/recall`, { token: token.delta, body: { reason } })).status,
    ).toBe(403);
    const recalled = await t.request('POST', `/v1/lots/${lotId}/recall`, {
      token: token.riverstone,
      body: { reason },
    });
    expect(recalled.status).toBe(200);
    expect(recalled.body).toMatchObject({ status: 'recalled', recall: { reason } });
    expect(recalled.body.recall.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(chain.recalls.get(lotKey(gtin, LOT))).toBe(reason);

    const scan = await verify({ ...code(1), deviceId: 'customer-phone-1' });
    expect(scan.body.verdict).toBe('recalled');
    expect(scan.body.lot.recall.reason).toBe(reason);

    expect((await record('citycare', { type: 'sold', serials: ['SN000002'] })).status).toBe(422);
    expect((await record('delta', { type: 'shipped', recipientOrgId: org.citycare })).status).toBe(422);
    expect((await record('delta', { type: 'shipped', recipientOrgId: org.riverstone })).status).toBe(201);
    expect(
      (
        await t.request('POST', `/v1/lots/${lotId}/recall`, {
          token: token.regulator,
          body: { reason: 'Twice' },
        })
      ).status,
    ).toBe(409);
  });

  it('exports the lot history as a GS1 EPCIS 2.0 document', async () => {
    const response = await t.request('GET', `/v1/lots/${lotId}/epcis`, { token: token.riverstone });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/ld+json');
    expect(response.body).toMatchObject({ type: 'EPCISDocument', schemaVersion: '2.0' });
    const events = response.body.epcisBody.eventList;
    expect(events).toHaveLength(8);
    expect(events[0]).toMatchObject({ type: 'ObjectEvent', action: 'ADD', bizStep: 'commissioning' });
    expect(events.map((event: { bizStep: string }) => event.bizStep)).toEqual(
      expect.arrayContaining(['shipping', 'receiving', 'retail_selling', 'holding']),
    );
  });

  it('refuses to rewrite history, and catches a rewrite that bypasses the database guard', async () => {
    await expect(
      t.db.query(
        `UPDATE events SET payload = jsonb_set(payload, '{data}', '{"temperatureC": 4}') WHERE batch_id = $1`,
        [lotId],
      ),
    ).rejects.toThrow(/append-only/);
    await expect(t.db.query('DELETE FROM events WHERE batch_id = $1', [lotId])).rejects.toThrow();

    // Someone with database superuser rights turns the guard off and edits a delivery record.
    await t.db.exec('ALTER TABLE events DISABLE TRIGGER events_append_only');
    await t.db.query(
      `UPDATE events SET payload = jsonb_set(payload, '{data,temperatureC}', '5')
       WHERE batch_id = $1 AND type = 'received'`,
      [lotId],
    );
    await t.db.exec('ALTER TABLE events ENABLE TRIGGER events_append_only');

    const integrity = await t.request('GET', `/v1/lots/${lotId}/integrity`, { token: token.regulator });
    expect(integrity.body.valid).toBe(false);
    expect(integrity.body.chain.issues.map((issue: { problem: string }) => issue.problem)).toContain(
      'hash_mismatch',
    );

    const scan = await verify(code(0));
    expect(scan.body.integrity.hashesValid).toBe(false);
  });
});

describe('demo data scenarios', () => {
  async function demoCode(lot: string, serial: string) {
    const { rows } = await t.db.query<{ gtin: string; signature: string }>(
      `SELECT p.gtin, i.signature FROM items i
       JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
       WHERE b.lot = $1 AND i.serial = $2`,
      [lot, serial],
    );
    return { gtin: rows[0]!.gtin, lot, serial, signature: rows[0]!.signature };
  }

  it('caught the cloned Napacet code when its PIN was claimed a second time', async () => {
    const { rows } = await t.db.query<{ verdict: string }>(
      `SELECT verdict FROM scans WHERE lot = 'NPC-2611A' AND serial = 'SN000003' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(rows[0]?.verdict).toBe('counterfeit');

    const result = await verify({
      ...(await demoCode('NPC-2611A', 'SN000003')),
      deviceId: 'test-device-clone',
    });
    expect(result.body.verdict).toBe('suspicious');
    expect(codes(result)).toEqual(expect.arrayContaining(['CLONE_SUSPECTED', 'IMPOSSIBLE_TRAVEL']));
    expect(result.body.scans.distinctDevices).toBe(7);
  });

  it('warns about the yoghurt that left its cold chain', async () => {
    const result = await verify({ ...(await demoCode('HVD-DOI-1204', 'SN000002')), country: 'BD' });
    expect(result.body.verdict).toBe('caution');
    expect(codes(result)).toContain('TEMPERATURE_EXCURSION');
  });

  it('shows the garment’s product passport and spots export goods diverted back home', async () => {
    const shirt = await demoCode('GLT-26-IND', 'GL000003');
    const inGermany = await verify({ ...shirt, country: 'DE' });
    expect(inGermany.body.verdict).toBe('authentic');
    expect(inGermany.body.product.attributes).toMatchObject({
      fibreComposition: '96% organic cotton, 4% recycled polyester (thread and label)',
    });
    // The free-text composition agrees with the structured passport's materials.
    expect(
      inGermany.body.product.passport.materials.map((material: { share: number }) => material.share),
    ).toEqual([96, 4]);
    // Lot attributes (here the buyer's purchase order) are commercial data, not for the public.
    expect(JSON.stringify(inGermany.body)).not.toContain('PO-NORDIC-4471');

    const inBangladesh = await verify({ ...shirt, country: 'BD', deviceId: 'test-device-bd' });
    expect(inBangladesh.body.verdict).toBe('suspicious');
    expect(codes(inBangladesh)).toContain('MARKET_DIVERSION');
  });

  it('tells consumers the Amoxiriv lot is recalled', async () => {
    const result = await verify(await demoCode('AMX-2610R', 'SN000003'));
    expect(result.body.verdict).toBe('recalled');
  });

  it('shows each organisation only the alerts it is entitled to', async () => {
    const pharma = await t.request('GET', '/v1/alerts?verdict=counterfeit', { token: token.riverstone });
    expect(pharma.body.total).toBeGreaterThan(0);
    expect(pharma.body.alerts.every((alert: { verdict: string }) => alert.verdict === 'counterfeit')).toBe(
      true,
    );

    const garments = await t.request('GET', '/v1/alerts', { token: token.greenloom });
    expect(
      garments.body.alerts.every((alert: { gtin: string }) => alert.gtin === completeGtin('020000200001')),
    ).toBe(true);

    const stats = await t.request('GET', '/v1/stats', { token: token.platform });
    expect(stats.status).toBe(200);
    expect(stats.body.products).toBeGreaterThanOrEqual(4);
    expect(stats.body.recalledLots).toBeGreaterThanOrEqual(2);
  });
});

describe('rate limiting', () => {
  it('limits public verification requests per client', async () => {
    const limited = await createTestApp({ env: { RATE_LIMIT_VERIFY: '2' } });
    try {
      const body = {
        gtin: completeGtin('020000100001'),
        lot: 'X',
        serial: 'Y',
        deviceId: 'rate-limit-device',
      };
      expect((await limited.request('POST', '/v1/verify', { body })).status).toBe(200);
      expect((await limited.request('POST', '/v1/verify', { body })).status).toBe(200);
      const third = await limited.request('POST', '/v1/verify', { body });
      expect(third.status).toBe(429);
      expect(third.body.error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});
