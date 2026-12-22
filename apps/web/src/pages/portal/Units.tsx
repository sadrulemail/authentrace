import { parseProductCode } from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Nfc, Recycle, ScanSearch, Search, ShieldAlert, Siren, UserCheck, Wrench } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CATEGORY_STYLE, ItemStatusBadge, ORG_STYLE } from '../../components/domain';
import { Timeline } from '../../components/Timeline';
import {
  Badge,
  Button,
  Card,
  Detail,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatDate, formatDateTime, formatNumber, plural } from '../../lib/format';
import type { UnitView } from '../../lib/types';

interface UnitCode {
  gtin: string;
  lot: string;
  serial: string;
}

const unitPath = ({ gtin, lot, serial }: UnitCode) =>
  `/v1/units/${gtin}/${encodeURIComponent(lot)}/${encodeURIComponent(serial)}`;

/**
 * Look one unit up by its code: who holds it, its journey, owner registry, NFC tag and scans.
 * Repair and recycling partners record their work on sold units here.
 */
export default function Units() {
  const user = useUser();
  const [search, setSearch] = useSearchParams();
  const code: UnitCode | null =
    search.get('gtin') && search.get('lot') && search.get('serial')
      ? { gtin: search.get('gtin')!, lot: search.get('lot')!, serial: search.get('serial')! }
      : null;
  const isService = user.organization.type === 'service';

  return (
    <>
      <PageHeader
        title="Unit lookup"
        description={
          isService
            ? 'Scan or paste the code on a product brought in for repair or recycling. You see sold units and the units you have worked on.'
            : 'Scan or paste the code of one unit to see where it is, who owns it, its NFC tag and every scan.'
        }
      />
      <LookupForm
        key={code ? `${code.gtin}|${code.lot}|${code.serial}` : 'empty'}
        initial={code}
        onLookup={(next) => setSearch(new URLSearchParams({ ...next }))}
      />
      {code ? (
        <UnitDetails code={code} />
      ) : (
        <EmptyState icon={ScanSearch} title="No unit selected">
          Paste the link from the QR code, the GS1 element string from a DataMatrix, or type the numbers
          printed on the pack.
        </EmptyState>
      )}
    </>
  );
}

function LookupForm({ initial, onLookup }: { initial: UnitCode | null; onLookup: (code: UnitCode) => void }) {
  const [link, setLink] = useState('');
  const [fields, setFields] = useState<UnitCode>(initial ?? { gtin: '', lot: '', serial: '' });
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (link.trim()) {
      const parsed = parseProductCode(link.trim());
      if (!parsed?.lot || !parsed.serial) {
        setError('This code does not identify a single unit: it needs a GTIN, a lot and a serial number.');
        return;
      }
      setLink('');
      setFields({ gtin: parsed.gtin, lot: parsed.lot, serial: parsed.serial });
      onLookup({ gtin: parsed.gtin, lot: parsed.lot, serial: parsed.serial });
      return;
    }
    const gtin = fields.gtin.replace(/[\s-]/g, '');
    if (!/^\d{8,14}$/.test(gtin) || !fields.lot.trim() || !fields.serial.trim()) {
      setError('Paste a link, or fill in the GTIN, lot and serial number.');
      return;
    }
    onLookup({ gtin: gtin.padStart(14, '0'), lot: fields.lot.trim(), serial: fields.serial.trim() });
  }

  return (
    <Card className="mb-6">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Scanned link or GS1 code">
          {(props) => (
            <Input
              {...props}
              placeholder="https://…/01/…/10/…/21/…  or  (01)…(10)…(21)…"
              value={link}
              spellCheck={false}
              onChange={(event) => setLink(event.target.value)}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
          <Field label="GTIN">
            {(props) => (
              <Input
                {...props}
                inputMode="numeric"
                value={fields.gtin}
                onChange={(event) => setFields({ ...fields, gtin: event.target.value })}
              />
            )}
          </Field>
          <Field label="Lot">
            {(props) => (
              <Input
                {...props}
                value={fields.lot}
                onChange={(event) => setFields({ ...fields, lot: event.target.value })}
              />
            )}
          </Field>
          <Field label="Serial">
            {(props) => (
              <Input
                {...props}
                value={fields.serial}
                onChange={(event) => setFields({ ...fields, serial: event.target.value })}
              />
            )}
          </Field>
          <Button type="submit" icon={Search}>
            Look up
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-rose-700">
            {error}
          </p>
        )}
      </form>
    </Card>
  );
}

