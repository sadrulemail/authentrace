import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

const ACCOUNTS = {
  riverstone: 'qa@riverstone.test',
  greenloom: 'ops@greenloom.test',
  delta: 'warehouse@deltapharma.test',
  citycare: 'store@citycare.test',
};
type Account = keyof typeof ACCOUNTS;

let t: TestApp;
const token = {} as Record<Account, string>;
const org = {} as Record<Account, string>;
let product: { id: string; gtin: string };
let lots = 0;

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function newLot(quantity: number) {
  lots += 1;
  const response = await t.request('POST', '/v1/lots', {
    token: token.riverstone,
    body: {
      productId: product.id,
      lot: `EPC-${lots}`,
      quantity,
      manufacturedOn: day(-30),
      expiresOn: day(700),
      facility: 'Savar plant',
      originCountry: 'BD',
      serialPrefix: `E${lots}-`,
    },
  });
  expect(response.status).toBe(201);
  const prefix = `E${lots}-`;
  return {
    id: response.body.id as string,
    lot: `EPC-${lots}`,
    epc: (n: number) => `https://id.gs1.org/01/${product.gtin}/21/${prefix}${String(n).padStart(6, '0')}`,
  };
}

const event = (bizStep: string, epcList: string[], more: object = {}) => ({
  type: 'ObjectEvent',
  eventID: `urn:uuid:${randomUUID()}`,
  eventTime: new Date(Date.now() - 3_600_000).toISOString(),
  eventTimeZoneOffset: '+00:00',
  action: 'OBSERVE',
  bizStep,
  epcList,
  ...more,
});
const to = (who: Account) => ({
  destinationList: [{ type: 'owning_party', destination: `urn:authentrace:org:${org[who]}` }],
});
const capture = (who: Account, ...eventList: object[]) =>
  t.request('POST', '/v1/epcis/capture', {
    token: token[who],
    headers: { 'content-type': 'application/ld+json' },
    body: JSON.stringify({
      '@context': ['https://ref.gs1.org/standards/epcis/epcis-context.jsonld'],
      type: 'EPCISDocument',
      schemaVersion: '2.0',
      creationDate: new Date().toISOString(),
      epcisBody: { eventList },
    }),
  });
const query = (who: Account, params: Record<string, string>) =>
  t.request('GET', `/v1/epcis/events?${new URLSearchParams(params)}`, { token: token[who] });
const eventList = (response: { body: any }) => response.body.epcisBody.queryResults.resultsBody.eventList;

async function count(lotId: string) {
  const { rows } = await t.db.query<{ type: string }>(
    'SELECT type FROM events WHERE batch_id = $1 ORDER BY seq',
    [lotId],
  );
  return rows.map((row) => row.type);
}

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
    org[account] = (await t.request('GET', '/v1/auth/me', { token: token[account] })).body.organization.id;
  }
  const { rows } = await t.db.query<{ id: string; gtin: string }>(
    "SELECT p.id, p.gtin FROM products p JOIN batches b ON b.product_id = p.id WHERE b.lot = 'NPC-2611A'",
  );
  product = rows[0]!;
}, 120_000);

afterAll(async () => {
  await t?.close();
});

