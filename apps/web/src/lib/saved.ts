/**
 * "My products": units a person saved on this phone, and the owner keys of the ones they own.
 * Kept in this browser only: the platform never learns who saved what. The owner key is the
 * proof of ownership, so it is stored with the unit and can be copied to a new phone.
 */
const STORAGE_KEY = 'authentrace.saved';

export interface UnitCode {
  gtin: string;
  lot: string;
  serial: string;
}

export interface SavedProduct extends UnitCode {
  signature?: string;
  name: string;
  savedAt: string;
  ownerKey?: string;
}

const same = (a: UnitCode, b: UnitCode) => a.gtin === b.gtin && a.lot === b.lot && a.serial === b.serial;

function read(): SavedProduct[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is SavedProduct =>
            typeof entry?.gtin === 'string' &&
            typeof entry?.lot === 'string' &&
            typeof entry?.serial === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

function write(entries: SavedProduct[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    window.dispatchEvent(new Event('authentrace:saved'));
  } catch {
    // Private browsing without storage: the list lasts for this page only.
  }
}

/** Newest first; at most 50, the most the recall check takes at once. */
export function savedProducts(): SavedProduct[] {
  return read();
}

export function findSaved(code: UnitCode): SavedProduct | undefined {
  return read().find((entry) => same(entry, code));
}

export function saveProduct(
  entry: UnitCode & { signature?: string | null; name: string; ownerKey?: string },
) {
  const existing = findSaved(entry);
  const signature = entry.signature ?? existing?.signature;
  const ownerKey = entry.ownerKey ?? existing?.ownerKey;
  const next: SavedProduct = {
    gtin: entry.gtin,
    lot: entry.lot,
    serial: entry.serial,
    name: entry.name,
    savedAt: existing?.savedAt ?? new Date().toISOString(),
    ...(signature ? { signature } : {}),
    ...(ownerKey ? { ownerKey } : {}),
  };
  write([next, ...read().filter((other) => !same(other, entry))].slice(0, 50));
}

export function removeProduct(code: UnitCode) {
  write(read().filter((entry) => !same(entry, code)));
}

export function ownerKeyFor(code: UnitCode): string | undefined {
  return findSaved(code)?.ownerKey;
}

/** Forgets the owner key (after a transfer) but keeps the product in the list. */
export function forgetOwnerKey(code: UnitCode) {
  write(
    read().map((entry) => {
      if (!same(entry, code)) return entry;
      const { ownerKey: _forgotten, ...rest } = entry;
      return rest;
    }),
  );
}

/** An owner key as the API issues it: 24 random bytes in base64url. */
export const OWNER_KEY_PATTERN = /^[A-Za-z0-9_-]{32}$/;
