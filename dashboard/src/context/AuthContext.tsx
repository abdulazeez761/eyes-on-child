import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  api,
  clearTokens,
  getStoredRefreshToken,
  getStoredUser,
  onSessionExpired,
  setSession,
} from '../api/client';
import type { User } from '../api/types';

interface AuthContextValue {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  initialBackendOffline: boolean;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<void>;
  register: (
    email: string,
    password: string,
    fullName: string,
    rememberMe?: boolean,
  ) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => getStoredUser());
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [initialBackendOffline, setInitialBackendOffline] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      if (getStoredRefreshToken()) {
        const outcome = await api.restoreSession();
        if (active && (outcome === 'authenticated' || outcome === 'offline_with_session')) {
          setIsAuthenticated(true);
          setUser(getStoredUser());
          setInitialBackendOffline(outcome === 'offline_with_session');
        }
      }
      if (active) setIsLoading(false);
    })();
    const unsubscribe = onSessionExpired(() => {
      if (active) {
        setUser(null);
        setIsAuthenticated(false);
        setInitialBackendOffline(false);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const login = async (email: string, password: string, rememberMe = true) => {
    const res = await api.login({ email, password });
    setSession(res.access_token, res.refresh_token, res.user, rememberMe);
    setUser(res.user);
    setInitialBackendOffline(false);
    setIsAuthenticated(true);
  };

  const register = async (
    email: string,
    password: string,
    fullName: string,
    rememberMe = true,
  ) => {
    const res = await api.register({ email, password, full_name: fullName });
    setSession(res.access_token, res.refresh_token, res.user, rememberMe);
    setUser(res.user);
    setInitialBackendOffline(false);
    setIsAuthenticated(true);
  };

  const logout = async () => {
    const rt = getStoredRefreshToken();
    if (rt) {
      await api.logout(rt).catch(() => undefined);
    }
    clearTokens();
    setUser(null);
    setInitialBackendOffline(false);
    setIsAuthenticated(false);
  };

  return (
    <AuthContext.Provider
      value={{ user, isAuthenticated, isLoading, initialBackendOffline, login, register, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
