import { z } from 'zod';

export const EVENT_TYPES = [
  'APP_USAGE',
  'APP_INSTALLED',
  'APP_UNINSTALLED',
  'TEXT_DETECTED',
  'MODERATION_ALERT',
  'SCREENSHOT_CAPTURED',
  'DEVICE_HEARTBEAT',
  'PERMISSION_STATUS_CHANGED',
  'DEVICE_STATUS_CHANGED',
] as const;

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

const sourceAppSchema = z.object({
  package_name: z.string().trim().min(1).max(255),
  app_name: z.string().trim().min(1).max(255),
});

const riskSchema = z.object({
  score: z.number().min(0).max(100),
  level: z.enum(RISK_LEVELS),
  categories: z.array(z.string().max(64)).max(20).default([]),
});

const metadataSchema = z
  .object({
    app_version: z.string().max(32).nullish(),
    android_version: z.number().int().min(8).max(40).nullish(),
    timezone: z.string().max(64).nullish(),
  })
  .passthrough();

export const appUsagePayloadSchema = z.object({
  usage_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  window_start: z.string().datetime({ offset: true }),
  window_end: z.string().datetime({ offset: true }),
  total_duration_ms: z.number().int().min(0).max(86_400_000),
  session_count: z.number().int().min(0).max(10_000),
  longest_session_ms: z.number().int().min(0).max(86_400_000),
  is_unusually_long: z.boolean().default(false),
  timezone: z.string().max(64).default('UTC'),
});

export const appInstalledPayloadSchema = z.object({
  package_name: z.string().min(1).max(255),
  app_name: z.string().min(1).max(255),
  version_name: z.string().max(64).nullish(),
  version_code: z.number().int().nullish(),
  is_update: z.boolean().default(false),
  installed_at: z.string().datetime({ offset: true }),
  is_system: z.boolean().nullish(),
  is_initial_inventory: z.boolean().nullish(),
});

export const appUninstalledPayloadSchema = z.object({
  package_name: z.string().min(1).max(255),
  app_name: z.string().min(1).max(255),
  removed_at: z.string().datetime({ offset: true }),
  is_replacing: z.boolean().default(false),
});

export const textDetectedPayloadSchema = z.object({
  text_excerpt: z.string().min(3).max(4000),
  text_hash: z.string().min(16).max(128).nullish(),
  char_count: z.number().int().min(1).max(100_000).nullish(),
  matched_rules: z.array(z.string().max(128)).max(50).default([]),
  capture_source: z.enum(['ACCESSIBILITY', 'VIDEO_OCR', 'OTHER']).default('ACCESSIBILITY'),
  window_context: z.string().max(120).nullish(),
  screenshot_media_ref: z.string().max(128).nullish(),
});

export const moderationAlertPayloadSchema = z.object({
  source_event_id: z.string().uuid(),
  category: z.string().min(1).max(64),
  severity: z.enum(RISK_LEVELS),
  reason: z.string().min(1).max(1000),
  recommended_action: z.string().max(500).optional(),
});

export const screenshotCapturedPayloadSchema = z.object({
  media_ref: z.string().min(1).max(512),
  content_type: z.enum(['image/webp', 'image/jpeg', 'image/png']),
  size_bytes: z.number().int().positive().max(10_485_760),
  width: z.number().int().positive().nullish(),
  height: z.number().int().positive().nullish(),
  sha256: z.string().min(32).max(128),
  authorized_session_id: z.string().uuid(),
  source_event_id: z.string().uuid().nullish(),
  visual_screening_requested: z.boolean().default(false),
  client_visual_hint: z
    .object({
      category: z.string().max(64),
      score: z.number().min(0).max(100),
      label: z.string().max(64),
      engine: z.string().max(64),
    })
    .nullish(),
  expires_at: z.string().datetime({ offset: true }),
});

export const deviceHeartbeatPayloadSchema = z.object({
  battery_percent: z.number().int().min(0).max(100).nullable().optional(),
  is_charging: z.boolean().nullable().optional(),
  network_type: z.string().max(32).nullable().optional(),
  last_sync_at: z.string().datetime({ offset: true }).nullable().optional(),
  monitoring_active: z.boolean().default(true),
  permissions: z.record(z.string(), z.boolean()).default({}),
});

export const permissionChangedPayloadSchema = z.object({
  permission_name: z.string().min(1).max(64),
  status: z.enum(['GRANTED', 'DENIED']),
  previous_status: z.enum(['GRANTED', 'DENIED', 'UNKNOWN']).optional(),
  checked_at: z.string().datetime({ offset: true }),
});

export const deviceStatusChangedPayloadSchema = z.object({
  status: z.string().min(1).max(64),
  previous_status: z.string().max(64).optional(),
  reason: z.string().max(500).optional(),
});

export const unifiedEventSchema = z.object({
  event_id: z.string().uuid(),
  schema_version: z.string().regex(/^\d+\.\d+\.\d+$/).default('1.0.0'),
  device_id: z.string().uuid().optional(),
  child_profile_id: z.string().uuid().optional(),
  event_type: z.enum(EVENT_TYPES),
  timestamp: z.string().datetime({ offset: true }),
  source_app: sourceAppSchema.nullable().optional(),
  payload: z.record(z.unknown()),
  risk: riskSchema.nullable().optional(),
  metadata: metadataSchema.default({}),
});

export const batchEventsEnvelopeSchema = z.object({
  device_id: z.string().uuid(),
  events: z.array(z.unknown()).min(1).max(100),
});

export const payloadSchemaByType = {
  APP_USAGE: appUsagePayloadSchema,
  APP_INSTALLED: appInstalledPayloadSchema,
  APP_UNINSTALLED: appUninstalledPayloadSchema,
  TEXT_DETECTED: textDetectedPayloadSchema,
  MODERATION_ALERT: moderationAlertPayloadSchema,
  SCREENSHOT_CAPTURED: screenshotCapturedPayloadSchema,
  DEVICE_HEARTBEAT: deviceHeartbeatPayloadSchema,
  PERMISSION_STATUS_CHANGED: permissionChangedPayloadSchema,
  DEVICE_STATUS_CHANGED: deviceStatusChangedPayloadSchema,
} as const;
