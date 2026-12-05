import type { Verdict } from '@authentrace/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { VerdictBadge } from '../../components/domain';
import { Button, Card, cx, EmptyState, ErrorNotice, PageHeader, Spinner } from '../../components/ui';
import { api, query } from '../../lib/api';
import { countryName, flag, formatDateTime, formatNumber, plural, timeAgo } from '../../lib/format';
import type { Alert } from '../../lib/types';

const FILTERS: Array<{ value: Verdict | ''; label: string }> = [
  { value: '', label: 'All flagged' },
  { value: 'counterfeit', label: 'Counterfeit' },
  { value: 'suspicious', label: 'Suspicious' },
  { value: 'recalled', label: 'Recalled' },
];

const PAGE_SIZE = 25;

export default function Alerts() {
  const [params, setParams] = useSearchParams();
  const verdict = (params.get('verdict') ?? '') as Verdict | '';
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0);

  const alerts = useQuery({
    queryKey: ['alerts', verdict, page],
    queryFn: () =>
      api<{ total: number; alerts: Alert[] }>(
        `/v1/alerts${query({ verdict, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const total = alerts.data?.total ?? 0;

  function update(next: { verdict?: string; page?: number }) {
    const search = new URLSearchParams(params);
    if (next.verdict !== undefined) {
      if (next.verdict) search.set('verdict', next.verdict);
      else search.delete('verdict');
      search.delete('page');
    }
    if (next.page !== undefined) {
      if (next.page > 0) search.set('page', String(next.page));
      else search.delete('page');
    }
    setParams(search, { replace: true });
  }

  return (
    <>
      <PageHeader
        title="Alerts"
        description="Scans of your products that did not check out: forged or unknown codes, cloned labels, recalled lots, cold-chain breaks and goods found outside their market."
      />
      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          {FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              onClick={() => update({ verdict: filter.value })}
              aria-pressed={verdict === filter.value}
              className={cx(
                'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset',
                verdict === filter.value
                  ? 'bg-teal-700 text-white ring-teal-700'
                  : 'text-slate-600 ring-slate-300 hover:bg-slate-50',
              )}
            >
              {filter.label}
            </button>
          ))}
          {alerts.data && (
            <span className="ml-auto text-sm text-slate-500 tabular-nums">{plural(total, 'scan')}</span>
          )}
        </div>

        {alerts.isPending ? (
          <Spinner className="py-16" />
        ) : alerts.isError ? (
          <ErrorNotice error={alerts.error} className="m-4" onRetry={() => void alerts.refetch()} />
        ) : alerts.data.alerts.length === 0 ? (
          <EmptyState icon={ShieldCheck} title="No alerts">
            Every scan of your products in this view verified cleanly.
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {alerts.data.alerts.map((alert) => (
                <li key={alert.id} className="grid gap-3 px-5 py-4 md:grid-cols-[10rem_minmax(0,1fr)_12rem]">
                  <div className="flex flex-row items-center gap-3 md:flex-col md:items-start md:gap-1.5">
                    <VerdictBadge verdict={alert.verdict} />
                    <time
                      dateTime={alert.scannedAt}
                      title={formatDateTime(alert.scannedAt)}
                      className="text-xs text-slate-500"
                    >
                      {timeAgo(alert.scannedAt)}
                    </time>
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm text-slate-900">
                      <span className="font-medium">{alert.productName ?? 'Unknown product'}</span>
                      <span className="ml-2 font-mono text-xs text-slate-500">
                        {alert.lotId ? (
                          <Link to={`/app/lots/${alert.lotId}`} className="text-teal-700 hover:underline">
                            {alert.lot}
                          </Link>
                        ) : (
                          (alert.lot ?? '—')
                        )}{' '}
                        / {alert.serial ?? '—'}
                      </span>
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {alert.reasons
                        .filter((reason) => reason.verdict !== 'authentic')
                        .map((reason) => (
                          <li key={reason.code} className="text-sm text-slate-600">
                            <span className="mr-1.5 font-mono text-[11px] text-slate-400">{reason.code}</span>
                            {reason.message}
                          </li>
                        ))}
                    </ul>
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] content-start gap-x-3 gap-y-1 text-xs text-slate-600 md:text-right">
                    <dt className="text-slate-400">Where</dt>
                    <dd>
                      {alert.country ? `${flag(alert.country)} ${countryName(alert.country)}` : 'Not shared'}
                    </dd>
                    <dt className="text-slate-400">Device</dt>
                    <dd className="font-mono">{alert.device}</dd>
                    <dt className="text-slate-400">Code</dt>
                    <dd>
                      {alert.signatureStatus === 'valid'
                        ? 'Signature valid'
                        : alert.signatureStatus === 'invalid'
                          ? 'Forged signature'
                          : 'Unsigned'}
                    </dd>
                  </dl>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
              <span className="tabular-nums">
                {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {formatNumber(total)}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page === 0}
                  onClick={() => update({ page: page - 1 })}
                >
                  Previous
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={(page + 1) * PAGE_SIZE >= total}
                  onClick={() => update({ page: page + 1 })}
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
