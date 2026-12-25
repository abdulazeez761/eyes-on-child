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
import { createSqliteRepositories } from '../src/database/sqlite/sqliteRepositories.js';
import { EncryptedScreenshotStorage } from '../src/modules/media/media.storage.js';

describe('Persistent SQLite WAL storage & restart recovery', () => {
  const tempDirs: string[] = [];
  const openRepos: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    for (const r of openRepos.splice(0)) {
      await r.close().catch(() => undefined);
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  function testEnv() {
    return loadEnv({
      NODE_ENV: 'test',
      STORAGE_DRIVER: 'sqlite',
      LOG_LEVEL: 'silent',
      MODERATION_STAGE2_PROVIDER: 'rules_only',
      MODERATION_VISUAL_PROVIDER: 'hint_only',
    });
  }

  it('persists parent account, profiles, devices, refresh tokens, usage, apps, detections, and alerts across SQLite restarts', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fg-sqlite-test-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'familyguard.db');
    const env = testEnv();
    const logger = createLogger('silent');

    // Boot 1: register parent, create child profile, pair device, sync heartbeat + apps + usage + detection
    const repos1 = createSqliteRepositories(dbPath);
    openRepos.push(repos1);
    const boot1 = createApp({ env, logger, repos: repos1, cache: new InMemoryCacheStore() });

    const reg = await request(boot1.app).post('/api/v1/auth/register').send({
      email: 'sqlite-parent@example.com',
      password: 'Password123!',
      full_name: 'SQLite Parent',
    });
    expect(reg.status).toBe(201);
    const parentAccess = reg.body.access_token as string;
    const parentRefresh = reg.body.refresh_token as string;

    // Duplicate email must return 409 just like Postgres
    const dupReg = await request(boot1.app).post('/api/v1/auth/register').send({
      email: 'sqlite-parent@example.com',
      password: 'Password123!',
      full_name: 'Duplicate',
    });
    expect(dupReg.status).toBe(409);

    const prof = await request(boot1.app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${parentAccess}`)
      .send({ display_name: 'Kid SQLite', birth_year: 2015 });
    expect(prof.status).toBe(201);
    const profileId = prof.body.profile.id as string;

    const codeRes = await request(boot1.app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${parentAccess}`)
      .send({ child_profile_id: profileId });
    expect(codeRes.status).toBe(201);

    const pairRes = await request(boot1.app).post('/api/v1/devices/pair').send({
      pairing_code: codeRes.body.pairing_code,
      device_name: 'Honor SQLite Phone',
      manufacturer: 'HONOR',
      model: 'MTN-NX1',
      android_version: 35,
      app_version: '1.0.0',
    });
    expect(pairRes.status).toBe(201);
    const deviceId = pairRes.body.device.id as string;
    const deviceAccess = pairRes.body.access_token as string;
    const deviceRefresh = pairRes.body.refresh_token as string;

    // Send heartbeat + permissions
    const hbRes = await request(boot1.app)
      .post('/api/v1/devices/heartbeat')
      .set('Authorization', `Bearer ${deviceAccess}`)
      .send({
        app_version: '1.0.0',
        android_version: 35,
        battery_percent: 82,
        is_charging: false,
        network_type: 'WIFI',
        monitoring_active: true,
        permissions: { usage_stats: true, accessibility: true },
      });
    expect(hbRes.status).toBe(200);

    // Send APP_INSTALLED, APP_USAGE, and TEXT_DETECTED
    const today = new Date().toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const textEventId = crypto.randomUUID();
    const batchRes = await request(boot1.app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceAccess}`)
      .send({
        device_id: deviceId,
        events: [
          {
            event_id: crypto.randomUUID(),
            schema_version: '1.0.0',
            device_id: deviceId,
            child_profile_id: profileId,
            event_type: 'APP_INSTALLED',
            timestamp: nowIso,
            payload: {
              package_name: 'com.instagram.android',
              app_name: 'Instagram',
              version_name: '300.0',
              version_code: 300,
              installed_at: nowIso,
            },
          },
          {
            event_id: crypto.randomUUID(),
            schema_version: '1.0.0',
            device_id: deviceId,
            child_profile_id: profileId,
            event_type: 'APP_USAGE',
            timestamp: nowIso,
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              usage_date: today,
              window_start: nowIso,
              window_end: nowIso,
              total_duration_ms: 900_000,
              session_count: 3,
              longest_session_ms: 420_000,
              timezone: 'UTC',
            },
          },
          {
            event_id: textEventId,
            schema_version: '1.0.0',
            device_id: deviceId,
            child_profile_id: profileId,
            event_type: 'TEXT_DETECTED',
            timestamp: nowIso,
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              text_excerpt: 'kill yourself worthless idiot',
              text_hash: crypto.createHash('sha256').update('kill yourself worthless idiot').digest('hex'),
              char_count: 29,
              matched_rules: ['self_harm'],
              capture_source: 'ACCESSIBILITY',
            },
            risk: { score: 92, level: 'CRITICAL', categories: ['SELF_HARM'] },
          },
        ],
      });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.summary.accepted).toBe(3);

    await boot1.moderationQueue.drain();
    await repos1.close();

    // Boot 2: Restart backend cleanly against the same SQLite DB file
    const repos2 = createSqliteRepositories(dbPath);
    openRepos.push(repos2);
    const boot2 = createApp({ env, logger, repos: repos2, cache: new InMemoryCacheStore() });

    // Parent refresh token survives restart without re-login!
    const parentRefreshRes = await request(boot2.app)
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: parentRefresh });
    expect(parentRefreshRes.status).toBe(200);
    const freshParentToken = parentRefreshRes.body.access_token as string;

    // Device refresh token survives restart without re-pairing!
    const devRefreshRes = await request(boot2.app)
      .post('/api/v1/auth/device/refresh')
      .send({ refresh_token: deviceRefresh });
    expect(devRefreshRes.status).toBe(200);

    // Health reports sqlite persistent storage
    const healthRes = await request(boot2.app).get('/api/v1/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.storage).toBe('sqlite');
    expect(healthRes.body.persistent).toBe(true);

    // All data survives restart: profiles, devices + permissions, apps, usage, detections, alerts
    const [profilesRes, devicesRes, appsRes, usageRes, detectionsRes, alertsRes] =
      await Promise.all([
        request(boot2.app).get('/api/v1/profiles').set('Authorization', `Bearer ${freshParentToken}`),
        request(boot2.app).get('/api/v1/devices').set('Authorization', `Bearer ${freshParentToken}`),
        request(boot2.app).get('/api/v1/apps').set('Authorization', `Bearer ${freshParentToken}`),
        request(boot2.app).get('/api/v1/usage/summary').set('Authorization', `Bearer ${freshParentToken}`),
        request(boot2.app)
          .get('/api/v1/events/detections')
          .set('Authorization', `Bearer ${freshParentToken}`),
        request(boot2.app).get('/api/v1/alerts').set('Authorization', `Bearer ${freshParentToken}`),
      ]);

    expect(profilesRes.body.profiles).toHaveLength(1);
    expect(devicesRes.body.devices).toHaveLength(1);
    expect(devicesRes.body.devices[0].battery_percent).toBe(82);
    expect(devicesRes.body.devices[0].permissions.accessibility).toBe(true);
    expect(appsRes.body.apps).toHaveLength(1);
    expect(appsRes.body.apps[0].package_name).toBe('com.instagram.android');
    expect(usageRes.body.totals.today_duration_ms).toBe(900_000);
    expect(detectionsRes.body.detections).toHaveLength(1);
    expect(detectionsRes.body.detections[0].event_id).toBe(textEventId);
    expect(alertsRes.body.alerts.length).toBeGreaterThanOrEqual(1);

    // Acknowledge alert and verify status persists across Boot 3
    const alertId = alertsRes.body.alerts[0].id as string;
    const ackRes = await request(boot2.app)
      .patch(`/api/v1/alerts/${alertId}`)
      .set('Authorization', `Bearer ${freshParentToken}`)
      .send({ status: 'ACKNOWLEDGED' });
    expect(ackRes.status).toBe(200);
    await repos2.close();

    // Boot 3: Verify acknowledged alert status persisted
    const repos3 = createSqliteRepositories(dbPath);
    openRepos.push(repos3);
    const boot3 = createApp({ env, logger, repos: repos3, cache: new InMemoryCacheStore() });
    const alertsAfter = await request(boot3.app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${freshParentToken}`);
    expect(alertsAfter.body.alerts[0].status).toBe('ACKNOWLEDGED');
    await repos3.close();
  });

  it('recovers PENDING moderation events left over from an abrupt server shutdown', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fg-sqlite-recover-'));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'familyguard.db');
    const env = testEnv();
    const logger = createLogger('silent');

    // Boot 1: Insert user, profile, device, and a PENDING TEXT_DETECTED event directly
    const repos1 = createSqliteRepositories(dbPath);
    const user = await repos1.auth.createUser({
      email: 'recover@example.com',
      passwordHash: 'hash',
      fullName: 'Recover Parent',
    });
    const profile = await repos1.profiles.createProfile({
      userId: user.id,
      displayName: 'Kid',
      birthYear: 2016,
    });
    const device = await repos1.devices.createDevice({
      userId: user.id,
      childProfileId: profile.id,
      deviceName: 'Phone',
      manufacturer: null,
      model: null,
      androidVersion: 35,
      appVersion: '1.0.0',
    });
    const pendingEventId = crypto.randomUUID();
    await repos1.events.insertEventIdempotent({
      eventId: pendingEventId,
      schemaVersion: '1.0.0',
      deviceId: device.id,
      childProfileId: profile.id,
      eventType: 'TEXT_DETECTED',
      eventTimestamp: new Date(),
      sourcePackageName: 'com.instagram.android',
      sourceAppName: 'Instagram',
      payload: {
        text_excerpt: 'kill yourself idiot',
        matched_rules: ['self_harm'],
        capture_source: 'ACCESSIBILITY',
      },
      clientRiskScore: 95,
      clientRiskLevel: 'CRITICAL',
      clientRiskCategories: ['SELF_HARM'],
      metadata: {},
      moderationStatus: 'PENDING',
    });
    await repos1.close();

    // Boot 2: Startup recovery lists pending event IDs and processes them
    const repos2 = createSqliteRepositories(dbPath);
    const boot2 = createApp({ env, logger, repos: repos2, cache: new InMemoryCacheStore() });
    const pendingIds = await repos2.events.listPendingModerationEventIds();
    expect(pendingIds).toEqual([pendingEventId]);

    for (const id of pendingIds) {
      boot2.moderationQueue.enqueue(id);
    }
    await boot2.moderationQueue.drain();

    const updated = await repos2.events.findByEventId(pendingEventId);
    expect(updated?.moderationStatus).toBe('COMPLETED');
    const alerts = await repos2.alerts.listAlertsByUser(user.id, 10);
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    await repos2.close();
  });

  it('preloads and prunes expired disk screenshots across restarts and recovers memory store from .bak', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fg-media-bak-'));
    tempDirs.push(tmpDir);

    // 1. Screenshot storage preload + pruneExpired across restart
    const mediaDir = path.join(tmpDir, 'screenshots');
    const secret = 'test-secret-key-minimum-32-chars!!';
    const refExpired = `scr_${crypto.randomUUID().replace(/-/g, '')}`;
    const refActive = `scr_${crypto.randomUUID().replace(/-/g, '')}`;
    const buf = Buffer.from('img-bytes');
    const sha = crypto.createHash('sha256').update(buf).digest('hex');

    const storage1 = new EncryptedScreenshotStorage(secret, mediaDir);
    await storage1.put(
      {
        mediaRef: refExpired,
        userId: 'u1',
        deviceId: 'd1',
        childProfileId: 'p1',
        sourceEventId: crypto.randomUUID(),
        authorizedSessionId: crypto.randomUUID(),
        contentType: 'image/webp',
        sizeBytes: buf.length,
        width: 100,
        height: 100,
        sha256: sha,
        expiresAt: new Date(Date.now() - 10_000),
        createdAt: new Date(Date.now() - 20_000),
      },
      buf,
    );
    await storage1.put(
      {
        mediaRef: refActive,
        userId: 'u1',
        deviceId: 'd1',
        childProfileId: 'p1',
        sourceEventId: crypto.randomUUID(),
        authorizedSessionId: crypto.randomUUID(),
        contentType: 'image/webp',
        sizeBytes: buf.length,
        width: 100,
        height: 100,
        sha256: sha,
        expiresAt: new Date(Date.now() + 86_400_000),
        createdAt: new Date(),
      },
      buf,
    );

    const storage2 = new EncryptedScreenshotStorage(secret, mediaDir);
    const preloaded = await storage2.preloadFromDisk();
    expect(preloaded).toBe(2);
    const pruned = await storage2.pruneExpired();
    expect(pruned).toBe(1);
    expect(await storage2.getMeta(refExpired)).toBeNull();
    expect((await storage2.getDecrypted(refActive))?.buffer.equals(buf)).toBe(true);

    // 2. Memory repository .bak corruption recovery
    const persistPath = path.join(tmpDir, 'local_state.json');
    const mem1 = createMemoryRepositories({ persistPath });
    await mem1.auth.createUser({
      email: 'bak@example.com',
      passwordHash: 'pw',
      fullName: 'Backup User',
    });
    // Trigger a second mutation so .bak contains the user snapshot
    await mem1.profiles.createProfile({
      userId: (await mem1.auth.findUserByEmail('bak@example.com'))!.id,
      displayName: 'Kid',
      birthYear: 2015,
    });
    await mem1.close();

    // Corrupt primary JSON file -> should recover seamlessly from .bak
    await fs.writeFile(persistPath, '{corrupted json!!!', 'utf8');
    const mem2 = createMemoryRepositories({ persistPath });
    const recoveredUser = await mem2.auth.findUserByEmail('bak@example.com');
    expect(recoveredUser?.fullName).toBe('Backup User');
    await mem2.close();
  });
});
