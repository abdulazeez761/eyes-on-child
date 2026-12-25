import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { generateUuid } from '../../utils/crypto.js';
import type { RepositoryBundle } from '../repositories.js';
import type {
  AlertRecord,
  AppUsageRecord,
  AuditLogRecord,
  ChildProfileRecord,
  ConnectivityStatus,
  DevicePermissionRecord,
  DeviceRecord,
  EventRecord,
  EventType,
  InstalledAppRecord,
  ModerationResultRecord,
  ModerationStatus,
  NotificationLogRecord,
  PairingCodeRecord,
  RefreshTokenRecord,
  RiskLevel,
  SubjectType,
  UserRecord,
  UserRole,
} from '../types.js';

interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);

function openSqliteDatabase(dbPath: string): SqliteDatabase {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const mod = require('node:sqlite') as { DatabaseSync: new (p: string) => SqliteDatabase };
  const db = new mod.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  return db;
}

function initSchema(db: SqliteDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'PARENT',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS child_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      birth_year INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_child_profiles_user ON child_profiles(user_id);

    CREATE TABLE IF NOT EXISTS pairing_codes (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      child_profile_id TEXT NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_device_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      child_profile_id TEXT NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
      device_name TEXT NOT NULL,
      manufacturer TEXT,
      model TEXT,
      android_version INTEGER NOT NULL,
      app_version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      connectivity_status TEXT NOT NULL DEFAULT 'ONLINE',
      monitoring_active INTEGER NOT NULL DEFAULT 1,
      last_heartbeat_at TEXT,
      last_sync_at TEXT,
      battery_percent INTEGER,
      is_charging INTEGER,
      network_type TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);
    CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);

    CREATE TABLE IF NOT EXISTS device_permissions (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      permission_name TEXT NOT NULL,
      is_granted INTEGER NOT NULL,
      checked_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_id, permission_name)
    );

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      schema_version TEXT NOT NULL,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      child_profile_id TEXT NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      event_timestamp TEXT NOT NULL,
      source_package_name TEXT,
      source_app_name TEXT,
      payload_json TEXT NOT NULL,
      client_risk_score INTEGER,
      client_risk_level TEXT,
      client_risk_categories_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      moderation_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_device_ts ON events(device_id, event_timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_events_moderation ON events(moderation_status, event_type, received_at);

    CREATE TABLE IF NOT EXISTS moderation_results (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      stage TEXT NOT NULL,
      provider TEXT NOT NULL,
      model_name TEXT,
      risk_level TEXT NOT NULL,
      categories_json TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL,
      reason TEXT,
      recommended_action TEXT,
      requires_stage2 INTEGER NOT NULL DEFAULT 0,
      requires_parent_notification INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_moderation_event ON moderation_results(event_id);

    CREATE TABLE IF NOT EXISTS installed_apps (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      package_name TEXT NOT NULL,
      app_name TEXT NOT NULL,
      version_name TEXT,
      version_code INTEGER,
      is_installed INTEGER NOT NULL DEFAULT 1,
      installed_at TEXT,
      uninstalled_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(device_id, package_name)
    );

    CREATE TABLE IF NOT EXISTS app_usage (
      id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      child_profile_id TEXT NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
      package_name TEXT NOT NULL,
      app_name TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      total_duration_ms INTEGER NOT NULL,
      session_count INTEGER NOT NULL,
      longest_session_ms INTEGER NOT NULL,
      is_unusually_long INTEGER NOT NULL DEFAULT 0,
      timezone TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_id, package_name, usage_date)
    );
    CREATE INDEX IF NOT EXISTS idx_app_usage_date ON app_usage(device_id, usage_date);

    CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      child_profile_id TEXT NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      event_id TEXT,
      category TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      title TEXT NOT NULL,
      reason TEXT NOT NULL,
      recommended_action TEXT,
      status TEXT NOT NULL DEFAULT 'UNREAD',
      created_at TEXT NOT NULL,
      acknowledged_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_user_created ON alerts(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS notification_logs (
      id TEXT PRIMARY KEY,
      alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      delivery_status TEXT NOT NULL,
      provider_message_id TEXT,
      error_message TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notif_alert ON notification_logs(alert_id);

    CREATE TABLE IF NOT EXISTS push_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      family_id TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      replaced_by_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_refresh_family ON refresh_tokens(family_id);
    CREATE INDEX IF NOT EXISTS idx_refresh_subject ON refresh_tokens(subject_type, subject_id);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      actor_type TEXT NOT NULL,
      actor_id TEXT,
      action TEXT NOT NULL,
      resource_type TEXT,
      resource_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapUser(r: Record<string, unknown>): UserRecord {
  return {
    id: String(r.id),
    email: String(r.email),
    passwordHash: String(r.password_hash),
    fullName: String(r.full_name),
    role: String(r.role) as UserRole,
    createdAt: new Date(String(r.created_at)),
    updatedAt: new Date(String(r.updated_at)),
  };
}

function mapProfile(r: Record<string, unknown>): ChildProfileRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    displayName: String(r.display_name),
    birthYear: r.birth_year == null ? null : Number(r.birth_year),
    createdAt: new Date(String(r.created_at)),
    updatedAt: new Date(String(r.updated_at)),
  };
}

function mapPairingCode(r: Record<string, unknown>): PairingCodeRecord {
  return {
    id: String(r.id),
    codeHash: String(r.code_hash),
    userId: String(r.user_id),
    childProfileId: String(r.child_profile_id),
    expiresAt: new Date(String(r.expires_at)),
    usedAt: r.used_at ? new Date(String(r.used_at)) : null,
    usedByDeviceId: (r.used_by_device_id as string | null) ?? null,
    createdAt: new Date(String(r.created_at)),
  };
}

function mapDevice(r: Record<string, unknown>): DeviceRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    childProfileId: String(r.child_profile_id),
    deviceName: String(r.device_name),
    manufacturer: (r.manufacturer as string | null) ?? null,
    model: (r.model as string | null) ?? null,
    androidVersion: Number(r.android_version),
    appVersion: String(r.app_version),
    status: String(r.status) as 'ACTIVE' | 'REVOKED',
    connectivityStatus: String(r.connectivity_status) as ConnectivityStatus,
    monitoringActive: Boolean(r.monitoring_active),
    lastHeartbeatAt: r.last_heartbeat_at ? new Date(String(r.last_heartbeat_at)) : null,
    lastSyncAt: r.last_sync_at ? new Date(String(r.last_sync_at)) : null,
    batteryPercent: r.battery_percent == null ? null : Number(r.battery_percent),
    isCharging: r.is_charging == null ? null : Boolean(r.is_charging),
    networkType: (r.network_type as string | null) ?? null,
    revokedAt: r.revoked_at ? new Date(String(r.revoked_at)) : null,
    createdAt: new Date(String(r.created_at)),
    updatedAt: new Date(String(r.updated_at)),
  };
}

