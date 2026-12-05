import { describe, expect, it } from 'vitest';
import { translator } from './i18n';

describe('translator', () => {
  const en = translator('en');
  const bn = translator('bn');

  it('fills in variables', () => {
    expect(en.t('verify.scans', { count: '3', devices: '2' })).toBe(
      'Checked 3 times on 2 different devices.',
    );
  });

  it('picks the English singular or plural form from n', () => {
    expect(en.t('event.units', { count: '1', n: 1 })).toBe('1 unit');
    expect(en.t('event.units', { count: '12', n: 12 })).toBe('12 units');
    expect(en.t('event.units', { count: '0', n: 0 })).toBe('0 units');
    expect(en.t('event.units', { count: '5' })).toBe('5 units');
  });

  it('leaves Bangla, which has a single form, unchanged', () => {
    expect(bn.t('event.units', { count: '১', n: 1 })).toBe('১টি ইউনিট');
    expect(bn.t('event.units', { count: '১২', n: 12 })).toBe('১২টি ইউনিট');
  });
});
