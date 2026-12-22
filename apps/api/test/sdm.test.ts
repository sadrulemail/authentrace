import { describe, expect, it } from 'vitest';
import { aesCmac, createSunMessage, decryptPiccData, verifySunMessage } from '../src/lib/sdm.js';

const hex = (value: string) => Buffer.from(value, 'hex');

describe('AES-CMAC (RFC 4493 test vectors)', () => {
  const key = hex('2b7e151628aed2a6abf7158809cf4f3c');
  const message = hex(
    '6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51' +
      '30c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710',
  );

  it.each([
    [0, 'bb1d6929e95937287fa37d129b756746'],
    [16, '070a16b46b4d4144f79bdd9dd04a287c'],
    [40, 'dfa66747de9ae63030ca32611497c827'],
    [64, '51f0bebf7e3b9d92fc49741779363cfe'],
  ])('%i-byte message', (length, mac) => {
    expect(aesCmac(key, message.subarray(0, length)).toString('hex')).toBe(mac);
  });
});

describe('NTAG 424 DNA secure messages (NXP AN12196 example)', () => {
  const zero = Buffer.alloc(16);
  const picc = 'EF963FF7828658A599F3041510671E88';
  const cmac = '94EED9EE65337086';

  it('decrypts the tag data to its UID and tap counter', () => {
    expect(decryptPiccData(zero, picc)).toEqual({ uid: '04DE5F1EACC040', counter: 61 });
  });

  it('accepts the genuine message code and nothing else', () => {
    expect(verifySunMessage(picc, cmac, zero, () => zero)).toEqual({ uid: '04DE5F1EACC040', counter: 61 });
    expect(verifySunMessage(picc, '94EED9EE65337087', zero, () => zero)).toBeNull();
    expect(verifySunMessage(picc, cmac, Buffer.alloc(16, 1), () => zero)).toBeNull();
    expect(verifySunMessage(picc, cmac, zero, () => Buffer.alloc(16, 1))).toBeNull();
    expect(verifySunMessage(picc, cmac, zero, () => null)).toBeNull();
    expect(verifySunMessage('not hex', cmac, zero, () => zero)).toBeNull();
  });

  it('creates the same message a tag would', () => {
    expect(createSunMessage(zero, zero, '04DE5F1EACC040', 61).cmac).toBe(cmac);
    const next = createSunMessage(zero, zero, '04DE5F1EACC040', 62);
    expect(verifySunMessage(next.piccData, next.cmac, zero, () => zero)).toEqual({
      uid: '04DE5F1EACC040',
      counter: 62,
    });
    expect(() => createSunMessage(zero, zero, '04DE5F', 1)).toThrow();
    expect(() => createSunMessage(zero, zero, '04DE5F1EACC040', 0x1000000)).toThrow();
  });
});
