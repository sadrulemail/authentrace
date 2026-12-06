import {
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  type ReportCategory,
  type ReportStatus,
} from '@authentrace/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, Languages, MapPin, Phone } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { REPORT_CATEGORY_STYLE, REPORT_STATUS_STYLE, VerdictBadge } from '../../components/domain';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorNotice,
  Field,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api, query } from '../../lib/api';
import {
  countryName,
  flag,
  formatDate,
  formatDateTime,
  formatNumber,
  plural,
  timeAgo,
} from '../../lib/format';
import type { Report, ReportList } from '../../lib/types';

const PAGE_SIZE = 20;

export default function Reports() {
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as ReportStatus | '';
  const category = (params.get('category') ?? '') as ReportCategory | '';
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0);

  const reports = useQuery({
    queryKey: ['reports', status, category, page],
    queryFn: () =>
      api<ReportList>(
        `/v1/reports${query({ status, category, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const total = reports.data?.total ?? 0;
  const byStatus = reports.data?.byStatus;

  function update(next: { status?: string; category?: string; page?: number }) {
    const search = new URLSearchParams(params);
    for (const key of ['status', 'category'] as const) {
      const value = next[key];
      if (value === undefined) continue;
      if (value) search.set(key, value);
      else search.delete(key);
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
        title="Consumer reports"
        description="Problems shoppers and patients reported from the verification page: suspected fakes, damaged packs, quality defects and adverse reactions. Each report links to the unit and the scan it followed."
      />
      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          {(['', ...REPORT_STATUSES] as const).map((value) => {
            const count = value === '' ? undefined : byStatus?.[value];
            return (
              <button
                key={value}
                type="button"
                onClick={() => update({ status: value })}
                aria-pressed={status === value}
                className={cx(
                  'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset',
                  status === value
                    ? 'bg-teal-700 text-white ring-teal-700'
                    : 'text-slate-600 ring-slate-300 hover:bg-slate-50',
                )}
              >
                {value === '' ? 'All' : REPORT_STATUS_STYLE[value].label}
                {count !== undefined && count > 0 && (
                  <span className="ml-1.5 tabular-nums opacity-80">{count}</span>
                )}
              </button>
            );
          })}
          <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">
            <span className="sr-only sm:not-sr-only">Problem</span>
            <Select
              value={category}
              onChange={(event) => update({ category: event.target.value })}
              className="w-auto py-1.5"
            >
              <option value="">All problems</option>
              {REPORT_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {REPORT_CATEGORY_STYLE[value].label}
                </option>
              ))}
            </Select>
          </label>
        </div>

        {reports.isPending ? (
          <Spinner className="py-16" />
        ) : reports.isError ? (
          <ErrorNotice error={reports.error} className="m-4" onRetry={() => void reports.refetch()} />
        ) : reports.data.reports.length === 0 ? (
          <EmptyState icon={Inbox} title="No reports">
            {status || category
              ? 'Nothing matches these filters.'
              : 'When a consumer reports a problem with one of your products, it appears here.'}
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-slate-100">
              {reports.data.reports.map((report) => (
                <ReportItem key={report.id} report={report} />
              ))}
            </ul>
            <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-sm text-slate-600">
              <span className="tabular-nums">
                {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {plural(total, 'report')}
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

function ReportItem({ report }: { report: Report }) {
  const category = REPORT_CATEGORY_STYLE[report.category];
  const status = REPORT_STATUS_STYLE[report.status];
  return (
    <li className="grid gap-4 px-5 py-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={status.tone}>{status.label}</Badge>
          <Badge tone={report.category === 'adverse_reaction' ? 'rose' : 'slate'} icon={category.icon}>
            {category.label}
          </Badge>
          <span className="font-mono text-xs text-slate-500">{report.reference}</span>
          <time
            dateTime={report.createdAt}
            title={formatDateTime(report.createdAt)}
            className="text-xs text-slate-500"
          >
            {timeAgo(report.createdAt)}
          </time>
        </div>

        <p className="mt-2 text-sm text-slate-900">
          <span className="font-medium">{report.productName ?? 'Unknown product'}</span>
          <span className="ml-2 font-mono text-xs text-slate-500">
            {report.gtin} /{' '}
            {report.lotId ? (
              <Link to={`/app/lots/${report.lotId}`} className="text-teal-700 hover:underline">
                {report.lot}
              </Link>
            ) : (
              (report.lot ?? '—')
            )}{' '}
            / {report.serial ?? '—'}
          </span>
        </p>

        <blockquote
          lang={report.lang}
          className="mt-2 border-l-2 border-slate-200 pl-3 text-sm whitespace-pre-line text-slate-700"
        >
          {report.description}
        </blockquote>

        <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
          {report.verdict && (
            <div className="flex items-center gap-1.5">
              <dt className="text-slate-400">Scan said</dt>
              <dd>
                <VerdictBadge verdict={report.verdict} />
              </dd>
            </div>
          )}
          {(report.purchasePlace || report.purchasedOn) && (
            <div className="flex items-center gap-1.5">
              <dt>
                <MapPin className="size-3.5 text-slate-400" aria-label="Bought at" />
              </dt>
              <dd>
                {[report.purchasePlace, report.purchasedOn && formatDate(report.purchasedOn)]
                  .filter(Boolean)
                  .join(', ')}
              </dd>
            </div>
          )}
          {report.country && (
            <div className="flex items-center gap-1.5">
              <dt className="text-slate-400">From</dt>
              <dd>
                {flag(report.country)} {countryName(report.country)}
              </dd>
            </div>
          )}
          {report.lang === 'bn' && (
            <div className="flex items-center gap-1.5">
              <dt>
                <Languages className="size-3.5 text-slate-400" aria-label="Language" />
              </dt>
              <dd>Written in Bangla</dd>
            </div>
          )}
          {report.contact && (
            <div className="flex items-center gap-1.5">
              <dt>
                <Phone className="size-3.5 text-slate-400" aria-label="Contact" />
              </dt>
              <dd className="font-medium text-slate-800 select-all">{report.contact}</dd>
            </div>
          )}
        </dl>

        {report.updates.length > 0 && (
          <ol className="mt-4 space-y-2 border-t border-slate-100 pt-3">
            {report.updates.map((update, index) => (
              <li key={index} className="text-sm">
                <span className="text-xs text-slate-500">
                  <Badge tone={REPORT_STATUS_STYLE[update.status].tone} className="mr-1.5">
                    {REPORT_STATUS_STYLE[update.status].label}
                  </Badge>
                  {update.by} ·{' '}
                  <time dateTime={update.at} title={formatDateTime(update.at)}>
                    {timeAgo(update.at)}
                  </time>
                </span>
                {update.note && <p className="mt-1 text-slate-700">{update.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="min-w-0">
        {report.canHandle ? (
          <HandleReport report={report} />
        ) : (
          <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500 ring-1 ring-slate-200">
            The brand owner or the platform operator handles this report; its status updates appear here.
          </p>
        )}
      </div>
    </li>
  );
}

function HandleReport({ report }: { report: Report }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<ReportStatus>(
    report.status === 'new' ? 'investigating' : report.status,
  );
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<Report>(`/v1/reports/${report.id}`, {
        method: 'PATCH',
        body: { status, note: note.trim() || undefined },
      }),
    onSuccess: async () => {
      setNote('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reports'] }),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
      ]);
    },
  });
  const unchanged = status === report.status && note.trim() === '';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!unchanged) save.mutate();
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
      <Field label="Status">
        {(props) => (
          <Select
            {...props}
            value={status}
            onChange={(event) => setStatus(event.target.value as ReportStatus)}
          >
            {REPORT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {REPORT_STATUS_STYLE[value].label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Note for the case history" hint="What you found or did. Kept with the report for good.">
        {(props) => (
          <Textarea
            {...props}
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>
      {save.isError && <ErrorNotice error={save.error} />}
      <Button type="submit" size="sm" loading={save.isPending} disabled={unchanged}>
        Save
      </Button>
      <p className="text-xs text-slate-500">
        Last change {formatDateTime(report.updatedAt)} · {formatNumber(report.updates.length)}{' '}
        {report.updates.length === 1 ? 'update' : 'updates'}
      </p>
    </form>
  );
}