function mapPermission(r: Record<string, unknown>): DevicePermissionRecord {
  return {
    id: String(r.id),
    deviceId: String(r.device_id),
    permissionName: String(r.permission_name),
    isGranted: Boolean(r.is_granted),
    checkedAt: new Date(String(r.checked_at)),
    updatedAt: new Date(String(r.updated_at)),
  };
}

function mapEvent(r: Record<string, unknown>): EventRecord {
  return {
    id: String(r.id),
    eventId: String(r.event_id),
    schemaVersion: String(r.schema_version),
    deviceId: String(r.device_id),
    childProfileId: String(r.child_profile_id),
    eventType: String(r.event_type) as EventType,
    eventTimestamp: new Date(String(r.event_timestamp)),
    sourcePackageName: (r.source_package_name as string | null) ?? null,
    sourceAppName: (r.source_app_name as string | null) ?? null,
    payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
    clientRiskScore: r.client_risk_score == null ? null : Number(r.client_risk_score),
    clientRiskLevel: (r.client_risk_level as RiskLevel | null) ?? null,
    clientRiskCategories: parseJson<string[]>(r.client_risk_categories_json, []),
    metadata: parseJson<Record<string, unknown>>(r.metadata_json, {}),
    moderationStatus: String(r.moderation_status) as ModerationStatus,
    receivedAt: new Date(String(r.received_at)),
  };
}

function mapModerationResult(r: Record<string, unknown>): ModerationResultRecord {
  return {
    id: String(r.id),
    eventId: String(r.event_id),
    stage: String(r.stage) as 'STAGE_1' | 'STAGE_2',
    provider: String(r.provider),
    modelName: (r.model_name as string | null) ?? null,
    riskLevel: String(r.risk_level) as RiskLevel,
    categories: parseJson<string[]>(r.categories_json, []),
    confidence: Number(r.confidence),
    reason: (r.reason as string | null) ?? null,
    recommendedAction: (r.recommended_action as string | null) ?? null,
    requiresStage2: Boolean(r.requires_stage2),
    requiresParentNotification: Boolean(r.requires_parent_notification),
    latencyMs: r.latency_ms == null ? null : Number(r.latency_ms),
    createdAt: new Date(String(r.created_at)),
  };
}

