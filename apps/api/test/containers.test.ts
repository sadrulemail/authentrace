import { buildSscc, isValidSscc } from '@authentrace/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allocateSscc } from '../src/services/containers.js';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

const ACCOUNTS = {
  platform: 'admin@authentrace.test',
  riverstone: 'qa@riverstone.test',
  greenloom: 'ops@greenloom.test',
  delta: 'warehouse@deltapharma.test',
  citycare: 'store@citycare.test',
  regulator: 'inspector@ndra.test',
};
type Account = keyof typeof ACCOUNTS;

let t: TestApp;
const token = {} as Record<Account, string>;
const org = {} as Record<Account, string>;
let npcLotId: string;

const as = (who: Account) => ({
  get: (url: string) => t.request('GET', url, { token: token[who] }),
  post: (url: string, body: unknown = {}) => t.request('POST', url, { token: token[who], body }),
});

async function unit(lotId: string, serial: string) {
  const { rows } = await t.db.query<{
    status: string;
    custodian_org_id: string;
    container_id: string | null;
  }>('SELECT status, custodian_org_id, container_id FROM items WHERE batch_id = $1 AND serial = $2', [
    lotId,
    serial,
  ]);
  return rows[0]!;
}

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
    org[account] = (await t.request('GET', '/v1/auth/me', { token: token[account] })).body.organization.id;
  }
  const { rows } = await t.db.query<{ id: string }>("SELECT id FROM batches WHERE lot = 'NPC-2611A'");
  npcLotId = rows[0]!.id;
}, 120_000);

afterAll(async () => {
  await t?.close();
});

describe('SSCC allocation', () => {
  it('counts serial references up, then the extension digit, within the company prefix', () => {
    expect(allocateSscc('0200004', 1n)).toBe(buildSscc(0, '0200004', 1));
    expect(allocateSscc('0200004', 10n ** 9n)).toBe(buildSscc(1, '0200004', 0));
    expect(allocateSscc('020000400001', 7n)).toBe(buildSscc(0, '020000400001', 7));
    expect(() => allocateSscc('0200004', 10n ** 10n)).toThrow(/every SSCC/);
  });
});

describe('lots with units to pack', () => {
  it('lists only lots with loose units the organisation holds, with their count', async () => {
    for (const who of ['delta', 'riverstone', 'citycare', 'regulator'] as const) {
      const { rows } = await t.db.query<{ batch_id: string; count: number }>(
        `SELECT batch_id, count(*)::int AS count FROM items
         WHERE custodian_org_id = $1 AND container_id IS NULL AND status IN ('commissioned', 'in_stock')
         GROUP BY batch_id`,
        [org[who]],
      );
      const expected = Object.fromEntries(rows.map((row) => [row.batch_id, row.count]));
      const response = await as(who).get('/v1/lots?packable=true');
      expect(response.status).toBe(200);
      const listed = Object.fromEntries(
        response.body.map((lot: { id: string; packableUnits: number }) => [lot.id, lot.packableUnits]),
      );
      expect(listed).toEqual(expected);
      if (who === 'delta') expect(rows.length).toBeGreaterThan(0);
    }
    expect((await as('regulator').get('/v1/lots?packable=true')).body).toEqual([]);
    // Without the filter, no counts are added.
    const plain = (await as('delta').get('/v1/lots')).body;
    expect(plain.every((lot: object) => !('packableUnits' in lot))).toBe(true);
  });
});

