import { Router, type RequestHandler } from 'express';
import { validateBody } from '../../middleware/validate.js';
import { uploadScreenshotSchema } from './media.schema.js';
import type { MediaService } from './media.service.js';

export function createMediaRouter(
  mediaService: MediaService,
  requireDeviceAuth: RequestHandler,
  requireParentAuth: RequestHandler,
  uploadRateLimit?: RequestHandler,
) {
  const router = Router();
  const limitMiddleware: RequestHandler[] = uploadRateLimit ? [uploadRateLimit] : [];

  router.post(
    '/screenshots',
    requireDeviceAuth,
    ...limitMiddleware,
    validateBody(uploadScreenshotSchema),
    async (req, res, next) => {
      try {
        const result = await mediaService.uploadScreenshot(req.device!, req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/screenshots/:mediaRef', requireParentAuth, async (req, res, next) => {
    try {
      const result = await mediaService.getScreenshotForParent(
        req.parent!.userId,
        String(req.params.mediaRef),
      );
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Length', String(result.sizeBytes));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(result.buffer);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
