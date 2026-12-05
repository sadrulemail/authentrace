import { describe, expect, it } from 'vitest';
import { controlClass, cx } from './ui';

describe('cx', () => {
  it('drops falsy entries', () => {
    expect(cx('a', false, null, undefined, 'b')).toBe('a b');
  });

  it('lets a later utility override a conflicting one', () => {
    const classes = cx(controlClass, 'w-auto py-1.5').split(' ');
    expect(classes).toContain('w-auto');
    expect(classes).not.toContain('w-full');
    expect(classes).toContain('py-1.5');
    expect(classes).not.toContain('py-2');
  });
});
