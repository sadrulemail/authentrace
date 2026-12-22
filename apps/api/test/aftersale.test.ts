import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSunMessage } from '../src/lib/sdm.js';
import { seedDemoData } from '../src/seed/demo.js';
import { createTestApp, silentLog, type Response, type TestApp } from './helpers.js';

const ACCOUNTS = {
  platform: 'admin@authentrace.test',
  riverstone: 'qa@riverstone.test',
  greenloom: 'ops@greenloom.test',
  harvest: 'ops@harvestvalley.test',
  delta: 'warehouse@deltapharma.test',
  citycare: 'store@citycare.test',
  nordic: 'buyer@nordic-outfitters.test',
  regulator: 'inspector@ndra.test',
  reloop: 'workshop@reloop.test',
} as const;
type Account = keyof typeof ACCOUNTS;

let t: TestApp;
const token = {} as Record<Account, string>;

interface Lot {
  id: string;
  gtin: string;
  lot: string;
  productId: string;
}
const lots = {} as Record<'shirts' | 'napacet' | 'amoxiriv' | 'doi', Lot>;

const codes = (response: Response) => response.body.reasons.map((reason: { code: string }) => reason.code);

async function unit(lot: Lot, serial: string) {
  const { rows } = await t.db.query<{ id: string; signature: string }>(
    'SELECT id, signature FROM items WHERE batch_id = $1 AND serial = $2',
    [lot.id, serial],
  );
  return { gtin: lot.gtin, lot: lot.lot, serial, signature: rows[0]!.signature, id: rows[0]!.id };
}

async function verify(lot: Lot, serial: string, deviceId: string, extra: Record<string, unknown> = {}) {
  const { id: _id, ...code } = await unit(lot, serial);
  return t.request('POST', '/v1/verify', { body: { ...code, deviceId, country: 'DE', ...extra } });
}

const pinOf = async (lot: Lot, serial: string) => t.services.vault.itemPin((await unit(lot, serial)).id);

beforeAll(async () => {
  t = await createTestApp();
  await seedDemoData(t.services, silentLog);
  for (const [account, email] of Object.entries(ACCOUNTS) as Array<[Account, string]>) {
    token[account] = await t.login(email);
  }
  const { rows } = await t.db.query<Lot>(
    `SELECT b.id, p.gtin, b.lot, p.id AS "productId" FROM batches b JOIN products p ON p.id = b.product_id
     WHERE b.lot IN ('GLT-26-IND', 'NPC-2611A', 'AMX-2610R', 'HVD-DOI-1204')`,
  );
  const byLot = (name: string) => {
    const found = rows.find((row) => row.lot === name);
    if (!found) throw new Error(`Demo lot ${name} not found: ${rows.map((row) => row.lot).join(', ')}`);
    return found;
  };
  lots.shirts = byLot('GLT-26-IND');
  lots.napacet = byLot('NPC-2611A');
  lots.amoxiriv = byLot('AMX-2610R');
  lots.doi = byLot('HVD-DOI-1204');
});

afterAll(async () => {
  await t?.close();
});

