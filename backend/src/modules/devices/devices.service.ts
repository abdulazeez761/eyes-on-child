import type { AppEnv } from '../../config/env.js';
import type { ICacheStore } from '../../database/redis.js';
import type {
  IAuthRepository,
  IDeviceRepository,
  IProfileRepository,
} from '../../database/repositories.js';
import type { DevicePermissionRecord, DeviceRecord } from '../../database/types.js';
import type { AuditService } from '../../services/audit.service.js';
import type { RealtimeEventHub } from '../../services/realtime.service.js';
import { generatePairingCode, sha256Hex } from '../../utils/crypto.js';
import { BadRequestError, NotFoundError } from '../../utils/errors.js';
import type { AuthService } from '../auth/auth.service.js';

function serializeDevice(d: DeviceRecord, perms: DevicePermissionRecord[] = []) {
  const permissionMap: Record<string, boolean> = {};
  for (const p of perms) {
    permissionMap[p.permissionName] = p.isGranted;
  }
  return {
    id: d.id,
    child_profile_id: d.childProfileId,
    device_name: d.deviceName,
    manufacturer: d.manufacturer,
    model: d.model,
    android_version: d.androidVersion,
    app_version: d.appVersion,
    status: d.status,
    connectivity_status: d.connectivityStatus,
    monitoring_active: d.monitoringActive,
    last_heartbeat_at: d.lastHeartbeatAt?.toISOString() ?? null,
    last_sync_at: d.lastSyncAt?.toISOString() ?? null,
    battery_percent: d.batteryPercent,
    is_charging: d.isCharging,
    network_type: d.networkType,
    permissions: permissionMap,
    revoked_at: d.revokedAt?.toISOString() ?? null,
    created_at: d.createdAt.toISOString(),
  };
}

export class DevicesService {
  constructor(
    private readonly devicesRepo: IDeviceRepository,
    private readonly profilesRepo: IProfileRepository,
    private readonly authRepo: IAuthRepository,
    private readonly authService: AuthService,
    private readonly cache: ICacheStore,
    private readonly auditService: AuditService,
    private readonly env: AppEnv,
    private readonly realtimeHub?: RealtimeEventHub,
  ) {}

  async createPairingCode(userId: string, childProfileId: string) {
    const profile = await this.profilesRepo.findProfileById(childProfileId, userId);
    if (!profile) {
      throw new NotFoundError('Child profile not found in your family account.');
    }

    const code = generatePairingCode(6);
    const expiresAt = new Date(Date.now() + this.env.PAIRING_CODE_TTL_MINUTES * 60_000);

    await this.devicesRepo.createPairingCode({
      codeHash: sha256Hex(code),
      userId,
      childProfileId,
      expiresAt,
    });

    await this.auditService.log({
      userId,
      actorType: 'PARENT',
      actorId: userId,
      action: 'DEVICE_PAIRING_CODE_CREATED',
      resourceType: 'CHILD_PROFILE',
      resourceId: childProfileId,
    });

    return {
      pairing_code: code,
      child_profile_id: childProfileId,
      expires_at: expiresAt.toISOString(),
    };
  }

