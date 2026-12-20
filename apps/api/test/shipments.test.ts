import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, silentLog, type TestApp } from './helpers.js';
import { seedDemoData } from '../src/seed/demo.js';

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
let gtin: string;
let productId: string;
let lots = 0;
/** Serial numbers are unique per product, so every lot gets its own prefix: the newest lot's is used here. */
let prefix = '';

const as = (who: Account) => ({
  get: (url: string) => t.request('GET', url, { token: token[who] }),
  post: (url: string, body: unknown = {}) => t.request('POST', url, { token: token[who], body }),
});

/** A fresh lot of Riverstone, made a month ago. */
async function newLot(quantity: number) {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  lots += 1;
  prefix = `S${lots}-`;
  const response = await as('riverstone').post('/v1/lots', {
    productId,
    lot: `SHP-${lots}`,
    quantity,
    manufacturedOn: day(-30),
    expiresOn: day(700),
    facility: 'Savar plant',
    originCountry: 'BD',
    serialPrefix: prefix,
  });
  expect(response.body.error).toBeUndefined();
  expect(response.status).toBe(201);
  return { id: response.body.id as string, lot: response.body.lot as string };
}

const serial = (n: number) => `${prefix}${String(n).padStart(6, '0')}`;
const serials = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => serial(from + i));

async function ship(who: Account, lotId: string, to: Account, body: object = {}) {
  const response = await as(who).post(`/v1/lots/${lotId}/events`, {
    type: 'shipped',
    recipientOrgId: org[to],
    ...body,
  });
  expect(response.status).toBe(201);
  return response.body;
}

async function statuses(lotId: string) {
  const { rows } = await t.db.query<{ status: string; custodian: string; pending: string | null; n: number }>(
    `SELECT status, custodian_org_id AS custodian, pending_recipient_org_id AS pending, count(*)::int AS n
     FROM items WHERE batch_id = $1 GROUP BY 1, 2, 3 ORDER BY 4 DESC, 1`,
    [lotId],
  );
  return rows;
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
  productId = rows[0]!.id;
  gtin = rows[0]!.gtin;
}, 120_000);

afterAll(async () => {
  await t?.close();
});

