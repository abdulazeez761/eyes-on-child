import { useEffect, useState } from 'react';
import { api, clearTokens } from '../api/client';
import type { PlatformSettingsResponse } from '../api/types';
import { useAuth } from '../context/AuthContext';

export function SettingsPage() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<PlatformSettingsResponse | null>(null);
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api
      .getSettings()
      .then(setSettings)
      .catch(() => undefined);
  }, []);

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteAccount(password);
      clearTokens();
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account deletion failed.');
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Settings & Privacy Controls</h2>
        <p className="text-sm text-slate-500">
          AI moderation configuration, parent notification channels, automated data retention, and
          account deletion.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">AI Moderation Pipeline</h3>
          {settings ? (
            <dl className="mt-3 space-y-2 text-sm">
              {settings.storage && (
                <div className="flex justify-between">
                  <dt className="text-slate-500">Database Storage</dt>
                  <dd
                    className={`font-mono text-xs font-semibold ${
                      settings.storage.persistent ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {settings.storage.driver} (
                    {settings.storage.persistent ? 'Persistent' : 'Ephemeral'})
                  </dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-slate-500">Stage 1 Fast Classifier</dt>
                <dd className="font-mono text-xs text-slate-800">
                  {settings.moderation.stage1_classifier}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Stage 2 Contextual Provider</dt>
                <dd className="font-mono text-xs text-slate-800">
                  {settings.moderation.stage2_provider}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Stage 2 Model</dt>
                <dd className="font-mono text-xs text-slate-800">
                  {settings.moderation.stage2_model}
                </dd>
              </div>
              {settings.moderation.visual_provider && (
                <div className="flex justify-between">
                  <dt className="text-slate-500">Visual VLM Provider</dt>
                  <dd className="font-mono text-xs text-slate-800">
                    {settings.moderation.visual_provider} ({settings.moderation.visual_model})
                  </dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="mt-2 text-xs text-slate-400">Loading settings...</p>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Parent Notification Channels</h3>
          {settings ? (
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">Firebase Cloud Messaging (Primary)</dt>
                <dd
                  className={`text-xs font-semibold ${
                    settings.notifications.fcm_configured ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  {settings.notifications.fcm_configured ? 'Configured' : 'Not configured (.env)'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Telegram Bot (Optional MVP Testing)</dt>
                <dd
                  className={`text-xs font-semibold ${
                    settings.notifications.telegram_mvp_configured
                      ? 'text-emerald-700'
                      : 'text-slate-500'
                  }`}
                >
                  {settings.notifications.telegram_mvp_configured
                    ? 'Configured'
                    : 'Not configured (.env)'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Dashboard Real-Time Stream (SSE)</dt>
                <dd className="text-xs font-semibold text-emerald-700">Active</dd>
              </div>
            </dl>
          ) : (
            <p className="mt-2 text-xs text-slate-400">Loading channels...</p>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="text-sm font-semibold text-slate-900">Data Retention Policy</h3>
        {settings && (
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <div className="rounded-lg bg-slate-50 p-3">
              <div className="text-xs text-slate-500">Sensitive Content Events</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {settings.retention.sensitive_event_days} days
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <div className="text-xs text-slate-500">Authorized Screenshots (AES-256)</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {settings.retention.screenshot_days} days
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <div className="text-xs text-slate-500">App Usage & Lifecycle Telemetry</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {settings.retention.telemetry_days} days
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-5">
        <h3 className="text-sm font-semibold text-rose-900">Delete Family Account</h3>
        <p className="mt-1 text-xs text-rose-700">
          Permanently deletes your account ({user?.email}), all child profiles, paired devices,
          usage history, detections, alerts, and refresh tokens. This action cannot be undone.
        </p>
        <form onSubmit={(e) => void handleDeleteAccount(e)} className="mt-4 flex flex-wrap gap-3">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Confirm password to delete account"
            required
            className="w-72 rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={deleting || !password}
            className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {deleting ? 'Deleting...' : 'Delete Account Permanently'}
          </button>
        </form>
        {error && <p className="mt-2 text-xs text-rose-700">{error}</p>}
      </div>
    </div>
  );
}
