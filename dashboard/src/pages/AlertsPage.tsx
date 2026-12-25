import { useState } from 'react';
import { api } from '../api/client';
import type { AlertItem } from '../api/types';
import { AuthorizedScreenshotViewer } from '../components/AuthorizedScreenshotViewer';

const RISK_STYLES: Record<string, string> = {
  CRITICAL: 'bg-rose-100 text-rose-800 border-rose-200',
  HIGH: 'bg-orange-100 text-orange-800 border-orange-200',
  MEDIUM: 'bg-amber-100 text-amber-800 border-amber-200',
  LOW: 'bg-slate-100 text-slate-700 border-slate-200',
};

export function AlertsPage({
  alerts,
  hasMore,
  isLoadingMore,
  onLoadMore,
  onRefresh,
  isRefreshing,
}: {
  alerts: AlertItem[];
  hasMore: boolean;
  isLoadingMore: boolean;
  onLoadMore: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleUpdate = async (alertId: string, status: 'ACKNOWLEDGED' | 'DISMISSED') => {
    setBusyId(alertId);
    setError(null);
    try {
      await api.updateAlertStatus(alertId, status);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update alert');
    } finally {
      setBusyId(null);
    }
  };

  const unreadCount = alerts.filter((a) => a.status === 'UNREAD').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Safety Alerts</h2>
          <p className="text-sm text-slate-500">
            Showing {alerts.length} newest alert(s) (sorted newest → oldest, loaded 20 at a time).
            AI outputs are safety indicators to guide supportive conversations — not clinical diagnoses.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <span className="rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-700">
              {unreadCount} Unread
            </span>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">{error}</div>
      )}

      {alerts.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm font-medium text-slate-700">No safety alerts right now.</p>
          <p className="mt-1 text-xs text-slate-500">
            When HIGH or CRITICAL safety signals are confirmed by Stage 1/2 moderation, they appear
            here in real time and trigger configured parent notifications.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {alerts.map((alert) => {
            const isUnread = alert.status === 'UNREAD';
            return (
              <div
                key={alert.id}
                className={`rounded-xl border bg-white p-5 ${
                  isUnread ? 'border-rose-300 shadow-sm' : 'border-slate-200 opacity-85'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                        RISK_STYLES[alert.risk_level] ?? RISK_STYLES.LOW
                      }`}
                    >
                      {alert.risk_level}
                    </span>
                    <span className="rounded-md bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">
                      {alert.category}
                    </span>
                    {alert.source_app && (
                      <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                        {alert.source_app.app_name}
                      </span>
                    )}
                    <span
                      className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                        isUnread
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {alert.status}
                    </span>
                  </div>
                  <span className="text-xs text-slate-400">
                    {alert.device_name ?? 'Device'} • {new Date(alert.created_at).toLocaleString()}
                  </span>
                </div>

                <h3 className="mt-3 text-base font-semibold text-slate-900">{alert.title}</h3>
                <p className="mt-1 text-sm text-slate-700">{alert.reason}</p>

                {alert.recommended_action && (
                  <p className="mt-2 rounded-lg bg-blue-50/70 px-3 py-2 text-xs text-blue-900">
                    <span className="font-semibold">Recommended action:</span>{' '}
                    {alert.recommended_action}
                  </p>
                )}

                {alert.text_excerpt && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-800">
                      Inspect flagged text context (authenticated view)
                    </summary>
                    <p className="mt-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
                      {alert.text_excerpt}
                    </p>
                  </details>
                )}

                {alert.screenshot_media_ref && (
                  <AuthorizedScreenshotViewer mediaRef={alert.screenshot_media_ref} />
                )}

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {(alert.notifications ?? []).map((n, idx) => (
                      <span
                        key={`${n.channel}-${idx}`}
                        className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
                      >
                        {n.channel}: {n.delivery_status}
                      </span>
                    ))}
                  </div>
                  {isUnread && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyId === alert.id}
                        onClick={() => void handleUpdate(alert.id, 'ACKNOWLEDGED')}
                        className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        Acknowledge
                      </button>
                      <button
                        type="button"
                        disabled={busyId === alert.id}
                        onClick={() => void handleUpdate(alert.id, 'DISMISSED')}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={isLoadingMore}
                className="rounded-lg border border-slate-300 bg-white px-5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {isLoadingMore ? 'Loading older alerts...' : 'Load 20 Older Alerts'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
