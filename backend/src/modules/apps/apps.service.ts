import type {
  IDeviceRepository,
  IEventRepository,
  IInstalledAppsRepository,
} from '../../database/repositories.js';
import { ForbiddenError } from '../../utils/errors.js';

export class AppsService {
  constructor(
    private readonly devicesRepo: IDeviceRepository,
    private readonly installedAppsRepo: IInstalledAppsRepository,
    private readonly eventsRepo: IEventRepository,
  ) {}

  async listInstalledApps(
    userId: string,
    params: { deviceId?: string; includeUninstalled: boolean },
  ) {
    const familyDevices = await this.devicesRepo.listDevicesByUser(userId);
    let targetIds = familyDevices.map((d) => d.id);
    if (params.deviceId) {
      if (!familyDevices.some((d) => d.id === params.deviceId)) {
        throw new ForbiddenError('Requested device is not accessible by this account.');
      }
      targetIds = [params.deviceId];
    }

    const deviceNames = new Map(familyDevices.map((d) => [d.id, d.deviceName]));
    const [apps, recentEvents] = await Promise.all([
      this.installedAppsRepo.listByDevices({
        deviceIds: targetIds,
        includeUninstalled: params.includeUninstalled,
      }),
      this.eventsRepo.listEventsByDevices({
        deviceIds: targetIds,
        eventTypes: ['APP_INSTALLED', 'APP_UNINSTALLED'],
        limit: 40,
      }),
    ]);

    return {
      apps: apps.map((a) => ({
        id: a.id,
        device_id: a.deviceId,
        device_name: deviceNames.get(a.deviceId) ?? 'Device',
        package_name: a.packageName,
        app_name: a.appName,
        version_name: a.versionName,
        version_code: a.versionCode,
        is_installed: a.isInstalled,
        installed_at: a.installedAt?.toISOString() ?? null,
        uninstalled_at: a.uninstalledAt?.toISOString() ?? null,
        updated_at: a.updatedAt.toISOString(),
      })),
      recent_changes: recentEvents
        .filter((e) => !e.payload.is_initial_inventory)
        .map((e) => ({
          event_id: e.eventId,
          device_id: e.deviceId,
          device_name: deviceNames.get(e.deviceId) ?? 'Device',
          event_type: e.eventType,
          package_name: e.sourcePackageName ?? String(e.payload.package_name ?? ''),
          app_name: e.sourceAppName ?? String(e.payload.app_name ?? ''),
          is_update: Boolean(e.payload.is_update),
          timestamp: e.eventTimestamp.toISOString(),
        })),
    };
  }
}