describe('shipments', () => {
  it('lists what is on its way, for the sender, the receiver and regulators only', async () => {
    const lot = await newLot(10);
    const event = await ship('riverstone', lot.id, 'delta', {
      serials: serials(1, 6),
      data: { reference: 'SO-1001' },
    });

    const incoming = await as('delta').get('/v1/shipments?direction=incoming');
    expect(incoming.status).toBe(200);
    const mine = incoming.body.shipments.find((s: { id: string }) => s.id === event.id);
    expect(mine).toMatchObject({
      kind: 'units',
      containerId: null,
      from: { id: org.riverstone },
      to: { id: org.delta },
      units: 6,
      lots: [{ lotId: lot.id, lot: lot.lot, gtin, units: 6, recalled: false }],
      reference: 'SO-1001',
      overdue: false,
      permissions: { receive: true, cancel: false },
    });
    const outgoing = await as('riverstone').get('/v1/shipments?direction=outgoing');
    expect(outgoing.body.shipments.find((s: { id: string }) => s.id === event.id).permissions).toEqual({
      receive: false,
      cancel: true,
    });
    expect(
      (await as('riverstone').get('/v1/shipments?direction=incoming')).body.shipments,
    ).not.toContainEqual(expect.objectContaining({ id: event.id }));

    const detail = await as('delta').get(`/v1/shipments/${event.id}`);
    expect(detail.body.serials).toEqual(serials(1, 6));
    expect((await as('regulator').get(`/v1/shipments/${event.id}`)).body.permissions).toEqual({
      receive: false,
      cancel: false,
    });
    expect((await as('greenloom').get(`/v1/shipments/${event.id}`)).status).toBe(404);
    expect((await as('citycare').post(`/v1/shipments/${event.id}/receive`)).status).toBe(404);
  });

  it('shows a case as one shipment, however many lots it holds', async () => {
    const all = (await as('citycare').get('/v1/shipments?direction=incoming')).body;
    const demoCase = all.shipments.find((s: { kind: string }) => s.kind === 'case');
    expect(demoCase).toMatchObject({
      units: 12,
      from: { id: org.delta },
      sscc: expect.stringMatching(/^\d{18}$/),
    });
    expect(demoCase.id).toBe(demoCase.containerId);
    expect((await as('citycare').get(`/v1/shipments/${demoCase.id}`)).body.serials).toHaveLength(12);
    const partly = await as('citycare').post(`/v1/shipments/${demoCase.id}/receive`, {
      serials: ['SN000013'],
    });
    expect(partly.status).toBe(400);
    expect(partly.body.error.message).toMatch(/as a whole/);
  });

  it('receives part of a shipment, then the rest', async () => {
    const lot = await newLot(8);
    const { id } = await ship('riverstone', lot.id, 'delta');

    const foreign = await as('delta').post(`/v1/shipments/${id}/receive`, { serials: serials(9, 9) });
    expect(foreign.status).toBe(422);
    expect(foreign.body.error.details.serials).toEqual(serials(9, 9));

    const first = await as('delta').post(`/v1/shipments/${id}/receive`, { serials: serials(1, 5) });
    expect(first.body).toEqual({ received: 5, left: 3 });
    expect((await as('delta').get(`/v1/shipments/${id}`)).body).toMatchObject({
      units: 3,
      serials: serials(6, 8),
    });

    expect((await as('delta').post(`/v1/shipments/${id}/receive`)).body).toEqual({ received: 3, left: 0 });
    expect((await as('delta').get(`/v1/shipments/${id}`)).status).toBe(404);
    expect(await statuses(lot.id)).toEqual([
      { status: 'in_stock', custodian: org.delta, pending: null, n: 8 },
    ]);
  });

  it('keeps two shipments of one lot apart', async () => {
    const lot = await newLot(6);
    const a = await ship('riverstone', lot.id, 'delta', { serials: serials(1, 2) });
    const b = await ship('riverstone', lot.id, 'delta', { serials: serials(3, 6) });
    expect((await as('delta').post(`/v1/shipments/${b.id}/receive`)).body).toEqual({ received: 4, left: 0 });
    expect((await as('delta').get(`/v1/shipments/${a.id}`)).body.serials).toEqual(serials(1, 2));
  });

  it('marks shipments that have been travelling too long as overdue and pages through the list', async () => {
    const lot = await newLot(3);
    const late = new Date(Date.now() - 8 * 86_400_000).toISOString();
    const { id } = await ship('riverstone', lot.id, 'delta', { occurredAt: late });
    const list = (await as('delta').get('/v1/shipments?direction=incoming&limit=200')).body;
    expect(list.overdueAfterDays).toBe(7);
    expect(list.shipments.find((s: { id: string }) => s.id === id).overdue).toBe(true);
    expect(list.overdue).toBe(list.shipments.filter((s: { overdue: boolean }) => s.overdue).length);
    expect(list.total).toBe(list.shipments.length);

    const second = (await as('delta').get('/v1/shipments?direction=incoming&limit=1&offset=1')).body;
    expect(second.shipments).toEqual([list.shipments[1]]);
    const beyond = (await as('delta').get('/v1/shipments?direction=incoming&offset=500')).body;
    expect(beyond).toMatchObject({ total: list.total, shipments: [] });
  });
});