describe('ownership registry', () => {
  const code = () => ({ gtin: lots.shirts.gtin, lot: lots.shirts.lot, serial: 'GL000003' });
  let ownerKey: string;

  it('registers the first owner of a sold unit with its PIN', async () => {
    const wrongPin = await t.request('POST', '/v1/ownership/register', {
      body: { ...code(), pin: 'AAAA-AAAA', deviceId: 'owner-phone-a' },
    });
    expect(wrongPin.status).toBe(422);
    const noPin = await t.request('POST', '/v1/ownership/register', {
      body: { ...code(), deviceId: 'owner-phone-a' },
    });
    expect(noPin.status).toBe(422);

    const registered = await t.request('POST', '/v1/ownership/register', {
      body: { ...code(), pin: await pinOf(lots.shirts, 'GL000003'), deviceId: 'owner-phone-a' },
    });
    expect(registered.status).toBe(201);
    expect(registered.body).toMatchObject({
      registered: true,
      ownerNo: 1,
      owners: 1,
      stolen: false,
      transfer: null,
    });
    expect(registered.body.ownerKey).toMatch(/^[A-Za-z0-9_-]{32}$/);
    ownerKey = registered.body.ownerKey;

    const again = await t.request('POST', '/v1/ownership/register', {
      body: { ...code(), pin: await pinOf(lots.shirts, 'GL000003'), deviceId: 'owner-phone-a' },
    });
    expect(again.status).toBe(409);
  });

  it('only registers sold units', async () => {
    const inStock = await t.request('POST', '/v1/ownership/register', {
      body: {
        gtin: lots.shirts.gtin,
        lot: lots.shirts.lot,
        serial: 'GL000006',
        pin: await pinOf(lots.shirts, 'GL000006'),
        deviceId: 'owner-phone-a',
      },
    });
    expect(inStock.status).toBe(422);
    const unknown = await t.request('POST', '/v1/ownership/register', {
      body: { ...code(), serial: 'GL999999', pin: 'AAAA-AAAA', deviceId: 'owner-phone-a' },
    });
    expect(unknown.status).toBe(404);
  });

  it('records the registration on the unit’s ledger, signed by the platform registry', async () => {
    const scan = await verify(lots.shirts, 'GL000003', 'owner-phone-a', { ownerKey });
    expect(scan.body.verdict).toBe('authentic');
    expect(codes(scan)).toContain('OWNER_VERIFIED');
    expect(scan.body.ownership).toMatchObject({ registered: true, ownerNo: 1, youOwn: true, stolen: false });
    const registration = scan.body.journey.find(
      (event: { type: string }) => event.type === 'owner_registered',
    );
    expect(registration).toMatchObject({ data: { ownerNo: 1 }, actor: { name: 'AuthenTrace Operations' } });
    expect(scan.body.integrity).toMatchObject({ hashesValid: true, signaturesValid: true });

    // Someone else sees that the unit has an owner, but not who.
    const stranger = await verify(lots.shirts, 'GL000003', 'stranger-phone');
    expect(stranger.body.ownership).toMatchObject({
      registered: true,
      ownerNo: 1,
      youOwn: false,
      transfer: null,
    });
    expect(JSON.stringify(stranger.body)).not.toContain(ownerKey);
  });

  it('moves the owner to a new phone with the owner key', async () => {
    const fromNewPhone = await verify(lots.shirts, 'GL000003', 'owner-phone-b', { ownerKey });
    expect(fromNewPhone.body.ownership.youOwn).toBe(true);
    // The PIN now belongs to the new phone too: entering it there is no copy.
    const pin = await verify(lots.shirts, 'GL000003', 'owner-phone-b', {
      pin: await pinOf(lots.shirts, 'GL000003'),
    });
    expect(codes(pin)).toContain('PIN_CONFIRMED');
    expect(pin.body.verdict).toBe('authentic');
  });

  it('refuses a wrong owner key', async () => {
    const status = await t.request('POST', '/v1/ownership/status', {
      body: { ...code(), ownerKey: 'A'.repeat(32) },
    });
    expect(status.status).toBe(403);
    const mine = await t.request('POST', '/v1/ownership/status', { body: { ...code(), ownerKey } });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ ownerNo: 1, transfer: null });
  });

  it('warns everyone who scans a unit reported stolen', async () => {
    const stolen = await t.request('POST', '/v1/ownership/stolen', {
      body: { ...code(), ownerKey, stolen: true },
    });
    expect(stolen.status).toBe(200);
    expect(stolen.body.stolen).toBe(true);

    const scan = await verify(lots.shirts, 'GL000003', 'second-hand-buyer');
    expect(scan.body.verdict).toBe('suspicious');
    expect(codes(scan)).toContain('REPORTED_STOLEN');
    // The owner's own scan is not a warning.
    expect((await verify(lots.shirts, 'GL000003', 'owner-phone-b', { ownerKey })).body.verdict).toBe(
      'authentic',
    );

    const transfer = await t.request('POST', '/v1/ownership/transfer', { body: { ...code(), ownerKey } });
    expect(transfer.status).toBe(422);

    const found = await t.request('POST', '/v1/ownership/stolen', {
      body: { ...code(), ownerKey, stolen: false },
    });
    expect(found.body.stolen).toBe(false);
    expect(codes(await verify(lots.shirts, 'GL000003', 'second-hand-buyer'))).not.toContain(
      'REPORTED_STOLEN',
    );
  });

  it('cancels a transfer after five wrong codes', async () => {
    const transfer = await t.request('POST', '/v1/ownership/transfer', { body: { ...code(), ownerKey } });
    expect(transfer.status).toBe(200);
    expect(transfer.body.transferCode).toMatch(/^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    const accept = (transferCode: string) =>
      t.request('POST', '/v1/ownership/accept', {
        body: { ...code(), transferCode, deviceId: 'next-owner' },
      });
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await accept('WRONG-CODE0')).status).toBe(422);
    }
    const late = await accept(transfer.body.transferCode);
    expect(late.status).toBe(422);
    expect(late.body.error.message).toMatch(/no transfer waiting/);
  });

  it('passes the unit to the next owner with a transfer code', async () => {
    const transfer = await t.request('POST', '/v1/ownership/transfer', { body: { ...code(), ownerKey } });
    expect(transfer.body.transfer.expiresAt).toEqual(expect.any(String));
    // Only the owner sees the pending transfer.
    expect(
      (await verify(lots.shirts, 'GL000003', 'owner-phone-b', { ownerKey })).body.ownership.transfer,
    ).not.toBeNull();
    expect((await verify(lots.shirts, 'GL000003', 'next-owner')).body.ownership.transfer).toBeNull();

    const samePhone = await t.request('POST', '/v1/ownership/accept', {
      body: { ...code(), transferCode: transfer.body.transferCode, deviceId: 'owner-phone-b' },
    });
    expect(samePhone.status).toBe(422);

    // Typed in lower case without the dash: still the code.
    const accepted = await t.request('POST', '/v1/ownership/accept', {
      body: {
        ...code(),
        transferCode: transfer.body.transferCode.replace('-', '').toLowerCase(),
        deviceId: 'next-owner',
      },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ ownerNo: 2, owners: 2, registered: true });
    const newKey = accepted.body.ownerKey;
    expect(newKey).not.toBe(ownerKey);

    expect((await t.request('POST', '/v1/ownership/status', { body: { ...code(), ownerKey } })).status).toBe(
      403,
    );
    expect(
      (await t.request('POST', '/v1/ownership/status', { body: { ...code(), ownerKey: newKey } })).status,
    ).toBe(200);

    // The new owner's PIN check is theirs now; the previous owner's phone is recognised as such.
    const newOwnerPin = await verify(lots.shirts, 'GL000003', 'next-owner', {
      pin: await pinOf(lots.shirts, 'GL000003'),
    });
    expect(codes(newOwnerPin)).toContain('PIN_CONFIRMED');
    expect(newOwnerPin.body.verdict).toBe('authentic');
    const oldOwnerPin = await verify(lots.shirts, 'GL000003', 'owner-phone-b', {
      pin: await pinOf(lots.shirts, 'GL000003'),
    });
    expect(codes(oldOwnerPin)).toContain('PIN_PREVIOUS_OWNER');
    expect(oldOwnerPin.body.verdict).toBe('caution');

    const transferEvent = newOwnerPin.body.journey.find(
      (event: { type: string }) => event.type === 'ownership_transferred',
    );
    expect(transferEvent).toMatchObject({ data: { ownerNo: 2 } });
    const integrity = await t.request('GET', `/v1/lots/${lots.shirts.id}/integrity`, {
      token: token.greenloom,
    });
    expect(integrity.body.valid).toBe(true);
  });

  it('ends the ownership when the unit is returned to the shop', async () => {
    const returned = await t.request('POST', `/v1/lots/${lots.shirts.id}/events`, {
      token: token.nordic,
      body: { type: 'returned', serials: ['GL000003'] },
    });
    expect(returned.status).toBe(201);
    const scan = await verify(lots.shirts, 'GL000003', 'next-owner');
    expect(scan.body.ownership).toMatchObject({ registered: false, owners: 2, youOwn: false });
  });

  it('shows the demo’s second-hand shirt with two owners', async () => {
    const scan = await verify(lots.shirts, 'GL000001', 'curious-phone');
    expect(scan.body.ownership).toMatchObject({ registered: true, ownerNo: 2, owners: 2 });
    const types = scan.body.journey.map((event: { type: string }) => event.type);
    expect(types).toEqual(expect.arrayContaining(['sold', 'owner_registered', 'ownership_transferred']));
  });
});

