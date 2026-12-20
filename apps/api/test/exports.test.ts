import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoData } from '../src/seed/demo.js';
import { csvCell, FSMA_204_COLUMNS } from '../src/services/exports.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

let t: TestApp;
const token: Record<string, string> = {};
const lotId: Record<string, string> = {};

/** Parses the CSV the export writes (RFC 4180 quoting, CRLF rows, leading BOM). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += char;
  }
  return rows;
}

async function exportCsv(who: string, query: string) {
  const response = await t.request('GET', `/v1/exports/fsma204${query}`, { token: token[who] });
  const body = String(response.body);
  return {
    response,
    body,
    rows: response.status === 200 ? parseCsv(body.replace(/^\uFEFF/, '')) : [],
  };
}

const column = (name: (typeof FSMA_204_COLUMNS)[number]) => FSMA_204_COLUMNS.indexOf(name);

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  for (const [who, email] of Object.entries({
    harvest: 'ops@harvestvalley.test',
    riverstone: 'qa@riverstone.test',
    greenloom: 'ops@greenloom.test',
    freshmart: 'store@freshmart.test',
    regulator: 'inspector@ndra.test',
  })) {
    token[who] = await t.login(email);
  }
  const { rows } = await t.db.query<{ id: string; lot: string }>('SELECT id, lot FROM batches');
  for (const row of rows) lotId[row.lot] = row.id;
}, 120_000);

afterAll(async () => {
  await t?.close();
});

describe('FSMA 204 sortable spreadsheet', () => {
  it('lists the food lot’s critical tracking events with their key data elements', async () => {
    const { response, body, rows } = await exportCsv('harvest', '');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(String(response.headers['content-disposition'])).toMatch(
      /^attachment; filename="fsma204-food-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(body.startsWith('\uFEFF')).toBe(true);
    expect(rows[0]).toEqual([...FSMA_204_COLUMNS]);
    const events = rows.slice(1);
    expect(response.headers['x-row-count']).toBe(String(events.length));
    expect(events.map((row) => row[column('Critical Tracking Event')])).toEqual([
      'Transformation',
      'Shipping',
      'Receiving',
    ]);
    const [made, shipped, received] = events as [string[], string[], string[]];
    expect(made[column('Traceability Lot Code (TLC)')]).toMatch(/^\(01\)\d{14}\(10\)HVD-DOI-1204$/);
    expect(made[column('Quantity')]).toBe('20');
    expect(made[column('Unit of Measure')]).toBe('each');
    expect(made[column('TLC Source Location')]).toMatch(/^Harvest Valley Dairy Ltd\., .+, BD$/);
    expect(shipped[column('Immediate Subsequent Recipient')]).toBe('FreshMart Superstore, BD');
    expect(received[column('Immediate Previous Source')]).toMatch(/^Harvest Valley Dairy Ltd\./);
    expect(received[column('Event Location')]).toMatch(/^FreshMart Superstore, /);
    // The organisation is named once, even when the place is named after it.
    expect(received[column('Event Location')]).not.toMatch(/FreshMart Superstore, FreshMart Superstore/);
    expect(received[column('Event Date')]).toBe(received[column('Event Time (UTC)')]!.slice(0, 10));
    expect(received[column('Event Hash')]).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('only includes lots the caller can see, and food unless a lot is named', async () => {
    expect((await exportCsv('greenloom', '')).rows).toHaveLength(1);
    expect((await exportCsv('greenloom', `?lotId=${lotId['HVD-DOI-1204']}`)).rows).toHaveLength(1);
    expect((await exportCsv('riverstone', '')).rows).toHaveLength(1);
    expect((await exportCsv('regulator', '')).rows.length).toBe(4);
    expect((await exportCsv('freshmart', '')).rows.length).toBe(4);
  });

  it('exports a named lot of any product, with reference documents and cases', async () => {
    const { response, rows } = await exportCsv('riverstone', `?lotId=${lotId['NPC-2611A']}`);
    expect(String(response.headers['content-disposition'])).toMatch(/fsma204-\d{14}-NPC-2611A-/);
    const caseShipment = rows.slice(1).find((row) => row[column('Case or Pallet (SSCC)')] !== '');
    expect(caseShipment).toBeDefined();
    expect(caseShipment![column('Critical Tracking Event')]).toBe('Shipping');
    expect(caseShipment![column('Reference Document Type')]).toBe('Invoice');
    expect(caseShipment![column('Reference Document Number')]).toBe('INV-DPD-78102');
    expect(caseShipment![column('Quantity')]).toBe('12');
    const times = rows.slice(1).map((row) => row[column('Event Time (UTC)')]!);
    expect([...times].sort()).toEqual(times);
  });

  it('leaves out units whose shipment was cancelled: they never moved', async () => {
    const made = await t.request('POST', '/v1/lots', {
      token: token.riverstone,
      body: {
        productId: (
          await t.db.query<{ product_id: string }>('SELECT product_id FROM batches WHERE id = $1', [
            lotId['NPC-2611A'],
          ])
        ).rows[0]!.product_id,
        lot: 'FSMA-CANCEL',
        quantity: 3,
        manufacturedOn: '2026-01-10',
        expiresOn: '2030-01-10',
        facility: 'Savar plant',
        originCountry: 'BD',
        serialPrefix: 'FC-',
      },
    });
    expect(made.status).toBe(201);
    const { rows: partner } = await t.db.query<{ id: string }>(
      "SELECT id FROM organizations WHERE name LIKE 'Delta Pharma%'",
    );
    const record = async (type: string, serials: string[]) =>
      expect(
        (
          await t.request('POST', `/v1/lots/${made.body.id}/events`, {
            token: token.riverstone,
            body: { type, serials, ...(type === 'shipped' ? { recipientOrgId: partner[0]!.id } : {}) },
          })
        ).status,
      ).toBe(201);
    const shipped = async () =>
      (await exportCsv('riverstone', `?lotId=${made.body.id}`)).rows
        .filter((row) => row[column('Critical Tracking Event')] === 'Shipping')
        .map((row) => row[column('Quantity')]);

    const [one, two, three] = ['FC-000001', 'FC-000002', 'FC-000003'] as const;
    await record('shipped', [one, two, three]);
    await record('shipment_cancelled', [one]);
    expect(await shipped()).toEqual(['2']);
    await record('shipment_cancelled', [two, three]);
    expect(await shipped()).toEqual([]);
    // Shipped again for real: only the cancelled shipment stays out.
    await record('shipped', [one]);
    expect(await shipped()).toEqual(['1']);
    const { response, rows } = await exportCsv('riverstone', `?lotId=${made.body.id}`);
    expect(response.headers['x-row-count']).toBe(String(rows.length - 1));
  });

  it('filters by date range and validates its query', async () => {
    expect((await exportCsv('harvest', '?from=2099-01-01')).rows).toHaveLength(1);
    expect((await exportCsv('harvest', '?to=2000-01-01')).rows).toHaveLength(1);
    expect((await exportCsv('harvest', '?from=2020-01-01&to=2099-12-31')).rows).toHaveLength(4);
    expect((await exportCsv('harvest', '?from=2026-02-01&to=2026-01-01')).response.status).toBe(400);
    expect((await exportCsv('harvest', '?gtin=123')).response.status).toBe(400);
    expect((await t.request('GET', '/v1/exports/fsma204')).status).toBe(401);
  });

  it('quotes cells and defuses spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-4)).toBe('-4');
    expect(csvCell(null)).toBe('');
  });
});
