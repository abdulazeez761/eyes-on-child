import { Router, type RequestHandler } from 'express';
import { validateBody } from '../../middleware/validate.js';
import { batchEventsEnvelopeSchema } from './events.schema.js';
import type { EventsService } from './events.service.js';

export function createEventsRouter(
  eventsService: EventsService,
  requireDeviceAuth: RequestHandler,
  requireParentAuth: RequestHandler,
  batchRateLimit?: RequestHandler,
) {
  const router = Router();
  const limitMiddleware: RequestHandler[] = batchRateLimit ? [batchRateLimit] : [];

  router.post(
    '/batch',
    requireDeviceAuth,
    ...limitMiddleware,
    validateBody(batchEventsEnvelopeSchema),
    async (req, res, next) => {
      try {
        const result = await eventsService.ingestBatch(req.device!, req.body);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Parent-scoped inspection of flagged content detections (newest -> oldest, paginated 20/page default)
  router.get('/detections', requireParentAuth, async (req, res, next) => {
    try {
      const deviceId = typeof req.query.device_id === 'string' ? req.query.device_id : undefined;
      const limit = Math.min(Math.max(Number(req.query.limit ?? 20) || 20, 1), 100);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const { detections, hasMore } = await eventsService.listContentDetections(
        req.parent!.userId,
        {
          deviceId,
          limit,
          offset,
        },
      );
      res.json({
        detections,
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

  return router;
}
