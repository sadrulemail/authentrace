import { ORG_TYPES, type OrgType } from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, KeyRound, Plus, Users } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ORG_STYLE } from '../../components/domain';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Mono,
  PageHeader,
  Select,
  Spinner,
} from '../../components/ui';
import { api, apiUrl } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { countryName, flag, formatDate } from '../../lib/format';
import type { Organization } from '../../lib/types';

const PARTNER_TYPES = ORG_TYPES.filter((type) => type !== 'platform');

export default function Partners() {
  const user = useUser();
  const canOnboard = user.organization.type === 'platform' && user.role === 'admin';
  const [onboarding, setOnboarding] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const organizations = useQuery({
    queryKey: ['organizations'],
    queryFn: () => api<Organization[]>('/v1/organizations'),
  });

  return (
    <>
      <PageHeader
        title="Partners"
        description="Every organisation on the network signs its records with its own Ed25519 key. Publish the fingerprint so anyone can check a signature independently."
        actions={
          canOnboard &&
          !onboarding && (
            <Button icon={Plus} onClick={() => setOnboarding(true)}>
              Onboard partner
            </Button>
          )
        }
      />

      {created && (
        <p
          role="status"
          className="mb-6 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 ring-1 ring-emerald-200"
        >
          <CircleCheck className="size-4 shrink-0" aria-hidden /> {created} joined the network with its own
          signing key.
        </p>
      )}

      {onboarding && (
        <OnboardForm
          onDone={(name) => {
            setOnboarding(false);
            if (name) setCreated(name);
          }}
        />
      )}

      <Card padded={false}>
        {organizations.isPending ? (
          <Spinner className="py-16" />
        ) : organizations.isError ? (
          <ErrorNotice
            error={organizations.error}
            className="m-4"
            onRetry={() => void organizations.refetch()}
          />
        ) : organizations.data.length === 0 ? (
          <EmptyState icon={Users} title="No partners yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Organisation</th>
                  <th className="px-4 py-2.5 font-medium">Role</th>
                  <th className="px-4 py-2.5 font-medium">Country</th>
                  <th className="px-4 py-2.5 font-medium whitespace-nowrap">GS1 prefix</th>
                  <th className="px-4 py-2.5 font-medium">Key fingerprint</th>
                  <th className="px-4 py-2.5 font-medium">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {organizations.data.map((org) => {
                  const style = ORG_STYLE[org.type];
                  return (
                    <tr key={org.id}>
                      <td className="px-4 py-3">
                        <span className="font-medium text-slate-900">{org.name}</span>
                        {org.id === user.organization.id && (
                          <Badge tone="teal" className="ml-2">
                            You
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge icon={style.icon}>{style.label}</Badge>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700">
                        {flag(org.country)} {countryName(org.country)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {org.gs1CompanyPrefix ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span className="flex items-center gap-2">
                          <Mono value={org.publicKey} display={org.fingerprint} />
                          <a
                            href={apiUrl(`/v1/public/organizations/${org.id}`)}
                            target="_blank"
                            rel="noreferrer"
                            title="Public key document"
                            className="text-slate-400 hover:text-teal-700"
                          >
                            <KeyRound className="size-4" aria-hidden />
                            <span className="sr-only">Public key of {org.name}</span>
                          </a>
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-500">
                        {formatDate(org.createdAt)}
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

function OnboardForm({ onDone }: { onDone: (createdName: string | null) => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    name: '',
    type: 'manufacturer' as Exclude<OrgType, 'platform'>,
    country: 'BD',
    gs1CompanyPrefix: '',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
  });
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const create = useMutation({
    mutationFn: (body: unknown) => api<Organization>('/v1/organizations', { method: 'POST', body }),
    onSuccess: async (org) => {
      await queryClient.invalidateQueries({ queryKey: ['organizations'] });
      onDone(org.name);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate({
      name: form.name.trim(),
      type: form.type,
      country: form.country.trim().toUpperCase(),
      gs1CompanyPrefix: form.gs1CompanyPrefix.trim() || undefined,
      admin: { name: form.adminName.trim(), email: form.adminEmail.trim(), password: form.adminPassword },
    });
  }

  return (
    <Card
      title="Onboard a partner"
      description="Creates the organisation, generates its signing key (encrypted at rest) and its first administrator."
      className="mb-6"
    >
      <form onSubmit={submit} className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Organisation name" className="sm:col-span-2">
            {(props) => (
              <Input
                {...props}
                required
                minLength={2}
                maxLength={120}
                value={form.name}
                onChange={(event) => set({ name: event.target.value })}
              />
            )}
          </Field>
          <Field label="Role in the supply chain">
            {(props) => (
              <Select
                {...props}
                value={form.type}
                onChange={(event) => set({ type: event.target.value as typeof form.type })}
              >
                {PARTNER_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {ORG_STYLE[type].label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Country" hint="ISO code, e.g. BD">
            {(props) => (
              <Input
                {...props}
                required
                pattern="[A-Za-z]{2}"
                maxLength={2}
                value={form.country}
                onChange={(event) => set({ country: event.target.value })}
              />
            )}
          </Field>
          {form.type === 'manufacturer' && (
            <Field
              label="GS1 company prefix"
              hint="6–12 digits from the GS1 member organisation"
              className="sm:col-span-2"
            >
              {(props) => (
                <Input
                  {...props}
                  inputMode="numeric"
                  pattern="\d{6,12}"
                  value={form.gs1CompanyPrefix}
                  onChange={(event) => set({ gs1CompanyPrefix: event.target.value })}
                />
              )}
            </Field>
          )}
        </div>

        <fieldset>
          <legend className="text-sm font-semibold text-slate-900">First administrator</legend>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <Field label="Name">
              {(props) => (
                <Input
                  {...props}
                  required
                  minLength={2}
                  value={form.adminName}
                  onChange={(event) => set({ adminName: event.target.value })}
                />
              )}
            </Field>
            <Field label="Email">
              {(props) => (
                <Input
                  {...props}
                  required
                  type="email"
                  autoComplete="off"
                  value={form.adminEmail}
                  onChange={(event) => set({ adminEmail: event.target.value })}
                />
              )}
            </Field>
            <Field label="Temporary password" hint="At least 10 characters. Share it over a secure channel.">
              {(props) => (
                <Input
                  {...props}
                  required
                  type="password"
                  minLength={10}
                  autoComplete="new-password"
                  value={form.adminPassword}
                  onChange={(event) => set({ adminPassword: event.target.value })}
                />
              )}
            </Field>
          </div>
        </fieldset>

        {create.isError && <ErrorNotice error={create.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onDone(null)}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending}>
            Onboard partner
          </Button>
        </div>
      </form>
    </Card>
  );
}
