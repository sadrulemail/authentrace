import { ed25519 } from '@noble/curves/ed25519.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { fromBase64Url, fromHex, toBase64Url, toHex, type Hex } from './encoding.js';
import { sha256Hex } from './hash.js';

/** An Ed25519 key pair, both halves hex encoded (32 bytes each). */
export interface KeyPair {
  publicKey: Hex;
  secretKey: Hex;
}

/**
 * Domain separation tags. A signature made for one purpose can never be replayed as a
 * signature for another, because the signed bytes always start with a different tag.
 */
export const SIGNING_DOMAIN = {
  event: 'authentrace/event/v1',
  item: 'authentrace/item/v1',
} as const;

export function generateKeyPair(): KeyPair {
  const { secretKey, publicKey } = ed25519.keygen();
  return { secretKey: toHex(secretKey), publicKey: toHex(publicKey) };
}

export function publicKeyFromSecret(secretKey: Hex): Hex {
  return toHex(ed25519.getPublicKey(fromHex(secretKey)));
}

/** Short, human-comparable fingerprint of a public key, e.g. `3F9A-01C2-77DE-B410`. */
export function keyFingerprint(publicKey: Hex): string {
  const digest = sha256Hex(fromHex(publicKey)).slice(2, 18).toUpperCase();
  return digest.match(/.{4}/g)!.join('-');
}

function signBytes(message: Uint8Array, secretKey: Hex): Uint8Array {
  return ed25519.sign(message, fromHex(secretKey));
}

function verifyBytes(signature: Uint8Array, message: Uint8Array, publicKey: Hex): boolean {
  try {
    return ed25519.verify(signature, message, fromHex(publicKey));
  } catch {
    return false;
  }
}

function eventMessage(eventHash: Hex): Uint8Array {
  return utf8ToBytes(`${SIGNING_DOMAIN.event}|${eventHash}`);
}

/** Signs a supply chain event hash. Returns a hex-encoded 64-byte Ed25519 signature. */
export function signEventHash(eventHash: Hex, secretKey: Hex): Hex {
  return toHex(signBytes(eventMessage(eventHash), secretKey));
}

export function verifyEventSignature(eventHash: Hex, signature: string, publicKey: Hex): boolean {
  try {
    return verifyBytes(fromHex(signature), eventMessage(eventHash), publicKey);
  } catch {
    return false;
  }
}

/** The exact bytes a manufacturer signs for one serialised unit. */
export function itemCodeMessage(gtin: string, lot: string, serial: string): string {
  return `${SIGNING_DOMAIN.item}|${gtin}|${lot}|${serial}`;
}

/**
 * Signs the identity printed in a unit's QR code. The result (base64url, 86 characters)
 * travels in the QR URL, so anyone holding the manufacturer's public key can prove the code
 * was issued by that manufacturer, without asking our server.
 */
export function signItemCode(gtin: string, lot: string, serial: string, secretKey: Hex): string {
  return toBase64Url(signBytes(utf8ToBytes(itemCodeMessage(gtin, lot, serial)), secretKey));
}

export function verifyItemCode(
  gtin: string,
  lot: string,
  serial: string,
  signature: string,
  publicKey: Hex,
): boolean {
  try {
    return verifyBytes(fromBase64Url(signature), utf8ToBytes(itemCodeMessage(gtin, lot, serial)), publicKey);
  } catch {
    return false;
  }
}
