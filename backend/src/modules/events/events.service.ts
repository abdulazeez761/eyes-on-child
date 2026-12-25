import type {
  IDeviceRepository,
  IEventRepository,
  IInstalledAppsRepository,
  IModerationRepository,
  IUsageRepository,
} from '../../database/repositories.js';
import type { ModerationStatus } from '../../database/types.js';
import type { IModerationQueue } from '../../queues/moderation.queue.js';
import { ForbiddenError } from '../../utils/errors.js';
import { payloadSchemaByType, unifiedEventSchema } from './events.schema.js';

export interface BatchEventResultItem {
  event_id: string | null;
  status: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';
  error?: string;
}

export class EventsService {
  constructor(
    private readonly eventsRepo: IEventRepository,
    private readonly usageRepo: IUsageRepository,
    private readonly devicesRepo: IDeviceRepository,
    private readonly installedAppsRepo: IInstalledAppsRepository,
    private readonly moderationQueue: IModerationQueue,
    private readonly moderationRepo?: IModerationRepository,
  ) {}

  async ingestBatch(
    authDevice: { deviceId: string; userId: string; childProfileId: string },
    body: { device_id: string; events: unknown[] },
  ) {
    if (body.device_id !== authDevice.deviceId) {
      throw new ForbiddenError(
        'Authenticated device does not match batch device_id.',
        'DEVICE_OWNERSHIP_MISMATCH',
      );
    }

    const results: BatchEventResultItem[] = [];
    let accepted = 0;
    let duplicate = 0;
    let rejected = 0;

    for (const rawEvent of body.events) {
      const parsedEnvelope = unifiedEventSchema.safeParse(rawEvent);
      if (!parsedEnvelope.success) {
        const rawId =
          typeof rawEvent === 'object' && rawEvent !== null && 'event_id' in rawEvent
            ? String((rawEvent as { event_id?: unknown }).event_id ?? '')
            : null;
        results.push({
          event_id: rawId || null,
          status: 'REJECTED',
          error: `Invalid event envelope: ${parsedEnvelope.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        });
        rejected++;
        continue;
      }

      const evt = parsedEnvelope.data;

      // Reject events claiming a different device_id or child_profile_id
      if (evt.device_id && evt.device_id !== authDevice.deviceId) {
        results.push({
          event_id: evt.event_id,
          status: 'REJECTED',
          error: 'Event device_id does not match authenticated device.',
        });
        rejected++;
        continue;
      }
      if (evt.child_profile_id && evt.child_profile_id !== authDevice.childProfileId) {
        results.push({
          event_id: evt.event_id,
          status: 'REJECTED',
          error: 'Event child_profile_id does not match authenticated device.',
        });
        rejected++;
        continue;
      }

      // Validate event-specific payload
      const payloadValidator = payloadSchemaByType[evt.event_type];
      const parsedPayload = payloadValidator.safeParse(evt.payload);
      if (!parsedPayload.success) {
        results.push({
          event_id: evt.event_id,
          status: 'REJECTED',
          error: `Invalid ${evt.event_type} payload: ${parsedPayload.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        });
        rejected++;
        continue;
      }

      // Never trust client risk as final moderation verdict; route content events to backend moderation
      const moderationStatus: ModerationStatus =
        evt.event_type === 'TEXT_DETECTED' || evt.event_type === 'SCREENSHOT_CAPTURED'
          ? 'PENDING'
          : 'NOT_REQUIRED';

      const { inserted } = await this.eventsRepo.insertEventIdempotent({
        eventId: evt.event_id,
        schemaVersion: evt.schema_version,
        deviceId: authDevice.deviceId,
        childProfileId: authDevice.childProfileId,
        eventType: evt.event_type,
        eventTimestamp: new Date(evt.timestamp),
        sourcePackageName: evt.source_app?.package_name ?? null,
        sourceAppName: evt.source_app?.app_name ?? null,
        payload: parsedPayload.data as Record<string, unknown>,
        clientRiskScore: evt.risk ? Math.round(evt.risk.score) : null,
        clientRiskLevel: evt.risk?.level ?? null,
        clientRiskCategories: evt.risk?.categories ?? [],
        metadata: evt.metadata,
        moderationStatus,
      });

      if (!inserted) {
        results.push({ event_id: evt.event_id, status: 'DUPLICATE' });
        duplicate++;
        continue;
      }

      // Project telemetry events into query-optimized tables
      if (evt.event_type === 'APP_USAGE' && evt.source_app) {
        const p = parsedPayload.data as {
          usage_date: string;
          total_duration_ms: number;
          session_count: number;
          longest_session_ms: number;
          is_unusually_long: boolean;
          timezone: string;
        };
        await this.usageRepo.upsertAppUsage({
          deviceId: authDevice.deviceId,
          childProfileId: authDevice.childProfileId,
          packageName: evt.source_app.package_name,
          appName: evt.source_app.app_name,
          usageDate: p.usage_date,
          totalDurationMs: p.total_duration_ms,
          sessionCount: p.session_count,
          longestSessionMs: p.longest_session_ms,
          isUnusuallyLong: p.is_unusually_long,
          timezone: p.timezone,
        });
      } else if (evt.event_type === 'APP_INSTALLED') {
        const p = parsedPayload.data as {
          package_name: string;
          app_name: string;
          version_name?: string;
          version_code?: number;
          installed_at: string;
        };
        await this.installedAppsRepo.upsertInstalled({
          deviceId: authDevice.deviceId,
          packageName: p.package_name,
          appName: p.app_name,
          versionName: p.version_name ?? null,
          versionCode: p.version_code ?? null,
          installedAt: new Date(p.installed_at),
        });
      } else if (evt.event_type === 'APP_UNINSTALLED') {
        const p = parsedPayload.data as {
          package_name: string;
          app_name: string;
          removed_at: string;
          is_replacing: boolean;
        };
        if (!p.is_replacing) {
          await this.installedAppsRepo.markUninstalled({
            deviceId: authDevice.deviceId,
            packageName: p.package_name,
            appName: p.app_name,
            uninstalledAt: new Date(p.removed_at),
          });
        }
      } else if (evt.event_type === 'PERMISSION_STATUS_CHANGED') {
        const p = parsedPayload.data as {
          permission_name: string;
          status: 'GRANTED' | 'DENIED';
          checked_at: string;
        };
        await this.devicesRepo.upsertPermission({
          deviceId: authDevice.deviceId,
          permissionName: p.permission_name,
          isGranted: p.status === 'GRANTED',
          checkedAt: new Date(p.checked_at),
        });
      } else if (moderationStatus === 'PENDING') {
        await this.moderationQueue.enqueue(evt.event_id);
      }

      results.push({ event_id: evt.event_id, status: 'ACCEPTED' });
      accepted++;
    }

    return {
      device_id: authDevice.deviceId,
      summary: { accepted, duplicate, rejected },
      results,
    };
  }

  async listContentDetections(
    userId: string,
    params: { deviceId?: string; limit: number; offset?: number },
  ) {
    const familyDevices = await this.devicesRepo.listDevicesByUser(userId);
    let targetIds = familyDevices.map((d) => d.id);
    if (params.deviceId) {
      if (!familyDevices.some((d) => d.id === params.deviceId)) {
        throw new ForbiddenError('Requested device is not accessible by this account.');
      }
      targetIds = [params.deviceId];
    }
    const deviceNames = new Map(familyDevices.map((d) => [d.id, d.deviceName]));
    const offset = Math.max(0, params.offset ?? 0);
    // Fetch a generous newest-first window so filtering benign visual frames preserves accurate pagination
    const fetchLimit = Math.min(500, (offset + params.limit + 1) * 2);
    const rows = await this.eventsRepo.listEventsByDevices({
      deviceIds: targetIds,
      eventTypes: ['TEXT_DETECTED', 'SCREENSHOT_CAPTURED'],
      limit: fetchLimit,
      offset: 0,
    });
    const modResults = this.moderationRepo
      ? await this.moderationRepo.listByEventIds(rows.map((r) => r.eventId))
      : [];
    const modsByEvent = new Map<string, typeof modResults>();
    for (const m of modResults) {
      const list = modsByEvent.get(m.eventId) ?? [];
      list.push(m);
      modsByEvent.set(m.eventId, list);
    }

    const filteredRows = rows.filter((e) => {
      if (e.eventType === 'TEXT_DETECTED') return true;
      // Only surface standalone visual SCREENSHOT_CAPTURED frames that were flagged MEDIUM/HIGH/CRITICAL
      if (!e.payload.visual_screening_requested) return false;
      const stages = modsByEvent.get(e.eventId) ?? [];
      const finalMod = stages[stages.length - 1];
      return Boolean(finalMod && finalMod.riskLevel !== 'LOW');
    });

    const pageRows = filteredRows.slice(offset, offset + params.limit);
    const hasMore = filteredRows.length > offset + params.limit;

    const detections = pageRows.map((e) => {
      const stages = modsByEvent.get(e.eventId) ?? [];
      const finalMod = stages[stages.length - 1] ?? null;
      const isVisualOnly = e.eventType === 'SCREENSHOT_CAPTURED';
      const hint = e.payload.client_visual_hint as
        | { label?: string; engine?: string; category?: string }
        | undefined;
      return {
        event_id: e.eventId,
        device_id: e.deviceId,
        device_name: deviceNames.get(e.deviceId) ?? 'Device',
        child_profile_id: e.childProfileId,
        timestamp: e.eventTimestamp.toISOString(),
        source_app: {
          package_name: e.sourcePackageName ?? 'unknown',
          app_name: e.sourceAppName ?? 'Unknown',
        },
        text_excerpt: isVisualOnly
          ? `[Visual Reel/Video Frame] ${finalMod?.reason ?? hint?.label ?? 'Flagged visual content'}`
          : String(e.payload.text_excerpt ?? ''),
        matched_rules: Array.isArray(e.payload.matched_rules)
          ? (e.payload.matched_rules as string[])
          : hint?.engine
            ? [`visual_${hint.engine}`]
            : [],
        capture_source: isVisualOnly
          ? 'VISUAL_FRAME'
          : e.payload.capture_source
            ? String(e.payload.capture_source)
            : 'ACCESSIBILITY',
        window_context: isVisualOnly
          ? 'visual_video_frame'
          : e.payload.window_context
            ? String(e.payload.window_context)
            : null,
        screenshot_media_ref: isVisualOnly
          ? e.payload.media_ref
            ? String(e.payload.media_ref)
            : null
          : e.payload.screenshot_media_ref
            ? String(e.payload.screenshot_media_ref)
            : null,
        client_risk: {
          score: e.clientRiskScore,
          level: e.clientRiskLevel,
          categories: e.clientRiskCategories,
        },
        moderation_status: e.moderationStatus,
        moderation: finalMod
          ? {
              stage: finalMod.stage,
              provider: finalMod.provider,
              model_name: finalMod.modelName,
              risk_level: finalMod.riskLevel,
              categories: finalMod.categories,
              confidence: finalMod.confidence,
              reason: finalMod.reason,
              recommended_action: finalMod.recommendedAction,
              requires_parent_notification: finalMod.requiresParentNotification,
              latency_ms: finalMod.latencyMs,
            }
          : null,
      };
    });

    return { detections, hasMore };
  }
}
