import { createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';

/**
 * NXP NTAG 424 DNA Secure Unique NFC (SUN) messages, as specified in NXP application note
 * AN12196 ("NTAG 424 DNA and NTAG 424 DNA TagTamper features and hints").
 *
 * On every tap the tag fills two placeholders in the URL it serves:
 * - `picc_data`: its UID and read counter, AES-128-CBC encrypted (zero IV) with the
 *   SDMMetaReadKey, as 32 hex characters;
 * - `cmac`: an 8-byte AES-CMAC computed with a session key derived from the SDMFileReadKey, the
 *   UID and the counter, as 16 hex characters.
 *
 * The counter goes up on every tap, so each URL is good once: a copied link, or a cloned tag
 * that replays one, shows an old counter. Without the keys nobody can make a new valid pair.
 */

const BLOCK = 16;
const ZERO_IV = Buffer.alloc(BLOCK);
/** Rb for a 128-bit block cipher (NIST SP 800-38B). */
const RB = 0x87;

/** PICCDataTag: UID mirrored (bit 7), read counter mirrored (bit 6), 7-byte UID (bits 0-3). */
const PICC_DATA_TAG = 0xc7;
/** Session vector prefix for KSesSDMFileReadMAC (AN12196 §4.4). */
const SV2_PREFIX = Buffer.from([0x3c, 0xc3, 0x00, 0x01, 0x00, 0x80]);

export const NFC_UID_PATTERN = /^[0-9A-F]{14}$/;
/** The read counter is 3 bytes: a tag stops serving SUN messages after this many reads. */
export const MAX_READ_COUNTER = 0xffffff;

function aesEcbEncrypt(key: Buffer, block: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function shiftLeft(block: Buffer): Buffer {
  const out = Buffer.alloc(block.length);
  let carry = 0;
  for (let i = block.length - 1; i >= 0; i--) {
    const byte = block[i]!;
    out[i] = ((byte << 1) & 0xff) | carry;
    carry = byte >> 7;
  }
  return out;
}

function subkey(block: Buffer): Buffer {
  const shifted = shiftLeft(block);
  if (block[0]! & 0x80) shifted[BLOCK - 1]! ^= RB;
  return shifted;
}

/** AES-128-CMAC (RFC 4493). */
export function aesCmac(key: Buffer, message: Buffer): Buffer {
  if (key.length !== BLOCK) throw new Error('AES-128 needs a 16-byte key');
  const k1 = subkey(aesEcbEncrypt(key, Buffer.alloc(BLOCK)));
  const k2 = subkey(k1);
  const blocks = Math.max(1, Math.ceil(message.length / BLOCK));
  const complete = message.length > 0 && message.length % BLOCK === 0;
  const last = Buffer.alloc(BLOCK);
  const tail = message.subarray((blocks - 1) * BLOCK);
  tail.copy(last);
  if (!complete) last[tail.length] = 0x80;
  const finalKey = complete ? k1 : k2;
  for (let i = 0; i < BLOCK; i++) last[i]! ^= finalKey[i]!;

  let state: Buffer = Buffer.alloc(BLOCK);
  for (let b = 0; b < blocks - 1; b++) {
    const block = message.subarray(b * BLOCK, (b + 1) * BLOCK);
    for (let i = 0; i < BLOCK; i++) state[i]! ^= block[i]!;
    state = aesEcbEncrypt(key, state);
  }
  for (let i = 0; i < BLOCK; i++) state[i]! ^= last[i]!;
  return aesEcbEncrypt(key, state);
}

/** The 8-byte MAC NTAG 424 DNA sends: the odd-numbered bytes of the full CMAC. */
function truncate(mac: Buffer): Buffer {
  const out = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) out[i] = mac[i * 2 + 1]!;
  return out;
}

function counterBytes(counter: number): Buffer {
  // Least significant byte first, as the tag mirrors it.
  return Buffer.from([counter & 0xff, (counter >> 8) & 0xff, (counter >> 16) & 0xff]);
}

function sessionMacKey(fileReadKey: Buffer, uid: Buffer, counter: number): Buffer {
  return aesCmac(fileReadKey, Buffer.concat([SV2_PREFIX, uid, counterBytes(counter)]));
}

/** The SDMMAC over empty dynamic file data (SDMMACInputOffset equal to SDMMACOffset). */
export function sdmMac(fileReadKey: Buffer, uid: Buffer, counter: number): Buffer {
  return truncate(aesCmac(sessionMacKey(fileReadKey, uid, counter), Buffer.alloc(0)));
}

export interface SunReading {
  /** 7-byte UID, upper-case hex. */
  uid: string;
  counter: number;
}

/** Decrypts `picc_data`. Null when it is not a UID-and-counter record (wrong key or not a tag's). */
export function decryptPiccData(metaReadKey: Buffer, piccDataHex: string): SunReading | null {
  if (!/^[0-9A-Fa-f]{32}$/.test(piccDataHex)) return null;
  const decipher = createDecipheriv('aes-128-cbc', metaReadKey, ZERO_IV);
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(Buffer.from(piccDataHex, 'hex')), decipher.final()]);
  if (plain[0] !== PICC_DATA_TAG) return null;
  const uid = plain.subarray(1, 8);
  const counter = plain[8]! | (plain[9]! << 8) | (plain[10]! << 16);
  return { uid: uid.toString('hex').toUpperCase(), counter };
}

/**
 * Checks a SUN message: decrypts the PICC data with the meta read key, then recomputes the MAC
 * with the file read key of the tag the UID names. Returns the UID and counter only if both hold.
 */
export function verifySunMessage(
  piccDataHex: string,
  cmacHex: string,
  metaReadKey: Buffer,
  fileReadKeyFor: (uid: string) => Buffer | null,
): SunReading | null {
  if (!/^[0-9A-Fa-f]{16}$/.test(cmacHex)) return null;
  const reading = decryptPiccData(metaReadKey, piccDataHex);
  if (!reading) return null;
  const fileReadKey = fileReadKeyFor(reading.uid);
  if (!fileReadKey) return null;
  const expected = sdmMac(fileReadKey, Buffer.from(reading.uid, 'hex'), reading.counter);
  const actual = Buffer.from(cmacHex, 'hex');
  return timingSafeEqual(expected, actual) ? reading : null;
}

/**
 * What a tag would put in its URL for one tap. Used by the demo data and the tests; real tags
 * compute it themselves. The 5 padding bytes are random on a real tag; any value decrypts alike.
 */
export function createSunMessage(
  metaReadKey: Buffer,
  fileReadKey: Buffer,
  uidHex: string,
  counter: number,
  padding: Buffer = Buffer.alloc(5),
): { piccData: string; cmac: string } {
  const uid = Buffer.from(uidHex, 'hex');
  if (uid.length !== 7) throw new Error('An NTAG 424 DNA UID is 7 bytes');
  if (!Number.isInteger(counter) || counter < 0 || counter > MAX_READ_COUNTER) {
    throw new Error('The read counter is a 3-byte number');
  }
  const plain = Buffer.concat([
    Buffer.from([PICC_DATA_TAG]),
    uid,
    counterBytes(counter),
    padding.subarray(0, 5),
  ]);
  const cipher = createCipheriv('aes-128-cbc', metaReadKey, ZERO_IV);
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    piccData: encrypted.toString('hex').toUpperCase(),
    cmac: sdmMac(fileReadKey, uid, counter).toString('hex').toUpperCase(),
  };
}
