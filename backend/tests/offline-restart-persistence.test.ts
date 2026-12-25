import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { createMemoryRepositories } from '../src/database/memory/memoryRepositories.js';
import { InMemoryCacheStore } from '../src/database/redis.js';
import { EncryptedScreenshotStorage } from '../src/modules/media/media.storage.js';

describe('Offline backend restart persistence (memory driver + disk screenshots)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves paired device credentials, refresh tokens, and synced cached events across backend restarts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fg-restart-test-'));
    tempDirs.push(tmpDir);
    const persistPath = path.join(tmpDir, 'local_state.json');

    const env = loadEnv({
      NODE_ENV: 'test',
      STORAGE_DRIVER: 'memory',
      LOG_LEVEL: 'silent',
      MODERATION_STAGE2_PROVIDER: 'rules_only',
      MODERATION_VISUAL_PROVIDER: 'hint_only',
    });
    const logger = createLogger('silent');

    // Boot 1: Parent creates account, child profile, and pairs child phone
    const repos1 = createMemoryRepositories({ persistPath });
    const boot1 = createApp({ env, logger, repos: repos1, cache: new InMemoryCacheStore() });

    const reg = await request(boot1.app).post('/api/v1/auth/register').send({
      email: 'parent-restart@example.com',
      password: 'Password123!',
      full_name: 'Parent Restart',
    });
    expect(reg.status).toBe(201);
    const parentToken = reg.body.access_token as string;

    const profileRes = await request(boot1.app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ display_name: 'Child A', birth_year: 2015 });
    expect(profileRes.status).toBe(201);

    const profileId = profileRes.body.profile.id as string;

    const codeRes = await request(boot1.app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ child_profile_id: profileId });
    expect(codeRes.status).toBe(201);

    const pairRes = await request(boot1.app).post('/api/v1/devices/pair').send({
      pairing_code: codeRes.body.pairing_code,
      device_name: 'Child Honor Phone',
      android_version: 35,
      app_version: '1.0.0',
    });
    expect(pairRes.status).toBe(201);
    const deviceId = pairRes.body.device.id as string;
    const childProfileId = profileId;
    const deviceRefreshToken = pairRes.body.refresh_token as string;

    // Simulate parent shutting down backend
    await repos1.close();

    // Boot 2: Parent starts backend later; child phone refreshes token & sends cached detection
    const repos2 = createMemoryRepositories({ persistPath });
    const boot2 = createApp({ env, logger, repos: repos2, cache: new InMemoryCacheStore() });

    const refreshRes = await request(boot2.app)
      .post('/api/v1/auth/device/refresh')
      .send({ refresh_token: deviceRefreshToken });
    expect(refreshRes.status).toBe(200);
    const freshDeviceAccess = refreshRes.body.access_token as string;

    const textEventId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const imgBuf = Buffer.from('fake-compressed-screenshot-bytes-offline');
    const sha256 = crypto.createHash('sha256').update(imgBuf).digest('hex');

    const uploadRes = await request(boot2.app)
      .post('/api/v1/media/screenshots')
      .set('Authorization', `Bearer ${freshDeviceAccess}`)
      .send({
        source_event_id: textEventId,
        authorized_session_id: sessionId,
        content_type: 'image/jpeg',
        image_base64: imgBuf.toString('base64'),
        width: 540,
        height: 960,
        sha256,
      });
    expect(uploadRes.status).toBe(201);
    const mediaRef = uploadRes.body.media_ref as string;

    const batchRes = await request(boot2.app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${freshDeviceAccess}`)
      .send({
        device_id: deviceId,
        events: [
          {
            event_id: textEventId,
            schema_version: '1.0.0',
            device_id: deviceId,
            child_profile_id: childProfileId,
            event_type: 'TEXT_DETECTED',
            timestamp: new Date(Date.now() - 3600_000).toISOString(),
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              text_excerpt: 'kill yourself idiot',
              text_hash: crypto.createHash('sha256').update('kill yourself idiot').digest('hex'),
              char_count: 19,
              matched_rules: ['self_harm'],
              capture_source: 'ACCESSIBILITY',
              window_context: 'visible_content',
              screenshot_media_ref: mediaRef,
            },
            risk: { score: 90, level: 'CRITICAL', categories: ['SELF_HARM'] },
            metadata: { app_version: '1.0.0', android_version: 35, timezone: 'UTC' },
          },
        ],
      });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.summary.accepted).toBe(1);

    await repos2.close();

    // Boot 3: Parent logs in again and still sees the device & cached event
    const repos3 = createMemoryRepositories({ persistPath });
    const boot3 = createApp({ env, logger, repos: repos3, cache: new InMemoryCacheStore() });

    const loginRes = await request(boot3.app).post('/api/v1/auth/login').send({
      email: 'parent-restart@example.com',
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);

    const devicesRes = await request(boot3.app)
      .get('/api/v1/devices')
      .set('Authorization', `Bearer ${loginRes.body.access_token}`);
    expect(devicesRes.status).toBe(200);
    expect(devicesRes.body.devices).toHaveLength(1);
    expect(devicesRes.body.devices[0].id).toBe(deviceId);

    const savedEvents = await repos3.events.listEventsByDevice(deviceId, 10);
    expect(savedEvents).toHaveLength(1);
    expect(savedEvents[0].eventId).toBe(textEventId);
    expect(savedEvents[0].payload.screenshot_media_ref).toBe(mediaRef);
    await repos3.close();
  });

  it('reloads encrypted screenshots from disk across EncryptedScreenshotStorage restarts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fg-media-restart-'));
    tempDirs.push(tmpDir);
    const secret = 'test-encryption-secret-32-bytes-long!';
    const plaintext = Buffer.from('sensitive-screenshot-payload');
    const mediaRef = `scr_${crypto.randomUUID().replace(/-/g, '')}`;

    const storage1 = new EncryptedScreenshotStorage(secret, tmpDir);
    await storage1.put(
      {
        mediaRef,
        userId: 'user-1',
        deviceId: 'dev-1',
        childProfileId: 'prof-1',
        sourceEventId: crypto.randomUUID(),
        authorizedSessionId: crypto.randomUUID(),
        contentType: 'image/jpeg',
        sizeBytes: plaintext.length,
        width: 540,
        height: 960,
        sha256: crypto.createHash('sha256').update(plaintext).digest('hex'),
        expiresAt: new Date(Date.now() + 86_400_000),
        createdAt: new Date(),
      },
      plaintext,
    );

    // Simulate backend restart with fresh EncryptedScreenshotStorage instance
    const storage2 = new EncryptedScreenshotStorage(secret, tmpDir);
    const decrypted = await storage2.getDecrypted(mediaRef);
    expect(decrypted).not.toBeNull();
    expect(decrypted?.buffer.equals(plaintext)).toBe(true);
    expect(decrypted?.meta.userId).toBe('user-1');
  });
});
