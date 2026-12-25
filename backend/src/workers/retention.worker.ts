import type { AppEnv } from '../config/env.js';
import type { IAuthRepository, IEventRepository } from '../database/repositories.js';
import type { EncryptedScreenshotStorage } from '../modules/media/media.storage.js';

export interface RetentionCleanupSummary {
  deletedSensitiveEvents: number;
  deletedTelemetryEvents: number;
  deletedRefreshTokens: number;
  deletedScreenshots: number;
}

/**
 * Phase 7 automated data retention worker.
 * Enforces privacy-by-design expiration windows for sensitive events, telemetry,
 * encrypted screenshots, and expired refresh tokens.
 */
export class DataRetentionWorker {
  constructor(
    private readonly eventsRepo: IEventRepository,
    private readonly authRepo: IAuthRepository,
    private readonly screenshotStorage: EncryptedScreenshotStorage,
    private readonly env: AppEnv,
  ) {}

  async runCleanup(now = new Date()): Promise<RetentionCleanupSummary> {
    const sensitiveCutoff = new Date(
      now.getTime() - this.env.SENSITIVE_EVENT_RETENTION_DAYS * 24 * 60 * 60_000,
    );
    const telemetryCutoff = new Date(
      now.getTime() - this.env.TELEMETRY_RETENTION_DAYS * 24 * 60 * 60_000,
    );

    const [deletedSensitiveEvents, deletedTelemetryEvents, deletedRefreshTokens, deletedScreenshots] =
      await Promise.all([
        this.eventsRepo.deleteExpiredEvents(sensitiveCutoff, [
          'TEXT_DETECTED',
          'SCREENSHOT_CAPTURED',
        ]),
        this.eventsRepo.deleteExpiredEvents(telemetryCutoff, [
          'APP_USAGE',
          'APP_INSTALLED',
          'APP_UNINSTALLED',
          'DEVICE_HEARTBEAT',
          'PERMISSION_STATUS_CHANGED',
          'DEVICE_STATUS_CHANGED',
        ]),
        this.authRepo.deleteExpiredRefreshTokens(now),
        this.screenshotStorage.pruneExpired(now),
      ]);

    return {
      deletedSensitiveEvents,
      deletedTelemetryEvents,
      deletedRefreshTokens,
      deletedScreenshots,
    };
  }
}
