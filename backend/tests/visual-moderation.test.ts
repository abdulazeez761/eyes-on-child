import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './testHelper.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_SHA = crypto.createHash('sha256').update(PNG_1X1).digest('hex');

async function pairHelper(app: ReturnType<typeof createTestHarness>['app'], email: string) {
  const reg = await request(app).post('/api/v1/auth/register').send({
    email,
    password: 'Password123!',
    full_name: 'Visual Parent',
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
    device_name: 'Honor Test',
    android_version: 15,
    app_version: '1.0.0',
  });
  return {
    parentToken: reg.body.access_token as string,
    deviceId: pair.body.device.id as string,
    deviceToken: pair.body.access_token as string,
  };
}

describe('Pure Visual Content Moderation (Option 1 TFLite Hint + Option 2 VLM)', () => {
  it('auto-deletes encrypted screenshot immediately when VLM classifies Reel frame as SAFE/LOW', async () => {
    const { app, moderationQueue, screenshotStorage } = createTestHarness({
      visualAnalyzer: {
        provider: 'mock_vlm',
        modelName: 'clip-test',
        async analyzeVisual() {
          return {
            riskLevel: 'LOW',
            category: 'OTHER',
            confidence: 0.94,
            reason: 'Benign gaming video frame.',
            recommendedAction: 'No action needed.',
            requiresParentNotification: false,
          };
        },
      },
    });

    const { parentToken, deviceId, deviceToken } = await pairHelper(app, 'vis-safe@example.com');
    const eventId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    const upload = await request(app)
      .post('/api/v1/media/screenshots')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        source_event_id: eventId,
        authorized_session_id: sessionId,
        content_type: 'image/png',
        width: 1,
        height: 1,
        sha256: PNG_SHA,
        image_base64: PNG_1X1.toString('base64'),
      });
    expect(upload.status).toBe(201);
    const mediaRef = upload.body.media_ref as string;

    const batch = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        device_id: deviceId,
        events: [
          {
            event_id: eventId,
            event_type: 'SCREENSHOT_CAPTURED',
            timestamp: new Date().toISOString(),
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              media_ref: mediaRef,
              content_type: 'image/png',
              size_bytes: PNG_1X1.length,
              width: 1,
              height: 1,
              sha256: PNG_SHA,
              authorized_session_id: sessionId,
              visual_screening_requested: true,
              expires_at: upload.body.expires_at,
            },
          },
        ],
      });
    expect(batch.status).toBe(200);
    expect(batch.body.summary.accepted).toBe(1);

    await moderationQueue.drain?.();

    // Privacy-by-design: benign screenshot is deleted immediately
    expect(await screenshotStorage.getMeta(mediaRef)).toBeNull();

    // Zero alerts and zero detections surfaced
    const alerts = await request(app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(alerts.body.alerts).toHaveLength(0);

    const dets = await request(app)
      .get('/api/v1/events/detections')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(dets.body.detections).toHaveLength(0);
  });

  it('retains encrypted screenshot, creates alert, and dispatches notification when VLM flags unsafe visual frame', async () => {
    const notified: string[] = [];
    const { app, moderationQueue, screenshotStorage } = createTestHarness({
      visualAnalyzer: {
        provider: 'mock_vlm',
        modelName: 'clip-test',
        async analyzeVisual() {
          return {
            riskLevel: 'CRITICAL',
            category: 'SEXUAL_CONTENT',
            confidence: 0.93,
            reason: 'Explicit visual content detected in Instagram Reel frame.',
            recommendedAction: 'Review this flagged visual frame calmly with your child.',
            requiresParentNotification: true,
          };
        },
      },
      notificationProviders: [
        {
          channel: 'FCM',
          async send(payload) {
            notified.push(`${payload.riskLevel}:${payload.category}:${payload.appName}`);
            return { messageId: 'fcm-vis-1' };
          },
        },
      ],
    });

    const { parentToken, deviceId, deviceToken } = await pairHelper(app, 'vis-unsafe@example.com');
    const eventId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    const upload = await request(app)
      .post('/api/v1/media/screenshots')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        source_event_id: eventId,
        authorized_session_id: sessionId,
        content_type: 'image/png',
        width: 1,
        height: 1,
        sha256: PNG_SHA,
        image_base64: PNG_1X1.toString('base64'),
      });
    const mediaRef = upload.body.media_ref as string;

    await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        device_id: deviceId,
        events: [
          {
            event_id: eventId,
            event_type: 'SCREENSHOT_CAPTURED',
            timestamp: new Date().toISOString(),
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              media_ref: mediaRef,
              content_type: 'image/png',
              size_bytes: PNG_1X1.length,
              sha256: PNG_SHA,
              authorized_session_id: sessionId,
              visual_screening_requested: true,
              client_visual_hint: {
                category: 'SEXUAL_CONTENT',
                score: 91,
                label: 'porn',
                engine: 'tflite_nsfw',
              },
              expires_at: upload.body.expires_at,
            },
          },
        ],
      });

    await moderationQueue.drain?.();

    // Screenshot retained encrypted and downloadable by parent
    expect(await screenshotStorage.getMeta(mediaRef)).not.toBeNull();
    const dl = await request(app)
      .get(`/api/v1/media/screenshots/${mediaRef}`)
      .set('Authorization', `Bearer ${parentToken}`);
    expect(dl.status).toBe(200);

    // Alert created & notification sent
    const alerts = await request(app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(alerts.body.alerts).toHaveLength(1);
    expect(alerts.body.alerts[0].category).toBe('SEXUAL_CONTENT');
    expect(alerts.body.alerts[0].screenshot_media_ref).toBe(mediaRef);
    expect(notified).toEqual(['CRITICAL:SEXUAL_CONTENT:Instagram']);

    // Surfaced in Content Detections with VISUAL_FRAME badge
    const dets = await request(app)
      .get('/api/v1/events/detections')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(dets.body.detections).toHaveLength(1);
    expect(dets.body.detections[0].capture_source).toBe('VISUAL_FRAME');
    expect(dets.body.detections[0].screenshot_media_ref).toBe(mediaRef);
  });
});
