import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoData } from '../src/seed/demo.js';
import { preferredLanguages } from '../src/services/resolver.js';
import { createTestApp, silentLog, type TestApp } from './helpers.js';

const ROOT = 'https://verify.example.test';
const VOC = 'https://ref.gs1.org/voc/';

let t: TestApp;
const token = {} as Record<'riverstone' | 'greenloom' | 'delta', string>;
let product: { id: string; gtin: string };
let unit: { lot: string; serial: string; signature: string };

const get = (url: string, headers: Record<string, string> = {}) => t.request('GET', url, { headers });

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  token.riverstone = await t.login('qa@riverstone.test');
  token.greenloom = await t.login('ops@greenloom.test');
  token.delta = await t.login('warehouse@deltapharma.test');
  const { rows } = await t.db.query<{
    id: string;
    gtin: string;
    lot: string;
    serial: string;
    signature: string;
  }>(
    `SELECT p.id, p.gtin, b.lot, i.serial, i.signature FROM items i
     JOIN batches b ON b.id = i.batch_id JOIN products p ON p.id = b.product_id
     WHERE b.lot = 'NPC-2611A' AND i.serial = 'SN000001'`,
  );
  const row = rows[0]!;
  product = { id: row.id, gtin: row.gtin };
  unit = { lot: row.lot, serial: row.serial, signature: row.signature };
});

afterAll(async () => {
  await t?.close();
});

const unitPath = () => `/01/${product.gtin}/10/${unit.lot}/21/${unit.serial}`;

