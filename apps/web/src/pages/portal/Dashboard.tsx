import { VERDICTS } from '@authentrace/core';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Bell,
  Blocks,
  Boxes,
  Inbox,
  Package,
  Recycle,
  ScanLine,
  ScanSearch,
  ShieldCheck,
  Truck,
  Wrench,
} from 'lucide-react';
import { Link } from 'react-router';
import { EVENT_ICON, ITEM_STATUS_STYLE, VERDICT_STYLE, VerdictBadge } from '../../components/domain';
import { ScanChart } from '../../components/ScanChart';
import {
  Badge,
  ButtonLink,
  Card,
  EmptyState,
  ErrorNotice,
  PageHeader,
  Spinner,
  StatTile,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatNumber, plural, timeAgo } from '../../lib/format';
import { ENGLISH } from '../../lib/i18n';
import type { ShipmentList, Stats } from '../../lib/types';

export default function Dashboard() {
  const user = useUser();
  // Repair and recycling partners hold no stock: their work starts from a unit's code.
  const service = user.organization.type === 'service';
  const stats = useQuery({
    queryKey: ['stats'],
    queryFn: () => api<Stats>('/v1/stats'),
    refetchInterval: 60_000,
    enabled: !service,
  });
  const incoming = useQuery({
    queryKey: ['shipments', 'incoming', 'summary'],
    queryFn: () => api<ShipmentList>('/v1/shipments?direction=incoming&limit=1'),
    refetchInterval: 60_000,
    enabled: !service,
  });

  if (service) return <ServiceDashboard name={user.organization.name} />;

  if (stats.isPending) return <Spinner className="py-24" />;
  if (stats.isError) return <ErrorNotice error={stats.error} onRetry={() => void stats.refetch()} />;
  const data = stats.data;
  const flagged = data.scans.byVerdict.suspicious + data.scans.byVerdict.counterfeit;

  return (
    <>
      <PageHeader
        eyebrow={user.organization.name}
        title="Dashboard"
        description="Your lots, the units moving through the supply chain, and what consumers found when they checked them."
      />

      {data.reports.open > 0 && (
        <Link
          to="/app/reports"
          className="mb-6 flex items-center gap-3 rounded-xl bg-sky-50 p-4 text-sm text-sky-900 ring-1 ring-sky-200 transition-colors hover:bg-sky-100"
        >
          <Inbox className="size-5 shrink-0 text-sky-700" aria-hidden />
          <span>
            <span className="font-semibold">{plural(data.reports.open, 'consumer report')}</span> waiting for
            a response{data.reports.new > 0 && `, ${formatNumber(data.reports.new)} not yet looked at`}.
          </span>
          <ArrowRight className="ml-auto size-4 shrink-0" aria-hidden />
        </Link>
      )}

      {incoming.data && incoming.data.total > 0 && (
        <Link
          to="/app/shipments"
          className="mb-6 flex items-center gap-3 rounded-xl bg-teal-50 p-4 text-sm text-teal-900 ring-1 ring-teal-200 transition-colors hover:bg-teal-100"
        >
          <Truck className="size-5 shrink-0 text-teal-700" aria-hidden />
          <span>
            <span className="font-semibold">{plural(incoming.data.total, 'shipment')}</span> on the way to you
            {incoming.data.overdue > 0 && `, ${formatNumber(incoming.data.overdue)} overdue`}.
          </span>
          <ArrowRight className="ml-auto size-4 shrink-0" aria-hidden />
        </Link>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile icon={Package} label="Products" value={formatNumber(data.products)} />
        <StatTile
          icon={Boxes}
          label="Lots"
          value={formatNumber(data.lots)}
          hint={data.recalledLots > 0 ? `${data.recalledLots} recalled` : 'None recalled'}
        />
        <StatTile
          icon={ScanLine}
          label="Consumer verifications"
          value={formatNumber(data.scans.total)}
          hint={`${formatNumber(flagged)} flagged as suspicious or counterfeit`}
        />
        <StatTile
          icon={Blocks}
          label="Signed supply chain records"
          value={formatNumber(data.events.total)}
          hint={
            data.anchors.pendingEvents > 0
              ? `${formatNumber(data.anchors.pendingEvents)} waiting for the next blockchain anchor`
              : 'All anchored on the blockchain'
          }
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card
          title="Verifications, last 14 days"
          className="xl:col-span-2"
          actions={
            <Link
              to="/app/analytics"
              className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline"
            >
              Analytics <ArrowRight className="size-4" aria-hidden />
            </Link>
          }
        >
          {data.scans.total === 0 ? (
            <EmptyState icon={ScanLine} title="No verifications yet">
              Scans appear here once consumers check your products.
            </EmptyState>
          ) : (
            <ScanChart days={data.scans.last14Days} />
          )}
        </Card>

        <Card title="Verdicts">
          <ul className="space-y-3">
            {VERDICTS.map((verdict) => {
              const count = data.scans.byVerdict[verdict];
              const share = data.scans.total ? Math.round((count / data.scans.total) * 100) : 0;
              return (
                <li key={verdict} className="flex items-center justify-between gap-3">
                  <VerdictBadge verdict={verdict} />
                  <span className="text-sm text-slate-900 tabular-nums">
                    {formatNumber(count)} <span className="text-slate-400">· {share}%</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="mt-5 border-t border-slate-100 pt-4">
            <p className="text-xs font-medium text-slate-500">Units by status</p>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {(Object.keys(ITEM_STATUS_STYLE) as Array<keyof typeof ITEM_STATUS_STYLE>).map((status) => (
                <li key={status}>
                  <Badge tone={ITEM_STATUS_STYLE[status].tone}>
                    {ITEM_STATUS_STYLE[status].label}: {formatNumber(data.items.byStatus[status])}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card
          title="Latest counterfeit alerts"
          actions={
            <Link
              to="/app/alerts"
              className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline"
            >
              All alerts <ArrowRight className="size-4" aria-hidden />
            </Link>
          }
          padded={false}
        >
          {data.recentAlerts.length === 0 ? (
            <EmptyState icon={ShieldCheck} title="No alerts">
              Suspicious and counterfeit scans of your products will show up here.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.recentAlerts.map((alert) => {
                const Icon = VERDICT_STYLE[alert.verdict].icon;
                return (
                  <li key={alert.id} className="flex gap-3 px-5 py-3">
                    <Icon
                      className={
                        alert.verdict === 'counterfeit'
                          ? 'mt-0.5 size-4 shrink-0 text-rose-600'
                          : 'mt-0.5 size-4 shrink-0 text-orange-600'
                      }
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="truncate text-sm font-medium text-slate-900">
                          {alert.productName ?? `Unknown code (GTIN ${alert.gtin})`}
                        </p>
                        <span className="text-xs text-slate-500">{timeAgo(alert.scannedAt)}</span>
                      </div>
                      <p className="text-xs text-slate-500">
                        {alert.lot} · {alert.serial} {alert.country && `· ${alert.country}`}
                      </p>
                      <p className="mt-1 line-clamp-2 text-sm text-slate-600">{alert.reasons[0]?.message}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card
          title="Recent supply chain events"
          actions={
            <Link
              to="/app/lots"
              className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 hover:underline"
            >
              All lots <ArrowRight className="size-4" aria-hidden />
            </Link>
          }
          padded={false}
        >
          {data.recentEvents.length === 0 ? (
            <EmptyState icon={Bell} title="No events yet" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.recentEvents.map((event) => {
                const Icon = EVENT_ICON[event.type];
                return (
                  <li key={event.id}>
                    <Link to={`/app/lots/${event.lotId}`} className="flex gap-3 px-5 py-3 hover:bg-slate-50">
                      <Icon className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="truncate text-sm font-medium text-slate-900">
                            {ENGLISH.eventLabel(event.type)} · {event.productName}
                          </p>
                          <span className="text-xs text-slate-500">{timeAgo(event.occurredAt)}</span>
                        </div>
                        <p className="truncate text-xs text-slate-500">
                          Lot {event.lot} · {plural(event.itemCount, 'unit')} · {event.actorName}
                          {event.recipientName && ` → ${event.recipientName}`}
                        </p>
                      </div>
                      {event.anchored && (
                        <Blocks className="mt-0.5 size-4 shrink-0 text-teal-600" aria-label="Anchored" />
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function ServiceDashboard({ name }: { name: string }) {
  return (
    <>
      <PageHeader
        eyebrow={name}
        title="Dashboard"
        description="Record repairs and recycling on the products people bring in. Each record is signed and joins the product's public journey."
      />
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          {
            icon: ScanSearch,
            title: 'Look a unit up',
            body: 'Scan or paste the code on the product to see its journey, owner registration and recalls.',
          },
          {
            icon: Wrench,
            title: 'Record a repair',
            body: 'Describe the work: the owner and every later buyer see it, with the repair count in the passport.',
          },
          {
            icon: Recycle,
            title: 'Record recycling',
            body: 'Ends the unit’s life: its code then verifies as recycled and cannot be reused on a fake.',
          },
        ].map((step) => (
          <Card key={step.title}>
            <step.icon className="size-5 text-teal-700" aria-hidden />
            <p className="mt-3 font-semibold text-slate-900">{step.title}</p>
            <p className="mt-1 text-sm text-slate-600">{step.body}</p>
          </Card>
        ))}
      </div>
      <div className="mt-6">
        <ButtonLink to="/app/units" icon={ScanSearch}>
          Open unit lookup
        </ButtonLink>
      </div>
    </>
  );
}
