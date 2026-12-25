import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  STORAGE_DRIVER: z.enum(['postgres', 'sqlite', 'memory']).default('sqlite'),
  SQLITE_DB_PATH: z.string().default('storage/familyguard.db'),
  MEMORY_PERSIST_PATH: z.string().optional(),
  DATABASE_URL: z
    .string()
    .default('postgresql://familyguard:familyguard_dev_password@localhost:5432/familyguard'),
  REDIS_URL: z.string().optional(),
  JWT_ACCESS_SECRET: z
    .string()
    .min(16)
    .default('dev-only-access-secret-replace-in-production-32ch'),
  JWT_REFRESH_SECRET: z
    .string()
    .min(16)
    .default('dev-only-refresh-secret-replace-in-production-32ch'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
  DEVICE_ACCESS_TTL: z.string().default('1h'),
  DEVICE_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(90),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  HEARTBEAT_STALE_MINUTES: z.coerce.number().int().positive().default(45),
  HEARTBEAT_OFFLINE_MINUTES: z.coerce.number().int().positive().default(180),
  PAIRING_CODE_TTL_MINUTES: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  EVENT_BATCH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(60),
  MEDIA_ENCRYPTION_KEY: z.string().optional(),
  SCREENSHOT_TTL_DAYS: z.coerce.number().int().positive().max(30).default(7),
  SCREENSHOT_MAX_BYTES: z.coerce.number().int().positive().default(350_000),
  // Phase 4: Two-stage AI moderation (local ONNX INT8 default; interchangeable providers)
  MODERATION_STAGE2_PROVIDER: z
    .enum(['local_nli', 'gemini', 'ollama', 'rules_only'])
    .default('local_nli'),
  MODERATION_LOCAL_MODEL: z.string().default('Xenova/nli-deberta-v3-xsmall'),
  MODERATION_VISUAL_PROVIDER: z
    .enum(['local_clip', 'gemini', 'ollama', 'hint_only'])
    .default('local_clip'),
  MODERATION_VISUAL_LOCAL_MODEL: z.string().default('Xenova/clip-vit-base-patch32'),
  MODERATION_MODEL_CACHE_DIR: z.string().default('models'),
  MODERATION_STAGE2_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  OLLAMA_BASE_URL: z.string().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().default('moondream'),
  // Phase 5: Parent notifications (FCM primary, optional Telegram MVP testing)
  FCM_SERVER_KEY: z.string().optional(),
  FCM_PROJECT_ID: z.string().optional(),
  FCM_OAUTH_ACCESS_TOKEN: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  // Phase 7: Data retention policies
  SENSITIVE_EVENT_RETENTION_DAYS: z.coerce.number().int().positive().max(365).default(30),
  TELEMETRY_RETENTION_DAYS: z.coerce.number().int().positive().max(365).default(90),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(overrides?: Partial<Record<string, string>>): AppEnv {
  const parsed = envSchema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
  }
  const env = parsed.data;
  if (
    env.NODE_ENV === 'production' &&
    (env.JWT_ACCESS_SECRET.startsWith('dev-only-') ||
      env.JWT_REFRESH_SECRET.startsWith('dev-only-') ||
      env.JWT_ACCESS_SECRET.length < 32 ||
      env.JWT_REFRESH_SECRET.length < 32)
  ) {
    throw new Error('Production requires explicit JWT secrets of at least 32 characters.');
  }
  return env;
}
