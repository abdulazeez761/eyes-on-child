import { Router, type RequestHandler } from 'express';
import type { AppsService } from './apps.service.js';

export function createAppsRouter(appsService: AppsService, requireParentAuth: RequestHandler) {
  const router = Router();
  router.use(requireParentAuth);

  router.get('/', async (req, res, next) => {
    try {
      const deviceId = typeof req.query.device_id === 'string' ? req.query.device_id : undefined;
      const includeUninstalled = req.query.include_uninstalled === 'true';
      const result = await appsService.listInstalledApps(req.parent!.userId, {
        deviceId,
        includeUninstalled,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
