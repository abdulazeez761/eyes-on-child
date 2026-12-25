import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { createMemoryRepositories } from '../src/database/memory/memoryRepositories.js';
import { InMemoryCacheStore } from '../src/database/redis.js';
import type { IStage2Analyzer } from '../src/modules/moderation/moderation.interface.js';
import type { IVisualModerationAnalyzer } from '../src/modules/moderation/visual.providers.js';
import type { INotificationProvider } from '../src/modules/notifications/notification.interface.js';

export function createTestHarness(opts?: {
  rateLimitMaxOverride?: number;
  eventBatchRateLimitMaxOverride?: number;
  jwtAccessTtl?: string;
  stage2Analyzer?: IStage2Analyzer;
  visualAnalyzer?: IVisualModerationAnalyzer;
  notificationProviders?: INotificationProvider[];
}) {
  const env = loadEnv({
    NODE_ENV: 'test',
    STORAGE_DRIVER: 'memory',
    MODERATION_STAGE2_PROVIDER: 'rules_only',
    MODERATION_VISUAL_PROVIDER: 'hint_only',
    JWT_ACCESS_SECRET: 'test-access-secret-minimum-32-characters',
    JWT_REFRESH_SECRET: 'test-refresh-secret-minimum-32-characters',
    JWT_ACCESS_TTL: opts?.jwtAccessTtl ?? '15m',
    LOG_LEVEL: 'silent',
  });
  const logger = createLogger('silent');
  const repos = createMemoryRepositories();
  const cache = new InMemoryCacheStore();
  const {
    app,
    heartbeatWorker,
    retentionWorker,
    moderationQueue,
    moderationService,
    realtimeHub,
    jwtService,
    screenshotStorage,
  } = createApp({
    env,
    logger,
    repos,
    cache,
    stage2Analyzer: opts?.stage2Analyzer,
    visualAnalyzer: opts?.visualAnalyzer,
    notificationProviders: opts?.notificationProviders,
    rateLimitMaxOverride: opts?.rateLimitMaxOverride ?? 500,
    eventBatchRateLimitMaxOverride: opts?.eventBatchRateLimitMaxOverride ?? 500,
  });

  return {
    app,
    repos,
    cache,
    heartbeatWorker,
    retentionWorker,
    moderationQueue,
    moderationService,
    realtimeHub,
    jwtService,
    screenshotStorage,
    env,
  };
}