describe('cancelling a shipment', () => {
  it('gives the units back to the sender, as new or used as they were', async () => {
    const lot = await newLot(4);
    const { id } = await ship('riverstone', lot.id, 'delta');
    expect((await as('delta').post(`/v1/shipments/${id}/cancel`)).status).toBe(422);

    const part = await as('riverstone').post(`/v1/shipments/${id}/cancel`, {
      serials: serials(1, 1),
      data: { reason: 'Wrong address' },
    });
    expect(part.body).toEqual({ cancelled: 1, left: 3 });
    await as('riverstone').post(`/v1/shipments/${id}/cancel`);
    expect(await statuses(lot.id)).toEqual([
      { status: 'commissioned', custodian: org.riverstone, pending: null, n: 4 },
    ]);
    expect((await as('delta').post(`/v1/lots/${lot.id}/events`, { type: 'received' })).status).toBe(422);

    // Units a partner received before go back to that partner's stock, not to "new".
    const again = await ship('riverstone', lot.id, 'delta');
    await as('delta').post(`/v1/shipments/${again.id}/receive`);
    const onward = await ship('delta', lot.id, 'citycare');
    await as('delta').post(`/v1/shipments/${onward.id}/cancel`);
    expect(await statuses(lot.id)).toEqual([
      { status: 'in_stock', custodian: org.delta, pending: null, n: 4 },
    ]);

    const audit = await as('riverstone').get(`/v1/lots/${lot.id}/integrity`);
    expect(audit.body.valid).toBe(true);
  });

  it('cannot be done after the goods arrived', async () => {
    const lot = await newLot(2);
    const { id } = await ship('riverstone', lot.id, 'delta');
    await as('delta').post(`/v1/shipments/${id}/receive`);
    expect((await as('riverstone').post(`/v1/shipments/${id}/cancel`)).status).toBe(404);
    const direct = await as('riverstone').post(`/v1/lots/${lot.id}/events`, { type: 'shipment_cancelled' });
    expect(direct.status).toBe(422);
    expect(direct.body.error.message).toMatch(/no units of this lot on their way/);
  });

  it('takes a whole case back, which can then be shipped again or unpacked', async () => {
    const lot = await newLot(5);
    const packed = await as('riverstone').post('/v1/containers', {
      kind: 'case',
      contents: [{ lotId: lot.id, serials: serials(1, 3) }],
    });
    expect(packed.status).toBe(201);
    const id = packed.body.id;
    expect(packed.body.permissions.cancelShipment).toBe(false);
    const shipped = await as('riverstone').post(`/v1/containers/${id}/ship`, { recipientOrgId: org.delta });
    expect(shipped.body.permissions).toMatchObject({ cancelShipment: true, receive: false });
    expect((await as('delta').post(`/v1/containers/${id}/cancel-shipment`)).status).toBe(422);
    // A unit in the case cannot be called back on its own.
    const single = await as('riverstone').post(`/v1/lots/${lot.id}/events`, {
      type: 'shipment_cancelled',
      serials: serials(1, 1),
    });
    expect(single.status).toBe(422);

    const back = await as('riverstone').post(`/v1/shipments/${id}/cancel`);
    expect(back.body).toEqual({ cancelled: 3, left: 0 });
    const now = (await as('riverstone').get(`/v1/containers/${id}`)).body;
    expect(now).toMatchObject({ status: 'in_stock', pendingRecipient: null });
    expect(now.history.map((event: { type: string }) => event.type)).toEqual([
      'packed',
      'shipped',
      'shipment_cancelled',
    ]);
    expect((await as('delta').post(`/v1/containers/${id}/receive`)).status).toBe(422);
    const other = await as('riverstone').post(`/v1/containers/${id}/ship`, { recipientOrgId: org.citycare });
    expect(other.status).toBe(200);
    expect((await as('citycare').post(`/v1/shipments/${id}/receive`)).body).toEqual({ received: 3, left: 0 });
  });

  it('still works after a recall, so goods on their way can be stopped', async () => {
    const lot = await newLot(2);
    const { id } = await ship('riverstone', lot.id, 'delta');
    await as('riverstone').post(`/v1/lots/${lot.id}/recall`, { reason: 'Contaminated batch' });
    expect((await as('delta').get(`/v1/shipments/${id}`)).body.lots[0].recalled).toBe(true);
    expect((await as('riverstone').post(`/v1/shipments/${id}/cancel`)).body.cancelled).toBe(2);
  });
});

