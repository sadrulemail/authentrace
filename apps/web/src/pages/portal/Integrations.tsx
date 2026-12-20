import {
  API_KEY_SCOPE_LABELS,
  API_KEY_SCOPES,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENTS,
  type ApiKeyScope,
  type WebhookEvent,
} from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  CircleCheck,
  Code,
  History,
  KeyRound,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Send,
  Trash2,
  Webhook as WebhookIcon,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  CopyButton,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  cx,
  type Tone,
} from '../../components/ui';
import { api, apiUrl } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatDateTime, plural, timeAgo } from '../../lib/format';
import type { ApiKey, Webhook, WebhookDelivery } from '../../lib/types';

/** Everything on this page is cached under this prefix. */
const INTEGRATIONS_KEY = ['integrations'] as const;
const KEYS_KEY = [...INTEGRATIONS_KEY, 'api-keys'] as const;
const WEBHOOKS_KEY = [...INTEGRATIONS_KEY, 'webhooks'] as const;

const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '1 year' },
  { value: '', label: 'Never' },
];

const KEY_STATUS: Record<ApiKey['status'], { label: string; tone: Tone; hint?: string }> = {
  active: { label: 'Active', tone: 'emerald' },
  expired: { label: 'Expired', tone: 'amber' },
  revoked: { label: 'Revoked', tone: 'slate' },
  suspended: {
    label: 'Suspended',
    tone: 'rose',
    hint: 'The administrator who created this key was deactivated, so the key no longer works.',
  },
};

interface Secret {
  text: string;
  value: string;
}

export default function Integrations() {
  const user = useUser();
  const [secret, setSecret] = useState<Secret | null>(null);

  return (
    <>
      <PageHeader
        title="Integrations"
        description={`Connect ${user.organization.name}'s own systems: API keys let your ERP, warehouse or label printing software call AuthenTrace, and webhooks tell your systems the moment something needs attention.`}
        actions={
          <a
            href={apiUrl('/docs')}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-teal-700 hover:underline"
          >
            API reference
          </a>
        }
      />
      {user.role !== 'admin' ? (
        <Card>
          <EmptyState icon={Lock} title="Administrators only">
            API keys and webhooks give systems access to your organisation’s data, so only administrators
            manage them.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          {secret && <SecretNotice secret={secret} onDismiss={() => setSecret(null)} />}
          <ApiKeys onSecret={setSecret} />
          <Webhooks onSecret={setSecret} />
          <SignatureHelp />
          <EpcisHelp organizationId={user.organization.id} />
        </div>
      )}
    </>
  );
}

/** A secret shown once: an API key or a webhook signing secret. */
function SecretNotice({ secret, onDismiss }: { secret: Secret; onDismiss: () => void }) {
  return (
    <div
      role="status"
      className="rounded-lg bg-emerald-50 p-4 text-sm text-emerald-900 ring-1 ring-emerald-200"
    >
      <p className="flex items-start gap-2 font-medium">
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden /> {secret.text}
      </p>
      <p className="mt-1 pl-6 text-emerald-800">
        Copy it now and store it in your system’s secret store. It will not be shown again.
      </p>
      <p className="mt-2 flex items-center gap-1 pl-6">
        <code className="rounded bg-white px-2 py-1 font-mono text-xs break-all text-slate-900 ring-1 ring-emerald-200">
          {secret.value}
        </code>
        <CopyButton value={secret.value} label="Copy secret" />
      </p>
      <div className="mt-3 pl-6">
        <Button size="sm" variant="secondary" onClick={onDismiss}>
          I have stored it
        </Button>
      </div>
    </div>
  );
}

function When({ value, empty = 'Never' }: { value: string | null; empty?: string }) {
  if (!value) return <>{empty}</>;
  return (
    <time dateTime={value} title={formatDateTime(value)}>
      {timeAgo(value)}
    </time>
  );
}

// ---------------------------------------------------------------- API keys