describe('secure NFC tags', () => {
  let greenloomOrg: string;
  const keys = (uid: string) => t.services.vault.nfcKeys(greenloomOrg, uid);
  const tap = (uid: string, counter: number) => {
    const { metaReadKey, fileReadKey } = keys(uid);
    const message = createSunMessage(metaReadKey, fileReadKey, uid, counter);
    return { piccData: message.piccData, cmac: message.cmac };
  };

  beforeAll(async () => {
    const { rows } = await t.db.query<{ id: string }>(
      "SELECT id FROM organizations WHERE name LIKE 'Greenloom%'",
    );
    greenloomOrg = rows[0]!.id;
  });

  it('accepts a fresh tap and flags a replayed one', async () => {
    const fresh = tap('04A15C017A2B80', 20);
    const first = await verify(lots.shirts, 'GL000005', 'nfc-phone-1', fresh);
    expect(first.body.verdict).toBe('authentic');
    expect(codes(first)).toContain('NFC_TAG_VERIFIED');
    expect(first.body.nfc).toEqual({ status: 'verified', counter: 20 });

    // The same phone reloading the page is not a replay.
    const reload = await verify(lots.shirts, 'GL000005', 'nfc-phone-1', fresh);
    expect(reload.body.nfc.status).toBe('verified');

    // A copied tap URL opened on another phone is.
    const copied = await verify(lots.shirts, 'GL000005', 'nfc-phone-2', fresh);
    expect(copied.body.verdict).toBe('suspicious');
    expect(codes(copied)).toContain('NFC_TAG_REPLAYED');

    // So is an older tap.
    const older = await verify(lots.shirts, 'GL000005', 'nfc-phone-1', tap('04A15C017A2B80', 19));
    expect(older.body.nfc.status).toBe('replayed');
  });

  it('rejects forged tap codes and tags of other units', async () => {
    const fresh = tap('04A15C017A2B80', 30);
    const forged = await verify(lots.shirts, 'GL000005', 'nfc-phone-3', {
      ...fresh,
      cmac: fresh.cmac.startsWith('0') ? `1${fresh.cmac.slice(1)}` : `0${fresh.cmac.slice(1)}`,
    });
    expect(forged.body.verdict).toBe('counterfeit');
    expect(codes(forged)).toContain('NFC_TAG_INVALID');

    // A genuine tag moved onto another unit's packaging.
    const moved = await verify(lots.shirts, 'GL000006', 'nfc-phone-3', tap('04A15C017A2B80', 31));
    expect(moved.body.verdict).toBe('counterfeit');

    // A tap code on a unit that has no tag at all.
    const unpaired = await verify(lots.shirts, 'GL000001', 'nfc-phone-3', tap('04A15C017A2B80', 32));
    expect(codes(unpaired)).toContain('NFC_TAG_NOT_PAIRED');
    expect(unpaired.body.verdict).toBe('suspicious');
  });

  it('lists a lot’s tags to its manufacturer only', async () => {
    const listed = await t.request('GET', `/v1/lots/${lots.shirts.id}/nfc-tags`, { token: token.greenloom });
    expect(listed.status).toBe(200);
    expect(listed.body).toHaveLength(4);
    expect(listed.body[0]).toMatchObject({ serial: 'GL000005', uid: '04A15C017A2B80' });
    expect(listed.body[0].lastCounter).toBeGreaterThanOrEqual(20);
    const retailer = await t.request('GET', `/v1/lots/${lots.shirts.id}/nfc-tags`, { token: token.nordic });
    expect(retailer.status).toBe(404);
    const otherBrand = await t.request('GET', `/v1/lots/${lots.shirts.id}/nfc-tags`, {
      token: token.riverstone,
    });
    expect(otherBrand.status).toBe(404);
  });

  it('pairs tags with checks on every UID', async () => {
    const pair = (tags: Array<{ serial: string; uid: string }>, account: Account = 'greenloom') =>
      t.request('POST', `/v1/lots/${lots.shirts.id}/nfc-tags`, { token: token[account], body: { tags } });
    expect((await pair([{ serial: 'GL000009', uid: '04A15C' + 'ZZ' + '7A2B80' }])).status).toBe(422);
    expect(
      (
        await pair([
          { serial: 'GL000009', uid: '04:A1:5C:09:7A:2B:80' },
          { serial: 'GL000009', uid: '04A15C107A2B80' },
        ])
      ).status,
    ).toBe(422);
    // A tag already sewn into another unit.
    expect((await pair([{ serial: 'GL000009', uid: '04A15C017A2B80' }])).status).toBe(409);
    // The recycled demo unit.
    expect((await pair([{ serial: 'GL000004', uid: '04A15C047A2B80' }])).status).toBe(422);
    expect((await pair([{ serial: 'GL000009', uid: '04A15C097A2B80' }], 'nordic')).status).toBe(403);

    const paired = await pair([{ serial: 'GL000009', uid: '04:a1:5c:09:7a:2b:80' }]);
    expect(paired.status).toBe(200);
    expect(paired.body.paired).toBe(1);
    expect(paired.body.tags.find((tag: { serial: string }) => tag.serial === 'GL000009')).toMatchObject({
      uid: '04A15C097A2B80',
      lastCounter: null,
    });
  });

  it('exports the encoding file, and logs every download', async () => {
    const json = await t.request('GET', `/v1/lots/${lots.shirts.id}/nfc-tags/encoding`, {
      token: token.greenloom,
    });
    expect(json.status).toBe(200);
    expect(json.headers['cache-control']).toBe('no-store');
    const row = json.body.find((entry: { serial: string }) => entry.serial === 'GL000005');
    expect(row.url.slice(row.piccDataOffset, row.piccDataOffset + 32)).toBe('0'.repeat(32));
    expect(row.url.slice(row.cmacOffset, row.cmacOffset + 16)).toBe('0'.repeat(16));
    expect(row.url).toContain('https://verify.example.test/01/');
    expect(row.metaReadKey).toMatch(/^[0-9A-F]{32}$/);
    // The keys in the file are the ones the platform checks taps with.
    const keysUsed = t.services.vault.nfcKeys(greenloomOrg, row.uid);
    expect(row.fileReadKey).toBe(keysUsed.fileReadKey.toString('hex').toUpperCase());

    const csv = await t.request('GET', `/v1/lots/${lots.shirts.id}/nfc-tags/encoding?format=csv`, {
      token: token.greenloom,
    });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.split('\r\n')[0]).toBe(
      'serial,uid,url,picc_data_offset,cmac_offset,meta_read_key,file_read_key',
    );

    const audit = await t.request('GET', '/v1/audit', { token: token.greenloom });
    const actions = audit.body.entries.map((entry: { action: string }) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(['nfc_keys_exported', 'nfc_tags_paired']));
  });

  it('shows the tag to the manufacturer in the unit lookup, not to the shop', async () => {
    const path = `/v1/units/${lots.shirts.gtin}/${lots.shirts.lot}/GL000005`;
    const maker = await t.request('GET', path, { token: token.greenloom });
    expect(maker.body.nfc).toMatchObject({ uid: '04A15C017A2B80' });
    const shop = await t.request('GET', path, { token: token.nordic });
    expect(shop.status).toBe(200);
    expect(shop.body.nfc).toBeNull();
  });
});

