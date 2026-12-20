import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, KeyRound, MailCheck } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { PASSWORD_MIN_LENGTH } from '../components/ChangePasswordForm';
import { Logo } from '../components/Logo';
import { Button, ErrorNotice, Field, Input } from '../components/ui';
import { api } from '../lib/api';

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10">
      <main className="w-full max-w-md">
        <Logo className="text-xl" />
        <div className="mt-6 rounded-xl bg-white p-6 shadow-xs ring-1 ring-slate-200">
          <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
          {children}
        </div>
        <Link
          to="/login"
          className="mt-4 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="size-4" aria-hidden /> Back to sign-in
        </Link>
      </main>
    </div>
  );
}

/** Asks for a password link. The answer never says whether the address has an account. */
export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const request = useMutation({
    mutationFn: () => api('/v1/auth/password-reset', { method: 'POST', body: { email: email.trim() } }),
  });

  if (request.isSuccess) {
    return (
      <Panel title="Check your inbox">
        <div className="mt-3 flex items-start gap-3 text-sm text-slate-600" role="status">
          <MailCheck className="mt-0.5 size-5 shrink-0 text-teal-700" aria-hidden />
          <p>
            If {email.trim()} has an account, a link to choose a new password is on its way. It works once,
            for 30 minutes. Nothing after a few minutes? Look in the spam folder, or ask your
            organisation&apos;s administrator.
          </p>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="Forgot your password?">
      <p className="mt-1 text-sm text-slate-600">
        Enter the email address you sign in with. You will get a link to choose a new password.
      </p>
      <form
        className="mt-6 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          request.mutate();
        }}
      >
        <Field label="Email">
          {(props) => (
            <Input
              {...props}
              type="email"
              autoComplete="username"
              autoFocus
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
        </Field>
        {request.isError && <ErrorNotice error={request.error} />}
        <Button type="submit" className="w-full" loading={request.isPending} icon={MailCheck}>
          Email me a link
        </Button>
      </form>
    </Panel>
  );
}

/** Where the emailed link leads. The token is after the #, so it never reaches a server log. */
export function ResetPassword() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const mismatch = repeat.length > 0 && password !== repeat;

  // A second link opened in this tab only changes the part after the #. Once read, the token is
  // taken out of the address bar and the browser history.
  const linked = new URLSearchParams(location.hash.slice(1)).get('token');
  if (linked && linked !== token) setToken(linked);
  useEffect(() => {
    if (linked) void navigate(location.pathname, { replace: true });
  }, [linked, location.pathname, navigate]);

  const save = useMutation({
    mutationFn: () => api('/v1/auth/password-reset/confirm', { method: 'POST', body: { token, password } }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (password === repeat) save.mutate();
  }

  if (save.isSuccess) {
    return (
      <Panel title="Your password is changed">
        <p className="mt-1 text-sm text-slate-600" role="status">
          Every device was signed out. Sign in with the new password.
        </p>
      </Panel>
    );
  }
  if (!token) {
    return (
      <Panel title="This link is incomplete">
        <p className="mt-1 text-sm text-slate-600">
          Open the link from the email again, or{' '}
          <Link to="/forgot-password" className="text-teal-700 hover:underline">
            ask for a new one
          </Link>
          .
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Choose a new password">
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field
          label="New password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters. A short sentence works well.`}
        >
          {(props) => (
            <Input
              {...props}
              type="password"
              autoComplete="new-password"
              autoFocus
              required
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={200}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        <Field label="Repeat the new password" error={mismatch ? 'The two passwords differ.' : undefined}>
          {(props) => (
            <Input
              {...props}
              type="password"
              autoComplete="new-password"
              required
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
            />
          )}
        </Field>
        {save.isError && (
          <>
            <ErrorNotice error={save.error} />
            <Link to="/forgot-password" className="block text-sm text-teal-700 hover:underline">
              Ask for a new link
            </Link>
          </>
        )}
        <Button type="submit" className="w-full" icon={KeyRound} loading={save.isPending} disabled={mismatch}>
          Save password
        </Button>
      </form>
    </Panel>
  );
}