function UnitDetails({ code }: { code: UnitCode }) {
  const user = useUser();
  const unit = useQuery({ queryKey: ['unit', code], queryFn: () => api<UnitView>(unitPath(code)) });
  if (unit.isPending) return <Spinner className="py-16" />;
  if (unit.isError) return <ErrorNotice error={unit.error} onRetry={() => void unit.refetch()} />;
  const data = unit.data;
  const CategoryIcon = CATEGORY_STYLE[data.product.category].icon;
  const HolderIcon = ORG_STYLE[data.holder.type].icon;
  const repairs = data.events.filter((event) => event.type === 'repaired').length;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0 space-y-6">
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm text-slate-500">
                <CategoryIcon className="size-4" aria-hidden />
                {data.manufacturer.name}
              </p>
              <h2 className="mt-1 text-xl font-semibold text-slate-900">{data.product.name}</h2>
              <p className="mt-1 font-mono text-xs text-slate-500">
                GTIN {data.product.gtin} · lot {data.lot.lot} · serial {data.serial}
              </p>
            </div>
            <ItemStatusBadge status={data.status} />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Detail label={data.status === 'sold' ? 'Sold by' : 'Held by'}>
              <span className="inline-flex items-center gap-1.5">
                <HolderIcon className="size-3.5 text-slate-400" aria-hidden />
                {data.holder.name}
              </span>
            </Detail>
            <Detail label="Lot">
              {data.permissions.viewLot ? (
                <Link to={`/app/lots/${data.lot.id}`} className="font-mono text-teal-700 hover:underline">
                  {data.lot.lot}
                </Link>
              ) : (
                <span className="font-mono">{data.lot.lot}</span>
              )}
            </Detail>
            <Detail label="Expires">{formatDate(data.lot.expiresOn)}</Detail>
            <Detail label="Repairs">{formatNumber(repairs)}</Detail>
            {data.pendingRecipient && <Detail label="On its way to">{data.pendingRecipient.name}</Detail>}
            {data.container && <Detail label="Packed in">SSCC {data.container.sscc}</Detail>}
          </dl>
          {data.lot.recall && (
            <p className="mt-4 flex gap-2 rounded-lg bg-violet-50 p-3 text-sm text-violet-900 ring-1 ring-violet-200">
              <Siren className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                Recalled on {formatDate(data.lot.recall.recalledAt)}: {data.lot.recall.reason}
              </span>
            </p>
          )}
        </Card>

        <Card title="Journey" description="Every signed record that includes this unit.">
          <Timeline events={data.events} technical />
        </Card>
      </div>

      <div className="min-w-0 space-y-6">
        {data.permissions.recordService && user.role !== 'viewer' && <ServiceCard code={code} unit={data} />}

        <Card title="Owner registry">
          {data.ownership.registered ? (
            <div className="space-y-2 text-sm">
              <p className="flex items-center gap-2 text-slate-900">
                <UserCheck className="size-4 text-emerald-600" aria-hidden />
                Registered: owner #{data.ownership.ownerNo} since {formatDate(data.ownership.since)}
              </p>
              <p className="text-slate-600">{plural(data.ownership.owners, 'owner')} on record</p>
              {data.ownership.stolen && (
                <Badge tone="rose" icon={ShieldAlert}>
                  Reported stolen by its owner
                </Badge>
              )}
            </div>
          ) : (
            <p className="text-sm text-slate-600">
              {data.ownership.owners > 0
                ? `No current owner (${plural(data.ownership.owners, 'past owner')}).`
                : 'No owner has registered this unit.'}
            </p>
          )}
        </Card>

        <Card title="Scans">
          <dl className="grid grid-cols-2 gap-3">
            <Detail label="Scans">{formatNumber(data.scans.total)}</Detail>
            <Detail label="Phones">{formatNumber(data.scans.devices)}</Detail>
            <Detail label="Flagged">{formatNumber(data.scans.flagged)}</Detail>
            <Detail label="Last scan">{formatDateTime(data.scans.lastAt)}</Detail>
          </dl>
          {data.pinRegistered && (
            <p className="mt-3 text-xs text-slate-500">The buyer has claimed the PIN.</p>
          )}
        </Card>

        {data.nfc && (
          <Card
            title={
              <span className="flex items-center gap-2">
                <Nfc className="size-4 text-teal-700" aria-hidden />
                Secure NFC tag
              </span>
            }
          >
            <dl className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <Detail label="UID">
                  <span className="font-mono text-xs">{data.nfc.uid}</span>
                </Detail>
              </div>
              <Detail label="Last tap">
                {data.nfc.lastCounter === null ? 'Not tapped yet' : `#${formatNumber(data.nfc.lastCounter)}`}
              </Detail>
              <Detail label="Tapped">{formatDateTime(data.nfc.lastTapAt)}</Detail>
              <Detail label="Paired">{formatDate(data.nfc.pairedAt)}</Detail>
            </dl>
          </Card>
        )}
      </div>
    </div>
  );
}

