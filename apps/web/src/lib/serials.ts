/**
 * Reads the serial numbers a partner types when recording an event for part of a lot:
 * comma, space or line separated, with `SN000001..SN000050` ranges.
 */
export function parseSerials(input: string, limit = 5000): { serials: string[]; error?: string } {
  const serials = new Set<string>();
  for (const token of input.split(/[\s,;]+/).filter(Boolean)) {
    const parts = token.split('..');
    if (parts.length === 1) {
      serials.add(token);
    } else {
      const [from = '', to = ''] = parts;
      const start = /^(.*?)(\d+)$/.exec(from);
      const end = /^(.*?)(\d+)$/.exec(to);
      if (
        parts.length !== 2 ||
        !start ||
        !end ||
        start[1] !== end[1] ||
        start[2]!.length !== end[2]!.length
      ) {
        return {
          serials: [],
          error: `"${token}" is not a range like SN000001..SN000050 (same prefix and digit count).`,
        };
      }
      const first = Number(start[2]);
      const last = Number(end[2]);
      if (last < first) return { serials: [], error: `The range "${token}" runs backwards.` };
      if (serials.size + (last - first + 1) > limit)
        return { serials: [], error: `At most ${limit} units per event.` };
      for (let number = first; number <= last; number++) {
        serials.add(`${start[1]}${String(number).padStart(start[2]!.length, '0')}`);
      }
    }
    if (serials.size > limit) return { serials: [], error: `At most ${limit} units per event.` };
  }
  return { serials: [...serials] };
}

/** Up to three serials in full; otherwise the first and the last. */
export function summariseSerials(serials: string[]): string {
  if (serials.length <= 3) return serials.join(', ');
  return `${serials[0]} … ${serials[serials.length - 1]}`;
}
