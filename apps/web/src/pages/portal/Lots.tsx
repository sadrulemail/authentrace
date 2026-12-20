import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Boxes, FileSpreadsheet, Plus } from 'lucide-react';
import { useDeferredValue, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CATEGORY_STYLE, LotStatusBadge } from '../../components/domain';
import {
  Button,
  ButtonLink,
  Card,
  cx,
  EmptyState,
  errorMessage,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Pager,
  SearchInput,
  Spinner,
} from '../../components/ui';
import { apiPage, download, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { countryName, formatDate, formatNumber } from '../../lib/format';
import type { LotSummary } from '../../lib/types';

const PAGE_SIZE = 50;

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
  const [exporting, setExporting] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const deferredSearch = useDeferredValue(search.trim());
  const filtered = Boolean(status || productId || deferredSearch);

  const lots = useQuery({
    queryKey: ['lots', status, productId, deferredSearch, page],
    queryFn: () =>
      apiPage<LotSummary>(
        `/v1/lots${query({ status, productId, search: deferredSearch, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`,
      ),
    placeholderData: keepPreviousData,
  });

  /** Filters live in the URL, so a filtered list can be linked to and survives "back". */
  function setFilter(name: 'status' | 'productId', value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
    setPage(0);
  }

  return (
    <>
      <PageHeader
        title="Lots"
        description="Production lots your organisation made, handled or received. Every unit in a lot is serialised and signed."
        actions={
          <>
            <Button variant="secondary" icon={FileSpreadsheet} onClick={() => setExporting((open) => !open)}>
              FSMA 204 export
            </Button>
            {canCreate && (
              <ButtonLink
                to={productId ? `/app/lots/new?productId=${productId}` : '/app/lots/new'}
                icon={Plus}
              >
                New lot
              </ButtonLink>
            )}
          </>
        }
      />

      {exporting && <Fsma204Export onClose={() => setExporting(false)} />}

      <Card padded={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          {FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              onClick={() => setFilter('status', filter.value)}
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
              className="text-sm text-teal-700 hover:underline"
              onClick={() => setFilter('productId', '')}
            >
              Show all products
            </button>
          )}
          <SearchInput
            label="Search by lot, product, GTIN or serial"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
            className="ml-auto max-w-md"
          />
        </div>

        {lots.isPending ? (
          <Spinner className="py-16" />
        ) : lots.isError ? (
          <ErrorNotice error={lots.error} className="m-4" />
        ) : lots.data.total === 0 && filtered ? (
          <EmptyState icon={Boxes} title="No lots match">
            Try another search or filter.
          </EmptyState>
        ) : lots.data.total === 0 ? (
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
                {lots.data.items.map((lot) => {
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
        {lots.data && <Pager page={page} pageSize={PAGE_SIZE} total={lots.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}

/**
 * The FDA Food Traceability Rule lets FDA ask for an electronic sortable spreadsheet of the key
 * data elements of a food's critical tracking events within 24 hours (21 CFR 1.1455(c)(3)(ii)).
 */
function Fsma204Export({ onClose }: { onClose: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (from && to && from > to) {
      setError('The start date is after the end date.');
      return;
    }
    setBusy(true);
    try {
      await download(
        `/v1/exports/fsma204${query({ from, to })}`,
        `fsma204-food-${from || 'start'}-${to || today}.csv`,
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="FSMA 204 sortable spreadsheet"
      description="Transformation, shipping and receiving events of the food lots you can see, one row per event with its key data elements, sorted by traceability lot code. FDA can request this within 24 hours."
      className="mb-6"
    >
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Field label="From">
          {(props) => (
            <Input
              {...props}
              type="date"
              max={today}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          )}
        </Field>
        <Field label="To">
          {(props) => (
            <Input {...props} type="date" max={today} value={to} onChange={(e) => setTo(e.target.value)} />
          )}
        </Field>
        <Button type="submit" icon={FileSpreadsheet} loading={busy}>
          Download CSV
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Close
        </Button>
        {error && (
          <p className="w-full text-sm text-rose-700" role="alert">
            {error}
          </p>
        )}
      </form>
    </Card>
  );
}
