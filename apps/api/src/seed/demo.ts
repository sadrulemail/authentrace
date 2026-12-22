import { completeGtin, type EventLocation, type OrgType } from '@authentrace/core';
import type { Queryable } from '../db/client.js';
import type { Actor } from '../domain.js';
import { createSunMessage } from '../lib/sdm.js';
import type { RecordEventInput } from '../services/custody.js';
import type { Services } from '../services/index.js';
import type { Logger } from '../services/util.js';

/**
 * Demo data: three manufacturers (pharma, garment exporter, dairy), their partners, and a month
 * of supply chain history with the cases the platform exists for: a cloned QR code, a forged
 * code, an unknown serial, a recalled lot and a cold-chain failure. After sale: registered and
 * transferred owners, a repair, a recycled unit, secure NFC tags and a counterfeit warning. All
 * organisations are fictional and every GTIN uses the GS1 restricted-circulation prefix 02
 * (internal use only).
 */

export const DEMO_PASSWORD = process.env.SEED_PASSWORD || 'Demo#2026';

export const DEMO_ACCOUNTS = [
  { email: 'admin@authentrace.test', organization: 'AuthenTrace Operations', type: 'platform' },
  { email: 'qa@riverstone.test', organization: 'Riverstone Pharmaceuticals Ltd.', type: 'manufacturer' },
  { email: 'ops@greenloom.test', organization: 'Greenloom Apparel Ltd.', type: 'manufacturer' },
  { email: 'ops@harvestvalley.test', organization: 'Harvest Valley Dairy Ltd.', type: 'manufacturer' },
  { email: 'warehouse@deltapharma.test', organization: 'Delta Pharma Distribution', type: 'distributor' },
  { email: 'dispatch@swiftmove.test', organization: 'SwiftMove Logistics', type: 'logistics' },
  { email: 'store@citycare.test', organization: 'CityCare Pharmacy', type: 'retailer' },
  { email: 'store@freshmart.test', organization: 'FreshMart Superstore', type: 'retailer' },
  { email: 'buyer@nordic-outfitters.test', organization: 'Nordic Outfitters GmbH', type: 'retailer' },
  {
    email: 'inspector@ndra.test',
    organization: 'National Drug Regulatory Authority (demo)',
    type: 'regulator',
  },
  { email: 'workshop@reloop.test', organization: 'ReLoop Repair & Recycling', type: 'service' },
] as const;

const PLACES = {
  gazipur: { name: 'Riverstone Plant 2, Gazipur', country: 'BD', lat: 24.0, lng: 90.42 },
  tejgaon: { name: 'Delta central warehouse, Tejgaon, Dhaka', country: 'BD', lat: 23.76, lng: 90.39 },
  dhanmondi: { name: 'CityCare Pharmacy, Dhanmondi, Dhaka', country: 'BD', lat: 23.75, lng: 90.37 },
  ashulia: { name: 'Greenloom Unit 1, Ashulia', country: 'BD', lat: 23.9, lng: 90.3 },
  chattogramPort: { name: 'Chattogram Port, container yard 4', country: 'BD', lat: 22.31, lng: 91.8 },
  hamburg: { name: 'Nordic Outfitters DC, Hamburg', country: 'DE', lat: 53.55, lng: 9.99 },
  berlin: { name: 'Nordic Outfitters, Berlin Mitte', country: 'DE', lat: 52.52, lng: 13.4 },
  reloop: { name: 'ReLoop workshop, Berlin Kreuzberg', country: 'DE', lat: 52.5, lng: 13.42 },
  bogura: { name: 'Harvest Valley dairy, Bogura', country: 'BD', lat: 24.85, lng: 89.37 },
  gulshan: { name: 'FreshMart Superstore, Gulshan, Dhaka', country: 'BD', lat: 23.79, lng: 90.41 },
} satisfies Record<string, EventLocation>;

