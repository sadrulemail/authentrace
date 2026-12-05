import { describe, expect, it } from 'vitest';
import { pathFromFields, pathFromScan, verifyPath } from './code';

describe('verifyPath', () => {
  it('builds the GS1 Digital Link path and encodes the signature', () => {
    expect(
      verifyPath({ gtin: '00200001000010', lot: 'NPC-2611A', serial: 'SN000001', signature: 'ab+/=' }),
    ).toBe('/01/00200001000010/10/NPC-2611A/21/SN000001?sig=ab%2B%2F%3D');
  });

  it('leaves the query string out without a signature', () => {
    expect(verifyPath({ gtin: '00200001000010', lot: 'L1', serial: 'S1' })).toBe(
      '/01/00200001000010/10/L1/21/S1',
    );
  });
});

describe('pathFromScan', () => {
  it('accepts a Digital Link URL from any verifier domain', () => {
    expect(pathFromScan('https://id.example.com/01/00200001000010/10/LOT1/21/SN9?sig=abc')).toBe(
      '/01/00200001000010/10/LOT1/21/SN9?sig=abc',
    );
  });

  it('accepts a GS1 element string from a DataMatrix', () => {
    expect(pathFromScan('(01)00200001000010(17)271231(10)LOT1(21)SN9')).toBe(
      '/01/00200001000010/10/LOT1/21/SN9',
    );
  });

  it('rejects codes that do not identify one serialised unit', () => {
    expect(pathFromScan('(01)00200001000010')).toBeNull();
    expect(pathFromScan('hello world')).toBeNull();
  });
});

describe('pathFromFields', () => {
  it('pads a GTIN-13 to 14 digits', () => {
    expect(pathFromFields('0200001000010', ' LOT1 ', 'SN9')).toBe('/01/00200001000010/10/LOT1/21/SN9');
  });

  it('rejects a GTIN with a wrong check digit or missing parts', () => {
    expect(pathFromFields('0200001000011', 'LOT1', 'SN9')).toBeNull();
    expect(pathFromFields('0200001000010', '', 'SN9')).toBeNull();
  });
});
