import { describe, expect, it } from 'vitest';
import { assessRisk, haversineKm, type RiskInput, type ScanSample } from '../src/index.js';

const NOW = '2026-12-05T10:00:00.000Z';
const DHAKA = { lat: 23.81, lng: 90.41 };
const CHATTOGRAM = { lat: 22.36, lng: 91.78 };
const LONDON = { lat: 51.51, lng: -0.13 };

const scan = (deviceHash: string, at: string, extra: Partial<ScanSample> = {}): ScanSample => ({
  at,
  deviceHash,
  ...extra,
});

function input(overrides: Partial<RiskInput> = {}): RiskInput {
  return {
    found: true,
    signature: 'valid',
    itemStatus: 'in_stock',
    batch: { recalled: false, expiresOn: '2028-01-31', targetMarket: 'BD' },
    now: NOW,
    current: scan('device-a', NOW, { country: 'BD', ...DHAKA }),
    history: [],
    ...overrides,
  };
}

const codes = (overrides: Partial<RiskInput>) => assessRisk(input(overrides)).reasons.map((r) => r.code);

describe('assessRisk', () => {
  it('rates a genuine first scan as authentic', () => {
    const result = assessRisk(input());
    expect(result.verdict).toBe('authentic');
    expect(result.reasons.map((r) => r.code)).toEqual(['GENUINE_CODE', 'FIRST_VERIFICATION']);
    expect(result.stats).toEqual({
      totalScans: 1,
      distinctDevices: 1,
      firstScannedAt: null,
      previousScansOnThisDevice: 0,
    });
  });

  it('flags unknown codes and bad signatures as counterfeit', () => {
    expect(assessRisk(input({ found: false })).verdict).toBe('counterfeit');
    expect(codes({ found: false })).toEqual(['UNKNOWN_CODE']);
    expect(assessRisk(input({ signature: 'invalid' })).verdict).toBe('counterfeit');
    expect(codes({ signature: 'invalid' })).toEqual(['INVALID_SIGNATURE']);
  });

  it('flags a code that belongs to a destroyed unit as counterfeit', () => {
    expect(assessRisk(input({ itemStatus: 'decommissioned' })).verdict).toBe('counterfeit');
  });

  it('treats the one-time PIN as proof of first use', () => {
    expect(assessRisk(input({ pin: 'claimed_now' })).verdict).toBe('authentic');
    expect(assessRisk(input({ pin: 'confirmed' })).verdict).toBe('authentic');
    expect(assessRisk(input({ pin: 'mismatch' })).verdict).toBe('suspicious');
    expect(assessRisk(input({ pin: 'claimed_elsewhere' })).verdict).toBe('counterfeit');
  });

  it('puts a recall above every warning but below counterfeit', () => {
    const recalled = { recalled: true, recallReason: 'Failed dissolution test', expiresOn: '2020-01-01' };
    const result = assessRisk(input({ batch: recalled }));
    expect(result.verdict).toBe('recalled');
    expect(result.reasons[0]!.message).toContain('Failed dissolution test');
    expect(assessRisk(input({ batch: recalled, pin: 'claimed_elsewhere' })).verdict).toBe('counterfeit');
  });

  it('cautions about expired and not-yet-released units', () => {
    expect(codes({ batch: { recalled: false, expiresOn: '2026-12-04' } })).toContain('EXPIRED');
    expect(codes({ batch: { recalled: false, expiresOn: '2026-12-05' } })).not.toContain('EXPIRED');
    const expired = assessRisk(input({ batch: { recalled: false, expiresOn: '2026-12-04' } }));
    expect(expired.reasons.find((r) => r.code === 'EXPIRED')?.message).toBe(
      'This product expired on 4 Dec 2026.',
    );
    expect(assessRisk(input({ itemStatus: 'in_transit' })).verdict).toBe('caution');
  });

  it('cautions about cold-chain excursions', () => {
    const readings = [
      { at: '2026-11-02T08:00:00.000Z', temperatureC: 5 },
      { at: '2026-11-04T08:00:00.000Z', temperatureC: 11.5 },
    ];
    const result = assessRisk(input({ coldChain: { minC: 2, maxC: 8, readings } }));
    expect(result.verdict).toBe('caution');
    expect(result.reasons.find((r) => r.code === 'TEMPERATURE_EXCURSION')?.message).toBe(
      'A temperature of 11.5 °C was recorded on 4 Nov 2026; this product must be kept 2–8 °C.',
    );
    expect(codes({ coldChain: { maxC: 30, readings } })).not.toContain('TEMPERATURE_EXCURSION');
    expect(codes({ coldChain: { readings } })).not.toContain('TEMPERATURE_EXCURSION');
  });

  it('suspects cloning when too many devices scan one unit', () => {
    const history = ['b', 'c', 'd', 'e', 'f'].map((device, i) =>
      scan(`device-${device}`, `2026-12-0${i + 1}T10:00:00.000Z`),
    );
    const result = assessRisk(input({ history }));
    expect(result.verdict).toBe('suspicious');
    expect(result.stats.distinctDevices).toBe(6);
    expect(result.reasons.map((r) => r.code)).toContain('CLONE_SUSPECTED');
    expect(assessRisk(input({ history, policy: { maxDistinctDevices: 10 } })).verdict).toBe('authentic');
  });

  it('detects impossible travel between scans', () => {
    const history = [scan('device-b', '2026-12-05T08:00:00.000Z', LONDON)];
    expect(codes({ history })).toContain('IMPOSSIBLE_TRAVEL');
    const slow = [scan('device-b', '2026-11-20T08:00:00.000Z', LONDON)];
    expect(codes({ history: slow })).not.toContain('IMPOSSIBLE_TRAVEL');
  });

  it('ignores short hops however fast they look', () => {
    const history = [scan('device-b', '2026-12-05T09:59:00.000Z', CHATTOGRAM)];
    expect(haversineKm(DHAKA, CHATTOGRAM)).toBeGreaterThan(100);
    expect(codes({ history, policy: { minTravelDistanceKm: 300 } })).not.toContain('IMPOSSIBLE_TRAVEL');
  });

  it('flags units scanned outside the market they were released for', () => {
    const current = scan('device-a', NOW, { country: 'IN' });
    expect(assessRisk(input({ current })).verdict).toBe('suspicious');
    expect(codes({ current })).toContain('MARKET_DIVERSION');
  });

  it('counts earlier scans from the same device', () => {
    const history = [
      scan('device-a', '2026-12-01T10:00:00.000Z'),
      scan('device-b', '2026-12-02T10:00:00.000Z'),
    ];
    const result = assessRisk(input({ history }));
    expect(result.stats).toMatchObject({
      totalScans: 3,
      distinctDevices: 2,
      firstScannedAt: '2026-12-01T10:00:00.000Z',
      previousScansOnThisDevice: 1,
    });
    expect(result.reasons.map((r) => r.code)).not.toContain('FIRST_VERIFICATION');
  });

  it('notes number-only checks without failing them', () => {
    const result = assessRisk(input({ signature: 'missing' }));
    expect(result.verdict).toBe('authentic');
    expect(result.reasons.map((r) => r.code)).toContain('SIGNATURE_NOT_CHECKED');
  });
});

