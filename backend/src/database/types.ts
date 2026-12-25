export type UserRole = 'PARENT' | 'ADMIN';
export type DeviceStatus = 'ACTIVE' | 'REVOKED';
export type ConnectivityStatus = 'ONLINE' | 'STALE_CONNECTIVITY' | 'OFFLINE_EXTENDED' | 'UNKNOWN';
export type SubjectType = 'PARENT' | 'DEVICE';
export type ModerationStatus = 'NOT_REQUIRED' | 'PENDING' | 'COMPLETED' | 'FAILED';

export type EventType =
  | 'APP_USAGE'
  | 'APP_INSTALLED'
  | 'APP_UNINSTALLED'
  | 'TEXT_DETECTED'
  | 'MODERATION_ALERT'
  | 'SCREENSHOT_CAPTURED'
  | 'DEVICE_HEARTBEAT'
  | 'PERMISSION_STATUS_CHANGED'
  | 'DEVICE_STATUS_CHANGED';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: UserRole;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChildProfileRecord {
  id: string;
  userId: string;
  displayName: string;
  birthYear: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeviceRecord {
  id: string;
  userId: string;
  childProfileId: string;
  deviceName: string;
  manufacturer: string | null;
  model: string | null;
  androidVersion: number;
  appVersion: string;
  status: DeviceStatus;
  connectivityStatus: ConnectivityStatus;
  monitoringActive: boolean;
  lastHeartbeatAt: Date | null;
  lastSyncAt: Date | null;
  batteryPercent: number | null;
  isCharging: boolean | null;
  networkType: string | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DevicePermissionRecord {
  id: string;
  deviceId: string;
  permissionName: string;
  isGranted: boolean;
  checkedAt: Date;
  updatedAt: Date;
}

export interface AppUsageRecord {
  id: string;
  deviceId: string;
  childProfileId: string;
  packageName: string;
  appName: string;
  usageDate: string; // YYYY-MM-DD
  totalDurationMs: number;
  sessionCount: number;
  longestSessionMs: number;
  isUnusuallyLong: boolean;
  timezone: string;
  updatedAt: Date;
}

export interface InstalledAppRecord {
  id: string;
  deviceId: string;
  packageName: string;
  appName: string;
  versionName: string | null;
  versionCode: number | null;
  isInstalled: boolean;
  installedAt: Date | null;
  uninstalledAt: Date | null;
  updatedAt: Date;
}

export interface EventRecord {
  id: string;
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
  receivedAt: Date;
}

export interface ModerationResultRecord {
  id: string;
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
  createdAt: Date;
}

export interface NotificationLogRecord {
  id: string;
  alertId: string;
  channel: 'FCM' | 'TELEGRAM';
  deliveryStatus: 'QUEUED' | 'SENT' | 'FAILED';
  providerMessageId: string | null;
  errorMessage: string | null;
  sentAt: Date | null;
  createdAt: Date;
}

export interface AlertRecord {
  id: string;
  userId: string;
  childProfileId: string;
  deviceId: string;
  eventId: string | null;
  category: string;
  riskLevel: RiskLevel;
  title: string;
  reason: string;
  recommendedAction: string | null;
  status: 'UNREAD' | 'ACKNOWLEDGED' | 'DISMISSED';
  createdAt: Date;
  acknowledgedAt: Date | null;
}

export interface RefreshTokenRecord {
  id: string;
  tokenHash: string;
  familyId: string;
  subjectType: SubjectType;
  subjectId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
  createdAt: Date;
}

export interface PairingCodeRecord {
  id: string;
  codeHash: string;
  userId: string;
  childProfileId: string;
  expiresAt: Date;
  usedAt: Date | null;
  usedByDeviceId: string | null;
  createdAt: Date;
}

export interface AuditLogRecord {
  id: string;
  userId: string | null;
  actorType: 'PARENT' | 'DEVICE' | 'SYSTEM';
  actorId: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  details: Record<string, unknown>;
  createdAt: Date;
}
