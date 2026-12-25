import crypto from 'node:crypto';
import type { AppEnv } from '../../config/env.js';
import type { AuditService } from '../../services/audit.service.js';
import { AppError, BadRequestError, NotFoundError } from '../../utils/errors.js';
import type { EncryptedScreenshotStorage } from './media.storage.js';

export class MediaService {
  constructor(
    private readonly storage: EncryptedScreenshotStorage,
    private readonly auditService: AuditService,
    private readonly env: AppEnv,
  ) {}

  async uploadScreenshot(
    authDevice: { deviceId: string; userId: string; childProfileId: string },
    input: {
      source_event_id: string;
      authorized_session_id: string;
      content_type: 'image/webp' | 'image/jpeg' | 'image/png';
      image_base64: string;
      width: number;
      height: number;
      sha256: string;
    },
  ) {
    const rawBuffer = Buffer.from(input.image_base64, 'base64');
    if (rawBuffer.length === 0) {
      throw new BadRequestError('Decoded screenshot is empty.', undefined, 'EMPTY_IMAGE');
    }
    if (rawBuffer.length > this.env.SCREENSHOT_MAX_BYTES) {
      throw new BadRequestError(
        `Screenshot exceeds maximum allowed size (${this.env.SCREENSHOT_MAX_BYTES} bytes).`,
        undefined,
        'IMAGE_TOO_LARGE',
      );
    }

    const actualSha = crypto.createHash('sha256').update(rawBuffer).digest('hex');
    if (actualSha !== input.sha256.toLowerCase()) {
      throw new BadRequestError('Screenshot SHA-256 digest mismatch.', undefined, 'SHA256_MISMATCH');
    }

    const mediaRef = `scr_${crypto.randomUUID().replace(/-/g, '')}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.env.SCREENSHOT_TTL_DAYS * 86_400_000);

    await this.storage.put(
      {
        mediaRef,
        userId: authDevice.userId,
        deviceId: authDevice.deviceId,
        childProfileId: authDevice.childProfileId,
        sourceEventId: input.source_event_id,
        authorizedSessionId: input.authorized_session_id,
        contentType: input.content_type,
        sizeBytes: rawBuffer.length,
        width: input.width,
        height: input.height,
        sha256: actualSha,
        expiresAt,
        createdAt: now,
      },
      rawBuffer,
    );

    await this.auditService.log({
      userId: authDevice.userId,
      actorType: 'DEVICE',
      actorId: authDevice.deviceId,
      action: 'SCREENSHOT_UPLOADED',
      resourceType: 'SCREENSHOT',
      details: {
        media_ref: mediaRef,
        source_event_id: input.source_event_id,
        authorized_session_id: input.authorized_session_id,
        size_bytes: rawBuffer.length,
      },
    });

    return {
      media_ref: mediaRef,
      content_type: input.content_type,
      size_bytes: rawBuffer.length,
      width: input.width,
      height: input.height,
      sha256: actualSha,
      authorized_session_id: input.authorized_session_id,
      expires_at: expiresAt.toISOString(),
    };
  }

  async getScreenshotForParent(userId: string, mediaRef: string) {
    if (!/^scr_[a-f0-9]{32}$/.test(mediaRef)) {
      throw new NotFoundError('Screenshot not found.');
    }
    const meta = await this.storage.getMeta(mediaRef);
    if (!meta || meta.userId !== userId) {
      // Never leak existence across family accounts
      throw new NotFoundError('Screenshot not found.');
    }
    if (meta.expiresAt.getTime() <= Date.now()) {
      await this.storage.delete(mediaRef);
      throw new AppError(410, 'SCREENSHOT_EXPIRED', 'Screenshot has expired per retention policy.');
    }

    const result = await this.storage.getDecrypted(mediaRef);
    if (!result) {
      throw new NotFoundError('Screenshot not found.');
    }

    await this.auditService.log({
      userId,
      actorType: 'PARENT',
      actorId: userId,
      action: 'SCREENSHOT_VIEWED',
      resourceType: 'SCREENSHOT',
      details: { media_ref: mediaRef, device_id: meta.deviceId },
    });

    return {
      buffer: result.buffer,
      contentType: result.meta.contentType,
      sizeBytes: result.meta.sizeBytes,
    };
  }
}
