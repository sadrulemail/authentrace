import { describe, expect, it } from 'vitest';
import { parseSerials, summariseSerials } from './serials';

describe('parseSerials', () => {
  it('returns nothing for empty input, which means "all eligible units"', () => {
    expect(parseSerials('   ')).toEqual({ serials: [] });
  });

  it('splits on commas, spaces, semicolons and new lines, dropping duplicates', () => {
    expect(parseSerials('SN000001, SN000002;SN000003\nSN000001').serials).toEqual([
      'SN000001',
      'SN000002',
      'SN000003',
    ]);
  });

  it('expands ranges and keeps the zero padding', () => {
    expect(parseSerials('SN000008..SN000011').serials).toEqual([
      'SN000008',
      'SN000009',
      'SN000010',
      'SN000011',
    ]);
  });

  it('mixes ranges and single serials', () => {
    expect(parseSerials('GL000001..GL000003 GL000010').serials).toEqual([
      'GL000001',
      'GL000002',
      'GL000003',
      'GL000010',
    ]);
  });

  it('rejects ranges with different prefixes or widths', () => {
    expect(parseSerials('SN000001..XX000005').error).toMatch(/not a range/);
    expect(parseSerials('SN01..SN0005').error).toMatch(/not a range/);
  });

  it('rejects backwards ranges', () => {
    expect(parseSerials('SN000009..SN000001').error).toMatch(/backwards/);
  });

  it('enforces the per-event limit', () => {
    expect(parseSerials('SN000001..SN000011', 10).error).toMatch(/At most 10/);
    expect(parseSerials('SN000001..SN000010', 10).serials).toHaveLength(10);
  });
});

describe('summariseSerials', () => {
  it('lists up to three serial numbers and shortens longer lists', () => {
    expect(summariseSerials(['A', 'B', 'C'])).toBe('A, B, C');
    expect(summariseSerials(['A', 'B', 'C', 'D'])).toBe('A … D');
  });
});
