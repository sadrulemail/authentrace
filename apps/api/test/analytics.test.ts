import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

let t: TestApp;
const token: Record<string, string> = {};
let product: { id: string; gtin: string };

const analytics = async (who: string, query = '') =>
  t.request('GET', `/v1/analytics/scans${query}`, { token: token[who] });

const reason = (code: string, verdict: string) => ({ code, verdict, message: code });

/** A scan some days ago, as the verification service stores it. */
async function scan(
  daysAgo: number,
  verdict: string,
  country: string | null,
  reasons: object[],
  device = 'd1',
) {
  await t.db.query(
    `INSERT INTO scans (gtin, verdict, reasons, signature_status, device_hash, country, created_at)
     VALUES ($1, $2, $3::jsonb, 'valid', $4, $5, now() - make_interval(secs => $6))`,
    [product.gtin, verdict, JSON.stringify(reasons), device, country, daysAgo * 86_400],
  );
}

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  for (const [who, email] of Object.entries({
    riverstone: 'qa@riverstone.test',
    greenloom: 'ops@greenloom.test',
    citycare: 'store@citycare.test',
    regulator: 'inspector@ndra.test',
  })) {
    token[who] = await t.login(email);
  }
  const { rows } = await t.db.query<{ id: string; gtin: string }>(
    "SELECT p.id, p.gtin FROM products p JOIN batches b ON b.product_id = p.id WHERE b.lot = 'NPC-2611A'",
  );
  product = rows[0]!;
  // Out of every period, so only the scans below count.
  await t.db.query("UPDATE scans SET created_at = created_at - interval '5 years'");

  await scan(0.001, 'authentic', 'BD', [reason('GENUINE_CODE', 'authentic')]);
  await scan(
    0.001,
    'counterfeit',
    'BD',
    [
      reason('PIN_ALREADY_CLAIMED', 'counterfeit'),
      reason('CLONE_SUSPECTED', 'suspicious'),
      reason('GENUINE_CODE', 'authentic'),
    ],
    'd2',
  );
  await scan(10, 'suspicious', 'IN', [reason('CLONE_SUSPECTED', 'suspicious')], 'd2');
  await scan(12, 'authentic', null, []);
  await scan(40, 'authentic', 'BD', []); // the period before
  await scan(300, 'authentic', 'DE', []);
}, 120_000);

afterAll(async () => {
  await t?.close();
});

describe('scan analytics', () => {
  it('sums up a period and compares it with the one before', async () => {
    const { status, body } = await analytics('riverstone');
    expect(status).toBe(200);
    expect(body.unit).toBe('day');
    expect(body.totals).toEqual({ total: 4, flagged: 2, devices: 2, countries: 2, units: 0 });
    expect(body.previous).toEqual({ total: 1, flagged: 0 });
    expect(body.series).toHaveLength(30);
    expect(body.series.at(-1).start).toBe(new Date().toISOString().slice(0, 10));
    expect(body.series.reduce((sum: number, day: { total: number }) => sum + day.total, 0)).toBe(4);
    expect(body.countries).toEqual([
      { country: 'BD', total: 2, flagged: 1 },
      { country: 'IN', total: 1, flagged: 1 },
      { country: null, total: 1, flagged: 0 },
    ]);
    expect(body.products).toEqual([
      expect.objectContaining({ productId: product.id, gtin: product.gtin, total: 4, flagged: 2 }),
    ]);
    expect(body.reasons).toEqual([
      { code: 'CLONE_SUSPECTED', scans: 2 },
      { code: 'PIN_ALREADY_CLAIMED', scans: 1 },
    ]);
  });

  it('counts a year in weeks', async () => {
    const { body } = await analytics('riverstone', '?days=365');
    expect(body.unit).toBe('week');
    expect(body.series).toHaveLength(53);
    expect(new Set(body.series.map((week: { start: string }) => new Date(week.start).getUTCDay()))).toEqual(
      new Set([1]),
    );
    expect(body.totals.total).toBe(6);
    expect(body.series.reduce((sum: number, week: { total: number }) => sum + week.total, 0)).toBe(6);
  });

  it('filters by product and shows each organisation only its own scans', async () => {
    expect((await analytics('riverstone', `?productId=${product.id}`)).body.totals.total).toBe(4);
    const { rows } = await t.db.query<{ id: string }>('SELECT id FROM products WHERE id <> $1 LIMIT 1', [
      product.id,
    ]);
    expect((await analytics('riverstone', `?productId=${rows[0]!.id}`)).body.totals.total).toBe(0);
    expect((await analytics('greenloom')).body.totals.total).toBe(0);
    expect((await analytics('citycare')).body.totals.total).toBe(0);
    expect((await analytics('regulator')).body.totals.total).toBe(4);
  });

  it('accepts only the periods it knows', async () => {
    expect((await analytics('riverstone', '?days=31')).status).toBe(400);
    expect((await t.request('GET', '/v1/analytics/scans')).status).toBe(401);
  });
});