describe('repairs and recycling', () => {
  const path = (serial: string) => `/v1/units/${lots.shirts.gtin}/${lots.shirts.lot}/${serial}`;

  it('lets a repair partner look up sold units only', async () => {
    const sold = await t.request('GET', path('GL000002'), { token: token.reloop });
    expect(sold.status).toBe(200);
    expect(sold.body).toMatchObject({
      status: 'sold',
      ownership: { registered: true, ownerNo: 1 },
      permissions: { recordService: true, viewLot: false },
    });
    expect(sold.body.events.map((event: { type: string }) => event.type)).toContain('repaired');

    expect((await t.request('GET', path('GL000007'), { token: token.reloop })).status).toBe(404);
    const lotsSeen = await t.request('GET', '/v1/lots', { token: token.reloop });
    expect(lotsSeen.body).toEqual([]);
  });

  it('records a repair with what was done', async () => {
    const noWork = await t.request('POST', `${path('GL000002')}/events`, {
      token: token.reloop,
      body: { type: 'repaired' },
    });
    expect(noWork.status).toBe(400);
    const repaired = await t.request('POST', `${path('GL000002')}/events`, {
      token: token.reloop,
      body: { type: 'repaired', data: { work: 'Replaced the neck label' } },
    });
    expect(repaired.status).toBe(201);
    expect(repaired.body.status).toBe('sold');
    expect(repaired.body.events.filter((event: { type: string }) => event.type === 'repaired')).toHaveLength(
      2,
    );

    // The owner keeps their unit: a repair changes neither custody nor ownership.
    expect(repaired.body.ownership).toMatchObject({ registered: true, ownerNo: 1 });

    const distributor = await t.request('POST', `/v1/lots/${lots.napacet.id}/events`, {
      token: token.delta,
      body: { type: 'repaired', serials: ['SN000001'], data: { work: 'x' } },
    });
    expect(distributor.status).toBe(403);
  });

  it('retires the code of a recycled unit and ends its ownership', async () => {
    const recycled = await t.request('POST', `${path('GL000001')}/events`, {
      token: token.reloop,
      body: { type: 'recycled', data: { stream: 'Textile recycling' } },
    });
    expect(recycled.status).toBe(201);
    expect(recycled.body.status).toBe('decommissioned');
    expect(recycled.body.ownership.registered).toBe(false);
    // The workshop still sees the unit it worked on.
    expect((await t.request('GET', path('GL000001'), { token: token.reloop })).status).toBe(200);

    const scan = await verify(lots.shirts, 'GL000001', 'recycled-code-phone');
    expect(scan.body.verdict).toBe('counterfeit');
    expect(codes(scan)).toContain('CODE_RECYCLED');

    const twice = await t.request('POST', `${path('GL000001')}/events`, {
      token: token.reloop,
      body: { type: 'recycled' },
    });
    expect(twice.status).toBe(422);
  });

  it('exports after-sale events as EPCIS', async () => {
    const epcis = await t.request('GET', `/v1/lots/${lots.shirts.id}/epcis`, { token: token.greenloom });
    const steps = epcis.body.epcisBody.eventList.map((event: { bizStep: string }) => event.bizStep);
    expect(steps).toEqual(expect.arrayContaining(['repairing', 'destroying']));
  });
});

