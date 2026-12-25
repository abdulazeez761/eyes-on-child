import type pg from 'pg';
import type {
  IAlertRepository,
  IAuditRepository,
  IAuthRepository,
  IDeviceRepository,
  IEventRepository,
  IInstalledAppsRepository,
  IModerationRepository,
  INotificationRepository,
  InsertEventInput,
  IProfileRepository,
  IUsageRepository,
  RepositoryBundle,
} from '../repositories.js';
import type {
  AlertRecord,
  AppUsageRecord,
  AuditLogRecord,
  ChildProfileRecord,
  ConnectivityStatus,
  DevicePermissionRecord,
  DeviceRecord,
  EventRecord,
  InstalledAppRecord,
  ModerationResultRecord,
  NotificationLogRecord,
  PairingCodeRecord,
  RefreshTokenRecord,
  SubjectType,
  UserRecord,
} from '../types.js';

function mapUser(row: Record<string, unknown>): UserRecord {
  return {
    id: row.id as string,
    email: row.email as string,
    passwordHash: row.password_hash as string,
    fullName: row.full_name as string,
    role: row.role as UserRecord['role'],
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapProfile(row: Record<string, unknown>): ChildProfileRecord {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    displayName: row.display_name as string,
    birthYear: row.birth_year === null ? null : Number(row.birth_year),
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapDevice(row: Record<string, unknown>): DeviceRecord {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    childProfileId: row.child_profile_id as string,
    deviceName: row.device_name as string,
    manufacturer: (row.manufacturer as string | null) ?? null,
    model: (row.model as string | null) ?? null,
    androidVersion: Number(row.android_version),
    appVersion: row.app_version as string,
    status: row.status as DeviceRecord['status'],
    connectivityStatus: row.connectivity_status as DeviceRecord['connectivityStatus'],
    monitoringActive: Boolean(row.monitoring_active),
    lastHeartbeatAt: row.last_heartbeat_at ? new Date(row.last_heartbeat_at as string) : null,
    lastSyncAt: row.last_sync_at ? new Date(row.last_sync_at as string) : null,
    batteryPercent: row.battery_percent === null ? null : Number(row.battery_percent),
    isCharging: row.is_charging === null ? null : Boolean(row.is_charging),
    networkType: (row.network_type as string | null) ?? null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapPermission(row: Record<string, unknown>): DevicePermissionRecord {
  return {
    id: row.id as string,
    deviceId: row.device_id as string,
    permissionName: row.permission_name as string,
    isGranted: Boolean(row.is_granted),
    checkedAt: new Date(row.checked_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapUsage(row: Record<string, unknown>): AppUsageRecord {
  const dateVal = row.usage_date;
  const usageDate =
    dateVal instanceof Date ? dateVal.toISOString().slice(0, 10) : String(dateVal).slice(0, 10);
  return {
    id: row.id as string,
    deviceId: row.device_id as string,
    childProfileId: row.child_profile_id as string,
    packageName: row.package_name as string,
    appName: row.app_name as string,
    usageDate,
    totalDurationMs: Number(row.total_duration_ms),
    sessionCount: Number(row.session_count),
    longestSessionMs: Number(row.longest_session_ms),
    isUnusuallyLong: Boolean(row.is_unusually_long),
    timezone: row.timezone as string,
    updatedAt: new Date(row.updated_at as string),
  };
}

function mapEvent(row: Record<string, unknown>): EventRecord {
  return {
    id: row.id as string,
    eventId: row.event_id as string,
    schemaVersion: row.schema_version as string,
    deviceId: row.device_id as string,
    childProfileId: row.child_profile_id as string,
    eventType: row.event_type as EventRecord['eventType'],
    eventTimestamp: new Date(row.event_timestamp as string),
    sourcePackageName: (row.source_package_name as string | null) ?? null,
    sourceAppName: (row.source_app_name as string | null) ?? null,
    payload: (row.payload as Record<string, unknown>) ?? {},
    clientRiskScore: row.client_risk_score === null ? null : Number(row.client_risk_score),
    clientRiskLevel: (row.client_risk_level as EventRecord['clientRiskLevel']) ?? null,
    clientRiskCategories: Array.isArray(row.client_risk_categories)
      ? (row.client_risk_categories as string[])
      : [],
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    moderationStatus: row.moderation_status as EventRecord['moderationStatus'],
    receivedAt: new Date(row.received_at as string),
  };
}

function mapRefreshToken(row: Record<string, unknown>): RefreshTokenRecord {
  return {
    id: row.id as string,
    tokenHash: (row.token_hash as string).trim(),
    familyId: row.family_id as string,
    subjectType: row.subject_type as SubjectType,
    subjectId: row.subject_id as string,
    expiresAt: new Date(row.expires_at as string),
    revokedAt: row.revoked_at ? new Date(row.revoked_at as string) : null,
    replacedById: (row.replaced_by_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string),
  };
}

function mapPairingCode(row: Record<string, unknown>): PairingCodeRecord {
  return {
    id: row.id as string,
    codeHash: (row.code_hash as string).trim(),
    userId: row.user_id as string,
    childProfileId: row.child_profile_id as string,
    expiresAt: new Date(row.expires_at as string),
    usedAt: row.used_at ? new Date(row.used_at as string) : null,
    usedByDeviceId: (row.used_by_device_id as string | null) ?? null,
    createdAt: new Date(row.created_at as string),
  };
}

function mapModerationResult(row: Record<string, unknown>): ModerationResultRecord {
  return {
    id: row.id as string,
    eventId: row.event_id as string,
    stage: row.stage as ModerationResultRecord['stage'],
    provider: row.provider as string,
    modelName: (row.model_name as string | null) ?? null,
    riskLevel: row.risk_level as ModerationResultRecord['riskLevel'],
    categories: Array.isArray(row.categories) ? (row.categories as string[]) : [],
    confidence: Number(row.confidence),
    reason: (row.reason as string | null) ?? null,
    recommendedAction: (row.recommended_action as string | null) ?? null,
    requiresStage2: Boolean(row.requires_stage_2),
    requiresParentNotification: Boolean(row.requires_parent_notification),
    latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
    createdAt: new Date(row.created_at as string),
  };
}

function mapNotificationLog(row: Record<string, unknown>): NotificationLogRecord {
  return {
    id: row.id as string,
    alertId: row.alert_id as string,
    channel: row.channel as NotificationLogRecord['channel'],
    deliveryStatus: row.delivery_status as NotificationLogRecord['deliveryStatus'],
    providerMessageId: (row.provider_message_id as string | null) ?? null,
    errorMessage: (row.error_message as string | null) ?? null,
    sentAt: row.sent_at ? new Date(row.sent_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

function mapAlert(row: Record<string, unknown>): AlertRecord {
  return {
    id: row.id as string,
    userId: row.user_id as string,
    childProfileId: row.child_profile_id as string,
    deviceId: row.device_id as string,
    eventId: (row.event_id as string | null) ?? null,
    category: row.category as string,
    riskLevel: row.risk_level as AlertRecord['riskLevel'],
    title: row.title as string,
    reason: row.reason as string,
    recommendedAction: (row.recommended_action as string | null) ?? null,
    status: row.status as AlertRecord['status'],
    createdAt: new Date(row.created_at as string),
    acknowledgedAt: row.acknowledged_at ? new Date(row.acknowledged_at as string) : null,
  };
}

export function createPgRepositories(pool: pg.Pool): RepositoryBundle {
  const auth: IAuthRepository = {
    async createUser(input) {
      const res = await pool.query(
        `INSERT INTO users (email, password_hash, full_name)
         VALUES ($1, $2, $3) RETURNING *`,
        [input.email.toLowerCase(), input.passwordHash, input.fullName],
      );
      return mapUser(res.rows[0]);
    },
    async findUserByEmail(email) {
      const res = await pool.query(`SELECT * FROM users WHERE email = $1`, [email.toLowerCase()]);
      return res.rowCount ? mapUser(res.rows[0]) : null;
    },
    async findUserById(id) {
      const res = await pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
      return res.rowCount ? mapUser(res.rows[0]) : null;
    },
    async deleteUser(userId) {
      await pool.query(
        `DELETE FROM refresh_tokens
         WHERE (subject_type = 'PARENT' AND subject_id = $1)
            OR (subject_type = 'DEVICE' AND subject_id IN (SELECT id FROM devices WHERE user_id = $1))`,
        [userId],
      );
      const res = await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
      return (res.rowCount ?? 0) > 0;
    },
    async deleteExpiredRefreshTokens(before) {
      const res = await pool.query(`DELETE FROM refresh_tokens WHERE expires_at < $1`, [before]);
      return res.rowCount ?? 0;
    },
    async createRefreshToken(input) {
      const res = await pool.query(
        `INSERT INTO refresh_tokens (id, token_hash, family_id, subject_type, subject_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [
          input.id,
          input.tokenHash,
          input.familyId,
          input.subjectType,
          input.subjectId,
          input.expiresAt,
        ],
      );
      return mapRefreshToken(res.rows[0]);
    },
    async findRefreshTokenByHash(tokenHash) {
      const res = await pool.query(`SELECT * FROM refresh_tokens WHERE token_hash = $1`, [
        tokenHash,
      ]);
      return res.rowCount ? mapRefreshToken(res.rows[0]) : null;
    },
    async revokeRefreshToken(id, replacedById) {
      await pool.query(
        `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()), replaced_by_id = COALESCE($2, replaced_by_id) WHERE id = $1`,
        [id, replacedById ?? null],
      );
    },
    async revokeRefreshTokenFamily(familyId) {
      await pool.query(
        `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE family_id = $1`,
        [familyId],
      );
    },
    async revokeAllSubjectRefreshTokens(subjectType, subjectId) {
      await pool.query(
        `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE subject_type = $1 AND subject_id = $2`,
        [subjectType, subjectId],
      );
    },
  };

  const profiles: IProfileRepository = {
    async createProfile(input) {
      const res = await pool.query(
        `INSERT INTO child_profiles (user_id, display_name, birth_year)
         VALUES ($1, $2, $3) RETURNING *`,
        [input.userId, input.displayName, input.birthYear],
      );
      return mapProfile(res.rows[0]);
    },
    async listProfilesByUser(userId) {
      const res = await pool.query(
        `SELECT * FROM child_profiles WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId],
      );
      return res.rows.map(mapProfile);
    },
    async findProfileById(id, userId) {
      const res = await pool.query(
        `SELECT * FROM child_profiles WHERE id = $1 AND user_id = $2`,
        [id, userId],
      );
      return res.rowCount ? mapProfile(res.rows[0]) : null;
    },
    async updateProfile(id, userId, input) {
      const res = await pool.query(
        `UPDATE child_profiles
         SET display_name = COALESCE($3, display_name),
             birth_year = CASE WHEN $4::boolean THEN $5 ELSE birth_year END,
             updated_at = NOW()
         WHERE id = $1 AND user_id = $2 RETURNING *`,
        [
          id,
          userId,
          input.displayName ?? null,
          input.birthYear !== undefined,
          input.birthYear ?? null,
        ],
      );
      return res.rowCount ? mapProfile(res.rows[0]) : null;
    },
    async deleteProfile(id, userId) {
      const res = await pool.query(`DELETE FROM child_profiles WHERE id = $1 AND user_id = $2`, [
        id,
        userId,
      ]);
      return (res.rowCount ?? 0) > 0;
    },
  };

  const devices: IDeviceRepository = {
    async createPairingCode(input) {
      const res = await pool.query(
        `INSERT INTO pairing_codes (code_hash, user_id, child_profile_id, expires_at)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [input.codeHash, input.userId, input.childProfileId, input.expiresAt],
      );
      return mapPairingCode(res.rows[0]);
    },
    async findPairingCodeByHash(codeHash) {
      const res = await pool.query(`SELECT * FROM pairing_codes WHERE code_hash = $1`, [codeHash]);
      return res.rowCount ? mapPairingCode(res.rows[0]) : null;
    },
    async markPairingCodeUsed(id, deviceId) {
      const res = await pool.query(
        `UPDATE pairing_codes SET used_at = NOW(), used_by_device_id = $2
         WHERE id = $1 AND used_at IS NULL AND expires_at > NOW()`,
        [id, deviceId],
      );
      return (res.rowCount ?? 0) > 0;
    },
    async createDevice(input) {
      const res = await pool.query(
        `INSERT INTO devices (user_id, child_profile_id, device_name, manufacturer, model, android_version, app_version, connectivity_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ONLINE') RETURNING *`,
        [
          input.userId,
          input.childProfileId,
          input.deviceName,
          input.manufacturer,
          input.model,
          input.androidVersion,
          input.appVersion,
        ],
      );
      return mapDevice(res.rows[0]);
    },
    async listDevicesByUser(userId) {
      const res = await pool.query(
        `SELECT * FROM devices WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId],
      );
      return res.rows.map(mapDevice);
    },
    async listActiveDevices() {
      const res = await pool.query(`SELECT * FROM devices WHERE status = 'ACTIVE'`);
      return res.rows.map(mapDevice);
    },
    async findDeviceById(deviceId) {
      const res = await pool.query(`SELECT * FROM devices WHERE id = $1`, [deviceId]);
      return res.rowCount ? mapDevice(res.rows[0]) : null;
    },
    async findDeviceByIdForUser(deviceId, userId) {
      const res = await pool.query(`SELECT * FROM devices WHERE id = $1 AND user_id = $2`, [
        deviceId,
        userId,
      ]);
      return res.rowCount ? mapDevice(res.rows[0]) : null;
    },
    async revokeDevice(deviceId, userId) {
      const res = await pool.query(
        `UPDATE devices SET status = 'REVOKED', revoked_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND user_id = $2 RETURNING *`,
        [deviceId, userId],
      );
      return res.rowCount ? mapDevice(res.rows[0]) : null;
    },
    async updateHeartbeat(input) {
      const res = await pool.query(
        `UPDATE devices
         SET app_version = $2,
             android_version = $3,
             battery_percent = $4,
             is_charging = $5,
             network_type = $6,
             last_sync_at = COALESCE($7, last_sync_at),
             monitoring_active = $8,
             last_heartbeat_at = $9,
             connectivity_status = 'ONLINE',
             updated_at = NOW()
         WHERE id = $1 AND status = 'ACTIVE' RETURNING *`,
        [
          input.deviceId,
          input.appVersion,
          input.androidVersion,
          input.batteryPercent,
          input.isCharging,
          input.networkType,
          input.lastSyncAt,
          input.monitoringActive,
          input.heartbeatAt,
        ],
      );
      return res.rowCount ? mapDevice(res.rows[0]) : null;
    },
    async updateConnectivityStatus(deviceId: string, status: ConnectivityStatus) {
      await pool.query(
        `UPDATE devices SET connectivity_status = $2, updated_at = NOW() WHERE id = $1`,
        [deviceId, status],
      );
    },
    async upsertPermission(input) {
      const res = await pool.query(
        `INSERT INTO device_permissions (device_id, permission_name, is_granted, checked_at, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (device_id, permission_name)
         DO UPDATE SET is_granted = EXCLUDED.is_granted, checked_at = EXCLUDED.checked_at, updated_at = NOW()
         RETURNING *`,
        [input.deviceId, input.permissionName, input.isGranted, input.checkedAt],
      );
      return mapPermission(res.rows[0]);
    },
    async listPermissionsByDevice(deviceId) {
      const res = await pool.query(
        `SELECT * FROM device_permissions WHERE device_id = $1 ORDER BY permission_name ASC`,
        [deviceId],
      );
      return res.rows.map(mapPermission);
    },
  };

  const events: IEventRepository = {
    async insertEventIdempotent(input: InsertEventInput) {
      const res = await pool.query(
        `INSERT INTO events (
           event_id, schema_version, device_id, child_profile_id, event_type, event_timestamp,
           source_package_name, source_app_name, payload, client_risk_score, client_risk_level,
           client_risk_categories, metadata, moderation_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb,$13::jsonb,$14)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING *`,
        [
          input.eventId,
          input.schemaVersion,
          input.deviceId,
          input.childProfileId,
          input.eventType,
          input.eventTimestamp,
          input.sourcePackageName,
          input.sourceAppName,
          JSON.stringify(input.payload),
          input.clientRiskScore,
          input.clientRiskLevel,
          JSON.stringify(input.clientRiskCategories),
          JSON.stringify(input.metadata),
          input.moderationStatus,
        ],
      );
      if ((res.rowCount ?? 0) > 0) {
        return { inserted: true, record: mapEvent(res.rows[0]) };
      }
      const existing = await pool.query(`SELECT * FROM events WHERE event_id = $1`, [input.eventId]);
      return { inserted: false, record: mapEvent(existing.rows[0]) };
    },
    async findByEventId(eventId) {
      const res = await pool.query(`SELECT * FROM events WHERE event_id = $1`, [eventId]);
      return res.rowCount ? mapEvent(res.rows[0]) : null;
    },
    async updateModerationStatus(eventId, status) {
      await pool.query(`UPDATE events SET moderation_status = $2 WHERE event_id = $1`, [
        eventId,
        status,
      ]);
    },
    async deleteExpiredEvents(before, eventTypes) {
      if (eventTypes.length === 0) return 0;
      const res = await pool.query(
        `DELETE FROM events WHERE received_at < $1 AND event_type = ANY($2::varchar[])`,
        [before, eventTypes],
      );
      return res.rowCount ?? 0;
    },
    async listEventsByDevice(deviceId, limit) {
      const res = await pool.query(
        `SELECT * FROM events WHERE device_id = $1 ORDER BY event_timestamp DESC LIMIT $2`,
        [deviceId, limit],
      );
      return res.rows.map(mapEvent);
    },
    async listEventsByDevices(params) {
      if (params.deviceIds.length === 0) return [];
      const values: unknown[] = [params.deviceIds];
      let query = `SELECT * FROM events WHERE device_id = ANY($1::uuid[])`;
      if (params.eventTypes && params.eventTypes.length > 0) {
        values.push(params.eventTypes);
        query += ` AND event_type = ANY($2::varchar[])`;
      }
      values.push(params.limit);
      values.push(Math.max(0, params.offset ?? 0));
      query += ` ORDER BY event_timestamp DESC LIMIT $${values.length - 1} OFFSET $${values.length}`;
      const res = await pool.query(query, values);
      return res.rows.map(mapEvent);
    },
    async listPendingModerationEventIds(limit = 200) {
      const res = await pool.query(
        `SELECT event_id FROM events
         WHERE moderation_status = 'PENDING'
           AND event_type IN ('TEXT_DETECTED', 'SCREENSHOT_CAPTURED')
         ORDER BY received_at ASC
         LIMIT $1`,
        [limit],
      );
      return res.rows.map((r) => String(r.event_id));
    },
  };

  const mapInstalledApp = (row: Record<string, unknown>): InstalledAppRecord => ({
    id: row.id as string,
    deviceId: row.device_id as string,
    packageName: row.package_name as string,
    appName: row.app_name as string,
    versionName: (row.version_name as string | null) ?? null,
    versionCode: row.version_code === null ? null : Number(row.version_code),
    isInstalled: Boolean(row.is_installed),
    installedAt: row.installed_at ? new Date(row.installed_at as string) : null,
    uninstalledAt: row.uninstalled_at ? new Date(row.uninstalled_at as string) : null,
    updatedAt: new Date(row.updated_at as string),
  });

  const installedApps: IInstalledAppsRepository = {
    async upsertInstalled(input) {
      const res = await pool.query(
        `INSERT INTO installed_apps (
           device_id, package_name, app_name, version_name, version_code,
           is_installed, installed_at, uninstalled_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,TRUE,$6,NULL,NOW())
         ON CONFLICT (device_id, package_name)
         DO UPDATE SET
           app_name = EXCLUDED.app_name,
           version_name = COALESCE(EXCLUDED.version_name, installed_apps.version_name),
           version_code = COALESCE(EXCLUDED.version_code, installed_apps.version_code),
           is_installed = TRUE,
           installed_at = COALESCE(EXCLUDED.installed_at, installed_apps.installed_at),
           uninstalled_at = NULL,
           updated_at = NOW()
         RETURNING *`,
        [
          input.deviceId,
          input.packageName,
          input.appName,
          input.versionName,
          input.versionCode,
          input.installedAt,
        ],
      );
      return mapInstalledApp(res.rows[0]);
    },
    async markUninstalled(input) {
      const res = await pool.query(
        `INSERT INTO installed_apps (
           device_id, package_name, app_name, is_installed, uninstalled_at, updated_at
         ) VALUES ($1,$2,$3,FALSE,$4,NOW())
         ON CONFLICT (device_id, package_name)
         DO UPDATE SET
           app_name = EXCLUDED.app_name,
           is_installed = FALSE,
           uninstalled_at = EXCLUDED.uninstalled_at,
           updated_at = NOW()
         RETURNING *`,
        [input.deviceId, input.packageName, input.appName, input.uninstalledAt],
      );
      return mapInstalledApp(res.rows[0]);
    },
    async listByDevices(params) {
      if (params.deviceIds.length === 0) return [];
      const query = params.includeUninstalled
        ? `SELECT * FROM installed_apps WHERE device_id = ANY($1::uuid[]) ORDER BY is_installed DESC, updated_at DESC`
        : `SELECT * FROM installed_apps WHERE device_id = ANY($1::uuid[]) AND is_installed = TRUE ORDER BY app_name ASC`;
      const res = await pool.query(query, [params.deviceIds]);
      return res.rows.map(mapInstalledApp);
    },
  };

  const usage: IUsageRepository = {
    async upsertAppUsage(input) {
      const res = await pool.query(
        `INSERT INTO app_usage (
           device_id, child_profile_id, package_name, app_name, usage_date,
           total_duration_ms, session_count, longest_session_ms, is_unusually_long, timezone, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
         ON CONFLICT (device_id, package_name, usage_date)
         DO UPDATE SET
           app_name = EXCLUDED.app_name,
           total_duration_ms = GREATEST(app_usage.total_duration_ms, EXCLUDED.total_duration_ms),
           session_count = GREATEST(app_usage.session_count, EXCLUDED.session_count),
           longest_session_ms = GREATEST(app_usage.longest_session_ms, EXCLUDED.longest_session_ms),
           is_unusually_long = (app_usage.is_unusually_long OR EXCLUDED.is_unusually_long),
           timezone = EXCLUDED.timezone,
           updated_at = NOW()
         RETURNING *`,
        [
          input.deviceId,
          input.childProfileId,
          input.packageName,
          input.appName,
          input.usageDate,
          input.totalDurationMs,
          input.sessionCount,
          input.longestSessionMs,
          input.isUnusuallyLong,
          input.timezone,
        ],
      );
      return mapUsage(res.rows[0]);
    },
    async queryUsage(params) {
      if (params.deviceIds.length === 0) return [];
      const values: unknown[] = [params.deviceIds, params.startDate, params.endDate];
      let query = `
        SELECT * FROM app_usage
        WHERE device_id = ANY($1::uuid[])
          AND usage_date >= $2::date
          AND usage_date <= $3::date
      `;
      if (params.childProfileId) {
        values.push(params.childProfileId);
        query += ` AND child_profile_id = $4::uuid`;
      }
      query += ` ORDER BY usage_date DESC, total_duration_ms DESC`;
      const res = await pool.query(query, values);
      return res.rows.map(mapUsage);
    },
  };

  const moderation: IModerationRepository = {
    async insertResult(input) {
      const res = await pool.query(
        `INSERT INTO moderation_results (
           event_id, stage, provider, model_name, risk_level, categories, confidence,
           reason, recommended_action, requires_stage_2, requires_parent_notification, latency_ms
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [
          input.eventId,
          input.stage,
          input.provider,
          input.modelName,
          input.riskLevel,
          JSON.stringify(input.categories),
          input.confidence,
          input.reason,
          input.recommendedAction,
          input.requiresStage2,
          input.requiresParentNotification,
          input.latencyMs,
        ],
      );
      return mapModerationResult(res.rows[0]);
    },
    async listByEventId(eventId) {
      const res = await pool.query(
        `SELECT * FROM moderation_results WHERE event_id = $1 ORDER BY created_at ASC`,
        [eventId],
      );
      return res.rows.map(mapModerationResult);
    },
    async listByEventIds(eventIds) {
      if (eventIds.length === 0) return [];
      const res = await pool.query(
        `SELECT * FROM moderation_results WHERE event_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
        [eventIds],
      );
      return res.rows.map(mapModerationResult);
    },
  };

  const alerts: IAlertRepository = {
    async createAlert(input) {
      const res = await pool.query(
        `INSERT INTO alerts (
           user_id, child_profile_id, device_id, event_id, category, risk_level,
           title, reason, recommended_action, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'UNREAD') RETURNING *`,
        [
          input.userId,
          input.childProfileId,
          input.deviceId,
          input.eventId,
          input.category,
          input.riskLevel,
          input.title,
          input.reason,
          input.recommendedAction,
        ],
      );
      return mapAlert(res.rows[0]);
    },
    async listAlertsByUser(userId, limit, offset = 0) {
      const res = await pool.query(
        `SELECT * FROM alerts WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [userId, limit, Math.max(0, offset)],
      );
      return res.rows.map(mapAlert);
    },
    async findAlertByIdForUser(alertId, userId) {
      const res = await pool.query(`SELECT * FROM alerts WHERE id = $1 AND user_id = $2`, [
        alertId,
        userId,
      ]);
      return res.rowCount ? mapAlert(res.rows[0]) : null;
    },
    async updateAlertStatus(alertId, userId, status) {
      const res = await pool.query(
        `UPDATE alerts SET status = $3, acknowledged_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING *`,
        [alertId, userId, status],
      );
      return res.rowCount ? mapAlert(res.rows[0]) : null;
    },
  };

  const notifications: INotificationRepository = {
    async insertLog(input) {
      const res = await pool.query(
        `INSERT INTO notification_logs (alert_id, channel, delivery_status, provider_message_id, error_message, sent_at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [
          input.alertId,
          input.channel,
          input.deliveryStatus,
          input.providerMessageId ?? null,
          input.errorMessage ?? null,
          input.sentAt ?? null,
        ],
      );
      return mapNotificationLog(res.rows[0]);
    },
    async listLogsByAlertId(alertId) {
      const res = await pool.query(
        `SELECT * FROM notification_logs WHERE alert_id = $1 ORDER BY created_at DESC`,
        [alertId],
      );
      return res.rows.map(mapNotificationLog);
    },
    async upsertPushToken(userId, token, platform) {
      await pool.query(
        `INSERT INTO parent_push_tokens (user_id, token, platform, updated_at)
         VALUES ($1,$2,$3,NOW())
         ON CONFLICT (token)
         DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, updated_at = NOW()`,
        [userId, token, platform],
      );
    },
    async listPushTokensByUser(userId) {
      const res = await pool.query(
        `SELECT token FROM parent_push_tokens WHERE user_id = $1`,
        [userId],
      );
      return res.rows.map((r) => r.token as string);
    },
  };

  const audit: IAuditRepository = {
    async record(input) {
      const res = await pool.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_id, action, resource_type, resource_id, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`,
        [
          input.userId,
          input.actorType,
          input.actorId,
          input.action,
          input.resourceType ?? null,
          input.resourceId ?? null,
          JSON.stringify(input.details ?? {}),
        ],
      );
      const row = res.rows[0];
      return {
        id: row.id as string,
        userId: (row.user_id as string | null) ?? null,
        actorType: row.actor_type as AuditLogRecord['actorType'],
        actorId: (row.actor_id as string | null) ?? null,
        action: row.action as string,
        resourceType: (row.resource_type as string | null) ?? null,
        resourceId: (row.resource_id as string | null) ?? null,
        details: (row.details as Record<string, unknown>) ?? {},
        createdAt: new Date(row.created_at as string),
      };
    },
  };

  return {
    storageType: 'postgres',
    auth,
    profiles,
    devices,
    events,
    moderation,
    installedApps,
    usage,
    alerts,
    notifications,
    audit,
    close: async () => {
      await pool.end();
    },
  };
}
