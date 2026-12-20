import { describe, expect, it } from 'vitest';
import {
  cbvName,
  epcisBizStep,
  EVENT_TYPE_INFO,
  EVENT_TYPES,
  MAX_EPCIS_EVENTS,
  parseEpc,
  parseEpcisDocument,
  toEpcisDocument,
  ZERO_HASH,
  type EventPayload,
} from '../src/index.js';

const GTIN = '09506000134352';
const ORG = '7b0f2c1e-3f43-4f0b-9c38-0d0f5f1a2b3c';
const unit = (serial: string, lot?: string) =>
  `https://id.gs1.org/01/${GTIN}${lot ? `/10/${lot}` : ''}/21/${serial}`;

const base = {
  type: 'ObjectEvent',
  eventID: 'urn:uuid:1',
  eventTime: '2026-12-01T08:00:00+06:00',
  eventTimeZoneOffset: '+06:00',
  action: 'OBSERVE',
  bizStep: 'receiving',
  epcList: [unit('SN1')],
};
const parse = (...events: unknown[]) =>
  parseEpcisDocument({ type: 'EPCISDocument', schemaVersion: '2.0', epcisBody: { eventList: events } });
const one = (event: object) => {
  const { events, problems } = parse({ ...base, ...event });
  expect(problems).toEqual([]);
  return events[0]!;
};
const problem = (event: object) => parse({ ...base, ...event }).problems[0]?.message;

describe('EPCs', () => {
  it('reads units and cases from Digital Links and URNs', () => {
    expect(parseEpc(unit('SN1', 'L-1'))).toEqual({ kind: 'unit', gtin: GTIN, serial: 'SN1', lot: 'L-1' });
    expect(parseEpc(`https://brand.example/x/01/${GTIN}/21/A%2FB?s=1`)).toEqual({
      kind: 'unit',
      gtin: GTIN,
      serial: 'A/B',
      lot: null,
    });
    // GS1 Tag Data Standard example: GTIN 80614141123458 is prefix 0614141, indicator 8, item 12345.
    expect(parseEpc('urn:epc:id:sgtin:0614141.812345.6789')).toEqual({
      kind: 'unit',
      gtin: '80614141123458',
      serial: '6789',
      lot: null,
    });
    const sscc = { kind: 'container', sscc: '106141412345678908' };
    expect(parseEpc('urn:epc:id:sscc:0614141.1234567890')).toEqual(sscc);
    expect(parseEpc('https://id.gs1.org/00/106141412345678908')).toEqual(sscc);
  });

  it('refuses what names no single unit', () => {
    for (const epc of [
      `https://id.gs1.org/01/${GTIN}`,
      `https://id.gs1.org/01/09506000134353/21/SN1`, // wrong check digit
      'https://id.gs1.org/00/106141412345678907',
      'urn:epc:id:sgtin:0614141.812345',
      'urn:epc:id:sgtin:0614141.812345.%E0%A4%A',
      'urn:epc:id:sscc:0614141.123',
      'SN1',
      '',
      42,
      null,
    ]) {
      expect(parseEpc(epc)).toBeNull();
    }
  });
});

