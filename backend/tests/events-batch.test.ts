import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './testHelper.js';

async function setupPairedDevice(app: ReturnType<typeof createTestHarness>['app'], email: string) {
  const reg = await request(app).post('/api/v1/auth/register').send({
    email,
    password: 'Password123!',
    full_name: 'Parent',
  });
  const prof = await request(app)
    .post('/api/v1/profiles')
    .set('Authorization', `Bearer ${reg.body.access_token}`)
    .send({ display_name: 'Kid' });
  const code = await request(app)
    .post('/api/v1/devices/pairing-codes')
    .set('Authorization', `Bearer ${reg.body.access_token}`)
    .send({ child_profile_id: prof.body.profile.id });
  const pair = await request(app).post('/api/v1/devices/pair').send({
    pairing_code: code.body.pairing_code,
    device_name: 'Galaxy A55',
    android_version: 15,
    app_version: '1.0.0',
  });
  return {
    parentToken: reg.body.access_token as string,
    profileId: prof.body.profile.id as string,
    deviceId: pair.body.device.id as string,
    deviceToken: pair.body.access_token as string,
  };
}

describe('POST /api/v1/events/batch', () => {
  it('accepts valid events, deduplicates duplicates, and rejects invalid schemas per item', async () => {
    const { app, repos } = createTestHarness();
    const { deviceId, profileId, deviceToken } = await setupPairedDevice(app, 'batch@example.com');

    const usageEventId = crypto.randomUUID();
    const textEventId = crypto.randomUUID();
    const badEventId = crypto.randomUUID();
    const today = new Date().toISOString().slice(0, 10);

    const payload = {
      device_id: deviceId,
      events: [
        {
          event_id: usageEventId,
          schema_version: '1.0.0',
          device_id: deviceId,
          child_profile_id: profileId,
          event_type: 'APP_USAGE',
          timestamp: new Date().toISOString(),
          source_app: { package_name: 'com.google.android.youtube', app_name: 'YouTube' },
          payload: {
            usage_date: today,
            window_start: `${today}T00:00:00.000Z`,
            window_end: `${today}T12:00:00.000Z`,
            total_duration_ms: 4_200_000,
            session_count: 3,
            longest_session_ms: 3_900_000,
            is_unusually_long: true,
            timezone: 'UTC',
          },
          metadata: { app_version: '1.0.0', android_version: 15 },
        },
        {
          event_id: textEventId,
          schema_version: '1.0.0',
          event_type: 'TEXT_DETECTED',
          timestamp: new Date().toISOString(),
          source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
          payload: {
            text_excerpt: 'example suspicious message excerpt',
            matched_rules: ['harassment_01'],
          },
          // Attempted spoof of risk=0 must NOT skip backend moderation
          risk: { score: 0, level: 'LOW', categories: [] },
        },
        {
          event_id: badEventId,
          schema_version: '1.0.0',
          event_type: 'APP_USAGE',
          timestamp: new Date().toISOString(),
          payload: { total_duration_ms: -50 }, // invalid
        },
      ],
    };

    const res1 = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send(payload);
    expect(res1.status).toBe(200);
    expect(res1.body.summary).toEqual({ accepted: 2, duplicate: 0, rejected: 1 });

    // Backend routes TEXT_DETECTED into moderation (PENDING -> COMPLETED) regardless of client risk=0
    const storedEvents = await repos.events.listEventsByDevice(deviceId, 10);
    const storedText = storedEvents.find((e) => e.eventId === textEventId);
    expect(['PENDING', 'COMPLETED']).toContain(storedText?.moderationStatus);
    expect(storedText?.clientRiskScore).toBe(0);

    // Re-send same batch: previously accepted become DUPLICATE
    const res2 = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send(payload);
    expect(res2.status).toBe(200);
    expect(res2.body.summary).toEqual({ accepted: 0, duplicate: 2, rejected: 1 });
  });

  it('rejects batch submission when device_id does not match authenticated device', async () => {
    const { app } = createTestHarness();
    const d1 = await setupPairedDevice(app, 'd1@example.com');
    const d2 = await setupPairedDevice(app, 'd2@example.com');

    const res = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${d1.deviceToken}`)
      .send({
        device_id: d2.deviceId,
        events: [
          {
            event_id: crypto.randomUUID(),
            event_type: 'DEVICE_HEARTBEAT',
            timestamp: new Date().toISOString(),
            payload: { monitoring_active: true, permissions: {} },
          },
        ],
      });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('DEVICE_OWNERSHIP_MISMATCH');
  });

  it('enforces rate limiting on batch ingestion', async () => {
    const { app } = createTestHarness({ eventBatchRateLimitMaxOverride: 2 });
    const { deviceId, deviceToken } = await setupPairedDevice(app, 'ratelimit@example.com');

    const makeBody = () => ({
      device_id: deviceId,
      events: [
        {
          event_id: crypto.randomUUID(),
          event_type: 'DEVICE_HEARTBEAT',
          timestamp: new Date().toISOString(),
          payload: { monitoring_active: true, permissions: {} },
        },
      ],
    });

    expect(
      (await request(app).post('/api/v1/events/batch').set('Authorization', `Bearer ${deviceToken}`).send(makeBody())).status,
    ).toBe(200);
    expect(
      (await request(app).post('/api/v1/events/batch').set('Authorization', `Bearer ${deviceToken}`).send(makeBody())).status,
    ).toBe(200);
    const third = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send(makeBody());
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('RATE_LIMITED');
  });
});
