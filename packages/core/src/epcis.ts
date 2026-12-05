import type { EventPayload, EventType } from './events.js';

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
};

export const EPCIS_CONTEXT = [
  'https://ref.gs1.org/standards/epcis/epcis-context.jsonld',
  { authentrace: 'urn:authentrace:epcis:' },
] as const;

const orgUri = (id: string) => `urn:authentrace:org:${id}`;

export function sgtinDigitalLink(gtin: string, serial: string): string {
  return `https://id.gs1.org/01/${gtin}/21/${encodeURIComponent(serial)}`;
}

export function toEpcisEvent(event: EpcisSourceEvent): Record<string, unknown> {
  const { payload } = event;
  const mapping = CBV_MAPPING[payload.type];
  const epcisEvent: Record<string, unknown> = {
    type: 'ObjectEvent',
    eventID: `urn:uuid:${event.id}`,
    eventTime: payload.occurredAt,
    eventTimeZoneOffset: '+00:00',
    epcList: payload.serials.map((serial) => sgtinDigitalLink(payload.gtin, serial)),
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
      { sensorReport: [{ type: 'gs1:Temperature', value: payload.data.temperatureC, uom: 'CEL' }] },
    ];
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