const SCAN_SPOTS = {
  dhaka: { country: 'BD', lat: 23.78, lng: 90.4 },
  chattogram: { country: 'BD', lat: 22.36, lng: 91.78 },
  sylhet: { country: 'BD', lat: 24.9, lng: 91.87 },
  kolkata: { country: 'IN', lat: 22.57, lng: 88.36 },
  berlin: { country: 'DE', lat: 52.52, lng: 13.4 },
};
type ScanSpot = (typeof SCAN_SPOTS)[keyof typeof SCAN_SPOTS];

const DAY = 86_400_000;

/** A time `days` before now at `hour`:00 UTC, kept in the past so every event is accepted. */
function daysAgo(days: number, hour = 9): Date {
  const date = new Date(Date.now() - days * DAY);
  date.setUTCHours(hour, 0, 0, 0);
  return date.getTime() > Date.now() ? new Date(Date.now() - 60_000) : date;
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

export async function isDatabaseEmpty(db: Queryable): Promise<boolean> {
  const { rows } = await db.query<{ count: number }>('SELECT count(*)::int AS count FROM organizations');
  return rows[0]?.count === 0;
}

export async function seedDemoData(services: Services, log: Logger): Promise<void> {
  const {
    organizations,
    users,
    products,
    lots,
    custody,
    containers,
    verification,
    anchors,
    reports,
    ownership,
    notices,
    nfc,
    db,
    vault,
  } = services;

  async function partner(
    name: string,
    type: OrgType,
    country: string,
    email: string,
    gs1CompanyPrefix?: string,
  ): Promise<Actor> {
    const org = await organizations.create({ name, type, country, gs1CompanyPrefix });
    const { id } = await users.create({
      orgId: org.id,
      email,
      name: `${name} admin`,
      role: 'admin',
      password: DEMO_PASSWORD,
    });
    return { userId: id, orgId: org.id, orgType: type, role: 'admin' };
  }

  await partner('AuthenTrace Operations', 'platform', 'BD', 'admin@authentrace.test');
  const riverstone = await partner(
    'Riverstone Pharmaceuticals Ltd.',
    'manufacturer',
    'BD',
    'qa@riverstone.test',
    '0200001',
  );
  const greenloom = await partner(
    'Greenloom Apparel Ltd.',
    'manufacturer',
    'BD',
    'ops@greenloom.test',
    '0200002',
  );
  const harvest = await partner(
    'Harvest Valley Dairy Ltd.',
    'manufacturer',
    'BD',
    'ops@harvestvalley.test',
    '0200003',
  );
  const delta = await partner(
    'Delta Pharma Distribution',
    'distributor',
    'BD',
    'warehouse@deltapharma.test',
    '0200004',
  );
  const swift = await partner('SwiftMove Logistics', 'logistics', 'BD', 'dispatch@swiftmove.test', '0200005');
  const citycare = await partner('CityCare Pharmacy', 'retailer', 'BD', 'store@citycare.test');
  const freshmart = await partner('FreshMart Superstore', 'retailer', 'BD', 'store@freshmart.test');
  const nordic = await partner('Nordic Outfitters GmbH', 'retailer', 'DE', 'buyer@nordic-outfitters.test');
  const regulator = await partner(
    'National Drug Regulatory Authority (demo)',
    'regulator',
    'BD',
    'inspector@ndra.test',
  );
  const reloop = await partner('ReLoop Repair & Recycling', 'service', 'DE', 'workshop@reloop.test');

  const record = (
    actor: Actor,
    lotId: string,
    input: Omit<RecordEventInput, 'occurredAt'> & { at: Date },
  ) => {
    const { at, ...event } = input;
    return custody.record(actor, lotId, { ...event, occurredAt: at.toISOString() });
  };
  const serialRange = (from: number, to: number, prefix = 'SN') =>
    Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${String(from + i).padStart(6, '0')}`);

  // ---------------------------------------------------------------- products (Digital Product Passport attributes)

  const napacet = await products.create(riverstone, {
    gtin: completeGtin('020000100001'),
    name: 'Napacet 500 mg Tablets',
    category: 'pharmaceutical',
    description: 'Paracetamol 500 mg film-coated tablets. Box of 10 blister strips × 10 tablets.',
    attributes: {
      genericName: 'Paracetamol',
      strength: '500 mg',
      dosageForm: 'Film-coated tablet',
      packSize: '10 × 10',
      registrationNo: 'DEMO-0451-2026',
      storage: 'Store below 30 °C, protect from light',
      storageMaxC: 30,
    },
    // GS1 Digital Link records (demo addresses on the reserved .example domain).
    links: [
      {
        type: 'epil',
        href: 'https://riverstone.example/leaflets/napacet-500-en.pdf',
        title: 'Patient information leaflet',
        lang: 'en',
      },
      {
        type: 'epil',
        href: 'https://riverstone.example/leaflets/napacet-500-bn.pdf',
        title: 'রোগীর জন্য তথ্যপত্র',
        lang: 'bn',
      },
      {
        type: 'smpc',
        href: 'https://riverstone.example/smpc/napacet-500.pdf',
        title: 'Summary of product characteristics',
        lang: 'en',
      },
    ],
    passport: {
      packaging: [
        { material: 'Folding carton (paperboard)', weightGrams: 14, recyclable: true, recycledShare: 60 },
        { material: 'PVC / aluminium blister strips', weightGrams: 22, recyclable: false },
        { material: 'Paper leaflet', weightGrams: 3, recyclable: true },
      ],
      recycling: {
        instructions:
          'Take unused or expired tablets back to a pharmacy: do not flush them or put them in household waste. ' +
          'Put the empty carton and leaflet in paper recycling.',
      },
    },
  });
  const amoxiriv = await products.create(riverstone, {
    gtin: completeGtin('020000100002'),
    name: 'Amoxiriv 250 mg Capsules',
    category: 'pharmaceutical',
    description: 'Amoxicillin 250 mg capsules. Box of 3 blister strips × 10 capsules.',
    attributes: {
      genericName: 'Amoxicillin trihydrate',
      strength: '250 mg',
      dosageForm: 'Hard capsule',
      packSize: '3 × 10',
      registrationNo: 'DEMO-0452-2026',
      storage: 'Store below 25 °C',
      storageMaxC: 25,
      prescriptionOnly: true,
    },
  });
  const tee = await products.create(greenloom, {
    gtin: completeGtin('020000200001'),
    name: 'Organic Cotton Crew T-Shirt, Indigo',
    category: 'garment',
    description: 'Unisex crew-neck T-shirt in 180 gsm organic cotton jersey. Made for export.',
    attributes: {
      fibreComposition: '96% organic cotton, 4% recycled polyester (thread and label)',
      fabricWeightGsm: 180,
      countryOfManufacture: 'BD',
      factory: 'Greenloom Unit 1, Ashulia',
      certification: 'Organic content standard (demo certificate OCS-DEMO-2291)',
      carbonFootprintKgCO2e: 2.1,
      waterUseLitres: 1850,
      careInstructions: 'Wash at 30 °C, do not tumble dry',
    },
    passport: {
      materials: [
        { name: 'Organic cotton', share: 96, renewable: true, origin: 'IN', certification: 'OCS' },
        { name: 'Recycled polyester (thread, label)', share: 4, recycledShare: 100, certification: 'GRS' },
      ],
      substances: [],
      packaging: [
        { material: 'Recycled paper hang tag', weightGrams: 4, recyclable: true, recycledShare: 100 },
        { material: 'Recycled LDPE polybag', weightGrams: 9, recyclable: true, recycledShare: 80 },
      ],
      repair: {
        score: 8,
        warrantyMonths: 24,
        sparePartsYears: 5,
        serviceUrl: 'https://greenloom.example/repair',
        guideUrl: 'https://greenloom.example/care/crew-tee',
        instructions:
          'Seams and hems are repaired free for two years at partner workshops. Spare thread in the colour of ' +
          'the shirt is sewn into the side seam.',
      },
      recycling: {
        recyclableShare: 96,
        instructions:
          'Cut off the label, then drop the shirt in a store take-back bin or a textile container. It is ' +
          'single-fibre cotton and goes back into new yarn.',
        takeBackUrl: 'https://greenloom.example/take-back',
      },
    },
    links: [
      {
        type: 'sustainabilityInfo',
        href: 'https://greenloom.example/passport/crew-tee-indigo',
        title: 'Impact report and take-back programme',
      },
      {
        type: 'certificationInfo',
        href: 'https://greenloom.example/certificates/ocs-demo-2291',
        title: 'Organic content certificate',
      },
    ],
  });
  const doi = await products.create(harvest, {
    gtin: completeGtin('020000300001'),
    name: 'Bogura Mishti Doi 500 g',
    category: 'food',
    description: 'Traditional sweet yoghurt set in a clay pot.',
    attributes: {
      ingredients: 'Pasteurised whole milk, sugar, live cultures',
      allergens: 'Milk',
      netWeight: '500 g',
      origin: 'Bogura, Bangladesh',
      halal: true,
      storage: 'Keep refrigerated at 2–8 °C',
      storageMinC: 2,
      storageMaxC: 8,
    },
    links: [
      {
        type: 'nutritionalInfo',
        href: 'https://harvestvalley.example/mishti-doi/nutrition',
        title: 'Nutrition facts per 100 g',
      },
    ],
    passport: {
      packaging: [
        { material: 'Fired clay pot', weightGrams: 210, recyclable: false },
        { material: 'Paper lid', weightGrams: 3, recyclable: true },
      ],
      recycling: {
        instructions:
          'Rinse the clay pot and reuse it for plants or storage. The paper lid goes in paper recycling.',
      },
    },
  });

  // ---------------------------------------------------------------- Napacet: a healthy chain (and later a clone attack)

  const npc = await lots.create(riverstone, {
    productId: napacet.id,
    lot: 'NPC-2611A',
    quantity: 24,
    manufacturedOn: isoDay(daysAgo(34)),
    expiresOn: '2028-10-31',
    facility: PLACES.gazipur.name,
    originCountry: 'BD',
    targetMarket: 'BD',
    attributes: { certificateOfAnalysis: 'COA-NPC-2611A', releasedBy: 'Quality assurance, Plant 2' },
    location: { lat: PLACES.gazipur.lat, lng: PLACES.gazipur.lng },
    occurredAt: daysAgo(34).toISOString(),
  });
  await record(riverstone, npc.id, {
    type: 'shipped',
    recipientOrgId: delta.orgId,
    at: daysAgo(32),
    location: PLACES.gazipur,
    data: { vehicle: 'Dhaka Metro-Ta 11-2034', temperatureC: 24 },
  });
  await record(delta, npc.id, {
    type: 'received',
    at: daysAgo(31),
    location: PLACES.tejgaon,
    data: { temperatureC: 23, condition: 'Seals intact' },
  });
  await record(delta, npc.id, {
    type: 'stored',
    at: daysAgo(31, 11),
    location: PLACES.tejgaon,
    data: { bay: 'B-14' },
  });
  await record(regulator, npc.id, {
    type: 'inspected',
    at: daysAgo(29),
    location: PLACES.tejgaon,
    data: { result: 'pass', note: 'Routine market-surveillance sample', temperatureC: 22 },
  });
  await record(delta, npc.id, {
    type: 'shipped',
    recipientOrgId: citycare.orgId,
    serials: serialRange(1, 12),
    at: daysAgo(20),
    location: PLACES.tejgaon,
    data: { invoice: 'INV-DPD-77810' },
  });
  await record(citycare, npc.id, {
    type: 'received',
    at: daysAgo(19),
    location: PLACES.dhanmondi,
    data: { temperatureC: 25 },
  });
  for (const [serial, day] of [
    ['SN000001', 15],
    ['SN000002', 13],
    ['SN000003', 12],
    ['SN000004', 6],
    ['SN000005', 2],
  ] as const) {
    await record(citycare, npc.id, {
      type: 'sold',
      serials: [serial],
      at: daysAgo(day, 17),
      location: PLACES.dhanmondi,
    });
  }

  // ---------------------------------------------------------------- Amoxiriv: recalled after it reached the pharmacy

  const amx = await lots.create(riverstone, {
    productId: amoxiriv.id,
    lot: 'AMX-2610R',
    quantity: 12,
    manufacturedOn: isoDay(daysAgo(40)),
    expiresOn: '2027-09-30',
    facility: PLACES.gazipur.name,
    originCountry: 'BD',
    targetMarket: 'BD',
    location: { lat: PLACES.gazipur.lat, lng: PLACES.gazipur.lng },
    occurredAt: daysAgo(40).toISOString(),
  });
  await record(riverstone, amx.id, {
    type: 'shipped',
    recipientOrgId: delta.orgId,
    at: daysAgo(38),
    location: PLACES.gazipur,
    data: { temperatureC: 22 },
  });
  await record(delta, amx.id, {
    type: 'received',
    at: daysAgo(37),
    location: PLACES.tejgaon,
    data: { temperatureC: 23 },
  });
  await record(delta, amx.id, {
    type: 'shipped',
    recipientOrgId: citycare.orgId,
    serials: serialRange(1, 6),
    at: daysAgo(30),
    location: PLACES.tejgaon,
  });
  await record(citycare, amx.id, { type: 'received', at: daysAgo(29), location: PLACES.dhanmondi });
  await record(citycare, amx.id, {
    type: 'sold',
    serials: ['SN000001', 'SN000002'],
    at: daysAgo(25, 16),
    location: PLACES.dhanmondi,
  });

  // ---------------------------------------------------------------- Greenloom: garment export to Germany

  const glt = await lots.create(greenloom, {
    productId: tee.id,
    lot: 'GLT-26-IND',
    quantity: 16,
    manufacturedOn: isoDay(daysAgo(28)),
    facility: PLACES.ashulia.name,
    originCountry: 'BD',
    targetMarket: 'DE',
    serialPrefix: 'GL',
    attributes: { purchaseOrder: 'PO-NORDIC-4471', sizeRun: 'S–XXL', dyeLot: 'IND-0907' },
    location: { lat: PLACES.ashulia.lat, lng: PLACES.ashulia.lng },
    occurredAt: daysAgo(28).toISOString(),
  });
  await record(greenloom, glt.id, {
    type: 'inspected',
    at: daysAgo(27),
    location: PLACES.ashulia,
    data: { result: 'pass', note: 'Pre-shipment inspection, AQL 2.5' },
  });
  await record(greenloom, glt.id, {
    type: 'shipped',
    recipientOrgId: swift.orgId,
    at: daysAgo(26),
    location: PLACES.ashulia,
    data: { cartons: 2, exportPermit: 'EXP-DEMO-2026-1187' },
  });
  await record(swift, glt.id, { type: 'received', at: daysAgo(25), location: PLACES.chattogramPort });
  await record(swift, glt.id, {
    type: 'shipped',
    recipientOrgId: nordic.orgId,
    at: daysAgo(24),
    location: PLACES.chattogramPort,
    data: { vessel: 'MV Demo Trader', container: 'MSKU 123456-7', billOfLading: 'BL-DEMO-0042' },
  });
  await record(nordic, glt.id, {
    type: 'received',
    at: daysAgo(3),
    location: PLACES.hamburg,
    data: { customsEntry: 'DE-DEMO-88172' },
  });
  await record(nordic, glt.id, {
    type: 'sold',
    serials: serialRange(1, 4, 'GL'),
    at: daysAgo(2, 14),
    location: PLACES.berlin,
  });

  // ---------------------------------------------------------------- Mishti doi: a cold-chain failure in transit

  const hvd = await lots.create(harvest, {
    productId: doi.id,
    lot: 'HVD-DOI-1204',
    quantity: 20,
    manufacturedOn: isoDay(daysAgo(6)),
    expiresOn: isoDay(new Date(Date.now() + 8 * DAY)),
    facility: PLACES.bogura.name,
    originCountry: 'BD',
    targetMarket: 'BD',
    location: { lat: PLACES.bogura.lat, lng: PLACES.bogura.lng },
    occurredAt: daysAgo(6, 6).toISOString(),
  });
  await record(harvest, hvd.id, {
    type: 'shipped',
    recipientOrgId: freshmart.orgId,
    at: daysAgo(5, 22),
    location: PLACES.bogura,
    data: { temperatureC: 4, vehicle: 'Reefer truck Bogura-U 14-0021' },
  });
  await record(freshmart, hvd.id, {
    type: 'received',
    at: daysAgo(4, 7),
    location: PLACES.gulshan,
    data: { temperatureC: 12.5, note: 'Reefer unit failed en route; accepted pending review' },
  });
  await record(freshmart, hvd.id, {
    type: 'sold',
    serials: serialRange(1, 3),
    at: daysAgo(3, 18),
    location: PLACES.gulshan,
  });

  // ---------------------------------------------------------------- a case of Napacet on its way to the pharmacy

  // Delta packs the rest of its Napacet stock into a case (an SSCC from its GS1 Company Prefix)
  // and ships it; CityCare receives the case, and every unit in it, in one step.
  const restock = await containers.pack(delta, {
    kind: 'case',
    label: 'CityCare restock',
    contents: [{ lotId: npc.id, serials: serialRange(13, 24) }],
    location: PLACES.tejgaon,
    occurredAt: daysAgo(1, 9).toISOString(),
  });
  await containers.ship(delta, restock.id, {
    recipientOrgId: citycare.orgId,
    location: PLACES.tejgaon,
    occurredAt: daysAgo(1, 11).toISOString(),
    data: { invoice: 'INV-DPD-78102' },
  });

  await anchors.anchorPending();

  // The recall comes after the first anchor, so the dashboard shows an event waiting to be anchored.
  await lots.recall(riverstone, amx.id, {
    reason: 'Out-of-specification dissolution results in stability testing (demo).',
    severity: 'medium',
    action: 'Stop taking these capsules and return them to the pharmacy for a free replacement.',
  });

  // ---------------------------------------------------------------- consumer scans

  async function item(lotId: string, serial: string) {
    const { rows } = await db.query<{ id: string; signature: string }>(
      'SELECT id, signature FROM items WHERE batch_id = $1 AND serial = $2',
      [lotId, serial],
    );
    if (!rows[0]) throw new Error(`Demo item ${serial} not found`);
    return rows[0];
  }

  async function scan(
    product: { gtin: string },
    lot: { id: string; lot: string },
    serial: string,
    deviceId: string,
    at: Date,
    spot: ScanSpot,
    extra: { pin?: string; signature?: string | null } = {},
  ) {
    const signature =
      extra.signature === undefined ? (await item(lot.id, serial)).signature : (extra.signature ?? undefined);
    await verification.verify(
      { gtin: product.gtin, lot: lot.lot, serial, signature, pin: extra.pin, deviceId, ...spot },
      { at, userAgent: 'AuthenTrace demo seed' },
    );
  }

  // Genuine customers.
  await scan(napacet, npc, 'SN000001', 'demo-device-0001', daysAgo(14, 20), SCAN_SPOTS.dhaka, {
    pin: vault.itemPin((await item(npc.id, 'SN000001')).id),
  });
  await scan(napacet, npc, 'SN000002', 'demo-device-0002', daysAgo(10, 19), SCAN_SPOTS.dhaka);
  await scan(napacet, npc, 'SN000002', 'demo-device-0002', daysAgo(9, 8), SCAN_SPOTS.dhaka);
  await scan(tee, glt, 'GL000001', 'demo-device-0101', daysAgo(1, 18), SCAN_SPOTS.berlin);
  await scan(tee, glt, 'GL000002', 'demo-device-0102', daysAgo(1, 19), SCAN_SPOTS.berlin);
  await scan(doi, hvd, 'SN000001', 'demo-device-0201', daysAgo(3, 19), SCAN_SPOTS.dhaka);
  await scan(amoxiriv, amx, 'SN000001', 'demo-device-0301', daysAgo(0, 7), SCAN_SPOTS.dhaka);

  // A genuine Napacet code copied onto counterfeit packs: many devices, a border crossing that
  // would need a plane, and finally a second claim of the one-time PIN.
  const clonePin = vault.itemPin((await item(npc.id, 'SN000003')).id);
  await scan(napacet, npc, 'SN000003', 'demo-device-c001', daysAgo(11, 20), SCAN_SPOTS.dhaka, {
    pin: clonePin,
  });
  await scan(napacet, npc, 'SN000003', 'demo-device-c002', daysAgo(8, 12), SCAN_SPOTS.dhaka);
  await scan(napacet, npc, 'SN000003', 'demo-device-c003', daysAgo(6, 15), SCAN_SPOTS.chattogram);
  await scan(napacet, npc, 'SN000003', 'demo-device-c004', daysAgo(5, 10), SCAN_SPOTS.sylhet);
  await scan(napacet, npc, 'SN000003', 'demo-device-c005', daysAgo(4, 9), SCAN_SPOTS.kolkata);
  // Kolkata to Dhaka (about 245 km) in ten minutes.
  const tenMinutesLater = new Date(daysAgo(4, 9).getTime() + 10 * 60_000);
  await scan(napacet, npc, 'SN000003', 'demo-device-c006', tenMinutesLater, SCAN_SPOTS.dhaka, {
    pin: clonePin,
  });

  // A serial that was never issued, and a real serial carrying another unit's signature.
  await scan(napacet, npc, 'SN999999', 'demo-device-f001', daysAgo(3, 13), SCAN_SPOTS.dhaka, {
    signature: null,
  });
  await scan(napacet, npc, 'SN000004', 'demo-device-f002', daysAgo(2, 16), SCAN_SPOTS.chattogram, {
    signature: (await item(npc.id, 'SN000005')).signature,
  });

  // ---------------------------------------------------------------- after sale: owners, repairs, recycling

  // A Berlin customer registers the T-shirt they bought with its PIN, then sells it on second hand:
  // the buyer takes it over with the transfer code, and the PIN moves to the buyer's phone.
  const shirt = (serial: string) => ({ gtin: tee.gtin, lot: glt.lot, serial });
  const first = await ownership.register(shirt('GL000001'), {
    pin: vault.itemPin((await item(glt.id, 'GL000001')).id),
    deviceId: 'demo-device-0101',
  });
  const { transferCode } = await ownership.createTransfer(shirt('GL000001'), first.ownerKey);
  await ownership.accept(shirt('GL000001'), { transferCode, deviceId: 'demo-device-0103' });

  // Another owner has a seam repaired at ReLoop, which records the work on the shirt's record.
  await ownership.register(shirt('GL000002'), {
    pin: vault.itemPin((await item(glt.id, 'GL000002')).id),
    deviceId: 'demo-device-0102',
  });
  await record(reloop, glt.id, {
    type: 'repaired',
    serials: ['GL000002'],
    at: new Date(),
    location: PLACES.reloop,
    data: { work: 'Re-stitched the left shoulder seam', parts: 'Spare thread from the side seam' },
  });

  // A worn-out shirt goes into ReLoop's textile recycling: its code is retired for good.
  await record(reloop, glt.id, {
    type: 'recycled',
    serials: ['GL000004'],
    at: new Date(),
    location: PLACES.reloop,
    data: { stream: 'Cotton fibre-to-fibre recycling', bale: 'RL-BALE-0193' },
  });

  // Secure NFC tags (NTAG 424 DNA) sewn into the labels of the shirts still in the Berlin store.
  // Each tap of a real tag adds a fresh one-time code; here the seed taps one tag, and a copy
  // of that tap is replayed from another phone.
  const tagged = ['GL000005', 'GL000006', 'GL000007', 'GL000008'];
  await nfc.pair(
    greenloom,
    glt.id,
    tagged.map((serial, index) => ({ serial, uid: `04A15C${String(index + 1).padStart(2, '0')}7A2B80` })),
  );
  const tapUid = '04A15C017A2B80';
  const tapKeys = vault.nfcKeys(greenloom.orgId, tapUid);
  const tap = createSunMessage(tapKeys.metaReadKey, tapKeys.fileReadKey, tapUid, 7);
  const tapped = await item(glt.id, 'GL000005');
  for (const deviceId of ['demo-device-0104', 'demo-device-0105']) {
    await verification.verify(
      {
        gtin: tee.gtin,
        lot: glt.lot,
        serial: 'GL000005',
        signature: tapped.signature,
        deviceId,
        nfc: { picc: tap.piccData, cmac: tap.cmac },
        ...SCAN_SPOTS.berlin,
      },
      { at: deviceId.endsWith('4') ? daysAgo(0, 6) : daysAgo(0, 7), userAgent: 'AuthenTrace demo seed' },
    );
  }

  // Riverstone warns the public about the fake Napacet packs found in Kawran Bazar.
  await notices.create(riverstone, napacet.id, {
    kind: 'counterfeit_warning',
    title: 'Fake Napacet 500 mg packs found in Dhaka',
    body:
      'Counterfeit packs copying a genuine code have been sold around Kawran Bazar. Fakes have blurry print on ' +
      'the blister foil and a lighter box. Scan every pack and scratch off the PIN: a genuine pack accepts its PIN ' +
      'on one phone only. Report a suspect pack from the scan page.',
  });

  // ---------------------------------------------------------------- consumer reports

  // The last buyer of a cloned Napacet pack reports it; Riverstone's QA team picks it up.
  const fakePack = await reports.submit({
    gtin: napacet.gtin,
    lot: npc.lot,
    serial: 'SN000003',
    category: 'suspected_counterfeit',
    description:
      'The app said this PIN was already used. The print on the blister foil is blurry and the box is lighter than usual.',
    purchasePlace: 'Roadside pharmacy near Kawran Bazar, Dhaka',
    purchasedOn: isoDay(daysAgo(4)),
    contact: '+880 1700-000000 (demo)',
    lang: 'en',
    deviceId: 'demo-device-c006',
  });
  const { rows: fakePackRows } = await db.query<{ id: string }>(
    'SELECT id FROM reports WHERE reference = $1',
    [fakePack.reference],
  );
  await reports.update(riverstone, fakePackRows[0]!.id, {
    status: 'investigating',
    note: 'Matches the cloned code SN000003 in our alerts. Market inspection requested in Kawran Bazar.',
  });
  // A Bangla report about the yoghurt whose cold chain broke in transit.
  await reports.submit({
    gtin: doi.gtin,
    lot: hvd.lot,
    serial: 'SN000001',
    category: 'quality_defect',
    description: 'দইটা খুব টক আর গন্ধও ভালো না। কেনার দিনই খুলেছিলাম।',
    purchasePlace: 'FreshMart, Gulshan',
    purchasedOn: isoDay(daysAgo(3)),
    lang: 'bn',
    deviceId: 'demo-device-0201',
  });

  log.info(`Demo data loaded: ${DEMO_ACCOUNTS.length} accounts, password "${DEMO_PASSWORD}"`);
}
