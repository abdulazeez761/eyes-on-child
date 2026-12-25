import fs from 'node:fs';
import path from 'node:path';
import { generateUuid } from '../../utils/crypto.js';
import type { RepositoryBundle } from '../repositories.js';
import type {
  AlertRecord,
  AppUsageRecord,
  AuditLogRecord,
  ChildProfileRecord,
  DevicePermissionRecord,
  DeviceRecord,
  EventRecord,
  InstalledAppRecord,
  ModerationResultRecord,
  NotificationLogRecord,
  PairingCodeRecord,
  RefreshTokenRecord,
  UserRecord,
} from '../types.js';

export interface MemoryRepositoryOptions {
  persistPath?: string;
}

const DATE_KEYS = new Set([
  'createdAt',
  'updatedAt',
  'lastHeartbeatAt',
  'lastSyncAt',
  'revokedAt',
  'checkedAt',
  'installedAt',
  'uninstalledAt',
  'eventTimestamp',
  'receivedAt',
  'sentAt',
  'acknowledgedAt',
  'expiresAt',
  'usedAt',
]);

function reviveRecordDates<T extends Record<string, unknown>>(obj: T): T {
  const copy = { ...obj } as Record<string, unknown>;
  for (const key of Object.keys(copy)) {
    const val = copy[key];
    if (DATE_KEYS.has(key) && typeof val === 'string') {
      const parsed = new Date(val);
      if (!Number.isNaN(parsed.getTime())) {
        copy[key] = parsed;
      }
    }
  }
  return copy as T;
}

interface PersistedMemorySnapshot {
  version: 1;
  users: [string, UserRecord][];
  profiles: [string, ChildProfileRecord][];
  devices: [string, DeviceRecord][];
  permissions: [string, DevicePermissionRecord][];
  appUsage: [string, AppUsageRecord][];
  installedApps: [string, InstalledAppRecord][];
  eventsByEventId: [string, EventRecord][];
  moderationResults: ModerationResultRecord[];
  alerts: AlertRecord[];
  notificationLogs: NotificationLogRecord[];
  pushTokens: [string, { userId: string; token: string; platform: string }][];
  refreshTokens: [string, RefreshTokenRecord][];
  pairingCodes: [string, PairingCodeRecord][];
  auditLogs: AuditLogRecord[];
}

/**
 * Interface-identical in-memory repository used for automated tests
 * and zero-dependency local development (STORAGE_DRIVER=memory).
 * When `options.persistPath` is provided, state is persisted atomically to disk
 * so paired devices, credentials, alerts, and events survive backend restarts.
 */
