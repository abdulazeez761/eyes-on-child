import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { formatLockScreenSafeNotification } from '../src/modules/notifications/notification.service.js';
import { createTestHarness } from './testHelper.js';

describe('Phase 5 Notifications, Alert Triage & Phase 7 Hardening', () => {
  it('formats lock-screen notifications without leaking raw sensitive excerpts', () => {
    const formatted = formatLockScreenSafeNotification({
      alertId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      appName: 'Instagram',
      category: 'CYBERBULLYING',
      riskLevel: 'HIGH',
      timestampIso: '2026-12-24T20:30:00.000Z',
      reason: 'Potential repeated harassment detected.',
      recommendedAction: 'Review the event and discuss it with your child.',
      includeRawContent: false,
    });
    expect(formatted.title).toContain('HIGH RISK ALERT');
    expect(formatted.title).toContain('Instagram');
    expect(formatted.body).toContain('Cyberbullying');
    expect(formatted.body).toContain('Review the event');
  });

  it('handles notification delivery failure without crashing moderation and enforces alert RBAC', async () => {
    const { app, moderationQueue } = createTestHarness({
      notificationProviders: [
        {
          channel: 'FCM',
          async send() {
            throw new Error('FCM upstream 503');
          },
        },
      ],
    });

    const p1 = await request(app).post('/api/v1/auth/register').send({
      email: 'parent1-p5@example.com',
      password: 'Password123!',
      full_name: 'Parent One',
    });
    const p2 = await request(app).post('/api/v1/auth/register').send({
      email: 'parent2-p5@example.com',
      password: 'Password123!',
      full_name: 'Parent Two',
    });

    const prof = await request(app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${p1.body.access_token}`)
      .send({ display_name: 'Kid' });
    const code = await request(app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${p1.body.access_token}`)
      .send({ child_profile_id: prof.body.profile.id });
    const pair = await request(app).post('/api/v1/devices/pair').send({
      pairing_code: code.body.pairing_code,
      device_name: 'Phone',
      android_version: 15,
      app_version: '1.0.0',
    });

    await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${pair.body.access_token}`)
      .send({
        device_id: pair.body.device.id,
        events: [
          {
            event_id: crypto.randomUUID(),
            event_type: 'TEXT_DETECTED',
            timestamp: new Date().toISOString(),
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: { text_excerpt: 'i will kill you tomorrow' },
          },
        ],
      });

    await moderationQueue.drain?.();

    // Parent 1 sees the alert with FAILED notification log recorded cleanly
    const alerts1 = await request(app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${p1.body.access_token}`);
    expect(alerts1.status).toBe(200);
    expect(alerts1.body.alerts).toHaveLength(1);
    const alertId = alerts1.body.alerts[0].id as string;
    expect(alerts1.body.alerts[0].notifications[0].delivery_status).toBe('FAILED');

    // Parent 2 cannot acknowledge Parent 1's alert
    const crossPatch = await request(app)
      .patch(`/api/v1/alerts/${alertId}`)
      .set('Authorization', `Bearer ${p2.body.access_token}`)
      .send({ status: 'ACKNOWLEDGED' });
    expect(crossPatch.status).toBe(404);

    // Parent 1 acknowledges alert successfully
    const ownPatch = await request(app)
      .patch(`/api/v1/alerts/${alertId}`)
      .set('Authorization', `Bearer ${p1.body.access_token}`)
      .send({ status: 'ACKNOWLEDGED' });
    expect(ownPatch.status).toBe(200);
    expect(ownPatch.body.alert.status).toBe('ACKNOWLEDGED');

    // FCM token registration works
    const tokRes = await request(app)
      .post('/api/v1/notifications/tokens')
      .set('Authorization', `Bearer ${p1.body.access_token}`)
      .send({ token: 'fcm-device-token-1234567890', platform: 'WEB' });
    expect(tokRes.status).toBe(201);
  });

  it('runs data retention cleanup and supports verified parent account deletion', async () => {
    const { app, retentionWorker, repos } = createTestHarness();

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'delete-me@example.com',
      password: 'Password123!',
      full_name: 'Delete Parent',
    });
    const token = reg.body.access_token as string;
    const userId = reg.body.user.id as string;

    const settingsRes = await request(app)
      .get('/api/v1/settings')
      .set('Authorization', `Bearer ${token}`);
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.retention.sensitive_event_days).toBe(30);

    const cleanup = await retentionWorker.runCleanup(new Date(Date.now() + 400 * 86_400_000));
    expect(cleanup.deletedRefreshTokens).toBeGreaterThanOrEqual(1);

    // Wrong password rejected
    const badDel = await request(app)
      .delete('/api/v1/auth/account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'WrongPassword!' });
    expect(badDel.status).toBe(401);

    // Correct password deletes account
    const okDel = await request(app)
      .delete('/api/v1/auth/account')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'Password123!' });
    expect(okDel.status).toBe(204);
    expect(await repos.auth.findUserById(userId)).toBeNull();
  });
});
