import path from 'node:path';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { createMemoryRepositories } from './database/memory/memoryRepositories.js';
import { createPgPool, runInitialMigration } from './database/pg/pool.js';
import { createPgRepositories } from './database/pg/pgRepositories.js';
import { InMemoryCacheStore, RedisCacheStore, type ICacheStore } from './database/redis.js';
import type { RepositoryBundle } from './database/repositories.js';

async function main() {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);

  let repos: RepositoryBundle;
  let cache: ICacheStore;

  if (env.STORAGE_DRIVER === 'memory') {
    const persistPath =
      env.MEMORY_PERSIST_PATH === 'none'
        ? undefined
        : env.MEMORY_PERSIST_PATH || path.join(process.cwd(), 'storage', 'local_state.json');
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

  const { app, heartbeatWorker, retentionWorker, realtimeHub } = createApp({
    env,
    logger,
    repos,
    cache,
  });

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
