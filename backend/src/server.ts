import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { resolveBackendPath } from './config/paths.js';
import { createMemoryRepositories } from './database/memory/memoryRepositories.js';
import { createPgPool, runInitialMigration } from './database/pg/pool.js';
import { createPgRepositories } from './database/pg/pgRepositories.js';
import { InMemoryCacheStore, RedisCacheStore, type ICacheStore } from './database/redis.js';
import type { RepositoryBundle } from './database/repositories.js';
import { createSqliteRepositories } from './database/sqlite/sqliteRepositories.js';

async function main() {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);

  let repos: RepositoryBundle;
  let cache: ICacheStore;

  if (env.STORAGE_DRIVER === 'sqlite') {
    const dbPath = resolveBackendPath(env.SQLITE_DB_PATH);
    logger.info({ dbPath }, 'Starting with STORAGE_DRIVER=sqlite (ACID WAL persistent database)');
    repos = createSqliteRepositories(dbPath);
    cache = env.REDIS_URL ? new RedisCacheStore(env.REDIS_URL, logger) : new InMemoryCacheStore();
  } else if (env.STORAGE_DRIVER === 'memory') {
    const persistPath =
      env.MEMORY_PERSIST_PATH === 'none'
        ? undefined
        : resolveBackendPath(env.MEMORY_PERSIST_PATH || 'storage/local_state.json');
    logger.info(
      { persistPath: persistPath ?? 'disabled' },
      'Starting with STORAGE_DRIVER=memory (local JSON persistence enabled across restarts)',
    );
    repos = createMemoryRepositories({ persistPath });
    cache = new InMemoryCacheStore();
  } else {
    const pool = createPgPool(env.DATABASE_URL);
    await runInitialMigration(pool);
    repos = createPgRepositories(pool);
    cache = env.REDIS_URL
      ? new RedisCacheStore(env.REDIS_URL, logger)
      : new InMemoryCacheStore();
  }

  const {
    app,
    heartbeatWorker,
    retentionWorker,
    moderationQueue,
    realtimeHub,
    screenshotStorage,
  } = createApp({
    env,
    logger,
    repos,
    cache,
  });

  // Preload encrypted screenshot metadata from disk so screenshots survive backend restarts
  const loadedScreenshots = await screenshotStorage.preloadFromDisk();
  if (loadedScreenshots > 0) {
    logger.info({ loadedScreenshots }, 'Preloaded encrypted screenshot metadata from disk');
  }

  // Recover any events that were still PENDING moderation when the server previously stopped
  const pendingEventIds = await repos.events.listPendingModerationEventIds(200);
  if (pendingEventIds.length > 0) {
    logger.info(
      { count: pendingEventIds.length },
      'Recovering pending moderation events from persistent storage',
    );
    for (const eventId of pendingEventIds) {
      moderationQueue.enqueue(eventId);
    }
  }

  // Evaluate stale heartbeats every 5 minutes
  const heartbeatInterval = setInterval(async () => {
    try {
      const results = await heartbeatWorker.evaluateAll();
      const changed = results.filter((r) => r.previousStatus !== r.newStatus);
      if (changed.length > 0) {
        logger.info({ changed }, 'Updated device connectivity states');
      }
    } catch (err) {
      logger.error({ err }, 'Heartbeat evaluation job failed');
    }
  }, 5 * 60_000);
  heartbeatInterval.unref();

  // Enforce data retention policy every 6 hours
  const retentionInterval = setInterval(async () => {
    try {
      const summary = await retentionWorker.runCleanup();
      logger.info({ summary }, 'Completed scheduled data retention cleanup');
    } catch (err) {
      logger.error({ err }, 'Data retention cleanup failed');
    }
  }, 6 * 60 * 60_000);
  retentionInterval.unref();

  const server = app.listen(env.PORT, env.HOST, () => {
    logger.info(
      { host: env.HOST, port: env.PORT, storage: repos.storageType },
      'FamilyGuard backend listening',
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down server gracefully');
    clearInterval(heartbeatInterval);
    clearInterval(retentionInterval);
    realtimeHub.closeAll();
    server.close(async () => {
      await Promise.allSettled([repos.close(), cache.close()]);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
