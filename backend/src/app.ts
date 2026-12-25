import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { AppEnv } from './config/env.js';
import type { Logger } from './config/logger.js';
import { resolveBackendPath } from './config/paths.js';
import type { ICacheStore } from './database/redis.js';
import type { RepositoryBundle } from './database/repositories.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createApiRateLimiter, createEventBatchRateLimiter } from './middleware/rateLimit.js';
import { createAlertsRouter } from './modules/alerts/alerts.routes.js';
import { createAppsRouter } from './modules/apps/apps.routes.js';
import { AppsService } from './modules/apps/apps.service.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createDevicesRouter } from './modules/devices/devices.routes.js';
import { DevicesService } from './modules/devices/devices.service.js';
import { createEventsRouter } from './modules/events/events.routes.js';
import { EventsService } from './modules/events/events.service.js';
import { createMediaRouter } from './modules/media/media.routes.js';
import { MediaService } from './modules/media/media.service.js';
import { EncryptedScreenshotStorage } from './modules/media/media.storage.js';
import type { IStage1Classifier, IStage2Analyzer } from './modules/moderation/moderation.interface.js';
import { ModerationService } from './modules/moderation/moderation.service.js';
import { FastStage1Classifier } from './modules/moderation/stage1.classifier.js';
import { createStage2Analyzer } from './modules/moderation/stage2.providers.js';
import {
  createVisualAnalyzer,
  type IVisualModerationAnalyzer,
} from './modules/moderation/visual.providers.js';
import type { INotificationProvider } from './modules/notifications/notification.interface.js';
import { NotificationService } from './modules/notifications/notification.service.js';
import { createNotificationsRouter } from './modules/notifications/notifications.routes.js';
import { createProfilesRouter } from './modules/profiles/profiles.routes.js';
import { createUsageRouter } from './modules/usage/usage.routes.js';
import { UsageService } from './modules/usage/usage.service.js';
import {
  SerializedModerationQueue,
  type IModerationQueue,
} from './queues/moderation.queue.js';
import { AuditService } from './services/audit.service.js';
import { RealtimeEventHub } from './services/realtime.service.js';
import { generateUuid } from './utils/crypto.js';
import { NotFoundError, UnauthorizedError } from './utils/errors.js';
import { JwtService } from './utils/jwt.js';
import { HeartbeatWorker } from './workers/heartbeat.worker.js';
import { DataRetentionWorker } from './workers/retention.worker.js';

export interface AppDependencies {
  env: AppEnv;
  logger: Logger;
  repos: RepositoryBundle;
  cache: ICacheStore;
  moderationQueue?: IModerationQueue;
  stage1Classifier?: IStage1Classifier;
  stage2Analyzer?: IStage2Analyzer;
  visualAnalyzer?: IVisualModerationAnalyzer;
  notificationProviders?: INotificationProvider[];
  rateLimitMaxOverride?: number;
  eventBatchRateLimitMaxOverride?: number;
}

