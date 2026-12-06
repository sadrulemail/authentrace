import type { ContainerKind, ContainerStatus, OrgType } from '@authentrace/core';
import { isValidSscc } from '@authentrace/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Container, PackagePlus, Plus, ScanLine, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Textarea,
  type Tone,
} from '../../components/ui';
import { api, ApiError, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatNumber, plural, timeAgo } from '../../lib/format';
import { parseSerials } from '../../lib/serials';
import type { ContainerDetail, ContainerSummary, LotSummary } from '../../lib/types';

export const CONTAINER_STATUS_STYLE: Record<ContainerStatus, { tone: Tone; label: string }> = {
  in_stock: { tone: 'emerald', label: 'In stock' },
  in_transit: { tone: 'sky', label: 'In transit' },
  unpacked: { tone: 'slate', label: 'Unpacked' },
};

export const KIND_LABEL: Record<ContainerKind, string> = { case: 'Case', pallet: 'Pallet' };

const CUSTODIANS: readonly OrgType[] = ['manufacturer', 'distributor', 'logistics', 'retailer'];

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'in_stock', label: 'In stock' },
  { value: 'in_transit', label: 'In transit' },
  { value: 'unpacked', label: 'Unpacked' },
] as const;

/** SSCC grouped for reading aloud and checking against a label: extension, then the rest. */
export function formatSscc(sscc: string): string {
  return `${sscc.slice(0, 1)} ${sscc.slice(1, 17)} ${sscc.slice(17)}`;
}

export function ContainerStatusBadge({ status }: { status: ContainerStatus }) {
  const style = CONTAINER_STATUS_STYLE[status];
  return <Badge tone={style.tone}>{style.label}</Badge>;
}

