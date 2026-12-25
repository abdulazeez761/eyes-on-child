import type { Logger } from '../../config/logger.js';
import type {
  IAlertRepository,
  IDeviceRepository,
  IEventRepository,
  IModerationRepository,
} from '../../database/repositories.js';
import type { RealtimeEventHub } from '../../services/realtime.service.js';
import type { EncryptedScreenshotStorage } from '../media/media.storage.js';
import type { NotificationService } from '../notifications/notification.service.js';
import { ModerationDecisionEngine } from './decision.engine.js';
import type { IStage1Classifier, IStage2Analyzer, Stage2ModerationResult } from './moderation.interface.js';
import type { ClientVisualHint, IVisualModerationAnalyzer } from './visual.providers.js';

export class ModerationService {
  private readonly decisionEngine = new ModerationDecisionEngine();

  constructor(
    private readonly eventsRepo: IEventRepository,
    private readonly devicesRepo: IDeviceRepository,
    private readonly moderationRepo: IModerationRepository,
    private readonly alertsRepo: IAlertRepository,
    private readonly stage1: IStage1Classifier,
    private readonly stage2: IStage2Analyzer,
    private readonly notificationService: NotificationService,
    private readonly realtimeHub: RealtimeEventHub,
    private readonly logger: Logger,
    private readonly visualAnalyzer?: IVisualModerationAnalyzer,
    private readonly screenshotStorage?: EncryptedScreenshotStorage,
  ) {}

  async processEvent(eventId: string): Promise<void> {
    const event = await this.eventsRepo.findByEventId(eventId);
    if (!event) {
      this.logger.warn({ eventId }, 'Moderation job skipped: event not found');
      return;
    }

    // SCREENSHOT_CAPTURED: run visual VLM screening when standalone visual check is requested
    if (event.eventType === 'SCREENSHOT_CAPTURED') {
      const visualRequested = Boolean(event.payload.visual_screening_requested);
      if (!visualRequested || !this.visualAnalyzer || !this.screenshotStorage) {
        await this.eventsRepo.updateModerationStatus(event.eventId, 'COMPLETED');
        return;
      }
      await this.processVisualScreenshotEvent(event);
      return;
    }

    if (event.eventType !== 'TEXT_DETECTED') {
      await this.eventsRepo.updateModerationStatus(event.eventId, 'NOT_REQUIRED');
      return;
    }

    const device = await this.devicesRepo.findDeviceById(event.deviceId);
    if (!device) {
      await this.eventsRepo.updateModerationStatus(event.eventId, 'FAILED');
      return;
    }

    const text = String(event.payload.text_excerpt ?? '').trim();
    const appName = event.sourceAppName ?? event.sourcePackageName ?? 'Unknown App';
    const screenshotRef =
      typeof event.payload.screenshot_media_ref === 'string'
        ? event.payload.screenshot_media_ref
        : undefined;

    try {
      // Stage 1: Fast local classifier
      const s1Start = Date.now();
      const s1Result = await this.stage1.classify(text);
      const s1Latency = Date.now() - s1Start;

      await this.moderationRepo.insertResult({
        eventId: event.eventId,
        stage: 'STAGE_1',
        provider: this.stage1.name,
        modelName: this.stage1.name,
        riskLevel: s1Result.riskLevel,
        categories: s1Result.categories,
        confidence: s1Result.confidence,
        reason: `Stage 1 classification (${s1Result.categories.join(', ') || 'BENIGN'})`,
        recommendedAction: null,
        requiresStage2: s1Result.requiresStage2 || Boolean(screenshotRef),
        requiresParentNotification: false,
        latencyMs: s1Latency,
      });

      // Stage 2: Contextual AI / Local ONNX NLI (only when needed)
      let s2Result: Stage2ModerationResult | null = null;
      if (s1Result.requiresStage2 || Boolean(screenshotRef)) {
        const s2Start = Date.now();
        s2Result = await this.stage2.analyze({
          text,
          appName,
          stage1: s1Result,
          authorizedScreenshotRef: screenshotRef,
        });
        const s2Latency = Date.now() - s2Start;

        await this.moderationRepo.insertResult({
          eventId: event.eventId,
          stage: 'STAGE_2',
          provider: this.stage2.provider,
          modelName: this.stage2.modelName,
          riskLevel: s2Result.riskLevel,
          categories: [s2Result.category],
          confidence: s2Result.confidence,
          reason: s2Result.reason,
          recommendedAction: s2Result.recommendedAction,
          requiresStage2: false,
          requiresParentNotification: s2Result.requiresParentNotification,
          latencyMs: s2Latency,
        });
      }

      const decision = this.decisionEngine.decide({
        appName,
        stage1: s1Result,
        stage2: s2Result,
        hasAuthorizedScreenshot: Boolean(screenshotRef),
      });

      await this.eventsRepo.updateModerationStatus(event.eventId, 'COMPLETED');

      this.realtimeHub.publishToUser(device.userId, 'detection_moderated', {
        event_id: event.eventId,
        device_id: device.id,
        risk_level: decision.finalRiskLevel,
        category: decision.primaryCategory,
        confidence: decision.confidence,
      });

      // Create parent safety alert & dispatch lock-screen-safe notification for HIGH/CRITICAL
      if (decision.shouldNotifyParent) {
        const alert = await this.alertsRepo.createAlert({
          userId: device.userId,
          childProfileId: event.childProfileId,
          deviceId: device.id,
          eventId: event.eventId,
          category: decision.primaryCategory,
          riskLevel: decision.finalRiskLevel,
          title: decision.alertTitle,
          reason: decision.reason,
          recommendedAction: decision.recommendedAction,
        });

        this.realtimeHub.publishToUser(device.userId, 'alert_created', {
          alert_id: alert.id,
          device_id: alert.deviceId,
          category: alert.category,
          risk_level: alert.riskLevel,
          title: alert.title,
          created_at: alert.createdAt.toISOString(),
        });

        await this.notificationService.dispatchAlert({
          alertId: alert.id,
          userId: device.userId,
          appName,
          category: alert.category,
          riskLevel: alert.riskLevel,
          timestampIso: event.eventTimestamp.toISOString(),
          reason: alert.reason,
          recommendedAction: decision.recommendedAction,
          includeRawContent: false,
        });
      }
    } catch (err) {
      this.logger.error({ err, eventId: event.eventId }, 'Moderation processing failed');
      await this.eventsRepo.updateModerationStatus(event.eventId, 'FAILED');
    }
  }

