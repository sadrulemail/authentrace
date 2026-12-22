import type {
  ApiKeyScope,
  ContainerKind,
  ContainerStatus,
  EmailTopic,
  EventLocation,
  EventPayload,
  EventType,
  Hex,
  ItemStatus,
  NfcStatus,
  NoticeKind,
  OrgType,
  ProductCategory,
  ProductLink,
  ProductPassport,
  ReasonCode,
  RecallSeverity,
  ReportCategory,
  ReportStatus,
  Verdict,
  WebhookDeliveryStatus,
  WebhookEvent,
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
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  /** Platform events this person gets by email. Missing from sessions stored by an older version. */
  emailTopics?: EmailTopic[];
  organization: Organization;
}

/** A signed-in session as the API issues it. */
export interface SessionResponse {
  mfaRequired: false;
  token: string;
  user: User;
}

export type LoginResponse = SessionResponse | { mfaRequired: true; challenge: string };

export interface MfaSetup {
  secret: string;
  otpauthUri: string;
  qrSvg: string;
}

/** A teammate, as administrators see them. */
export interface Member {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  active: boolean;
  locked: boolean;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AuditEntry {
  id: number;
  action: string;
  at: string;
  ip: string | null;
  details: Record<string, string | number | boolean | null>;
  user: { id: string; name: string; email: string } | null;
  target: { id: string; name: string; email: string } | null;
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
  /** GS1 Digital Link resolver records. */
  links: ProductLink[];
  /** Materials, substances of concern, packaging, repair and recycling. */
  passport: ProductPassport;
  manufacturer: { id: string; name: string; country: string };
  lotCount: number;
  createdAt: string;
  updatedAt: string | null;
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
  /** Only with `?packable=true`: loose units your organisation holds. */
  packableUnits?: number;
}

export interface RecallProgress {
  soldUnits: number;
  unitsScannedSince: number;
  registeredOwners: number;
  ownersReached: number;
  unitsWithdrawnSince: number;
}

export interface LotDetail extends LotSummary {
  attributes: Attributes;
  headHash: Hex;
  recall: {
    reason: string;
    recalledAt: string;
    txHash: string | null;
    severity: RecallSeverity | null;
    action: string | null;
    noticeUrl: string | null;
    progress: RecallProgress;
  } | null;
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
  records: { valid: boolean; mismatches: string[] };
  anchors: {
    anchoredEvents: number;
    pendingEvents: number;
    proofsValid: boolean;
    invalidProofs: string[];
    rootsOnChain: boolean | null;
  };
}

export interface NfcTag {
  serial: string;
  uid: string;
  lastCounter: number | null;
  lastTapAt: string | null;
  pairedAt: string;
}

export interface Notice {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  url: string | null;
  publishedAt: string;
  withdrawnAt: string | null;
  publisher: { id: string; name: string; type: OrgType };
  product: { id: string; name: string; gtin: string };
}

export type PublicNotice = Pick<Notice, 'id' | 'kind' | 'title' | 'body' | 'url' | 'publishedAt'> & {
  publisher: { name: string; type: OrgType };
};

export interface PublicAlert {
  kind: 'recall' | NoticeKind;
  id: string;
  at: string;
  product: { name: string; gtin: string; category: ProductCategory };
  manufacturer: { name: string; country: string };
  lot: string | null;
  title: string;
  body: string | null;
  severity: RecallSeverity | null;
  url: string | null;
  publisher: string;
}

export interface WatchedLot {
  gtin: string;
  lot: string;
  recall: {
    reason: string;
    recalledAt: string;
    severity: RecallSeverity | null;
    action: string | null;
  } | null;
  notices: Array<Pick<PublicNotice, 'kind' | 'title' | 'publishedAt'>>;
}

export interface OwnershipSummary {
  registered: boolean;
  ownerNo: number | null;
  owners: number;
  since: string | null;
  stolen: boolean;
}

export interface OwnerView extends OwnershipSummary {
  transfer: { expiresAt: string } | null;
}

export interface ScanOwnership extends OwnerView {
  youOwn: boolean;
  previousOwnerDevice: boolean;
}

export interface UnitView {
  id: string;
  serial: string;
  status: ItemStatus;
  holder: { id: string; name: string; type: OrgType };
  pendingRecipient: { id: string; name: string } | null;
  container: { id: string; sscc: string } | null;
  pinRegistered: boolean;
  product: { id: string; name: string; gtin: string; category: ProductCategory };
  manufacturer: { id: string; name: string };
  lot: {
    id: string;
    lot: string;
    status: 'active' | 'recalled';
    expiresOn: string | null;
    recall: { reason: string; recalledAt: string } | null;
  };
  ownership: OwnershipSummary;
  nfc: Omit<NfcTag, 'serial'> | null;
  scans: { total: number; devices: number; flagged: number; lastAt: string | null };
  events: LedgerEvent[];
  permissions: { recordService: boolean; viewLot: boolean };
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
    links: ProductLink[];
    passport?: ProductPassport;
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
    recall: {
      reason: string;
      recalledAt: string | null;
      txHash: string | null;
      severity?: RecallSeverity | null;
      action?: string | null;
      noticeUrl?: string | null;
    } | null;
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
  /** Counterfeit warnings and safety notices in force for the product. */
  notices?: PublicNotice[];
  ownership?: ScanOwnership | null;
  nfc?: { status: NfcStatus; counter: number | null } | null;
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
  reports: { open: number; new: number };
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
  /** Whether the platform sends email: notifications and password links. */
  email: boolean;
}

export interface ReportReceipt {
  reference: string;
  status: ReportStatus;
  createdAt: string;
  duplicate: boolean;
}

/** A consumer report as partners see it in the portal. */
export interface Report {
  id: string;
  reference: string;
  category: ReportCategory;
  description: string;
  status: ReportStatus;
  gtin: string;
  lot: string | null;
  serial: string | null;
  productName: string | null;
  lotId: string | null;
  itemStatus: ItemStatus | null;
  verdict: Verdict | null;
  purchasePlace: string | null;
  purchasedOn: string | null;
  contact: string | null;
  country: string | null;
  lang: 'en' | 'bn';
  createdAt: string;
  updatedAt: string;
  updates: Array<{ status: ReportStatus; note: string | null; by: string; at: string }>;
  canHandle: boolean;
}

export interface ReportList {
  total: number;
  byStatus: Record<ReportStatus, number>;
  reports: Report[];
}

/** An organisation API key. The key itself is only ever shown once, when it is created. */
export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  /** `suspended`: the administrator who created it was deactivated. */
  status: 'active' | 'expired' | 'revoked' | 'suspended';
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdBy: { id: string; name: string };
}