/** Turns a scanned label (an SSCC, "(00)…" or a Digital Link URL with /00/) into the SSCC. */
function ssccFrom(input: string): string | null {
  const text = input.trim();
  const fromLink = /\/00\/(\d{18})(?:[/?#]|$)/.exec(text)?.[1];
  const digits = fromLink ?? text.replace(/^\(00\)/, '').replace(/\s+/g, '');
  return isValidSscc(digits) ? digits : null;
}

export default function Containers() {
  const user = useUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const scanned = params.get('sscc');
  const canPack = CUSTODIANS.includes(user.organization.type) && user.role !== 'viewer';
  const [packing, setPacking] = useState(false);
  const [lookup, setLookup] = useState(() => scanned ?? '');
  const [lookupError, setLookupError] = useState<string | null>(null);

  const containers = useQuery({
    queryKey: ['containers', status],
    queryFn: () =>
      api<{ total: number; containers: ContainerSummary[] }>(
        `/v1/containers${query({ status, limit: 200 })}`,
      ),
    placeholderData: keepPreviousData,
  });

  const find = useMutation({
    mutationFn: (sscc: string) => api<ContainerDetail>(`/v1/containers/sscc/${sscc}`),
    onSuccess: (container) => navigate(`/app/containers/${container.id}`, { replace: Boolean(scanned) }),
    onError: (error) =>
      setLookupError(
        error instanceof ApiError && error.status === 404
          ? 'No case or pallet with this SSCC is visible to your organisation.'
          : error.message,
      ),
  });

  // A scanned label opens /00/{sscc}, which lands here with ?sscc=.
  const { mutate: findSscc } = find;
  useEffect(() => {
    if (scanned) findSscc(scanned);
  }, [scanned, findSscc]);

  function submitLookup(event: FormEvent) {
    event.preventDefault();
    setLookupError(null);
    const sscc = ssccFrom(lookup);
    if (!sscc) {
      setLookupError('An SSCC has 18 digits and a valid check digit.');
      return;
    }
    find.mutate(sscc);
  }

  return (
    <>
      <PageHeader
        title="Cases and pallets"
        description="Logistic units identified by an SSCC (GS1 AI 00). Units packed into one travel with it: ship, receive or unpack the case and every unit inside is recorded, signed and chained to its lot."
        actions={
          canPack &&
          !packing && (
            <Button icon={PackagePlus} onClick={() => setPacking(true)}>
              Pack a case
            </Button>
          )
        }
      />

      {packing && <PackForm onClose={() => setPacking(false)} />}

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
                next.delete('sscc');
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
          <form onSubmit={submitLookup} className="ml-auto flex items-center gap-2" role="search">
            <label htmlFor="sscc-lookup" className="sr-only">
              Find by SSCC
            </label>
            <Input
              id="sscc-lookup"
              value={lookup}
              onChange={(event) => {
                setLookup(event.target.value);
                setLookupError(null);
              }}
              placeholder="Scan or type an SSCC"
              className="w-56 py-1.5 font-mono"
              aria-invalid={lookupError ? true : undefined}
              aria-describedby={lookupError ? 'sscc-lookup-error' : undefined}
            />
            <Button type="submit" variant="secondary" size="sm" icon={ScanLine} loading={find.isPending}>
              Find
            </Button>
          </form>
          {lookupError && (
            <p id="sscc-lookup-error" className="w-full text-right text-xs text-rose-700" role="alert">
              {lookupError}
            </p>
          )}
        </div>

        {containers.isPending ? (
          <Spinner className="py-16" />
        ) : containers.isError ? (
          <ErrorNotice error={containers.error} className="m-4" />
        ) : containers.data.containers.length === 0 ? (
          <EmptyState
            icon={Container}
            title={status ? 'Nothing here' : 'No cases or pallets yet'}
            action={
              canPack &&
              !packing && (
                <Button icon={Plus} onClick={() => setPacking(true)}>
                  Pack a case
                </Button>
              )
            }
          >
            {canPack
              ? 'Pack units you hold into a case or pallet to ship them together under one SSCC label.'
              : 'Cases and pallets appear here once a partner ships one to your organisation.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">SSCC</th>
                  <th className="px-4 py-2.5 font-medium">Case or pallet</th>
                  <th className="px-4 py-2.5 text-right font-medium">Units</th>
                  <th className="px-4 py-2.5 text-right font-medium">Lots</th>
                  <th className="px-4 py-2.5 font-medium">Held by</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {containers.data.containers.map((container) => (
                  <tr key={container.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link
                        to={`/app/containers/${container.id}`}
                        className="font-mono text-sm font-medium whitespace-nowrap text-teal-700 hover:underline"
                      >
                        {formatSscc(container.sscc)}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-slate-900">{KIND_LABEL[container.kind]}</p>
                      {container.label && <p className="text-xs text-slate-500">{container.label}</p>}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatNumber(container.unitCount)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatNumber(container.lotCount)}</td>
                    <td className="px-4 py-3">
                      <p className="text-slate-900">{container.custodian.name}</p>
                      {container.pendingRecipient && (
                        <p className="text-xs text-slate-500">to {container.pendingRecipient.name}</p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ContainerStatusBadge status={container.status} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                      {timeAgo(container.updatedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

type Mode = 'all' | 'quantity' | 'serials';
interface Row {
  key: number;
  lotId: string;
  mode: Mode;
  quantity: string;
  serials: string;
}

let rowKey = 0;
const newRow = (): Row => ({ key: ++rowKey, lotId: '', mode: 'all', quantity: '', serials: '' });

function PackForm({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useUser();
  const [kind, setKind] = useState<ContainerKind>('case');
  const [label, setLabel] = useState('');
  const [rows, setRows] = useState<Row[]>(() => [newRow()]);
  const [locationName, setLocationName] = useState('');
  const [country, setCountry] = useState(user.organization.country);
  const [formError, setFormError] = useState<string | null>(null);

  // Only lots with loose units this organisation holds, so every choice can be packed.
  const lots = useQuery({
    queryKey: ['lots', 'packable'],
    queryFn: () => api<LotSummary[]>('/v1/lots?packable=true'),
  });
  const packableLots = lots.data ?? [];

  const pack = useMutation({
    mutationFn: (body: unknown) => api<ContainerDetail>('/v1/containers', { method: 'POST', body }),
    onSuccess: async (container) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['containers'] }),
        queryClient.invalidateQueries({ queryKey: ['lots'] }),
      ]);
      navigate(`/app/containers/${container.id}`);
    },
  });

  const update = (key: number, patch: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const contents: Array<{ lotId: string; quantity?: number; serials?: string[] }> = [];
    for (const row of rows) {
      if (!row.lotId) return setFormError('Choose a lot on every line, or remove the line.');
      if (row.mode === 'quantity') {
        const quantity = Number(row.quantity);
        if (!Number.isInteger(quantity) || quantity < 1)
          return setFormError('Enter a whole number of units.');
        contents.push({ lotId: row.lotId, quantity });
      } else if (row.mode === 'serials') {
        const parsed = parseSerials(row.serials);
        if (parsed.error) return setFormError(parsed.error);
        if (parsed.serials.length === 0) return setFormError('List the serials to pack.');
        contents.push({ lotId: row.lotId, serials: parsed.serials });
      } else {
        contents.push({ lotId: row.lotId });
      }
    }
    if (new Set(contents.map((content) => content.lotId)).size !== contents.length) {
      return setFormError('List each lot once.');
    }
    pack.mutate({
      kind,
      label: label.trim() || undefined,
      contents,
      location: locationName.trim()
        ? { name: locationName.trim(), country: country.trim().toUpperCase() }
        : undefined,
    });
  }

  const noPrefix = !user.organization.gs1CompanyPrefix;

  return (
    <Card
      title="Pack a case or pallet"
      description="Loose units you hold go in; an SSCC is issued from your GS1 Company Prefix and a packing event is signed for each lot."
      actions={
        <Button variant="ghost" size="sm" icon={X} onClick={onClose}>
          Cancel
        </Button>
      }
      className="mb-6"
    >
      {noPrefix ? (
        <p className="text-sm text-amber-800">
          Your organisation has no GS1 Company Prefix, which SSCCs are built from. Ask the platform operator
          to add it to your organisation.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Type">
              {(props) => (
                <Select
                  {...props}
                  value={kind}
                  onChange={(event) => setKind(event.target.value as ContainerKind)}
                >
                  <option value="case">Case</option>
                  <option value="pallet">Pallet</option>
                </Select>
              )}
            </Field>
            <Field label="Label (optional)" className="sm:col-span-2">
              {(props) => (
                <Input
                  {...props}
                  maxLength={80}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="e.g. Order 4471, pallet 2 of 3"
                />
              )}
            </Field>
          </div>

          <fieldset className="space-y-3">
            <legend className="mb-1.5 text-sm font-medium text-slate-800">Contents</legend>
            {lots.isError && <ErrorNotice error={lots.error} onRetry={() => void lots.refetch()} />}
            {lots.isSuccess && packableLots.length === 0 && (
              <p className="text-sm text-amber-800">
                Your organisation holds no loose units to pack: every unit it holds is already in a case,
                shipped or sold.
              </p>
            )}
            {rows.map((row, index) => (
              <div
                key={row.key}
                className="grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-[minmax(0,2fr)_minmax(11rem,1fr)_minmax(0,1.5fr)_auto]"
              >
                <Select
                  aria-label={`Lot ${index + 1}`}
                  value={row.lotId}
                  onChange={(event) => update(row.key, { lotId: event.target.value })}
                >
                  <option value="">{lots.isPending ? 'Loading lots…' : 'Choose a lot…'}</option>
                  {packableLots.map((lot) => (
                    <option key={lot.id} value={lot.id}>
                      {lot.lot} · {lot.product.name} · {lot.packableUnits ?? 0} loose
                      {lot.status === 'recalled' ? ' (recalled)' : ''}
                    </option>
                  ))}
                </Select>
                <Select
                  aria-label={`What to pack from lot ${index + 1}`}
                  value={row.mode}
                  onChange={(event) => update(row.key, { mode: event.target.value as Mode })}
                >
                  <option value="all">All units I hold</option>
                  <option value="quantity">A number of units</option>
                  <option value="serials">These serials</option>
                </Select>
                {row.mode === 'quantity' ? (
                  <Input
                    aria-label={`Units from lot ${index + 1}`}
                    type="number"
                    min={1}
                    max={packableLots.find((lot) => lot.id === row.lotId)?.packableUnits}
                    value={row.quantity}
                    onChange={(event) => update(row.key, { quantity: event.target.value })}
                    placeholder="Units"
                  />
                ) : row.mode === 'serials' ? (
                  <Textarea
                    aria-label={`Serials from lot ${index + 1}`}
                    rows={1}
                    value={row.serials}
                    onChange={(event) => update(row.key, { serials: event.target.value })}
                    placeholder="SN000001..SN000012"
                    className="font-mono"
                  />
                ) : (
                  <p className="self-center text-xs text-slate-500">Every loose unit of this lot you hold</p>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon={Trash2}
                  onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                  disabled={rows.length === 1}
                  aria-label={`Remove lot ${index + 1}`}
                />
              </div>
            ))}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={Plus}
              onClick={() => setRows((current) => [...current, newRow()])}
              disabled={rows.length >= 50}
            >
              Add another lot
            </Button>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Location (optional)" className="sm:col-span-2">
              {(props) => (
                <Input
                  {...props}
                  value={locationName}
                  onChange={(event) => setLocationName(event.target.value)}
                  placeholder="Warehouse, city"
                />
              )}
            </Field>
            <Field label="Country">
              {(props) => (
                <Input
                  {...props}
                  maxLength={2}
                  value={country}
                  onChange={(event) => setCountry(event.target.value)}
                />
              )}
            </Field>
          </div>

          {(formError || pack.isError) && (
            <p className="text-sm text-rose-700" role="alert">
              {formError ?? pack.error?.message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" icon={PackagePlus} loading={pack.isPending}>
              Pack and issue SSCC
            </Button>
            <p className="text-xs text-slate-500">
              {plural(rows.length, 'lot')} · packed units leave loose stock until the case is unpacked
            </p>
          </div>
        </form>
      )}
    </Card>
  );
}
