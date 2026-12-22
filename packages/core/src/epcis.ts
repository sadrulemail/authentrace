import type { EventPayload, EventType } from './events.js';
import { ssccDigitalLink } from './gs1.js';

/**
 * GS1 EPCIS 2.0 (JSON-LD) export of a lot's ledger, so partners can load the same history into
 * their own ERP, WMS or track-and-trace system. Units are identified with GS1 Digital Link URIs
 * (`https://id.gs1.org/01/{gtin}/21/{serial}`), which EPCIS 2.0 accepts in place of URNs.
 *
 * The platform's own integrity data (event hash, previous hash, signature, signer key) travels in
 * `authentrace:` extension fields, so the export stays verifiable outside the platform.
 */

export interface EpcisSourceEvent {
  id: string;
  payload: EventPayload;
  hash: string;
  signature: string;
}

type Action = 'ADD' | 'OBSERVE' | 'DELETE';

const CBV_MAPPING: Record<EventType, { action: Action; bizStep: string; disposition?: string }> = {
  commissioned: { action: 'ADD', bizStep: 'commissioning', disposition: 'active' },
  shipped: { action: 'OBSERVE', bizStep: 'shipping', disposition: 'in_transit' },
  received: { action: 'OBSERVE', bizStep: 'receiving', disposition: 'in_progress' },
  stored: { action: 'OBSERVE', bizStep: 'storing', disposition: 'sellable_not_accessible' },
  inspected: { action: 'OBSERVE', bizStep: 'inspecting' },
  sold: { action: 'OBSERVE', bizStep: 'retail_selling', disposition: 'retail_sold' },
  decommissioned: { action: 'DELETE', bizStep: 'decommissioning', disposition: 'inactive' },
  recalled: { action: 'OBSERVE', bizStep: 'holding', disposition: 'recalled' },
  packed: { action: 'ADD', bizStep: 'packing', disposition: 'in_progress' },
  unpacked: { action: 'DELETE', bizStep: 'unpacking' },
  shipment_cancelled: { action: 'OBSERVE', bizStep: 'void_shipping', disposition: 'in_progress' },
  returned: { action: 'OBSERVE', bizStep: 'receiving', disposition: 'returned' },
  // CBV has no step for consumer ownership: these use the platform's own vocabulary.
  owner_registered: {
    action: 'OBSERVE',
    bizStep: 'authentrace:owner_registration',
    disposition: 'retail_sold',
  },
  ownership_transferred: {
    action: 'OBSERVE',
    bizStep: 'authentrace:ownership_transfer',
    disposition: 'retail_sold',
  },
  repaired: { action: 'OBSERVE', bizStep: 'repairing', disposition: 'active' },
  recycled: { action: 'DELETE', bizStep: 'destroying', disposition: 'destroyed' },
};

/** Packing and unpacking: an AggregationEvent between a case or pallet (SSCC) and its units. */
const AGGREGATIONS: readonly EventType[] = ['packed', 'unpacked'];

export const EPCIS_CONTEXT = [
  'https://ref.gs1.org/standards/epcis/epcis-context.jsonld',
  { authentrace: 'urn:authentrace:epcis:' },
] as const;

const orgUri = (id: string) => `urn:authentrace:org:${id}`;

/** The CBV business step an event type is exported with. */
export const epcisBizStep = (type: EventType): string => CBV_MAPPING[type].bizStep;

export function sgtinDigitalLink(gtin: string, serial: string): string {
  return `https://id.gs1.org/01/${gtin}/21/${encodeURIComponent(serial)}`;
}

export function toEpcisEvent(event: EpcisSourceEvent): Record<string, unknown> {
  const { payload } = event;
  const mapping = CBV_MAPPING[payload.type];
  const units = payload.serials.map((serial) => sgtinDigitalLink(payload.gtin, serial));
  const sscc = typeof payload.data.sscc === 'string' ? payload.data.sscc : null;
  const aggregation = AGGREGATIONS.includes(payload.type) && sscc !== null;
  const epcisEvent: Record<string, unknown> = {
    type: aggregation ? 'AggregationEvent' : 'ObjectEvent',
    eventID: `urn:uuid:${event.id}`,
    eventTime: payload.occurredAt,
    eventTimeZoneOffset: '+00:00',
    ...(aggregation ? { parentID: ssccDigitalLink(sscc), childEPCs: units } : { epcList: units }),
    action: mapping.action,
    bizStep: mapping.bizStep,
  };
  if (mapping.disposition) epcisEvent.disposition = mapping.disposition;

  const { location } = payload;
  if (location && typeof location.lat === 'number' && typeof location.lng === 'number') {
    epcisEvent.readPoint = { id: `geo:${location.lat},${location.lng}` };
  }
  epcisEvent.sourceList = [{ type: 'owning_party', source: orgUri(payload.actor.id) }];
  if (payload.recipient) {
    epcisEvent.destinationList = [{ type: 'owning_party', destination: orgUri(payload.recipient.id) }];
  }
  if (payload.type === 'commissioned') {
    const ilmd: Record<string, unknown> = { 'cbvmda:lotNumber': payload.lot };
    if (typeof payload.data.expiresOn === 'string')
      ilmd['cbvmda:itemExpirationDate'] = payload.data.expiresOn;
    epcisEvent.ilmd = ilmd;
  }
  if (typeof payload.data.temperatureC === 'number') {
    epcisEvent.sensorElementList = [
      {
        sensorReport: [
          { type: 'gs1:Temperature', value: payload.data.temperatureC, uom: 'CEL' },
          // Captured from several readings: the lowest as well.
          ...(typeof payload.data.temperatureMinC === 'number'
            ? [{ type: 'gs1:Temperature', value: payload.data.temperatureMinC, uom: 'CEL' }]
            : []),
        ],
      },
    ];
  }
  if (sscc && !aggregation) epcisEvent['authentrace:sscc'] = sscc;
  if (payload.type === 'recycled') epcisEvent['authentrace:endOfLife'] = 'recycled';
  // What a repair consisted of: CBV has no field for it.
  if (payload.type === 'repaired' && typeof payload.data.work === 'string') {
    epcisEvent['authentrace:work'] = payload.data.work;
  }
  if (location) epcisEvent['authentrace:location'] = location;
  epcisEvent['authentrace:eventHash'] = event.hash;
  epcisEvent['authentrace:prevHash'] = payload.prevHash;
  epcisEvent['authentrace:signature'] = event.signature;
  epcisEvent['authentrace:signerPublicKey'] = payload.actor.publicKey;
  return epcisEvent;
}

export function toEpcisDocument(
  events: readonly EpcisSourceEvent[],
  createdAt: string,
): Record<string, unknown> {
  return {
    '@context': EPCIS_CONTEXT,
    type: 'EPCISDocument',
    schemaVersion: '2.0',
    creationDate: createdAt,
    epcisBody: { eventList: events.map(toEpcisEvent) },
  };
}

/** Events as the answer to an EPCIS 2.0 query. */
export function toEpcisQueryDocument(
  events: readonly EpcisSourceEvent[],
  createdAt: string,
): Record<string, unknown> {
  return {
    '@context': EPCIS_CONTEXT,
    type: 'EPCISQueryDocument',
    schemaVersion: '2.0',
    creationDate: createdAt,
    epcisBody: {
      queryResults: {
        queryName: 'SimpleEventQuery',
        resultsBody: { eventList: events.map(toEpcisEvent) },
      },
    },
  };
}
