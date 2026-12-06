/**
 * GS1 identifiers: GTIN check digits, GS1 Digital Link URIs (what the QR code carries) and
 * GS1 element strings (what a pharmaceutical DataMatrix carries).
 *
 * References: GS1 General Specifications §7.9 (check digit), GS1 Digital Link Standard 1.3.
 */

export interface ItemIdentity {
  /** 14-digit GTIN (shorter GTINs are left-padded with zeros). */
  gtin: string;
  /** Batch / lot number (GS1 AI 10). */
  lot: string;
  /** Serial number (GS1 AI 21). */
  serial: string;
}

export interface ParsedProductCode {
  gtin: string;
  lot?: string;
  serial?: string;
  /** Expiry date from AI 17, ISO `YYYY-MM-DD`. */
  expiry?: string;
  /** Manufacturer signature carried in a Digital Link query string. */
  signature?: string;
  format: 'digital-link' | 'element-string';
}

/**
 * Lot and serial values accepted by this platform: a URL-safe subset of GS1 character set 82
 * (letters, digits, `.`, `_`, `-`), 1 to 20 characters, starting with a letter or digit.
 */
export const LOT_SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/;

export function isValidLotOrSerial(value: string): boolean {
  return LOT_SERIAL_PATTERN.test(value);
}

/** GS1 mod-10 check digit for the digits that precede it. */
export function gtinCheckDigit(body: string): number {
  if (!/^\d+$/.test(body)) throw new TypeError('A GTIN contains digits only');
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = body.charCodeAt(body.length - 1 - i) - 48;
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** True for a GTIN-8, -12, -13 or -14 whose check digit is correct. */
export function isValidGtin(gtin: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(gtin)) return false;
  return gtinCheckDigit(gtin.slice(0, -1)) === gtin.charCodeAt(gtin.length - 1) - 48;
}

/** Validates a GTIN and returns its 14-digit form. */
export function normalizeGtin(gtin: string): string {
  const trimmed = gtin.trim();
  if (!isValidGtin(trimmed)) throw new RangeError(`"${gtin}" is not a valid GTIN`);
  return trimmed.padStart(14, '0');
}

/**
 * Serial Shipping Container Code (GS1 AI 00): the identity of a case or pallet. 18 digits: an
 * extension digit, the GS1 Company Prefix, a serial reference and a mod-10 check digit
 * (GS1 General Specifications §2.2.1).
 */
export function isValidSscc(sscc: string): boolean {
  return /^\d{18}$/.test(sscc) && gtinCheckDigit(sscc.slice(0, 17)) === sscc.charCodeAt(17) - 48;
}

/** Builds an SSCC from an extension digit, a GS1 Company Prefix (6-12 digits) and a serial reference. */
export function buildSscc(
  extension: number,
  companyPrefix: string,
  serialReference: bigint | number,
): string {
  if (!Number.isInteger(extension) || extension < 0 || extension > 9) {
    throw new RangeError('The extension digit is 0 to 9');
  }
  if (!/^\d{6,12}$/.test(companyPrefix)) throw new RangeError('A GS1 Company Prefix has 6 to 12 digits');
  const width = 16 - companyPrefix.length;
  const reference = BigInt(serialReference);
  if (reference < 0n || reference >= 10n ** BigInt(width)) {
    throw new RangeError(`The serial reference must fit in ${width} digits`);
  }
  const body = `${extension}${companyPrefix}${reference.toString().padStart(width, '0')}`;
  return `${body}${gtinCheckDigit(body)}`;
}

/** The GS1 Digital Link URI of a case or pallet, as EPCIS 2.0 accepts it. */
export function ssccDigitalLink(sscc: string, baseUrl = 'https://id.gs1.org'): string {
  return `${baseUrl.replace(/\/+$/, '')}/00/${sscc}`;
}

/** Appends the check digit to a GTIN body (7, 11, 12 or 13 digits) and returns the 14-digit GTIN. */
export function completeGtin(body: string): string {
  if (!/^(\d{7}|\d{11}|\d{12}|\d{13})$/.test(body)) {
    throw new RangeError('A GTIN body has 7, 11, 12 or 13 digits');
  }
  return `${body}${gtinCheckDigit(body)}`.padStart(14, '0');
}

/**
 * Builds the GS1 Digital Link URI printed in the QR code, e.g.
 * `https://verify.example.com/01/09506000134352/10/LOT-24A/21/000123?sig=…`.
 * Any phone camera opens it; the verification page reads the identifiers back from the path.
 */