function ApiKeys({ onSecret }: { onSecret: (secret: Secret) => void }) {
  const [creating, setCreating] = useState(false);
  const keys = useQuery({ queryKey: KEYS_KEY, queryFn: () => api<{ apiKeys: ApiKey[] }>('/v1/api-keys') });

  return (
    <Card
      padded={false}
      title="API keys"
      description={
        <>
          Sent as <code className="font-mono text-xs">Authorization: Bearer atk_…</code>. A key acts with its
          creator’s rights, limited to its scopes, and never reaches account, team or integration settings.
        </>
      }
      actions={
        !creating && (
          <Button size="sm" icon={Plus} onClick={() => setCreating(true)}>
            Create API key
          </Button>
        )
      }
    >
      {creating && (
        <CreateKeyForm
          onDone={(created) => {
            setCreating(false);
            if (created) {
              onSecret({ text: `API key “${created.apiKey.name}” created.`, value: created.key });
            }
          }}
        />
      )}
      {keys.isPending ? (
        <Spinner className="py-12" />
      ) : keys.isError ? (
        <ErrorNotice error={keys.error} className="m-4" onRetry={() => void keys.refetch()} />
      ) : keys.data.apiKeys.length === 0 ? (
        <EmptyState icon={KeyRound} title="No API keys yet">
          Create one key per system, so each can be revoked on its own.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Scopes</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Last used</th>
                <th className="px-4 py-2.5 font-medium">Expires</th>
                <th className="px-4 py-2.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {keys.data.apiKeys.map((apiKey) => (
                <KeyRow key={apiKey.id} apiKey={apiKey} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function KeyRow({ apiKey }: { apiKey: ApiKey }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const revoke = useMutation({
    mutationFn: () => api<ApiKey>(`/v1/api-keys/${apiKey.id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: KEYS_KEY }),
  });
  const status = KEY_STATUS[apiKey.status];
  const live = apiKey.status === 'active' || apiKey.status === 'suspended';

  return (
    <tr className={live ? undefined : 'bg-slate-50/60 text-slate-500'}>
      <td className="px-4 py-3">
        <span className="font-medium text-slate-900">{apiKey.name}</span>
        <code className="block font-mono text-xs text-slate-500">{apiKey.prefix}…</code>
        <span className="block text-xs text-slate-500">
          By {apiKey.createdBy.name}, <When value={apiKey.createdAt} />
        </span>
      </td>
      <td className="px-4 py-3">
        <span className="flex max-w-xs flex-wrap gap-1">
          {apiKey.scopes.map((scope) => (
            <Badge key={scope} tone={scope.endsWith(':write') ? 'violet' : 'slate'}>
              {API_KEY_SCOPE_LABELS[scope].label}
            </Badge>
          ))}
        </span>
      </td>
      <td className="px-4 py-3" title={status.hint}>
        <Badge tone={status.tone}>{status.label}</Badge>
      </td>
      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
        <When value={apiKey.lastUsedAt} />
      </td>
      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
        {apiKey.revokedAt ? (
          <>
            Revoked <When value={apiKey.revokedAt} />
          </>
        ) : (
          <When value={apiKey.expiresAt} empty="Never" />
        )}
      </td>
      <td className="px-4 py-3 text-right whitespace-nowrap">
        {live &&
          (confirming ? (
            <span className="inline-flex items-center gap-2">
              <span className="text-xs text-slate-600">Systems using it stop working.</span>
              <Button size="sm" variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate()}>
                Revoke
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button size="sm" variant="secondary" icon={Ban} onClick={() => setConfirming(true)}>
              Revoke
            </Button>
          ))}
        {revoke.isError && <ErrorNotice error={revoke.error} className="mt-2 text-left" />}
      </td>
    </tr>
  );
}

function CreateKeyForm({ onDone }: { onDone: (created: { apiKey: ApiKey; key: string } | null) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiKeyScope[]>(['read']);
  const [expiry, setExpiry] = useState('90');
  const create = useMutation({
    mutationFn: () =>
      api<{ apiKey: ApiKey; key: string }>('/v1/api-keys', {
        method: 'POST',
        body: { name: name.trim(), scopes, ...(expiry ? { expiresInDays: Number(expiry) } : {}) },
      }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: KEYS_KEY });
      onDone(created);
    },
  });
  const toggle = (scope: ApiKeyScope) =>
    setScopes((current) =>
      current.includes(scope) ? current.filter((entry) => entry !== scope) : [...current, scope],
    );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-5 border-b border-slate-100 bg-slate-50 p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" hint="The system that will use it, e.g. “SAP ERP” or “Warehouse scanners”.">
          {(props) => (
            <Input
              {...props}
              required
              minLength={2}
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Expires" hint="Keys that expire limit the damage if one leaks.">
          {(props) => (
            <Select {...props} value={expiry} onChange={(event) => setExpiry(event.target.value)}>
              {EXPIRY_OPTIONS.map((option) => (
                <option key={option.label} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-slate-800">Scopes</legend>
        <p className="mt-0.5 text-xs text-slate-500">Give each key only what its system needs.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {API_KEY_SCOPES.map((scope) => (
            <Checkbox
              key={scope}
              checked={scopes.includes(scope)}
              onChange={() => toggle(scope)}
              label={
                <>
                  {API_KEY_SCOPE_LABELS[scope].label}{' '}
                  <code className="font-mono text-xs text-slate-500">{scope}</code>
                </>
              }
              hint={API_KEY_SCOPE_LABELS[scope].description}
            />
          ))}
        </div>
      </fieldset>
      {create.isError && <ErrorNotice error={create.error} />}
      <div className="flex gap-2">
        <Button type="submit" icon={KeyRound} loading={create.isPending} disabled={scopes.length === 0}>
          Create key
        </Button>
        <Button variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- webhooks

function Webhooks({ onSecret }: { onSecret: (secret: Secret) => void }) {
  const [adding, setAdding] = useState(false);
  const webhooks = useQuery({
    queryKey: WEBHOOKS_KEY,
    queryFn: () => api<{ webhooks: Webhook[] }>('/v1/webhooks'),
  });

  return (
    <Card
      padded={false}
      title="Webhooks"
      description="Events are sent to your HTTPS endpoint as JSON, signed per the Standard Webhooks specification, and retried for three days until your endpoint answers with a 2xx status."
      actions={
        !adding && (
          <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>
            Add endpoint
          </Button>
        )
      }
    >
      {adding && (
        <div className="border-b border-slate-100 bg-slate-50 p-5">
          <WebhookForm
            onDone={(created) => {
              setAdding(false);
              if (created)
                onSecret({ text: 'Endpoint added. This is its signing secret.', value: created.secret });
            }}
          />
        </div>
      )}
      {webhooks.isPending ? (
        <Spinner className="py-12" />
      ) : webhooks.isError ? (
        <ErrorNotice error={webhooks.error} className="m-4" onRetry={() => void webhooks.refetch()} />
      ) : webhooks.data.webhooks.length === 0 ? (
        <EmptyState icon={WebhookIcon} title="No endpoints yet">
          Add one to hear about counterfeit scans, consumer reports and recalls as they happen.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100">
          {webhooks.data.webhooks.map((webhook) => (
            <WebhookItem key={webhook.id} webhook={webhook} onSecret={onSecret} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function WebhookForm({
  webhook,
  onDone,
}: {
  webhook?: Webhook;
  onDone: (created: { webhook: Webhook; secret: string } | null) => void;
}) {
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(webhook?.url ?? '');
  const [description, setDescription] = useState(webhook?.description ?? '');
  const [events, setEvents] = useState<WebhookEvent[]>(webhook?.events ?? ['scan.flagged']);
  const save = useMutation({
    mutationFn: async () => {
      const body = { url: url.trim(), description: description.trim(), events };
      if (webhook) {
        await api<Webhook>(`/v1/webhooks/${webhook.id}`, {
          method: 'PATCH',
          body: { ...body, description: body.description || null },
        });
        return null;
      }
      return api<{ webhook: Webhook; secret: string }>('/v1/webhooks', {
        method: 'POST',
        body: body.description ? body : { url: body.url, events },
      });
    },
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY });
      onDone(created);
    },
  });
  const toggle = (event: WebhookEvent) =>
    setEvents((current) =>
      current.includes(event) ? current.filter((entry) => entry !== event) : [...current, event],
    );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
      className="space-y-5"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Endpoint URL" hint="A public HTTPS address. Redirects are not followed.">
          {(props) => (
            <Input
              {...props}
              type="url"
              required
              pattern="https?://.+"
              maxLength={500}
              placeholder="https://erp.example.com/hooks/authentrace"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          )}
        </Field>
        <Field label="Description (optional)">
          {(props) => (
            <Input
              {...props}
              maxLength={200}
              placeholder="Quality team alerts"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </Field>
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-slate-800">Events</legend>
        <p className="mt-0.5 text-xs text-slate-500">
          You receive an event only when your organisation could see it in the portal.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {WEBHOOK_EVENTS.map((event) => (
            <Checkbox
              key={event}
              checked={events.includes(event)}
              onChange={() => toggle(event)}
              label={
                <>
                  {WEBHOOK_EVENT_LABELS[event].label}{' '}
                  <code className="font-mono text-xs text-slate-500">{event}</code>
                </>
              }
              hint={WEBHOOK_EVENT_LABELS[event].description}
            />
          ))}
        </div>
      </fieldset>
      {save.isError && <ErrorNotice error={save.error} />}
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending} disabled={events.length === 0}>
          {webhook ? 'Save changes' : 'Add endpoint'}
        </Button>
        <Button variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function WebhookItem({ webhook, onSecret }: { webhook: Webhook; onSecret: (secret: Secret) => void }) {
  const queryClient = useQueryClient();
  const [panel, setPanel] = useState<'deliveries' | 'edit' | null>(null);
  const [confirm, setConfirm] = useState<'rotate' | 'delete' | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: INTEGRATIONS_KEY });
  const path = `/v1/webhooks/${webhook.id}`;

  const test = useMutation({
    mutationFn: () => api<WebhookDelivery>(`${path}/test`, { method: 'POST' }),
    onSettled: refresh,
  });
  const toggle = useMutation({
    mutationFn: (active: boolean) => api<Webhook>(path, { method: 'PATCH', body: { active } }),
    onSuccess: refresh,
  });
  const rotate = useMutation({
    mutationFn: () => api<{ webhook: Webhook; secret: string }>(`${path}/rotate-secret`, { method: 'POST' }),
    onSuccess: async (rotated) => {
      setConfirm(null);
      await refresh();
      onSecret({
        text: 'New signing secret issued. The previous one keeps signing alongside it for 24 hours.',
        value: rotated.secret,
      });
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(path, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const failure = [test, toggle, rotate, remove].find((mutation) => mutation.isError)?.error;
  const { last, pending, failedLastDay } = webhook.deliveries;

  return (
    <li className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <code className="font-mono text-sm break-all text-slate-900">{webhook.url}</code>
            {webhook.active ? (
              <Badge tone="emerald">Active</Badge>
            ) : (
              <Badge tone={webhook.disabledReason ? 'rose' : 'slate'}>Disabled</Badge>
            )}
          </p>
          {webhook.description && <p className="mt-0.5 text-sm text-slate-600">{webhook.description}</p>}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {webhook.events.map((event) => (
              <Badge key={event} tone="sky">
                {WEBHOOK_EVENT_LABELS[event].label}
              </Badge>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {last ? (
              <>
                Last message <When value={last.at} />:{' '}
                {last.status === 'delivered'
                  ? `delivered${last.responseStatus ? ` (HTTP ${last.responseStatus})` : ''}`
                  : last.status === 'pending'
                    ? 'failed, retrying'
                    : 'failed'}
              </>
            ) : (
              'No messages sent yet'
            )}
            {pending > 0 && ` · ${plural(pending, 'message')} queued`}
            {failedLastDay > 0 && ` · ${failedLastDay} failed in the last day`}
          </p>
          {!webhook.active && webhook.disabledReason && (
            <p className="mt-1 text-xs text-rose-700">{webhook.disabledReason}</p>
          )}
          {webhook.previousSecretExpiresAt && (
            <p className="mt-1 text-xs text-amber-700">
              The previous secret also signs until {formatDateTime(webhook.previousSecretExpiresAt)}.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={Send}
            loading={test.isPending}
            onClick={() => test.mutate()}
          >
            Send test
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={History}
            aria-expanded={panel === 'deliveries'}
            onClick={() => setPanel(panel === 'deliveries' ? null : 'deliveries')}
          >
            Deliveries
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={Pencil}
            aria-expanded={panel === 'edit'}
            onClick={() => setPanel(panel === 'edit' ? null : 'edit')}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={webhook.active ? Pause : Play}
            loading={toggle.isPending}
            onClick={() => toggle.mutate(!webhook.active)}
          >
            {webhook.active ? 'Disable' : 'Enable'}
          </Button>
          <Button size="sm" variant="ghost" icon={RotateCw} onClick={() => setConfirm('rotate')}>
            Rotate secret
          </Button>
          <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setConfirm('delete')}>
            Delete
          </Button>
        </div>
      </div>

      {test.data && (
        <p
          role="status"
          className={cx(
            'mt-3 rounded-lg p-3 text-sm ring-1',
            test.data.status === 'delivered'
              ? 'bg-emerald-50 text-emerald-800 ring-emerald-200'
              : 'bg-rose-50 text-rose-800 ring-rose-200',
          )}
        >
          {test.data.status === 'delivered'
            ? `Test message delivered: HTTP ${test.data.responseStatus} in ${test.data.durationMs} ms.`
            : `Test message failed: ${test.data.error ?? 'no answer'}.`}
        </p>
      )}
      {failure && <ErrorNotice error={failure} className="mt-3" />}

      {confirm && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <span className="flex-1">
            {confirm === 'rotate'
              ? 'Issue a new signing secret? Update your receiver within 24 hours, while both secrets sign.'
              : 'Delete this endpoint and its delivery history? Queued messages are dropped.'}
          </span>
          <Button
            size="sm"
            variant={confirm === 'delete' ? 'danger' : 'primary'}
            loading={rotate.isPending || remove.isPending}
            onClick={() => (confirm === 'rotate' ? rotate.mutate() : remove.mutate())}
          >
            {confirm === 'rotate' ? 'Rotate secret' : 'Delete endpoint'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
            Cancel
          </Button>
        </div>
      )}

      {panel === 'edit' && (
        <div className="mt-4 rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200">
          <WebhookForm webhook={webhook} onDone={() => setPanel(null)} />
        </div>
      )}
      {panel === 'deliveries' && <Deliveries webhook={webhook} />}
    </li>
  );
}

const DELIVERY_STATUS: Record<WebhookDelivery['status'], { label: string; tone: Tone }> = {
  delivered: { label: 'Delivered', tone: 'emerald' },
  pending: { label: 'Queued', tone: 'sky' },
  failed: { label: 'Failed', tone: 'rose' },
};

function Deliveries({ webhook }: { webhook: Webhook }) {
  const queryClient = useQueryClient();
  const deliveries = useQuery({
    queryKey: [...INTEGRATIONS_KEY, 'deliveries', webhook.id],
    queryFn: () => api<{ deliveries: WebhookDelivery[] }>(`/v1/webhooks/${webhook.id}/deliveries?limit=30`),
  });
  const resend = useMutation({
    mutationFn: (id: string) =>
      api<WebhookDelivery>(`/v1/webhooks/${webhook.id}/deliveries/${id}/retry`, { method: 'POST' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: INTEGRATIONS_KEY }),
  });

  return (
    <div className="mt-4 overflow-hidden rounded-lg ring-1 ring-slate-200">
      {deliveries.isPending ? (
        <Spinner className="py-8" />
      ) : deliveries.isError ? (
        <ErrorNotice error={deliveries.error} className="m-3" onRetry={() => void deliveries.refetch()} />
      ) : deliveries.data.deliveries.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">No messages yet. Send a test to see one here.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <caption className="sr-only">Recent messages to {webhook.url}</caption>
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Event</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Response</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deliveries.data.deliveries.map((delivery) => {
                const status = DELIVERY_STATUS[delivery.status];
                const retrying = delivery.status === 'pending' && delivery.attempts > 0;
                return (
                  <tr key={delivery.id} className="align-top">
                    <td className="px-3 py-2">
                      <code className="font-mono text-xs text-slate-800">{delivery.eventType}</code>
                      <details className="mt-1">
                        <summary className="cursor-pointer text-xs text-teal-700">Payload</summary>
                        <pre className="mt-1 max-h-64 max-w-xl overflow-auto rounded bg-slate-900 p-2 text-xs text-slate-100">
                          {JSON.stringify(delivery.payload, null, 2)}
                        </pre>
                      </details>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <Badge tone={retrying ? 'amber' : status.tone}>
                        {retrying ? 'Retrying' : status.label}
                      </Badge>
                      <span className="mt-1 block text-xs text-slate-500">
                        {plural(delivery.attempts, 'attempt')}
                        {delivery.nextAttemptAt && (
                          <>
                            , next <When value={delivery.nextAttemptAt} />
                          </>
                        )}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      {delivery.responseStatus !== null && (
                        <span className="block whitespace-nowrap">
                          HTTP {delivery.responseStatus}
                          {delivery.durationMs !== null && ` · ${delivery.durationMs} ms`}
                        </span>
                      )}
                      {delivery.error && delivery.status !== 'delivered' && (
                        <span className="block max-w-xs text-rose-700">{delivery.error}</span>
                      )}
                      {delivery.responseStatus === null && !delivery.error && '—'}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-xs text-slate-600">
                      <When value={delivery.createdAt} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      {delivery.status !== 'pending' && webhook.active && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={RotateCw}
                          loading={resend.isPending && resend.variables === delivery.id}
                          onClick={() => resend.mutate(delivery.id)}
                        >
                          Resend
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {resend.isError && <ErrorNotice error={resend.error} className="m-3" />}
    </div>
  );
}

// ---------------------------------------------------------------- receiving

const VERIFY_SNIPPET = `import { createHmac, timingSafeEqual } from 'node:crypto';

// rawBody: the request body exactly as received (do not re-serialise the JSON)
function verify(secret, headers, rawBody) {
  const id = headers['webhook-id'];
  const timestamp = Number(headers['webhook-timestamp']);
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false; // replay protection

  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const expected = createHmac('sha256', key).update(\`\${id}.\${timestamp}.\${rawBody}\`).digest();
  return headers['webhook-signature'].split(' ').some((entry) => {
    const [version, signature = ''] = entry.split(',');
    const actual = Buffer.from(signature, 'base64');
    return version === 'v1' && actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}`;

function SignatureHelp() {
  return (
    <Card
      title="Receiving webhooks"
      description="Check every message before acting on it. Any Standard Webhooks library does this for you; this is all it takes in Node.js."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">
          <code>{VERIFY_SNIPPET}</code>
        </pre>
        <ul className="space-y-2 text-sm text-slate-600">
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              Answer with any <strong>2xx</strong> status within 15 seconds, then process the event. Anything
              else is retried for about three days.
            </span>
          </li>
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              Retries carry the same <code className="font-mono text-xs">webhook-id</code>: use it to ignore
              repeats.
            </span>
          </li>
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              An endpoint that answers <strong>410 Gone</strong>, or fails for three days, is disabled.
            </span>
          </li>
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              Payloads say what happened, with a link to the portal. Fetch details, such as a reporter’s
              contact, with an API key.
            </span>
          </li>
        </ul>
      </div>
    </Card>
  );
}

const EPCIS_SNIPPET = `POST /v1/epcis/capture
Authorization: Bearer atk_…
Content-Type: application/ld+json

{
  "@context": ["https://ref.gs1.org/standards/epcis/epcis-context.jsonld"],
  "type": "EPCISDocument",
  "schemaVersion": "2.0",
  "creationDate": "2026-12-20T09:30:00Z",
  "epcisBody": {
    "eventList": [{
      "type": "ObjectEvent",
      "eventID": "urn:uuid:1f0c1b7e-6d0e-4a53-9f0a-2f6f6f0f7a11",
      "eventTime": "2026-12-20T09:15:00Z",
      "eventTimeZoneOffset": "+00:00",
      "action": "OBSERVE",
      "bizStep": "shipping",
      "epcList": ["https://id.gs1.org/01/09506000134352/21/SN000001"],
      "destinationList": [{
        "type": "owning_party",
        "destination": "urn:authentrace:org:{id of the receiver}"
      }]
    }]
  }
}`;

function EpcisHelp({ organizationId }: { organizationId: string }) {
  const uri = `urn:authentrace:org:${organizationId}`;
  return (
    <Card
      title="Sending events with GS1 EPCIS 2.0"
      description="If your ERP or warehouse system speaks EPCIS, it can record shipments, receipts, inspections and sales itself."
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">
          <code>{EPCIS_SNIPPET}</code>
        </pre>
        <ul className="space-y-2 text-sm text-slate-600">
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              Your organisation, for partners who ship to you:{' '}
              <code className="font-mono text-xs break-all text-slate-800">{uri}</code>{' '}
              <CopyButton value={uri} label="Copy your organisation’s URI" />
            </span>
          </li>
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              The key needs the <strong>{API_KEY_SCOPE_LABELS['events:write'].label}</strong> scope. Every
              event follows the same rules as in the portal.
            </span>
          </li>
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              A document is recorded as a whole or not at all. Events sent again with the same{' '}
              <code className="font-mono text-xs">eventID</code> are skipped, so it is safe to retry.
            </span>
          </li>
          <li className="flex gap-2">
            <Code className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
            <span>
              Read events back, yours and your partners’, with{' '}
              <code className="font-mono text-xs">GET /v1/epcis/events</code>.
            </span>
          </li>
        </ul>
      </div>
    </Card>
  );
}
