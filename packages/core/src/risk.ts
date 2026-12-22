import type { ItemStatus } from './events.js';

/**
 * Counterfeit risk rules. A scan is judged on what the code proves (signature, one-time PIN),
 * on the state of the unit and its lot (recalled, expired, decommissioned, not yet released)
 * and on how the same code has been scanned before (cloning, impossible travel, diversion).
 *
 * Pure and deterministic: the API uses it on every public verification, tests pin it down.
 */

export const VERDICTS = ['authentic', 'caution', 'suspicious', 'recalled', 'counterfeit'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Verdicts that raise a counterfeit alert for the brand owner. */
export const FLAGGED_VERDICTS: readonly Verdict[] = ['suspicious', 'counterfeit'];

const VERDICT_RANK: Record<Verdict, number> = {
  authentic: 0,
  caution: 1,
  suspicious: 2,
  recalled: 3,
  counterfeit: 4,
};

export const VERDICT_INFO: Record<Verdict, { label: string; summary: string }> = {
  authentic: {
    label: 'Authentic',
    summary: 'This product is genuine and its supply chain record is intact.',
  },
  caution: { label: 'Use caution', summary: 'This product is genuine, but something needs your attention.' },
  suspicious: {
    label: 'Suspicious',
    summary:
      'This code shows signs of copying or diversion. Check the pack and buy from an authorised seller.',
  },
  recalled: { label: 'Recalled', summary: 'This lot has been recalled. Do not use it.' },
  counterfeit: {
    label: 'Counterfeit',
    summary: 'This code was not issued by the manufacturer, or is no longer valid. Do not use the product.',
  },
};

export type ReasonCode =
  | 'GENUINE_CODE'
  | 'FIRST_VERIFICATION'
  | 'SIGNATURE_NOT_CHECKED'
  | 'PIN_CLAIMED'
  | 'PIN_CONFIRMED'
  | 'UNKNOWN_CODE'
  | 'INVALID_SIGNATURE'
  | 'CODE_DECOMMISSIONED'
  | 'PIN_ALREADY_CLAIMED'
  | 'PIN_MISMATCH'
  | 'BATCH_RECALLED'
  | 'EXPIRED'
  | 'TEMPERATURE_EXCURSION'
  | 'NOT_RELEASED_FOR_SALE'
  | 'CLONE_SUSPECTED'
  | 'IMPOSSIBLE_TRAVEL'
  | 'MARKET_DIVERSION'
  | 'NFC_TAG_VERIFIED'
  | 'NFC_TAG_REPLAYED'
  | 'NFC_TAG_INVALID'
  | 'NFC_TAG_NOT_PAIRED'
  | 'OWNER_VERIFIED'
  | 'REPORTED_STOLEN'
  | 'PIN_PREVIOUS_OWNER'
  | 'CODE_RECYCLED';

export interface RiskReason {
  code: ReasonCode;
  /** The verdict this reason implies on its own. */
  verdict: Verdict;
  message: string;
}

export type SignatureStatus = 'valid' | 'invalid' | 'missing';

/**
 * One-time PIN hidden under a scratch panel:
 * - `claimed_now`: correct PIN, first use, now bound to this device
 * - `confirmed`: correct PIN, already claimed by this same device
 * - `previous_owner`: correct PIN from the device of an earlier registered owner of the unit
 * - `claimed_elsewhere`: correct PIN, already claimed by another device (the code was copied)
 * - `mismatch`: wrong PIN
 */
export type PinStatus =
  'not_provided' | 'claimed_now' | 'confirmed' | 'previous_owner' | 'claimed_elsewhere' | 'mismatch';

/**
 * A secure NFC tag's one-time tap code (NTAG 424 DNA SUN message):
 * - `verified`: genuine tag paired with this unit, counter never seen before
 * - `replayed`: genuine code, but its counter was already used: the link was copied from a tap
 * - `invalid`: the code does not come from the tag paired with this unit
 * - `not_paired`: a tap code was sent, but no tag is paired with this unit
 */
export type NfcStatus = 'none' | 'verified' | 'replayed' | 'invalid' | 'not_paired';

export interface ScanSample {
  /** ISO 8601 timestamp. */
  at: string;
  /** Salted hash of an anonymous device identifier. */
  deviceHash: string;
  country?: string | null;
  lat?: number | null;
  lng?: number | null;
}

/**
 * Totals over every earlier scan of a unit. Give them when `history` holds only some of the
 * scans, so the figures stay right however often a unit has been scanned.
 */
export interface ScanTotals {
  scans: number;
  distinctDevices: number;
  firstScannedAt: string | null;
  /** Earlier scans by the device that is scanning now. */
  onThisDevice: number;
}

export interface RiskPolicy {
  /** More distinct devices than this on one unit suggests the code was copied onto other packs. */
  maxDistinctDevices: number;
  /** Two scans implying a faster journey than this are physically impossible for one pack. */
  impossibleTravelKmh: number;
  /** Ignore travel checks below this distance (GPS noise, neighbouring towns). */
  minTravelDistanceKm: number;
}

export const DEFAULT_RISK_POLICY: RiskPolicy = {
  maxDistinctDevices: 5,
  impossibleTravelKmh: 900,
  minTravelDistanceKm: 100,
};

export interface RiskInput {
  found: boolean;
  signature: SignatureStatus;
  pin?: PinStatus;
  itemStatus?: ItemStatus;
  batch?: {
    recalled: boolean;
    recallReason?: string | null;
    /** ISO date `YYYY-MM-DD`. */
    expiresOn?: string | null;
    /** ISO 3166-1 alpha-2 market the lot was released for. */
    targetMarket?: string | null;
  };
  /**
   * Cold chain: the product's storage range and the temperatures partners recorded along the way
   * (e.g. on receipt or inspection). Any reading outside the range is an excursion.
   */
  coldChain?: {
    minC?: number | null;
    maxC?: number | null;
    readings: ReadonlyArray<{ at: string; temperatureC: number }>;
  } | null;
  /** The secure NFC tag's tap code, when the page was opened by tapping one. */
  nfc?: { status: NfcStatus; counter?: number | null } | null;
  /** Registered consumer ownership of the unit. */
  ownership?: { youOwn: boolean; stolen: boolean } | null;
  /** Why a decommissioned unit left circulation, when it was recycled at the end of its life. */
  endOfLife?: 'recycled' | null;
  /** ISO 8601 timestamp of this verification. */
  now: string;
  current: ScanSample;
  /** Earlier scans of the same unit. Leave out forged copies: they say nothing about the genuine pack. */
  history: readonly ScanSample[];
  totals?: ScanTotals;
  policy?: Partial<RiskPolicy>;
}

export interface ScanStats {
  totalScans: number;
  distinctDevices: number;
  firstScannedAt: string | null;
  previousScansOnThisDevice: number;
}

export interface RiskAssessment {
  verdict: Verdict;
  reasons: RiskReason[];
  stats: ScanStats;
}

const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in kilometres. */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function hasCoordinates(scan: ScanSample): scan is ScanSample & { lat: number; lng: number } {
  return typeof scan.lat === 'number' && typeof scan.lng === 'number';
}

function findImpossibleTravel(scans: readonly ScanSample[], policy: RiskPolicy): string | null {
  const located = scans.filter(hasCoordinates).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (let i = 1; i < located.length; i++) {
    const from = located[i - 1]!;
    const to = located[i]!;
    const km = haversineKm(from, to);
    if (km < policy.minTravelDistanceKm) continue;
    const hours = Math.max((Date.parse(to.at) - Date.parse(from.at)) / 3_600_000, 1 / 60);
    const speed = km / hours;
    if (speed > policy.impossibleTravelKmh) {
      return `Scanned ${Math.round(km)} km apart within ${hours < 1 ? `${Math.round(hours * 60)} minutes` : `${hours.toFixed(1)} hours`}, faster than any shipment could travel.`;
    }
  }
  return null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-01` or an ISO timestamp as `1 Dec 2026` (UTC), the same everywhere the message is shown. */
function readableDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  return year && month && day ? `${day} ${MONTHS[month - 1]} ${year}` : value;
}

function findTemperatureExcursion(coldChain: RiskInput['coldChain']): string | null {
  if (!coldChain) return null;
  const min = typeof coldChain.minC === 'number' ? coldChain.minC : -Infinity;
  const max = typeof coldChain.maxC === 'number' ? coldChain.maxC : Infinity;
  if (min === -Infinity && max === Infinity) return null;
  const bad = coldChain.readings.find((reading) => reading.temperatureC < min || reading.temperatureC > max);
  if (!bad) return null;
  const range =
    min === -Infinity ? `at most ${max} °C` : max === Infinity ? `at least ${min} °C` : `${min}–${max} °C`;
  return `A temperature of ${bad.temperatureC} °C was recorded on ${readableDate(bad.at)}; this product must be kept ${range}.`;
}

function scanStats(input: RiskInput): ScanStats {
  const { totals } = input;
  if (totals) {
    return {
      totalScans: totals.scans + 1,
      distinctDevices: totals.distinctDevices + (totals.onThisDevice > 0 ? 0 : 1),
      firstScannedAt: totals.firstScannedAt,
      previousScansOnThisDevice: totals.onThisDevice,
    };
  }
  const all = [...input.history, input.current];
  const timestamps = input.history.map((scan) => scan.at).sort();
  return {
    totalScans: all.length,
    distinctDevices: new Set(all.map((scan) => scan.deviceHash)).size,
    firstScannedAt: timestamps[0] ?? null,
    previousScansOnThisDevice: input.history.filter((scan) => scan.deviceHash === input.current.deviceHash)
      .length,
  };
}

function worst(reasons: readonly RiskReason[]): Verdict {
  return reasons.reduce<Verdict>(
    (verdict, reason) => (VERDICT_RANK[reason.verdict] > VERDICT_RANK[verdict] ? reason.verdict : verdict),
    'authentic',
  );
}

export function assessRisk(input: RiskInput): RiskAssessment {
  const policy: RiskPolicy = { ...DEFAULT_RISK_POLICY, ...input.policy };
  const stats = scanStats(input);
  const reasons: RiskReason[] = [];
  const add = (code: ReasonCode, verdict: Verdict, message: string) =>
    reasons.push({ code, verdict, message });
  const finish = (): RiskAssessment => ({ verdict: worst(reasons), reasons, stats });

  if (!input.found) {
    add('UNKNOWN_CODE', 'counterfeit', 'No product with this code was ever issued on the platform.');
    return finish();
  }
  if (input.signature === 'invalid') {
    add(
      'INVALID_SIGNATURE',
      'counterfeit',
      "The code's digital signature does not match the manufacturer's key.",
    );
    return finish();
  }
  if (input.itemStatus === 'decommissioned') {
    if (input.endOfLife === 'recycled') {
      add(
        'CODE_RECYCLED',
        'counterfeit',
        'This unit was recycled at the end of its life. A pack carrying its code should not exist.',
      );
    } else {
      add(
        'CODE_DECOMMISSIONED',
        'counterfeit',
        'This unit was destroyed or withdrawn. A pack carrying its code should not exist.',
      );
    }
  }

  switch (input.nfc?.status ?? 'none') {
    case 'invalid':
      add(
        'NFC_TAG_INVALID',
        'counterfeit',
        "The NFC tag's one-time code is not valid for this unit. The tag is not the original.",
      );
      break;
    case 'replayed':
      add(
        'NFC_TAG_REPLAYED',
        'suspicious',
        'This NFC tap code was used before. The link was copied, not read from the tag just now.',
      );
      break;
    case 'not_paired':
      add(
        'NFC_TAG_NOT_PAIRED',
        'suspicious',
        'The link carries an NFC tag code, but no NFC tag was paired with this unit.',
      );
      break;
    case 'verified': {
      const counter = input.nfc?.counter;
      add(
        'NFC_TAG_VERIFIED',
        'authentic',
        `The NFC tag proved it is the original with a one-time code${typeof counter === 'number' ? ` (tap ${counter})` : ''}.`,
      );
      break;
    }
    case 'none':
      break;
  }

  switch (input.pin ?? 'not_provided') {
    case 'claimed_elsewhere':
      add(
        'PIN_ALREADY_CLAIMED',
        'counterfeit',
        'The scratch-off PIN was already used on another device. This pack is likely a copy.',
      );
      break;
    case 'mismatch':
      add('PIN_MISMATCH', 'suspicious', 'The scratch-off PIN does not match this unit.');
      break;
    case 'claimed_now':
      add(
        'PIN_CLAIMED',
        'authentic',
        'PIN accepted. This unit is now registered to you as its first verifier.',
      );
      break;
    case 'confirmed':
      add('PIN_CONFIRMED', 'authentic', 'PIN confirmed. You verified this unit before.');
      break;
    case 'previous_owner':
      add(
        'PIN_PREVIOUS_OWNER',
        'caution',
        'You registered this unit before. It has since been transferred to a new owner.',
      );
      break;
    case 'not_provided':
      break;
  }

  if (input.ownership?.youOwn) {
    add('OWNER_VERIFIED', 'authentic', 'You are the registered owner of this unit.');
  } else if (input.ownership?.stolen) {
    add(
      'REPORTED_STOLEN',
      'suspicious',
      'Its registered owner reported this unit stolen. Do not buy it; tell the seller or the police.',
    );
  }

  if (input.batch?.recalled) {
    const why = input.batch.recallReason ? ` Reason: ${input.batch.recallReason}` : '';
    add('BATCH_RECALLED', 'recalled', `This lot has been recalled.${why}`);
  }
  if (input.batch?.expiresOn && input.batch.expiresOn < input.now.slice(0, 10)) {
    add('EXPIRED', 'caution', `This product expired on ${readableDate(input.batch.expiresOn)}.`);
  }
  const excursion = findTemperatureExcursion(input.coldChain);
  if (excursion) add('TEMPERATURE_EXCURSION', 'caution', excursion);
  if (input.itemStatus === 'commissioned' || input.itemStatus === 'in_transit') {
    add(
      'NOT_RELEASED_FOR_SALE',
      'caution',
      'This unit has not yet been delivered to a retailer. It may have left the authorised supply chain.',
    );
  }
  if (stats.distinctDevices > policy.maxDistinctDevices) {
    add(
      'CLONE_SUSPECTED',
      'suspicious',
      `This code has been scanned on ${stats.distinctDevices} different devices. Genuine units are rarely checked this often.`,
    );
  }
  const travel = findImpossibleTravel([...input.history, input.current], policy);
  if (travel) add('IMPOSSIBLE_TRAVEL', 'suspicious', travel);
  const market = input.batch?.targetMarket;
  if (market && input.current.country && input.current.country.toUpperCase() !== market.toUpperCase()) {
    add(
      'MARKET_DIVERSION',
      'suspicious',
      `This lot was released for sale in ${market} but was scanned in ${input.current.country.toUpperCase()}.`,
    );
  }
  if (input.signature === 'missing') {
    add(
      'SIGNATURE_NOT_CHECKED',
      'authentic',
      "Checked by number only. Scan the QR code to also verify the manufacturer's signature.",
    );
  }

  if (worst(reasons) === 'authentic') {
    if (input.signature === 'valid') {
      reasons.unshift({
        code: 'GENUINE_CODE',
        verdict: 'authentic',
        message: "The code carries a valid signature from the manufacturer's registered key.",
      });
    }
    if (stats.totalScans === 1) {
      add('FIRST_VERIFICATION', 'authentic', 'You are the first person to verify this unit.');
    }
  }
  return finish();
}
