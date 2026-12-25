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
    device_name: 'Galaxy S24',
    android_version: 15,
    app_version: '1.0.0',
  });
  return {
    parentToken: reg.body.access_token as string,
    deviceId: pair.body.device.id as string,
    deviceToken: pair.body.access_token as string,
  };
}

describe('Encrypted Authorized Screenshots (POST/GET /api/v1/media/screenshots)', () => {
  it('uploads encrypted screenshot, links it on TEXT_DETECTED, and enforces family RBAC', async () => {
    const { app } = createTestHarness();
    const fam1 = await registerAndPair(app, 'media1@example.com');
    const fam2 = await registerAndPair(app, 'media2@example.com');

    const fakeImageBytes = Buffer.from('RIFF....WEBPVP8_AUTHORIZED_TEST_FRAME_BYTES');
    const sha256 = crypto.createHash('sha256').update(fakeImageBytes).digest('hex');
    const sourceEventId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    // Reject SHA-256 mismatch
    const badSha = await request(app)
      .post('/api/v1/media/screenshots')
      .set('Authorization', `Bearer ${fam1.deviceToken}`)
      .send({
        source_event_id: sourceEventId,
        authorized_session_id: sessionId,
        content_type: 'image/webp',
        image_base64: fakeImageBytes.toString('base64'),
        width: 720,
        height: 1280,
        sha256: '0'.repeat(64),
      });
    expect(badSha.status).toBe(400);
    expect(badSha.body.error.code).toBe('SHA256_MISMATCH');

    // Valid authorized upload
    const upload = await request(app)
      .post('/api/v1/media/screenshots')
      .set('Authorization', `Bearer ${fam1.deviceToken}`)
      .send({
        source_event_id: sourceEventId,
        authorized_session_id: sessionId,
        content_type: 'image/webp',
        image_base64: fakeImageBytes.toString('base64'),
        width: 720,
        height: 1280,
        sha256,
      });
    expect(upload.status).toBe(201);
    const mediaRef = upload.body.media_ref as string;
    expect(mediaRef).toMatch(/^scr_[a-f0-9]{32}$/);

    // Link screenshot_media_ref onto TEXT_DETECTED
    const now = new Date().toISOString();
    const batch = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${fam1.deviceToken}`)
      .send({
        device_id: fam1.deviceId,
        events: [
          {
            event_id: sourceEventId,
            event_type: 'TEXT_DETECTED',
            timestamp: now,
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              text_excerpt: 'nobody likes you go die',
              matched_rules: ['bullying_explicit_en'],
              screenshot_media_ref: mediaRef,
            },
            risk: { score: 75, level: 'HIGH', categories: ['CYBERBULLYING'] },
          },
        ],
      });
    expect(batch.status).toBe(200);

    const dets = await request(app)
      .get('/api/v1/events/detections')
      .set('Authorization', `Bearer ${fam1.parentToken}`);
    expect(dets.body.detections[0].screenshot_media_ref).toBe(mediaRef);

    // Owner parent can fetch decrypted screenshot
    const ownFetch = await request(app)
      .get(`/api/v1/media/screenshots/${mediaRef}`)
      .set('Authorization', `Bearer ${fam1.parentToken}`);
    expect(ownFetch.status).toBe(200);
    expect(ownFetch.headers['content-type']).toContain('image/webp');
    expect(ownFetch.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.from(ownFetch.body)).toEqual(fakeImageBytes);

    // Unauthenticated & cross-family access are strictly blocked
    const noAuth = await request(app).get(`/api/v1/media/screenshots/${mediaRef}`);
    expect(noAuth.status).toBe(401);

    const otherFamily = await request(app)
      .get(`/api/v1/media/screenshots/${mediaRef}`)
      .set('Authorization', `Bearer ${fam2.parentToken}`);
    expect(otherFamily.status).toBe(404);
  });
});
