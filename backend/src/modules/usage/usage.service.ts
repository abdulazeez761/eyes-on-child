import type { IDeviceRepository, IUsageRepository } from '../../database/repositories.js';
import { ForbiddenError } from '../../utils/errors.js';

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export class UsageService {
  constructor(
    private readonly devicesRepo: IDeviceRepository,
    private readonly usageRepo: IUsageRepository,
  ) {}

  async getSummary(
    userId: string,
    query: { device_id?: string; profile_id?: string; date?: string; days: number },
  ) {
    const familyDevices = await this.devicesRepo.listDevicesByUser(userId);
    let targetDevices = familyDevices;

    if (query.device_id) {
      const match = familyDevices.find((d) => d.id === query.device_id);
      if (!match) {
        throw new ForbiddenError('Requested device is not accessible by this account.');
      }
      targetDevices = [match];
    } else if (query.profile_id) {
      targetDevices = familyDevices.filter((d) => d.childProfileId === query.profile_id);
    }

    const endDateStr = query.date ?? toIsoDate(new Date());
    const endDateObj = new Date(`${endDateStr}T00:00:00.000Z`);
    const startDateObj = new Date(endDateObj.getTime() - (query.days - 1) * 86_400_000);
    const startDateStr = toIsoDate(startDateObj);

    const rows = await this.usageRepo.queryUsage({
      deviceIds: targetDevices.map((d) => d.id),
      startDate: startDateStr,
      endDate: endDateStr,
      childProfileId: query.profile_id,
    });

    // Build daily series covering all requested days
    const dailyTotals = new Map<string, number>();
    for (let i = 0; i < query.days; i++) {
      const day = toIsoDate(new Date(startDateObj.getTime() + i * 86_400_000));
      dailyTotals.set(day, 0);
    }

    const appTotals = new Map<
      string,
      {
        package_name: string;
        app_name: string;
        total_duration_ms: number;
        session_count: number;
        longest_session_ms: number;
        has_unusually_long_session: boolean;
      }
    >();

    let todayScreenTimeMs = 0;
    let totalScreenTimeMs = 0;
    let unusuallyLongSessions = 0;

    for (const r of rows) {
      totalScreenTimeMs += r.totalDurationMs;
      dailyTotals.set(r.usageDate, (dailyTotals.get(r.usageDate) ?? 0) + r.totalDurationMs);
      if (r.usageDate === endDateStr) {
        todayScreenTimeMs += r.totalDurationMs;
      }
      if (r.isUnusuallyLong) {
        unusuallyLongSessions++;
      }

      const existing = appTotals.get(r.packageName);
      if (existing) {
        existing.total_duration_ms += r.totalDurationMs;
        existing.session_count += r.sessionCount;
        existing.longest_session_ms = Math.max(existing.longest_session_ms, r.longestSessionMs);
        existing.has_unusually_long_session =
          existing.has_unusually_long_session || r.isUnusuallyLong;
      } else {
        appTotals.set(r.packageName, {
          package_name: r.packageName,
          app_name: r.appName,
          total_duration_ms: r.totalDurationMs,
          session_count: r.sessionCount,
          longest_session_ms: r.longestSessionMs,
          has_unusually_long_session: r.isUnusuallyLong,
        });
      }
    }

    const topApps = [...appTotals.values()]
      .sort((a, b) => b.total_duration_ms - a.total_duration_ms)
      .slice(0, 20);

    return {
      range: {
        start_date: startDateStr,
        end_date: endDateStr,
        days: query.days,
      },
      totals: {
        today_duration_ms: todayScreenTimeMs,
        range_duration_ms: totalScreenTimeMs,
        unusually_long_count: unusuallyLongSessions,
        active_devices: targetDevices.filter((d) => d.status === 'ACTIVE').length,
        online_devices: targetDevices.filter(
          (d) => d.status === 'ACTIVE' && d.connectivityStatus === 'ONLINE',
        ).length,
      },
      daily_series: [...dailyTotals.entries()].map(([date, total_duration_ms]) => ({
        date,
        total_duration_ms,
      })),
      top_apps: topApps,
      entries: rows.map((r) => ({
        device_id: r.deviceId,
        child_profile_id: r.childProfileId,
        package_name: r.packageName,
        app_name: r.appName,
        usage_date: r.usageDate,
        total_duration_ms: r.totalDurationMs,
        session_count: r.sessionCount,
        longest_session_ms: r.longestSessionMs,
        is_unusually_long: r.isUnusuallyLong,
        timezone: r.timezone,
      })),
    };
  }
}
