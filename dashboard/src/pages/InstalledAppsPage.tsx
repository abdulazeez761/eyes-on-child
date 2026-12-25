import { useState } from 'react';
import type { InstalledAppsResponse } from '../api/types';

export function InstalledAppsPage({
  data,
  includeUninstalled,
  onToggleIncludeUninstalled,
}: {
  data: InstalledAppsResponse | null;
  includeUninstalled: boolean;
  onToggleIncludeUninstalled: (next: boolean) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const apps = (data?.apps ?? []).filter(
    (a) =>
      !query ||
      a.app_name.toLowerCase().includes(query) ||
      a.package_name.toLowerCase().includes(query) ||
      a.device_name.toLowerCase().includes(query),
  );
  const changes = data?.recent_changes ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Installed Applications</h2>
          <p className="text-sm text-slate-500">
            Live app inventory and install/update/uninstall activity from child devices (Phase 2).
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={includeUninstalled}
            onChange={(e) => onToggleIncludeUninstalled(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          Show uninstalled apps
        </label>
      </div>

      {changes.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-800">Recent App Lifecycle Events</h3>
          <div className="divide-y divide-slate-100">
            {changes.slice(0, 10).map((c) => {
              const badge =
                c.event_type === 'APP_UNINSTALLED'
                  ? { label: 'Uninstalled', cls: 'bg-rose-50 text-rose-700' }
                  : c.is_update
                    ? { label: 'Updated', cls: 'bg-blue-50 text-blue-700' }
                    : { label: 'Installed', cls: 'bg-emerald-50 text-emerald-700' };
              return (
                <div key={c.event_id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div>
                    <span className="font-medium text-slate-900">{c.app_name}</span>{' '}
                    <span className="font-mono text-xs text-slate-400">({c.package_name})</span>
                    <span className="ml-2 text-xs text-slate-500">• {c.device_name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                    <span className="text-xs text-slate-400">
                      {new Date(c.timestamp).toLocaleString()}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 p-4">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by app name, package, or device..."
            className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
          />
          <span className="text-xs font-medium text-slate-500">{apps.length} app(s)</span>
        </div>

        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Application</th>
              <th className="px-4 py-3">Device</th>
              <th className="px-4 py-3">Version</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Last Change</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {apps.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                  No installed applications synced yet. Tap Sync Now on the child device.
                </td>
              </tr>
            ) : (
              apps.map((app) => (
                <tr key={app.id}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{app.app_name}</div>
                    <div className="font-mono text-xs text-slate-400">{app.package_name}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{app.device_name}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {app.version_name ?? '—'}
                    {app.version_code !== null ? ` (${app.version_code})` : ''}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                        app.is_installed
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {app.is_installed ? 'Installed' : 'Removed'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {new Date(app.uninstalled_at ?? app.installed_at ?? app.updated_at).toLocaleString()}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
