import {
  Activity,
  BarChart3,
  Clock,
  HeartPulse,
  LayoutDashboard,
  LogOut,
  Package,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { NavSection } from '../api/types';
import { useAuth } from '../context/AuthContext';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'devices', label: 'Registered Devices', icon: Smartphone },
  { id: 'screen-time', label: 'Daily Screen Time', icon: Clock },
  { id: 'app-usage', label: 'App Usage Stats', icon: BarChart3 },
  { id: 'health', label: 'Device Health', icon: HeartPulse },
  { id: 'permissions', label: 'Permission Status', icon: ShieldCheck },
  { id: 'installed-apps', label: 'Installed Apps', icon: Package },
  { id: 'moderation', label: 'Content Detections', icon: Sparkles },
  { id: 'alerts', label: 'Safety Alerts', icon: ShieldAlert },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Layout({
  active,
  onSelect,
  unreadAlertsCount = 0,
  liveConnected = false,
  backendOffline = false,
  onRetryConnection,
  children,
}: {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  unreadAlertsCount?: number;
  liveConnected?: boolean;
  backendOffline?: boolean;
  onRetryConnection?: () => void;
  children: ReactNode;
}) {
  const { user, logout } = useAuth();

  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="hidden w-64 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-4">
          <Activity className="h-6 w-6 text-blue-700" />
          <div>
            <div className="text-sm font-bold text-slate-900">FamilyGuard</div>
            <div className="text-xs text-slate-500">
              Parent Safety Platform •{' '}
              <span
                className={
                  backendOffline
                    ? 'font-medium text-amber-600'
                    : liveConnected
                      ? 'text-emerald-600'
                      : 'text-slate-400'
                }
              >
                {backendOffline ? 'Offline' : liveConnected ? 'Live' : 'Connecting…'}
              </span>
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelect(item.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition ${
                  isActive
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.id === 'alerts' && unreadAlertsCount > 0 && (
                  <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white">
                    {unreadAlertsCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-100 p-4">
          <div className="mb-2 truncate text-xs font-medium text-slate-700">{user?.full_name ?? 'Parent'}</div>
          <button
            onClick={() => void logout()}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100"
          >
            <LogOut className="h-4 w-4" />
            Sign Out
          </button>
        </div>
      </aside>

      <main className="flex-1 overflow-x-hidden">
        <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4 lg:hidden">
          <span className="font-bold text-slate-900">FamilyGuard</span>
          <select
            value={active}
            onChange={(e) => onSelect(e.target.value as NavSection)}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          >
            {NAV_ITEMS.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        </header>
        <div className="mx-auto max-w-6xl p-6">
          {backendOffline && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <span>
                <strong>Backend server is offline.</strong> Your data is safely persisted on disk and
                your session is preserved. Waiting for the backend to start — reconnecting
                automatically…
              </span>
              {onRetryConnection && (
                <button
                  type="button"
                  onClick={onRetryConnection}
                  className="rounded-md bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-700"
                >
                  Retry Now
                </button>
              )}
            </div>
          )}
          {children}
        </div>
      </main>
    </div>
  );
}
