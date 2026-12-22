import type { EventLocation, EventType } from './events.js';
import type { JsonObject } from './canonical.js';
import { buildSscc, completeGtin, isValidSscc, parseProductCode } from './gs1.js';

/**
 * Reads GS1 EPCIS 2.0 (JSON-LD) documents from partners' own systems: which platform event each
 * ObjectEvent stands for, its units and cases, and where, when and to whom. Nothing is guessed:
 * an event that cannot be recorded faithfully is reported as a problem, with the way to fix it.
 */

export type EpcisItem =
  { kind: 'unit'; gtin: string; serial: string; lot: string | null } | { kind: 'container'; sscc: string };

export interface EpcisCapture {
  /** Position in the document, from 0. */
  index: number;
  eventId: string | null;
  type: EventType;
  occurredAt: string;
  units: Array<{ gtin: string; serial: string; lot: string | null }>;
  /** Cases and pallets, by SSCC. */
  containers: string[];
  recipientOrgId: string | null;
  location: EventLocation | null;
  data: JsonObject;
}

export interface EpcisProblem {
  /** Position of the event in the document, from 0; null when the document itself is the problem. */
  index: number | null;
  eventId: string | null;
  message: string;
}

export const MAX_EPCIS_EVENTS = 500;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** `shipping` from the bare word, `urn:epcglobal:cbv:bizstep:shipping` or `https://ref.gs1.org/cbv/BizStep-shipping`. */
export function cbvName(value: unknown): string | null {
  const name = text(value)?.split(/[:/#]/).pop();
  return name ? name.replace(/^(BizStep|Disp|BTT|SDT)-/i, '').toLowerCase() : null;
}

/**
 * A unit or a case from its EPC: a GS1 Digital Link URI (`https://…/01/{gtin}/21/{serial}`, with or
 * without `/10/{lot}`, or `https://…/00/{sscc}`) or an EPC URN (`urn:epc:id:sgtin:…`, `urn:epc:id:sscc:…`).
 */
export function parseEpc(value: unknown): EpcisItem | null {
  const uri = text(value);
  if (!uri) return null;
  const urn = /^urn:epc:id:(sgtin|sscc):(\d{6,12})\.(\d+)(?:\.(.+))?$/.exec(uri);
  if (urn) {
    const [, scheme, prefix = '', reference = '', serial] = urn;
    try {
      if (scheme === 'sscc') {
        if (serial !== undefined || prefix.length + reference.length !== 17) return null;
        return {
          kind: 'container',
          sscc: buildSscc(Number(reference[0]), prefix, BigInt(reference.slice(1))),
        };
      }
      // The first digit of the item reference is the GTIN-14 indicator.
      if (!serial || prefix.length + reference.length !== 13) return null;
      return {
        kind: 'unit',
        gtin: completeGtin(`${reference[0]}${prefix}${reference.slice(1)}`),
        serial: decodeURIComponent(serial),
        lot: null,
      };
    } catch {
      return null;
    }
  }
  if (!/^https?:\/\//i.test(uri)) return null;
  const sscc = /\/00\/(\d{18})(?:[/?#]|$)/.exec(uri)?.[1];
  if (sscc) return isValidSscc(sscc) ? { kind: 'container', sscc } : null;
  const code = parseProductCode(uri);
  return code?.serial ? { kind: 'unit', gtin: code.gtin, serial: code.serial, lot: code.lot ?? null } : null;
}

const TYPE_OF_BIZ_STEP: Record<string, EventType> = {
  shipping: 'shipped',
  departing: 'shipped',
  receiving: 'received',
  arriving: 'received',
  accepting: 'received',
  storing: 'stored',
  stocking: 'stored',
  inspecting: 'inspected',
  retail_selling: 'sold',
  decommissioning: 'decommissioned',
  destroying: 'decommissioned',
  void_shipping: 'shipment_cancelled',
  repairing: 'repaired',
};

const REFUSED_STEPS: Record<string, string> = {
  commissioning:
    'Units are created on the platform, which signs their codes: create the lot there (POST /v1/lots).',
  packing: 'Cases are packed on the platform, which gives them their SSCC (POST /v1/containers).',
  unpacking: 'Unpack a case on the platform (POST /v1/containers/{id}/unpack).',
  holding: 'Recall a lot on the platform (POST /v1/lots/{id}/recall).',
};

const CONTAINER_TYPES: readonly EventType[] = ['shipped', 'received', 'shipment_cancelled'];

/** Business transaction types (CBV `BTT`), and the data field each goes into. */
const REFERENCE_FIELD: Record<string, string> = {
  po: 'purchaseOrder',
  desadv: 'asn',
  bol: 'billOfLading',
  inv: 'invoice',
};

const PASSED = ['conformant', 'sellable_accessible', 'sellable_not_accessible', 'active'];
const FAILED = ['non_conformant', 'damaged', 'non_sellable_other', 'expired', 'recalled', 'disposed'];

const ORG_URI = /^urn:authentrace:org:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

class Unreadable extends Error {}

function celsius(value: number, unit: string | null): number {
  const round = (degrees: number) => Math.round(degrees * 100) / 100;
  switch (unit?.toUpperCase()) {
    case 'CEL':
      return value;
    case 'FAH':
      return round(((value - 32) * 5) / 9);
    case 'KEL':
      return round(value - 273.15);
    default:
      throw new Unreadable('Give temperatures with a unit: "uom": "CEL", "FAH" or "KEL".');
  }
}

/** The highest reading, and the lowest one when they differ: either end can break a cold chain. */
function readTemperatures(event: Json): JsonObject {
  const readings = list(event.sensorElementList)
    .filter(isObject)
    .flatMap((element) => list(element.sensorReport))
    .filter(isObject)
    .filter((report) => cbvName(report.type) === 'temperature')
    .flatMap((report) =>
      [report.value, report.minValue, report.maxValue, report.meanValue]
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
        .map((value) => celsius(value, text(report.uom))),
    );
  if (readings.length === 0) return {};
  const highest = Math.max(...readings);
  const lowest = Math.min(...readings);
  return { temperatureC: highest, ...(lowest < highest ? { temperatureMinC: lowest } : {}) };
}

function readReferences(event: Json): JsonObject {
  const data: JsonObject = {};
  for (const entry of list(event.bizTransactionList).filter(isObject)) {
    const value = text(entry.bizTransaction)?.split(':').pop();
    if (!value) continue;
    const field = REFERENCE_FIELD[cbvName(entry.type) ?? ''] ?? 'reference';
    data[field] = data[field] === undefined ? value : `${String(data[field])}, ${value}`;
  }
  for (const value of Object.values(data)) {
    if (String(value).length > 1000) throw new Unreadable('A bizTransaction is longer than 1000 characters.');
  }
  return data;
}

function readLocation(event: Json): EventLocation | null {
  const given = event['authentrace:location'];
  if (given === undefined) return null;
  const problem =
    'authentrace:location needs a name (1-120 characters) and a two-letter country; lat and lng are optional.';
  if (!isObject(given)) throw new Unreadable(problem);
  const name = text(given.name);
  const country = text(given.country)?.toUpperCase();
  if (!name || name.length > 120 || !country || !/^[A-Z]{2}$/.test(country)) throw new Unreadable(problem);
  const location: EventLocation = { name, country };
  for (const [key, limit] of [
    ['lat', 90],
    ['lng', 180],
  ] as const) {
    const value = given[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !(Math.abs(value) <= limit)) throw new Unreadable(problem);
    location[key] = value;
  }
  return location;
}

function readRecipient(event: Json): string {
  const ids = new Set(
    list(event.destinationList)
      .filter(isObject)
      .flatMap((entry) => ORG_URI.exec(text(entry.destination) ?? '')?.[1]?.toLowerCase() ?? []),
  );
  if (ids.size !== 1) {
    throw new Unreadable(
      'A shipping event names one receiver in destinationList, as "urn:authentrace:org:{id}" (ids: GET /v1/organizations).',
    );
  }
  return [...ids][0]!;
}

function readEvent(event: unknown, index: number): EpcisCapture {
  if (!isObject(event)) throw new Unreadable('An event is a JSON object.');
  const kind = text(event.type ?? event['@type'] ?? event.isA);
  if (event.errorDeclaration !== undefined) {
    throw new Unreadable('Corrections (errorDeclaration) are not accepted: the ledger is append-only.');
  }
  const step = cbvName(event.bizStep);
  if (step && REFUSED_STEPS[step]) throw new Unreadable(REFUSED_STEPS[step]);
  if (kind !== 'ObjectEvent') {
    throw new Unreadable(`Only ObjectEvents are captured, not ${kind ?? 'an event without a type'}.`);
  }
  let type = step ? TYPE_OF_BIZ_STEP[step] : undefined;
  if (!type) {
    throw new Unreadable(
      `bizStep ${step ? `"${step}"` : 'is missing: it'} must be one of ${Object.keys(TYPE_OF_BIZ_STEP).join(', ')}.`,
    );
  }
  const disposition = cbvName(event.disposition);
  if (type === 'received' && disposition === 'returned') type = 'returned';
  // A sold unit destroyed at the end of its life by a recycler (as the platform exports it).
  if (step === 'destroying' && event['authentrace:endOfLife'] === 'recycled') type = 'recycled';

  const occurredAt = text(event.eventTime);
  if (!occurredAt || !DATE_TIME.test(occurredAt) || Number.isNaN(Date.parse(occurredAt))) {
    throw new Unreadable('eventTime must be a date and time with a zone, e.g. 2026-12-20T09:30:00Z.');
  }

  if (list(event.quantityList).length > 0) {
    throw new Unreadable('quantityList counts units without naming them: list every unit in epcList.');
  }
  const units = new Map<string, EpcisCapture['units'][number]>();
  const containers = new Set<string>();
  for (const epc of list(event.epcList)) {
    const item = parseEpc(epc);
    if (!item) {
      throw new Unreadable(
        `"${String(epc).slice(0, 100)}" is not a unit or a case: use a GS1 Digital Link URI with a GTIN and a serial number, or an SSCC.`,
      );
    }
    if (item.kind === 'container') containers.add(item.sscc);
    else units.set(`${item.gtin}|${item.lot ?? ''}|${item.serial}`, item);
  }
  if (units.size + containers.size === 0) throw new Unreadable('epcList names no units.');
  if (containers.size > 0 && !CONTAINER_TYPES.includes(type)) {
    throw new Unreadable('A case can be shipped and received as a whole. For this step, list its units.');
  }

  const data: JsonObject = { ...readReferences(event), ...readTemperatures(event) };
  const work = text(event['authentrace:work']);
  if (type === 'repaired' && work) data.work = work.slice(0, 1000);
  if (type === 'inspected' && disposition) {
    if (PASSED.includes(disposition)) data.result = 'pass';
    else if (FAILED.includes(disposition)) data.result = 'fail';
  }
  const readPoint = isObject(event.readPoint) ? text(event.readPoint.id) : null;
  if (readPoint && readPoint.length <= 500) data.readPoint = readPoint;

  return {
    index,
    eventId: text(event.eventID),
    type,
    occurredAt,
    units: [...units.values()].map(({ gtin, serial, lot }) => ({ gtin, serial, lot })),
    containers: [...containers],
    recipientOrgId: type === 'shipped' ? readRecipient(event) : null,
    location: readLocation(event),
    data,
  };
}

/** Every event of an EPCIS document, or everything that is wrong with it. */
export function parseEpcisDocument(document: unknown): { events: EpcisCapture[]; problems: EpcisProblem[] } {
  const reject = (message: string) => ({ events: [], problems: [{ index: null, eventId: null, message }] });
  if (!isObject(document) || (document.type ?? document['@type'] ?? document.isA) !== 'EPCISDocument') {
    return reject('Send an EPCIS 2.0 document: a JSON object with "type": "EPCISDocument".');
  }
  const body = document.epcisBody;
  const eventList = isObject(body) ? body.eventList : undefined;
  if (!Array.isArray(eventList) || eventList.length === 0) {
    return reject('epcisBody.eventList has no events.');
  }
  if (eventList.length > MAX_EPCIS_EVENTS) {
    return reject(`A document holds at most ${MAX_EPCIS_EVENTS} events; this one has ${eventList.length}.`);
  }

  const events: EpcisCapture[] = [];
  const problems: EpcisProblem[] = [];
  const seen = new Set<string>();
  eventList.forEach((entry: unknown, index) => {
    const eventId = isObject(entry) ? text(entry.eventID) : null;
    try {
      if (eventId && eventId.length > 500) throw new Unreadable('eventID is longer than 500 characters.');
      if (eventId && seen.has(eventId))
        throw new Unreadable('Another event in this document has the same eventID.');
      if (eventId) seen.add(eventId);
      events.push(readEvent(entry, index));
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      problems.push({ index, eventId, message: error.message });
    }
  });
  return { events, problems };
}