describe('customer returns', () => {
  it('put a sold unit back in stock, with a fresh PIN claim and scan history', async () => {
    const lot = await newLot(3);
    const toShop = await ship('riverstone', lot.id, 'citycare');
    await as('citycare').post(`/v1/shipments/${toShop.id}/receive`);
    const sell = (n: number) =>
      as('citycare').post(`/v1/lots/${lot.id}/events`, { type: 'sold', serials: serials(n, n) });
    await sell(1);
    await sell(2);

    const { labels } = (await as('riverstone').get(`/v1/lots/${lot.id}/labels?limit=10`)).body;
    const label = labels.find((l: { serial: string }) => l.serial === serial(1));
    const signature = new URL(label.url).searchParams.get('sig');
    const scan = async (deviceId: string, pin?: string) =>
      (
        await t.request('POST', '/v1/verify', {
          body: { gtin, lot: lot.lot, serial: serial(1), signature, deviceId, ...(pin ? { pin } : {}) },
        })
      ).body;
    const codes = (result: { reasons: Array<{ code: string }> }) => result.reasons.map((r) => r.code);

    expect(codes(await scan('phone-one-aaaa', label.pin))).toContain('PIN_CLAIMED');
    expect(codes(await scan('phone-two-bbbb', label.pin))).toContain('PIN_ALREADY_CLAIMED');

    const returned = (body: object) =>
      as('citycare').post(`/v1/lots/${lot.id}/events`, { type: 'returned', ...body });
    expect((await returned({})).status).toBe(400);
    expect((await returned({ serials: serials(3, 3) })).status).toBe(422); // never sold
    expect(
      (await as('riverstone').post(`/v1/lots/${lot.id}/events`, { type: 'returned', serials: serials(1, 1) }))
        .status,
    ).toBe(403);
    expect((await returned({ serials: serials(1, 1), data: { reason: 'Unopened' } })).status).toBe(201);

    await sell(1);
    const next = await scan('phone-two-bbbb', label.pin);
    expect(codes(next)).toContain('PIN_CLAIMED');
    expect(codes(next)).toContain('FIRST_VERIFICATION');
    expect(next.verdict).toBe('authentic');
    expect(next.journey.map((event: { type: string }) => event.type)).toEqual(
      expect.arrayContaining(['sold', 'returned']),
    );
  });
});

describe('webhooks about shipments', () => {
  it('tell the receiver when goods leave or are called back, and the sender when they arrive', async () => {
    for (const who of ['riverstone', 'delta', 'greenloom'] as const) {
      const created = await as(who).post('/v1/webhooks', {
        url: 'https://hooks.example.com/in',
        events: ['shipment.sent', 'shipment.received', 'shipment.cancelled'],
      });
      expect(created.status).toBe(201);
    }
    const lot = await newLot(4);
    const a = await ship('riverstone', lot.id, 'delta', {
      serials: serials(1, 3),
      data: { asn: 'ASN-77' },
    });
    await as('delta').post(`/v1/shipments/${a.id}/receive`);
    const b = await ship('riverstone', lot.id, 'delta');
    await as('riverstone').post(`/v1/shipments/${b.id}/cancel`);
    // A shipment that fails tells nobody.
    await as('riverstone').post(`/v1/lots/${lot.id}/events`, {
      type: 'shipped',
      recipientOrgId: org.delta,
      serials: serials(99, 99),
    });

    const { rows } = await t.db.query<{ org_id: string; body: string }>(
      `SELECT w.org_id, d.body FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id ORDER BY d.created_at`,
    );
    const messages = rows.map((row) => ({ to: row.org_id, ...JSON.parse(row.body) }));
    expect(messages.map(({ to, type }) => [to, type])).toEqual([
      [org.delta, 'shipment.sent'],
      [org.riverstone, 'shipment.received'],
      [org.delta, 'shipment.sent'],
      [org.delta, 'shipment.cancelled'],
    ]);
    expect(messages[0].data).toMatchObject({
      eventId: a.id,
      kind: 'units',
      units: 3,
      reference: 'ASN-77',
      from: { id: org.riverstone, name: 'Riverstone Pharmaceuticals Ltd.' },
      to: { id: org.delta },
      lots: [{ lotId: lot.id, units: 3 }],
    });
    expect(messages[0].data.portalUrl ?? messages[0].portalUrl).toContain('/app/shipments');
  });
});