  /**
   * Pure visual Reel/Video frame screening (Option 1 TFLite flagged OR Option 2 periodic VLM sample).
   * Privacy-by-design: immediately auto-deletes encrypted screenshot if classified as LOW/BENIGN.
   */
  private async processVisualScreenshotEvent(event: {
    eventId: string;
    deviceId: string;
    childProfileId: string;
    eventTimestamp: Date;
    sourceAppName: string | null;
    sourcePackageName: string | null;
    payload: Record<string, unknown>;
  }): Promise<void> {
    const device = await this.devicesRepo.findDeviceById(event.deviceId);
    if (!device || !this.visualAnalyzer || !this.screenshotStorage) {
      await this.eventsRepo.updateModerationStatus(event.eventId, 'FAILED');
      return;
    }

    const mediaRef = String(event.payload.media_ref ?? '');
    const appName = event.sourceAppName ?? event.sourcePackageName ?? 'Unknown App';
    const rawHint = event.payload.client_visual_hint as ClientVisualHint | null | undefined;

    try {
      const decrypted = mediaRef ? await this.screenshotStorage.getDecrypted(mediaRef) : null;
      if (!decrypted) {
        await this.eventsRepo.updateModerationStatus(event.eventId, 'FAILED');
        return;
      }

      const start = Date.now();
      const visualResult = await this.visualAnalyzer.analyzeVisual({
        imageBytes: decrypted.buffer,
        contentType: decrypted.meta.contentType,
        appName,
        clientHint: rawHint ?? null,
      });
      const latencyMs = Date.now() - start;

      await this.moderationRepo.insertResult({
        eventId: event.eventId,
        stage: 'STAGE_2',
        provider: this.visualAnalyzer.provider,
        modelName: this.visualAnalyzer.modelName,
        riskLevel: visualResult.riskLevel,
        categories: [visualResult.category],
        confidence: visualResult.confidence,
        reason: visualResult.reason,
        recommendedAction: visualResult.recommendedAction,
        requiresStage2: false,
        requiresParentNotification: visualResult.requiresParentNotification,
        latencyMs,
      });

      const decision = this.decisionEngine.decide({
        appName,
        stage1: {
          riskLevel: visualResult.riskLevel,
          confidence: visualResult.confidence,
          categories: [visualResult.category],
          requiresStage2: false,
        },
        stage2: visualResult,
        hasAuthorizedScreenshot: true,
      });

      // Privacy-by-design: immediately delete benign Reel/Video screenshots
      if (decision.finalRiskLevel === 'LOW') {
        await this.screenshotStorage.delete(mediaRef);
        await this.eventsRepo.updateModerationStatus(event.eventId, 'COMPLETED');
        return;
      }

      await this.eventsRepo.updateModerationStatus(event.eventId, 'COMPLETED');

      this.realtimeHub.publishToUser(device.userId, 'detection_moderated', {
        event_id: event.eventId,
        device_id: device.id,
        risk_level: decision.finalRiskLevel,
        category: decision.primaryCategory,
        confidence: decision.confidence,
      });

      if (decision.shouldNotifyParent) {
        const alert = await this.alertsRepo.createAlert({
          userId: device.userId,
          childProfileId: event.childProfileId,
          deviceId: device.id,
          eventId: event.eventId,
          category: decision.primaryCategory,
          riskLevel: decision.finalRiskLevel,
          title: decision.alertTitle,
          reason: decision.reason,
          recommendedAction: decision.recommendedAction,
        });

        this.realtimeHub.publishToUser(device.userId, 'alert_created', {
          alert_id: alert.id,
          device_id: alert.deviceId,
          category: alert.category,
          risk_level: alert.riskLevel,
          title: alert.title,
          created_at: alert.createdAt.toISOString(),
        });

        await this.notificationService.dispatchAlert({
          alertId: alert.id,
          userId: device.userId,
          appName,
          category: alert.category,
          riskLevel: alert.riskLevel,
          timestampIso: event.eventTimestamp.toISOString(),
          reason: alert.reason,
          recommendedAction: decision.recommendedAction,
          includeRawContent: false,
        });
      }
    } catch (err) {
      this.logger.error({ err, eventId: event.eventId }, 'Visual screenshot moderation failed');
      await this.eventsRepo.updateModerationStatus(event.eventId, 'FAILED');
    }
  }
}
