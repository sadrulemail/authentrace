import { Blocks, Hourglass, MapPin, ShieldCheck, Thermometer } from 'lucide-react';
import {
  countryName,
  formatDateTime,
  formatNumber,
  formatValue,
  humanize,
  shortHash,
  TEMPERATURE_KEYS,
  temperatureReadings,
} from '../lib/format';
import { ENGLISH, useI18n } from '../lib/i18n';
import type { LedgerEvent } from '../lib/types';
import { EVENT_ICON } from './domain';
import { Badge, cx, Mono } from './ui';

interface TimelineProps {
  events: LedgerEvent[];
  /** Product storage range; readings outside it are highlighted. */
  tempRange?: { min?: number | null; max?: number | null };
  /** Partner view: item counts, every data field and the cryptographic details of each record. */
  technical?: boolean;
  /** Follow the visitor's language (public pages) instead of English (portal). */
  localized?: boolean;
}

// Free-text facts consumers may read: an inspection result, what a repair consisted of.
const PUBLIC_DATA_KEYS = ['note', 'result', 'condition', 'work', 'stream'];

function rangeText(min: number | null | undefined, max: number | null | undefined) {
  if (typeof min === 'number' && typeof max === 'number') return `${min}–${max} °C`;
  if (typeof max === 'number') return `≤ ${max} °C`;
  if (typeof min === 'number') return `≥ ${min} °C`;
  return '';
}

export function Timeline({ events, tempRange, technical = false, localized = false }: TimelineProps) {
  const context = useI18n();
  const { t, eventLabel, lang } = localized ? context : ENGLISH;
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const min = tempRange?.min;
  const max = tempRange?.max;

  return (
    <ol className="relative">
      {ordered.map((event, index) => {
        const Icon = EVENT_ICON[event.type];
        const last = index === ordered.length - 1;
        const readings = temperatureReadings(event.data);
        const outOfRange = readings.some(
          (reading) =>
            (typeof min === 'number' && reading < min) || (typeof max === 'number' && reading > max),
        );
        const extraData = Object.entries(event.data).filter(
          ([key, value]) =>
            !TEMPERATURE_KEYS.includes(key) &&
            value !== null &&
            (technical || PUBLIC_DATA_KEYS.includes(key)),
        );

        return (
          <li key={event.id} className="relative flex gap-4 pb-7 last:pb-0">
            {!last && <span className="absolute top-10 bottom-1 left-[19px] w-px bg-slate-200" aria-hidden />}
            <span
              className={cx(
                'relative flex size-10 shrink-0 items-center justify-center rounded-full ring-1',
                event.type === 'recalled'
                  ? 'bg-violet-50 text-violet-700 ring-violet-200'
                  : event.type === 'sold'
                    ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                    : 'bg-teal-50 text-teal-700 ring-teal-200',
              )}
            >
              <Icon className="size-[18px]" aria-hidden />
            </span>

            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <p className="font-medium text-slate-900">{eventLabel(event.type)}</p>
                <time dateTime={event.occurredAt} className="text-xs text-slate-500 tabular-nums">
                  {formatDateTime(event.occurredAt, lang)}
                </time>
              </div>
              <p className="mt-0.5 text-sm text-slate-600">
                {t('event.by', { name: event.actor.name })}
                {event.recipient && <> · {t('event.to', { name: event.recipient.name })}</>}
              </p>
              {event.location && (
                <p className="mt-0.5 flex items-start gap-1 text-sm text-slate-500">
                  <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span>
                    {event.location.name}, {countryName(event.location.country, lang)}
                  </span>
                </p>
              )}

              <div className="mt-2 flex flex-wrap gap-1.5">
                {readings.length > 0 && (
                  <Badge tone={outOfRange ? 'rose' : 'sky'} icon={Thermometer}>
                    {t('event.temperature', {
                      value: readings.map((reading) => formatNumber(reading, lang)).join(' … '),
                    })}
                    {outOfRange && ` · ${t('event.outOfRange', { range: rangeText(min, max) })}`}
                  </Badge>
                )}
                {technical && (
                  <Badge>
                    {t('event.units', { count: formatNumber(event.itemCount, lang), n: event.itemCount })}
                  </Badge>
                )}
                {event.anchor?.status === 'onchain' ? (
                  event.anchor.explorerTxUrl ? (
                    <a href={event.anchor.explorerTxUrl} target="_blank" rel="noreferrer">
                      <Badge tone="teal" icon={Blocks}>
                        {t('event.onchain')}
                      </Badge>
                    </a>
                  ) : (
                    <Badge tone="teal" icon={Blocks}>
                      {t('event.onchain')}
                    </Badge>
                  )
                ) : event.anchor ? (
                  <Badge tone="teal" icon={ShieldCheck}>
                    {t('event.sealed')}
                  </Badge>
                ) : (
                  <Badge icon={Hourglass}>{t('event.pending')}</Badge>
                )}
                {technical &&
                  extraData.map(([key, value]) => (
                    <Badge key={key}>
                      {humanize(key)}: {formatValue(value, lang)}
                    </Badge>
                  ))}
              </div>

              {!technical && extraData.length > 0 && (
                <p className="mt-2 text-sm text-slate-600">
                  {extraData.map(([, value]) => formatValue(value, lang)).join(' · ')}
                </p>
              )}

              {technical && (
                <details className="group mt-2 text-xs">
                  <summary className="cursor-pointer text-slate-500 select-none hover:text-slate-700">
                    Record #{event.seq} · {shortHash(event.hash)}
                  </summary>
                  <dl className="mt-2 grid gap-1.5 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
                    <Row label="Hash (SHA-256)" value={event.hash} />
                    <Row label="Previous record" value={event.prevHash} />
                    <Row label="Signature (Ed25519)" value={event.signature} />
                    <Row label="Signer key" value={event.actor.publicKey} />
                    {event.anchor && <Row label="Merkle root" value={event.anchor.merkleRoot} />}
                    {event.anchor?.txHash && <Row label="Anchor transaction" value={event.anchor.txHash} />}
                  </dl>
                </details>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-2">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0">
        <Mono value={value} display={shortHash(value, 10)} />
      </dd>
    </div>
  );
}
