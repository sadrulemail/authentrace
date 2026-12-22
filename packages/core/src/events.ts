import type { JsonObject } from './canonical.js';
import type { Hex } from './encoding.js';
import { isHash32 } from './encoding.js';
import { hashJson, ZERO_HASH } from './hash.js';
import { verifyEventSignature } from './signing.js';

export const ORG_TYPES = [
  'platform',
  'manufacturer',
  'distributor',
  'logistics',
  'retailer',
  'regulator',
  // Repair shops, service centres and recyclers: they work on units after sale.
  'service',
] as const;
export type OrgType = (typeof ORG_TYPES)[number];

export const PRODUCT_CATEGORIES = ['pharmaceutical', 'garment', 'food', 'other'] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const ITEM_STATUSES = ['commissioned', 'in_transit', 'in_stock', 'sold', 'decommissioned'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/** Logistic units identified by an SSCC: units are packed into them and travel with them. */
export const CONTAINER_KINDS = ['case', 'pallet'] as const;
export type ContainerKind = (typeof CONTAINER_KINDS)[number];

export const CONTAINER_STATUSES = ['in_stock', 'in_transit', 'unpacked'] as const;
export type ContainerStatus = (typeof CONTAINER_STATUSES)[number];

/**
 * Supply chain events, modelled on GS1 EPCIS 2.0 business steps (commissioning, shipping,
 * receiving, storing, inspecting, retail_selling, decommissioning, recalling, packing, unpacking).
 */
export const EVENT_TYPES = [
  'commissioned',
  'shipped',
  'received',
  'stored',
  'inspected',
  'sold',
  'decommissioned',
  'recalled',
  'packed',
  'unpacked',
  'shipment_cancelled',
  'returned',
  'owner_registered',
  'ownership_transferred',
  'repaired',
  'recycled',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface EventTypeInfo {
  label: string;
  description: string;
  /** Organisation types that may record the event. */
  allowedOrgTypes: readonly OrgType[];
  /** Whether partners record it through the generic event endpoint (the others have their own flows). */
  recordable: boolean;
  requiresRecipient: boolean;
}

const CUSTODIANS: readonly OrgType[] = ['manufacturer', 'distributor', 'logistics', 'retailer'];
/** Who works on a unit after it was sold: its maker, the shop, and repair and recycling partners. */
const AFTER_SALE: readonly OrgType[] = ['manufacturer', 'retailer', 'service'];

/** Events about a sold unit in its owner's hands: nobody needs to hold it to record them. */
export const AFTER_SALE_EVENTS = ['repaired', 'recycled'] as const satisfies readonly EventType[];

/** Consumer ownership, recorded by the platform's own registry on the owner's behalf. */
export const OWNERSHIP_EVENTS = [
  'owner_registered',
  'ownership_transferred',
] as const satisfies readonly EventType[];

export const EVENT_TYPE_INFO: Record<EventType, EventTypeInfo> = {
  commissioned: {
    label: 'Manufactured',
    description: 'Lot produced and every unit given a signed, serialised identity.',
    allowedOrgTypes: ['manufacturer'],
    recordable: false,
    requiresRecipient: false,
  },
  shipped: {
    label: 'Shipped',
    description: 'Units dispatched to the next partner. Custody passes on receipt.',
    allowedOrgTypes: CUSTODIANS,
    recordable: true,
    requiresRecipient: true,
  },
  received: {
    label: 'Received',
    description: 'Units shipped to this partner arrived and were checked in.',
    allowedOrgTypes: CUSTODIANS,
    recordable: true,
    requiresRecipient: false,
  },
  stored: {
    label: 'Stored',
    description: 'Units placed in a warehouse or store room.',
    allowedOrgTypes: CUSTODIANS,
    recordable: true,
    requiresRecipient: false,
  },
  inspected: {
    label: 'Inspected',
    description: 'Quality, cold-chain or regulatory inspection.',
    allowedOrgTypes: [...CUSTODIANS, 'regulator'],
    recordable: true,
    requiresRecipient: false,
  },
  sold: {
    label: 'Sold',
    description: 'Unit sold to a consumer.',
    allowedOrgTypes: ['retailer'],
    recordable: true,
    requiresRecipient: false,
  },
  decommissioned: {
    label: 'Decommissioned',
    description: 'Unit destroyed, damaged or withdrawn. Its code must never be seen again.',
    allowedOrgTypes: [...CUSTODIANS, 'regulator'],
    recordable: true,
    requiresRecipient: false,
  },
  recalled: {
    label: 'Recalled',
    description: 'Lot recalled by the manufacturer or a regulator.',
    allowedOrgTypes: ['manufacturer', 'regulator'],
    recordable: false,
    requiresRecipient: false,
  },
  packed: {
    label: 'Packed',
    description: 'Units packed into a case or pallet identified by an SSCC.',
    allowedOrgTypes: CUSTODIANS,
    recordable: false,
    requiresRecipient: false,
  },
  unpacked: {
    label: 'Unpacked',
    description: 'Units taken out of their case or pallet.',
    allowedOrgTypes: CUSTODIANS,
    recordable: false,
    requiresRecipient: false,
  },
  shipment_cancelled: {
    label: 'Shipment cancelled',
    description: 'Units on their way that never left or came back: the sender holds them again.',
    allowedOrgTypes: CUSTODIANS,
    recordable: true,
    requiresRecipient: false,
  },
  returned: {
    label: 'Returned by customer',
    description: 'A sold unit taken back by the shop that sold it. Its one-time PIN can be used again.',
    allowedOrgTypes: ['retailer'],
    recordable: true,
    requiresRecipient: false,
  },
  owner_registered: {
    label: 'Owner registered',
    description: 'A buyer proved they hold the unit with its one-time PIN and registered as its owner.',
    allowedOrgTypes: ['platform'],
    recordable: false,
    requiresRecipient: false,
  },
  ownership_transferred: {
    label: 'Ownership transferred',
    description: 'The registered owner passed the unit on to a new owner with a one-time transfer code.',
    allowedOrgTypes: ['platform'],
    recordable: false,
    requiresRecipient: false,
  },
  repaired: {
    label: 'Repaired',
    description: 'Serviced or repaired after sale by its maker, the shop or a repair partner.',
    allowedOrgTypes: AFTER_SALE,
    recordable: true,
    requiresRecipient: false,
  },
  recycled: {
    label: 'Recycled',
    description: 'Taken back at the end of its life for recycling. Its code must never be seen again.',
    allowedOrgTypes: AFTER_SALE,
    recordable: true,
    requiresRecipient: false,
  },
};

/**
 * Whether the actor must currently hold the units it records an event for. Regulators may
 * inspect or decommission (seize) goods held by anyone.
 */
export function requiresCustody(type: EventType, actorType: OrgType): boolean {
  if (type === 'commissioned' || type === 'received' || type === 'recalled') return false;
  if ((AFTER_SALE_EVENTS as readonly EventType[]).includes(type)) return false;
  if ((OWNERSHIP_EVENTS as readonly EventType[]).includes(type)) return false;
  if (actorType === 'regulator' && (type === 'inspected' || type === 'decommissioned')) return false;
  return true;
}

export interface EventLocation {
  name: string;
  /** ISO 3166-1 alpha-2 country code. */
  country: string;
  lat?: number;
  lng?: number;
}

/**
 * The exact content that is hashed, signed and anchored for every supply chain event.
 * It names its own predecessor (`prevHash`), so the events of a lot form a hash chain: change
 * or remove any event and every later hash stops matching.
 */
export interface EventPayload {
  v: 1;
  gtin: string;
  lot: string;
  type: EventType;
  actor: { id: string; name: string; publicKey: Hex };
  recipient: { id: string; name: string } | null;
  /** ISO 8601 timestamp of when the event happened. */
  occurredAt: string;
  location: EventLocation | null;
  data: JsonObject;
  /** Serial numbers the event applies to, sorted. */
  serials: string[];
  prevHash: Hex;
}

export interface SignedEvent {
  payload: EventPayload;
  hash: Hex;
  signature: Hex;
}

export function computeEventHash(payload: EventPayload): Hex {
  return hashJson(payload);
}

export type ChainProblem = 'hash_mismatch' | 'broken_link' | 'bad_signature';

export interface ChainIssue {
  index: number;
  hash: string;
  problem: ChainProblem;
}

export interface ChainVerification {
  valid: boolean;
  checked: number;
  issues: ChainIssue[];
  headHash: Hex;
}

/**
 * Re-derives every hash of a lot's event chain from its payload, checks each event points at
 * the one before it and that its signature matches the key named in the payload.
 */
export function verifyEventChain(
  events: readonly SignedEvent[],
  genesis: Hex = ZERO_HASH,
): ChainVerification {
  const issues: ChainIssue[] = [];
  let previous: Hex = genesis;
  events.forEach((event, index) => {
    const recomputed = computeEventHash(event.payload);
    if (!isHash32(event.hash) || recomputed !== event.hash) {
      issues.push({ index, hash: event.hash, problem: 'hash_mismatch' });
    }
    if (event.payload.prevHash !== previous) {
      issues.push({ index, hash: event.hash, problem: 'broken_link' });
    }
    if (!verifyEventSignature(event.hash, event.signature, event.payload.actor.publicKey)) {
      issues.push({ index, hash: event.hash, problem: 'bad_signature' });
    }
    previous = event.hash;
  });
  return { valid: issues.length === 0, checked: events.length, issues, headHash: previous };
}

/** How urgent a recall is: from a serious health or safety risk down to a minor problem. */
export const RECALL_SEVERITIES = ['high', 'medium', 'low'] as const;
export type RecallSeverity = (typeof RECALL_SEVERITIES)[number];

/** Public warnings a manufacturer or regulator publishes about a product. */
export const NOTICE_KINDS = ['counterfeit_warning', 'safety_notice'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