describe('EPCIS capture', () => {
  it('records a document of events across lots, signed and chained like any other', async () => {
    const [a, b] = [await newLot(3), await newLot(2)];
    const response = await capture(
      'riverstone',
      event('inspecting', [a.epc(1)], { disposition: 'conformant' }),
      event('shipping', [a.epc(1), a.epc(2), b.epc(1)], {
        ...to('delta'),
        bizTransactionList: [{ type: 'po', bizTransaction: 'PO-5' }],
        'authentrace:location': { name: 'Savar dock', country: 'bd' },
      }),
    );
    expect(response.status).toBe(201);
    expect(response.body.duplicates).toEqual([]);
    expect(response.body.captured.map((entry: { type: string }) => entry.type)).toEqual([
      'inspected',
      'shipped',
    ]);
    // One signed event for each lot.
    expect(response.body.captured[1].eventIds).toHaveLength(2);
    expect(await count(a.id)).toEqual(['commissioned', 'inspected', 'shipped']);

    const lot = (await t.request('GET', `/v1/lots/${a.id}`, { token: token.riverstone })).body;
    expect(lot.events.at(-1)).toMatchObject({
      type: 'shipped',
      recipient: { id: org.delta },
      itemCount: 2,
      location: { name: 'Savar dock', country: 'BD' },
      data: { purchaseOrder: 'PO-5' },
    });
    const integrity = await t.request('GET', `/v1/lots/${a.id}/integrity`, { token: token.riverstone });
    expect(integrity.body.valid).toBe(true);

    const received = await capture('delta', event('receiving', [a.epc(1), a.epc(2), b.epc(1)]));
    expect(received.status).toBe(201);
    expect(await count(b.id)).toEqual(['commissioned', 'shipped', 'received']);
  });

  it('skips events it already has, so a document can be sent again', async () => {
    const lot = await newLot(2);
    const first = event('storing', [lot.epc(1)]);
    const recorded = await capture('riverstone', first);
    const second = event('storing', [lot.epc(2)]);
    const again = await capture('riverstone', first, second);
    expect(again.status).toBe(201);
    expect(again.body.duplicates).toEqual([
      { eventID: first.eventID, eventIds: recorded.body.captured[0].eventIds },
    ]);
    expect(again.body.captured.map((entry: { eventID: string }) => entry.eventID)).toEqual([second.eventID]);
    expect(await count(lot.id)).toEqual(['commissioned', 'stored', 'stored']);

    // The same document twice at once is recorded once.
    const parallel = event('storing', [lot.epc(1)]);
    const answers = await Promise.all([capture('riverstone', parallel), capture('riverstone', parallel)]);
    expect(answers.map((answer) => answer.status)).toEqual([201, 201]);
    expect(await count(lot.id)).toHaveLength(4);
  });

  it('records all of a document or none of it, and says which event is the problem', async () => {
    const lot = await newLot(2);
    const good = event('storing', [lot.epc(1)]);
    const unreadable = await capture('riverstone', good, event('commissioning', [lot.epc(1)]));
    expect(unreadable.status).toBe(400);
    expect(unreadable.body.error.details).toEqual([
      expect.objectContaining({ index: 1, message: expect.stringMatching(/POST \/v1\/lots/) }),
    ]);

    const empty = await capture('riverstone');
    expect(empty.status).toBe(400);
    expect(empty.body.error.message).toBe('epcisBody.eventList has no events.');

    const notMine = event('receiving', [lot.epc(1)]);
    const refused = await capture('riverstone', good, notMine);
    expect(refused.status).toBe(422);
    expect(refused.body.error.message).toContain(`Event 2 (${notMine.eventID}): `);
    expect(refused.body.error.details).toMatchObject({ index: 1, eventID: notMine.eventID });

    const unknown = await capture('riverstone', good, event('storing', [lot.epc(1), lot.epc(99)]));
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.details.details.units).toEqual([
      expect.stringMatching(/^\(01\)\d{14}\(21\)E\d+-000099$/),
    ]);
    expect(await count(lot.id)).toEqual(['commissioned']);
    // Nothing was kept, so the corrected document goes through.
    expect((await capture('riverstone', good)).body.duplicates).toEqual([]);
  });

  it('keeps other organisations’ units out of reach', async () => {
    const lot = await newLot(1);
    const foreign = await capture('greenloom', event('storing', [lot.epc(1)]));
    expect(foreign.status).toBe(422);
    expect(foreign.body.error.message).toMatch(/unknown to your organisation/);
    expect((await t.request('POST', '/v1/epcis/capture', { body: {} })).status).toBe(401);
  });

  it('moves cases by SSCC', async () => {
    const lot = await newLot(4);
    const packed = await t.request('POST', '/v1/containers', {
      token: token.riverstone,
      body: { kind: 'pallet', contents: [{ lotId: lot.id, quantity: 3 }] },
    });
    const sscc = `https://id.gs1.org/00/${packed.body.sscc}`;
    const container = async () =>
      (await t.request('GET', `/v1/containers/${packed.body.id}`, { token: token.riverstone })).body;

    expect((await capture('riverstone', event('shipping', [sscc, lot.epc(4)], to('delta')))).status).toBe(
      201,
    );
    expect(await container()).toMatchObject({ status: 'in_transit', pendingRecipient: { id: org.delta } });
    expect((await capture('riverstone', event('void_shipping', [sscc]))).status).toBe(201);
    expect(await container()).toMatchObject({ status: 'in_stock', custodian: { id: org.riverstone } });
    await capture('riverstone', event('shipping', [sscc], to('delta')));
    expect((await capture('delta', event('receiving', [sscc, lot.epc(4)]))).status).toBe(201);
    expect(await container()).toMatchObject({ status: 'in_stock', custodian: { id: org.delta } });
    expect((await capture('greenloom', event('receiving', [sscc]))).status).toBe(404);
  });

  it('asks for the lot when a serial number is in several', async () => {
    const lot = await newLot(1);
    // Lots made before serial numbers were unique per product.
    await t.db.query(
      `INSERT INTO items (batch_id, serial, signature, status, custodian_org_id)
       SELECT b.id, i.serial, 'x', 'commissioned', i.custodian_org_id FROM items i, batches b
       WHERE i.batch_id = $1 AND b.lot = 'NPC-2611A'`,
      [lot.id],
    );
    const plain = await capture('riverstone', event('storing', [lot.epc(1)]));
    expect(plain.status).toBe(422);
    expect(plain.body.error.message).toMatch(/put the lot/);
    const exact = await capture(
      'riverstone',
      event('storing', [lot.epc(1).replace('/21/', `/10/${lot.lot}/21/`)]),
    );
    expect(exact.status).toBe(201);
    expect(await count(lot.id)).toEqual(['commissioned', 'stored']);
  });

  it('counts a low reading as a cold chain break', async () => {
    const lot = await newLot(1);
    await t.db.query(
      `UPDATE products SET attributes = attributes || '{"storageMinC": 2, "storageMaxC": 8}'::jsonb WHERE id = $1`,
      [product.id],
    );
    const sensorElementList = [
      { sensorReport: [{ type: 'Temperature', minValue: -3, maxValue: 7, uom: 'CEL' }] },
    ];
    expect((await capture('riverstone', event('storing', [lot.epc(1)], { sensorElementList }))).status).toBe(
      201,
    );
    const stored = (await t.request('GET', `/v1/lots/${lot.id}`, { token: token.riverstone })).body.events.at(
      -1,
    );
    expect(stored.data).toEqual({ temperatureC: 7, temperatureMinC: -3 });
  });
});