function ServiceCard({ code, unit }: { code: UnitCode; unit: UnitView }) {
  const user = useUser();
  const queryClient = useQueryClient();
  const [type, setType] = useState<'repaired' | 'recycled'>('repaired');
  const [work, setWork] = useState('');
  const [stream, setStream] = useState('');
  const [place, setPlace] = useState(user.organization.name);
  const record = useMutation({
    mutationFn: () =>
      api<UnitView>(`${unitPath(code)}/events`, {
        method: 'POST',
        body: {
          type,
          location: place.trim() ? { name: place.trim(), country: user.organization.country } : undefined,
          data:
            type === 'repaired'
              ? { work: work.trim() }
              : stream.trim()
                ? { stream: stream.trim() }
                : undefined,
        },
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['unit', code], updated);
      setWork('');
      setStream('');
    },
  });
  const ended = unit.status === 'decommissioned';
  const notSold = unit.status !== 'sold' && !ended;

  return (
    <Card
      title="Record after-sale work"
      description="Signed with your organisation's key and added to the unit's public journey."
    >
      {ended ? (
        <p className="text-sm text-slate-600">
          This unit has been taken out of use: nothing more can be recorded.
        </p>
      ) : notSold ? (
        <p className="text-sm text-slate-600">Repairs and recycling are recorded on sold units only.</p>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            record.mutate();
          }}
        >
          <Field label="Work">
            {(props) => (
              <Select
                {...props}
                value={type}
                onChange={(event) => setType(event.target.value as typeof type)}
              >
                <option value="repaired">Repair</option>
                <option value="recycled">Recycling (end of life)</option>
              </Select>
            )}
          </Field>
          {type === 'repaired' ? (
            <Field label="What was done" hint="Shown to the owner and every later buyer.">
              {(props) => (
                <Textarea
                  {...props}
                  required
                  rows={2}
                  maxLength={500}
                  placeholder="e.g. Replaced the zip and re-stitched the left seam"
                  value={work}
                  onChange={(event) => setWork(event.target.value)}
                />
              )}
            </Field>
          ) : (
            <>
              <Field label="Recycling stream (optional)">
                {(props) => (
                  <Input
                    {...props}
                    maxLength={120}
                    placeholder="e.g. Textile-to-textile recycling"
                    value={stream}
                    onChange={(event) => setStream(event.target.value)}
                  />
                )}
              </Field>
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
                Recycling ends the unit's life: its code will verify as recycled and its owner registration
                ends. This cannot be undone.
              </p>
            </>
          )}
          <Field label="Where">
            {(props) => (
              <Input
                {...props}
                maxLength={120}
                value={place}
                onChange={(event) => setPlace(event.target.value)}
              />
            )}
          </Field>
          {record.isError && <ErrorNotice error={record.error} />}
          <Button
            type="submit"
            className="w-full"
            icon={type === 'repaired' ? Wrench : Recycle}
            variant={type === 'recycled' ? 'danger' : 'primary'}
            loading={record.isPending}
            disabled={type === 'repaired' && work.trim().length < 3}
          >
            {type === 'repaired' ? 'Record repair' : 'Record recycling'}
          </Button>
        </form>
      )}
    </Card>
  );
}
