import { formatDuration } from '../api/client';
import type { UsageSummaryResponse } from '../api/types';
import { DailyScreenTimeChart, TopAppsBarChart } from '../components/UsageCharts';

export function UsagePage({
  usage,
  mode,
}: {
  usage: UsageSummaryResponse | null;
  mode: 'screen-time' | 'app-usage';
}) {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">
          {mode === 'screen-time' ? 'Daily Screen Time' : 'App Usage Statistics'}
        </h2>
        <p className="text-sm text-slate-500">
          Aggregated from Android UsageStatsManager via periodic WorkManager sync.
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        {usage ? (
          mode === 'screen-time' ? (
            <DailyScreenTimeChart series={usage.daily_series} />
          ) : (
            <TopAppsBarChart apps={usage.top_apps} />
          )
        ) : (
          <p className="text-sm text-slate-500">Loading usage summary...</p>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Application</th>
              <th className="px-4 py-3">Package</th>
              <th className="px-4 py-3">Total Time</th>
              <th className="px-4 py-3">Sessions</th>
              <th className="px-4 py-3">Longest Session</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!usage || usage.top_apps.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                  No app usage recorded in this window yet.
                </td>
              </tr>
            ) : (
              usage.top_apps.map((app) => (
                <tr key={app.package_name}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {app.app_name}
                    {app.has_unusually_long_session && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                        Long session
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500">{app.package_name}</td>
                  <td className="px-4 py-3">{formatDuration(app.total_duration_ms)}</td>
                  <td className="px-4 py-3">{app.session_count}</td>
                  <td className="px-4 py-3">{formatDuration(app.longest_session_ms)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
