import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { validateBody } from '../../middleware/validate.js';
import type { NotificationService } from './notification.service.js';

const registerTokenSchema = z.object({
  token: z.string().trim().min(10).max(512),
  platform: z.enum(['WEB', 'ANDROID', 'IOS']).default('WEB'),
});

export function createNotificationsRouter(
  notificationService: NotificationService,
  requireParentAuth: RequestHandler,
) {
  const router = Router();
  router.use(requireParentAuth);

  router.get('/status', (_req, res) => {
    res.json(notificationService.getChannelStatus());
  });

  router.post('/tokens', validateBody(registerTokenSchema), async (req, res, next) => {
    try {
      await notificationService.registerPushToken(
        req.parent!.userId,
        req.body.token,
        req.body.platform,
      );
      res.status(201).json({ status: 'registered' });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
