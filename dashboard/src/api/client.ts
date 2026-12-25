import type {
  AlertItem,
  ChildProfile,
  ContentDetectionItem,
  Device,
  HealthStatusResponse,
  InstalledAppsResponse,
  PlatformSettingsResponse,
  UsageSummaryResponse,
  User,
} from './types';

export class BackendUnavailableError extends Error {
  readonly isNetworkError = true;
  constructor(message = 'Backend server is currently offline or unreachable.') {
    super(message);
    this.name = 'BackendUnavailableError';
  }
}

export type RefreshOutcome = 'refreshed' | 'unauthorized' | 'unavailable';
export type RestoreSessionOutcome = 'authenticated' | 'offline_with_session' | 'unauthenticated';

const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:4000/api/v1';

const ACCESS_KEY = 'fg_parent_access_token';
const REFRESH_KEY = 'fg_parent_refresh_token';
const USER_KEY = 'fg_parent_user';
const REMEMBER_KEY = 'fg_parent_remember_me';

let accessTokenMemory: string | null = null;
// Single-flight promise prevents concurrent /auth/refresh calls (e.g. React StrictMode or Promise.all)
// from replaying a rotated refresh token and tripping reuse detection.
let inFlightRefresh: Promise<RefreshOutcome> | null = null;
const sessionExpiredListeners = new Set<() => void>();

export function onSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired() {
  sessionExpiredListeners.forEach((fn) => fn());
}

function getActiveStorage(): Storage {
  if (localStorage.getItem(REFRESH_KEY) || localStorage.getItem(REMEMBER_KEY) === 'true') {
    return localStorage;
  }
  if (sessionStorage.getItem(REFRESH_KEY)) {
    return sessionStorage;
  }
  return localStorage;
}

export function setSession(
  accessToken: string,
  refreshToken: string,
  user: User,
  rememberMe = true,
) {
  accessTokenMemory = accessToken;
  const target = rememberMe ? localStorage : sessionStorage;
  const other = rememberMe ? sessionStorage : localStorage;
  other.removeItem(ACCESS_KEY);
  other.removeItem(REFRESH_KEY);
  other.removeItem(USER_KEY);

  if (rememberMe) {
    localStorage.setItem(REMEMBER_KEY, 'true');
  } else {
    localStorage.removeItem(REMEMBER_KEY);
  }
  target.setItem(ACCESS_KEY, accessToken);
  target.setItem(REFRESH_KEY, refreshToken);
  target.setItem(USER_KEY, JSON.stringify(user));
}

export function updateTokens(accessToken: string, refreshToken: string) {
  accessTokenMemory = accessToken;
  const storage = getActiveStorage();
  storage.setItem(ACCESS_KEY, accessToken);
  storage.setItem(REFRESH_KEY, refreshToken);
}

export function clearTokens() {
  accessTokenMemory = null;
  for (const s of [localStorage, sessionStorage]) {
    s.removeItem(ACCESS_KEY);
    s.removeItem(REFRESH_KEY);
    s.removeItem(USER_KEY);
  }
  localStorage.removeItem(REMEMBER_KEY);
}

export function getStoredRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY) ?? sessionStorage.getItem(REFRESH_KEY);
}

export function getStoredAccessToken(): string | null {
  return accessTokenMemory ?? localStorage.getItem(ACCESS_KEY) ?? sessionStorage.getItem(ACCESS_KEY);
}

export function getStoredUser(): User | null {
  const raw = localStorage.getItem(USER_KEY) ?? sessionStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

function isJwtStillValid(token: string, skewSeconds = 30): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64)) as { exp?: number };
    if (typeof payload.exp !== 'number') return false;
    return payload.exp * 1000 > Date.now() + skewSeconds * 1000;
  } catch {
    return false;
  }
}

async function tryRefresh(): Promise<RefreshOutcome> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }
  inFlightRefresh = (async (): Promise<RefreshOutcome> => {
    const refreshToken = getStoredRefreshToken();
    if (!refreshToken) return 'unauthorized';
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (res.status === 401 || res.status === 403) {
        clearTokens();
        notifySessionExpired();
        return 'unauthorized';
      }
      if (!res.ok) {
        // Transient 5xx during backend restart: preserve stored session tokens
        return 'unavailable';
      }
      const data = (await res.json()) as { access_token: string; refresh_token: string };
      updateTokens(data.access_token, data.refresh_token);
      return 'refreshed';
    } catch {
      // Backend is temporarily stopped or unreachable: never wipe the user's session
      return 'unavailable';
    } finally {
      inFlightRefresh = null;
    }
  })();
  return inFlightRefresh;
}

async function restoreSession(): Promise<RestoreSessionOutcome> {
  const existingAccess = getStoredAccessToken();
  if (existingAccess && isJwtStillValid(existingAccess)) {
    accessTokenMemory = existingAccess;
    return 'authenticated';
  }
  if (!getStoredRefreshToken()) {
    return 'unauthenticated';
  }
  const outcome = await tryRefresh();
  if (outcome === 'refreshed') return 'authenticated';
  if (outcome === 'unavailable' && getStoredUser()) return 'offline_with_session';
  return 'unauthenticated';
}

