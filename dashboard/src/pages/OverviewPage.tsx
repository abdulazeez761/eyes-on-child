import { formatDuration } from '../api/client';
import type { AlertItem, ContentDetectionItem, Device, UsageSummaryResponse } from '../api/types';
import { ConnectivityBadge, PermissionBadge } from '../components/StatusBadge';
import { DailyScreenTimeChart, TopAppsBarChart } from '../components/UsageCharts';

export function OverviewPage({
  usage,
  devices,
  alerts,
  detections,
  onOpenDetections,
}: {
  usage: UsageSummaryResponse | null;
  devices: Device[];
  alerts: AlertItem[];
  detections: ContentDetectionItem[];
  onOpenDetections: () => void;
}) {
  const activeDevices = devices.filter((d) => d.status === 'ACTIVE');

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Overview</h2>
        <p className="text-sm text-slate-500">Daily screen time, device health, and safety status across your family.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Today's Screen Time"
          value={usage ? formatDuration(usage.totals.today_duration_ms) : '0m'}
          sub={`${usage?.totals.unusually_long_count ?? 0} unusually long session(s)`}
        />
        <StatCard
          label="Active Devices"
          value={String(activeDevices.length)}
          sub={`${usage?.totals.online_devices ?? 0} online recently`}
        />
        <StatCard
          label="7-Day Total Usage"
          value={usage ? formatDuration(usage.totals.range_duration_ms) : '0m'}
          sub={usage ? `${usage.range.start_date} → ${usage.range.end_date}` : 'No data yet'}
        />
        <button
          type="button"
          onClick={onOpenDetections}
          className="rounded-xl border border-slate-200 bg-white p-5 text-left transition hover:border-blue-300 hover:bg-blue-50/30"
        >
          <div className="text-xs font-medium text-slate-500">Content Detections</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{detections.length}</div>
          <div className="mt-1 text-xs text-slate-400">
            {alerts.length} AI alert(s) • Click to inspect flagged items
          </div>
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-800">Daily Screen Time Trend (7 Days)</h3>
          {usage ? (
            <DailyScreenTimeChart series={usage.daily_series} />
          ) : (
            <p className="text-sm text-slate-400">No usage data yet.</p>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-800">Most-Used Applications</h3>
          {usage && usage.top_apps.length > 0 ? (
            <TopAppsBarChart apps={usage.top_apps} />
          ) : (
            <p className="py-20 text-center text-sm text-slate-400">
              Pair a child device and sync UsageStats to see top apps.
            </p>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">Device Health & Permissions</h3>
        {activeDevices.length === 0 ? (
          <p className="text-sm text-slate-500">No registered devices yet. Go to Registered Devices to pair one.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {activeDevices.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900">{d.device_name}</div>
                  <div className="text-xs text-slate-500">
                    Android {d.android_version} • App v{d.app_version} • Last heartbeat:{' '}
                    {d.last_heartbeat_at ? new Date(d.last_heartbeat_at).toLocaleString() : 'Never'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <PermissionBadge label="Usage" granted={d.permissions.usage_stats} />
                  <PermissionBadge label="Content" granted={d.permissions.accessibility} />
                  <PermissionBadge label="Capture" granted={d.permissions.media_projection} />
                  <PermissionBadge label="Notify" granted={d.permissions.notifications} />
                  <ConnectivityBadge status={d.connectivity_status} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-bold text-slate-900">{value}</div>
      <div className="mt-1 text-xs text-slate-400">{sub}</div>
    </div>
  );
}
