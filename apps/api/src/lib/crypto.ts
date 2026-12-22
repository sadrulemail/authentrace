import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

// OWASP Password Storage Cheat Sheet: N=2^14, r=8, p=5 matches its N=2^17, p=1 baseline at 16 MiB of memory.
const SCRYPT_PARAMS = { N: 16_384, r: 8, p: 5 } as const;
const SCRYPT_KEY_LENGTH = 64;

function scryptAsync(
  password: string,
  salt: Buffer,
  length: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, length, { ...options, maxmem: 64 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** scrypt password hash, self-describing: `scrypt$N$r$p$salt$hash` (salt and hash base64). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS);
  const { N, r, p } = SCRYPT_PARAMS;
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Unambiguous alphabet for printed codes: no 0/O, no 1/I. 32 symbols, so a byte maps without bias. */
const PIN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizePin(pin: string): string {
  return pin.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** A random code from the unambiguous alphabet, in groups of five: `XXXXX-XXXXX` for 10 symbols (50 bits). */
export function randomCode(length: number): string {
  const bytes = randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i++) code += PIN_ALPHABET[bytes[i]! & 31];
  return code.match(/.{1,5}/g)!.join('-');
}

/** Upper case, without separators, as `randomCode` codes are compared. */
export function normalizeCode(code: string): string {
  return normalizePin(code);
}

/**
 * Everything the platform derives from its single master key (KEY_ENCRYPTION_KEY), each with
 * its own HKDF sub-key so one use can never leak into another:
 *
 * - encryption of organisations' Ed25519 signing keys at rest (AES-256-GCM)
 * - the one-time scratch-off PIN of every unit (HMAC, so PINs never need to be stored)
 * - salted hashes of consumers' anonymous device ids (HMAC, so raw ids are never stored)
 * - short-lived signed tokens, such as the challenge between password and second factor
 * - hashes of two-factor recovery codes, API keys, owner keys and transfer codes (HMAC)
 * - the AES keys of secure NFC tags (NTAG 424 DNA), so tag keys never need to be stored
 */
export class KeyVault {
  private readonly encryptionKey: Buffer;
  private readonly pinKey: Buffer;
  private readonly deviceKey: Buffer;
  private readonly tokenKey: Buffer;
  private readonly secretHashKey: Buffer;
  private readonly nfcKey: Buffer;

  constructor(masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('The master key must be 32 bytes');
    const derive = (info: string) => Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), info, 32));
    this.encryptionKey = derive('authentrace/secret-keys/v1');
    this.pinKey = derive('authentrace/pin/v1');
    this.deviceKey = derive('authentrace/device/v1');
    this.tokenKey = derive('authentrace/tokens/v1');
    this.secretHashKey = derive('authentrace/secret-hash/v1');
    this.nfcKey = derive('authentrace/nfc/v1');
  }

  /**
   * AES-128 keys for an organisation's secure NFC tags. The SDMMetaReadKey decrypts the UID and
   * counter before the tag is known, so it is one per organisation; the SDMFileReadKey that signs
   * each tap is diversified per tag UID, so one tag's key says nothing about another's.
   */
  nfcKeys(orgId: string, uid: string): { metaReadKey: Buffer; fileReadKey: Buffer } {
    const key = (label: string) => createHmac('sha256', this.nfcKey).update(label).digest().subarray(0, 16);
    return { metaReadKey: key(`meta|${orgId}`), fileReadKey: key(`file|${orgId}|${uid.toUpperCase()}`) };
  }

  /**
   * A compact signed token `<claims>.<mac>` (base64url) for one `purpose`, valid for `ttlSeconds`.
   * The purpose is part of the MAC, so a token issued for one use is worthless for another.
   */
  signToken(purpose: string, claims: Record<string, string | number>, ttlSeconds: number): string {
    const body = Buffer.from(
      JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + ttlSeconds }),
    ).toString('base64url');
    const mac = createHmac('sha256', this.tokenKey).update(`${purpose}.${body}`).digest('base64url');
    return `${body}.${mac}`;
  }

  /** The claims of a valid, unexpired token for `purpose`, or null. */
  verifyToken(purpose: string, token: string): Record<string, unknown> | null {
    const [body, mac, extra] = token.split('.');
    if (!body || !mac || extra !== undefined) return null;
    const expected = createHmac('sha256', this.tokenKey).update(`${purpose}.${body}`).digest();
    const actual = Buffer.from(mac, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    try {
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
      return typeof claims.exp === 'number' && claims.exp * 1000 > Date.now() ? claims : null;
    } catch {
      return null;
    }
  }

  /** Keyed hash of a high-entropy secret (recovery code, API key) for storage and lookup. */
  secretHash(scope: string, secret: string): string {
    return createHmac('sha256', this.secretHashKey).update(`${scope}|${secret}`).digest('hex');
  }

  /** AES-256-GCM envelope: `v1.<iv>.<tag>.<ciphertext>`, base64url parts. */
  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', iv, tag, ciphertext]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  decrypt(envelope: string): string {
    const [version, iv, tag, ciphertext] = envelope.split('.');
    if (version !== 'v1' || !iv || !tag || !ciphertext) throw new Error('Unsupported key envelope');
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString(
      'utf8',
    );
  }

  /** The 8-character PIN printed under a unit's scratch panel, formatted `XXXX-XXXX` (40 bits). */
  itemPin(itemId: string): string {
    const digest = createHmac('sha256', this.pinKey).update(`pin|${itemId}`).digest();
    let pin = '';
    for (let i = 0; i < 8; i++) pin += PIN_ALPHABET[digest[i]! & 31];
    return `${pin.slice(0, 4)}-${pin.slice(4)}`;
  }

  verifyPin(itemId: string, candidate: string): boolean {
    const expected = Buffer.from(normalizePin(this.itemPin(itemId)));
    const actual = Buffer.from(normalizePin(candidate));
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  deviceHash(deviceId: string): string {
    return createHmac('sha256', this.deviceKey).update(deviceId).digest('hex');
  }
}
