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
      const metaPath = path.join(this.diskDir, `${meta.mediaRef}.meta.json`);
      const metaTmpPath = `${metaPath}.${process.pid}.tmp`;
      await fs.writeFile(filePath, encrypted);
      const entry: EncryptedEntry = {
        meta,
        ivHex: iv.toString('hex'),
        tagHex: tag.toString('hex'),
        filePath,
      };
      await fs.writeFile(
        metaTmpPath,
        JSON.stringify({
          meta: {
            ...meta,
            expiresAt: meta.expiresAt.toISOString(),
            createdAt: meta.createdAt.toISOString(),
          },
          ivHex: entry.ivHex,
          tagHex: entry.tagHex,
        }),
        'utf8',
      );
      await fs.rename(metaTmpPath, metaPath);
      this.entries.set(meta.mediaRef, entry);
    } else {
      this.entries.set(meta.mediaRef, {
        meta,
        ivHex: iv.toString('hex'),
        tagHex: tag.toString('hex'),
        ciphertext: encrypted,
      });
    }
  }

  private async loadEntryFromDisk(mediaRef: string): Promise<EncryptedEntry | null> {
    if (!this.diskDir) return null;
    const metaPath = path.join(this.diskDir, `${mediaRef}.meta.json`);
    const filePath = path.join(this.diskDir, `${mediaRef}.enc`);
    const raw = await fs.readFile(metaPath, 'utf8').catch(() => null);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {
        meta: Omit<StoredScreenshotMeta, 'expiresAt' | 'createdAt'> & {
          expiresAt: string;
          createdAt: string;
        };
        ivHex: string;
        tagHex: string;
      };
      const entry: EncryptedEntry = {
        meta: {
          ...parsed.meta,
          expiresAt: new Date(parsed.meta.expiresAt),
          createdAt: new Date(parsed.meta.createdAt),
        },
        ivHex: parsed.ivHex,
        tagHex: parsed.tagHex,
        filePath,
      };
      this.entries.set(mediaRef, entry);
      return entry;
    } catch {
      return null;
    }
  }

  async getMeta(mediaRef: string): Promise<StoredScreenshotMeta | null> {
    const existing = this.entries.get(mediaRef) ?? (await this.loadEntryFromDisk(mediaRef));
    return existing?.meta ?? null;
  }

  async getDecrypted(mediaRef: string): Promise<{ meta: StoredScreenshotMeta; buffer: Buffer } | null> {
    const entry = this.entries.get(mediaRef) ?? (await this.loadEntryFromDisk(mediaRef));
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
    if (this.diskDir) {
      await fs.unlink(path.join(this.diskDir, `${mediaRef}.enc`)).catch(() => undefined);
      await fs.unlink(path.join(this.diskDir, `${mediaRef}.meta.json`)).catch(() => undefined);
    }
  }

  async preloadFromDisk(): Promise<number> {
    if (!this.diskDir) return 0;
    const files = await fs.readdir(this.diskDir).catch(() => [] as string[]);
    let loaded = 0;
    for (const file of files) {
      if (!file.endsWith('.meta.json')) continue;
      const mediaRef = file.slice(0, -'.meta.json'.length);
      if (this.entries.has(mediaRef)) continue;
      const entry = await this.loadEntryFromDisk(mediaRef);
      if (entry) loaded++;
    }
    return loaded;
  }

  async pruneExpired(now = new Date()): Promise<number> {
    await this.preloadFromDisk();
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
