import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserCog,
  UserX,
  Users,
} from 'lucide-react';
import { Fragment, useState, type FormEvent } from 'react';
import { PASSWORD_MIN_LENGTH } from '../../components/ChangePasswordForm';
import { ROLE_LABEL } from '../../components/domain';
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
  type Tone,
} from '../../components/ui';
import { api, query } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { formatDateTime, humanize, plural, timeAgo } from '../../lib/format';
import type { AuditEntry, Member, UserRole } from '../../lib/types';

const ROLES: UserRole[] = ['admin', 'operator', 'viewer'];
const ROLE_HINT: Record<UserRole, string> = {
  admin: 'Everything an operator can do, plus managing the team and reading the security log.',
  operator: 'Records products, lots, custody events and recalls for the organisation.',
  viewer: 'Sees everything in the portal but cannot change anything.',
};

/** Everything on this page is cached under this prefix, so one invalidation refreshes members and log. */
const TEAM_KEY = ['team'] as const;

/** Unambiguous characters (no 0/O or 1/l/I) so a temporary password survives being read aloud. */
const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 16 random characters in four groups of four: about 92 bits of entropy. */
function temporaryPassword(): string {
  const chars = Array.from(
    crypto.getRandomValues(new Uint32Array(16)),
    (value) => PASSWORD_ALPHABET[value % PASSWORD_ALPHABET.length],
  );
  return [0, 4, 8, 12].map((start) => chars.slice(start, start + 4).join('')).join('-');
}

interface Notice {
  text: string;
  password?: string | undefined;
}

export default function Team() {
  const user = useUser();
  const isAdmin = user.role === 'admin';
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const members = useQuery({ queryKey: [...TEAM_KEY, 'members'], queryFn: () => api<Member[]>('/v1/users') });

  return (
    <>
      <PageHeader
        title="Team"
        description={
          isAdmin
            ? `Who can sign in for ${user.organization.name}, what each person may do, and what happened to their accounts.`
            : `Who can sign in for ${user.organization.name}. Ask an administrator to add people or change roles.`
        }
        actions={
          isAdmin &&
          !adding && (
            <Button
              icon={Plus}
              onClick={() => {
                setNotice(null);
                setAdding(true);
              }}
            >
              Add user
            </Button>
          )
        }
      />

      {notice && <SuccessNotice notice={notice} />}

      {adding && (
        <AddMemberForm
          onDone={(created) => {
            setAdding(false);
            if (created) setNotice(created);
          }}
        />
      )}

      <Card padded={false} title="Members">
        {members.isPending ? (
          <Spinner className="py-16" />
        ) : members.isError ? (
          <ErrorNotice error={members.error} className="m-4" onRetry={() => void members.refetch()} />
        ) : members.data.length === 0 ? (
          <EmptyState icon={Users} title="No users yet" />
        ) : (
          <MembersTable members={members.data} isAdmin={isAdmin} selfId={user.id} onNotice={setNotice} />
        )}
      </Card>

      {isAdmin && <SecurityLog />}
    </>
  );
}

function SuccessNotice({ notice }: { notice: Notice }) {
  return (
    <div
      role="status"
      className="mb-6 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 ring-1 ring-emerald-200"
    >
      <p className="flex items-start gap-2">
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden /> {notice.text}
      </p>
      {notice.password && (
        <p className="mt-2 flex items-center gap-1 pl-6">
          <code className="rounded bg-white px-2 py-0.5 font-mono text-slate-900 ring-1 ring-emerald-200">
            {notice.password}
          </code>
          <CopyButton value={notice.password} label="Copy temporary password" />
        </p>
      )}
    </div>
  );
}

/** A generated temporary password the administrator can regenerate, edit or copy. */
function TemporaryPasswordField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field
      label="Temporary password"
      hint={`At least ${PASSWORD_MIN_LENGTH} characters. They must replace it when they first sign in.`}
    >
      {(props) => (
        <div className="flex items-center gap-1">
          <Input
            {...props}
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <CopyButton value={value} label="Copy temporary password" />
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            aria-label="Generate another password"
            title="Generate another password"
            onClick={() => onChange(temporaryPassword())}
          />
        </div>
      )}
    </Field>
  );
}

// ---------------------------------------------------------------- adding a member