describe('GS1 Digital Link resolver', () => {
  it('describes itself at the well-known location', async () => {
    const response = await get('/.well-known/gs1resolver');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      resolverRoot: ROOT,
      supportedPrimaryKeys: ['01'],
      supportedLinkType: [{ namespace: VOC, prefix: 'gs1:' }],
    });
  });

  it('sends a scanned unit to its verification page, keeping the code’s signature', async () => {
    const response = await get(`${unitPath()}?sig=${unit.signature}`, { accept: 'text/html' });
    expect(response.status).toBe(307);
    expect(response.headers.location).toBe(`${ROOT}${unitPath()}?sig=${unit.signature}`);
  });

  it('returns the RFC 9264 linkset on request', async () => {
    for (const [url, headers] of [
      [`${unitPath()}?linkType=linkset`, {}],
      [`${unitPath()}?linkType=all`, {}],
      [unitPath(), { accept: 'application/linkset+json' }],
    ] as const) {
      const response = await get(url, headers);
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toMatch(/^application\/linkset\+json/);
      expect(response.headers.link).toContain('rel="http://www.w3.org/ns/json-ld#context"');
      expect(response.headers['access-control-allow-origin']).toBe('*');
      const [entry] = response.body.linkset;
      expect(entry.anchor).toBe(`${ROOT}${unitPath()}`);
      expect(entry.description).toContain('Napacet');
      expect(entry[`${VOC}defaultLink`]).toEqual([
        expect.objectContaining({ href: `${ROOT}${unitPath()}`, type: 'text/html', fwqs: true }),
      ]);
      expect(entry[`${VOC}verificationService`]).toHaveLength(1);
    }
    const plain = await get(unitPath(), { accept: 'application/json' });
    expect(plain.headers['content-type']).toMatch(/^application\/json/);
  });

  it('lets only the manufacturer publish links, and only to web pages', async () => {
    const path = `/v1/products/${product.id}`;
    const patch = (account: keyof typeof token, links: unknown) =>
      t.request('PATCH', path, { token: token[account], body: { links } });
    const links = [
      {
        type: 'epil',
        href: 'https://riverstone.example/leaflets/napacet-en.pdf',
        title: 'Patient leaflet',
        lang: 'en',
      },
      {
        type: 'epil',
        href: 'https://riverstone.example/leaflets/napacet-bn.pdf',
        title: 'রোগীর নির্দেশিকা',
        lang: 'bn',
      },
      { type: 'certificationInfo', href: 'https://riverstone.example/gmp', title: 'WHO GMP certificate' },
    ];

    expect((await patch('delta', links)).status).toBe(403);
    expect((await patch('greenloom', links)).status).toBe(404);
    expect((await patch('riverstone', [{ ...links[0], href: 'javascript:alert(1)' }])).status).toBe(400);
    expect((await patch('riverstone', [{ ...links[0], type: 'leaflet' }])).status).toBe(400);
    expect((await t.request('PATCH', path, { token: token.riverstone, body: {} })).status).toBe(400);

    const saved = await patch('riverstone', links);
    expect(saved.status).toBe(200);
    expect(saved.body.links).toEqual(links);
    expect(saved.body.updatedAt).toEqual(expect.any(String));

    // The verification page shows them to consumers.
    const verified = await t.request('POST', '/v1/verify', {
      body: { gtin: product.gtin, ...unit, deviceId: 'resolver-test-phone' },
    });
    expect(verified.body.product.links).toEqual(links);
  });

  it('redirects to a requested link type, in the language the client prefers', async () => {
    const certificate = await get(`${unitPath()}?linkType=gs1:certificationInfo&sig=abc`);
    expect(certificate.status).toBe(307);
    // Links to other sites never receive the code's query string.
    expect(certificate.headers.location).toBe('https://riverstone.example/gmp');

    const bangla = await get(`${unitPath()}?linkType=gs1:epil`, {
      'accept-language': 'bn-BD,bn;q=0.9,en;q=0.5',
    });
    expect(bangla.headers.location).toBe('https://riverstone.example/leaflets/napacet-bn.pdf');

    const english = await get(`${unitPath()}?linkType=${encodeURIComponent('https://gs1.org/voc/epil')}`, {
      'accept-language': 'en-GB',
    });
    expect(english.headers.location).toBe('https://riverstone.example/leaflets/napacet-en.pdf');

    // Two leaflets and no language preference: the client chooses from the linkset.
    const choice = await get(`${unitPath()}?linkType=gs1:epil`);
    expect(choice.status).toBe(300);
    expect(choice.body.linkset[0][`${VOC}epil`]).toHaveLength(2);
  });

  it('answers 404 with the linkset when the link type is not published', async () => {
    for (const linkType of ['gs1:recipeInfo', 'gs1:leaflet', 'nonsense']) {
      const response = await get(`${unitPath()}?linkType=${linkType}`);
      expect(response.status).toBe(404);
      expect(response.body.linkset[0].anchor).toBe(`${ROOT}${unitPath()}`);
    }
  });

  it('resolves a GTIN on its own to the product information page once one is published', async () => {
    const before = await get(`/01/${product.gtin}`);
    expect(before.headers.location).toBe(`${ROOT}/`);

    const current = (await t.request('GET', `/v1/products/${product.id}`, { token: token.riverstone })).body;
    await t.request('PATCH', `/v1/products/${product.id}`, {
      token: token.riverstone,
      body: {
        links: [
          ...current.links,
          { type: 'pip', href: 'https://riverstone.example/napacet', title: 'Napacet 500' },
        ],
      },
    });
    const after = await get(`/01/${product.gtin}?utm_source=pack`);
    expect(after.status).toBe(307);
    expect(after.headers.location).toBe('https://riverstone.example/napacet');

    // A short GTIN-13 is the same product as its GTIN-14 form.
    const lot = await get(`/01/${product.gtin.slice(1)}/10/${unit.lot}?linkType=linkset`);
    expect(lot.body.linkset[0].anchor).toBe(`${ROOT}/01/${product.gtin}/10/${unit.lot}`);
  });

  it('rejects malformed identifiers and has no linkset for unregistered GTINs', async () => {
    expect((await get('/01/12345')).status).toBe(400);
    expect((await get(`/01/${product.gtin}/10/bad%20lot`)).status).toBe(400);
    expect((await get('/01/09506000134352?linkType=linkset')).status).toBe(404);
    // A browser holding a code nobody issued still lands on the page that says so.
    const unknown = await get('/01/09506000134352/10/X1/21/Y1');
    expect(unknown.status).toBe(307);
    expect(unknown.headers.location).toBe(`${ROOT}/01/09506000134352/10/X1/21/Y1`);
  });

  it('orders Accept-Language preferences by quality', () => {
    expect(preferredLanguages('en;q=0.5, bn-BD, fr;q=0, *;q=0.1')).toEqual(['bn-bd', 'bn', 'en']);
    expect(preferredLanguages(undefined)).toEqual([]);
  });
});
