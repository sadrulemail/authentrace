export type Lang = 'en' | 'bn';

const LOCALES: Record<Lang, string> = { en: 'en-GB', bn: 'bn-BD' };

export function formatDate(value: string | null | undefined, lang: Lang = 'en'): string {
  if (!value) return '—';
  const date = value.length === 10 ? new Date(`${value}T00:00:00Z`) : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(LOCALES[lang], {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function formatDateTime(value: string | null | undefined, lang: Lang = 'en'): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(LOCALES[lang], {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** "3 Dec", for a calendar date (YYYY-MM-DD) whose year is clear from the context. */
export function shortDate(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export function formatNumber(value: number, lang: Lang = 'en'): string {
  return new Intl.NumberFormat(LOCALES[lang]).format(value);
}

/** "3 hours ago", "2 days ago". */
export function timeAgo(value: string, lang: Lang = 'en'): string {
  const seconds = (Date.parse(value) - Date.now()) / 1000;
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  const format = new Intl.RelativeTimeFormat(LOCALES[lang], { numeric: 'auto' });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, 'minute');
}

const countryNames = new Map<Lang, Intl.DisplayNames>();

export function countryName(code: string | null | undefined, lang: Lang = 'en'): string {
  if (!code) return '—';
  try {
    let names = countryNames.get(lang);
    if (!names) {
      names = new Intl.DisplayNames([LOCALES[lang]], { type: 'region' });
      countryNames.set(lang, names);
    }
    return names.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Unicode flag for an ISO 3166-1 alpha-2 code. */
export function flag(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...[...code.toUpperCase()].map((char) => 0x1f1e6 + char.charCodeAt(0) - 65));
}

/** `1 unit`, `12 units`: an English count with its noun (the partner portal is English-only). */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}

/** Event data keys that hold temperatures. One event with several readings keeps the lowest too. */
export const TEMPERATURE_KEYS: readonly string[] = ['temperatureC', 'temperatureMinC'];

/** Temperatures recorded with an event, lowest first. */
export function temperatureReadings(data: Record<string, unknown>): number[] {
  return TEMPERATURE_KEYS.flatMap((key) => (typeof data[key] === 'number' ? [data[key]] : [])).sort(
    (a, b) => a - b,
  );
}

const ABBREVIATIONS = ['sscc', 'asn'];

/** camelCase / snake_case attribute key to a readable label: storageMaxC → "Storage max C". */
export function humanize(key: string): string {
  if (ABBREVIATIONS.includes(key)) return key.toUpperCase();
  const words = key
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function shortHash(value: string | null | undefined, size = 6): string {
  if (!value) return '—';
  return value.length <= size * 2 + 4 ? value : `${value.slice(0, size + 2)}…${value.slice(-size)}`;
}

export function formatValue(value: unknown, lang: Lang = 'en'): string {
  if (typeof value === 'boolean')
    return value ? (lang === 'bn' ? 'হ্যাঁ' : 'Yes') : lang === 'bn' ? 'না' : 'No';
  if (typeof value === 'number') return formatNumber(value, lang);
  if (value === null || value === undefined || value === '') return '—';
  // Calendar dates (expiry, manufacture, harvest) read better as "31 Oct 2028".
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value, lang);
  return String(value);
}
