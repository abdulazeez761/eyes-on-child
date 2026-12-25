import type { AppEnv } from '../../config/env.js';
import type { IAuthRepository, IDeviceRepository } from '../../database/repositories.js';
import type { AuditService } from '../../services/audit.service.js';
import {
  generateUuid,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../../utils/crypto.js';
import { ConflictError, UnauthorizedError } from '../../utils/errors.js';
import type { JwtService } from '../../utils/jwt.js';

export class AuthService {
  constructor(
    private readonly authRepo: IAuthRepository,
    private readonly devicesRepo: IDeviceRepository,
    private readonly jwtService: JwtService,
    private readonly auditService: AuditService,
    private readonly env: AppEnv,
  ) {}

  async register(input: { email: string; password: string; full_name: string }) {
    const existing = await this.authRepo.findUserByEmail(input.email);
    if (existing) {
      throw new ConflictError('An account with this email already exists.', 'EMAIL_EXISTS');
    }

    const passwordHash = await hashPassword(input.password);
    const user = await this.authRepo.createUser({
      email: input.email,
      passwordHash,
      fullName: input.full_name,
    });

    const tokens = await this.issueParentTokenPair(user);
    await this.auditService.log({
      userId: user.id,
      actorType: 'PARENT',
      actorId: user.id,
      action: 'AUTH_REGISTER',
      resourceType: 'USER',
      resourceId: user.id,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        full_name: user.fullName,
        role: user.role,
        created_at: user.createdAt.toISOString(),
      },
      ...tokens,
    };
  }

  async login(input: { email: string; password: string }) {
    const user = await this.authRepo.findUserByEmail(input.email);
    if (!user) {
      throw new UnauthorizedError('Invalid email or password.', 'INVALID_CREDENTIALS');
    }
    const ok = await verifyPassword(input.password, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedError('Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const tokens = await this.issueParentTokenPair(user);
    await this.auditService.log({
      userId: user.id,
      actorType: 'PARENT',
      actorId: user.id,
      action: 'AUTH_LOGIN',
      resourceType: 'USER',
      resourceId: user.id,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        full_name: user.fullName,
        role: user.role,
        created_at: user.createdAt.toISOString(),
      },
      ...tokens,
    };
  }

  async refreshParentToken(refreshToken: string) {
    const claims = this.jwtService.verifyRefreshToken(refreshToken);
    if (claims.typ !== 'PARENT') {
      throw new UnauthorizedError('Parent refresh token required.', 'INVALID_REFRESH_TOKEN');
    }

    const stored = await this.authRepo.findRefreshTokenByHash(sha256Hex(refreshToken));
    if (!stored) {
      throw new UnauthorizedError('Refresh token not recognized.', 'INVALID_REFRESH_TOKEN');
    }
    if (stored.revokedAt) {
      // Reuse detection: invalidate the entire token family immediately
      await this.authRepo.revokeRefreshTokenFamily(stored.familyId);
      await this.auditService.log({
        userId: stored.subjectId,
        actorType: 'SYSTEM',
        actorId: null,
        action: 'AUTH_REFRESH_REUSE_DETECTED',
        resourceType: 'REFRESH_TOKEN_FAMILY',
        resourceId: stored.familyId,
      });
      throw new UnauthorizedError(
        'Refresh token reuse detected. Session family revoked.',
        'TOKEN_REUSE_DETECTED',
      );
    }
    if (stored.expiresAt.getTime() <= Date.now()) {
      await this.authRepo.revokeRefreshToken(stored.id);
      throw new UnauthorizedError('Refresh token expired.', 'REFRESH_TOKEN_EXPIRED');
    }

    const user = await this.authRepo.findUserById(stored.subjectId);
    if (!user) {
      throw new UnauthorizedError('Account no longer exists.', 'INVALID_REFRESH_TOKEN');
    }

    const nextTokens = await this.issueParentTokenPair(user, stored.familyId);
    await this.authRepo.revokeRefreshToken(stored.id, nextTokens._tokenId);

    return {
      access_token: nextTokens.access_token,
      refresh_token: nextTokens.refresh_token,
    };
  }

  async refreshDeviceToken(refreshToken: string) {
    const claims = this.jwtService.verifyRefreshToken(refreshToken);
    if (claims.typ !== 'DEVICE') {
      throw new UnauthorizedError('Device refresh token required.', 'INVALID_REFRESH_TOKEN');
    }

    const stored = await this.authRepo.findRefreshTokenByHash(sha256Hex(refreshToken));
    if (!stored) {
      throw new UnauthorizedError('Refresh token not recognized.', 'INVALID_REFRESH_TOKEN');
    }
    if (stored.revokedAt) {
      await this.authRepo.revokeRefreshTokenFamily(stored.familyId);
      await this.auditService.log({
        userId: null,
        actorType: 'SYSTEM',
        actorId: null,
        action: 'DEVICE_REFRESH_REUSE_DETECTED',
        resourceType: 'REFRESH_TOKEN_FAMILY',
        resourceId: stored.familyId,
        details: { device_id: stored.subjectId },
      });
      throw new UnauthorizedError(
        'Device refresh token reuse detected. Please re-pair device.',
        'TOKEN_REUSE_DETECTED',
      );
    }
    if (stored.expiresAt.getTime() <= Date.now()) {
      await this.authRepo.revokeRefreshToken(stored.id);
      throw new UnauthorizedError('Refresh token expired.', 'REFRESH_TOKEN_EXPIRED');
    }

    const device = await this.devicesRepo.findDeviceById(stored.subjectId);
    if (!device || device.status !== 'ACTIVE') {
      await this.authRepo.revokeRefreshTokenFamily(stored.familyId);
      throw new UnauthorizedError('Device is revoked.', 'DEVICE_REVOKED');
    }

    const nextTokens = await this.issueDeviceTokenPair(device, stored.familyId);
    await this.authRepo.revokeRefreshToken(stored.id, nextTokens._tokenId);

    return {
      access_token: nextTokens.access_token,
      refresh_token: nextTokens.refresh_token,
    };
  }

  async logout(refreshToken: string) {
    const stored = await this.authRepo.findRefreshTokenByHash(sha256Hex(refreshToken));
    if (stored && !stored.revokedAt) {
      await this.authRepo.revokeRefreshTokenFamily(stored.familyId);
    }
  }

  async deleteAccount(userId: string, password: string) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) {
      throw new UnauthorizedError('Account not found.', 'ACCOUNT_NOT_FOUND');
    }
    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedError('Password confirmation failed.', 'INVALID_CREDENTIALS');
    }
    await this.auditService.log({
      userId: null,
      actorType: 'PARENT',
      actorId: userId,
      action: 'AUTH_ACCOUNT_DELETED',
      resourceType: 'USER',
      resourceId: userId,
    });
    await this.authRepo.deleteUser(userId);
  }

  async issueParentTokenPair(
    user: { id: string; role: 'PARENT' | 'ADMIN'; email: string },
    familyId = generateUuid(),
  ) {
    const tokenId = generateUuid();
    const accessToken = this.jwtService.signParentAccess(user);
    const refreshToken = this.jwtService.signRefreshToken({
      subjectId: user.id,
      subjectType: 'PARENT',
      familyId,
      tokenId,
      ttlDays: this.env.JWT_REFRESH_TTL_DAYS,
    });
    const expiresAt = new Date(Date.now() + this.env.JWT_REFRESH_TTL_DAYS * 86_400_000);
    await this.authRepo.createRefreshToken({
      id: tokenId,
      tokenHash: sha256Hex(refreshToken),
      familyId,
      subjectType: 'PARENT',
      subjectId: user.id,
      expiresAt,
    });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      _tokenId: tokenId,
    };
  }

  async issueDeviceTokenPair(
    device: { id: string; userId: string; childProfileId: string },
    familyId = generateUuid(),
  ) {
    const tokenId = generateUuid();
    const accessToken = this.jwtService.signDeviceAccess(device);
    const refreshToken = this.jwtService.signRefreshToken({
      subjectId: device.id,
      subjectType: 'DEVICE',
      familyId,
      tokenId,
      ttlDays: this.env.DEVICE_REFRESH_TTL_DAYS,
    });
    const expiresAt = new Date(Date.now() + this.env.DEVICE_REFRESH_TTL_DAYS * 86_400_000);
    await this.authRepo.createRefreshToken({
      id: tokenId,
      tokenHash: sha256Hex(refreshToken),
      familyId,
      subjectType: 'DEVICE',
      subjectId: device.id,
      expiresAt,
    });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      _tokenId: tokenId,
    };
  }
}