describe('notices and public alerts', () => {
  it('shows the counterfeit warning on every scan of the product', async () => {
    const scan = await verify(lots.napacet, 'SN000001', 'notice-phone');
    expect(scan.body.notices).toHaveLength(1);
    expect(scan.body.notices[0]).toMatchObject({
      kind: 'counterfeit_warning',
      publisher: { name: 'Riverstone Pharmaceuticals Ltd.', type: 'manufacturer' },
    });
  });

  it('lists recalls and notices publicly', async () => {
    const all = await t.request('GET', '/v1/public/alerts');
    expect(all.status).toBe(200);
    const recall = all.body.alerts.find((alert: { kind: string }) => alert.kind === 'recall');
    expect(recall).toMatchObject({
      lot: lots.amoxiriv.lot,
      severity: 'medium',
      body: expect.stringContaining('return them to the pharmacy'),
      product: { gtin: lots.amoxiriv.gtin },
    });
    expect(all.body.alerts.some((alert: { kind: string }) => alert.kind === 'counterfeit_warning')).toBe(
      true,
    );

    const filtered = await t.request('GET', '/v1/public/alerts?kind=counterfeit_warning&q=napacet');
    expect(filtered.body.total).toBe(1);
    expect((await t.request('GET', '/v1/public/alerts?q=nothing-like-this')).body.total).toBe(0);
  });

  it('lets the manufacturer and regulators publish, and keeps other brands out', async () => {
    const notice = {
      kind: 'safety_notice',
      title: 'Keep the doi refrigerated',
      body: 'Several shops stored this lot outside the fridge. Do not eat a pot that smells sour.',
    };
    const otherBrand = await t.request('POST', `/v1/products/${lots.doi.productId}/notices`, {
      token: token.greenloom,
      body: notice,
    });
    expect(otherBrand.status).toBe(404);
    const retailer = await t.request('POST', `/v1/products/${lots.doi.productId}/notices`, {
      token: token.citycare,
      body: notice,
    });
    expect(retailer.status).toBe(403);

    const published = await t.request('POST', `/v1/products/${lots.doi.productId}/notices`, {
      token: token.regulator,
      body: notice,
    });
    expect(published.status).toBe(201);
    expect((await verify(lots.doi, 'SN000002', 'doi-phone')).body.notices).toHaveLength(1);

    expect(
      (await t.request('POST', `/v1/notices/${published.body.id}/withdraw`, { token: token.greenloom }))
        .status,
    ).toBe(404);
    const withdrawn = await t.request('POST', `/v1/notices/${published.body.id}/withdraw`, {
      token: token.harvest,
    });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.withdrawnAt).toEqual(expect.any(String));
    expect(
      (await t.request('POST', `/v1/notices/${published.body.id}/withdraw`, { token: token.harvest })).status,
    ).toBe(409);
    expect((await verify(lots.doi, 'SN000002', 'doi-phone')).body.notices).toHaveLength(0);

    const history = await t.request('GET', `/v1/products/${lots.doi.productId}/notices`, {
      token: token.harvest,
    });
    expect(history.body).toHaveLength(1);
  });

  it('checks a phone’s saved products for recalls without recording scans', async () => {
    const { rows: before } = await t.db.query<{ count: number }>('SELECT count(*)::int AS count FROM scans');
    const watched = await t.request('POST', '/v1/public/watch', {
      body: {
        lots: [
          { gtin: lots.napacet.gtin, lot: lots.napacet.lot },
          { gtin: lots.amoxiriv.gtin, lot: lots.amoxiriv.lot },
          { gtin: '02000000000000', lot: 'NOPE' },
        ],
      },
    });
    expect(watched.status).toBe(200);
    expect(watched.body[0]).toMatchObject({ recall: null, notices: [{ kind: 'counterfeit_warning' }] });
    expect(watched.body[1].recall).toMatchObject({ severity: 'medium', action: expect.any(String) });
    expect(watched.body[2]).toMatchObject({ recall: null, notices: [] });
    const { rows: after } = await t.db.query<{ count: number }>('SELECT count(*)::int AS count FROM scans');
    expect(after[0]!.count).toBe(before[0]!.count);
  });
});

