import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { validateBody } from '../../middleware/validate.js';
import { loginSchema, logoutSchema, refreshSchema, registerSchema } from './auth.schema.js';
import type { AuthService } from './auth.service.js';

const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
});

export function createAuthRouter(
  authService: AuthService,
  authRateLimit?: RequestHandler,
  requireParentAuth?: RequestHandler,
) {
  const router = Router();
  const limitMiddleware: RequestHandler[] = authRateLimit ? [authRateLimit] : [];

  router.post('/register', ...limitMiddleware, validateBody(registerSchema), async (req, res, next) => {
    try {
      const result = await authService.register(req.body);
      res.status(201).json({
        user: result.user,
        access_token: result.access_token,
        refresh_token: result.refresh_token,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', ...limitMiddleware, validateBody(loginSchema), async (req, res, next) => {
    try {
      const result = await authService.login(req.body);
      res.status(200).json({
        user: result.user,
        access_token: result.access_token,
        refresh_token: result.refresh_token,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/refresh', validateBody(refreshSchema), async (req, res, next) => {
    try {
      const tokens = await authService.refreshParentToken(req.body.refresh_token);
      res.status(200).json(tokens);
    } catch (err) {
      next(err);
    }
  });

  router.post('/device/refresh', validateBody(refreshSchema), async (req, res, next) => {
    try {
      const tokens = await authService.refreshDeviceToken(req.body.refresh_token);
      res.status(200).json(tokens);
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', validateBody(logoutSchema), async (req, res, next) => {
    try {
      await authService.logout(req.body.refresh_token);
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  });

  if (requireParentAuth) {
    router.delete(
      '/account',
      requireParentAuth,
      validateBody(deleteAccountSchema),
      async (req, res, next) => {
        try {
          await authService.deleteAccount(req.parent!.userId, req.body.password);
          res.status(204).send();
        } catch (err) {
          next(err);
        }
      },
    );
  }

  return router;
}