function mapInstalledApp(r: Record<string, unknown>): InstalledAppRecord {
  return {
    id: String(r.id),
    deviceId: String(r.device_id),
    packageName: String(r.package_name),
    appName: String(r.app_name),
    versionName: (r.version_name as string | null) ?? null,
    versionCode: r.version_code == null ? null : Number(r.version_code),
    isInstalled: Boolean(r.is_installed),
    installedAt: r.installed_at ? new Date(String(r.installed_at)) : null,
    uninstalledAt: r.uninstalled_at ? new Date(String(r.uninstalled_at)) : null,
    updatedAt: new Date(String(r.updated_at)),
  };
}

function mapUsage(r: Record<string, unknown>): AppUsageRecord {
  return {
    id: String(r.id),
    deviceId: String(r.device_id),
    childProfileId: String(r.child_profile_id),
    packageName: String(r.package_name),
    appName: String(r.app_name),
    usageDate: String(r.usage_date),
    totalDurationMs: Number(r.total_duration_ms),
    sessionCount: Number(r.session_count),
    longestSessionMs: Number(r.longest_session_ms),
    isUnusuallyLong: Boolean(r.is_unusually_long),
    timezone: String(r.timezone),
    updatedAt: new Date(String(r.updated_at)),
  };
}

function mapAlert(r: Record<string, unknown>): AlertRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    childProfileId: String(r.child_profile_id),
    deviceId: String(r.device_id),
    eventId: (r.event_id as string | null) ?? null,
    category: String(r.category),
    riskLevel: String(r.risk_level) as RiskLevel,
    title: String(r.title),
    reason: String(r.reason),
    recommendedAction: (r.recommended_action as string | null) ?? null,
    status: String(r.status) as 'UNREAD' | 'ACKNOWLEDGED' | 'DISMISSED',
    createdAt: new Date(String(r.created_at)),
    acknowledgedAt: r.acknowledged_at ? new Date(String(r.acknowledged_at)) : null,
  };
}

function mapNotificationLog(r: Record<string, unknown>): NotificationLogRecord {
  return {
    id: String(r.id),
    alertId: String(r.alert_id),
    channel: String(r.channel) as 'FCM' | 'TELEGRAM',
    deliveryStatus: String(r.delivery_status) as 'QUEUED' | 'SENT' | 'FAILED',
    providerMessageId: (r.provider_message_id as string | null) ?? null,
    errorMessage: (r.error_message as string | null) ?? null,
    sentAt: r.sent_at ? new Date(String(r.sent_at)) : null,
    createdAt: new Date(String(r.created_at)),
  };
}

function mapRefreshToken(r: Record<string, unknown>): RefreshTokenRecord {
  return {
    id: String(r.id),
    tokenHash: String(r.token_hash),
    familyId: String(r.family_id),
    subjectType: String(r.subject_type) as SubjectType,
    subjectId: String(r.subject_id),
    expiresAt: new Date(String(r.expires_at)),
    revokedAt: r.revoked_at ? new Date(String(r.revoked_at)) : null,
    replacedById: (r.replaced_by_id as string | null) ?? null,
    createdAt: new Date(String(r.created_at)),
  };
}

function mapAuditLog(r: Record<string, unknown>): AuditLogRecord {
  return {
    id: String(r.id),
    userId: (r.user_id as string | null) ?? null,
    actorType: String(r.actor_type) as 'PARENT' | 'DEVICE' | 'SYSTEM',
    actorId: (r.actor_id as string | null) ?? null,
    action: String(r.action),
    resourceType: (r.resource_type as string | null) ?? null,
    resourceId: (r.resource_id as string | null) ?? null,
    details: parseJson<Record<string, unknown>>(r.details_json, {}),
    createdAt: new Date(String(r.created_at)),
  };
}

/**
 * Embedded ACID SQLite (WAL) repository driver powered by Node's built-in `node:sqlite`.
 * Persists all accounts, paired devices, refresh tokens, events, alerts, usage, and apps
 * reliably across backend stop/start cycles with zero external database setup.
 */
