import {
  EVENT_TYPE_INFO,
  EVENT_TYPES,
  RECALL_SEVERITIES,
  type EventType,
  type ItemStatus,
  type OrgType,
  type RecallSeverity,
} from '@authentrace/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CircleCheck,
  CircleMinus,
  CircleX,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  KeyRound,
  Nfc,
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
  DownloadButton,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Mono,
  PageHeader,
  Pager,
  Select,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api, query } from '../../lib/api';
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
import type { LotDetail as Lot, LotIntegrity, LotItem, NfcTag, Organization } from '../../lib/types';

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
  const ownsLot = data.manufacturer.id === user.organization.id;
  const seesTags = ownsLot || user.organization.type === 'platform' || user.organization.type === 'regulator';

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
            <DownloadButton
              icon={FileJson}
              path={`/v1/lots/${id}/epcis`}
              filename={`${data.lot}-epcis.jsonld`}
              title="GS1 EPCIS 2.0 JSON-LD"
            >
              EPCIS 2.0
            </DownloadButton>
            {data.product.category === 'food' && (
              <DownloadButton
                icon={FileSpreadsheet}
                path={`/v1/exports/fsma204?lotId=${id}`}
                filename={`${data.lot}-fsma204.csv`}
                title="FDA Food Traceability Rule (FSMA 204) sortable spreadsheet"
              >
                FSMA 204
              </DownloadButton>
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
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 font-semibold">
              Recalled on {formatDateTime(data.recall.recalledAt)}
              {data.recall.severity && (
                <Badge tone={data.recall.severity === 'low' ? 'amber' : 'rose'}>
                  {SEVERITY_LABEL[data.recall.severity]}
                </Badge>
              )}
            </p>
            <p className="mt-0.5">{data.recall.reason}</p>
            {data.recall.action && (
              <p className="mt-1">
                <span className="font-medium">What consumers are told to do:</span> {data.recall.action}
              </p>
            )}
            {data.recall.noticeUrl && (
              <a
                href={data.recall.noticeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1 font-medium underline underline-offset-2"
              >
                Official recall notice <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
            {data.recall.txHash && (
              <p className="mt-1 flex items-center gap-1 text-xs">
                Published on-chain:{' '}
                <Mono value={data.recall.txHash} display={shortHash(data.recall.txHash)} />
              </p>
            )}
            <RecallReach progress={data.recall.progress} />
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

          {seesTags && <NfcTagsCard lot={data} canPair={ownsLot && canWrite} />}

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
        queryClient.invalidateQueries({ queryKey: ['shipments'] }),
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
    if (type === 'returned' && parsed.serials.length === 0) {
      setFormError('List the serial numbers of the returned units.');
      return;
    }
    // Empty, or a date the browser could not make sense of.
    const occurredAt = new Date(form.occurredAt);
    if (Number.isNaN(occurredAt.getTime())) {
      setFormError('Enter when this happened.');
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
      occurredAt: occurredAt.toISOString(),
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
              : type === 'shipment_cancelled'
                ? 'Empty: every loose unit of this lot you have on its way.'
                : type === 'returned'
                  ? 'The serial numbers of the units the customer brought back.'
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
      )}
      {items.data && <Pager page={page} pageSize={PAGE_SIZE} total={items.data.total} onPage={setPage} />}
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
            <AuditRow ok={data.records.valid} label="Database records match what was signed" />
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

// The same words consumers see on the scan page (recall.* in lib/i18n.tsx).
const SEVERITY_LABEL: Record<RecallSeverity, string> = {
  high: 'Serious risk',
  medium: 'Moderate risk',
  low: 'Low risk',
};

const SEVERITY_HINT: Record<RecallSeverity, string> = {
  high: 'Use can cause serious harm: people must stop at once.',
  medium: 'Use can cause harm that is not serious, or is unlikely to.',
  low: 'Unlikely to cause harm, but the lot does not meet its standard.',
};

/** How far the recall has reached: the units seen, the owners told, the units taken back. */
function RecallReach({ progress }: { progress: NonNullable<Lot['recall']>['progress'] }) {
  const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
  const rows = [
    {
      label: 'Sold units scanned since the recall',
      value: progress.unitsScannedSince,
      of: progress.soldUnits,
    },
    {
      label: 'Registered owners who have seen it',
      value: progress.ownersReached,
      of: progress.registeredOwners,
    },
    {
      label: 'Units returned, destroyed or recycled since',
      value: progress.unitsWithdrawnSince,
      of: progress.soldUnits,
    },
  ];
  return (
    <dl className="mt-3 grid gap-3 border-t border-violet-200 pt-3 sm:grid-cols-3">
      {rows.map((row) => (
        <div key={row.label}>
          <dt className="text-xs text-violet-900/80">{row.label}</dt>
          <dd className="mt-0.5 font-semibold tabular-nums">
            {formatNumber(row.value)}{' '}
            <span className="font-normal text-violet-900/70">of {formatNumber(row.of)}</span>
          </dd>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-violet-100" aria-hidden>
            <div
              className="h-full rounded-full bg-violet-600"
              style={{ width: `${percent(row.value, row.of)}%` }}
            />
          </div>
        </div>
      ))}
    </dl>
  );
}

/** Parses "serial,uid" lines (comma, semicolon, tab or space separated) from a tag supplier's list. */
function parseTagLines(text: string): { tags: Array<{ serial: string; uid: string }>; bad: string[] } {
  const tags: Array<{ serial: string; uid: string }> = [];
  const bad: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^serial\b/i.test(trimmed)) continue;
    const [serial, uid, ...rest] = trimmed.split(/[\s,;]+/);
    const cleanUid = uid?.replace(/:/g, '').toUpperCase();
    if (!serial || !cleanUid || rest.length > 0 || !/^[0-9A-F]{14}$/.test(cleanUid)) bad.push(trimmed);
    else tags.push({ serial, uid: cleanUid });
  }
  return { tags, bad };
}

/** Secure NFC tags (NTAG 424 DNA) paired with the lot's units: each tap proves the physical tag. */
function NfcTagsCard({ lot, canPair }: { lot: Lot; canPair: boolean }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [showAll, setShowAll] = useState(false);
  const tags = useQuery({
    queryKey: ['nfc-tags', lot.id],
    queryFn: () => api<NfcTag[]>(`/v1/lots/${lot.id}/nfc-tags`),
  });
  const parsed = parseTagLines(text);
  const pair = useMutation({
    mutationFn: () =>
      api<{ paired: number; tags: NfcTag[] }>(`/v1/lots/${lot.id}/nfc-tags`, {
        method: 'POST',
        body: { tags: parsed.tags },
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(['nfc-tags', lot.id], result.tags);
      setText('');
    },
  });
  const list = tags.data ?? [];
  const shown = showAll ? list : list.slice(0, 8);

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Nfc className="size-4 text-teal-700" aria-hidden />
          Secure NFC tags
        </span>
      }
      description="NTAG 424 DNA tags sign every tap with a one-time code, so a copied tag or a replayed link is caught."
    >
      {tags.isPending ? (
        <Spinner className="py-6" />
      ) : tags.isError ? (
        <ErrorNotice error={tags.error} />
      ) : list.length === 0 ? (
        <p className="text-sm text-slate-500">No tags paired with this lot.</p>
      ) : (
        <>
          <p className="text-sm text-slate-700">
            {plural(list.length, 'tag')} paired ·{' '}
            {formatNumber(list.filter((tag) => tag.lastCounter !== null).length)} tapped
          </p>
          <ul className="mt-2 divide-y divide-slate-100 text-sm">
            {shown.map((tag) => (
              <li key={tag.serial} className="flex items-center justify-between gap-3 py-1.5">
                <span className="min-w-0">
                  <span className="font-mono text-xs text-slate-900">{tag.serial}</span>
                  <span className="block font-mono text-[11px] text-slate-500">{tag.uid}</span>
                </span>
                <span className="text-right text-xs text-slate-500">
                  {tag.lastCounter === null ? (
                    'Not tapped yet'
                  ) : (
                    <>
                      Tap #{formatNumber(tag.lastCounter)}
                      <span className="block">{formatDateTime(tag.lastTapAt)}</span>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {list.length > shown.length && (
            <Button variant="ghost" size="sm" className="mt-1" onClick={() => setShowAll(true)}>
              Show all {formatNumber(list.length)}
            </Button>
          )}
        </>
      )}

      {canPair && (
        <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
          <Field
            label="Pair tags"
            hint="One tag per line: serial, then the tag's 7-byte UID (14 hex digits). Pairing a serial again replaces its tag."
          >
            {(props) => (
              <Textarea
                {...props}
                rows={4}
                spellCheck={false}
                placeholder={'000001,04A15C017A2B80\n000002,04A15C027A2B80'}
                className="font-mono text-xs"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
          {parsed.bad.length > 0 && (
            <p className="text-xs text-rose-700">
              {plural(parsed.bad.length, 'line')} not understood: {parsed.bad.slice(0, 3).join(' · ')}
            </p>
          )}
          {pair.isError && <ErrorNotice error={pair.error} />}
          <div className="flex flex-wrap justify-between gap-2">
            {list.length > 0 && (
              <DownloadButton
                icon={KeyRound}
                path={`/v1/lots/${lot.id}/nfc-tags/encoding?format=csv`}
                filename={`${lot.lot}-nfc-encoding.csv`}
                title="SDM URL, mirror offsets and AES keys for the tag encoder. Secret: the download is in the security log."
              >
                Encoding file
              </DownloadButton>
            )}
            <Button
              className="ml-auto"
              loading={pair.isPending}
              disabled={parsed.tags.length === 0 || parsed.bad.length > 0}
              onClick={() => pair.mutate()}
            >
              Pair {parsed.tags.length > 0 ? plural(parsed.tags.length, 'tag') : 'tags'}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function RecallDialog({ lot, open, onClose }: { lot: Lot; open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [severity, setSeverity] = useState<RecallSeverity>('high');
  const [action, setAction] = useState('');
  const [noticeUrl, setNoticeUrl] = useState('');
  const recall = useMutation({
    mutationFn: () =>
      api<Lot>(`/v1/lots/${lot.id}/recall`, {
        method: 'POST',
        body: {
          reason: reason.trim(),
          severity,
          action: action.trim() || undefined,
          noticeUrl: noticeUrl.trim() || undefined,
        },
      }),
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
        <Field label="Risk" hint={SEVERITY_HINT[severity]} className="mt-4">
          {(props) => (
            <Select
              {...props}
              value={severity}
              onChange={(event) => setSeverity(event.target.value as RecallSeverity)}
            >
              {RECALL_SEVERITIES.map((value) => (
                <option key={value} value={value}>
                  {SEVERITY_LABEL[value]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="What should people do? (optional)"
          hint="Shown on every scan and sent to watchers. Without it consumers are told to stop using the product and ask the seller."
          className="mt-4"
        >
          {(props) => (
            <Textarea
              {...props}
              rows={2}
              maxLength={500}
              placeholder="e.g. Stop taking these capsules and return them to the pharmacy for a free replacement."
              value={action}
              onChange={(event) => setAction(event.target.value)}
            />
          )}
        </Field>
        <Field label="Official recall notice (optional)" className="mt-4">
          {(props) => (
            <Input
              {...props}
              type="url"
              placeholder="https://"
              value={noticeUrl}
              onChange={(event) => setNoticeUrl(event.target.value)}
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
