import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

/** A 0x-prefixed, lowercase hexadecimal string, the same shape as an EVM `bytes`/`bytes32` value. */
export type Hex = `0x${string}`;

export function toHex(bytes: Uint8Array): Hex {
  return `0x${bytesToHex(bytes)}`;
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new TypeError('Invalid hex string');
  }
  return hexToBytes(clean.toLowerCase());
}

/** True for a 0x-prefixed lowercase 32-byte hex value (a SHA-256 or keccak-256 digest). */
export function isHash32(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value);
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = new Map([...B64URL].map((char, index) => [char, index]));

/** RFC 4648 §5 base64url without padding. Used to keep signatures short inside QR URLs. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += B64URL[(triple >> 18) & 63]! + B64URL[(triple >> 12) & 63]!;
    if (b1 !== undefined) out += B64URL[(triple >> 6) & 63]!;
    if (b2 !== undefined) out += B64URL[triple & 63]!;
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new TypeError('Invalid base64url string');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = B64URL_LOOKUP.get(char);
    if (value === undefined) throw new TypeError('Invalid base64url string');
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}
