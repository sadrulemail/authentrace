import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { api, setAuthToken, setUnauthorizedHandler } from './api';
import type { LoginResponse, SessionResponse, User } from './types';

interface Session {
  token: string;
  user: User;
  expiresAt: number;
}

/** The first sign-in step either signs in or asks for the second factor. */
export type LoginOutcome = { status: 'signed-in'; user: User } | { status: 'mfa'; challenge: string };

interface Auth {
  user: User | null;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  completeMfa: (challenge: string, code: string) => Promise<User>;
  /** Adopts a token the API re-issued (after a password change, 2FA change, or "sign out elsewhere"). */
  applySession: (response: SessionResponse) => void;
  /** Signs out on the user's request: the next sign-in starts at the portal home. */
  logout: () => void;
  /** True after `logout`, until the next sign-in; an expired session keeps the page to return to. */
  signedOut: boolean;
}

/** Browsers keep timer delays in 32 bits (about 25 days): a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const STORAGE_KEY = 'authentrace.session';
const AuthContext = createContext<Auth | null>(null);

function tokenExpiry(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: number;
    };
    return payload.exp ? payload.exp * 1000 : Date.now() + 3_600_000;
  } catch {
    return 0;
  }
}

function loadSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Session | null;
    if (session && session.expiresAt > Date.now() + 30_000) return session;
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore unreadable storage
  }
  return null;
}

function store(session: Session) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // private mode: the session lasts for this tab only
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(() => {
    const restored = loadSession();
    setAuthToken(restored?.token ?? null);
    return restored;
  });

  const [signedOut, setSignedOut] = useState(false);

  // Both state updates land in the same render, so RequireAuth sees why the session ended.
  const endSession = useCallback(
    (deliberate: boolean) => {
      localStorage.removeItem(STORAGE_KEY);
      setAuthToken(null);
      setSignedOut(deliberate);
      setSession(null);
      queryClient.clear();
    },
    [queryClient],
  );
  const logout = useCallback(() => {
    // Ends the token on the server as well. The request is sent with the current token before it
    // is cleared below; signing out here does not wait for it, or depend on it succeeding.
    void api('/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
    endSession(true);
  }, [endSession]);
  const expire = useCallback(() => endSession(false), [endSession]);

  useEffect(() => {
    setUnauthorizedHandler(expire);
    return () => setUnauthorizedHandler(null);
  }, [expire]);

  // Sign out when the token expires while the tab is open.
  useEffect(() => {
    if (!session) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      const left = session.expiresAt - Date.now();
      timer = left > MAX_TIMER_MS ? setTimeout(wait, MAX_TIMER_MS) : setTimeout(expire, Math.max(left, 0));
    };
    wait();
    return () => clearTimeout(timer);
  }, [session, expire]);

  const applySession = useCallback((response: SessionResponse) => {
    const next: Session = {
      token: response.token,
      user: response.user,
      expiresAt: tokenExpiry(response.token),
    };
    store(next);
    setAuthToken(next.token);
    setSignedOut(false);
    setSession(next);
  }, []);

  // The stored user can go stale (an administrator changed the role, 2FA was switched on
  // elsewhere): refresh it when the portal loads and when the window regains focus, and keep
  // the stored copy current so a reload starts from the fresh profile.
  const me = useQuery({
    queryKey: ['me', session?.token],
    queryFn: async () => {
      const fresh = await api<User>('/v1/auth/me');
      // Only if no newer token was stored while this request was in flight.
      const stored = loadSession();
      if (stored && stored.token === session?.token) store({ ...stored, user: fresh });
      return fresh;
    },
    enabled: session !== null,
    staleTime: 60_000,
  });
  const user = session ? (me.data ?? session.user) : null;

  const login = useCallback(
    async (email: string, password: string): Promise<LoginOutcome> => {
      const response = await api<LoginResponse>('/v1/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      if (response.mfaRequired) return { status: 'mfa', challenge: response.challenge };
      applySession(response);
      return { status: 'signed-in', user: response.user };
    },
    [applySession],
  );

  const completeMfa = useCallback(
    async (challenge: string, code: string) => {
      const response = await api<SessionResponse>('/v1/auth/login/mfa', {
        method: 'POST',
        body: { challenge, code },
      });
      applySession(response);
      return response.user;
    },
    [applySession],
  );

  const value = useMemo<Auth>(
    () => ({ user, login, completeMfa, applySession, logout, signedOut }),
    [user, login, completeMfa, applySession, logout, signedOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

/** The signed-in user; only call below <RequireAuth>. */
export function useUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('No signed-in user');
  return user;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, signedOut } = useAuth();
  const location = useLocation();
  if (!user) {
    if (signedOut) return <Navigate to="/login" replace />;
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  }
  return children;
}
