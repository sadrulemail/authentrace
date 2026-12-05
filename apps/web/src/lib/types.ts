import type {
  EventLocation,
  EventPayload,
  EventType,
  Hex,
  ItemStatus,
  OrgType,
  ProductCategory,
  ReasonCode,
  Verdict,
} from '@authentrace/core';

/** Response shapes of the AuthenTrace API (see the OpenAPI document at /docs). */

export type Attributes = Record<string, string | number | boolean>;

export interface Organization {
  id: string;
  name: string;
  type: OrgType;
  country: string;
  gs1CompanyPrefix: string | null;
  publicKey: Hex;
  fingerprint: string;
  createdAt: string;
}

export type UserRole = 'admin' | 'operator' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  lastLoginAt: string | null;
  organization: Organization;
}

export interface ChainInfo {
  mode: 'disabled' | 'evm';
  network: string;
  chainId: number | null;
  contractAddress: string | null;
  explorerUrl?: string | null;
}

export interface AnchorRef {
  id: string;
  merkleRoot: Hex;
  status: 'onchain' | 'offchain';
  network: string;
  chainId: number | null;
  contractAddress: string | null;
  txHash: string | null;
  blockNumber: number | null;
  explorerTxUrl: string | null;
  anchoredAt: string;
}

export interface LedgerEvent {
  id: string;
  seq: number;
  type: EventType;
  occurredAt: string;
  recordedAt: string;
  actor: { id: string; name: string; type: OrgType; publicKey: Hex };
  recipient: { id: string; name: string; type: OrgType } | null;
  itemCount: number;
  location: EventLocation | null;
  data: Record<string, string | number | boolean | null>;
  hash: Hex;
  prevHash: Hex;
  signature: Hex;
  payload: EventPayload;
  merkleProof: Hex[] | null;
  anchor: AnchorRef | null;
}

export interface Product {
  id: string;
  gtin: string;
  name: string;
  category: ProductCategory;
  description: string;
  attributes: Attributes;
  imageUrl: string | null;
  manufacturer: { id: string; name: string; country: string };
  lotCount: number;
  createdAt: string;
}

export interface LotSummary {
  id: string;
  lot: string;
  status: 'active' | 'recalled';
  quantity: number;
  manufacturedOn: string;
  expiresOn: string | null;
  facility: string;
  originCountry: string;
  targetMarket: string | null;
  eventCount: number;
  soldCount: number;
  createdAt: string;
  product: { id: string; name: string; gtin: string; category: ProductCategory };
  manufacturer: { id: string; name: string };
}

export interface LotDetail extends LotSummary {
  attributes: Attributes;
  headHash: Hex;
  recall: { reason: string; recalledAt: string; txHash: string | null } | null;
  statusCounts: Record<ItemStatus, number>;
  custody: Array<{ orgId: string; orgName: string; orgType: OrgType; status: ItemStatus; count: number }>;
  events: LedgerEvent[];
  permissions: { recordEvents: boolean; printLabels: boolean; recall: boolean };
}

export interface LotItem {
  serial: string;
  status: ItemStatus;
  claimed: boolean;
  custodian: { id: string; name: string };
  pendingRecipient: string | null;
  scanCount: number;
  flaggedScanCount: number;
}

export interface Label {
  serial: string;
  status: ItemStatus;
  url: string;
  pin: string;
  qrSvg: string;
}

export interface LabelSheet {
  lot: { id: string; lot: string; manufacturedOn: string; expiresOn: string | null };
  product: { name: string; gtin: string; manufacturer: string };
  total: number;
  labels: Label[];
}

export interface LotIntegrity {
  valid: boolean;
  checkedAt: string;
  events: number;
  chain: {
    valid: boolean;
    issues: Array<{
      index: number;
      hash: string;
      problem: 'hash_mismatch' | 'broken_link' | 'bad_signature';
    }>;
    headHash: Hex;
    storedHeadHash: Hex;
    headMatches: boolean;
  };
  signerKeys: { valid: boolean; mismatches: string[] };
  anchors: {
    anchoredEvents: number;
    pendingEvents: number;
    proofsValid: boolean;
    invalidProofs: string[];
    rootsOnChain: boolean | null;
  };
}

export interface RiskReason {
  code: ReasonCode;
  verdict: Verdict;
  message: string;
}

export interface VerifyResult {
  verdict: Verdict;
  label: string;
  summary: string;
  reasons: RiskReason[];
  scans: {
    totalScans: number;
    distinctDevices: number;
    firstScannedAt: string | null;
    previousScansOnThisDevice: number;
  };
  code: { gtin: string; lot: string; serial: string; signature: 'valid' | 'invalid' | 'missing' };
  product: {
    name: string;
    gtin: string;
    category: ProductCategory;
    description: string;
    attributes: Attributes;
    imageUrl: string | null;
  } | null;
  manufacturer: { id: string; name: string; country: string; publicKey: Hex; fingerprint: string } | null;
  lot: {
    lot: string;
    manufacturedOn: string;
    expiresOn: string | null;
    facility: string;
    originCountry: string;
    targetMarket: string | null;
    status: 'active' | 'recalled';
    recall: { reason: string; recalledAt: string | null; txHash: string | null } | null;
  } | null;
  item: { serial: string; status: ItemStatus; claimed: boolean } | null;
  journey: LedgerEvent[];
  integrity: {
    events: number;
    hashesValid: boolean;
    signaturesValid: boolean;
    anchoredEvents: number;
    onChainEvents: number;
    proofsValid: boolean;
  } | null;
  chain: ChainInfo;
  checkedAt: string;
}

export interface Alert {
  id: string;
  verdict: Verdict;
  reasons: RiskReason[];
  gtin: string;
  lot: string | null;
  serial: string | null;
  productName: string | null;
  lotId: string | null;
  itemStatus: ItemStatus | null;
  signatureStatus: string;
  country: string | null;
  lat: number | null;
  lng: number | null;
  device: string;
  scannedAt: string;
}

export interface Stats {
  products: number;
  lots: number;
  recalledLots: number;
  items: { total: number; byStatus: Record<ItemStatus, number> };
  events: { total: number; last30Days: number };
  scans: {
    total: number;
    byVerdict: Record<Verdict, number>;
    last14Days: Array<{ day: string; total: number; flagged: number }>;
  };
  anchors: { onchain: number; offchain: number; pendingEvents: number };
  recentEvents: Array<{
    id: string;
    type: EventType;
    occurredAt: string;
    itemCount: number;
    actorName: string;
    recipientName: string | null;
    productName: string;
    lot: string;
    lotId: string;
    anchored: boolean;
  }>;
  recentAlerts: Alert[];
}

export interface Anchor {
  id: string;
  merkleRoot: Hex;
  eventCount: number;
  firstSeq: number;
  lastSeq: number;
  status: 'onchain' | 'offchain';
  network: string;
  chainId: number | null;
  contractAddress: string | null;
  txHash: string | null;
  blockNumber: number | null;
  explorerTxUrl: string | null;
  createdAt: string;
}

export interface AnchorList {
  total: number;
  pendingEvents: number;
  chain: ChainInfo;
  anchors: Anchor[];
}

export interface Meta {
  name: string;
  version: string;
  verifyBaseUrl: string;
  chain: ChainInfo;
}
