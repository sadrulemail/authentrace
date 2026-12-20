import type { OrgType } from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, PackageCheck, PackageOpen, Printer, Truck, Undo2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { EVENT_ICON, ORG_STYLE } from '../../components/domain';
import {
  Button,
  ButtonLink,
  Card,
  CopyButton,
  Detail,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatDate, formatDateTime, formatNumber, plural } from '../../lib/format';
import { ENGLISH } from '../../lib/i18n';
import { summariseSerials } from '../../lib/serials';
import type { ContainerDetail as Detailed, Organization } from '../../lib/types';
import { ContainerStatusBadge, formatSscc, KIND_LABEL } from './Containers';

const CUSTODIANS: readonly OrgType[] = ['manufacturer', 'distributor', 'logistics', 'retailer'];

export default function ContainerDetail() {
  const { id = '' } = useParams();
  const container = useQuery({
    queryKey: ['container', id],
    queryFn: () => api<Detailed>(`/v1/containers/${id}`),
  });

  if (container.isPending) return <Spinner className="py-24" />;
  if (container.isError)
    return <ErrorNotice error={container.error} onRetry={() => void container.refetch()} />;
  const data = container.data;
  const kind = KIND_LABEL[data.kind];

  return (
    <>
      <Link
        to="/app/containers"
        className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Cases and pallets
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span>
              {kind} <span className="font-mono">{formatSscc(data.sscc)}</span>
            </span>
            <ContainerStatusBadge status={data.status} />
          </span>
        }
        description={data.label ?? undefined}
        actions={
          data.status !== 'unpacked' && (
            <ButtonLink to={`/app/containers/${data.id}/label`} variant="secondary" icon={Printer}>
              Print label
            </ButtonLink>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card
            title="Contents"
            description={`${plural(data.unitCount, 'unit')} from ${plural(data.lotCount, 'lot')}`}
            padded={false}
          >
            {data.contents.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">
                {data.status === 'unpacked'
                  ? `This ${kind.toLowerCase()} was unpacked${data.unpackedAt ? ` on ${formatDate(data.unpackedAt)}` : ''}: its units are loose stock again. The history below shows what it held.`
                  : 'Empty.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Product</th>
                      <th className="px-4 py-2.5 font-medium">Lot</th>
                      <th className="px-4 py-2.5 font-medium">Expires</th>
                      <th className="px-4 py-2.5 text-right font-medium">Units</th>
                      <th className="px-4 py-2.5 font-medium">Serials</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.contents.map((lot) => (
                      <tr key={lot.lotId}>
                        <td className="px-4 py-3">
                          <p className="text-slate-900">{lot.productName}</p>
                          <p className="font-mono text-xs text-slate-500">(01) {lot.gtin}</p>
                        </td>
                        <td className="px-4 py-3">
                          <Link
                            to={`/app/lots/${lot.lotId}`}
                            className="font-mono font-medium text-teal-700 hover:underline"
                          >
                            {lot.lot}
                          </Link>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                          {formatDate(lot.expiresOn)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">{formatNumber(lot.units)}</td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600">
                          {summariseSerials(lot.serials)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="History" description="Signed events that name this SSCC, one per lot inside.">
            <ol className="space-y-3">
              {data.history.map((event) => {
                const Icon = EVENT_ICON[event.type];
                return (
                  <li key={event.eventId} className="flex gap-3">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0 text-sm">
                      <p className="text-slate-900">
                        <span className="font-medium">{ENGLISH.eventLabel(event.type)}</span> by{' '}
                        {event.actor.name}
                        {event.recipient && <> to {event.recipient.name}</>}
                      </p>
                      <p className="text-xs text-slate-500">
                        {formatDateTime(event.occurredAt)} · lot{' '}
                        <Link
                          to={`/app/lots/${event.lotId}`}
                          className="font-mono text-teal-700 hover:underline"
                        >
                          {event.lot}
                        </Link>{' '}
                        · {plural(event.itemCount, 'unit')}
                        {event.location && <> · {event.location.name}</>}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </Card>
        </div>

        <div className="space-y-6">
          <Actions container={data} />
          <Card title="Identity">
            <dl className="space-y-3">
              <Detail label="SSCC (AI 00)">
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono">{data.sscc}</span>
                  <CopyButton value={data.sscc} />
                </span>
              </Detail>
              <Detail label="GS1 Digital Link">
                <span className="font-mono text-xs break-all">{data.digitalLink}</span>
              </Detail>
              <Detail label="Packed by">
                {data.packedBy.name}, {formatDateTime(data.createdAt)}
              </Detail>
              <Detail label="Held by">{data.custodian.name}</Detail>
              {data.pendingRecipient && <Detail label="In transit to">{data.pendingRecipient.name}</Detail>}
            </dl>
          </Card>
        </div>
      </div>
    </>
  );
}

function Actions({ container }: { container: Detailed }) {
  const user = useUser();
  const queryClient = useQueryClient();
  const [recipientOrgId, setRecipientOrgId] = useState('');
  const [locationName, setLocationName] = useState('');
  const [confirmUnpack, setConfirmUnpack] = useState(false);
  const { ship, receive, unpack, cancelShipment } = container.permissions;
  const kind = KIND_LABEL[container.kind].toLowerCase();

  const partners = useQuery({
    queryKey: ['organizations'],
    queryFn: () => api<Organization[]>('/v1/organizations'),
    enabled: ship,
    staleTime: 5 * 60_000,
  });
  const recipients = (partners.data ?? []).filter(
    (org) => CUSTODIANS.includes(org.type) && org.id !== user.organization.id,
  );

  const act = useMutation({
    mutationFn: ({
      action,
      body,
    }: {
      action: 'ship' | 'receive' | 'cancel-shipment' | 'unpack';
      body: unknown;
    }) => api<Detailed>(`/v1/containers/${container.id}/${action}`, { method: 'POST', body }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['container', container.id], updated);
      setConfirmUnpack(false);
      setRecipientOrgId('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['containers'] }),
        queryClient.invalidateQueries({ queryKey: ['shipments'] }),
        queryClient.invalidateQueries({ queryKey: ['lots'] }),
        ...updated.contents.map((lot) => queryClient.invalidateQueries({ queryKey: ['lot', lot.lotId] })),
        queryClient.invalidateQueries({ queryKey: ['stats'] }),
      ]);
    },
  });

  if (!ship && !receive && !unpack && !cancelShipment) return null;
  const location = () =>
    locationName.trim() ? { name: locationName.trim(), country: user.organization.country } : undefined;

  function submitShip(event: FormEvent) {
    event.preventDefault();
    if (!recipientOrgId) return;
    act.mutate({ action: 'ship', body: { recipientOrgId, location: location() } });
  }

  return (
    <Card
      title={`Move this ${kind}`}
      description="Every unit inside is recorded with it, one signed event per lot."
    >
      <div className="space-y-4">
        <Field label="Location (optional)" hint={`Country: ${user.organization.country}`}>
          {(props) => (
            <Input
              {...props}
              value={locationName}
              onChange={(event) => setLocationName(event.target.value)}
              placeholder="Warehouse, city"
            />
          )}
        </Field>

        {receive && (
          <Button
            icon={PackageCheck}
            className="w-full"
            loading={act.isPending && act.variables?.action === 'receive'}
            onClick={() => act.mutate({ action: 'receive', body: { location: location() } })}
          >
            Receive {kind} ({plural(container.unitCount, 'unit')})
          </Button>
        )}

        {cancelShipment && (
          <div className="space-y-2">
            <p className="text-sm text-slate-600">
              On its way to {container.pendingRecipient?.name}. Did it never leave, or come back undelivered?
            </p>
            <Button
              variant="secondary"
              icon={Undo2}
              className="w-full"
              loading={act.isPending && act.variables?.action === 'cancel-shipment'}
              onClick={() => act.mutate({ action: 'cancel-shipment', body: { location: location() } })}
            >
              Cancel shipment
            </Button>
          </div>
        )}

        {ship && (
          <form onSubmit={submitShip} className="space-y-2">
            <Field label="Ship to">
              {(props) => (
                <Select
                  {...props}
                  value={recipientOrgId}
                  onChange={(event) => setRecipientOrgId(event.target.value)}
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
            <Button
              type="submit"
              icon={Truck}
              className="w-full"
              disabled={!recipientOrgId}
              loading={act.isPending && act.variables?.action === 'ship'}
            >
              Ship {kind}
            </Button>
          </form>
        )}

        {unpack &&
          (confirmUnpack ? (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              <p>
                Unpack this {kind}? Its {plural(container.unitCount, 'unit')} become loose stock and the SSCC
                is closed for good.
              </p>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  variant="danger"
                  loading={act.isPending && act.variables?.action === 'unpack'}
                  onClick={() => act.mutate({ action: 'unpack', body: { location: location() } })}
                >
                  Unpack
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmUnpack(false)}>
                  Keep packed
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="secondary"
              icon={PackageOpen}
              className="w-full"
              onClick={() => setConfirmUnpack(true)}
            >
              Unpack {kind}
            </Button>
          ))}

        {act.isError && <ErrorNotice error={act.error} />}
      </div>
    </Card>
  );
}
