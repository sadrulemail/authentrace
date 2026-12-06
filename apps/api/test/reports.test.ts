import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

const ACCOUNTS = {
  platform: 'admin@authentrace.test',
  riverstone: 'qa@riverstone.test',
  greenloom: 'ops@greenloom.test',
  citycare: 'store@citycare.test',
  regulator: 'inspector@ndra.test',
} as const;
type Account = keyof typeof ACCOUNTS;

let t: TestApp;
const token = {} as Record<Account, string>;
/** A Riverstone unit that CityCare Pharmacy holds. */
let unit: { gtin: string; lot: string; serial: string; signature: string };
let unitStatus: string;

const report = (body: Record<string, unknown>) =>
  t.request('POST', '/v1/reports', {
    body: {
      category: 'quality_defect',
      description: 'The tablets are crumbling and discoloured.',
      deviceId: 'reporting-phone-01',
      lang: 'en',
      ...body,
    },
  });

const inbox = (account: Account, query = '') =>
  t.request('GET', `/v1/reports${query}`, { token: token[account] });

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
  }
  const { rows } = await t.db.query<typeof unit & { status: string }>(
    `SELECT p.gtin, b.lot, i.serial, i.signature, i.status FROM items i
     JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
     JOIN organizations maker ON maker.id = p.org_id JOIN organizations holder ON holder.id = i.custodian_org_id
     WHERE maker.name LIKE 'Riverstone%' AND holder.name = 'CityCare Pharmacy' AND b.status = 'active'
     ORDER BY b.lot, i.serial LIMIT 1`,
  );
  expect(rows[0]).toBeDefined();
  const { status, ...code } = rows[0]!;
  unit = code;
  unitStatus = status;
});

afterAll(async () => {
  await t?.close();
});