describe('EPCIS documents', () => {
  it('understands every way to write a CBV term', () => {
    for (const bizStep of [
      'shipping',
      'urn:epcglobal:cbv:bizstep:shipping',
      'https://ref.gs1.org/cbv/BizStep-shipping',
      'cbv:BizStep-shipping',
    ]) {
      expect(cbvName(bizStep)).toBe('shipping');
    }
  });

  it('maps the business steps of the platform’s own export back to the same events', () => {
    const recordable = EVENT_TYPES.filter((type) => EVENT_TYPE_INFO[type].recordable);
    const payload = (type: (typeof EVENT_TYPES)[number]): EventPayload => ({
      v: 1,
      gtin: GTIN,
      lot: 'L-1',
      type,
      actor: { id: ORG, name: 'A', publicKey: '0xabc' },
      recipient: type === 'shipped' ? { id: ORG, name: 'B' } : null,
      occurredAt: '2026-12-01T02:00:00.000Z',
      location: { name: 'Dock', country: 'BD' },
      data: { temperatureC: 8, temperatureMinC: 2 },
      serials: ['SN1'],
      prevHash: ZERO_HASH,
    });
    const exported = toEpcisDocument(
      recordable.map((type, n) => ({ id: String(n), payload: payload(type), hash: '0x1', signature: '0x2' })),
      '2026-12-05T10:00:00.000Z',
    );
    const { events, problems } = parseEpcisDocument(JSON.parse(JSON.stringify(exported)));
    expect(problems).toEqual([]);
    expect(events.map((event) => event.type)).toEqual(recordable);
    expect(events[0]).toMatchObject({
      occurredAt: '2026-12-01T02:00:00.000Z',
      units: [{ gtin: GTIN, serial: 'SN1', lot: null }],
      location: { name: 'Dock', country: 'BD' },
      data: { temperatureC: 8, temperatureMinC: 2 },
    });
    expect(epcisBizStep('shipment_cancelled')).toBe('void_shipping');
  });

  it('reads receiver, paperwork, temperatures and inspection results', () => {
    const shipped = one({
      bizStep: 'shipping',
      epcList: [unit('SN1'), unit('SN1'), 'urn:epc:id:sscc:0614141.1234567890'],
      destinationList: [
        { type: 'owning_party', destination: `urn:authentrace:org:${ORG}` },
        { type: 'location', destination: 'urn:epc:id:sgln:0614141.00888.0' },
      ],
      bizTransactionList: [
        { type: 'po', bizTransaction: 'urn:epcglobal:cbv:bt:0614141073467:1152' },
        { type: 'urn:epcglobal:cbv:btt:desadv', bizTransaction: 'ASN-7' },
        { bizTransaction: 'ERP-1' },
      ],
      sensorElementList: [
        { sensorReport: [{ type: 'gs1:Temperature', minValue: 35.6, maxValue: 46.4, uom: 'FAH' }] },
        { sensorReport: [{ type: 'gs1:RelativeHumidity', value: 60, uom: 'A93' }] },
      ],
      readPoint: { id: 'urn:epc:id:sgln:0614141.00777.0' },
    });
    expect(shipped).toMatchObject({
      type: 'shipped',
      recipientOrgId: ORG,
      containers: ['106141412345678908'],
    });
    expect(shipped.units).toHaveLength(1);
    expect(shipped.data).toEqual({
      purchaseOrder: '1152',
      asn: 'ASN-7',
      reference: 'ERP-1',
      temperatureC: 8,
      temperatureMinC: 2,
      readPoint: 'urn:epc:id:sgln:0614141.00777.0',
    });
    expect(one({ bizStep: 'inspecting', disposition: 'damaged' }).data).toEqual({ result: 'fail' });
    expect(one({ bizStep: 'inspecting', disposition: 'conformant' }).data).toEqual({ result: 'pass' });
    expect(one({ bizStep: 'receiving', disposition: 'returned' }).type).toBe('returned');
  });

  it('explains what it cannot record', () => {
    expect(problem({ bizStep: 'commissioning', action: 'ADD' })).toMatch(/POST \/v1\/lots/);
    expect(problem({ type: 'AggregationEvent', bizStep: 'packing' })).toMatch(/POST \/v1\/containers/);
    expect(problem({ type: 'TransformationEvent', bizStep: undefined })).toMatch(/Only ObjectEvents/);
    expect(problem({ bizStep: 'cycle_counting' })).toMatch(/must be one of shipping/);
    expect(problem({ bizStep: undefined })).toMatch(/bizStep is missing/);
    expect(problem({ eventTime: '2026-12-01' })).toMatch(/eventTime/);
    expect(problem({ eventTime: '2026-12-01T08:00:00' })).toMatch(/with a zone/);
    expect(problem({ epcList: [] })).toMatch(/names no units/);
    expect(problem({ epcList: ['SN1'] })).toMatch(/"SN1" is not a unit/);
    expect(problem({ quantityList: [{ epcClass: 'x', quantity: 4 }] })).toMatch(/quantityList/);
    expect(problem({ errorDeclaration: { declarationTime: 'x' } })).toMatch(/append-only/);
    expect(problem({ bizStep: 'shipping' })).toMatch(/destinationList/);
    expect(problem({ bizStep: 'storing', epcList: ['urn:epc:id:sscc:0614141.1234567890'] })).toMatch(
      /list its units/,
    );
    expect(problem({ 'authentrace:location': { name: 'Dock', country: 'Bangladesh' } })).toMatch(
      /two-letter/,
    );
    expect(problem({ sensorElementList: [{ sensorReport: [{ type: 'Temperature', value: 4 }] }] })).toMatch(
      /"uom"/,
    );
    expect(parse(base, base).problems).toEqual([
      { index: 1, eventId: 'urn:uuid:1', message: expect.stringMatching(/same eventID/) },
    ]);
    expect(parse('nonsense', null, 5).problems).toHaveLength(3);
  });

  it('refuses other documents, empty ones and oversized ones', () => {
    for (const document of [null, [], 'x', {}, { type: 'EPCISQueryDocument' }, { type: 'EPCISDocument' }]) {
      expect(parseEpcisDocument(document).problems).toHaveLength(1);
    }
    expect(parse().problems[0]!.message).toMatch(/no events/);
    const many = Array.from({ length: MAX_EPCIS_EVENTS + 1 }, (_, n) => ({ ...base, eventID: String(n) }));
    expect(parse(...many).problems[0]!.message).toMatch(/at most 500/);
  });
});