describe('recall details', () => {
  it('records how serious a recall is and what to do', async () => {
    const recalled = await t.request('POST', `/v1/lots/${lots.doi.id}/recall`, {
      token: token.harvest,
      body: {
        reason: 'Cold chain broken in transit',
        severity: 'high',
        action: 'Do not eat it. Return the pot to the shop for a refund.',
        noticeUrl: 'https://harvestvalley.example/recall/hvd-2612-07',
      },
    });
    expect(recalled.status).toBe(200);
    expect(recalled.body.recall).toMatchObject({
      severity: 'high',
      action: 'Do not eat it. Return the pot to the shop for a refund.',
      noticeUrl: 'https://harvestvalley.example/recall/hvd-2612-07',
      progress: { unitsScannedSince: 0, registeredOwners: 0, ownersReached: 0, unitsWithdrawnSince: 0 },
    });
    const recallEvent = recalled.body.events.find((event: { type: string }) => event.type === 'recalled');
    expect(recallEvent.data).toMatchObject({ severity: 'high' });

    const scan = await verify(lots.doi, 'SN000001', 'doi-phone');
    expect(scan.body.verdict).toBe('recalled');
    expect(scan.body.lot.recall).toMatchObject({
      severity: 'high',
      noticeUrl: expect.stringContaining('recall'),
    });

    const progress = await t.request('GET', `/v1/lots/${lots.doi.id}`, { token: token.harvest });
    expect(progress.body.recall.progress.unitsScannedSince).toBe(1);

    const badUrl = await t.request('POST', `/v1/lots/${lots.napacet.id}/recall`, {
      token: token.riverstone,
      body: { reason: 'A test recall', noticeUrl: 'javascript:alert(1)' },
    });
    expect(badUrl.status).toBe(400);
  });
});