async function ensureFreshAccessToken(): Promise<string | null> {
  const token = getStoredAccessToken();
  if (token && isJwtStillValid(token)) {
    accessTokenMemory = token;
    return token;
  }
  if (getStoredRefreshToken()) {
    const outcome = await tryRefresh();
    if (outcome === 'refreshed') return getStoredAccessToken();
    if (outcome === 'unavailable') {
      throw new BackendUnavailableError();
    }
  }
  return null;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!path.startsWith('/auth/')) {
    const token = await ensureFreshAccessToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  } else {
    const token = getStoredAccessToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch {
    throw new BackendUnavailableError();
  }

  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new BackendUnavailableError(`Backend temporarily unavailable (${res.status}).`);
  }

  if (res.status === 401 && retry && !path.startsWith('/auth/')) {
    const refreshed = await tryRefresh();
    if (refreshed === 'refreshed') {
      return request<T>(path, init, false);
    }
    if (refreshed === 'unavailable') {
      throw new BackendUnavailableError();
    }
    clearTokens();
    notifySessionExpired();
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = json?.error?.message ?? `Request failed (${res.status})`;
    throw new Error(message);
  }
  return json as T;
}

export const api = {
  register(payload: { email: string; password: string; full_name: string }) {
    return request<{ user: User; access_token: string; refresh_token: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  login(payload: { email: string; password: string }) {
    return request<{ user: User; access_token: string; refresh_token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  logout(refreshToken: string) {
    return request<void>('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
  },
  listProfiles() {
    return request<{ profiles: ChildProfile[] }>('/profiles');
  },
  createProfile(payload: { display_name: string; birth_year?: number | null }) {
    return request<{ profile: ChildProfile }>('/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listDevices() {
    return request<{ devices: Device[] }>('/devices');
  },
  createPairingCode(childProfileId: string) {
    return request<{ pairing_code: string; expires_at: string; child_profile_id: string }>(
      '/devices/pairing-codes',
      {
        method: 'POST',
        body: JSON.stringify({ child_profile_id: childProfileId }),
      },
    );
  },
  revokeDevice(deviceId: string) {
    return request<{ device: Device }>(`/devices/${deviceId}/revoke`, { method: 'POST' });
  },
  getUsageSummary(params?: { days?: number; date?: string; device_id?: string }) {
    const qs = new URLSearchParams();
    if (params?.days) qs.set('days', String(params.days));
    if (params?.date) qs.set('date', params.date);
    if (params?.device_id) qs.set('device_id', params.device_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<UsageSummaryResponse>(`/usage/summary${suffix}`);
  },
  listAlerts(params?: { limit?: number; offset?: number }) {
    const qs = new URLSearchParams();
    qs.set('limit', String(params?.limit ?? 20));
    if (params?.offset) qs.set('offset', String(params.offset));
    return request<{
      alerts: AlertItem[];
      pagination?: { limit: number; offset: number; has_more: boolean };
    }>(`/alerts?${qs.toString()}`);
  },
  updateAlertStatus(alertId: string, status: 'ACKNOWLEDGED' | 'DISMISSED') {
    return request<{ alert: { id: string; status: string; acknowledged_at: string | null } }>(
      `/alerts/${encodeURIComponent(alertId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },
  getSettings() {
    return request<PlatformSettingsResponse>('/settings');
  },
  deleteAccount(password: string) {
    return request<void>('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    });
  },
  async checkHealth(): Promise<HealthStatusResponse | null> {
    try {
      const res = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
      if (!res.ok) return null;
      return (await res.json()) as HealthStatusResponse;
    } catch {
      return null;
    }
  },
  async createFreshStreamUrl(): Promise<string | null> {
    const token = await ensureFreshAccessToken().catch(() => null);
    if (!token) return null;
    return `${API_BASE}/stream?token=${encodeURIComponent(token)}`;
  },
  createStreamUrl(): string | null {
    const token = getStoredAccessToken();
    if (!token) return null;
    return `${API_BASE}/stream?token=${encodeURIComponent(token)}`;
  },
  listInstalledApps(params?: { device_id?: string; include_uninstalled?: boolean }) {
    const qs = new URLSearchParams();
    if (params?.device_id) qs.set('device_id', params.device_id);
    if (params?.include_uninstalled) qs.set('include_uninstalled', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<InstalledAppsResponse>(`/apps${suffix}`);
  },
  listContentDetections(params?: { device_id?: string; limit?: number; offset?: number }) {
    const qs = new URLSearchParams();
    if (params?.device_id) qs.set('device_id', params.device_id);
    qs.set('limit', String(params?.limit ?? 20));
    if (params?.offset) qs.set('offset', String(params.offset));
    return request<{
      detections: ContentDetectionItem[];
      pagination?: { limit: number; offset: number; has_more: boolean };
    }>(`/events/detections?${qs.toString()}`);
  },
  async fetchScreenshotObjectUrl(mediaRef: string): Promise<string> {
    const doFetch = async (token: string | null): Promise<Response> => {
      const headers = new Headers();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      return fetch(`${API_BASE}/media/screenshots/${encodeURIComponent(mediaRef)}`, { headers });
    };
    const token = await ensureFreshAccessToken();
    let res: Response;
    try {
      res = await doFetch(token);
    } catch {
      throw new BackendUnavailableError();
    }
    if (res.status === 401) {
      const refreshed = await tryRefresh();
      if (refreshed === 'refreshed') {
        res = await doFetch(getStoredAccessToken());
      } else if (refreshed === 'unavailable') {
        throw new BackendUnavailableError();
      }
    }
    if (res.status === 401) {
      clearTokens();
      notifySessionExpired();
      throw new Error('Session expired — please sign in again to view screenshots.');
    }
    if (!res.ok) {
      throw new Error(`Unable to load screenshot (${res.status})`);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
  restoreSession,
};

export function formatDuration(ms: number): string {
  const totalMinutes = Math.round(ms / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}