describe('after-sale signals', () => {
  it('trusts a fresh NFC tap and flags copied or forged ones', () => {
    const verified = assessRisk(input({ nfc: { status: 'verified', counter: 12 } }));
    expect(verified.verdict).toBe('authentic');
    expect(verified.reasons.find((r) => r.code === 'NFC_TAG_VERIFIED')?.message).toContain('tap 12');
    expect(assessRisk(input({ nfc: { status: 'replayed', counter: 12 } })).verdict).toBe('suspicious');
    expect(assessRisk(input({ nfc: { status: 'not_paired' } })).verdict).toBe('suspicious');
    expect(assessRisk(input({ nfc: { status: 'invalid' } })).verdict).toBe('counterfeit');
    expect(codes({ nfc: { status: 'none' } })).not.toContain('NFC_TAG_VERIFIED');
  });

  it('knows the registered owner, and warns others about a stolen unit', () => {
    expect(codes({ ownership: { youOwn: true, stolen: false } })).toContain('OWNER_VERIFIED');
    const stolen = assessRisk(input({ ownership: { youOwn: false, stolen: true } }));
    expect(stolen.verdict).toBe('suspicious');
    expect(stolen.reasons.map((r) => r.code)).toContain('REPORTED_STOLEN');
    // The owner's own scan of a unit they reported stolen is no warning to them.
    expect(assessRisk(input({ ownership: { youOwn: true, stolen: true } })).verdict).toBe('authentic');
  });

  it('treats the PIN of an earlier owner as a caution, not a copy', () => {
    const result = assessRisk(input({ pin: 'previous_owner' }));
    expect(result.verdict).toBe('caution');
    expect(result.reasons.map((r) => r.code)).toContain('PIN_PREVIOUS_OWNER');
  });

  it('calls a recycled unit’s code a counterfeit with its own reason', () => {
    const recycled = assessRisk(input({ itemStatus: 'decommissioned', endOfLife: 'recycled' }));
    expect(recycled.verdict).toBe('counterfeit');
    expect(recycled.reasons.map((r) => r.code)).toEqual(['CODE_RECYCLED']);
    expect(codes({ itemStatus: 'decommissioned' })).toEqual(['CODE_DECOMMISSIONED']);
  });

  it('keeps a recall above every reassurance', () => {
    const result = assessRisk(
      input({
        batch: { recalled: true, recallReason: 'Contamination', expiresOn: null, targetMarket: 'BD' },
        nfc: { status: 'verified', counter: 3 },
        ownership: { youOwn: true, stolen: false },
      }),
    );
    expect(result.verdict).toBe('recalled');
  });
});