describe('consumer reports', () => {
  let reference: string;
  let reportId: string;

  it('files a report against the unit the consumer just verified', async () => {
    const scan = await t.request('POST', '/v1/verify', {
      body: { ...unit, deviceId: 'reporting-phone-01', country: 'BD' },
    });
    expect(scan.status).toBe(200);

    const filed = await report({
      gtin: unit.gtin,
      lot: unit.lot,
      serial: unit.serial,
      purchasePlace: 'CityCare Pharmacy, Dhanmondi',
      purchasedOn: '2026-11-30',
      contact: '+8801700000000',
      country: 'bd',
    });
    expect(filed.status).toBe(201);
    expect(filed.body).toMatchObject({ status: 'new', duplicate: false });
    expect(filed.body.reference).toMatch(/^R-[0-9A-HJKMNP-TV-Z]{8}$/);
    reference = filed.body.reference;

    // Sending the same report again (a double tap, a retry) does not file a second one.
    const again = await report({ gtin: unit.gtin, lot: unit.lot, serial: unit.serial });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ reference, duplicate: true });
  });

  it('rejects incomplete or impossible reports', async () => {
    expect((await report({ gtin: unit.gtin, description: 'bad' })).status).toBe(400);
    expect((await report({ gtin: unit.gtin, category: 'gossip' })).status).toBe(400);
    expect((await report({ gtin: unit.gtin, purchasedOn: '2999-01-01' })).status).toBe(400);
    expect((await report({ gtin: unit.gtin, deviceId: undefined })).status).toBe(400);
  });

  it('routes the report to the brand owner with the scan it followed', async () => {
    const response = await inbox('riverstone');
    expect(response.status).toBe(200);
    const filed = response.body.reports.find((entry: { reference: string }) => entry.reference === reference);
    expect(filed).toMatchObject({
      status: 'new',
      category: 'quality_defect',
      gtin: unit.gtin,
      lot: unit.lot,
      serial: unit.serial,
      verdict: 'authentic',
      itemStatus: unitStatus,
      contact: '+8801700000000',
      country: 'BD',
      purchasedOn: '2026-11-30',
      updates: [],
      canHandle: true,
    });
    expect(filed.productName).toEqual(expect.any(String));
    expect(response.body.byStatus.new).toBeGreaterThanOrEqual(1);
    reportId = filed.id;

    const stats = await t.request('GET', '/v1/stats', { token: token.riverstone });
    expect(stats.body.reports.open).toBeGreaterThanOrEqual(1);
  });

  it('shows the report to the regulator and the unit’s holder, but not to other brands', async () => {
    const regulator = (await inbox('regulator')).body.reports.find(
      (entry: { id: string }) => entry.id === reportId,
    );
    expect(regulator).toMatchObject({ contact: '+8801700000000', canHandle: false });

    // The pharmacy holding the unit sees the problem, not the consumer's phone number.
    const holder = (await inbox('citycare')).body.reports.find(
      (entry: { id: string }) => entry.id === reportId,
    );
    expect(holder).toMatchObject({ contact: null, canHandle: false });

    const other = await inbox('greenloom');
    expect(other.body.reports.some((entry: { id: string }) => entry.id === reportId)).toBe(false);
  });

  it('keeps reports on codes nobody issued for the platform operator', async () => {
    const filed = await report({ gtin: '09999999999994', lot: 'FAKE-1', serial: 'X1', deviceId: 'phone-02' });
    expect(filed.status).toBe(201);
    const platform = await inbox('platform');
    expect(
      platform.body.reports.some((entry: { reference: string }) => entry.reference === filed.body.reference),
    ).toBe(true);
    const riverstone = await inbox('riverstone');
    expect(
      riverstone.body.reports.some(
        (entry: { reference: string }) => entry.reference === filed.body.reference,
      ),
    ).toBe(false);
  });

  it('lets only the brand owner or the platform move a report along, keeping every step', async () => {
    const path = `/v1/reports/${reportId}`;
    for (const account of ['citycare', 'regulator', 'greenloom'] as const) {
      const response = await t.request('PATCH', path, {
        token: token[account],
        body: { status: 'dismissed' },
      });
      expect([403, 404]).toContain(response.status);
    }

    const investigating = await t.request('PATCH', path, {
      token: token.riverstone,
      body: { status: 'investigating', note: 'Retained samples sent to the QC lab.' },
    });
    expect(investigating.status).toBe(200);
    expect(investigating.body.status).toBe('investigating');
    expect(investigating.body.updates).toEqual([
      expect.objectContaining({ status: 'investigating', note: 'Retained samples sent to the QC lab.' }),
    ]);

    // Re-sending the current status without a note records nothing.
    const unchanged = await t.request('PATCH', path, {
      token: token.riverstone,
      body: { status: 'investigating' },
    });
    expect(unchanged.body.updates).toHaveLength(1);

    const resolved = await t.request('PATCH', path, {
      token: token.platform,
      body: { status: 'resolved', note: 'Storage fault at the pharmacy; stock replaced.' },
    });
    expect(resolved.body.status).toBe('resolved');
    expect(resolved.body.updates.map((update: { status: string }) => update.status)).toEqual([
      'investigating',
      'resolved',
    ]);

    const filtered = await inbox('riverstone', '?status=resolved');
    expect(filtered.body.reports.map((entry: { id: string }) => entry.id)).toContain(reportId);
    expect(filtered.body.total).toBe(filtered.body.reports.length);
  });

  it('never loses a report or rewrites its history', async () => {
    await expect(t.db.query('DELETE FROM reports WHERE id = $1', [reportId])).rejects.toThrow(
      /cannot be deleted/,
    );
    await expect(
      t.db.query(`UPDATE report_updates SET note = 'edited' WHERE report_id = $1`, [reportId]),
    ).rejects.toThrow(/cannot be changed/);
  });

  it('limits how many reports one device can file in a day', async () => {
    const device = 'spammy-phone-01';
    for (let index = 0; index < 10; index++) {
      const response = await report({ gtin: unit.gtin, serial: `S${index}`, deviceId: device });
      expect(response.status).toBe(201);
    }
    const blocked = await report({ gtin: unit.gtin, serial: 'S10', deviceId: device });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });
});
