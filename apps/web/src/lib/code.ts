import { isValidGtin, parseProductCode } from '@authentrace/core';

export interface CodeParts {
  gtin: string;
  lot: string;
  serial: string;
  signature?: string | undefined;
  /** The one-time code a secure NFC tag (NTAG 424 DNA) adds to its URL on every tap. */
  tap?: { piccData: string; cmac: string } | undefined;
}

const PICC_DATA = /^[0-9A-Fa-f]{32}$/;
const CMAC = /^[0-9A-Fa-f]{16}$/;

/** The app path of a unit's verification page: the GS1 Digital Link path the QR code points at. */
export function verifyPath({ gtin, lot, serial, signature, tap }: CodeParts): string {
  const path = `/01/${gtin}/10/${encodeURIComponent(lot)}/21/${encodeURIComponent(serial)}`;
  const query = new URLSearchParams();
  if (signature) query.set('sig', signature);
  if (tap) {
    query.set('picc_data', tap.piccData);
    query.set('cmac', tap.cmac);
  }
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

/** The NFC tap code in a scanned or tapped URL, if it carries a well-formed one. */
export function tapFromUrl(text: string): CodeParts['tap'] {
  try {
    const url = new URL(text.trim());
    const piccData = url.searchParams.get('picc_data') ?? '';
    const cmac = url.searchParams.get('cmac') ?? '';
    return PICC_DATA.test(piccData) && CMAC.test(cmac) ? { piccData, cmac } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads whatever a phone camera or a person pasted: a GS1 Digital Link URL (from any verifier
 * domain) or a GS1 element string such as `(01)…(17)…(10)…(21)…` from a DataMatrix.
 * Returns null when it does not identify a single serialised unit.
 */
export function pathFromScan(text: string): string | null {
  const parsed = parseProductCode(text.trim());
  if (!parsed?.lot || !parsed.serial) return null;
  return verifyPath({
    gtin: parsed.gtin,
    lot: parsed.lot,
    serial: parsed.serial,
    signature: parsed.signature,
    tap: tapFromUrl(text),
  });
}

/** Builds the path from the numbers printed on a pack, or null if the GTIN is not valid. */
export function pathFromFields(gtin: string, lot: string, serial: string): string | null {
  const digits = gtin.replace(/[\s-]/g, '');
  if (!isValidGtin(digits) || !lot.trim() || !serial.trim()) return null;
  return verifyPath({ gtin: digits.padStart(14, '0'), lot: lot.trim(), serial: serial.trim() });
}
