import {
  EVENT_TYPE_INFO,
  EVENT_TYPES,
  type EventType,
  type ItemStatus,
  type OrgType,
} from '@authentrace/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CircleCheck,
  CircleMinus,
  CircleX,
  FileJson,
  FileSpreadsheet,
  Printer,
  ShieldCheck,
  Siren,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import {
  CATEGORY_STYLE,
  ITEM_STATUS_STYLE,
  ItemStatusBadge,
  LotStatusBadge,
  ORG_STYLE,
} from '../../components/domain';
import { Timeline } from '../../components/Timeline';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  cx,
  Detail,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Mono,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api, download, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import {
  countryName,
  flag,
  formatDate,
  formatDateTime,
  formatNumber,
  formatValue,
  humanize,
  plural,
  shortHash,
} from '../../lib/format';
import { ENGLISH } from '../../lib/i18n';
import { parseSerials } from '../../lib/serials';
import type { LotDetail as Lot, LotIntegrity, LotItem, Organization } from '../../lib/types';

const CUSTODIANS: readonly OrgType[] = ['manufacturer', 'distributor', 'logistics', 'retailer'];

export default function LotDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const [recallOpen, setRecallOpen] = useState(false);
  const lot = useQuery({ queryKey: ['lot', id], queryFn: () => api<Lot>(`/v1/lots/${id}`) });

  if (lot.isPending) return <Spinner className="py-24" />;
  if (lot.isError) return <ErrorNotice error={lot.error} onRetry={() => void lot.refetch()} />;
  const data = lot.data;
  const canWrite = user.role !== 'viewer';
  const CategoryIcon = CATEGORY_STYLE[data.product.category].icon;

  return (
    <>
      <Link
        to="/app/lots"
        className="mb-4 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Lots
      </Link>
      <PageHeader
        eyebrow={
          <span className="inline-flex items-center gap-1.5">
            <CategoryIcon className="size-4" aria-hidden />
            {data.product.name} · {data.manufacturer.name}
          </span>
        }
        title={
          <span className="flex flex-wrap items-center gap-3">
            Lot <span className="font-mono">{data.lot}</span>
            <LotStatusBadge status={data.status} />
          </span>
        }
        actions={
          <>
            {data.permissions.printLabels && (
              <ButtonLink to={`/app/lots/${id}/labels`} variant="secondary" icon={Printer}>
                Labels
              </ButtonLink>
            )}
            <Button
              variant="secondary"
              icon={FileJson}
              onClick={() => void download(`/v1/lots/${id}/epcis`, `${data.lot}-epcis.jsonld`)}
              title="GS1 EPCIS 2.0 JSON-LD"
            >
              EPCIS 2.0
            </Button>
            {data.product.category === 'food' && (
              <Button
                variant="secondary"
                icon={FileSpreadsheet}
                onClick={() => void download(`/v1/exports/fsma204?lotId=${id}`, `${data.lot}-fsma204.csv`)}
                title="FDA Food Traceability Rule (FSMA 204) sortable spreadsheet"
              >
                FSMA 204
              </Button>
            )}
            {data.permissions.recall && data.status === 'active' && canWrite && (
              <Button variant="danger" icon={Siren} onClick={() => setRecallOpen(true)}>
                Recall lot
              </Button>
            )}
          </>
        }
      />

      {data.recall && (
        <div
          role="alert"
          className="mb-6 flex gap-3 rounded-xl bg-violet-50 p-4 text-sm text-violet-900 ring-1 ring-violet-200"
        >
          <Siren className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div>
            <p className="font-semibold">Recalled on {formatDateTime(data.recall.recalledAt)}</p>
            <p className="mt-0.5">{data.recall.reason}</p>
            {data.recall.txHash && (
              <p className="mt-1 flex items-center gap-1 text-xs">
                Published on-chain:{' '}
                <Mono value={data.recall.txHash} display={shortHash(data.recall.txHash)} />
              </p>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <MiniStat label="Units" value={data.quantity} />
        {(Object.keys(ITEM_STATUS_STYLE) as ItemStatus[]).map((status) => (
          <MiniStat
            key={status}
            label={ITEM_STATUS_STYLE[status].label}
            value={data.statusCounts[status] ?? 0}
          />
        ))}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-6">
          <Card
            title="History"
            description="Signed, hash-chained records. Open a record for its cryptographic details."
          >
            <Timeline events={data.events} technical />
          </Card>
          <UnitsCard lotId={id} />
        </div>

        <div className="min-w-0 space-y-6">
          {data.permissions.recordEvents && canWrite && <RecordEventCard lot={data} />}

          <Card title="Custody" padded={false}>
            <ul className="divide-y divide-slate-100">
              {data.custody.map((entry) => {
                const Icon = ORG_STYLE[entry.orgType].icon;
                return (
                  <li key={`${entry.orgId}:${entry.status}`} className="flex items-center gap-3 px-5 py-3">
                    <Icon className="size-4 shrink-0 text-slate-400" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-900">{entry.orgName}</span>
                    <ItemStatusBadge status={entry.status} />
                    <span className="w-12 text-right text-sm tabular-nums">{formatNumber(entry.count)}</span>
                  </li>
                );
              })}
            </ul>
          </Card>

          <IntegrityCard lotId={id} />

          <Card title="Lot details">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Detail label="GTIN">
                <span className="font-mono text-xs">{data.product.gtin}</span>
              </Detail>
              <Detail label="Facility">{data.facility}</Detail>
              <Detail label="Manufactured">{formatDate(data.manufacturedOn)}</Detail>
              <Detail label="Expires">{formatDate(data.expiresOn)}</Detail>
              <Detail label="Origin">
                {flag(data.originCountry)} {countryName(data.originCountry)}
              </Detail>
              <Detail label="Released for sale in">
                {data.targetMarket
                  ? `${flag(data.targetMarket)} ${countryName(data.targetMarket)}`
                  : 'Anywhere'}
              </Detail>
              {Object.entries(data.attributes).map(([key, value]) => (
                <Detail key={key} label={humanize(key)}>
                  {formatValue(value)}
                </Detail>
              ))}
              <div className="col-span-2">
                <Detail label="Ledger head">
                  <Mono value={data.headHash} display={shortHash(data.headHash, 10)} />
                </Detail>
              </div>
            </dl>
          </Card>
        </div>
      </div>

      <RecallDialog lot={data} open={recallOpen} onClose={() => setRecallOpen(false)} />
    </>
  );
}

function MiniStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-slate-200">
      <p className="truncate text-xs text-slate-500">{label}</p>
      <p className="text-lg font-semibold text-slate-900 tabular-nums">{formatNumber(value)}</p>
    </div>
  );
}

function localNow(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

function RecordEventCard({ lot }: { lot: Lot }) {
  const user = useUser();
  const queryClient = useQueryClient();
  const types = EVENT_TYPES.filter(
    (type) =>
      EVENT_TYPE_INFO[type].recordable &&
      EVENT_TYPE_INFO[type].allowedOrgTypes.includes(user.organization.type),
  );
  const [type, setType] = useState<EventType>(types[0] ?? 'stored');
  const info = EVENT_TYPE_INFO[type];
  const blank = {
    recipientOrgId: '',
    serials: '',
    occurredAt: localNow(),
    locationName: '',
    locationCountry: user.organization.country,
    temperature: '',
    reference: '',
    result: 'pass',
    note: '',
  };
  const [form, setForm] = useState(blank);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const partners = useQuery({
    queryKey: ['organizations'],
    queryFn: () => api<Organization[]>('/v1/organizations'),
    enabled: info.requiresRecipient,
    staleTime: 5 * 60_000,
  });
  const recipients = (partners.data ?? []).filter(
    (org) => CUSTODIANS.includes(org.type) && org.id !== user.organization.id,
  );

  const record = useMutation({
    mutationFn: (body: unknown) =>
      api<{ itemCount: number; type: EventType }>(`/v1/lots/${lot.id}/events`, { method: 'POST', body }),
    onSuccess: async (event) => {
      setDone(`${ENGLISH.eventLabel(event.type)}: ${plural(event.itemCount, 'unit')} recorded and signed.`);
      setForm({ ...blank, occurredAt: localNow() });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['lot', lot.id] }),
        queryClient.invalidateQueries({ queryKey: ['lot-items', lot.id] }),
        queryClient.invalidateQueries({ queryKey: ['lot-integrity', lot.id] }),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
      ]);
    },
  });

  if (types.length === 0) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    setDone(null);
    const parsed = parseSerials(form.serials);
    if (parsed.error) {
      setFormError(parsed.error);
      return;
    }
    if (info.requiresRecipient && !form.recipientOrgId) {
      setFormError('Choose the partner you are shipping to.');
      return;
    }
    const data: Record<string, string | number> = {};
    if (form.temperature.trim() !== '') data.temperatureC = Number(form.temperature);
    if (form.reference.trim()) data.reference = form.reference.trim();
    if (form.note.trim()) data.note = form.note.trim();
    if (type === 'inspected') data.result = form.result;
    record.mutate({
      type,
      recipientOrgId: info.requiresRecipient ? form.recipientOrgId : undefined,
      serials: parsed.serials.length ? parsed.serials : undefined,
      occurredAt: new Date(form.occurredAt).toISOString(),
      location: form.locationName.trim()
        ? { name: form.locationName.trim(), country: form.locationCountry.trim().toUpperCase() }
        : undefined,
      data,
    });
  }

  return (
    <Card
      title="Record an event"
      description="Signed with your organisation's key and chained to the lot's history."
    >
      <form onSubmit={submit} className="space-y-4">
        <Field label="Event" hint={info.description}>
          {(props) => (
            <Select
              {...props}
              value={type}
              onChange={(event) => {
                setType(event.target.value as EventType);
                setFormError(null);
              }}
            >
              {types.map((value) => (
                <option key={value} value={value}>
                  {EVENT_TYPE_INFO[value].label}
                </option>
              ))}
            </Select>
          )}
        </Field>

        {info.requiresRecipient && (
          <Field label="Ship to">
            {(props) => (
              <Select
                {...props}
                value={form.recipientOrgId}
                onChange={(event) => set({ recipientOrgId: event.target.value })}
              >
                <option value="">Choose a partner…</option>
                {recipients.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({ORG_STYLE[org.type].label.toLowerCase()}, {org.country})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}

        <Field
          label="Units"
          hint={
            type === 'received'
              ? 'Empty: every unit shipped to you.'
              : 'Empty: every eligible unit you hold. Or list serials, with ranges like SN000001..SN000050.'
          }
        >
          {(props) => (
            <Textarea
              {...props}
              rows={2}
              value={form.serials}
              onChange={(event) => set({ serials: event.target.value })}
              placeholder="SN000001..SN000012, SN000020"
              className="font-mono"
            />
          )}
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="When" className="col-span-2">
            {(props) => (
              <Input
                {...props}
                type="datetime-local"
                max={localNow()}
                value={form.occurredAt}
                onChange={(event) => set({ occurredAt: event.target.value })}
              />
            )}
          </Field>
          <Field label="Location" className="col-span-2">
            {(props) => (
              <Input
                {...props}
                value={form.locationName}
                onChange={(event) => set({ locationName: event.target.value })}
                placeholder="Warehouse, city"
              />
            )}
          </Field>
          <Field label="Country">
            {(props) => (
              <Input
                {...props}
                maxLength={2}
                value={form.locationCountry}
                onChange={(event) => set({ locationCountry: event.target.value })}
              />
            )}
          </Field>
          <Field label="Temperature (°C)">
            {(props) => (
              <Input
                {...props}
                type="number"
                step="0.1"
                value={form.temperature}
                onChange={(event) => set({ temperature: event.target.value })}
              />
            )}
          </Field>
          {type === 'inspected' && (
            <Field label="Result" className="col-span-2">
              {(props) => (
                <Select
                  {...props}
                  value={form.result}
                  onChange={(event) => set({ result: event.target.value })}
                >
                  <option value="pass">Pass</option>
                  <option value="fail">Fail</option>
                </Select>
              )}
            </Field>
          )}
          <Field label="Reference" hint="Invoice, waybill, container…" className="col-span-2">
            {(props) => (
              <Input
                {...props}
                maxLength={200}
                value={form.reference}
                onChange={(event) => set({ reference: event.target.value })}
              />
            )}
          </Field>
          <Field label="Note" className="col-span-2">
            {(props) => (
              <Input
                {...props}
                maxLength={500}
                value={form.note}
                onChange={(event) => set({ note: event.target.value })}
              />
            )}
          </Field>
        </div>

        {(formError || record.isError) && (
          <ErrorNotice error={formError ? new Error(formError) : record.error} />
        )}
        {done && (
          <p
            role="status"
            className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 ring-1 ring-emerald-200"
          >
            <CircleCheck className="size-4 shrink-0" aria-hidden /> {done}
          </p>
        )}
        <Button type="submit" className="w-full" loading={record.isPending}>
          Record {info.label.toLowerCase()} event
        </Button>
      </form>
    </Card>
  );
}

const PAGE_SIZE = 25;

function UnitsCard({ lotId }: { lotId: string }) {
  const [status, setStatus] = useState<ItemStatus | ''>('');
  const [heldByMe, setHeldByMe] = useState(false);
  const [page, setPage] = useState(0);
  const items = useQuery({
    queryKey: ['lot-items', lotId, status, heldByMe, page],
    queryFn: () =>
      api<{ total: number; items: LotItem[] }>(
        `/v1/lots/${lotId}/items${query({ status, heldByMe: heldByMe ? 'true' : undefined, limit: PAGE_SIZE, offset: page * PAGE_SIZE })}`,
      ),
    placeholderData: keepPreviousData,
  });
  const total = items.data?.total ?? 0;

  return (
    <Card
      title="Units"
      padded={false}
      actions={
        <>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              className="size-4 accent-teal-700"
              checked={heldByMe}
              onChange={(event) => {
                setHeldByMe(event.target.checked);
                setPage(0);
              }}
            />
            Held by us
          </label>
          <Select
            aria-label="Status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as ItemStatus | '');
              setPage(0);
            }}
            className="w-auto py-1.5"
          >
            <option value="">All statuses</option>
            {(Object.keys(ITEM_STATUS_STYLE) as ItemStatus[]).map((value) => (
              <option key={value} value={value}>
                {ITEM_STATUS_STYLE[value].label}
              </option>
            ))}
          </Select>
        </>
      }
    >
      {items.isPending ? (
        <Spinner className="py-10" />
      ) : items.isError ? (
        <ErrorNotice error={items.error} className="m-4" />
      ) : items.data.items.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="No units match" />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2 font-medium">Serial</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 font-medium">Held by</th>
                  <th className="px-4 py-2 text-right font-medium">Scans</th>
                  <th className="px-4 py-2 font-medium">PIN</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.data.items.map((item) => (
                  <tr key={item.serial}>
                    <td className="px-4 py-2 font-mono text-xs">{item.serial}</td>
                    <td className="px-4 py-2">
                      <ItemStatusBadge status={item.status} />
                    </td>
                    <td className="px-4 py-2 text-slate-700">
                      {item.custodian.name}
                      {item.pendingRecipient && (
                        <span className="block text-xs text-slate-500">→ {item.pendingRecipient}</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      {item.scanCount}
                      {item.flaggedScanCount > 0 && (
                        <Badge tone="rose" className="ml-2">
                          {item.flaggedScanCount} flagged
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-2 text-xs text-slate-500">{item.claimed ? 'Registered' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
            <span className="tabular-nums">
              {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {formatNumber(total)}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={(page + 1) * PAGE_SIZE >= total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

function IntegrityCard({ lotId }: { lotId: string }) {
  const integrity = useQuery({
    queryKey: ['lot-integrity', lotId],
    queryFn: () => api<LotIntegrity>(`/v1/lots/${lotId}/integrity`),
    enabled: false,
    staleTime: 0,
  });
  const data = integrity.data;

  return (
    <Card
      title="Integrity audit"
      description="Recomputes every hash, signature and Merkle proof, and checks the roots on-chain."
      actions={
        <Button
          size="sm"
          variant="secondary"
          loading={integrity.isFetching}
          onClick={() => void integrity.refetch()}
        >
          {data ? 'Run again' : 'Run audit'}
        </Button>
      }
    >
      {integrity.isError && <ErrorNotice error={integrity.error} />}
      {!data && !integrity.isError && <p className="text-sm text-slate-500">Not run yet.</p>}
      {data && (
        <>
          <div
            className={cx(
              'mb-4 flex items-center gap-2 rounded-lg p-3 text-sm font-medium ring-1',
              data.valid
                ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
                : 'bg-rose-50 text-rose-800 ring-rose-200',
            )}
          >
            {data.valid ? (
              <CircleCheck className="size-4" aria-hidden />
            ) : (
              <CircleX className="size-4" aria-hidden />
            )}
            {data.valid
              ? data.events === 1
                ? 'The record verifies'
                : `All ${data.events} records verified`
              : 'The ledger does not verify'}
          </div>
          <ul className="space-y-2 text-sm">
            <AuditRow ok={data.chain.valid} label="Hash chain intact" />
            <AuditRow ok={data.chain.headMatches} label="Stored head matches the chain" />
            <AuditRow ok={data.signerKeys.valid} label="Signatures match registered keys" />
            <AuditRow
              ok={data.anchors.anchoredEvents === 0 ? null : data.anchors.proofsValid}
              label={`Merkle proofs (${data.anchors.anchoredEvents} anchored, ${data.anchors.pendingEvents} pending)`}
            />
            <AuditRow ok={data.anchors.rootsOnChain} label="Roots found on-chain" />
          </ul>
          {data.chain.issues.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-lg bg-rose-50 p-3 text-xs text-rose-800">
              {data.chain.issues.map((issue) => (
                <li key={`${issue.index}:${issue.problem}`}>
                  Record {issue.index + 1}: {issue.problem.replace('_', ' ')} ({shortHash(issue.hash)})
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-500">Checked {formatDateTime(data.checkedAt)}</p>
        </>
      )}
    </Card>
  );
}

function AuditRow({ ok, label }: { ok: boolean | null; label: string }) {
  const Icon = ok === null ? CircleMinus : ok ? CircleCheck : CircleX;
  return (
    <li className="flex items-center gap-2">
      <Icon
        className={cx(
          'size-4 shrink-0',
          ok === null ? 'text-slate-400' : ok ? 'text-emerald-600' : 'text-rose-600',
        )}
        aria-hidden
      />
      <span className={ok === false ? 'text-rose-800' : 'text-slate-700'}>{label}</span>
      {ok === null && <span className="text-xs text-slate-400">not applicable</span>}
    </li>
  );
}

function RecallDialog({ lot, open, onClose }: { lot: Lot; open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const recall = useMutation({
    mutationFn: () =>
      api<Lot>(`/v1/lots/${lot.id}/recall`, { method: 'POST', body: { reason: reason.trim() } }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['lot', lot.id], updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['lots'] }),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
      ]);
      onClose();
    },
  });

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      className="m-auto w-full max-w-lg rounded-xl p-0 shadow-2xl backdrop:bg-slate-900/50"
      aria-labelledby="recall-title"
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          recall.mutate();
        }}
        className="p-6"
      >
        <div className="flex gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-700">
            <Siren className="size-5" aria-hidden />
          </span>
          <div>
            <h2 id="recall-title" className="text-lg font-semibold text-slate-900">
              Recall lot {lot.lot}?
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Every unit of this lot will verify as recalled, sales will be blocked, and the recall is
              published on the blockchain. This cannot be undone.
            </p>
          </div>
        </div>
        <Field label="Reason (shown to consumers)" className="mt-5">
          {(props) => (
            <Textarea
              {...props}
              required
              minLength={5}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </Field>
        {recall.isError && <ErrorNotice error={recall.error} className="mt-4" />}
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="danger"
            loading={recall.isPending}
            disabled={reason.trim().length < 5}
          >
            Recall lot
          </Button>
        </div>
      </form>
    </dialog>
  );
}
