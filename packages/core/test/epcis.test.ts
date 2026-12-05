import { describe, expect, it } from 'vitest';
import { toEpcisDocument, ZERO_HASH, type EventPayload } from '../src/index.js';

const base: EventPayload = {
  v: 1,
  gtin: '09506000134352',
  lot: 'LOT-1',
  type: 'commissioned',
  actor: { id: 'org-1', name: 'Maker', publicKey: '0xabc' },
  recipient: null,
  occurredAt: '2026-11-01T08:00:00.000Z',
  location: { name: 'Plant 1', country: 'BD', lat: 23.81, lng: 90.41 },
  data: { expiresOn: '2028-10-31' },
  serials: ['SN1', 'SN/2'],
  prevHash: ZERO_HASH,
};

describe('EPCIS 2.0 export', () => {
  const document = toEpcisDocument(
    [
      { id: 'e1', payload: base, hash: '0x01', signature: '0xs1' },
      {
        id: 'e2',
        payload: {
          ...base,
          type: 'shipped',
          recipient: { id: 'org-2', name: 'Distributor' },
          data: { temperatureC: 6.5 },
          prevHash: '0x01',
        },
        hash: '0x02',
        signature: '0xs2',
      },
    ],
    '2026-12-05T10:00:00.000Z',
  );
  const [commissioning, shipping] = (document.epcisBody as { eventList: Record<string, unknown>[] })
    .eventList;

  it('wraps events in an EPCIS 2.0 document', () => {
    expect(document).toMatchObject({ type: 'EPCISDocument', schemaVersion: '2.0' });
    expect((document['@context'] as unknown[])[0]).toBe(
      'https://ref.gs1.org/standards/epcis/epcis-context.jsonld',
    );
  });

  it('maps commissioning with lot master data and Digital Link EPCs', () => {
    expect(commissioning).toMatchObject({
      type: 'ObjectEvent',
      eventID: 'urn:uuid:e1',
      action: 'ADD',
      bizStep: 'commissioning',
      disposition: 'active',
      readPoint: { id: 'geo:23.81,90.41' },
      ilmd: { 'cbvmda:lotNumber': 'LOT-1', 'cbvmda:itemExpirationDate': '2028-10-31' },
      epcList: [
        'https://id.gs1.org/01/09506000134352/21/SN1',
        'https://id.gs1.org/01/09506000134352/21/SN%2F2',
      ],
    });
  });

  it('maps shipping with parties, sensor data and integrity extensions', () => {
    expect(shipping).toMatchObject({
      action: 'OBSERVE',
      bizStep: 'shipping',
      disposition: 'in_transit',
      sourceList: [{ type: 'owning_party', source: 'urn:authentrace:org:org-1' }],
      destinationList: [{ type: 'owning_party', destination: 'urn:authentrace:org:org-2' }],
      sensorElementList: [{ sensorReport: [{ type: 'gs1:Temperature', value: 6.5, uom: 'CEL' }] }],
      'authentrace:eventHash': '0x02',
      'authentrace:prevHash': '0x01',
      'authentrace:signature': '0xs2',
    });
  });
});
