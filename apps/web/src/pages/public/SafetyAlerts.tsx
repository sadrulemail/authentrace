import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ExternalLink, ShieldAlert, Siren, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CATEGORY_STYLE } from '../../components/domain';
import { Badge, Button, cx, EmptyState, SearchInput, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { flag, formatDate, formatNumber } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { PublicAlert } from '../../lib/types';

const KINDS = ['recall', 'counterfeit_warning', 'safety_notice'] as const;
const PAGE = 20;

const KIND_STYLE: Record<PublicAlert['kind'], { icon: typeof Siren; ring: string; iconTone: string }> = {
  recall: { icon: Siren, ring: 'ring-violet-200', iconTone: 'bg-violet-50 text-violet-700 ring-violet-200' },
  counterfeit_warning: {
    icon: ShieldAlert,
    ring: 'ring-rose-200',
    iconTone: 'bg-rose-50 text-rose-700 ring-rose-200',
  },
  safety_notice: {
    icon: TriangleAlert,
    ring: 'ring-amber-200',
    iconTone: 'bg-amber-50 text-amber-700 ring-amber-200',
  },
};

/** Public list of recalled lots and published counterfeit and safety warnings. */
export default function SafetyAlerts() {
  const { t, lang } = useI18n();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<PublicAlert['kind'] | null>(null);
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    // A new search starts again from the first page.
    const timer = setTimeout(() => {
      setQ(search.trim());
      setLimit(PAGE);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    document.title = `${t('alerts.title')} · AuthenTrace`;
    return () => {
      document.title = 'AuthenTrace: verify your product';
    };
  }, [t]);

  const alerts = useQuery({
    queryKey: ['public-alerts', q, kind, limit],
    queryFn: () => {
      const params = new URLSearchParams({ limit: String(limit), offset: '0' });
      if (q) params.set('q', q);
      if (kind) params.set('kind', kind);
      return api<{ total: number; alerts: PublicAlert[] }>(`/v1/public/alerts?${params}`);
    },
    placeholderData: keepPreviousData,
  });

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:py-12">
      <h1 className="text-3xl font-semibold tracking-tight">{t('alerts.title')}</h1>
      <p className="mt-2 max-w-2xl text-slate-600">{t('alerts.intro')}</p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput
          label={t('alerts.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div role="tablist" className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 text-sm">
          {([null, ...KINDS] as const).map((value) => (
            <button
              key={value ?? 'all'}
              type="button"
              role="tab"
              aria-selected={kind === value}
              onClick={() => {
                setKind(value);
                setLimit(PAGE);
              }}
              className={cx(
                'rounded-md px-3 py-1.5 font-medium transition-colors',
                kind === value ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {value ? t(`alerts.${value}`) : t('alerts.all')}
            </button>
          ))}
        </div>
      </div>

      {alerts.isPending ? (
        <Spinner className="py-16" />
      ) : alerts.isError ? (
        <p role="alert" className="mt-8 text-sm text-rose-700">
          {t('verify.error')}
        </p>
      ) : alerts.data.alerts.length === 0 ? (
        <EmptyState icon={Siren} title={t('alerts.empty')} />
      ) : (
        <>
          <p className="mt-6 text-sm text-slate-500">
            {t('alerts.count', { count: formatNumber(alerts.data.total, lang), n: alerts.data.total })}
          </p>
          <ul className="mt-3 space-y-3">
            {alerts.data.alerts.map((alert) => (
              <AlertItem key={`${alert.kind}:${alert.id}`} alert={alert} />
            ))}
          </ul>
          {alerts.data.alerts.length < alerts.data.total && (
            <div className="mt-6 text-center">
              <Button variant="secondary" loading={alerts.isFetching} onClick={() => setLimit(limit + PAGE)}>
                {t('alerts.more')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function AlertItem({ alert }: { alert: PublicAlert }) {
  const { t, lang } = useI18n();
  const style = KIND_STYLE[alert.kind];
  const Icon = style.icon;
  const CategoryIcon = CATEGORY_STYLE[alert.product.category].icon;
  return (
    <li className={cx('flex gap-4 rounded-xl bg-white p-4 shadow-xs ring-1 sm:p-5', style.ring)}>
      <span
        className={cx('flex size-10 shrink-0 items-center justify-center rounded-lg ring-1', style.iconTone)}
      >
        <Icon className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            tone={
              alert.kind === 'recall' ? 'violet' : alert.kind === 'counterfeit_warning' ? 'rose' : 'amber'
            }
          >
            {alert.kind === 'recall' ? t('alerts.kindRecall') : t(`notice.${alert.kind}`)}
          </Badge>
          {alert.severity && (
            <Badge tone={alert.severity === 'low' ? 'amber' : 'rose'}>{t(`recall.${alert.severity}`)}</Badge>
          )}
          <time dateTime={alert.at} className="text-xs text-slate-500">
            {formatDate(alert.at, lang)}
          </time>
        </div>
        <p className="mt-2 flex items-center gap-1.5 font-semibold text-slate-900">
          <CategoryIcon className="size-4 shrink-0 text-slate-500" aria-hidden />
          <span className="min-w-0">{alert.product.name}</span>
        </p>
        <p className="text-xs text-slate-500">
          {alert.manufacturer.name} {flag(alert.manufacturer.country)} · GTIN {alert.product.gtin}
          {alert.lot && <> · {t('alerts.lot', { lot: alert.lot })}</>}
        </p>
        <p className="mt-2 text-sm font-medium text-slate-800">{alert.title}</p>
        {alert.body && (
          <p className="mt-1 text-sm whitespace-pre-line text-slate-600">
            {alert.kind === 'recall' && <span className="font-medium">{t('recall.what')}: </span>}
            {alert.body}
          </p>
        )}
        <p className="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
          <span>{t('alerts.by', { name: alert.publisher })}</span>
          {alert.url && /^https?:\/\//i.test(alert.url) && (
            <a
              href={alert.url}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline"
            >
              {alert.kind === 'recall' ? t('recall.notice') : t('notice.more')}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          )}
        </p>
      </div>
    </li>
  );
}