export function buildDigitalLink(baseUrl: string, identity: ItemIdentity, signature?: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  const path = `/01/${normalizeGtin(identity.gtin)}/10/${encodeURIComponent(identity.lot)}/21/${encodeURIComponent(identity.serial)}`;
  return signature ? `${base}${path}?sig=${encodeURIComponent(signature)}` : `${base}${path}`;
}

function parseDigitalLink(input: string): ParsedProductCode | null {
  let url: URL;
  try {
    url = new URL(input, 'https://resolver.invalid');
  } catch {
    return null;
  }
  let segments: string[];
  try {
    segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const start = segments.indexOf('01');
  if (start === -1) return null;
  const pairs = new Map<string, string>();
  for (let i = start; i + 1 < segments.length; i += 2) pairs.set(segments[i]!, segments[i + 1]!);
  const gtin = pairs.get('01');
  if (!gtin || !isValidGtin(gtin)) return null;
  const result: ParsedProductCode = { gtin: gtin.padStart(14, '0'), format: 'digital-link' };
  const lot = pairs.get('10');
  const serial = pairs.get('21');
  const signature = url.searchParams.get('sig');
  if (lot) result.lot = lot;
  if (serial) result.serial = serial;
  if (signature) result.signature = signature;
  return result;
}

/** AI 17 `YYMMDD` to ISO. Day `00` means the last day of the month (GS1 §7.12). */
function expiryToIso(yymmdd: string): string | undefined {
  if (!/^\d{6}$/.test(yymmdd)) return undefined;
  const year = 2000 + Number(yymmdd.slice(0, 2));
  const month = Number(yymmdd.slice(2, 4));
  let day = Number(yymmdd.slice(4, 6));
  if (month < 1 || month > 12) return undefined;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day === 0) day = lastDay;
  if (day > lastDay) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const FIXED_LENGTH_AIS: Record<string, number> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '11': 6,
  '13': 6,
  '15': 6,
  '17': 6,
};
const VARIABLE_LENGTH_AIS = new Set(['10', '21']);
const GROUP_SEPARATOR = '\u001d';

function elementsToCode(elements: Map<string, string>): ParsedProductCode | null {
  const gtin = elements.get('01');
  if (!gtin || !isValidGtin(gtin)) return null;
  const result: ParsedProductCode = { gtin, format: 'element-string' };
  const lot = elements.get('10');
  const serial = elements.get('21');
  const expiry = elements.get('17');
  if (lot) result.lot = lot;
  if (serial) result.serial = serial;
  if (expiry) {
    const iso = expiryToIso(expiry);
    if (iso) result.expiry = iso;
  }
  return result;
}

/** `(01)09506000134352(17)271231(10)LOT-24A(21)000123` — the human-readable form. */
function parseBracketed(input: string): ParsedProductCode | null {
  const elements = new Map<string, string>();
  const pattern = /\((\d{2,4})\)([^(]*)/g;
  for (const match of input.matchAll(pattern)) elements.set(match[1]!, match[2]!.trim());
  return elements.size ? elementsToCode(elements) : null;
}

/** `]d2010950600013435217271231 10LOT-24A<GS>21000123` — raw scanner output with FNC1 separators. */
function parseRaw(input: string): ParsedProductCode | null {
  let rest = input.replace(/^\][A-Za-z]\d/, '');
  const elements = new Map<string, string>();
  while (rest.length >= 2) {
    if (rest.startsWith(GROUP_SEPARATOR)) {
      rest = rest.slice(1);
      continue;
    }
    const ai = rest.slice(0, 2);
    rest = rest.slice(2);
    const fixed = FIXED_LENGTH_AIS[ai];
    if (fixed !== undefined) {
      elements.set(ai, rest.slice(0, fixed));
      rest = rest.slice(fixed);
    } else if (VARIABLE_LENGTH_AIS.has(ai)) {
      const end = rest.indexOf(GROUP_SEPARATOR);
      const value = end === -1 ? rest : rest.slice(0, end);
      elements.set(ai, value.slice(0, 20));
      rest = end === -1 ? '' : rest.slice(end + 1);
    } else {
      break;
    }
  }
  return elements.size ? elementsToCode(elements) : null;
}

/**
 * Reads whatever a scanner or a person hands us: a Digital Link URL or path, a bracketed
 * element string, or raw DataMatrix data with FNC1 separators. Returns null when no valid
 * GTIN can be found.
 */
export function parseProductCode(input: string): ParsedProductCode | null {
  const text = input.trim();
  if (!text) return null;
  if (text.startsWith('(')) return parseBracketed(text);
  if (/^(\][A-Za-z]\d)?\d{2}/.test(text) && !text.includes('/')) return parseRaw(text);
  return parseDigitalLink(text);
}