export interface Webhook {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  active: boolean;
  disabledReason: string | null;
  previousSecretExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string };
  deliveries: {
    pending: number;
    failedLastDay: number;
    last: { status: WebhookDeliveryStatus; at: string; responseStatus: number | null } | null;
  };
}

export interface WebhookDelivery {
  id: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  durationMs: number | null;
  error: string | null;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  payload: unknown;
}

/** A case or pallet (GS1 logistic unit) identified by its SSCC. */
export interface ContainerSummary {
  id: string;
  sscc: string;
  kind: ContainerKind;
  label: string | null;
  status: ContainerStatus;
  digitalLink: string;
  packedBy: { id: string; name: string };
  custodian: { id: string; name: string };
  pendingRecipient: { id: string; name: string } | null;
  unitCount: number;
  lotCount: number;
  createdAt: string;
  updatedAt: string;
  unpackedAt: string | null;
  permissions: { ship: boolean; receive: boolean; cancelShipment: boolean; unpack: boolean };
}

/** Goods on their way between two partners: loose units of a lot, or a case or pallet. */
export interface Shipment {
  id: string;
  kind: 'units' | ContainerKind;
  containerId: string | null;
  sscc: string | null;
  from: { id: string; name: string };
  to: { id: string; name: string };
  units: number;
  lots: Array<{
    lotId: string;
    lot: string;
    gtin: string;
    productName: string;
    expiresOn: string | null;
    recalled: boolean;
    units: number;
  }>;
  shippedAt: string;
  reference: string | null;
  overdue: boolean;
  permissions: { receive: boolean; cancel: boolean };
}

export interface ShipmentDetail extends Shipment {
  serials: string[];
}

export interface ShipmentList {
  total: number;
  overdue: number;
  overdueAfterDays: number;
  shipments: Shipment[];
}

export interface ScanAnalytics {
  days: number;
  /** What one entry of `series` covers: a day, or a week that starts on a Monday. */
  unit: 'day' | 'week';
  from: string;
  to: string;
  totals: { total: number; flagged: number; devices: number; countries: number; units: number };
  previous: { total: number; flagged: number };
  series: Array<{ start: string; total: number; flagged: number }>;
  countries: Array<{ country: string | null; total: number; flagged: number }>;
  products: Array<{
    productId: string | null;
    gtin: string;
    name: string | null;
    total: number;
    flagged: number;
  }>;
  reasons: Array<{ code: ReasonCode; scans: number }>;
}

export interface ContainerLot {
  lotId: string;
  lot: string;
  gtin: string;
  productName: string;
  expiresOn: string | null;
  units: number;
}

export interface ContainerDetail extends ContainerSummary {
  contents: Array<ContainerLot & { serials: string[] }>;
  history: Array<{
    eventId: string;
    type: EventType;
    occurredAt: string;
    lotId: string;
    lot: string;
    itemCount: number;
    actor: { id: string; name: string };
    recipient: { id: string; name: string } | null;
    location: EventLocation | null;
  }>;
}

export interface ContainerLabel {
  sscc: string;
  humanReadable: string;
  kind: ContainerKind;
  label: string | null;
  status: ContainerStatus;
  url: string;
  qrSvg: string;
  shipFrom: { name: string; country: string | null };
  shipTo: { id: string; name: string } | null;
  unitCount: number;
  contents: ContainerLot[];
  packedAt: string;
}
