import { isValidGtin, parseProductCode } from '@authentrace/core';

export interface CodeParts {
  gtin: string;
  lot: string;
  serial: string;
  signature?: string | undefined;
}

/** The app path of a unit's verification page: the GS1 Digital Link path the QR code points at. */
export function verifyPath({ gtin, lot, serial, signature }: CodeParts): string {
  const path = `/01/${gtin}/10/${encodeURIComponent(lot)}/21/${encodeURIComponent(serial)}`;
  return signature ? `${path}?sig=${encodeURIComponent(signature)}` : path;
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
  });
}

/** Builds the path from the numbers printed on a pack, or null if the GTIN is not valid. */
export function pathFromFields(gtin: string, lot: string, serial: string): string | null {
  const digits = gtin.replace(/[\s-]/g, '');
  if (!isValidGtin(digits) || !lot.trim() || !serial.trim()) return null;
  return verifyPath({ gtin: digits.padStart(14, '0'), lot: lot.trim(), serial: serial.trim() });
}
