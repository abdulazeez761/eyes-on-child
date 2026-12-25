import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface StoredScreenshotMeta {
  mediaRef: string;
  userId: string;
  deviceId: string;
  childProfileId: string;
  sourceEventId: string;
  authorizedSessionId: string;
  contentType: 'image/webp' | 'image/jpeg' | 'image/png';
  sizeBytes: number;
  width: number;
  height: number;
  sha256: string;
  expiresAt: Date;
  createdAt: Date;
}

interface EncryptedEntry {
  meta: StoredScreenshotMeta;
  ivHex: string;
  tagHex: string;
  ciphertext?: Buffer;
  filePath?: string;
}

/**
 * Encrypts authorized screenshots at rest using AES-256-GCM.
 * Uses local encrypted files in postgres/disk mode or in-memory encrypted buffers in memory/test mode.
 */
export class EncryptedScreenshotStorage {
  private readonly key: Buffer;
  private readonly entries = new Map<string, EncryptedEntry>();

  constructor(
    encryptionSecret: string,
    private readonly diskDir?: string,
  ) {
    this.key = crypto.createHash('sha256').update(encryptionSecret).digest();
  }

  async put(meta: StoredScreenshotMeta, plaintext: Buffer): Promise<void> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    if (this.diskDir) {
      await fs.mkdir(this.diskDir, { recursive: true });
      const filePath = path.join(this.diskDir, `${meta.mediaRef}.enc`);
      await fs.writeFile(filePath, encrypted);
      this.entries.set(meta.mediaRef, {
        meta,
        ivHex: iv.toString('hex'),
        tagHex: tag.toString('hex'),
        filePath,
      });
    } else {
      this.entries.set(meta.mediaRef, {
        meta,
        ivHex: iv.toString('hex'),
        tagHex: tag.toString('hex'),
        ciphertext: encrypted,
      });
    }
  }

  async getMeta(mediaRef: string): Promise<StoredScreenshotMeta | null> {
    return this.entries.get(mediaRef)?.meta ?? null;
  }

  async getDecrypted(mediaRef: string): Promise<{ meta: StoredScreenshotMeta; buffer: Buffer } | null> {
    const entry = this.entries.get(mediaRef);
    if (!entry) return null;

    const encrypted = entry.filePath
      ? await fs.readFile(entry.filePath).catch(() => null)
      : entry.ciphertext ?? null;
    if (!encrypted) return null;

    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(entry.ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(entry.tagHex, 'hex'));
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return { meta: entry.meta, buffer: decrypted };
  }

  async delete(mediaRef: string): Promise<void> {
    const entry = this.entries.get(mediaRef);
    this.entries.delete(mediaRef);
    if (entry?.filePath) {
      await fs.unlink(entry.filePath).catch(() => undefined);
    }
  }

  async pruneExpired(now = new Date()): Promise<number> {
    let deleted = 0;
    for (const [ref, entry] of this.entries.entries()) {
      if (entry.meta.expiresAt.getTime() <= now.getTime()) {
        await this.delete(ref);
        deleted++;
      }
    }
    return deleted;
  }

  /** Exposed for tests to assert ciphertext never contains plaintext image bytes. */
  getRawCiphertextForTest(mediaRef: string): Buffer | undefined {
    return this.entries.get(mediaRef)?.ciphertext;
  }
}
