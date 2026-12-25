import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type {
  IAlertRepository,
  IDeviceRepository,
  IEventRepository,
  INotificationRepository,
} from '../../database/repositories.js';
import { validateBody } from '../../middleware/validate.js';
import type { AuditService } from '../../services/audit.service.js';
import { NotFoundError } from '../../utils/errors.js';

const updateAlertStatusSchema = z.object({
  status: z.enum(['ACKNOWLEDGED', 'DISMISSED']),
});

export function createAlertsRouter(
  alertsRepo: IAlertRepository,
  devicesRepo: IDeviceRepository,
  eventsRepo: IEventRepository,
  notificationsRepo: INotificationRepository,
  auditService: AuditService,
  requireParentAuth: RequestHandler,
) {
  const router = Router();
  router.use(requireParentAuth);

  router.get('/', async (req, res, next) => {
    try {
      const userId = req.parent!.userId;
      const limit = Math.min(Math.max(Number(req.query.limit ?? 20) || 20, 1), 100);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const [fetchedAlerts, devices] = await Promise.all([
        alertsRepo.listAlertsByUser(userId, limit + 1, offset),
        devicesRepo.listDevicesByUser(userId),
      ]);
      const hasMore = fetchedAlerts.length > limit;
      const alerts = fetchedAlerts.slice(0, limit);
      const deviceNameById = new Map(devices.map((d) => [d.id, d.deviceName]));

      const enriched = await Promise.all(
        alerts.map(async (a) => {
          const [evt, notifLogs] = await Promise.all([
            a.eventId ? eventsRepo.findByEventId(a.eventId) : Promise.resolve(null),
            notificationsRepo.listLogsByAlertId(a.id),
          ]);
          return {
            id: a.id,
            child_profile_id: a.childProfileId,
            device_id: a.deviceId,
            device_name: deviceNameById.get(a.deviceId) ?? 'Device',
            event_id: a.eventId,
            source_app: evt
              ? {
                  package_name: evt.sourcePackageName ?? 'unknown',
                  app_name: evt.sourceAppName ?? 'Unknown',
                }
              : null,
            text_excerpt: evt?.payload?.text_excerpt ? String(evt.payload.text_excerpt) : null,
            screenshot_media_ref: evt?.payload?.screenshot_media_ref
              ? String(evt.payload.screenshot_media_ref)
              : evt?.payload?.media_ref
                ? String(evt.payload.media_ref)
                : null,
            category: a.category,
            risk_level: a.riskLevel,
            title: a.title,
            reason: a.reason,
            recommended_action: a.recommendedAction,
            status: a.status,
            notifications: notifLogs.map((n) => ({
              channel: n.channel,
              delivery_status: n.deliveryStatus,
              sent_at: n.sentAt?.toISOString() ?? null,
              error_message: n.errorMessage,
            })),
            created_at: a.createdAt.toISOString(),
            acknowledged_at: a.acknowledgedAt?.toISOString() ?? null,
          };
        }),
      );

      res.json({
        alerts: enriched,
        pagination: {
          limit,
          offset,
          has_more: hasMore,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/:alertId',
    validateBody(updateAlertStatusSchema),
    async (req, res, next) => {
      try {
        const userId = req.parent!.userId;
        const alertId = String(req.params.alertId);
        const updated = await alertsRepo.updateAlertStatus(alertId, userId, req.body.status);
        if (!updated) {
          throw new NotFoundError('Alert not found in your family account.');
        }
        await auditService.log({
          userId,
          actorType: 'PARENT',
          actorId: userId,
          action: `ALERT_${req.body.status}`,
          resourceType: 'ALERT',
          resourceId: updated.id,
        });
        res.json({
          alert: {
            id: updated.id,
            status: updated.status,
            acknowledged_at: updated.acknowledgedAt?.toISOString() ?? null,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