describe('the demo case: packed and shipped by Delta, received and unpacked by CityCare', () => {
  let caseId: string;
  const sscc = buildSscc(0, '0200004', 1);

  it('is in transit to CityCare under an SSCC from Delta’s GS1 Company Prefix', async () => {
    const list = await as('delta').get('/v1/containers');
    expect(list.status).toBe(200);
    const restock = list.body.containers.find((c: { label: string }) => c.label === 'CityCare restock');
    expect(restock).toMatchObject({
      sscc,
      kind: 'case',
      status: 'in_transit',
      unitCount: 12,
      lotCount: 1,
      packedBy: { id: org.delta },
      pendingRecipient: { id: org.citycare },
      digitalLink: `https://verify.example.test/00/${sscc}`,
      permissions: { ship: false, receive: false, unpack: false },
    });
    expect(isValidSscc(restock.sscc)).toBe(true);
    caseId = restock.id;
    expect((await unit(npcLotId, 'SN000013')).status).toBe('in_transit');
  });

  it('is visible to the parties and regulators only', async () => {
    const mine = await as('citycare').get(`/v1/containers/${caseId}`);
    expect(mine.status).toBe(200);
    expect(mine.body.permissions).toMatchObject({ receive: true, ship: false });
    expect(mine.body.contents).toEqual([
      expect.objectContaining({ lot: 'NPC-2611A', productName: 'Napacet 500 mg Tablets', units: 12 }),
    ]);
    expect(mine.body.contents[0].serials[0]).toBe('SN000013');
    expect(mine.body.history.map((event: { type: string }) => event.type)).toEqual(['packed', 'shipped']);
    expect((await as('regulator').get(`/v1/containers/${caseId}`)).status).toBe(200);
    expect((await as('greenloom').get(`/v1/containers/${caseId}`)).status).toBe(404);
    expect((await as('greenloom').get('/v1/containers')).body.total).toBe(0);
    expect((await as('greenloom').get(`/v1/containers/sscc/${sscc}`)).status).toBe(404);
  });

  it('is found by its scanned SSCC and prints a Digital Link label', async () => {
    const found = await as('citycare').get(`/v1/containers/sscc/${sscc}`);
    expect(found.body.id).toBe(caseId);
    const wrongCheckDigit = `${sscc.slice(0, 17)}${(Number(sscc[17]) + 1) % 10}`;
    expect((await as('citycare').get(`/v1/containers/sscc/${wrongCheckDigit}`)).status).toBe(400);

    const label = await as('delta').get(`/v1/containers/${caseId}/label`);
    expect(label.status).toBe(200);
    expect(label.body).toMatchObject({
      sscc,
      humanReadable: `(00) ${sscc}`,
      url: `https://verify.example.test/00/${sscc}`,
      unitCount: 12,
      shipTo: { id: org.citycare },
      contents: [expect.objectContaining({ lot: 'NPC-2611A', units: 12 })],
    });
    expect(label.body.qrSvg).toContain('<svg');
    expect(label.body.contents[0]).not.toHaveProperty('serials');
  });

  it('keeps packed units out of loose-unit events', async () => {
    const receiveLoose = await as('citycare').post(`/v1/lots/${npcLotId}/events`, { type: 'received' });
    expect(receiveLoose.status).toBe(422);
    expect(receiveLoose.body.error.message).toMatch(/packed in cases/);
    const forged = await as('citycare').post(`/v1/lots/${npcLotId}/events`, {
      type: 'stored',
      data: { sscc },
    });
    expect(forged.status).toBe(400);
    const packedByHand = await as('delta').post(`/v1/lots/${npcLotId}/events`, { type: 'packed' });
    expect(packedByHand.status).toBe(400);
  });

  it('only lets the recipient receive it, and custody of every unit passes with it', async () => {
    expect((await as('delta').post(`/v1/containers/${caseId}/receive`)).status).toBe(422);
    const received = await as('citycare').post(`/v1/containers/${caseId}/receive`, {
      location: { name: 'CityCare Pharmacy, Dhanmondi', country: 'BD' },
    });
    expect(received.status).toBe(200);
    expect(received.body).toMatchObject({
      status: 'in_stock',
      custodian: { id: org.citycare },
      pendingRecipient: null,
      permissions: { ship: true, unpack: true, receive: false },
    });
    expect(await unit(npcLotId, 'SN000024')).toMatchObject({
      status: 'in_stock',
      custodian_org_id: org.citycare,
      container_id: caseId,
    });
    // Delta still sees the case it shipped.
    expect((await as('delta').get(`/v1/containers/${caseId}`)).status).toBe(200);
  });

  it('cannot sell a unit still in its case, until the case is unpacked', async () => {
    const sell = () =>
      as('citycare').post(`/v1/lots/${npcLotId}/events`, { type: 'sold', serials: ['SN000013'] });
    const blocked = await sell();
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.message).toMatch(/packed in a case/);

    const unpacked = await as('citycare').post(`/v1/containers/${caseId}/unpack`);
    expect(unpacked.status).toBe(200);
    expect(unpacked.body).toMatchObject({ status: 'unpacked', unitCount: 0, contents: [] });
    expect(unpacked.body.history.map((event: { type: string }) => event.type)).toEqual([
      'packed',
      'shipped',
      'received',
      'unpacked',
    ]);
    expect((await unit(npcLotId, 'SN000013')).container_id).toBeNull();
    expect((await sell()).status).toBe(201);
    expect((await as('citycare').post(`/v1/containers/${caseId}/unpack`)).body.error.message).toMatch(
      /unpacked/,
    );
  });

  it('leaves the lot’s hash chain intact and exports packing as an EPCIS AggregationEvent', async () => {
    const integrity = await as('riverstone').get(`/v1/lots/${npcLotId}/integrity`);
    expect(integrity.body).toMatchObject({ chain: { valid: true, headMatches: true } });
    const epcis = await as('riverstone').get(`/v1/lots/${npcLotId}/epcis`);
    const events = epcis.body.epcisBody.eventList as Array<Record<string, unknown>>;
    const packing = events.find((event) => event.bizStep === 'packing');
    expect(packing).toMatchObject({
      type: 'AggregationEvent',
      action: 'ADD',
      parentID: `https://id.gs1.org/00/${sscc}`,
    });
    expect(packing!.childEPCs).toHaveLength(12);
    expect(events.find((event) => event.bizStep === 'unpacking')).toMatchObject({
      type: 'AggregationEvent',
      action: 'DELETE',
    });
    expect(events.filter((event) => event['authentrace:sscc'] === sscc)).toHaveLength(2);
  });
});

