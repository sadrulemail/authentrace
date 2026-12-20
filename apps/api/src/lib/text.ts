import { badRequest } from './errors.js';

/** With the `u` flag this matches only a surrogate that is missing its other half. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/**
 * Refuses text PostgreSQL cannot store: NUL characters and halves of surrogate pairs. JSON allows
 * both, so without this check anyone could turn a request into a database error. Walks the input
 * without recursion, so deeply nested JSON is no problem either.
 */
export function assertStorableText(...values: unknown[]): void {
  const queue = values;
  while (queue.length > 0) {
    const value = queue.pop();
    if (typeof value === 'string') {
      if (value.includes('\0') || LONE_SURROGATE.test(value)) {
        throw badRequest('The request contains characters that cannot be stored.');
      }
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, inner] of Object.entries(value)) queue.push(key, inner);
    }
  }
}