describe('EPCIS queries', () => {
  it('returns the events of visible lots, filtered, page by page', async () => {
    const lot = await newLot(2);
    await capture(
      'riverstone',
      event('storing', [lot.epc(1)]),
      event('inspecting', [lot.epc(1), lot.epc(2)]),
    );

    const all = await query('riverstone', { MATCH_epc: lot.epc(1) });
    expect(all.status).toBe(200);
    expect(all.headers['content-type']).toContain('application/ld+json');
    expect(all.body).toMatchObject({ type: 'EPCISQueryDocument', schemaVersion: '2.0' });
    const steps = (response: { body: any }) =>
      eventList(response).map((entry: { bizStep: string }) => entry.bizStep);
    expect(steps(all)).toEqual(['commissioning', 'storing', 'inspecting']);
    expect(steps(await query('riverstone', { MATCH_epc: lot.epc(2) }))).toEqual([
      'commissioning',
      'inspecting',
    ]);
    expect(
      steps(await query('riverstone', { MATCH_epc: lot.epc(1), EQ_bizStep: 'storing|shipping' })),
    ).toEqual(['storing']);

    const first = await query('riverstone', { MATCH_epc: lot.epc(1), perPage: '2' });
    expect(steps(first)).toEqual(['commissioning', 'storing']);
    const next = /^<https:\/\/api\.example\.test(\/v1\/epcis\/events\?[^>]+)>; rel="next"$/.exec(
      String(first.headers.link),
    )?.[1];
    const second = await t.request('GET', next!, { token: token.riverstone });
    expect(steps(second)).toEqual(['inspecting']);
    expect(second.headers.link).toBeUndefined();

    expect(steps(await query('greenloom', { MATCH_epc: lot.epc(1) }))).toEqual([]);
    expect(
      steps(
        await query('riverstone', {
          MATCH_epc: lot.epc(1),
          GE_recordTime: new Date(Date.now() + 60_000).toISOString(),
        }),
      ),
    ).toEqual([]);
    expect(
      steps(
        await query('riverstone', {
          MATCH_epc: lot.epc(1),
          LT_eventTime: new Date(Date.now() - 600_000).toISOString(),
        }),
      ),
    ).toContain('storing');
  });

  it('finds the history of a case by its SSCC and refuses what is no EPC', async () => {
    const { rows } = await t.db.query<{ sscc: string }>(
      "SELECT sscc FROM containers WHERE label = 'CityCare restock'",
    );
    const found = await query('citycare', { MATCH_epc: `https://id.gs1.org/00/${rows[0]!.sscc}` });
    expect(eventList(found).map((e: { bizStep: string }) => e.bizStep)).toEqual(['packing', 'shipping']);
    expect((await query('citycare', { MATCH_epc: 'SN1' })).status).toBe(400);
    expect((await query('citycare', { GE_eventTime: 'yesterday' })).status).toBe(400);
  });
});
