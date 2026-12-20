import { describe, expect, it } from 'vitest';
import { humanize, shortDate, temperatureReadings } from './format';

describe('labels', () => {
  it('turns data keys into words and keeps abbreviations', () => {
    expect(humanize('purchaseOrder')).toBe('Purchase order');
    expect(humanize('read_point')).toBe('Read point');
    expect(humanize('sscc')).toBe('SSCC');
    expect(humanize('asn')).toBe('ASN');
  });

  it('shows a calendar date as it is, in any time zone', () => {
    expect(shortDate('2026-12-03')).toBe('3 Dec');
    expect(shortDate('2026-01-01')).toBe('1 Jan');
  });
});

describe('temperatures of an event', () => {
  it('keeps both ends of a range, so a cold break is not hidden by a normal reading', () => {
    expect(temperatureReadings({ temperatureC: 7, temperatureMinC: -3 })).toEqual([-3, 7]);
    expect(temperatureReadings({ temperatureC: 5 })).toEqual([5]);
    expect(temperatureReadings({ temperatureC: 'warm', note: 'x' })).toEqual([]);
  });
});
