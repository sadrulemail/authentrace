import { describe, expect, it } from 'vitest';
import {
  canonicalize,
  fromBase64Url,
  fromHex,
  generateKeyPair,
  hashJson,
  keyFingerprint,
  lotKey,
  publicKeyFromSecret,
  sha256Hex,
  signEventHash,
  signItemCode,
  toBase64Url,
  toHex,
  verifyEventSignature,
  verifyItemCode,
} from '../src/index.js';

describe('canonicalize', () => {
  it('sorts keys and removes whitespace', () => {
    expect(canonicalize({ b: 1, a: [true, null, 'x'], c: { z: 1, y: 2 } })).toBe(
      '{"a":[true,null,"x"],"b":1,"c":{"y":2,"z":1}}',
    );
  });

  it('is independent of key insertion order', () => {
    expect(hashJson({ a: 1, b: { c: 2, d: 3 } })).toBe(hashJson({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('drops undefined members and serialises numbers like ECMAScript', () => {
    expect(canonicalize({ a: undefined, b: 1e21, c: 0.1, d: -0 })).toBe('{"b":1e+21,"c":0.1,"d":0}');
  });

  it('matches the RFC 8785 sorting of non-ASCII keys (UTF-16 code units)', () => {
    expect(canonicalize({ '\u20ac': 1, '\r': 2, '\ud83d\ude00': 3, '1': 4 })).toBe(
      '{"\\r":2,"1":4,"\u20ac":1,"\ud83d\ude00":3}',
    );
  });

  it('rejects values that have no JSON form', () => {
    expect(() => canonicalize(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalize(new Date())).toThrow(TypeError);
    expect(() => canonicalize(() => 1)).toThrow(TypeError);
  });
});

describe('encoding', () => {
  it('round-trips hex and base64url', () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(fromHex(toHex(bytes))).toEqual(bytes);
    for (let length = 0; length < 8; length++) {
      const slice = bytes.slice(0, length);
      expect(fromBase64Url(toBase64Url(slice))).toEqual(slice);
    }
    expect(toBase64Url(Uint8Array.from([251, 255]))).toBe('-_8');
  });

  it('rejects malformed input', () => {
    expect(() => fromHex('0xabc')).toThrow(TypeError);
    expect(() => fromHex('zz')).toThrow(TypeError);
    expect(() => fromBase64Url('a')).toThrow(TypeError);
    expect(() => fromBase64Url('ab+/')).toThrow(TypeError);
  });
});

describe('hashing', () => {
  it('produces the standard SHA-256 digest', () => {
    expect(sha256Hex('abc')).toBe('0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('derives the on-chain lot key from GTIN and lot', () => {
    expect(lotKey('09506000134352', 'LOT-1')).toMatch(/^0x[0-9a-f]{64}$/);
    expect(lotKey('09506000134352', 'LOT-1')).not.toBe(lotKey('09506000134352', 'LOT-2'));
  });
});

describe('Ed25519 signatures', () => {
  const keys = generateKeyPair();

  it('derives the public key from the secret key', () => {
    expect(publicKeyFromSecret(keys.secretKey)).toBe(keys.publicKey);
    expect(keyFingerprint(keys.publicKey)).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  });

  it('signs and verifies event hashes', () => {
    const hash = sha256Hex('event');
    const signature = signEventHash(hash, keys.secretKey);
    expect(verifyEventSignature(hash, signature, keys.publicKey)).toBe(true);
    expect(verifyEventSignature(sha256Hex('other'), signature, keys.publicKey)).toBe(false);
    expect(verifyEventSignature(hash, signature, generateKeyPair().publicKey)).toBe(false);
    expect(verifyEventSignature(hash, '0x1234', keys.publicKey)).toBe(false);
  });

  it('signs item codes compactly enough for a QR code', () => {
    const signature = signItemCode('09506000134352', 'LOT-1', 'SN0001', keys.secretKey);
    expect(signature).toHaveLength(86);
    expect(verifyItemCode('09506000134352', 'LOT-1', 'SN0001', signature, keys.publicKey)).toBe(true);
    expect(verifyItemCode('09506000134352', 'LOT-1', 'SN0002', signature, keys.publicKey)).toBe(false);
    expect(verifyItemCode('09506000134352', 'LOT-1', 'SN0001', 'not-a-signature', keys.publicKey)).toBe(
      false,
    );
  });

  it('keeps event and item signatures in separate domains', () => {
    const hash = sha256Hex('x');
    const eventSignature = signEventHash(hash, keys.secretKey);
    const asItem = toBase64Url(fromHex(eventSignature));
    expect(verifyItemCode('09506000134352', 'LOT-1', 'SN0001', asItem, keys.publicKey)).toBe(false);
  });
});
