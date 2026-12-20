import { useState, type ReactNode } from 'react';
import { formatDate, formatNumber, shortDate } from '../lib/format';
import { cx } from './ui';

/**
 * Verifications per day or week, split into clear and flagged scans.
 * Stacked columns on one axis; colours validated for CVD separation and contrast
 * (teal #0d9488 / rose #e11d48 on white). Flagged also differs by position (top
 * segment) and is named in the legend and tooltip, so colour never works alone.
 */
const CLEAR = '#0d9488';
const FLAGGED = '#e11d48';

interface Day {
  day: string;
  total: number;
  flagged: number;
}

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10]
    .map((factor) => factor * magnitude)
    .find((candidate) => candidate * 4 >= value)!;
  return step * 4;
}

/** About six dates under the axis, however long the period; every second day's number in a short one. */
function axisLabel(day: string, index: number, count: number): string {
  if (count <= 14) return index % 2 === 0 || index === count - 1 ? String(Number(day.slice(8))) : '';
  const every = Math.ceil(count / 6);
  return index % every === Math.floor(every / 2) ? shortDate(day) : '';
}

/**
 * Scans by country, product or reason: one bar a row, its length against the longest, with the
 * figures written out beside it. The same two colours as the chart over time.
 */
export function ScanBars({
  rows,
  flaggedOnly = false,
}: {
  rows: Array<{ key: string; label: ReactNode; total: number; flagged: number }>;
  /** Every scan counted here was flagged: no need to say so on each row. */
  flaggedOnly?: boolean;
}) {
  const max = Math.max(...rows.map((row) => row.total), 1);
  return (
    <ul className="space-y-3">
      {rows.map((row) => {
        const clear = row.total - row.flagged;
        return (
          <li key={row.key} title={`${formatNumber(clear)} clear, ${formatNumber(row.flagged)} flagged`}>
            <div className="flex items-baseline justify-between gap-4 text-sm">
              <span className="min-w-0 truncate text-slate-800">{row.label}</span>
              <span className="shrink-0 text-slate-900 tabular-nums">
                {formatNumber(row.total)}
                {!flaggedOnly && row.flagged > 0 && (
                  <span className="text-slate-500"> · {formatNumber(row.flagged)} flagged</span>
                )}
              </span>
            </div>
            <div
              className="mt-1 flex h-2 gap-0.5"
              style={{ width: `${(row.total / max) * 100}%` }}
              aria-hidden
            >
              {clear > 0 && (
                <span
                  className={cx('min-w-0.5', row.flagged === 0 && 'rounded-r-[4px]')}
                  style={{ background: CLEAR, flex: clear }}
                />
              )}
              {row.flagged > 0 && (
                <span
                  className="min-w-0.5 rounded-r-[4px]"
                  style={{ background: FLAGGED, flex: row.flagged }}
                />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function ScanChart({
  days,
  unit = 'day',
  caption = 'Product verifications per day over the last 14 days, clear and flagged.',
}: {
  days: Day[];
  /** What one column covers. A week is named by its Monday. */
  unit?: 'day' | 'week';
  caption?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...days.map((day) => day.total), 0));
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max];
  const totals = days.reduce(
    (sum, day) => ({ clear: sum.clear + day.total - day.flagged, flagged: sum.flagged + day.flagged }),
    {
      clear: 0,
      flagged: 0,
    },
  );
  const focus = active === null ? null : days[active];

  return (
    <figure>
      <figcaption className="sr-only">{caption}</figcaption>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600" aria-hidden>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: CLEAR }} /> Clear scans{' '}
          <span className="tabular-nums text-slate-900">{totals.clear}</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm" style={{ background: FLAGGED }} /> Flagged (suspicious or
          counterfeit) <span className="tabular-nums text-slate-900">{totals.flagged}</span>
        </span>
      </div>

      <div className="relative" aria-hidden>
        <div className="relative ml-8 h-44">
          {ticks.map((tick) => (
            <div
              key={tick}
              className="absolute inset-x-0 border-t border-slate-100"
              style={{ bottom: `${(tick / max) * 100}%` }}
            >
              <span className="absolute -top-2 -left-8 w-6 text-right text-[11px] text-slate-400 tabular-nums">
                {tick}
              </span>
            </div>
          ))}
          <div className="absolute inset-0 flex items-end border-b border-slate-300">
            {days.map((day, index) => {
              const clear = day.total - day.flagged;
              return (
                <div
                  key={day.day}
                  className="flex h-full flex-1 cursor-default items-end justify-center"
                  onMouseEnter={() => setActive(index)}
                  onMouseLeave={() => setActive(null)}
                >
                  <div
                    className={cx(
                      'flex w-[min(24px,60%)] flex-col justify-end transition-opacity',
                      active !== null && active !== index && 'opacity-60',
                    )}
                    style={{ height: `${(day.total / max) * 100}%` }}
                  >
                    {day.flagged > 0 && (
                      <div
                        className={cx('rounded-t-[4px]', clear > 0 && 'border-b-2 border-white')}
                        style={{
                          background: FLAGGED,
                          height: `${(day.flagged / day.total) * 100}%`,
                          minHeight: 4,
                        }}
                      />
                    )}
                    {clear > 0 && (
                      <div
                        className={cx(day.flagged === 0 && 'rounded-t-[4px]')}
                        style={{ background: CLEAR, flex: 1, minHeight: 2 }}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {focus && active !== null && (
            <div
              className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-lg bg-slate-900 px-3 py-2 text-xs whitespace-nowrap text-white shadow-lg"
              style={{ left: `clamp(4.5rem, ${((active + 0.5) / days.length) * 100}%, 100% - 4.5rem)` }}
            >
              <p className="font-medium">
                {unit === 'week' && 'Week of '}
                {formatDate(focus.day)}
              </p>
              <p className="mt-0.5 tabular-nums">
                {focus.total - focus.flagged} clear · {focus.flagged} flagged
              </p>
            </div>
          )}
        </div>
        <div className="ml-8 flex pt-1.5">
          {days.map((day, index) => (
            <span
              key={day.day}
              className="flex h-4 w-0 flex-1 justify-center text-[11px] whitespace-nowrap text-slate-400 tabular-nums"
            >
              {axisLabel(day.day, index, days.length)}
            </span>
          ))}
        </div>
      </div>

      <details className="mt-3 text-xs text-slate-500">
        <summary className="cursor-pointer select-none hover:text-slate-700">Show as table</summary>
        <table className="mt-2 w-full text-left tabular-nums">
          <thead>
            <tr className="text-slate-500">
              <th className="py-1 font-medium">{unit === 'week' ? 'Week of' : 'Day'}</th>
              <th className="py-1 font-medium">Clear</th>
              <th className="py-1 font-medium">Flagged</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.day} className="border-t border-slate-100 text-slate-700">
                <td className="py-1">{formatDate(day.day)}</td>
                <td className="py-1">{day.total - day.flagged}</td>
                <td className="py-1">{day.flagged}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
