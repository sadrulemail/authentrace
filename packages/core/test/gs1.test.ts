import { describe, expect, it } from 'vitest';
import {
  buildDigitalLink,
  buildSscc,
  completeGtin,
  gtinCheckDigit,
  isValidGtin,
  isValidLotOrSerial,
  isValidSscc,
  LINK_TYPE_LABELS,
  linkTypeIri,
  normalizeGtin,
  parseLinkType,
  parseProductCode,
  PLATFORM_LINK_TYPES,
  PRODUCT_LINK_TYPES,
  ssccDigitalLink,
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

describe('Digital Link resolver link types', () => {
  it('reads every spelling clients use for a link type', () => {
    expect(parseLinkType('gs1:pip')).toBe('pip');
    expect(parseLinkType('https://ref.gs1.org/voc/epil')).toBe('epil');
    expect(parseLinkType('https://gs1.org/voc/certificationInfo')).toBe('certificationInfo');
    expect(parseLinkType('http://gs1.org/voc/defaultLink')).toBe('defaultLink');
    expect(parseLinkType(' safetyInfo ')).toBe('safetyInfo');
  });

  it('rejects names outside the vocabulary and inherited object keys', () => {
    expect(parseLinkType('gs1:leaflet')).toBeNull();
    expect(parseLinkType('gs1:toString')).toBeNull();
    expect(parseLinkType('constructor')).toBeNull();
    expect(parseLinkType('https://example.com/voc/pip')).toBeNull();
    expect(parseLinkType('linkset')).toBeNull();
  });

  it('labels and expands every published link type', () => {
    for (const type of [...PRODUCT_LINK_TYPES, ...PLATFORM_LINK_TYPES]) {
      expect(LINK_TYPE_LABELS[type]).toEqual(expect.any(String));
      expect(linkTypeIri(type)).toBe(`https://ref.gs1.org/voc/${type}`);
    }
  });
});

describe('SSCC (cases and pallets)', () => {
  it('validates the check digit, as in the GS1 General Specifications examples', () => {
    expect(isValidSscc('006141411234567890')).toBe(true);
    expect(isValidSscc('106141411234567897')).toBe(true);
    expect(isValidSscc('006141411234567891')).toBe(false);
    expect(isValidSscc('06141411234567890')).toBe(false);
    expect(isValidSscc('0061414112345678ab')).toBe(false);
  });

  it('builds SSCCs from a company prefix and a serial reference', () => {
    expect(buildSscc(0, '0614141', 123456789)).toBe('006141411234567890');
    expect(buildSscc(1, '0614141', 123456789n)).toBe('106141411234567897');
    const sscc = buildSscc(0, '0200001', 1);
    expect(sscc).toBe('002000010000000010');
    expect(isValidSscc(sscc)).toBe(true);
    expect(() => buildSscc(0, '0200001', 10n ** 9n)).toThrow(RangeError);
    expect(() => buildSscc(10, '0200001', 1)).toThrow(RangeError);
    expect(() => buildSscc(0, '12345', 1)).toThrow(RangeError);
    expect(ssccDigitalLink(sscc)).toBe('https://id.gs1.org/00/002000010000000010');
  });
});