describe('product passport', () => {
  const patch = (passport: unknown, account: Account = 'greenloom') =>
    t.request('PATCH', `/v1/products/${lots.shirts.productId}`, {
      token: token[account],
      body: { passport },
    });

  it('is part of every scan and of the public passport endpoint', async () => {
    const scan = await verify(lots.shirts, 'GL000005', 'passport-phone');
    expect(scan.body.product.passport.materials).toHaveLength(2);
    expect(scan.body.product.passport.repair).toMatchObject({ score: 8, warrantyMonths: 24 });

    const open = await t.request('GET', `/v1/public/products/${lots.shirts.gtin}/passport`);
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({
      gtin: lots.shirts.gtin,
      manufacturer: { name: 'Greenloom Apparel Ltd.' },
      passport: { recycling: { recyclableShare: 96 } },
    });
    expect(open.body.manufacturer.id).toBeUndefined();
    expect((await t.request('GET', '/v1/public/products/02000000000000/passport')).status).toBe(404);
  });

  it('validates what the manufacturer enters', async () => {
    const tooMuch = await patch({
      materials: [
        { name: 'Cotton', share: 80 },
        { name: 'Polyester', share: 30 },
      ],
    });
    expect(tooMuch.status).toBe(422);
    expect((await patch({ substances: [{ name: 'Lead', casNumber: '7439-92-2' }] })).status).toBe(422);
    expect((await patch({ materials: [{ name: 'Cotton', share: 100, colour: 'blue' }] })).status).toBe(400);
    expect((await patch({ repair: { guideUrl: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await patch({ materials: [{ name: 'Cotton', share: 100 }] }, 'riverstone')).status).toBe(404);

    const saved = await patch({
      materials: [{ name: 'Organic cotton', share: 100, renewable: true }],
      substances: [{ name: 'Lead', casNumber: '7439-92-1', concentration: '< 0.01 %' }],
      packaging: [],
      recycling: { recyclableShare: 100 },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.passport).toEqual({
      materials: [{ name: 'Organic cotton', share: 100, renewable: true }],
      substances: [{ name: 'Lead', casNumber: '7439-92-1', concentration: '< 0.01 %' }],
      recycling: { recyclableShare: 100 },
    });
  });
});
