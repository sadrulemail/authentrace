import { describe, expect, it } from 'vitest';
import {
  buildDigitalLink,
  completeGtin,
  gtinCheckDigit,
  isValidGtin,
  isValidLotOrSerial,
  normalizeGtin,
  parseProductCode,
} from '../src/index.js';

describe('GTIN', () => {
  it('computes GS1 check digits', () => {
    expect(gtinCheckDigit('950600013435')).toBe(2); // GS1 example 9506000134352
    expect(gtinCheckDigit('400638133393')).toBe(1); // 4006381333931
    expect(completeGtin('629104150021')).toBe('06291041500213');
  });

  it('validates every GTIN length', () => {
    expect(isValidGtin('9506000134352')).toBe(true);
    expect(isValidGtin('09506000134352')).toBe(true);
    expect(isValidGtin('96385074')).toBe(true);
    expect(isValidGtin('036000291452')).toBe(true);
    expect(isValidGtin('9506000134353')).toBe(false);
    expect(isValidGtin('95060001343')).toBe(false);
    expect(isValidGtin('95060001343a2')).toBe(false);
  });

  it('normalises to 14 digits', () => {
    expect(normalizeGtin('9506000134352')).toBe('09506000134352');
    expect(() => normalizeGtin('1234')).toThrow(RangeError);
  });
});

describe('lot and serial values', () => {
  it('accepts the URL-safe subset of GS1 character set 82', () => {
    expect(isValidLotOrSerial('LOT-2026.A_1')).toBe(true);
    expect(isValidLotOrSerial('-LOT')).toBe(false);
    expect(isValidLotOrSerial('LOT/1')).toBe(false);
    expect(isValidLotOrSerial('X'.repeat(21))).toBe(false);
  });
});

describe('GS1 Digital Link', () => {
  const identity = { gtin: '9506000134352', lot: 'LOT-24A', serial: 'SN000123' };

  it('builds a resolvable URI with the signature in the query string', () => {
    expect(buildDigitalLink('https://verify.example.com/', identity, 'abc_-')).toBe(
      'https://verify.example.com/01/09506000134352/10/LOT-24A/21/SN000123?sig=abc_-',
    );
  });

  it('parses what it builds', () => {
    expect(parseProductCode(buildDigitalLink('https://verify.example.com', identity, 'sig123'))).toEqual({
      gtin: '09506000134352',
      lot: 'LOT-24A',
      serial: 'SN000123',
      signature: 'sig123',
      format: 'digital-link',
    });
  });

  it('parses a bare path and URIs on other resolvers', () => {
    expect(parseProductCode('/01/09506000134352/10/L1/21/S1')).toMatchObject({ lot: 'L1', serial: 'S1' });
    expect(parseProductCode('https://id.gs1.org/01/9506000134352')).toEqual({
      gtin: '09506000134352',
      format: 'digital-link',
    });
  });

  it('rejects invalid input', () => {
    expect(parseProductCode('')).toBeNull();
    expect(parseProductCode('https://example.com/products/1')).toBeNull();
    expect(parseProductCode('https://example.com/01/09506000134353/10/L1')).toBeNull();
  });
});

describe('GS1 element strings (DataMatrix)', () => {
  it('parses the bracketed human-readable form', () => {
    expect(parseProductCode('(01)09506000134352(17)271200(10)LOT-24A(21)SN1')).toEqual({
      gtin: '09506000134352',
      lot: 'LOT-24A',
      serial: 'SN1',
      expiry: '2027-12-31',
      format: 'element-string',
    });
  });

  it('parses raw scanner output with FNC1 group separators', () => {
    expect(parseProductCode(']d201095060001343521727063010LOT-24A\u001d21SN1')).toEqual({
      gtin: '09506000134352',
      lot: 'LOT-24A',
      serial: 'SN1',
      expiry: '2027-06-30',
      format: 'element-string',
    });
  });
});