describe('packing, shipping and receiving a pallet', () => {
  let lotId: string;
  let palletId: string;

  beforeAll(async () => {
    const product = (await as('riverstone').get('/v1/products?search=Napacet')).body[0];
    const created = await as('riverstone').post('/v1/lots', {
      productId: product.id,
      lot: 'PAL-0001',
      quantity: 10,
      manufacturedOn: '2026-11-20',
      expiresOn: '2028-11-20',
      facility: 'Plant 2, Gazipur',
      originCountry: 'BD',
      targetMarket: 'BD',
      serialPrefix: 'PAL',
    });
    expect(created.status).toBe(201);
    lotId = created.body.id;
  });

  it('validates what is packed and who packs it', async () => {
    const pack = (who: Account, body: unknown) => as(who).post('/v1/containers', body);
    expect((await pack('riverstone', { contents: [] })).status).toBe(400);
    expect(
      (await pack('riverstone', { contents: [{ lotId, serials: ['PAL000001'], quantity: 2 }] })).status,
    ).toBe(400);
    expect((await pack('riverstone', { contents: [{ lotId }, { lotId, quantity: 1 }] })).status).toBe(400);
    expect((await pack('regulator', { contents: [{ lotId }] })).status).toBe(403);
    // Units it does not hold, and a retailer without a GS1 Company Prefix.
    expect((await pack('delta', { contents: [{ lotId }] })).status).toBe(422);
    const noPrefix = await pack('citycare', { contents: [{ lotId: npcLotId, quantity: 1 }] });
    expect(noPrefix.status).toBe(409);
    expect(noPrefix.body.error.message).toMatch(/GS1 Company Prefix/);
    expect((await pack('riverstone', { contents: [{ lotId, quantity: 11 }] })).body.error.message).toMatch(
      /Only 10 units/,
    );
  });

  it('packs the first N units into a pallet with the next SSCC of the company', async () => {
    const packed = await as('riverstone').post('/v1/containers', {
      kind: 'pallet',
      label: 'Pallet 1 of 1',
      contents: [{ lotId, quantity: 4 }],
    });
    expect(packed.status).toBe(201);
    expect(packed.body).toMatchObject({
      sscc: buildSscc(0, '0200001', 1),
      kind: 'pallet',
      status: 'in_stock',
      unitCount: 4,
      custodian: { id: org.riverstone },
      permissions: { ship: true, unpack: true },
    });
    expect(packed.body.contents[0].serials).toEqual(['PAL000001', 'PAL000002', 'PAL000003', 'PAL000004']);
    palletId = packed.body.id;
    // The 4 units in the pallet (in stock) are no longer loose.
    const packable = (await as('riverstone').get('/v1/lots?packable=true')).body;
    expect(packable.find((lot: { id: string }) => lot.id === lotId)?.packableUnits).toBe(6);
  });

  it('ships loose units and the pallet separately', async () => {
    const loose = await as('riverstone').post(`/v1/lots/${lotId}/events`, {
      type: 'shipped',
      recipientOrgId: org.delta,
    });
    expect(loose.status).toBe(201);
    expect(loose.body.itemCount).toBe(6);
    expect((await unit(lotId, 'PAL000001')).status).toBe('commissioned');

    expect(
      (await as('riverstone').post(`/v1/containers/${palletId}/ship`, { recipientOrgId: org.riverstone }))
        .status,
    ).toBe(422);
    const shipped = await as('riverstone').post(`/v1/containers/${palletId}/ship`, {
      recipientOrgId: org.delta,
      data: { vehicle: 'Dhaka Metro-Ta 11-9001' },
    });
    expect(shipped.status).toBe(200);
    expect(shipped.body).toMatchObject({ status: 'in_transit', pendingRecipient: { id: org.delta } });
    expect(
      (await as('riverstone').post(`/v1/containers/${palletId}/ship`, { recipientOrgId: org.delta })).status,
    ).toBe(422);

    // Receiving the lot by hand takes only the loose units; the pallet is received as one.
    const looseIn = await as('delta').post(`/v1/lots/${lotId}/events`, { type: 'received' });
    expect(looseIn.body.itemCount).toBe(6);
    expect((await as('delta').post(`/v1/containers/${palletId}/receive`)).status).toBe(200);
    expect(await unit(lotId, 'PAL000004')).toMatchObject({ status: 'in_stock', custodian_org_id: org.delta });
  });

  it('closes a case whose last unit is decommissioned', async () => {
    const single = await as('delta').post('/v1/containers', {
      contents: [{ lotId, serials: ['PAL000005'] }],
    });
    expect(single.status).toBe(201);
    expect(single.body.sscc).toBe(buildSscc(0, '0200004', 2));
    const destroyed = await as('delta').post(`/v1/lots/${lotId}/events`, {
      type: 'decommissioned',
      serials: ['PAL000005'],
      data: { reason: 'Crushed in handling' },
    });
    expect(destroyed.status).toBe(201);
    const closed = await as('delta').get(`/v1/containers/${single.body.id}`);
    expect(closed.body).toMatchObject({ status: 'unpacked', unitCount: 0 });
    expect(
      (await as('delta').post(`/v1/containers/${single.body.id}/ship`, { recipientOrgId: org.citycare }))
        .status,
    ).toBe(422);
  });

  it('lists by status and respects API key scopes', async () => {
    const inStock = await as('delta').get('/v1/containers?status=in_stock');
    expect(inStock.body.containers.map((c: { id: string }) => c.id)).toContain(palletId);
    expect(inStock.body.containers.every((c: { status: string }) => c.status === 'in_stock')).toBe(true);

    const issued = await t.request('POST', '/v1/api-keys', {
      token: token.delta,
      body: { name: 'WMS read-only', scopes: ['read'] },
    });
    const key = issued.body.key as string;
    expect((await t.request('GET', '/v1/containers', { token: key })).status).toBe(200);
    const denied = await t.request('POST', `/v1/containers/${palletId}/unpack`, { token: key, body: {} });
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('INSUFFICIENT_SCOPE');
  });
});
