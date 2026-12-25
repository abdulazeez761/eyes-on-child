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
} from './types.js';

export interface IAuthRepository {
  createUser(input: {
    email: string;
    passwordHash: string;
    fullName: string;
  }): Promise<UserRecord>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  deleteUser(userId: string): Promise<boolean>;
  deleteExpiredRefreshTokens(before: Date): Promise<number>;
  createRefreshToken(input: {
    id: string;
    tokenHash: string;
    familyId: string;
    subjectType: SubjectType;
    subjectId: string;
    expiresAt: Date;
  }): Promise<RefreshTokenRecord>;
  findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  revokeRefreshToken(id: string, replacedById?: string): Promise<void>;
  revokeRefreshTokenFamily(familyId: string): Promise<void>;
  revokeAllSubjectRefreshTokens(subjectType: SubjectType, subjectId: string): Promise<void>;
}

export interface IProfileRepository {
  createProfile(input: {
    userId: string;
    displayName: string;
    birthYear: number | null;
  }): Promise<ChildProfileRecord>;
  listProfilesByUser(userId: string): Promise<ChildProfileRecord[]>;
  findProfileById(id: string, userId: string): Promise<ChildProfileRecord | null>;
  updateProfile(
    id: string,
    userId: string,
    input: { displayName?: string; birthYear?: number | null },
  ): Promise<ChildProfileRecord | null>;
  deleteProfile(id: string, userId: string): Promise<boolean>;
}

export interface IDeviceRepository {
  createPairingCode(input: {
    codeHash: string;
    userId: string;
    childProfileId: string;
    expiresAt: Date;
  }): Promise<PairingCodeRecord>;
  findPairingCodeByHash(codeHash: string): Promise<PairingCodeRecord | null>;
  markPairingCodeUsed(id: string, deviceId: string): Promise<boolean>;
  createDevice(input: {
    userId: string;
    childProfileId: string;
    deviceName: string;
    manufacturer: string | null;
    model: string | null;
    androidVersion: number;
    appVersion: string;
  }): Promise<DeviceRecord>;
  listDevicesByUser(userId: string): Promise<DeviceRecord[]>;
  listActiveDevices(): Promise<DeviceRecord[]>;
  findDeviceById(deviceId: string): Promise<DeviceRecord | null>;
  findDeviceByIdForUser(deviceId: string, userId: string): Promise<DeviceRecord | null>;
  revokeDevice(deviceId: string, userId: string): Promise<DeviceRecord | null>;
  updateHeartbeat(input: {
    deviceId: string;
    appVersion: string;
    androidVersion: number;
    batteryPercent: number | null;
    isCharging: boolean | null;
    networkType: string | null;
    lastSyncAt: Date | null;
    monitoringActive: boolean;
    heartbeatAt: Date;
  }): Promise<DeviceRecord | null>;
  updateConnectivityStatus(deviceId: string, status: ConnectivityStatus): Promise<void>;
  upsertPermission(input: {
    deviceId: string;
    permissionName: string;
    isGranted: boolean;
    checkedAt: Date;
  }): Promise<DevicePermissionRecord>;
  listPermissionsByDevice(deviceId: string): Promise<DevicePermissionRecord[]>;
}

export interface InsertEventInput {
  eventId: string;
  schemaVersion: string;
  deviceId: string;
  childProfileId: string;
  eventType: EventType;
  eventTimestamp: Date;
  sourcePackageName: string | null;
  sourceAppName: string | null;
  payload: Record<string, unknown>;
  clientRiskScore: number | null;
  clientRiskLevel: RiskLevel | null;
  clientRiskCategories: string[];
  metadata: Record<string, unknown>;
  moderationStatus: ModerationStatus;
}

export interface IEventRepository {
  insertEventIdempotent(input: InsertEventInput): Promise<{ inserted: boolean; record: EventRecord }>;
  findByEventId(eventId: string): Promise<EventRecord | null>;
  updateModerationStatus(eventId: string, status: ModerationStatus): Promise<void>;
  deleteExpiredEvents(before: Date, eventTypes: EventType[]): Promise<number>;
  listEventsByDevice(deviceId: string, limit: number): Promise<EventRecord[]>;
  listEventsByDevices(params: {
    deviceIds: string[];
    eventTypes?: EventType[];
    limit: number;
    offset?: number;
  }): Promise<EventRecord[]>;
  listPendingModerationEventIds(limit?: number): Promise<string[]>;
}