export function createMemoryRepositories(options?: MemoryRepositoryOptions): RepositoryBundle {
  const persistPath = options?.persistPath;
  const users = new Map<string, UserRecord>();
  const profiles = new Map<string, ChildProfileRecord>();
  const devices = new Map<string, DeviceRecord>();
  const permissions = new Map<string, DevicePermissionRecord>(); // key: `${deviceId}:${permissionName}`
  const appUsage = new Map<string, AppUsageRecord>(); // key: `${deviceId}:${pkg}:${date}`
  const installedApps = new Map<string, InstalledAppRecord>(); // key: `${deviceId}:${pkg}`
  const eventsByEventId = new Map<string, EventRecord>();
  const moderationResults: ModerationResultRecord[] = [];
  const alerts: AlertRecord[] = [];
  const notificationLogs: NotificationLogRecord[] = [];
  const pushTokens = new Map<string, { userId: string; token: string; platform: string }>();
  const refreshTokens = new Map<string, RefreshTokenRecord>();
  const pairingCodes = new Map<string, PairingCodeRecord>();
  const auditLogs: AuditLogRecord[] = [];

  const loadSnapshotFile = (filePath: string): Partial<PersistedMemorySnapshot> | null => {
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedMemorySnapshot>;
    } catch {
      return null;
    }
  };

  if (persistPath) {
    const snap = loadSnapshotFile(persistPath) ?? loadSnapshotFile(`${persistPath}.bak`);
    if (snap) {
      snap.users?.forEach(([k, v]) => users.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as UserRecord));
      snap.profiles?.forEach(([k, v]) => profiles.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as ChildProfileRecord));
      snap.devices?.forEach(([k, v]) => devices.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as DeviceRecord));
      snap.permissions?.forEach(([k, v]) => permissions.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as DevicePermissionRecord));
      snap.appUsage?.forEach(([k, v]) => appUsage.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as AppUsageRecord));
      snap.installedApps?.forEach(([k, v]) => installedApps.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as InstalledAppRecord));
      snap.eventsByEventId?.forEach(([k, v]) => eventsByEventId.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as EventRecord));
      snap.moderationResults?.forEach((v) => moderationResults.push(reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as ModerationResultRecord));
      snap.alerts?.forEach((v) => alerts.push(reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as AlertRecord));
      snap.notificationLogs?.forEach((v) => notificationLogs.push(reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as NotificationLogRecord));
      snap.pushTokens?.forEach(([k, v]) => pushTokens.set(k, v));
      snap.refreshTokens?.forEach(([k, v]) => refreshTokens.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as RefreshTokenRecord));
      snap.pairingCodes?.forEach(([k, v]) => pairingCodes.set(k, reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as PairingCodeRecord));
      snap.auditLogs?.forEach((v) => auditLogs.push(reviveRecordDates(v as unknown as Record<string, unknown>) as unknown as AuditLogRecord));
    }
  }

  let persistTimer: NodeJS.Timeout | null = null;

  const flushToDisk = () => {
    if (!persistPath) return;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    try {
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      const snapshot: PersistedMemorySnapshot = {
        version: 1,
        users: [...users.entries()],
        profiles: [...profiles.entries()],
        devices: [...devices.entries()],
        permissions: [...permissions.entries()],
        appUsage: [...appUsage.entries()],
        installedApps: [...installedApps.entries()],
        eventsByEventId: [...eventsByEventId.entries()],
        moderationResults,
        alerts,
        notificationLogs,
        pushTokens: [...pushTokens.entries()],
        refreshTokens: [...refreshTokens.entries()],
        pairingCodes: [...pairingCodes.entries()],
        auditLogs: auditLogs.slice(-2000),
      };
      const serialized = JSON.stringify(snapshot);
      if (fs.existsSync(persistPath)) {
        try {
          fs.copyFileSync(persistPath, `${persistPath}.bak`);
        } catch {
          // Best-effort backup copy
        }
      }
      const tmpPath = `${persistPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, serialized, 'utf8');
      try {
        fs.renameSync(tmpPath, persistPath);
      } catch {
        // Windows fallback when destination file is momentarily locked by indexer/AV
        fs.writeFileSync(persistPath, serialized, 'utf8');
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // Best-effort local persistence
    }
  };

  const schedulePersist = (immediate = false) => {
    if (!persistPath) return;
    if (immediate) {
      flushToDisk();
      return;
    }
    if (!persistTimer) {
      persistTimer = setTimeout(() => {
        persistTimer = null;
        flushToDisk();
      }, 50);
      persistTimer.unref();
    }
  };

  return {
    storageType: 'memory',
    auth: {
      async createUser(input) {
        const email = input.email.toLowerCase();
        for (const existing of users.values()) {
          if (existing.email === email) {
            const err = new Error('Unique constraint violation: email') as Error & { code?: string };
            err.code = '23505';
            throw err;
          }
        }
        const now = new Date();
        const user: UserRecord = {
          id: generateUuid(),
          email,
          passwordHash: input.passwordHash,
          fullName: input.fullName,
          role: 'PARENT',
          createdAt: now,
          updatedAt: now,
        };
        users.set(user.id, user);
        schedulePersist(true);
        return { ...user };
      },
      async findUserByEmail(email) {
        const lower = email.toLowerCase();
        for (const u of users.values()) {
          if (u.email === lower) return { ...u };
        }
        return null;
      },
      async findUserById(id) {
        const u = users.get(id);
        return u ? { ...u } : null;
      },
      async deleteUser(userId) {
        if (!users.delete(userId)) return false;
        const userDeviceIds = new Set<string>();
        for (const [did, d] of devices.entries()) {
          if (d.userId === userId) {
            userDeviceIds.add(did);
            devices.delete(did);
          }
        }
        for (const [pid, p] of profiles.entries()) {
          if (p.userId === userId) profiles.delete(pid);
        }
        for (const [k] of permissions.entries()) {
          if ([...userDeviceIds].some((did) => k.startsWith(`${did}:`))) permissions.delete(k);
        }
        for (const [k] of appUsage.entries()) {
          if ([...userDeviceIds].some((did) => k.startsWith(`${did}:`))) appUsage.delete(k);
        }
        for (const [k] of installedApps.entries()) {
          if ([...userDeviceIds].some((did) => k.startsWith(`${did}:`))) installedApps.delete(k);
        }
        for (const [eid, e] of eventsByEventId.entries()) {
          if (userDeviceIds.has(e.deviceId)) eventsByEventId.delete(eid);
        }
        for (let i = alerts.length - 1; i >= 0; i--) {
          if (alerts[i].userId === userId) alerts.splice(i, 1);
        }
        for (const [tk, pt] of pushTokens.entries()) {
          if (pt.userId === userId) pushTokens.delete(tk);
        }
        for (const [rtId, rt] of refreshTokens.entries()) {
          if (
            (rt.subjectType === 'PARENT' && rt.subjectId === userId) ||
            (rt.subjectType === 'DEVICE' && userDeviceIds.has(rt.subjectId))
          ) {
            refreshTokens.delete(rtId);
          }
        }
        schedulePersist(true);
        return true;
      },
      async deleteExpiredRefreshTokens(before) {
        let deleted = 0;
        for (const [id, rt] of refreshTokens.entries()) {
          if (rt.expiresAt.getTime() < before.getTime()) {
            refreshTokens.delete(id);
            deleted++;
          }
        }
        if (deleted > 0) schedulePersist();
        return deleted;
      },
      async createRefreshToken(input) {
        const record: RefreshTokenRecord = {
          id: input.id,
          tokenHash: input.tokenHash,
          familyId: input.familyId,
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          expiresAt: input.expiresAt,
          revokedAt: null,
          replacedById: null,
          createdAt: new Date(),
        };
        refreshTokens.set(record.id, record);
        schedulePersist(true);
        return { ...record };
      },
      async findRefreshTokenByHash(tokenHash) {
        for (const rt of refreshTokens.values()) {
          if (rt.tokenHash === tokenHash) return { ...rt };
        }
        return null;
      },
      async revokeRefreshToken(id, replacedById) {
        const rt = refreshTokens.get(id);
        if (rt) {
          rt.revokedAt = rt.revokedAt ?? new Date();
          rt.replacedById = replacedById ?? rt.replacedById;
          schedulePersist(true);
        }
      },
      async revokeRefreshTokenFamily(familyId) {
        const now = new Date();
        for (const rt of refreshTokens.values()) {
          if (rt.familyId === familyId && !rt.revokedAt) {
            rt.revokedAt = now;
          }
        }
        schedulePersist(true);
      },
      async revokeAllSubjectRefreshTokens(subjectType, subjectId) {
        const now = new Date();
        for (const rt of refreshTokens.values()) {
          if (rt.subjectType === subjectType && rt.subjectId === subjectId && !rt.revokedAt) {
            rt.revokedAt = now;
          }
        }
        schedulePersist(true);
      },
    },
    profiles: {
      async createProfile(input) {
        const now = new Date();
        const record: ChildProfileRecord = {
          id: generateUuid(),
          userId: input.userId,
          displayName: input.displayName,
          birthYear: input.birthYear,
          createdAt: now,
          updatedAt: now,
        };
        profiles.set(record.id, record);
        schedulePersist(true);
        return { ...record };
      },
      async listProfilesByUser(userId) {
        return [...profiles.values()]
          .filter((p) => p.userId === userId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map((p) => ({ ...p }));
      },
      async findProfileById(id, userId) {
        const p = profiles.get(id);
        return p && p.userId === userId ? { ...p } : null;
      },
      async updateProfile(id, userId, input) {
        const p = profiles.get(id);
        if (!p || p.userId !== userId) return null;
        if (input.displayName !== undefined) p.displayName = input.displayName;
        if (input.birthYear !== undefined) p.birthYear = input.birthYear;
        p.updatedAt = new Date();
        schedulePersist(true);
        return { ...p };
      },
      async deleteProfile(id, userId) {
        const p = profiles.get(id);
        if (!p || p.userId !== userId) return false;
        profiles.delete(id);
        for (const [did, d] of devices.entries()) {
          if (d.childProfileId === id) {
            devices.delete(did);
            for (const [pk] of permissions.entries()) {
              if (pk.startsWith(`${did}:`)) permissions.delete(pk);
            }
            for (const [uk] of appUsage.entries()) {
              if (uk.startsWith(`${did}:`)) appUsage.delete(uk);
            }
          }
        }
        schedulePersist(true);
        return true;
      },
    },
    devices: {
      async createPairingCode(input) {
        const record: PairingCodeRecord = {
          id: generateUuid(),
          codeHash: input.codeHash,
          userId: input.userId,
          childProfileId: input.childProfileId,
          expiresAt: input.expiresAt,
          usedAt: null,
          usedByDeviceId: null,
          createdAt: new Date(),
        };
        pairingCodes.set(record.id, record);
        schedulePersist(true);
        return { ...record };
      },
      async findPairingCodeByHash(codeHash) {
        for (const pc of pairingCodes.values()) {
          if (pc.codeHash === codeHash) return { ...pc };
        }
        return null;
      },
      async markPairingCodeUsed(id, deviceId) {
        const pc = pairingCodes.get(id);
        if (!pc || pc.usedAt || pc.expiresAt.getTime() <= Date.now()) return false;
        pc.usedAt = new Date();
        pc.usedByDeviceId = deviceId;
        schedulePersist(true);
        return true;
      },
      async createDevice(input) {
        const now = new Date();
        const device: DeviceRecord = {
          id: generateUuid(),
          userId: input.userId,
          childProfileId: input.childProfileId,
          deviceName: input.deviceName,
          manufacturer: input.manufacturer,
          model: input.model,
          androidVersion: input.androidVersion,
          appVersion: input.appVersion,
          status: 'ACTIVE',
          connectivityStatus: 'ONLINE',
          monitoringActive: true,
          lastHeartbeatAt: now,
          lastSyncAt: null,
          batteryPercent: null,
          isCharging: null,
          networkType: null,
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        devices.set(device.id, device);
        schedulePersist(true);
        return { ...device };
      },
      async listDevicesByUser(userId) {
        return [...devices.values()]
          .filter((d) => d.userId === userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((d) => ({ ...d }));
      },
      async listActiveDevices() {
        return [...devices.values()].filter((d) => d.status === 'ACTIVE').map((d) => ({ ...d }));
      },
      async findDeviceById(deviceId) {
        const d = devices.get(deviceId);
        return d ? { ...d } : null;
      },
      async findDeviceByIdForUser(deviceId, userId) {
        const d = devices.get(deviceId);
        return d && d.userId === userId ? { ...d } : null;
      },
      async revokeDevice(deviceId, userId) {
        const d = devices.get(deviceId);
        if (!d || d.userId !== userId) return null;
        d.status = 'REVOKED';
        d.revokedAt = new Date();
        d.updatedAt = new Date();
        schedulePersist(true);
        return { ...d };
      },
      async updateHeartbeat(input) {
        const d = devices.get(input.deviceId);
        if (!d || d.status !== 'ACTIVE') return null;
        d.appVersion = input.appVersion;
        d.androidVersion = input.androidVersion;
        d.batteryPercent = input.batteryPercent;
        d.isCharging = input.isCharging;
        d.networkType = input.networkType;
        d.lastSyncAt = input.lastSyncAt ?? d.lastSyncAt;
        d.monitoringActive = input.monitoringActive;
        d.lastHeartbeatAt = input.heartbeatAt;
        d.connectivityStatus = 'ONLINE';
        d.updatedAt = new Date();
        schedulePersist();
        return { ...d };
      },
      async updateConnectivityStatus(deviceId, status) {
        const d = devices.get(deviceId);
        if (d) {
          d.connectivityStatus = status;
          d.updatedAt = new Date();
          schedulePersist();
        }
      },
      async upsertPermission(input) {
        const key = `${input.deviceId}:${input.permissionName}`;
        const existing = permissions.get(key);
        const now = new Date();
        const record: DevicePermissionRecord = {
          id: existing?.id ?? generateUuid(),
          deviceId: input.deviceId,
          permissionName: input.permissionName,
          isGranted: input.isGranted,
          checkedAt: input.checkedAt,
          updatedAt: now,
        };
        permissions.set(key, record);
        schedulePersist();
        return { ...record };
      },
      async listPermissionsByDevice(deviceId) {
        return [...permissions.values()]
          .filter((p) => p.deviceId === deviceId)
          .sort((a, b) => a.permissionName.localeCompare(b.permissionName))
          .map((p) => ({ ...p }));
      },
    },
    events: {
      async insertEventIdempotent(input) {
        const existing = eventsByEventId.get(input.eventId);
        if (existing) {
          return { inserted: false, record: { ...existing } };
        }
        const record: EventRecord = {
          id: generateUuid(),
          eventId: input.eventId,
          schemaVersion: input.schemaVersion,
          deviceId: input.deviceId,
          childProfileId: input.childProfileId,
          eventType: input.eventType,
          eventTimestamp: input.eventTimestamp,
          sourcePackageName: input.sourcePackageName,
          sourceAppName: input.sourceAppName,
          payload: input.payload,
          clientRiskScore: input.clientRiskScore,
          clientRiskLevel: input.clientRiskLevel,
          clientRiskCategories: input.clientRiskCategories,
          metadata: input.metadata,
          moderationStatus: input.moderationStatus,
          receivedAt: new Date(),
        };
        eventsByEventId.set(record.eventId, record);
        schedulePersist(true);
        return { inserted: true, record: { ...record } };
      },
      async findByEventId(eventId) {
        const found = eventsByEventId.get(eventId);
        return found ? { ...found } : null;
      },
      async updateModerationStatus(eventId, status) {
        const found = eventsByEventId.get(eventId);
        if (found) {
          found.moderationStatus = status;
          schedulePersist();
        }
      },
      async deleteExpiredEvents(before, eventTypes) {
        const typeSet = new Set(eventTypes);
        let deleted = 0;
        for (const [eid, e] of eventsByEventId.entries()) {
          if (typeSet.has(e.eventType) && e.receivedAt.getTime() < before.getTime()) {
            eventsByEventId.delete(eid);
            deleted++;
          }
        }
        if (deleted > 0) schedulePersist();
        return deleted;
      },
      async listEventsByDevice(deviceId, limit) {
        return [...eventsByEventId.values()]
          .filter((e) => e.deviceId === deviceId)
          .sort((a, b) => b.eventTimestamp.getTime() - a.eventTimestamp.getTime())
          .slice(0, limit)
          .map((e) => ({ ...e }));
      },
      async listEventsByDevices(params) {
        const allowed = new Set(params.deviceIds);
        const typeSet = params.eventTypes?.length ? new Set(params.eventTypes) : null;
        const offset = Math.max(0, params.offset ?? 0);
        return [...eventsByEventId.values()]
          .filter((e) => allowed.has(e.deviceId) && (!typeSet || typeSet.has(e.eventType)))
          .sort((a, b) => b.eventTimestamp.getTime() - a.eventTimestamp.getTime())
          .slice(offset, offset + params.limit)
          .map((e) => ({ ...e }));
      },
      async listPendingModerationEventIds(limit = 200) {
        return [...eventsByEventId.values()]
          .filter(
            (e) =>
              e.moderationStatus === 'PENDING' &&
              (e.eventType === 'TEXT_DETECTED' || e.eventType === 'SCREENSHOT_CAPTURED'),
          )
          .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())
          .slice(0, limit)
          .map((e) => e.eventId);
      },
    },
    moderation: {
      async insertResult(input) {
        const record: ModerationResultRecord = {
          id: generateUuid(),
          eventId: input.eventId,
          stage: input.stage,
          provider: input.provider,
          modelName: input.modelName,
          riskLevel: input.riskLevel,
          categories: input.categories,
          confidence: input.confidence,
          reason: input.reason,
          recommendedAction: input.recommendedAction,
          requiresStage2: input.requiresStage2,
          requiresParentNotification: input.requiresParentNotification,
          latencyMs: input.latencyMs,
          createdAt: new Date(),
        };
        moderationResults.push(record);
        schedulePersist();
        return { ...record };
      },
      async listByEventId(eventId) {
        return moderationResults
          .filter((r) => r.eventId === eventId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map((r) => ({ ...r }));
      },
      async listByEventIds(eventIds) {
        const set = new Set(eventIds);
        return moderationResults
          .filter((r) => set.has(r.eventId))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map((r) => ({ ...r }));
      },
    },
    installedApps: {
      async upsertInstalled(input) {
        const key = `${input.deviceId}:${input.packageName}`;
        const existing = installedApps.get(key);
        const record: InstalledAppRecord = {
          id: existing?.id ?? generateUuid(),
          deviceId: input.deviceId,
          packageName: input.packageName,
          appName: input.appName,
          versionName: input.versionName ?? existing?.versionName ?? null,
          versionCode: input.versionCode ?? existing?.versionCode ?? null,
          isInstalled: true,
          installedAt: input.installedAt,
          uninstalledAt: null,
          updatedAt: new Date(),
        };
        installedApps.set(key, record);
        schedulePersist();
        return { ...record };
      },
      async markUninstalled(input) {
        const key = `${input.deviceId}:${input.packageName}`;
        const existing = installedApps.get(key);
        const record: InstalledAppRecord = {
          id: existing?.id ?? generateUuid(),
          deviceId: input.deviceId,
          packageName: input.packageName,
          appName: input.appName,
          versionName: existing?.versionName ?? null,
          versionCode: existing?.versionCode ?? null,
          isInstalled: false,
          installedAt: existing?.installedAt ?? null,
          uninstalledAt: input.uninstalledAt,
          updatedAt: new Date(),
        };
        installedApps.set(key, record);
        schedulePersist();
        return { ...record };
      },
      async listByDevices(params) {
        const allowed = new Set(params.deviceIds);
        return [...installedApps.values()]
          .filter((a) => allowed.has(a.deviceId) && (params.includeUninstalled || a.isInstalled))
          .sort((a, b) => {
            if (a.isInstalled !== b.isInstalled) return a.isInstalled ? -1 : 1;
            return b.updatedAt.getTime() - a.updatedAt.getTime();
          })
          .map((a) => ({ ...a }));
      },
    },
    usage: {
      async upsertAppUsage(input) {
        const key = `${input.deviceId}:${input.packageName}:${input.usageDate}`;
        const existing = appUsage.get(key);
        const record: AppUsageRecord = {
          id: existing?.id ?? generateUuid(),
          deviceId: input.deviceId,
          childProfileId: input.childProfileId,
          packageName: input.packageName,
          appName: input.appName,
          usageDate: input.usageDate,
          totalDurationMs: Math.max(existing?.totalDurationMs ?? 0, input.totalDurationMs),
          sessionCount: Math.max(existing?.sessionCount ?? 0, input.sessionCount),
          longestSessionMs: Math.max(existing?.longestSessionMs ?? 0, input.longestSessionMs),
          isUnusuallyLong: Boolean(existing?.isUnusuallyLong || input.isUnusuallyLong),
          timezone: input.timezone,
          updatedAt: new Date(),
        };
        appUsage.set(key, record);
        schedulePersist();
        return { ...record };
      },
      async queryUsage(params) {
        const allowed = new Set(params.deviceIds);
        return [...appUsage.values()]
          .filter(
            (u) =>
              allowed.has(u.deviceId) &&
              u.usageDate >= params.startDate &&
              u.usageDate <= params.endDate &&
              (!params.childProfileId || u.childProfileId === params.childProfileId),
          )
          .sort(
            (a, b) =>
              b.usageDate.localeCompare(a.usageDate) || b.totalDurationMs - a.totalDurationMs,
          )
          .map((u) => ({ ...u }));
      },
    },
    alerts: {
      async createAlert(input) {
        const record: AlertRecord = {
          id: generateUuid(),
          userId: input.userId,
          childProfileId: input.childProfileId,
          deviceId: input.deviceId,
          eventId: input.eventId,
          category: input.category,
          riskLevel: input.riskLevel,
          title: input.title,
          reason: input.reason,
          recommendedAction: input.recommendedAction,
          status: 'UNREAD',
          createdAt: new Date(),
          acknowledgedAt: null,
        };
        alerts.push(record);
        schedulePersist(true);
        return { ...record };
      },
      async listAlertsByUser(userId, limit, offset = 0) {
        const start = Math.max(0, offset);
        return alerts
          .filter((a) => a.userId === userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(start, start + limit)
          .map((a) => ({ ...a }));
      },
      async findAlertByIdForUser(alertId, userId) {
        const found = alerts.find((a) => a.id === alertId && a.userId === userId);
        return found ? { ...found } : null;
      },
      async updateAlertStatus(alertId, userId, status) {
        const found = alerts.find((a) => a.id === alertId && a.userId === userId);
        if (!found) return null;
        found.status = status;
        found.acknowledgedAt = new Date();
        schedulePersist(true);
        return { ...found };
      },
    },
    notifications: {
      async insertLog(input) {
        const record: NotificationLogRecord = {
          id: generateUuid(),
          alertId: input.alertId,
          channel: input.channel,
          deliveryStatus: input.deliveryStatus,
          providerMessageId: input.providerMessageId ?? null,
          errorMessage: input.errorMessage ?? null,
          sentAt: input.sentAt ?? null,
          createdAt: new Date(),
        };
        notificationLogs.push(record);
        schedulePersist();
        return { ...record };
      },
      async listLogsByAlertId(alertId) {
        return notificationLogs
          .filter((l) => l.alertId === alertId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((l) => ({ ...l }));
      },
      async upsertPushToken(userId, token, platform) {
        pushTokens.set(token, { userId, token, platform });
        schedulePersist(true);
      },
      async listPushTokensByUser(userId) {
        return [...pushTokens.values()].filter((p) => p.userId === userId).map((p) => p.token);
      },
    },
    audit: {
      async record(input) {
        const entry: AuditLogRecord = {
          id: generateUuid(),
          userId: input.userId,
          actorType: input.actorType,
          actorId: input.actorId,
          action: input.action,
          resourceType: input.resourceType ?? null,
          resourceId: input.resourceId ?? null,
          details: input.details ?? {},
          createdAt: new Date(),
        };
        auditLogs.push(entry);
        schedulePersist();
        return { ...entry };
      },
    },
    async close() {
      flushToDisk();
      users.clear();
    },
  };
}
