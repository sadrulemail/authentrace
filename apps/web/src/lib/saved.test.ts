import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findSaved,
  forgetOwnerKey,
  OWNER_KEY_PATTERN,
  ownerKeyFor,
  removeProduct,
  saveProduct,
  savedProducts,
} from './saved';

const tee = { gtin: '08901234500017', lot: 'GLT-26-IND', serial: 'GL000001' };
const pot = { gtin: '08901234500024', lot: 'HVD-DOI-1204', serial: 'DOI000001' };
const KEY = 'a'.repeat(30) + '_-';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  };
}

describe('My products on this phone', () => {
  let events = 0;
  beforeEach(() => {
    events = 0;
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('window', { dispatchEvent: () => (events += 1) });
  });

  it('saves newest first and tells open pages', () => {
    saveProduct({ ...tee, name: 'Organic tee' });
    saveProduct({ ...pot, name: 'Doi pot', signature: 'sig' });
    expect(savedProducts().map((entry) => entry.serial)).toEqual(['DOI000001', 'GL000001']);
    expect(findSaved(pot)?.signature).toBe('sig');
    expect(events).toBe(2);
  });

  it('keeps the owner key, signature and first save time when a unit is saved again', () => {
    saveProduct({ ...tee, name: 'Organic tee', signature: 'sig', ownerKey: KEY });
    const first = findSaved(tee)!.savedAt;
    saveProduct({ ...tee, name: 'Organic tee (renamed)', signature: null });
    expect(savedProducts()).toHaveLength(1);
    expect(findSaved(tee)).toMatchObject({ name: 'Organic tee (renamed)', signature: 'sig', savedAt: first });
    expect(ownerKeyFor(tee)).toBe(KEY);
  });

  it('forgets an owner key after a transfer but keeps the product', () => {
    saveProduct({ ...tee, name: 'Organic tee', ownerKey: KEY });
    forgetOwnerKey(tee);
    expect(ownerKeyFor(tee)).toBeUndefined();
    expect(findSaved(tee)?.name).toBe('Organic tee');
  });

  it('removes one product and caps the list at 50', () => {
    for (let index = 0; index < 55; index++) {
      saveProduct({ ...tee, serial: `GL${String(index).padStart(6, '0')}`, name: 'Tee' });
    }
    expect(savedProducts()).toHaveLength(50);
    expect(savedProducts()[0]?.serial).toBe('GL000054');
    removeProduct({ ...tee, serial: 'GL000054' });
    expect(savedProducts()[0]?.serial).toBe('GL000053');
  });

  it('ignores storage written by something else', () => {
    localStorage.setItem('authentrace.saved', '{"not":"a list"}');
    expect(savedProducts()).toEqual([]);
    localStorage.setItem('authentrace.saved', '[{"gtin":1},{"gtin":"1","lot":"L","serial":"S","name":"ok"}]');
    expect(savedProducts().map((entry) => entry.serial)).toEqual(['S']);
    localStorage.setItem('authentrace.saved', 'not json');
    expect(savedProducts()).toEqual([]);
  });

  it('recognises owner keys as the API issues them', () => {
    expect(OWNER_KEY_PATTERN.test(KEY)).toBe(true);
    expect(OWNER_KEY_PATTERN.test(KEY.slice(1))).toBe(false);
    expect(OWNER_KEY_PATTERN.test(`${KEY.slice(1)}=`)).toBe(false);
  });
});
