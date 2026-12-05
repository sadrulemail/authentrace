import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Boxes, Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { CATEGORY_STYLE, LotStatusBadge } from '../../components/domain';
import { ButtonLink, Card, cx, EmptyState, ErrorNotice, PageHeader, Spinner } from '../../components/ui';
import { api, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { countryName, formatDate, formatNumber } from '../../lib/format';
import type { LotSummary } from '../../lib/types';

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'recalled', label: 'Recalled' },
] as const;

export default function Lots() {
  const user = useUser();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const productId = params.get('productId') ?? undefined;
  const canCreate = user.organization.type === 'manufacturer' && user.role !== 'viewer';

  const lots = useQuery({
    queryKey: ['lots', status, productId],
    queryFn: () => api<LotSummary[]>(`/v1/lots${query({ status, productId })}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title="Lots"
        description="Production lots your organisation made, handled or received. Every unit in a lot is serialised and signed."
        actions={
          canCreate && (
            <ButtonLink to={productId ? `/app/lots/new?productId=${productId}` : '/app/lots/new'} icon={Plus}>
              New lot
            </ButtonLink>
          )
        }
      />

      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          {FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              onClick={() => {
                const next = new URLSearchParams(params);
                if (filter.value) next.set('status', filter.value);
                else next.delete('status');
                setParams(next, { replace: true });
              }}
              className={cx(
                'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset',
                status === filter.value
                  ? 'bg-teal-700 text-white ring-teal-700'
                  : 'text-slate-600 ring-slate-300 hover:bg-slate-50',
              )}
              aria-pressed={status === filter.value}
            >
              {filter.label}
            </button>
          ))}
          {productId && (
            <button
              type="button"
              className="ml-auto text-sm text-teal-700 hover:underline"
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete('productId');
                setParams(next, { replace: true });
              }}
            >
              Show all products
            </button>
          )}
        </div>

        {lots.isPending ? (
          <Spinner className="py-16" />
        ) : lots.isError ? (
          <ErrorNotice error={lots.error} className="m-4" />
        ) : lots.data.length === 0 ? (
          <EmptyState
            icon={Boxes}
            title="No lots yet"
            action={
              canCreate && (
                <ButtonLink to="/app/lots/new" icon={Plus}>
                  Register a lot
                </ButtonLink>
              )
            }
          >
            {canCreate
              ? 'Register a production lot to serialise its units and print signed QR labels.'
              : 'Lots appear here once a partner ships goods to your organisation.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Lot</th>
                  <th className="px-4 py-2.5 font-medium">Product</th>
                  <th className="px-4 py-2.5 text-right font-medium">Units</th>
                  <th className="px-4 py-2.5 text-right font-medium">Sold</th>
                  <th className="px-4 py-2.5 text-right font-medium">Events</th>
                  <th className="px-4 py-2.5 font-medium">Made</th>
                  <th className="px-4 py-2.5 font-medium">Expires</th>
                  <th className="px-4 py-2.5 font-medium">Market</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lots.data.map((lot) => {
                  const Icon = CATEGORY_STYLE[lot.product.category].icon;
                  return (
                    <tr key={lot.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <Link
                          to={`/app/lots/${lot.id}`}
                          className="font-mono text-sm font-medium text-teal-700 hover:underline"
                        >
                          {lot.lot}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                          <div className="min-w-0">
                            <p className="truncate text-slate-900">{lot.product.name}</p>
                            <p className="truncate text-xs text-slate-500">{lot.manufacturer.name}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatNumber(lot.quantity)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatNumber(lot.soldCount)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{formatNumber(lot.eventCount)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {formatDate(lot.manufacturedOn)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {formatDate(lot.expiresOn)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {lot.targetMarket ? countryName(lot.targetMarket) : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <LotStatusBadge status={lot.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
