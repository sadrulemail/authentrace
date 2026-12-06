import { LogOut, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { ChangePasswordForm } from '../components/ChangePasswordForm';
import { Logo } from '../components/Logo';
import { Button } from '../components/ui';
import { useAuth } from '../lib/auth';

/** The API refuses everything else until a temporary password is replaced; so does the portal. */
export function PasswordGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return user?.mustChangePassword ? <ForcedPasswordChange /> : children;
}

/** Shown instead of the portal until a user replaces the temporary password they were given. */
export default function ForcedPasswordChange() {
  const { user, logout } = useAuth();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md">
        <Logo className="text-xl" />
        <div className="mt-6 rounded-xl bg-white p-6 shadow-xs ring-1 ring-slate-200">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 size-5 shrink-0 text-teal-700" aria-hidden />
            <div>
              <h1 className="text-lg font-semibold text-slate-900">Choose your own password</h1>
              <p className="mt-1 text-sm text-slate-600">
                {user?.email} was set up with a temporary password. Replace it before you continue, so that
                only you know it.
              </p>
            </div>
          </div>
          <div className="mt-6">
            <ChangePasswordForm currentLabel="Temporary password" submitLabel="Save and continue" />
          </div>
        </div>
        <Button variant="ghost" icon={LogOut} className="mt-4" onClick={logout}>
          Sign out
        </Button>
      </div>
    </div>
  );
}
