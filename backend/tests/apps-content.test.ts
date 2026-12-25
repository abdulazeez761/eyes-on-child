import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './testHelper.js';

async function registerAndPair(app: ReturnType<typeof createTestHarness>['app'], email: string) {
  const reg = await request(app).post('/api/v1/auth/register').send({
    email,
    password: 'Password123!',
    full_name: 'Parent',
  });
  const prof = await request(app)
    .post('/api/v1/profiles')
    .set('Authorization', `Bearer ${reg.body.access_token}`)
    .send({ display_name: 'Child' });
  const code = await request(app)
    .post('/api/v1/devices/pairing-codes')
    .set('Authorization', `Bearer ${reg.body.access_token}`)
    .send({ child_profile_id: prof.body.profile.id });
  const pair = await request(app).post('/api/v1/devices/pair').send({
    pairing_code: code.body.pairing_code,
    device_name: 'Pixel 9',
    android_version: 15,
    app_version: '1.0.0',
  });
  return {
    parentToken: reg.body.access_token as string,
    deviceId: pair.body.device.id as string,
    deviceToken: pair.body.access_token as string,
  };
}

describe('Phase 2 (Installed Apps) & Phase 3 (Content Detections)', () => {
  it('projects APP_INSTALLED / APP_UNINSTALLED into GET /api/v1/apps with family isolation', async () => {
    const { app } = createTestHarness();
    const fam1 = await registerAndPair(app, 'apps1@example.com');
    const fam2 = await registerAndPair(app, 'apps2@example.com');
    const now = new Date().toISOString();

    const batch = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${fam1.deviceToken}`)
      .send({
        device_id: fam1.deviceId,
        events: [
          {
            event_id: crypto.randomUUID(),
            event_type: 'APP_INSTALLED',
            timestamp: now,
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              package_name: 'com.instagram.android',
              app_name: 'Instagram',
              version_name: '350.0',
              version_code: 350,
              is_update: false,
              installed_at: now,
              is_initial_inventory: true,
            },
          },
          {
            event_id: crypto.randomUUID(),
            event_type: 'APP_INSTALLED',
            timestamp: now,
            source_app: { package_name: 'com.example.game', app_name: 'Cool Game' },
            payload: {
              package_name: 'com.example.game',
              app_name: 'Cool Game',
              version_name: '1.2.0',
              version_code: 12,
              is_update: false,
              installed_at: now,
              is_initial_inventory: false,
            },
          },
          {
            event_id: crypto.randomUUID(),
            event_type: 'APP_UNINSTALLED',
            timestamp: now,
            source_app: { package_name: 'com.example.game', app_name: 'Cool Game' },
            payload: {
              package_name: 'com.example.game',
              app_name: 'Cool Game',
              removed_at: now,
              is_replacing: false,
            },
          },
        ],
      });
    expect(batch.status).toBe(200);
    expect(batch.body.summary).toEqual({ accepted: 3, duplicate: 0, rejected: 0 });

    // Only currently installed apps returned by default
    const activeOnly = await request(app)
      .get('/api/v1/apps')
      .set('Authorization', `Bearer ${fam1.parentToken}`);
    expect(activeOnly.status).toBe(200);
    expect(activeOnly.body.apps).toHaveLength(1);
    expect(activeOnly.body.apps[0].package_name).toBe('com.instagram.android');
    // Recent lifecycle changes exclude initial inventory noise
    expect(activeOnly.body.recent_changes).toHaveLength(2);

    // include_uninstalled=true shows removed apps too
    const withRemoved = await request(app)
      .get('/api/v1/apps?include_uninstalled=true')
      .set('Authorization', `Bearer ${fam1.parentToken}`);
    expect(withRemoved.body.apps).toHaveLength(2);
    expect(withRemoved.body.apps.some((a: { is_installed: boolean }) => !a.is_installed)).toBe(true);

    // Family 2 cannot read Family 1's device apps
    const crossFamily = await request(app)
      .get(`/api/v1/apps?device_id=${fam1.deviceId}`)
      .set('Authorization', `Bearer ${fam2.parentToken}`);
    expect(crossFamily.status).toBe(403);
  });

  it('stores TEXT_DETECTED as PENDING and exposes family-scoped GET /api/v1/events/detections', async () => {
    const { app } = createTestHarness();
    const fam1 = await registerAndPair(app, 'detect1@example.com');
    const fam2 = await registerAndPair(app, 'detect2@example.com');
    const now = new Date().toISOString();

    const ingest = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${fam1.deviceToken}`)
      .send({
        device_id: fam1.deviceId,
        events: [
          {
            event_id: crypto.randomUUID(),
            event_type: 'TEXT_DETECTED',
            timestamp: now,
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              text_excerpt: 'nobody likes you go die',
              text_hash: '0'.repeat(64),
              char_count: 23,
              matched_rules: ['bullying_explicit_en'],
              capture_source: 'ACCESSIBILITY',
              window_context: 'visible_content',
            },
            risk: { score: 70, level: 'HIGH', categories: ['CYBERBULLYING'] },
          },
        ],
      });
    expect(ingest.status).toBe(200);
    expect(ingest.body.summary.accepted).toBe(1);

    const list1 = await request(app)
      .get('/api/v1/events/detections')
      .set('Authorization', `Bearer ${fam1.parentToken}`);
    expect(list1.status).toBe(200);
    expect(list1.body.detections).toHaveLength(1);
    expect(list1.body.detections[0].source_app.app_name).toBe('Instagram');
    expect(['PENDING', 'COMPLETED']).toContain(list1.body.detections[0].moderation_status);
    expect(list1.body.detections[0].client_risk.level).toBe('HIGH');

    const list2 = await request(app)
      .get('/api/v1/events/detections')
      .set('Authorization', `Bearer ${fam2.parentToken}`);
    expect(list2.status).toBe(200);
    expect(list2.body.detections).toHaveLength(0);
  });
});
