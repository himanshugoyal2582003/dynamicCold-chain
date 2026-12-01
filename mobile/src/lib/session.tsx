import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, clearSession, MobileUser, readSession, storeSession } from './api';

type SessionContextValue = {
  token: string | null;
  user: MobileUser | null;
  loading: boolean;
  login: (email: string, password: string, role: MobileUser['role']) => Promise<void>;
  signup: (body: { name: string; email: string; password: string; role: 'admin' | 'owner'; adminCode?: string }) => Promise<void>;
  logout: () => Promise<void>;
};
const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<MobileUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const saved = await readSession();
        if (!saved) { if (active) setLoading(false); return; }
        const profile = await api<{ user: MobileUser }>('/api/auth/me', {}, saved.token);
        if (active) { setToken(saved.token); setUser(profile.user); }
      } catch { await clearSession(); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);

  const login = useCallback(async (email: string, password: string, role: MobileUser['role']) => {
    const result = await api<{ accessToken?: string; user: MobileUser }>('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: email.trim().toLowerCase(), password, role, client: 'mobile' }),
    });
    if (!result.accessToken || !result.user) throw new Error('The server did not return a mobile session. Update the backend and try again.');
    await storeSession(result.accessToken, result.user);
    setToken(result.accessToken); setUser(result.user);
  }, []);

  const signup = useCallback(async (body: { name: string; email: string; password: string; role: 'admin' | 'owner'; adminCode?: string }) => {
    await api('/api/auth/signup', { method: 'POST', body: JSON.stringify(body) });
  }, []);

  const logout = useCallback(async () => {
    if (token) { try { await api('/api/auth/logout', { method: 'POST' }, token); } catch { /* local sign-out must still work */ } }
    await clearSession(); setToken(null); setUser(null);
  }, [token]);

  const value = useMemo(() => ({ token, user, loading, login, signup, logout }), [token, user, loading, login, signup, logout]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
