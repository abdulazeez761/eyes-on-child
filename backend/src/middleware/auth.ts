import type { NextFunction, Request, Response } from 'express';
import type { IDeviceRepository } from '../database/repositories.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';
import type { JwtService } from '../utils/jwt.js';

export interface AuthenticatedParent {
  userId: string;
  email: string;
  role: 'PARENT' | 'ADMIN';
}

export interface AuthenticatedDevice {
  deviceId: string;
  userId: string;
  childProfileId: string;
}

declare global {
  namespace Express {
    interface Request {
      parent?: AuthenticatedParent;
      device?: AuthenticatedDevice;
    }
  }
}

function extractBearer(req: Request): string {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing Bearer authorization header', 'MISSING_TOKEN');
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    throw new UnauthorizedError('Empty Bearer token', 'MISSING_TOKEN');
  }
  return token;
}

export function createAuthMiddleware(jwtService: JwtService, devicesRepo: IDeviceRepository) {
  const requireParentAuth = (req: Request, _res: Response, next: NextFunction) => {
    try {
      const claims = jwtService.verifyAccessToken(extractBearer(req));
      if (claims.typ !== 'PARENT') {
        throw new ForbiddenError('Parent access token required', 'WRONG_TOKEN_TYPE');
      }
      req.parent = {
        userId: claims.sub,
        email: claims.email,
        role: claims.role,
      };
      next();
    } catch (err) {
      next(err);
    }
  };

  const requireDeviceAuth = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const claims = jwtService.verifyAccessToken(extractBearer(req));
      if (claims.typ !== 'DEVICE') {
        throw new ForbiddenError('Device access token required', 'WRONG_TOKEN_TYPE');
      }
      const device = await devicesRepo.findDeviceById(claims.sub);
      if (!device || device.status !== 'ACTIVE') {
        throw new UnauthorizedError('Device is revoked or no longer registered', 'DEVICE_REVOKED');
      }
      req.device = {
        deviceId: device.id,
        userId: device.userId,
        childProfileId: device.childProfileId,
      };
      next();
    } catch (err) {
      next(err);
    }
  };

  return { requireParentAuth, requireDeviceAuth };
}
