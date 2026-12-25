import type { Device } from '../api/types';

export function ConnectivityBadge({ status }: { status: Device['connectivity_status'] }) {
  const styles: Record<Device['connectivity_status'], string> = {
    ONLINE: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    STALE_CONNECTIVITY: 'bg-amber-50 text-amber-700 ring-amber-200',
    OFFLINE_EXTENDED: 'bg-rose-50 text-rose-700 ring-rose-200',
    UNKNOWN: 'bg-slate-100 text-slate-600 ring-slate-200',
  };
  const labels: Record<Device['connectivity_status'], string> = {
    ONLINE: 'Online',
    STALE_CONNECTIVITY: 'Delayed',
    OFFLINE_EXTENDED: 'Offline',
    UNKNOWN: 'Unknown',
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${styles[status]}`}>
      {labels[status]}
    </span>
  );
}

export function PermissionBadge({ granted, label }: { granted?: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${
        granted ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
      }`}
    >
      {label}: {granted ? 'On' : 'Off'}
    </span>
  );
}
