import { Router, type RequestHandler } from 'express';
import { validateQuery } from '../../middleware/validate.js';
import { usageSummaryQuerySchema } from './usage.schema.js';
import type { UsageService } from './usage.service.js';

export function createUsageRouter(usageService: UsageService, requireParentAuth: RequestHandler) {
  const router = Router();
  router.use(requireParentAuth);

  router.get('/summary', validateQuery(usageSummaryQuerySchema), async (req, res, next) => {
    try {
      const q = req.query as unknown as {
        device_id?: string;
        profile_id?: string;
        date?: string;
        days: number;
      };
      const summary = await usageService.getSummary(req.parent!.userId, q);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