function AddMemberForm({ onDone }: { onDone: (created: Notice | null) => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    name: '',
    email: '',
    role: 'operator' as UserRole,
    password: temporaryPassword(),
  });
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const create = useMutation({
    mutationFn: () =>
      api<Member>('/v1/users', {
        method: 'POST',
        body: { name: form.name.trim(), email: form.email.trim(), role: form.role, password: form.password },
      }),
    onSuccess: async (member) => {
      await queryClient.invalidateQueries({ queryKey: TEAM_KEY });
      onDone({
        text: `${member.name} can now sign in as ${member.email}. Share the temporary password over a secure channel; they choose their own at first sign-in.`,
        password: form.password,
      });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <Card title="Add a user" className="mb-6">
      <form onSubmit={submit} className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            {(props) => (
              <Input
                {...props}
                required
                minLength={2}
                maxLength={120}
                autoComplete="off"
                value={form.name}
                onChange={(event) => set({ name: event.target.value })}
              />
            )}
          </Field>
          <Field label="Work email">
            {(props) => (
              <Input
                {...props}
                required
                type="email"
                autoComplete="off"
                value={form.email}
                onChange={(event) => set({ email: event.target.value })}
              />
            )}
          </Field>
          <Field label="Role" hint={ROLE_HINT[form.role]}>
            {(props) => (
              <Select
                {...props}
                value={form.role}
                onChange={(event) => set({ role: event.target.value as UserRole })}
              >
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABEL[role]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <TemporaryPasswordField value={form.password} onChange={(password) => set({ password })} />
        </div>
        {create.isError && <ErrorNotice error={create.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onDone(null)}>
            Cancel
          </Button>
          <Button type="submit" icon={Plus} loading={create.isPending}>
            Add user
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- members

function MembersTable({
  members,
  isAdmin,
  selfId,
  onNotice,
}: {
  members: Member[];
  isAdmin: boolean;
  selfId: string;
  onNotice: (notice: Notice) => void;
}) {
  const [managing, setManaging] = useState<string | null>(null);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500">
          <tr>
            <th className="px-4 py-2.5 font-medium">Person</th>
            <th className="px-4 py-2.5 font-medium">Role</th>
            <th className="px-4 py-2.5 font-medium">Status</th>
            <th className="px-4 py-2.5 font-medium whitespace-nowrap">Last sign-in</th>
            {isAdmin && (
              <th className="px-4 py-2.5 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {members.map((member) => {
            const self = member.id === selfId;
            const open = managing === member.id;
            return (
              <Fragment key={member.id}>
                <tr className={member.active ? undefined : 'bg-slate-50/60'}>
                  <td className="px-4 py-3">
                    <span
                      className={member.active ? 'font-medium text-slate-900' : 'font-medium text-slate-500'}
                    >
                      {member.name}
                    </span>
                    {self && (
                      <Badge tone="teal" className="ml-2">
                        You
                      </Badge>
                    )}
                    <span className="block text-xs text-slate-500">{member.email}</span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-slate-700">{ROLE_LABEL[member.role]}</td>
                  <td className="px-4 py-3">
                    <MemberStatus member={member} />
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-slate-500">
                    {member.lastLoginAt ? (
                      <time dateTime={member.lastLoginAt} title={formatDateTime(member.lastLoginAt)}>
                        {timeAgo(member.lastLoginAt)}
                      </time>
                    ) : (
                      'Never'
                    )}
                  </td>
                  {isAdmin && (
                    <td className="px-4 py-3 text-right">
                      {self ? (
                        <span className="text-xs text-slate-400">Manage yourself under Your account</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={UserCog}
                          aria-expanded={open}
                          aria-controls={open ? `manage-${member.id}` : undefined}
                          onClick={() => setManaging(open ? null : member.id)}
                        >
                          {open ? 'Close' : 'Manage'}
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
                {open && (
                  <tr id={`manage-${member.id}`}>
                    <td colSpan={5} className="bg-slate-50 px-4 py-5">
                      <ManageMember
                        member={member}
                        onNotice={(notice) => {
                          setManaging(null);
                          onNotice(notice);
                        }}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MemberStatus({ member }: { member: Member }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {member.active ? (
        <Badge tone="emerald">Active</Badge>
      ) : (
        <Badge tone="slate" icon={UserX}>
          Deactivated
        </Badge>
      )}
      {member.locked && (
        <Badge tone="rose" icon={Lock}>
          Locked
        </Badge>
      )}
      {member.mfaEnabled ? (
        <Badge tone="teal" icon={ShieldCheck}>
          2FA
        </Badge>
      ) : (
        <Badge tone="amber" icon={ShieldOff}>
          No 2FA
        </Badge>
      )}
      {member.mustChangePassword && <Badge tone="sky">Temporary password</Badge>}
    </span>
  );
}

/** Role, password reset and access for one teammate. The API enforces the same rules again. */
function ManageMember({ member, onNotice }: { member: Member; onNotice: (notice: Notice) => void }) {
  const queryClient = useQueryClient();
  const [role, setRole] = useState<UserRole>(member.role);
  const [password, setPassword] = useState(temporaryPassword);
  const [resetMfa, setResetMfa] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const update = useMutation({
    mutationFn: (patch: { role?: UserRole; active?: boolean }) =>
      api<Member>(`/v1/users/${member.id}`, { method: 'PATCH', body: patch }),
    onSuccess: async (updated, patch) => {
      await queryClient.invalidateQueries({ queryKey: TEAM_KEY });
      onNotice({
        text:
          patch.active === false
            ? `${updated.name} was deactivated and signed out everywhere. Their records stay on the ledger.`
            : patch.active === true
              ? `${updated.name} can sign in again.`
              : `${updated.name} is now ${ROLE_LABEL[updated.role].toLowerCase()}. It applies to their next request.`,
      });
    },
  });

  const reset = useMutation({
    mutationFn: () =>
      api<Member>(`/v1/users/${member.id}/reset-password`, {
        method: 'POST',
        body: { password, resetMfa: member.mfaEnabled && resetMfa },
      }),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: TEAM_KEY });
      onNotice({
        text: `${updated.name}'s password was reset${
          member.mfaEnabled && resetMfa ? ' and their two-factor sign-in removed' : ''
        }, and every session they had ended. Share the temporary password over a secure channel.`,
        password,
      });
    },
  });

  const error = update.error ?? reset.error;

  function saveRole(event: FormEvent) {
    event.preventDefault();
    reset.reset();
    update.mutate({ role });
  }

  function resetPassword(event: FormEvent) {
    event.preventDefault();
    update.reset();
    reset.mutate();
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-6 lg:grid-cols-3">
        <form onSubmit={saveRole} className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Role</h3>
          <Field label="Role" hint={ROLE_HINT[role]}>
            {(props) => (
              <Select {...props} value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
                {ROLES.map((value) => (
                  <option key={value} value={value}>
                    {ROLE_LABEL[value]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            loading={update.isPending && update.variables?.role !== undefined}
            disabled={role === member.role}
          >
            Save role
          </Button>
        </form>

        <form onSubmit={resetPassword} className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Reset password</h3>
          <TemporaryPasswordField value={password} onChange={setPassword} />
          {member.mfaEnabled && (
            <Checkbox
              label="Also remove their two-factor sign-in"
              hint="Only when they lost both their phone and their recovery codes."
              checked={resetMfa}
              onChange={(event) => setResetMfa(event.target.checked)}
            />
          )}
          <Button type="submit" variant="secondary" size="sm" icon={KeyRound} loading={reset.isPending}>
            Reset password
          </Button>
        </form>

        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Access</h3>
          {member.active ? (
            confirming ? (
              <>
                <p className="text-sm text-slate-600">
                  {member.name} is signed out at once and cannot sign in again until reactivated. Everything
                  they recorded stays.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    size="sm"
                    icon={UserX}
                    loading={update.isPending && update.variables?.active === false}
                    onClick={() => {
                      reset.reset();
                      update.mutate({ active: false });
                    }}
                  >
                    Deactivate {member.name}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-slate-600">
                  Leaving or changing jobs? Deactivate the account instead of sharing it.
                </p>
                <Button variant="secondary" size="sm" icon={UserX} onClick={() => setConfirming(true)}>
                  Deactivate
                </Button>
              </>
            )
          ) : (
            <>
              <p className="text-sm text-slate-600">This account cannot sign in.</p>
              <Button
                variant="secondary"
                size="sm"
                icon={UserCheck}
                loading={update.isPending && update.variables?.active === true}
                onClick={() => {
                  reset.reset();
                  update.mutate({ active: true });
                }}
              >
                Reactivate
              </Button>
            </>
          )}
        </div>
      </div>
      {error && <ErrorNotice error={error} />}
    </div>
  );
}

// ---------------------------------------------------------------- security log

const PAGE_SIZE = 25;

const ACTION_STYLE: Record<string, { label: string; tone: Tone }> = {
  login: { label: 'Signed in', tone: 'slate' },
  signed_out: { label: 'Signed out', tone: 'slate' },
  login_failed: { label: 'Sign-in failed', tone: 'amber' },
  account_locked: { label: 'Account locked', tone: 'rose' },
  password_changed: { label: 'Password changed', tone: 'slate' },
  sessions_revoked: { label: 'Other sessions ended', tone: 'slate' },
  mfa_enabled: { label: '2FA turned on', tone: 'teal' },
  mfa_disabled: { label: '2FA turned off', tone: 'amber' },
  recovery_codes_regenerated: { label: 'New recovery codes', tone: 'slate' },
  recovery_code_used: { label: 'Recovery code used', tone: 'amber' },
  user_created: { label: 'User added', tone: 'teal' },
  user_updated: { label: 'User changed', tone: 'sky' },
  password_reset: { label: 'Password reset', tone: 'amber' },
  password_reset_requested: { label: 'Password link requested', tone: 'slate' },
  password_reset_by_email: { label: 'Password reset by email', tone: 'amber' },
  api_key_created: { label: 'API key created', tone: 'teal' },
  api_key_revoked: { label: 'API key revoked', tone: 'slate' },
  webhook_created: { label: 'Webhook added', tone: 'teal' },
  webhook_updated: { label: 'Webhook changed', tone: 'sky' },
  webhook_deleted: { label: 'Webhook removed', tone: 'slate' },
  nfc_tags_paired: { label: 'Paired NFC tags', tone: 'teal' },
  nfc_keys_exported: { label: 'Downloaded NFC tag keys', tone: 'amber' },
};

function describe(entry: AuditEntry): string {
  const details = entry.details;
  const target = entry.target?.name;
  switch (entry.action) {
    case 'login_failed':
      return details.reason === 'code' ? 'Wrong authenticator or recovery code' : 'Wrong password';
    case 'account_locked':
      return `Too many failed attempts; locked for ${String(details.minutes ?? 15)} minutes`;
    case 'recovery_code_used':
      return `${String(details.remaining ?? '?')} recovery codes left`;
    case 'user_created':
      return `${target ?? 'A user'} as ${ROLE_LABEL[details.role as UserRole] ?? String(details.role)}${
        details.onboarding ? ' (organisation onboarding)' : ''
      }`;
    case 'user_updated': {
      const changes: string[] = [];
      if (typeof details.role === 'string')
        changes.push(`role → ${ROLE_LABEL[details.role as UserRole] ?? details.role}`);
      if (details.active === false) changes.push('deactivated');
      if (details.active === true) changes.push('reactivated');
      if (typeof details.name === 'string') changes.push(`renamed to ${details.name}`);
      return [target, changes.join(', ')].filter(Boolean).join(': ');
    }
    case 'password_reset':
      return `${target ?? 'A user'}${details.mfaReset ? ', two-factor sign-in removed' : ''}`;
    case 'nfc_tags_paired':
    case 'nfc_keys_exported':
      return `Lot ${String(details.lot)}: ${plural(Number(details.tags ?? 0), 'tag')}`;
    default: {
      const rest = Object.entries(details)
        .map(([key, value]) => `${humanize(key)}: ${String(value)}`)
        .join(', ');
      return [target, rest].filter(Boolean).join(' · ');
    }
  }
}

function SecurityLog() {
  const [page, setPage] = useState(0);
  // One extra row tells us whether an older page exists.
  const log = useQuery({
    queryKey: [...TEAM_KEY, 'audit', page],
    queryFn: () =>
      api<{ entries: AuditEntry[] }>(`/v1/audit${query({ limit: PAGE_SIZE + 1, offset: page * PAGE_SIZE })}`),
    placeholderData: keepPreviousData,
  });
  const entries = log.data?.entries.slice(0, PAGE_SIZE) ?? [];
  const hasOlder = (log.data?.entries.length ?? 0) > PAGE_SIZE;

  return (
    <Card
      padded={false}
      title="Security log"
      description="Sign-ins, second factors, password and team changes. Entries cannot be edited or deleted."
      className="mt-6"
      actions={
        (page > 0 || hasOlder) && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronLeft}
              disabled={page === 0 || log.isFetching}
              onClick={() => setPage((current) => current - 1)}
            >
              Newer
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!hasOlder || log.isFetching}
              onClick={() => setPage((current) => current + 1)}
            >
              Older <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        )
      }
    >
      {log.isPending ? (
        <Spinner className="py-16" />
      ) : log.isError ? (
        <ErrorNotice error={log.error} className="m-4" onRetry={() => void log.refetch()} />
      ) : entries.length === 0 ? (
        <EmptyState icon={ScrollText} title="Nothing logged yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">When</th>
                <th className="px-4 py-2.5 font-medium">Event</th>
                <th className="px-4 py-2.5 font-medium">By</th>
                <th className="px-4 py-2.5 font-medium">Details</th>
                <th className="px-4 py-2.5 font-medium">IP address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((entry) => {
                const style = ACTION_STYLE[entry.action] ?? { label: humanize(entry.action), tone: 'slate' };
                return (
                  <tr key={entry.id}>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-500">
                      <time dateTime={entry.at} title={formatDateTime(entry.at)}>
                        {timeAgo(entry.at)}
                      </time>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Badge tone={style.tone}>{style.label}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      {entry.user ? (
                        <>
                          <span className="text-slate-900">{entry.user.name}</span>
                          <span className="block text-xs text-slate-500">{entry.user.email}</span>
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{describe(entry) || '—'}</td>
                    <td className="px-4 py-3 font-mono text-xs whitespace-nowrap text-slate-500">
                      {entry.ip ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
