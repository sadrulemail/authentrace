import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ClockAlert, Container, PackageCheck, Truck, Undo2 } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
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
  Pager,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatDateTime, formatNumber, plural, timeAgo } from '../../lib/format';
import { parseSerials, summariseSerials } from '../../lib/serials';
import type { Shipment, ShipmentDetail, ShipmentList } from '../../lib/types';
import { formatSscc, KIND_LABEL } from './Containers';

const PAGE_SIZE = 25;
type Direction = 'incoming' | 'outgoing' | 'all';
type Action = 'receive' | 'cancel';

const TABS: Array<{ value: Direction; label: string; empty: string }> = [
  { value: 'incoming', label: 'Incoming', empty: 'Nothing is on its way to your organisation.' },
  { value: 'outgoing', label: 'Outgoing', empty: 'Everything you shipped has arrived.' },
  { value: 'all', label: 'All', empty: 'No goods are on their way.' },
];

export default function Shipments() {
  const user = useUser();
  const [params, setParams] = useSearchParams();
  const watches = user.organization.type === 'platform' || user.organization.type === 'regulator';
  const tabs = TABS.filter(({ value }) => (value === 'all') === watches);
  const tab = tabs.find(({ value }) => value === params.get('direction')) ?? tabs[0]!;
  const [page, setPage] = useState(0);

  const shipments = useQuery({
    queryKey: ['shipments', tab.value, page],
    queryFn: () =>
      api<ShipmentList>(
        `/v1/shipments${query({ direction: tab.value, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`,
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title="Shipments"
        description="Goods on their way between partners, the longest-travelling first. Receive what arrives, or take back what was never delivered."
      />
      <Card padded={false}>
        {tabs.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
            {tabs.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                aria-pressed={tab.value === value}
                onClick={() => {
                  setPage(0);
                  setParams({ direction: value }, { replace: true });
                }}
                className={cx(
                  'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset',
                  tab.value === value
                    ? 'bg-teal-700 text-white ring-teal-700'
                    : 'text-slate-600 ring-slate-300 hover:bg-slate-50',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {shipments.isPending ? (
          <Spinner className="py-16" />
        ) : shipments.isError ? (
          <ErrorNotice error={shipments.error} className="m-4" onRetry={() => void shipments.refetch()} />
        ) : shipments.data.total === 0 ? (
          <EmptyState icon={Truck} title="No shipments">
            {tab.empty}
          </EmptyState>
        ) : (
          <>
            {shipments.data.overdue > 0 && (
              <p className="flex items-center gap-2 border-b border-amber-100 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
                <ClockAlert className="size-4 shrink-0" aria-hidden />
                {plural(shipments.data.overdue, 'shipment')} on the way for more than{' '}
                {plural(shipments.data.overdueAfterDays, 'day')}. Check with the partner.
              </p>
            )}
            <ul className="divide-y divide-slate-100">
              {shipments.data.shipments.map((shipment) => (
                <ShipmentRow key={shipment.id} shipment={shipment} direction={tab.value} />
              ))}
            </ul>
            <Pager page={page} pageSize={PAGE_SIZE} total={shipments.data.total} onPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}

function ShipmentRow({ shipment, direction }: { shipment: Shipment; direction: Direction }) {
  const [action, setAction] = useState<Action | null>(null);
  const { receive, cancel } = shipment.permissions;
  return (
    <li className="p-4">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-72">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-slate-900">
            {direction === 'incoming' ? (
              <>From {shipment.from.name}</>
            ) : direction === 'outgoing' ? (
              <>To {shipment.to.name}</>
            ) : (
              <>
                {shipment.from.name} <ArrowRight className="size-3.5 text-slate-400" aria-label="to" />{' '}
                {shipment.to.name}
              </>
            )}
            {shipment.overdue && (
              <Badge tone="amber" icon={ClockAlert}>
                Overdue
              </Badge>
            )}
            {shipment.lots.some((lot) => lot.recalled) && <Badge tone="rose">Recalled</Badge>}
          </p>
          <ul className="mt-1 space-y-0.5 text-sm text-slate-600">
            {shipment.lots.map((lot) => (
              <li key={lot.lotId}>
                {formatNumber(lot.units)} × {lot.productName}, lot{' '}
                <Link to={`/app/lots/${lot.lotId}`} className="font-mono text-teal-700 hover:underline">
                  {lot.lot}
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-slate-500">
            <time dateTime={shipment.shippedAt} title={formatDateTime(shipment.shippedAt)}>
              Shipped {timeAgo(shipment.shippedAt)}
            </time>
            {shipment.reference && <> · Reference {shipment.reference}</>}
            {shipment.kind !== 'units' && shipment.sscc && (
              <>
                {' · '}
                <Link
                  to={`/app/containers/${shipment.containerId}`}
                  className="inline-flex items-center gap-1 text-teal-700 hover:underline"
                >
                  <Container className="size-3" aria-hidden />
                  {KIND_LABEL[shipment.kind]} <span className="font-mono">{formatSscc(shipment.sscc)}</span>
                </Link>
              </>
            )}
          </p>
        </div>
        {action === null && (
          <div className="flex items-center gap-2">
            {receive && (
              <Button size="sm" icon={PackageCheck} onClick={() => setAction('receive')}>
                Receive
              </Button>
            )}
            {cancel && (
              <Button size="sm" variant="secondary" icon={Undo2} onClick={() => setAction('cancel')}>
                Cancel shipment
              </Button>
            )}
          </div>
        )}
      </div>
      {action && <ActionForm shipment={shipment} action={action} onClose={() => setAction(null)} />}
    </li>
  );
}

function ActionForm({
  shipment,
  action,
  onClose,
}: {
  shipment: Shipment;
  action: Action;
  onClose: () => void;
}) {
  const user = useUser();
  const queryClient = useQueryClient();
  const group = useId();
  const loose = shipment.kind === 'units';
  const receiving = action === 'receive';
  const [part, setPart] = useState(false);
  const [serials, setSerials] = useState('');
  const [locationName, setLocationName] = useState('');
  const [temperature, setTemperature] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: ['shipment', shipment.id],
    queryFn: () => api<ShipmentDetail>(`/v1/shipments/${shipment.id}`),
  });

  const submit = useMutation({
    mutationFn: (body: unknown) => api(`/v1/shipments/${shipment.id}/${action}`, { method: 'POST', body }),
    onSuccess: async () => {
      onClose();
      const stale = ['shipments', 'containers', 'container', 'lots', 'lot', 'lot-items', 'stats'];
      await Promise.all(stale.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const parsed = part ? parseSerials(serials) : { serials: [] };
    if (parsed.error || (part && parsed.serials.length === 0)) {
      setFormError(parsed.error ?? 'List the serial numbers, or choose the whole shipment.');
      return;
    }
    const data: Record<string, string | number> = {};
    if (temperature.trim() !== '') data.temperatureC = Number(temperature);
    if (note.trim()) data[receiving ? 'note' : 'reason'] = note.trim();
    submit.mutate({
      serials: part ? parsed.serials : undefined,
      location: locationName.trim()
        ? { name: locationName.trim(), country: user.organization.country }
        : undefined,
      data,
    });
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 space-y-4 rounded-lg bg-slate-50 p-4">
      <div>
        <p className="text-sm font-medium text-slate-900">
          {receiving
            ? `Receive ${loose ? 'the units' : `the ${shipment.kind}`} from ${shipment.from.name}`
            : `Take ${loose ? 'the units' : `the ${shipment.kind}`} back`}
        </p>
        <p className="mt-0.5 text-sm text-slate-600">
          {receiving
            ? 'Count and check the goods first: this signs that your organisation holds them now.'
            : `For goods that never left, or came back undelivered. ${shipment.to.name} can no longer receive them.`}
        </p>
        {detail.data && (
          <p className="mt-1 font-mono text-xs text-slate-500">{summariseSerials(detail.data.serials)}</p>
        )}
      </div>

      {loose && (
        <fieldset>
          <legend className="sr-only">Units</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-700">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={group}
                className="accent-teal-700"
                checked={!part}
                onChange={() => setPart(false)}
              />
              All {plural(shipment.units, 'unit')}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={group}
                className="accent-teal-700"
                checked={part}
                onChange={() => setPart(true)}
              />
              Only some units
            </label>
          </div>
          {part && (
            <Field
              label="Serial numbers"
              hint="Ranges work: SN000001..SN000050. The other units stay on their way."
              className="mt-3"
            >
              {(props) => (
                <Textarea
                  {...props}
                  rows={2}
                  value={serials}
                  onChange={(event) => setSerials(event.target.value)}
                  placeholder={detail.data?.serials.slice(0, 2).join(', ')}
                  className="font-mono"
                />
              )}
            </Field>
          )}
        </fieldset>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Location (optional)" hint={`Country: ${user.organization.country}`}>
          {(props) => (
            <Input
              {...props}
              value={locationName}
              maxLength={120}
              onChange={(event) => setLocationName(event.target.value)}
              placeholder="Warehouse, city"
            />
          )}
        </Field>
        {receiving && (
          <Field label="Temperature on arrival, °C (optional)">
            {(props) => (
              <Input
                {...props}
                type="number"
                step="0.1"
                value={temperature}
                onChange={(event) => setTemperature(event.target.value)}
              />
            )}
          </Field>
        )}
        <Field
          label={receiving ? 'Note (optional)' : 'Reason (optional)'}
          hint="Part of the signed record, which consumers can read."
          className={receiving ? 'sm:col-span-2' : ''}
        >
          {(props) => (
            <Input
              {...props}
              value={note}
              maxLength={1000}
              onChange={(event) => setNote(event.target.value)}
            />
          )}
        </Field>
      </div>

      {formError && (
        <p className="text-sm text-rose-700" role="alert">
          {formError}
        </p>
      )}
      {submit.isError && <ErrorNotice error={submit.error} />}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant={receiving ? 'primary' : 'danger'}
          icon={receiving ? PackageCheck : Undo2}
          loading={submit.isPending}
        >
          {receiving ? 'Receive' : 'Cancel shipment'}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </form>
  );
}