  async pairDevice(input: {
    pairing_code: string;
    device_name: string;
    manufacturer?: string;
    model?: string;
    android_version: number;
    app_version: string;
  }) {
    const normalized = input.pairing_code.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const record = await this.devicesRepo.findPairingCodeByHash(sha256Hex(normalized));
    if (!record) {
      throw new BadRequestError('Invalid pairing code.', undefined, 'INVALID_PAIRING_CODE');
    }
    if (record.usedAt) {
      throw new BadRequestError('Pairing code has already been used.', undefined, 'PAIRING_CODE_USED');
    }
    if (record.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestError('Pairing code has expired.', undefined, 'PAIRING_CODE_EXPIRED');
    }

    const device = await this.devicesRepo.createDevice({
      userId: record.userId,
      childProfileId: record.childProfileId,
      deviceName: input.device_name,
      manufacturer: input.manufacturer ?? null,
      model: input.model ?? null,
      androidVersion: input.android_version,
      appVersion: input.app_version,
    });

    const consumed = await this.devicesRepo.markPairingCodeUsed(record.id, device.id);
    if (!consumed) {
      throw new BadRequestError('Pairing code is no longer valid.', undefined, 'PAIRING_CODE_INVALID');
    }

    await this.cache.set(`device:status:${device.id}`, 'ONLINE', this.env.HEARTBEAT_STALE_MINUTES * 60);

    const tokens = await this.authService.issueDeviceTokenPair(device);
    await this.auditService.log({
      userId: record.userId,
      actorType: 'DEVICE',
      actorId: device.id,
      action: 'DEVICE_PAIRED',
      resourceType: 'DEVICE',
      resourceId: device.id,
      details: { device_name: device.deviceName, android_version: device.androidVersion },
    });

    return {
      device: serializeDevice(device),
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
    };
  }

  async listDevices(userId: string) {
    const list = await this.devicesRepo.listDevicesByUser(userId);
    const enriched = await Promise.all(
      list.map(async (d) => {
        const perms = await this.devicesRepo.listPermissionsByDevice(d.id);
        return serializeDevice(d, perms);
      }),
    );
    return enriched;
  }

  async getDevice(userId: string, deviceId: string) {
    const device = await this.devicesRepo.findDeviceByIdForUser(deviceId, userId);
    if (!device) {
      throw new NotFoundError('Device not found.');
    }
    const perms = await this.devicesRepo.listPermissionsByDevice(device.id);
    return serializeDevice(device, perms);
  }

  async revokeDevice(userId: string, deviceId: string) {
    const revoked = await this.devicesRepo.revokeDevice(deviceId, userId);
    if (!revoked) {
      throw new NotFoundError('Device not found.');
    }
    await this.authRepo.revokeAllSubjectRefreshTokens('DEVICE', deviceId);
    await this.cache.del(`device:status:${deviceId}`);
    await this.auditService.log({
      userId,
      actorType: 'PARENT',
      actorId: userId,
      action: 'DEVICE_REVOKED',
      resourceType: 'DEVICE',
      resourceId: deviceId,
    });
    return serializeDevice(revoked);
  }

  async recordHeartbeat(
    deviceId: string,
    input: {
      app_version: string;
      android_version: number;
      battery_percent?: number | null;
      is_charging?: boolean | null;
      network_type?: string | null;
      last_sync_at?: string | null;
      monitoring_active: boolean;
      permissions: Record<string, boolean>;
    },
  ) {
    const now = new Date();
    const updated = await this.devicesRepo.updateHeartbeat({
      deviceId,
      appVersion: input.app_version,
      androidVersion: input.android_version,
      batteryPercent: input.battery_percent ?? null,
      isCharging: input.is_charging ?? null,
      networkType: input.network_type ?? null,
      lastSyncAt: input.last_sync_at ? new Date(input.last_sync_at) : null,
      monitoringActive: input.monitoring_active,
      heartbeatAt: now,
    });
    if (!updated) {
      throw new NotFoundError('Active device not found.');
    }

    for (const [permissionName, isGranted] of Object.entries(input.permissions)) {
      await this.devicesRepo.upsertPermission({
        deviceId,
        permissionName,
        isGranted,
        checkedAt: now,
      });
    }

    const ttlSeconds = this.env.HEARTBEAT_STALE_MINUTES * 60;
    await this.cache.set(`device:status:${deviceId}`, 'ONLINE', ttlSeconds);
    this.realtimeHub?.publishToUser(updated.userId, 'device_heartbeat', {
      device_id: deviceId,
      connectivity_status: 'ONLINE',
      battery_percent: updated.batteryPercent,
      received_at: now.toISOString(),
    });

    return {
      status: 'OK',
      device_id: deviceId,
      connectivity_status: 'ONLINE',
      received_at: now.toISOString(),
      next_heartbeat_interval_minutes: 30,
    };
  }
}