export interface IModerationRepository {
  insertResult(input: {
    eventId: string;
    stage: 'STAGE_1' | 'STAGE_2';
    provider: string;
    modelName: string | null;
    riskLevel: RiskLevel;
    categories: string[];
    confidence: number;
    reason: string | null;
    recommendedAction: string | null;
    requiresStage2: boolean;
    requiresParentNotification: boolean;
    latencyMs: number | null;
  }): Promise<ModerationResultRecord>;
  listByEventId(eventId: string): Promise<ModerationResultRecord[]>;
  listByEventIds(eventIds: string[]): Promise<ModerationResultRecord[]>;
}

export interface IInstalledAppsRepository {
  upsertInstalled(input: {
    deviceId: string;
    packageName: string;
    appName: string;
    versionName: string | null;
    versionCode: number | null;
    installedAt: Date;
  }): Promise<InstalledAppRecord>;
  markUninstalled(input: {
    deviceId: string;
    packageName: string;
    appName: string;
    uninstalledAt: Date;
  }): Promise<InstalledAppRecord>;
  listByDevices(params: {
    deviceIds: string[];
    includeUninstalled?: boolean;
  }): Promise<InstalledAppRecord[]>;
}

export interface IUsageRepository {
  upsertAppUsage(input: {
    deviceId: string;
    childProfileId: string;
    packageName: string;
    appName: string;
    usageDate: string;
    totalDurationMs: number;
    sessionCount: number;
    longestSessionMs: number;
    isUnusuallyLong: boolean;
    timezone: string;
  }): Promise<AppUsageRecord>;
  queryUsage(params: {
    deviceIds: string[];
    startDate: string;
    endDate: string;
    childProfileId?: string;
  }): Promise<AppUsageRecord[]>;
}

export interface IAlertRepository {
  createAlert(input: {
    userId: string;
    childProfileId: string;
    deviceId: string;
    eventId: string | null;
    category: string;
    riskLevel: RiskLevel;
    title: string;
    reason: string;
    recommendedAction: string | null;
  }): Promise<AlertRecord>;
  listAlertsByUser(userId: string, limit: number, offset?: number): Promise<AlertRecord[]>;
  findAlertByIdForUser(alertId: string, userId: string): Promise<AlertRecord | null>;
  updateAlertStatus(
    alertId: string,
    userId: string,
    status: 'ACKNOWLEDGED' | 'DISMISSED',
  ): Promise<AlertRecord | null>;
}

export interface INotificationRepository {
  insertLog(input: {
    alertId: string;
    channel: 'FCM' | 'TELEGRAM';
    deliveryStatus: 'QUEUED' | 'SENT' | 'FAILED';
    providerMessageId?: string | null;
    errorMessage?: string | null;
    sentAt?: Date | null;
  }): Promise<NotificationLogRecord>;
  listLogsByAlertId(alertId: string): Promise<NotificationLogRecord[]>;
  upsertPushToken(userId: string, token: string, platform: string): Promise<void>;
  listPushTokensByUser(userId: string): Promise<string[]>;
}

export interface IAuditRepository {
  record(input: {
    userId: string | null;
    actorType: 'PARENT' | 'DEVICE' | 'SYSTEM';
    actorId: string | null;
    action: string;
    resourceType?: string | null;
    resourceId?: string | null;
    details?: Record<string, unknown>;
  }): Promise<AuditLogRecord>;
}

export interface RepositoryBundle {
  storageType: 'postgres' | 'sqlite' | 'memory';
  auth: IAuthRepository;
  profiles: IProfileRepository;
  devices: IDeviceRepository;
  events: IEventRepository;
  moderation: IModerationRepository;
  installedApps: IInstalledAppsRepository;
  usage: IUsageRepository;
  alerts: IAlertRepository;
  notifications: INotificationRepository;
  audit: IAuditRepository;
  close(): Promise<void>;
}
