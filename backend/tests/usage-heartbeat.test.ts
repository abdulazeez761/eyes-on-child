import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './testHelper.js';

describe('Usage summaries & heartbeat connectivity evaluation', () => {
  it('aggregates APP_USAGE into GET /api/v1/usage/summary and tracks heartbeat status', async () => {
    const { app, repos, cache, heartbeatWorker } = createTestHarness();

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'usage@example.com',
      password: 'Password123!',
      full_name: 'Usage Parent',
    });
    const parentToken = reg.body.access_token;

    const prof = await request(app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ display_name: 'Noah' });
    const code = await request(app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ child_profile_id: prof.body.profile.id });
    const pair = await request(app).post('/api/v1/devices/pair').send({
      pairing_code: code.body.pairing_code,
      device_name: 'Redmi Note',
      android_version: 14,
      app_version: '1.0.0',
    });
    const deviceId = pair.body.device.id;
    const deviceToken = pair.body.access_token;

    const today = new Date().toISOString().slice(0, 10);

    // Send heartbeat with permission snapshot
    const hb = await request(app)
      .post('/api/v1/devices/heartbeat')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        app_version: '1.0.0',
        android_version: 14,
        battery_percent: 82,
        is_charging: false,
        network_type: 'WIFI',
        monitoring_active: true,
        permissions: {
          usage_stats: true,
          notifications: false,
        },
      });
    expect(hb.status).toBe(200);
    expect(hb.body.connectivity_status).toBe('ONLINE');

    // Ingest two APP_USAGE entries
    await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        device_id: deviceId,
        events: [
          {
            event_id: crypto.randomUUID(),
            event_type: 'APP_USAGE',
            timestamp: new Date().toISOString(),
            source_app: { package_name: 'com.google.android.youtube', app_name: 'YouTube' },
            payload: {
              usage_date: today,
              window_start: `${today}T00:00:00.000Z`,
              window_end: `${today}T14:00:00.000Z`,
              total_duration_ms: 5_400_000,
              session_count: 3,
              longest_session_ms: 3_700_000,
              is_unusually_long: true,
              timezone: 'UTC',
            },
          },
          {
            event_id: crypto.randomUUID(),
            event_type: 'APP_USAGE',
            timestamp: new Date().toISOString(),
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              usage_date: today,
              window_start: `${today}T00:00:00.000Z`,
              window_end: `${today}T14:00:00.000Z`,
              total_duration_ms: 1_800_000,
              session_count: 5,
              longest_session_ms: 600_000,
              is_unusually_long: false,
              timezone: 'UTC',
            },
          },
        ],
      });

    const summary = await request(app)
      .get(`/api/v1/usage/summary?date=${today}&days=7`)
      .set('Authorization', `Bearer ${parentToken}`);
    expect(summary.status).toBe(200);
    expect(summary.body.totals.today_duration_ms).toBe(7_200_000);
    expect(summary.body.totals.unusually_long_count).toBe(1);
    expect(summary.body.daily_series).toHaveLength(7);
    expect(summary.body.top_apps[0].app_name).toBe('YouTube');

    // Verify permissions appear on GET /api/v1/devices
    const devices = await request(app)
      .get('/api/v1/devices')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(devices.body.devices[0].permissions.usage_stats).toBe(true);
    expect(devices.body.devices[0].permissions.notifications).toBe(false);

    // Simulate missing heartbeat -> HeartbeatWorker marks STALE_CONNECTIVITY then OFFLINE_EXTENDED
    await cache.del(`device:status:${deviceId}`);
    const futureStale = new Date(Date.now() + 60 * 60_000); // +60m
    const eval1 = await heartbeatWorker.evaluateAll(futureStale);
    expect(eval1[0].newStatus).toBe('STALE_CONNECTIVITY');
    expect(eval1[0].note).not.toMatch(/tampering confirmed/i);

    const futureOffline = new Date(Date.now() + 240 * 60_000); // +4h
    const eval2 = await heartbeatWorker.evaluateAll(futureOffline);
    expect(eval2[0].newStatus).toBe('OFFLINE_EXTENDED');
    const updatedDevice = await repos.devices.findDeviceById(deviceId);
    expect(updatedDevice?.connectivityStatus).toBe('OFFLINE_EXTENDED');
  });
});
