import type { AppEnv } from '../config/env.js';
import type { ICacheStore } from '../database/redis.js';
import type { IDeviceRepository } from '../database/repositories.js';
import type { ConnectivityStatus } from '../database/types.js';

export interface HeartbeatEvaluationResult {
  deviceId: string;
  previousStatus: ConnectivityStatus;
  newStatus: ConnectivityStatus;
  minutesSinceHeartbeat: number | null;
  note: string;
}

/**
 * Periodically inspects active devices and classifies connectivity conservatively.
 * Never claims missing heartbeats prove tampering or uninstallation.
 */
export class HeartbeatWorker {
  constructor(
    private readonly devicesRepo: IDeviceRepository,
    private readonly cache: ICacheStore,
    private readonly env: AppEnv,
  ) {}

  async evaluateAll(now = new Date()): Promise<HeartbeatEvaluationResult[]> {
    const activeDevices = await this.devicesRepo.listActiveDevices();
    const results: HeartbeatEvaluationResult[] = [];

    for (const device of activeDevices) {
      const cacheHit = await this.cache.get(`device:status:${device.id}`);
      const lastHb = device.lastHeartbeatAt;
      let newStatus: ConnectivityStatus = 'UNKNOWN';
      let minutesSince: number | null = null;
      let note = 'No heartbeat received yet.';

      if (lastHb) {
        minutesSince = Math.max(0, (now.getTime() - lastHb.getTime()) / 60_000);
        if (cacheHit === 'ONLINE' || minutesSince < this.env.HEARTBEAT_STALE_MINUTES) {
          newStatus = 'ONLINE';
          note = 'Device recently checked in.';
        } else if (minutesSince < this.env.HEARTBEAT_OFFLINE_MINUTES) {
          newStatus = 'STALE_CONNECTIVITY';
          note = 'Delayed heartbeat (possible Doze Mode, weak signal, or paused app).';
        } else {
          newStatus = 'OFFLINE_EXTENDED';
          note =
            'Extended silence (device powered off, no internet, permissions revoked, or app removed). Does not confirm tampering.';
        }
      }

      if (newStatus !== device.connectivityStatus) {
        await this.devicesRepo.updateConnectivityStatus(device.id, newStatus);
      }

      results.push({
        deviceId: device.id,
        previousStatus: device.connectivityStatus,
        newStatus,
        minutesSinceHeartbeat: minutesSince,
        note,
      });
    }

    return results;
  }
}
