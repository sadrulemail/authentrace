import type { OrgType } from '@authentrace/core';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, LogIn, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { ORG_STYLE } from '../components/domain';
import { Logo } from '../components/Logo';
import { Button, ErrorNotice, Field, Input } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Meta } from '../lib/types';

/** Accounts created by the demo seed (SEED_DEMO_DATA=true). Shown in development or when VITE_DEMO_ACCOUNTS=true. */
const DEMO_PASSWORD = 'Demo#2026';
const DEMO_ACCOUNTS: Array<{ email: string; organization: string; type: OrgType }> = [
  { email: 'qa@riverstone.test', organization: 'Riverstone Pharmaceuticals', type: 'manufacturer' },
  { email: 'ops@greenloom.test', organization: 'Greenloom Apparel (exporter)', type: 'manufacturer' },
  { email: 'ops@harvestvalley.test', organization: 'Harvest Valley Dairy', type: 'manufacturer' },
  { email: 'warehouse@deltapharma.test', organization: 'Delta Pharma Distribution', type: 'distributor' },
  { email: 'dispatch@swiftmove.test', organization: 'SwiftMove Logistics', type: 'logistics' },
  { email: 'store@citycare.test', organization: 'CityCare Pharmacy', type: 'retailer' },
  { email: 'inspector@ndra.test', organization: 'Drug Regulatory Authority', type: 'regulator' },
  { email: 'workshop@reloop.test', organization: 'ReLoop Repair & Recycling', type: 'service' },
  { email: 'admin@authentrace.test', organization: 'AuthenTrace Operations', type: 'platform' },
];
const SHOW_DEMO = import.meta.env.DEV || import.meta.env.VITE_DEMO_ACCOUNTS === 'true';

export default function Login() {
  const { user, login, completeMfa } = useAuth();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const next = search.get('next')?.startsWith('/app') ? search.get('next')! : '/app';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  /** Set once the password is accepted and the account asks for its second factor. */
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  // Without a mail server there is no password link to ask for.
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<Meta>('/v1/meta'), staleTime: Infinity });

  if (user) return <Navigate to={next} replace />;

  async function run(step: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await step();
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  function submitPassword(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const outcome = await login(email, password);
      if (outcome.status === 'mfa') {
        setPassword('');
        setChallenge(outcome.challenge);
      } else {
        navigate(next, { replace: true });
      }
    });
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    if (!challenge) return;
    void run(async () => {
      await completeMfa(challenge, code.trim());
      navigate(next, { replace: true });
    });
  }

  function startOver() {
    setChallenge(null);
    setCode('');
    setError(null);
  }

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <Link to="/" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900">
          <ArrowLeft className="size-4" aria-hidden /> Product verification
        </Link>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
          <Logo className="text-xl" />
          {challenge ? (
            <>
              <h1 className="mt-8 flex items-center gap-2 text-2xl font-semibold tracking-tight">
                <ShieldCheck className="size-6 text-teal-700" aria-hidden /> Two-factor sign-in
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Enter the 6-digit code from your authenticator app for {email}. Lost your phone? Enter one of
                your recovery codes instead.
              </p>
              <form onSubmit={submitCode} className="mt-8 space-y-4">
                <Field label="Code">
                  {(props) => (
                    <Input
                      {...props}
                      required
                      autoFocus
                      autoComplete="one-time-code"
                      inputMode="text"
                      spellCheck={false}
                      maxLength={20}
                      placeholder="123456"
                      className="font-mono tracking-widest"
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                    />
                  )}
                </Field>
                {error !== null && <ErrorNotice error={error} />}
                <Button type="submit" className="w-full" loading={pending} icon={ShieldCheck}>
                  Verify
                </Button>
                <button
                  type="button"
                  onClick={startOver}
                  className="w-full text-center text-sm text-slate-500 hover:text-slate-900"
                >
                  Use a different account
                </button>
              </form>
            </>
          ) : (
            <>
              <h1 className="mt-8 text-2xl font-semibold tracking-tight">Sign in to the partner portal</h1>
              <p className="mt-1 text-sm text-slate-600">
                For manufacturers, distributors, logistics providers, retailers and regulators.
              </p>
              <form onSubmit={submitPassword} className="mt-8 space-y-4">
                <Field label="Email">
                  {(props) => (
                    <Input
                      {...props}
                      type="email"
                      autoComplete="username"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  )}
                </Field>
                <Field label="Password">
                  {(props) => (
                    <Input
                      {...props}
                      type="password"
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  )}
                </Field>
                {error !== null && <ErrorNotice error={error} />}
                <Button type="submit" className="w-full" loading={pending} icon={LogIn}>
                  Sign in
                </Button>
                {meta.data?.email && (
                  <Link
                    to="/forgot-password"
                    className="block text-center text-sm text-slate-500 hover:text-slate-900"
                  >
                    Forgot your password?
                  </Link>
                )}
              </form>
            </>
          )}
        </div>
      </div>

      <div className="hidden bg-teal-900 px-12 py-10 text-white lg:flex lg:flex-col lg:justify-center">
        {SHOW_DEMO ? (
          <div className="mx-auto w-full max-w-md">
            <h2 className="text-lg font-semibold">Demo accounts</h2>
            <p className="mt-1 text-sm text-teal-100">
              Each partner sees its own slice of the supply chain. Password for all:{' '}
              <code className="font-mono">{DEMO_PASSWORD}</code>
            </p>
            <ul className="mt-6 space-y-2">
              {DEMO_ACCOUNTS.map((account) => {
                const Icon = ORG_STYLE[account.type].icon;
                return (
                  <li key={account.email}>
                    <button
                      type="button"
                      onClick={() => {
                        setEmail(account.email);
                        setPassword(DEMO_PASSWORD);
                      }}
                      className="flex w-full items-center gap-3 rounded-lg bg-white/5 px-3 py-2.5 text-left ring-1 ring-white/10 hover:bg-white/10"
                    >
                      <Icon className="size-4 shrink-0 text-teal-200" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{account.organization}</span>
                        <span className="block truncate text-xs text-teal-100/80">{account.email}</span>
                      </span>
                      <span className="text-xs text-teal-200">{ORG_STYLE[account.type].label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <div className="mx-auto max-w-md">
            <h2 className="text-2xl font-semibold">Every hand-over, signed and sealed.</h2>
            <p className="mt-3 text-teal-100">
              Record shipments, receipts and sales against serialised units. Each record is signed with your
              organisation&apos;s key and anchored on a blockchain.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