export function createApp(deps: AppDependencies) {
  const app = express();
  const startedAt = Date.now();

  app.set('trust proxy', 1);
  app.use(helmet());

  const allowedOrigins = deps.env.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    }),
  );

  // Bounded JSON limit (768kb allows base64-encoded compressed screenshots up to ~350KB)
  app.use(express.json({ limit: '768kb' }));

  const jwtService = new JwtService(deps.env);
  const auditService = new AuditService(deps.repos.audit);
  const realtimeHub = new RealtimeEventHub();

  const screenshotStorage = new EncryptedScreenshotStorage(
    deps.env.MEDIA_ENCRYPTION_KEY ?? deps.env.JWT_ACCESS_SECRET,
    deps.env.NODE_ENV !== 'test' ? resolveBackendPath('storage/screenshots') : undefined,
  );
  const mediaService = new MediaService(screenshotStorage, auditService, deps.env);

  const notificationService = new NotificationService(
    deps.repos.notifications,
    deps.env,
    deps.logger,
    deps.notificationProviders,
  );

  const stage1Classifier = deps.stage1Classifier ?? new FastStage1Classifier();
  const stage2Analyzer =
    deps.stage2Analyzer ?? createStage2Analyzer(deps.env, deps.logger, screenshotStorage);
  const visualAnalyzer = deps.visualAnalyzer ?? createVisualAnalyzer(deps.env, deps.logger);

  const moderationService = new ModerationService(
    deps.repos.events,
    deps.repos.devices,
    deps.repos.moderation,
    deps.repos.alerts,
    stage1Classifier,
    stage2Analyzer,
    notificationService,
    realtimeHub,
    deps.logger,
    visualAnalyzer,
    screenshotStorage,
  );

  const moderationQueue = deps.moderationQueue ?? new SerializedModerationQueue(deps.logger);
  if (moderationQueue instanceof SerializedModerationQueue) {
    moderationQueue.setProcessor((eventId) => moderationService.processEvent(eventId));
  }

  const authService = new AuthService(
    deps.repos.auth,
    deps.repos.devices,
    jwtService,
    auditService,
    deps.env,
  );
  const devicesService = new DevicesService(
    deps.repos.devices,
    deps.repos.profiles,
    deps.repos.auth,
    authService,
    deps.cache,
    auditService,
    deps.env,
    realtimeHub,
  );
  const eventsService = new EventsService(
    deps.repos.events,
    deps.repos.usage,
    deps.repos.devices,
    deps.repos.installedApps,
    moderationQueue,
    deps.repos.moderation,
  );
  const appsService = new AppsService(
    deps.repos.devices,
    deps.repos.installedApps,
    deps.repos.events,
  );
  const usageService = new UsageService(deps.repos.devices, deps.repos.usage);
  const heartbeatWorker = new HeartbeatWorker(deps.repos.devices, deps.cache, deps.env);
  const retentionWorker = new DataRetentionWorker(
    deps.repos.events,
    deps.repos.auth,
    screenshotStorage,
    deps.env,
  );

  const { requireParentAuth, requireDeviceAuth } = createAuthMiddleware(
    jwtService,
    deps.repos.devices,
  );
  const apiRateLimit = createApiRateLimiter(deps.env, deps.rateLimitMaxOverride);
  const eventBatchRateLimit = createEventBatchRateLimiter(
    deps.env,
    deps.eventBatchRateLimitMaxOverride,
  );

  const v1 = express.Router();

  v1.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      storage: deps.repos.storageType,
      persistent: deps.repos.storageType !== 'memory' || deps.env.MEMORY_PERSIST_PATH !== 'none',
      uptime_seconds: Math.floor((Date.now() - startedAt) / 1000),
      phase: 7,
      moderation_provider: stage2Analyzer.provider,
      moderation_model: stage2Analyzer.modelName,
      visual_provider: visualAnalyzer.provider,
      visual_model: visualAnalyzer.modelName,
    });
  });

  // Real-time Server-Sent Events stream for Parent Dashboard (accepts Bearer header or ?token= for EventSource)
  v1.get('/stream', (req, res, next) => {
    try {
      const header = req.headers.authorization;
      const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
      const rawToken =
        header && header.startsWith('Bearer ') ? header.slice(7).trim() : queryToken;
      if (!rawToken) {
        throw new UnauthorizedError('Missing authentication token for stream.');
      }
      const claims = jwtService.verifyAccessToken(rawToken);
      if (claims.typ !== 'PARENT') {
        throw new UnauthorizedError('Parent token required for stream.');
      }
      realtimeHub.subscribe(claims.sub, generateUuid(), res);
    } catch (err) {
      next(err);
    }
  });

  // Settings & retention transparency endpoint
  v1.get('/settings', requireParentAuth, (_req, res) => {
    res.json({
      storage: {
        driver: deps.repos.storageType,
        persistent: deps.repos.storageType !== 'memory' || deps.env.MEMORY_PERSIST_PATH !== 'none',
      },
      moderation: {
        stage1_classifier: stage1Classifier.name,
        stage2_provider: stage2Analyzer.provider,
        stage2_model: stage2Analyzer.modelName,
        visual_provider: visualAnalyzer.provider,
        visual_model: visualAnalyzer.modelName,
      },
      notifications: notificationService.getChannelStatus(),
      retention: {
        sensitive_event_days: deps.env.SENSITIVE_EVENT_RETENTION_DAYS,
        telemetry_days: deps.env.TELEMETRY_RETENTION_DAYS,
        screenshot_days: deps.env.SCREENSHOT_TTL_DAYS,
      },
    });
  });

  v1.use('/auth', createAuthRouter(authService, apiRateLimit, requireParentAuth));
  v1.use('/profiles', apiRateLimit, createProfilesRouter(deps.repos.profiles, requireParentAuth));
  v1.use(
    '/devices',
    apiRateLimit,
    createDevicesRouter(devicesService, requireParentAuth, requireDeviceAuth),
  );
  v1.use(
    '/events',
    createEventsRouter(eventsService, requireDeviceAuth, requireParentAuth, eventBatchRateLimit),
  );
  v1.use('/apps', apiRateLimit, createAppsRouter(appsService, requireParentAuth));
  v1.use(
    '/media',
    createMediaRouter(mediaService, requireDeviceAuth, requireParentAuth, eventBatchRateLimit),
  );
  v1.use('/usage', apiRateLimit, createUsageRouter(usageService, requireParentAuth));
  v1.use(
    '/alerts',
    apiRateLimit,
    createAlertsRouter(
      deps.repos.alerts,
      deps.repos.devices,
      deps.repos.events,
      deps.repos.notifications,
      auditService,
      requireParentAuth,
    ),
  );
  v1.use(
    '/notifications',
    apiRateLimit,
    createNotificationsRouter(notificationService, requireParentAuth),
  );

  app.use('/api/v1', v1);

  app.use((_req, _res, next) => {
    next(new NotFoundError('API endpoint not found.'));
  });

  app.use(createErrorHandler(deps.logger));

  return {
    app,
    heartbeatWorker,
    retentionWorker,
    moderationQueue,
    moderationService,
    realtimeHub,
    jwtService,
    screenshotStorage,
  };
}