export function createSqliteRepositories(dbPath: string): RepositoryBundle {
  const db = openSqliteDatabase(dbPath);
  initSchema(db);
  let closed = false;

  return {
    storageType: 'sqlite',
    auth: {
      async createUser(input) {
        const email = input.email.toLowerCase();
        const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
        if (existing) {
          const err = new Error('Unique constraint violation: email') as Error & { code?: string };
          err.code = '23505';
          throw err;
        }
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO users (id, email, password_hash, full_name, role, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'PARENT', ?, ?)`,
        ).run(id, email, input.passwordHash, input.fullName, now, now);
        return mapUser(db.prepare(`SELECT * FROM users WHERE id = ?`).get(id)!);
      },
      async findUserByEmail(email) {
        const row = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email.toLowerCase());
        return row ? mapUser(row) : null;
      },
      async findUserById(id) {
        const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
        return row ? mapUser(row) : null;
      },
      async deleteUser(userId) {
        db.prepare(
          `DELETE FROM refresh_tokens
           WHERE (subject_type = 'PARENT' AND subject_id = ?)
              OR (subject_type = 'DEVICE' AND subject_id IN (SELECT id FROM devices WHERE user_id = ?))`,
        ).run(userId, userId);
        const res = db.prepare(`DELETE FROM users WHERE id = ?`).run(userId);
        return Number(res.changes) > 0;
      },
      async deleteExpiredRefreshTokens(before) {
        const res = db
          .prepare(`DELETE FROM refresh_tokens WHERE expires_at < ?`)
          .run(before.toISOString());
        return Number(res.changes);
      },
      async createRefreshToken(input) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO refresh_tokens (id, token_hash, family_id, subject_type, subject_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          input.tokenHash,
          input.familyId,
          input.subjectType,
          input.subjectId,
          input.expiresAt.toISOString(),
          now,
        );
        return mapRefreshToken(db.prepare(`SELECT * FROM refresh_tokens WHERE id = ?`).get(input.id)!);
      },
      async findRefreshTokenByHash(tokenHash) {
        const row = db
          .prepare(`SELECT * FROM refresh_tokens WHERE token_hash = ?`)
          .get(tokenHash);
        return row ? mapRefreshToken(row) : null;
      },
      async revokeRefreshToken(id, replacedById) {
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE refresh_tokens
           SET revoked_at = COALESCE(revoked_at, ?),
               replaced_by_id = COALESCE(?, replaced_by_id)
           WHERE id = ?`,
        ).run(now, replacedById ?? null, id);
      },
      async revokeRefreshTokenFamily(familyId) {
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL`,
        ).run(now, familyId);
      },
      async revokeAllSubjectRefreshTokens(subjectType, subjectId) {
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE refresh_tokens SET revoked_at = ?
           WHERE subject_type = ? AND subject_id = ? AND revoked_at IS NULL`,
        ).run(now, subjectType, subjectId);
      },
    },
    profiles: {
      async createProfile(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO child_profiles (id, user_id, display_name, birth_year, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(id, input.userId, input.displayName, input.birthYear, now, now);
        return mapProfile(db.prepare(`SELECT * FROM child_profiles WHERE id = ?`).get(id)!);
      },
      async listProfilesByUser(userId) {
        return db
          .prepare(`SELECT * FROM child_profiles WHERE user_id = ? ORDER BY created_at ASC`)
          .all(userId)
          .map(mapProfile);
      },
      async findProfileById(id, userId) {
        const row = db
          .prepare(`SELECT * FROM child_profiles WHERE id = ? AND user_id = ?`)
          .get(id, userId);
        return row ? mapProfile(row) : null;
      },
      async updateProfile(id, userId, input) {
        const existing = db
          .prepare(`SELECT * FROM child_profiles WHERE id = ? AND user_id = ?`)
          .get(id, userId);
        if (!existing) return null;
        const nextName =
          input.displayName !== undefined ? input.displayName : String(existing.display_name);
        const nextYear =
          input.birthYear !== undefined
            ? input.birthYear
            : existing.birth_year == null
              ? null
              : Number(existing.birth_year);
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE child_profiles SET display_name = ?, birth_year = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`,
        ).run(nextName, nextYear, now, id, userId);
        return mapProfile(db.prepare(`SELECT * FROM child_profiles WHERE id = ?`).get(id)!);
      },
      async deleteProfile(id, userId) {
        const res = db
          .prepare(`DELETE FROM child_profiles WHERE id = ? AND user_id = ?`)
          .run(id, userId);
        return Number(res.changes) > 0;
      },
    },
    devices: {
      async createPairingCode(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO pairing_codes (id, code_hash, user_id, child_profile_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.codeHash,
          input.userId,
          input.childProfileId,
          input.expiresAt.toISOString(),
          now,
        );
        return mapPairingCode(db.prepare(`SELECT * FROM pairing_codes WHERE id = ?`).get(id)!);
      },
      async findPairingCodeByHash(codeHash) {
        const row = db.prepare(`SELECT * FROM pairing_codes WHERE code_hash = ?`).get(codeHash);
        return row ? mapPairingCode(row) : null;
      },
      async markPairingCodeUsed(id, deviceId) {
        const now = new Date().toISOString();
        const res = db
          .prepare(
            `UPDATE pairing_codes
             SET used_at = ?, used_by_device_id = ?
             WHERE id = ? AND used_at IS NULL AND expires_at > ?`,
          )
          .run(now, deviceId, id, now);
        return Number(res.changes) > 0;
      },
      async createDevice(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO devices (
             id, user_id, child_profile_id, device_name, manufacturer, model,
             android_version, app_version, status, connectivity_status,
             monitoring_active, last_heartbeat_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'ONLINE', 1, ?, ?, ?)`,
        ).run(
          id,
          input.userId,
          input.childProfileId,
          input.deviceName,
          input.manufacturer,
          input.model,
          input.androidVersion,
          input.appVersion,
          now,
          now,
          now,
        );
        return mapDevice(db.prepare(`SELECT * FROM devices WHERE id = ?`).get(id)!);
      },
      async listDevicesByUser(userId) {
        return db
          .prepare(`SELECT * FROM devices WHERE user_id = ? ORDER BY created_at DESC`)
          .all(userId)
          .map(mapDevice);
      },
      async listActiveDevices() {
        return db
          .prepare(`SELECT * FROM devices WHERE status = 'ACTIVE'`)
          .all()
          .map(mapDevice);
      },
      async findDeviceById(deviceId) {
        const row = db.prepare(`SELECT * FROM devices WHERE id = ?`).get(deviceId);
        return row ? mapDevice(row) : null;
      },
      async findDeviceByIdForUser(deviceId, userId) {
        const row = db
          .prepare(`SELECT * FROM devices WHERE id = ? AND user_id = ?`)
          .get(deviceId, userId);
        return row ? mapDevice(row) : null;
      },
      async revokeDevice(deviceId, userId) {
        const now = new Date().toISOString();
        const res = db
          .prepare(
            `UPDATE devices SET status = 'REVOKED', revoked_at = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .run(now, now, deviceId, userId);
        if (Number(res.changes) === 0) return null;
        return mapDevice(db.prepare(`SELECT * FROM devices WHERE id = ?`).get(deviceId)!);
      },
      async updateHeartbeat(input) {
        const existing = db
          .prepare(`SELECT * FROM devices WHERE id = ? AND status = 'ACTIVE'`)
          .get(input.deviceId);
        if (!existing) return null;
        const now = new Date().toISOString();
        const nextLastSync = input.lastSyncAt
          ? input.lastSyncAt.toISOString()
          : (existing.last_sync_at as string | null) ?? null;
        db.prepare(
          `UPDATE devices
           SET app_version = ?, android_version = ?, battery_percent = ?,
               is_charging = ?, network_type = ?, last_sync_at = ?,
               monitoring_active = ?, last_heartbeat_at = ?,
               connectivity_status = 'ONLINE', updated_at = ?
           WHERE id = ?`,
        ).run(
          input.appVersion,
          input.androidVersion,
          input.batteryPercent,
          input.isCharging == null ? null : input.isCharging ? 1 : 0,
          input.networkType,
          nextLastSync,
          input.monitoringActive ? 1 : 0,
          input.heartbeatAt.toISOString(),
          now,
          input.deviceId,
        );
        return mapDevice(db.prepare(`SELECT * FROM devices WHERE id = ?`).get(input.deviceId)!);
      },
      async updateConnectivityStatus(deviceId, status) {
        db.prepare(`UPDATE devices SET connectivity_status = ?, updated_at = ? WHERE id = ?`).run(
          status,
          new Date().toISOString(),
          deviceId,
        );
      },
      async upsertPermission(input) {
        const existing = db
          .prepare(`SELECT id FROM device_permissions WHERE device_id = ? AND permission_name = ?`)
          .get(input.deviceId, input.permissionName);
        const id = existing ? String(existing.id) : generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO device_permissions (id, device_id, permission_name, is_granted, checked_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id, permission_name) DO UPDATE SET
             is_granted = excluded.is_granted,
             checked_at = excluded.checked_at,
             updated_at = excluded.updated_at`,
        ).run(
          id,
          input.deviceId,
          input.permissionName,
          input.isGranted ? 1 : 0,
          input.checkedAt.toISOString(),
          now,
        );
        return mapPermission(
          db
            .prepare(`SELECT * FROM device_permissions WHERE device_id = ? AND permission_name = ?`)
            .get(input.deviceId, input.permissionName)!,
        );
      },
      async listPermissionsByDevice(deviceId) {
        return db
          .prepare(`SELECT * FROM device_permissions WHERE device_id = ? ORDER BY permission_name ASC`)
          .all(deviceId)
          .map(mapPermission);
      },
    },
    events: {
      async insertEventIdempotent(input) {
        const existing = db.prepare(`SELECT * FROM events WHERE event_id = ?`).get(input.eventId);
        if (existing) {
          return { inserted: false, record: mapEvent(existing) };
        }
        const id = generateUuid();
        const now = new Date().toISOString();
        const res = db
          .prepare(
            `INSERT OR IGNORE INTO events (
               id, event_id, schema_version, device_id, child_profile_id,
               event_type, event_timestamp, source_package_name, source_app_name,
               payload_json, client_risk_score, client_risk_level,
               client_risk_categories_json, metadata_json, moderation_status, received_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            input.eventId,
            input.schemaVersion,
            input.deviceId,
            input.childProfileId,
            input.eventType,
            input.eventTimestamp.toISOString(),
            input.sourcePackageName,
            input.sourceAppName,
            JSON.stringify(input.payload),
            input.clientRiskScore,
            input.clientRiskLevel,
            JSON.stringify(input.clientRiskCategories),
            JSON.stringify(input.metadata),
            input.moderationStatus,
            now,
          );
        const row = db.prepare(`SELECT * FROM events WHERE event_id = ?`).get(input.eventId)!;
        return { inserted: Number(res.changes) > 0, record: mapEvent(row) };
      },
      async findByEventId(eventId) {
        const row = db.prepare(`SELECT * FROM events WHERE event_id = ?`).get(eventId);
        return row ? mapEvent(row) : null;
      },
      async updateModerationStatus(eventId, status) {
        db.prepare(`UPDATE events SET moderation_status = ? WHERE event_id = ?`).run(
          status,
          eventId,
        );
      },
      async deleteExpiredEvents(before, eventTypes) {
        if (eventTypes.length === 0) return 0;
        const placeholders = eventTypes.map(() => '?').join(', ');
        const res = db
          .prepare(`DELETE FROM events WHERE received_at < ? AND event_type IN (${placeholders})`)
          .run(before.toISOString(), ...eventTypes);
        return Number(res.changes);
      },
      async listEventsByDevice(deviceId, limit) {
        return db
          .prepare(`SELECT * FROM events WHERE device_id = ? ORDER BY event_timestamp DESC LIMIT ?`)
          .all(deviceId, limit)
          .map(mapEvent);
      },
      async listEventsByDevices(params) {
        if (params.deviceIds.length === 0) return [];
        const dPlaceholders = params.deviceIds.map(() => '?').join(', ');
        const values: unknown[] = [...params.deviceIds];
        let sql = `SELECT * FROM events WHERE device_id IN (${dPlaceholders})`;
        if (params.eventTypes && params.eventTypes.length > 0) {
          const tPlaceholders = params.eventTypes.map(() => '?').join(', ');
          sql += ` AND event_type IN (${tPlaceholders})`;
          values.push(...params.eventTypes);
        }
        sql += ` ORDER BY event_timestamp DESC LIMIT ? OFFSET ?`;
        values.push(params.limit, Math.max(0, params.offset ?? 0));
        return db.prepare(sql).all(...values).map(mapEvent);
      },
      async listPendingModerationEventIds(limit = 200) {
        return db
          .prepare(
            `SELECT event_id FROM events
             WHERE moderation_status = 'PENDING'
               AND event_type IN ('TEXT_DETECTED', 'SCREENSHOT_CAPTURED')
             ORDER BY received_at ASC
             LIMIT ?`,
          )
          .all(limit)
          .map((r) => String(r.event_id));
      },
    },
    moderation: {
      async insertResult(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO moderation_results (
             id, event_id, stage, provider, model_name, risk_level,
             categories_json, confidence, reason, recommended_action,
             requires_stage2, requires_parent_notification, latency_ms, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.eventId,
          input.stage,
          input.provider,
          input.modelName,
          input.riskLevel,
          JSON.stringify(input.categories),
          input.confidence,
          input.reason,
          input.recommendedAction,
          input.requiresStage2 ? 1 : 0,
          input.requiresParentNotification ? 1 : 0,
          input.latencyMs,
          now,
        );
        return mapModerationResult(
          db.prepare(`SELECT * FROM moderation_results WHERE id = ?`).get(id)!,
        );
      },
      async listByEventId(eventId) {
        return db
          .prepare(`SELECT * FROM moderation_results WHERE event_id = ? ORDER BY created_at ASC`)
          .all(eventId)
          .map(mapModerationResult);
      },
      async listByEventIds(eventIds) {
        if (eventIds.length === 0) return [];
        const placeholders = eventIds.map(() => '?').join(', ');
        return db
          .prepare(
            `SELECT * FROM moderation_results WHERE event_id IN (${placeholders}) ORDER BY created_at ASC`,
          )
          .all(...eventIds)
          .map(mapModerationResult);
      },
    },
    installedApps: {
      async upsertInstalled(input) {
        const existing = db
          .prepare(`SELECT id FROM installed_apps WHERE device_id = ? AND package_name = ?`)
          .get(input.deviceId, input.packageName);
        const id = existing ? String(existing.id) : generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO installed_apps (
             id, device_id, package_name, app_name, version_name, version_code,
             is_installed, installed_at, uninstalled_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL, ?)
           ON CONFLICT(device_id, package_name) DO UPDATE SET
             app_name = excluded.app_name,
             version_name = COALESCE(excluded.version_name, installed_apps.version_name),
             version_code = COALESCE(excluded.version_code, installed_apps.version_code),
             is_installed = 1,
             installed_at = COALESCE(excluded.installed_at, installed_apps.installed_at),
             uninstalled_at = NULL,
             updated_at = excluded.updated_at`,
        ).run(
          id,
          input.deviceId,
          input.packageName,
          input.appName,
          input.versionName,
          input.versionCode,
          input.installedAt.toISOString(),
          now,
        );
        return mapInstalledApp(
          db
            .prepare(`SELECT * FROM installed_apps WHERE device_id = ? AND package_name = ?`)
            .get(input.deviceId, input.packageName)!,
        );
      },
      async markUninstalled(input) {
        const existing = db
          .prepare(`SELECT id FROM installed_apps WHERE device_id = ? AND package_name = ?`)
          .get(input.deviceId, input.packageName);
        const id = existing ? String(existing.id) : generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO installed_apps (
             id, device_id, package_name, app_name, is_installed, uninstalled_at, updated_at
           ) VALUES (?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(device_id, package_name) DO UPDATE SET
             app_name = excluded.app_name,
             is_installed = 0,
             uninstalled_at = excluded.uninstalled_at,
             updated_at = excluded.updated_at`,
        ).run(id, input.deviceId, input.packageName, input.appName, input.uninstalledAt.toISOString(), now);
        return mapInstalledApp(
          db
            .prepare(`SELECT * FROM installed_apps WHERE device_id = ? AND package_name = ?`)
            .get(input.deviceId, input.packageName)!,
        );
      },
      async listByDevices(params) {
        if (params.deviceIds.length === 0) return [];
        const placeholders = params.deviceIds.map(() => '?').join(', ');
        const sql = params.includeUninstalled
          ? `SELECT * FROM installed_apps WHERE device_id IN (${placeholders}) ORDER BY is_installed DESC, updated_at DESC`
          : `SELECT * FROM installed_apps WHERE device_id IN (${placeholders}) AND is_installed = 1 ORDER BY updated_at DESC`;
        return db.prepare(sql).all(...params.deviceIds).map(mapInstalledApp);
      },
    },
    usage: {
      async upsertAppUsage(input) {
        const existing = db
          .prepare(
            `SELECT * FROM app_usage WHERE device_id = ? AND package_name = ? AND usage_date = ?`,
          )
          .get(input.deviceId, input.packageName, input.usageDate);
        const id = existing ? String(existing.id) : generateUuid();
        const now = new Date().toISOString();
        const totalDurationMs = Math.max(
          existing ? Number(existing.total_duration_ms) : 0,
          input.totalDurationMs,
        );
        const sessionCount = Math.max(
          existing ? Number(existing.session_count) : 0,
          input.sessionCount,
        );
        const longestSessionMs = Math.max(
          existing ? Number(existing.longest_session_ms) : 0,
          input.longestSessionMs,
        );
        const isUnusuallyLong = Boolean(existing?.is_unusually_long) || input.isUnusuallyLong;
        db.prepare(
          `INSERT INTO app_usage (
             id, device_id, child_profile_id, package_name, app_name, usage_date,
             total_duration_ms, session_count, longest_session_ms,
             is_unusually_long, timezone, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id, package_name, usage_date) DO UPDATE SET
             app_name = excluded.app_name,
             total_duration_ms = excluded.total_duration_ms,
             session_count = excluded.session_count,
             longest_session_ms = excluded.longest_session_ms,
             is_unusually_long = excluded.is_unusually_long,
             timezone = excluded.timezone,
             updated_at = excluded.updated_at`,
        ).run(
          id,
          input.deviceId,
          input.childProfileId,
          input.packageName,
          input.appName,
          input.usageDate,
          totalDurationMs,
          sessionCount,
          longestSessionMs,
          isUnusuallyLong ? 1 : 0,
          input.timezone,
          now,
        );
        return mapUsage(
          db
            .prepare(
              `SELECT * FROM app_usage WHERE device_id = ? AND package_name = ? AND usage_date = ?`,
            )
            .get(input.deviceId, input.packageName, input.usageDate)!,
        );
      },
      async queryUsage(params) {
        if (params.deviceIds.length === 0) return [];
        const placeholders = params.deviceIds.map(() => '?').join(', ');
        const values: unknown[] = [...params.deviceIds, params.startDate, params.endDate];
        let sql = `SELECT * FROM app_usage WHERE device_id IN (${placeholders}) AND usage_date >= ? AND usage_date <= ?`;
        if (params.childProfileId) {
          sql += ` AND child_profile_id = ?`;
          values.push(params.childProfileId);
        }
        sql += ` ORDER BY usage_date DESC, total_duration_ms DESC`;
        return db.prepare(sql).all(...values).map(mapUsage);
      },
    },
    alerts: {
      async createAlert(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO alerts (
             id, user_id, child_profile_id, device_id, event_id,
             category, risk_level, title, reason, recommended_action, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNREAD', ?)`,
        ).run(
          id,
          input.userId,
          input.childProfileId,
          input.deviceId,
          input.eventId,
          input.category,
          input.riskLevel,
          input.title,
          input.reason,
          input.recommendedAction,
          now,
        );
        return mapAlert(db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(id)!);
      },
      async listAlertsByUser(userId, limit, offset = 0) {
        return db
          .prepare(`SELECT * FROM alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`)
          .all(userId, limit, Math.max(0, offset))
          .map(mapAlert);
      },
      async findAlertByIdForUser(alertId, userId) {
        const row = db
          .prepare(`SELECT * FROM alerts WHERE id = ? AND user_id = ?`)
          .get(alertId, userId);
        return row ? mapAlert(row) : null;
      },
      async updateAlertStatus(alertId, userId, status) {
        const now = new Date().toISOString();
        const res = db
          .prepare(
            `UPDATE alerts SET status = ?, acknowledged_at = ? WHERE id = ? AND user_id = ?`,
          )
          .run(status, now, alertId, userId);
        if (Number(res.changes) === 0) return null;
        return mapAlert(db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(alertId)!);
      },
    },
    notifications: {
      async insertLog(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO notification_logs (
             id, alert_id, channel, delivery_status, provider_message_id,
             error_message, sent_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.alertId,
          input.channel,
          input.deliveryStatus,
          input.providerMessageId ?? null,
          input.errorMessage ?? null,
          input.sentAt ? input.sentAt.toISOString() : null,
          now,
        );
        return mapNotificationLog(
          db.prepare(`SELECT * FROM notification_logs WHERE id = ?`).get(id)!,
        );
      },
      async listLogsByAlertId(alertId) {
        return db
          .prepare(`SELECT * FROM notification_logs WHERE alert_id = ? ORDER BY created_at DESC`)
          .all(alertId)
          .map(mapNotificationLog);
      },
      async upsertPushToken(userId, token, platform) {
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO push_tokens (token, user_id, platform, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(token) DO UPDATE SET
             user_id = excluded.user_id,
             platform = excluded.platform,
             updated_at = excluded.updated_at`,
        ).run(token, userId, platform, now);
      },
      async listPushTokensByUser(userId) {
        return db
          .prepare(`SELECT token FROM push_tokens WHERE user_id = ?`)
          .all(userId)
          .map((r) => String(r.token));
      },
    },
    audit: {
      async record(input) {
        const id = generateUuid();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO audit_logs (
             id, user_id, actor_type, actor_id, action,
             resource_type, resource_id, details_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.userId,
          input.actorType,
          input.actorId,
          input.action,
          input.resourceType ?? null,
          input.resourceId ?? null,
          JSON.stringify(input.details ?? {}),
          now,
        );
        return mapAuditLog(db.prepare(`SELECT * FROM audit_logs WHERE id = ?`).get(id)!);
      },
    },
    async close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
