import { Router, type RequestHandler } from 'express';
import { validateBody } from '../../middleware/validate.js';
import { createPairingCodeSchema, heartbeatSchema, pairDeviceSchema } from './devices.schema.js';
import type { DevicesService } from './devices.service.js';

export function createDevicesRouter(
  devicesService: DevicesService,
  requireParentAuth: RequestHandler,
  requireDeviceAuth: RequestHandler,
) {
  const router = Router();

  // Device pairing (public, secured by single-use short-lived 6-char pairing code)
  router.post('/pair', validateBody(pairDeviceSchema), async (req, res, next) => {
    try {
      const result = await devicesService.pairDevice(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Device heartbeat (Device JWT)
  router.post(
    '/heartbeat',
    requireDeviceAuth,
    validateBody(heartbeatSchema),
    async (req, res, next) => {
      try {
        const result = await devicesService.recordHeartbeat(req.device!.deviceId, req.body);
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Parent-managed endpoints
  router.post(
    '/pairing-codes',
    requireParentAuth,
    validateBody(createPairingCodeSchema),
    async (req, res, next) => {
      try {
        const result = await devicesService.createPairingCode(
          req.parent!.userId,
          req.body.child_profile_id,
        );
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/', requireParentAuth, async (req, res, next) => {
    try {
      const devices = await devicesService.listDevices(req.parent!.userId);
      res.json({ devices });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:deviceId', requireParentAuth, async (req, res, next) => {
    try {
      const device = await devicesService.getDevice(req.parent!.userId, String(req.params.deviceId));
      res.json({ device });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:deviceId/revoke', requireParentAuth, async (req, res, next) => {
    try {
      const device = await devicesService.revokeDevice(req.parent!.userId, String(req.params.deviceId));
      res.json({ device });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
