import rateLimit from 'express-rate-limit';
import type { AppEnv } from '../config/env.js';

export function createApiRateLimiter(env: AppEnv, maxOverride?: number) {
  return rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: maxOverride ?? env.RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down and retry shortly.',
      },
    },
  });
}

export function createEventBatchRateLimiter(env: AppEnv, maxOverride?: number) {
  return rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: maxOverride ?? env.EVENT_BATCH_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.device?.deviceId ?? req.ip ?? 'unknown',
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Event batch ingestion rate limit exceeded.',
      },
    },
  });
}
