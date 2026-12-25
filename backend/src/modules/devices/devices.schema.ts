import { z } from 'zod';

export const createPairingCodeSchema = z.object({
  child_profile_id: z.string().uuid(),
});

export const pairDeviceSchema = z.object({
  pairing_code: z.string().trim().min(6).max(12),
  device_name: z.string().trim().min(1).max(120),
  manufacturer: z.string().trim().max(100).nullish(),
  model: z.string().trim().max(100).nullish(),
  android_version: z.number().int().min(8).max(40),
  app_version: z.string().trim().min(1).max(32),
});

export const heartbeatSchema = z.object({
  app_version: z.string().trim().min(1).max(32),
  android_version: z.number().int().min(8).max(40),
  battery_percent: z.number().int().min(0).max(100).nullable().optional(),
  is_charging: z.boolean().nullable().optional(),
  network_type: z.string().trim().max(32).nullable().optional(),
  last_sync_at: z.string().datetime({ offset: true }).nullable().optional(),
  monitoring_active: z.boolean().default(true),
  permissions: z
    .record(z.string().min(1).max(64), z.boolean())
    .default({}),
});
