import { EMAIL_TOPIC_LABELS, EMAIL_TOPICS, type EmailTopic } from '@authentrace/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, LogOut, RefreshCw, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ChangePasswordForm } from '../../components/ChangePasswordForm';
import { ORG_STYLE, ROLE_LABEL } from '../../components/domain';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  CopyButton,
  cx,
  Detail,
  ErrorNotice,
  Field,
  Input,
  PageHeader,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth, useUser } from '../../lib/auth';
import { formatDateTime } from '../../lib/format';
import type { Meta, MfaSetup, SessionResponse, User } from '../../lib/types';

export default function Account() {
  const user = useUser();
  const OrgIcon = ORG_STYLE[user.organization.type].icon;
  return (
    <>
      <PageHeader
        title="Your account"
        description="Your profile, password, two-factor sign-in and active sessions."
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div className="min-w-0 space-y-6">
          <Card title="Profile">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Detail label="Name">{user.name}</Detail>
              <Detail label="Email">{user.email}</Detail>
              <Detail label="Organisation">
                <span className="inline-flex items-center gap-1.5">
                  <OrgIcon className="size-4 text-slate-400" aria-hidden />
                  {user.organization.name}
                </span>
              </Detail>
              <Detail label="Role">{ROLE_LABEL[user.role]}</Detail>
              <Detail label="Last sign-in">{formatDateTime(user.lastLoginAt)}</Detail>
            </dl>
          </Card>
          <Card title="Password" description="Changing it signs you out on every other device.">
            <ChangePasswordForm />
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          <TwoFactorCard />
          <EmailCard />
          <SessionsCard />
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- two-factor sign-in

type Step =
  | { kind: 'idle' }
  | { kind: 'password' }
  | { kind: 'scan'; setup: MfaSetup }
  | { kind: 'codes'; codes: string[] }
  | { kind: 'regenerate' }
  | { kind: 'disable' };

function TwoFactorCard() {
  const user = useUser();
  const { applySession } = useAuth();
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');

  const action = useMutation({
    mutationFn: async (current: Step): Promise<Step> => {
      switch (current.kind) {
        case 'password': {
          const setup = await api<MfaSetup>('/v1/auth/mfa/setup', { method: 'POST', body: { password } });
          return { kind: 'scan', setup };
        }
        case 'scan': {
          const result = await api<SessionResponse & { recoveryCodes: string[] }>('/v1/auth/mfa/enable', {
            method: 'POST',
            body: { code: code.trim() },
          });
          applySession(result);
          return { kind: 'codes', codes: result.recoveryCodes };
        }
        case 'regenerate': {
          const result = await api<{ recoveryCodes: string[] }>('/v1/auth/mfa/recovery-codes', {
            method: 'POST',
            body: { code: code.trim() },
          });
          return { kind: 'codes', codes: result.recoveryCodes };
        }
        case 'disable': {
          applySession(
            await api<SessionResponse>('/v1/auth/mfa/disable', {
              method: 'POST',
              body: { password, code: code.trim() },
            }),
          );
          return { kind: 'idle' };
        }
        default:
          return current;
      }
    },
    onSuccess: (next) => {
      setPassword('');
      setCode('');
      setStep(next);
    },
  });

  function goTo(next: Step) {
    setPassword('');
    setCode('');
    action.reset();
    setStep(next);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    action.mutate(step);
  }

  const status = user.mfaEnabled ? (
    <Badge tone="emerald" icon={ShieldCheck}>
      On
    </Badge>
  ) : (
    <Badge tone="amber" icon={ShieldOff}>
      Off
    </Badge>
  );

  let body: ReactNode;
  switch (step.kind) {
    case 'idle':
      body = user.mfaEnabled ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Signing in asks for a code from your authenticator app after your password. Keep your recovery
            codes somewhere safe: each one signs you in once if you lose your phone.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" icon={RefreshCw} onClick={() => goTo({ kind: 'regenerate' })}>
              New recovery codes
            </Button>
            <Button variant="secondary" icon={ShieldOff} onClick={() => goTo({ kind: 'disable' })}>
              Turn off
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Protect your organisation&apos;s signing rights with a second step at sign-in: a 6-digit code from
            an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password.
          </p>
          <Button icon={Smartphone} onClick={() => goTo({ kind: 'password' })}>
            Turn on two-factor sign-in
          </Button>
        </div>
      );
      break;
    case 'password':
      body = (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-slate-600">Confirm it is you to start.</p>
          <PasswordField value={password} onChange={setPassword} />
          <StepButtons
            pending={action.isPending}
            submitLabel="Continue"
            onCancel={() => goTo({ kind: 'idle' })}
          />
        </form>
      );
      break;
    case 'scan':
      body = (
        <form onSubmit={submit} className="space-y-4">
          <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-600">
            <li>Open your authenticator app and add an account.</li>
            <li>Scan this QR code, or type the key below.</li>
            <li>Enter the 6-digit code the app shows.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-4">
            <img
              src={`data:image/svg+xml;utf8,${encodeURIComponent(step.setup.qrSvg)}`}
              alt="QR code to add AuthenTrace to an authenticator app"
              className="size-40 rounded-lg bg-white p-1 ring-1 ring-slate-200"
            />
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Set-up key</p>
              <p className="mt-0.5 flex items-center gap-1">
                <code className="font-mono text-sm break-all text-slate-800">
                  {step.setup.secret.match(/.{1,4}/g)?.join(' ')}
                </code>
                <CopyButton value={step.setup.secret} label="Copy set-up key" />
              </p>
            </div>
          </div>
          <CodeField value={code} onChange={setCode} />
          <StepButtons
            pending={action.isPending}
            submitLabel="Turn on"
            onCancel={() => goTo({ kind: 'idle' })}
          />
        </form>
      );
      break;
    case 'codes':
      body = <RecoveryCodes codes={step.codes} onDone={() => goTo({ kind: 'idle' })} />;
      break;
    case 'regenerate':
      body = (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-slate-600">
            Your current recovery codes stop working and ten new ones replace them.
          </p>
          <CodeField value={code} onChange={setCode} allowRecovery />
          <StepButtons
            pending={action.isPending}
            submitLabel="Replace codes"
            onCancel={() => goTo({ kind: 'idle' })}
          />
        </form>
      );
      break;
    case 'disable':
      body = (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-slate-600">
            Without a second step, your password alone signs you in. Your other sessions end.
          </p>
          <PasswordField value={password} onChange={setPassword} />
          <CodeField value={code} onChange={setCode} allowRecovery />
          <StepButtons
            pending={action.isPending}
            submitLabel="Turn off"
            danger
            onCancel={() => goTo({ kind: 'idle' })}
          />
        </form>
      );
      break;
  }

  return (
    <Card title="Two-factor sign-in" actions={status}>
      {body}
      {action.isError && <ErrorNotice error={action.error} className="mt-4" />}
    </Card>
  );
}

function PasswordField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Password">
      {(props) => (
        <Input
          {...props}
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

function CodeField({
  value,
  onChange,
  allowRecovery = false,
}: {
  value: string;
  onChange: (value: string) => void;
  allowRecovery?: boolean;
}) {
  return (
    <Field
      label="Code from your authenticator app"
      hint={allowRecovery ? 'Or one of your recovery codes.' : undefined}
    >
      {(props) => (
        <Input
          {...props}
          required
          autoComplete="one-time-code"
          spellCheck={false}
          maxLength={20}
          placeholder="123456"
          className="max-w-48 font-mono tracking-widest"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

function StepButtons({
  pending,
  submitLabel,
  onCancel,
  danger = false,
}: {
  pending: boolean;
  submitLabel: string;
  onCancel: () => void;
  danger?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={pending}>
        {submitLabel}
      </Button>
      <Button variant="secondary" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const user = useUser();

  function download() {
    const text = [
      `AuthenTrace recovery codes for ${user.email}`,
      `Created ${new Date().toISOString()}`,
      'Each code signs you in once. Keep them somewhere safe.',
      '',
      ...codes,
      '',
    ].join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = Object.assign(document.createElement('a'), {
      href: url,
      download: 'authentrace-recovery-codes.txt',
    });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-4">
      <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
        Save these recovery codes now. They are shown only once, and each one signs you in a single time if
        you lose your phone.
      </p>
      <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-slate-800">
        {codes.map((value) => (
          <li key={value} className="rounded-md bg-slate-50 px-3 py-1.5 text-center ring-1 ring-slate-200">
            {value}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" icon={Download} onClick={download}>
          Download
        </Button>
        <span className="inline-flex items-center gap-1 text-sm text-slate-600">
          <CopyButton value={codes.join('\n')} label="Copy recovery codes" /> Copy
        </span>
        <Button className="ml-auto" onClick={onDone}>
          I saved them
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- sessions

function EmailCard() {
  const user = useUser();
  const queryClient = useQueryClient();
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<Meta>('/v1/meta'), staleTime: Infinity });
  const save = useMutation({
    mutationFn: (emailTopics: EmailTopic[]) =>
      api<User>('/v1/auth/me', { method: 'PATCH', body: { emailTopics } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });
  // What was just ticked, until the profile is read again.
  const chosen = save.isPending && save.variables ? save.variables : (user.emailTopics ?? []);

  return (
    <Card
      title="Email notifications"
      description={`Sent to ${user.email}, about what your organisation may see.`}
    >
      {meta.data && !meta.data.email ? (
        <p className="text-sm text-slate-600">
          This platform sends no email yet. The operator can set up a mail server; your choice below is kept.
        </p>
      ) : null}
      <div className={cx('space-y-3', meta.data && !meta.data.email && 'mt-4')}>
        {EMAIL_TOPICS.map((topic) => (
          <Checkbox
            key={topic}
            label={EMAIL_TOPIC_LABELS[topic].label}
            hint={EMAIL_TOPIC_LABELS[topic].description}
            checked={chosen.includes(topic)}
            disabled={save.isPending}
            onChange={(event) =>
              save.mutate(
                event.target.checked ? [...chosen, topic] : chosen.filter((other) => other !== topic),
              )
            }
          />
        ))}
      </div>
      {save.isError && <ErrorNotice error={save.error} className="mt-4" />}
    </Card>
  );
}

function SessionsCard() {
  const { applySession } = useAuth();
  const [done, setDone] = useState(false);
  const revoke = useMutation({
    mutationFn: () => api<SessionResponse>('/v1/auth/sessions/revoke', { method: 'POST' }),
    onSuccess: (session) => {
      applySession(session);
      setDone(true);
    },
  });
  return (
    <Card
      title="Sessions"
      description="Signed in on a shared or lost device? End every session except this one."
    >
      <Button variant="secondary" icon={LogOut} loading={revoke.isPending} onClick={() => revoke.mutate()}>
        Sign out everywhere else
      </Button>
      {done && (
        <p role="status" className="mt-3 text-sm text-emerald-700">
          Every other session has ended.
        </p>
      )}
      {revoke.isError && <ErrorNotice error={revoke.error} className="mt-4" />}
    </Card>
  );
}
