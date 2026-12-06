import { useMutation } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { SessionResponse } from '../lib/types';
import { Button, ErrorNotice, Field, Input } from './ui';

export const PASSWORD_MIN_LENGTH = 10;

/** Current password, new password twice. On success the API ends other sessions and re-issues ours. */
export function ChangePasswordForm({
  currentLabel = 'Current password',
  submitLabel = 'Change password',
}: {
  currentLabel?: string;
  submitLabel?: string;
}) {
  const { applySession } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [done, setDone] = useState(false);
  const mismatch = repeat.length > 0 && next !== repeat;

  const change = useMutation({
    mutationFn: () =>
      api<SessionResponse>('/v1/auth/password', {
        method: 'POST',
        body: { currentPassword: current, newPassword: next },
      }),
    onSuccess: (session) => {
      applySession(session);
      setCurrent('');
      setNext('');
      setRepeat('');
      setDone(true);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (next !== repeat) return;
    setDone(false);
    change.mutate();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label={currentLabel}>
        {(props) => (
          <Input
            {...props}
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        )}
      </Field>
      <Field
        label="New password"
        hint={`At least ${PASSWORD_MIN_LENGTH} characters. A short sentence works well.`}
      >
        {(props) => (
          <Input
            {...props}
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={200}
            value={next}
            onChange={(event) => setNext(event.target.value)}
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
      {change.isError && <ErrorNotice error={change.error} />}
      {done && (
        <p role="status" className="text-sm text-emerald-700">
          Password changed. Your other sessions were signed out.
        </p>
      )}
      <Button type="submit" icon={KeyRound} loading={change.isPending} disabled={mismatch}>
        {submitLabel}
      </Button>
    </form>
  );
}
