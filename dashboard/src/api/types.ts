export interface User {
  id: string;
  email: string;
  full_name: string;
  role: 'PARENT' | 'ADMIN';
  created_at: string;
}

export interface ChildProfile {
  id: string;
  display_name: string;
  birth_year: number | null;
  created_at: string;
}

export interface Device {
  id: string;
  child_profile_id: string;
  device_name: string;
  manufacturer: string | null;
  model: string | null;
  android_version: number;
  app_version: string;
  status: 'ACTIVE' | 'REVOKED';
  connectivity_status: 'ONLINE' | 'STALE_CONNECTIVITY' | 'OFFLINE_EXTENDED' | 'UNKNOWN';
  monitoring_active: boolean;
  last_heartbeat_at: string | null;
  last_sync_at: string | null;
  battery_percent: number | null;
  is_charging: boolean | null;
  network_type: string | null;
  permissions: Record<string, boolean>;
  created_at: string;
}

export interface TopAppStat {
  package_name: string;
  app_name: string;
  total_duration_ms: number;
  session_count: number;
  longest_session_ms: number;
  has_unusually_long_session: boolean;
}

export interface UsageEntry {
  device_id: string;
  child_profile_id: string;
  package_name: string;
  app_name: string;
  usage_date: string;
  total_duration_ms: number;
  session_count: number;
  longest_session_ms: number;
  is_unusually_long: boolean;
  timezone: string;
}

export interface UsageSummaryResponse {
  range: { start_date: string; end_date: string; days: number };
  totals: {
    today_duration_ms: number;
    range_duration_ms: number;
    unusually_long_count: number;
    active_devices: number;
    online_devices: number;
  };
  daily_series: Array<{ date: string; total_duration_ms: number }>;
  top_apps: TopAppStat[];
  entries: UsageEntry[];
}

export interface AlertItem {
  id: string;
  device_id?: string;
  device_name?: string;
  event_id?: string | null;
  source_app?: { package_name: string; app_name: string } | null;
  text_excerpt?: string | null;
  screenshot_media_ref?: string | null;
  category: string;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  title: string;
  reason: string;
  recommended_action?: string | null;
  status: 'UNREAD' | 'ACKNOWLEDGED' | 'DISMISSED' | string;
  notifications?: Array<{
    channel: 'FCM' | 'TELEGRAM';
    delivery_status: 'QUEUED' | 'SENT' | 'FAILED';
    sent_at: string | null;
    error_message: string | null;
  }>;
  created_at: string;
  acknowledged_at?: string | null;
}

export interface HealthStatusResponse {
  status: string;
  storage: string;
  persistent?: boolean;
  uptime_seconds: number;
}

export interface PlatformSettingsResponse {
  storage?: {
    driver: string;
    persistent: boolean;
  };
  moderation: {
    stage1_classifier: string;
    stage2_provider: string;
    stage2_model: string;
    visual_provider?: string;
    visual_model?: string;
  };
  notifications: {
    fcm_configured: boolean;
    telegram_mvp_configured: boolean;
    primary_channel: string;
  };
  retention: {
    sensitive_event_days: number;
    telemetry_days: number;
    screenshot_days: number;
  };
}

export interface InstalledAppItem {
  id: string;
  device_id: string;
  device_name: string;
  package_name: string;
  app_name: string;
  version_name: string | null;
  version_code: number | null;
  is_installed: boolean;
  installed_at: string | null;
  uninstalled_at: string | null;
  updated_at: string;
}

export interface AppLifecycleChange {
  event_id: string;
  device_id: string;
  device_name: string;
  event_type: 'APP_INSTALLED' | 'APP_UNINSTALLED';
  package_name: string;
  app_name: string;
  is_update: boolean;
  timestamp: string;
}

export interface InstalledAppsResponse {
  apps: InstalledAppItem[];
  recent_changes: AppLifecycleChange[];
}

export interface ContentDetectionItem {
  event_id: string;
  device_id: string;
  device_name: string;
  child_profile_id: string;
  timestamp: string;
  source_app: {
    package_name: string;
    app_name: string;
  };
  text_excerpt: string;
  matched_rules: string[];
  capture_source?: string;
  window_context: string | null;
  screenshot_media_ref: string | null;
  client_risk: {
    score: number | null;
    level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | null;
    categories: string[];
  };
  moderation_status: 'NOT_REQUIRED' | 'PENDING' | 'COMPLETED' | 'FAILED';
  moderation?: {
    stage: 'STAGE_1' | 'STAGE_2';
    provider: string;
    model_name: string | null;
    risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    categories: string[];
    confidence: number;
    reason: string | null;
    recommended_action: string | null;
    requires_parent_notification: boolean;
    latency_ms: number | null;
  } | null;
}

export type NavSection =
  | 'overview'
  | 'devices'
  | 'screen-time'
  | 'app-usage'
  | 'installed-apps'
  | 'alerts'
  | 'moderation'
  | 'health'
  | 'permissions'
  | 'settings';
