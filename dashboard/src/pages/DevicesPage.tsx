import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { ChildProfile, Device } from '../api/types';
import { ConnectivityBadge, PermissionBadge } from '../components/StatusBadge';

export function DevicesPage({
  profiles,
  devices,
  onRefresh,
}: {
  profiles: ChildProfile[];
  devices: Device[];
  onRefresh: () => Promise<void>;
}) {
  const [profileName, setProfileName] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [pairingInfo, setPairingInfo] = useState<{ code: string; expiresAt: string; profileName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreateProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!profileName.trim()) return;
    setError(null);
    try {
      await api.createProfile({
        display_name: profileName.trim(),
        birth_year: birthYear ? Number(birthYear) : null,
      });
      setProfileName('');
      setBirthYear('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create profile.');
    }
  };

  const handleGenerateCode = async (profile: ChildProfile) => {
    setError(null);
    try {
      const res = await api.createPairingCode(profile.id);
      setPairingInfo({
        code: res.pairing_code,
        expiresAt: res.expires_at,
        profileName: profile.display_name,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate pairing code.');
    }
  };

  const handleRevoke = async (deviceId: string) => {
    setError(null);
    try {
      await api.revokeDevice(deviceId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke device.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Registered Devices & Child Profiles</h2>
        <p className="text-sm text-slate-500">Create a child profile, generate a single-use pairing code, and manage connected devices.</p>
      </div>

      {error && <div className="rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-700">{error}</div>}

      {pairingInfo && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-blue-700">
            Pairing Code for {pairingInfo.profileName}
          </div>
          <div className="mt-1 font-mono text-3xl font-bold tracking-widest text-blue-900">
            {pairingInfo.code}
          </div>
          <div className="mt-1 text-xs text-blue-700">
            Single-use • Expires at {new Date(pairingInfo.expiresAt).toLocaleTimeString()}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">Child Profiles</h3>
        <form onSubmit={handleCreateProfile} className="mb-4 flex flex-wrap gap-2">
          <input
            type="text"
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
            placeholder="Child name (e.g., Maya)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            required
          />
          <input
            type="number"
            value={birthYear}
            onChange={(e) => setBirthYear(e.target.value)}
            placeholder="Birth year (optional)"
            className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
          >
            Add Profile
          </button>
        </form>

        <div className="divide-y divide-slate-100">
          {profiles.length === 0 ? (
            <p className="py-2 text-sm text-slate-500">No child profiles yet.</p>
          ) : (
            profiles.map((p) => (
              <div key={p.id} className="flex items-center justify-between py-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900">{p.display_name}</div>
                  <div className="text-xs text-slate-500">
                    {p.birth_year ? `Born ${p.birth_year}` : 'Birth year not set'}
                  </div>
                </div>
                <button
                  onClick={() => void handleGenerateCode(p)}
                  className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                >
                  Generate Pairing Code
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h3 className="mb-3 text-sm font-semibold text-slate-800">Devices</h3>
        {devices.length === 0 ? (
          <p className="text-sm text-slate-500">No devices paired yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {devices.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    {d.device_name}{' '}
                    {d.status === 'REVOKED' && (
                      <span className="ml-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                        REVOKED
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">
                    Android {d.android_version} • App v{d.app_version} • Battery:{' '}
                    {d.battery_percent !== null ? `${d.battery_percent}%` : '—'} • Network:{' '}
                    {d.network_type ?? '—'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <PermissionBadge label="Usage" granted={d.permissions.usage_stats} />
                  <PermissionBadge label="Content" granted={d.permissions.accessibility} />
                  <PermissionBadge label="Capture" granted={d.permissions.media_projection} />
                  <ConnectivityBadge status={d.connectivity_status} />
                  {d.status === 'ACTIVE' && (
                    <button
                      onClick={() => void handleRevoke(d.id)}
                      className="rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
