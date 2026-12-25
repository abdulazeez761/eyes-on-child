import jwt, { type SignOptions } from 'jsonwebtoken';
import type { AppEnv } from '../config/env.js';
import { UnauthorizedError } from './errors.js';

export interface ParentAccessClaims {
  sub: string;
  typ: 'PARENT';
  role: 'PARENT' | 'ADMIN';
  email: string;
}

export interface DeviceAccessClaims {
  sub: string;
  typ: 'DEVICE';
  uid: string;
  pid: string;
}

export interface RefreshClaims {
  sub: string;
  typ: 'PARENT' | 'DEVICE';
  fid: string;
  jti: string;
}

export class JwtService {
  constructor(private readonly env: AppEnv) {}

  signParentAccess(user: { id: string; role: 'PARENT' | 'ADMIN'; email: string }): string {
    const claims: ParentAccessClaims = {
      sub: user.id,
      typ: 'PARENT',
      role: user.role,
      email: user.email,
    };
    const opts: SignOptions = { expiresIn: this.env.JWT_ACCESS_TTL as SignOptions['expiresIn'] };
    return jwt.sign(claims, this.env.JWT_ACCESS_SECRET, opts);
  }

  signDeviceAccess(device: { id: string; userId: string; childProfileId: string }): string {
    const claims: DeviceAccessClaims = {
      sub: device.id,
      typ: 'DEVICE',
      uid: device.userId,
      pid: device.childProfileId,
    };
    const opts: SignOptions = { expiresIn: this.env.DEVICE_ACCESS_TTL as SignOptions['expiresIn'] };
    return jwt.sign(claims, this.env.JWT_ACCESS_SECRET, opts);
  }

  signRefreshToken(params: {
    subjectId: string;
    subjectType: 'PARENT' | 'DEVICE';
    familyId: string;
    tokenId: string;
    ttlDays: number;
  }): string {
    const claims: RefreshClaims = {
      sub: params.subjectId,
      typ: params.subjectType,
      fid: params.familyId,
      jti: params.tokenId,
    };
    return jwt.sign(claims, this.env.JWT_REFRESH_SECRET, {
      expiresIn: `${params.ttlDays}d`,
    });
  }

  verifyAccessToken(token: string): ParentAccessClaims | DeviceAccessClaims {
    try {
      const decoded = jwt.verify(token, this.env.JWT_ACCESS_SECRET) as
        | ParentAccessClaims
        | DeviceAccessClaims;
      if (!decoded || !decoded.sub || (decoded.typ !== 'PARENT' && decoded.typ !== 'DEVICE')) {
        throw new UnauthorizedError('Invalid access token', 'INVALID_TOKEN');
      }
      return decoded;
    } catch (err) {
      if (err instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError('Access token expired', 'TOKEN_EXPIRED');
      }
      throw new UnauthorizedError('Invalid access token', 'INVALID_TOKEN');
    }
  }

  verifyRefreshToken(token: string): RefreshClaims {
    try {
      const decoded = jwt.verify(token, this.env.JWT_REFRESH_SECRET) as RefreshClaims;
      if (!decoded || !decoded.sub || !decoded.fid || !decoded.jti) {
        throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
      }
      return decoded;
    } catch (err) {
      if (err instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
      }
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }
  }
}
