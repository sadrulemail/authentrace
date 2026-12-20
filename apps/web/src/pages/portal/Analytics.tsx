import type { ReasonCode } from '@authentrace/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Globe, ScanLine, ShieldAlert, Smartphone } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { ScanBars, ScanChart } from '../../components/ScanChart';
import {
  Card,
  cx,
  EmptyState,
  ErrorNotice,
  PageHeader,
  Select,
  Spinner,
  StatTile,
} from '../../components/ui';
import { api, query } from '../../lib/api';
import { countryName, flag, formatDate, formatNumber, plural } from '../../lib/format';
import type { Product, ScanAnalytics } from '../../lib/types';

const PERIODS = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '12 months' },
] as const;

/** What a flagged scan found, in a few words; the alert itself has the full explanation. */
const REASON_LABEL: Partial<Record<ReasonCode, string>> = {
  UNKNOWN_CODE: 'Code that was never issued',
  INVALID_SIGNATURE: 'Forged code (bad signature)',
  CODE_DECOMMISSIONED: 'Code withdrawn from use',
  PIN_ALREADY_CLAIMED: 'PIN already used by someone else',
  PIN_MISMATCH: 'Wrong PIN',
  CLONE_SUSPECTED: 'Scanned on too many devices',
  IMPOSSIBLE_TRAVEL: 'In two distant places at once',
  MARKET_DIVERSION: 'Found outside its market',
  BATCH_RECALLED: 'Recalled lot',
  EXPIRED: 'Past its expiry date',
};

const percent = (part: number, whole: number) =>
  whole === 0 ? '0%' : `${((part / whole) * 100).toFixed(part && part / whole < 0.1 ? 1 : 0)}%`;

/** "12% more than the 30 days before", or nothing when there is no fair comparison. */
function change(current: number, previous: number, period: string): string {
  if (previous === 0) return current === 0 ? '' : `None in the ${period} before`;
  const difference = Math.round(((current - previous) / previous) * 100);
  if (difference === 0) return `Same as the ${period} before`;
  return `${formatNumber(Math.abs(difference))}% ${difference > 0 ? 'more' : 'fewer'} than the ${period} before`;
}

export default function Analytics() {
  const [params, setParams] = useSearchParams();
  const period = PERIODS.find(({ days }) => String(days) === params.get('days')) ?? PERIODS[0];
  const productId = params.get('product') ?? '';

  const products = useQuery({
    queryKey: ['products', 'analytics-filter'],
    queryFn: () => api<Product[]>('/v1/products?limit=500'),
    staleTime: 60_000,
  });
  const analytics = useQuery({
    queryKey: ['analytics', period.days, productId],
    queryFn: () => api<ScanAnalytics>(`/v1/analytics/scans${query({ days: period.days, productId })}`),
    placeholderData: keepPreviousData,
  });

  function set(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const data = analytics.data;
  return (
    <>
      <PageHeader
        title="Scan analytics"
        description="Where and when people check your products, and what makes a scan suspicious."
      />

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="flex gap-2" role="group" aria-label="Period">
          {PERIODS.map(({ days, label }) => (
            <button
              key={days}
              type="button"
              aria-pressed={days === period.days}
              onClick={() => set('days', String(days))}
              className={cx(
                'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset',
                days === period.days
                  ? 'bg-teal-700 text-white ring-teal-700'
                  : 'bg-white text-slate-600 ring-slate-300 hover:bg-slate-50',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Select
          aria-label="Product"
          className="w-full sm:w-72"
          value={productId}
          onChange={(event) => set('product', event.target.value)}
        >
          <option value="">All products</option>
          {(products.data ?? []).map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </Select>
      </div>

      {analytics.isError ? (
        <ErrorNotice error={analytics.error} onRetry={() => void analytics.refetch()} />
      ) : !data ? (
        <Spinner className="py-24" />
      ) : data.totals.total === 0 ? (
        <Card>
          <EmptyState icon={ScanLine} title="No scans in this period">
            Figures appear here once people check {productId ? 'this product' : 'your products'}.
          </EmptyState>
        </Card>
      ) : (
        <div className={cx('space-y-6 transition-opacity', analytics.isPlaceholderData && 'opacity-60')}>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile
              icon={ScanLine}
              label="Scans"
              value={formatNumber(data.totals.total)}
              hint={change(data.totals.total, data.previous.total, period.label)}
            />
            <StatTile
              icon={ShieldAlert}
              label="Flagged"
              value={formatNumber(data.totals.flagged)}
              hint={`${percent(data.totals.flagged, data.totals.total)} of scans, ${percent(data.previous.flagged, data.previous.total)} in the ${period.label} before`}
            />
            <StatTile
              icon={Smartphone}
              label="Devices"
              value={formatNumber(data.totals.devices)}
              hint={`${plural(data.totals.units, 'unit')} checked`}
            />
            <StatTile icon={Globe} label="Countries" value={formatNumber(data.totals.countries)} />
          </div>

          <Card title={data.unit === 'week' ? 'Scans per week' : 'Scans per day'}>
            <ScanChart
              days={data.series.map(({ start, ...counts }) => ({ day: start, ...counts }))}
              unit={data.unit}
              caption={`Scans per ${data.unit} since ${formatDate(data.from)}, clear and flagged.`}
            />
          </Card>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <Card
              title="Countries"
              description={data.countries.length === 10 ? 'The ten with the most scans' : undefined}
            >
              <ScanBars
                rows={data.countries.map((row) => ({
                  key: row.country ?? 'unknown',
                  label: row.country ? (
                    <>
                      <span aria-hidden>{flag(row.country)}</span> {countryName(row.country)}
                    </>
                  ) : (
                    'Location not shared'
                  ),
                  total: row.total,
                  flagged: row.flagged,
                }))}
              />
            </Card>
            <Card
              title="Products"
              description={data.products.length === 10 ? 'The ten with the most scans' : undefined}
            >
              <ScanBars
                rows={data.products.map((row) => ({
                  key: row.gtin,
                  label: row.name ?? `Unknown product (${row.gtin})`,
                  total: row.total,
                  flagged: row.flagged,
                }))}
              />
            </Card>
          </div>

          <Card
            title="Why scans were flagged"
            description="One scan can have several reasons."
            actions={
              <Link to="/app/alerts" className="text-sm font-medium text-teal-700 hover:underline">
                Open alerts
              </Link>
            }
          >
            {data.reasons.length === 0 ? (
              <p className="text-sm text-slate-500">No scan was flagged in this period.</p>
            ) : (
              <ScanBars
                rows={data.reasons.map((row) => ({
                  key: row.code,
                  label: REASON_LABEL[row.code] ?? row.code,
                  total: row.scans,
                  flagged: row.scans,
                }))}
                flaggedOnly
              />
            )}
          </Card>
        </div>
      )}
    </>
  );
}
