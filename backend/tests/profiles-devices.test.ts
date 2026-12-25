import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './testHelper.js';

describe('Profiles, family isolation, pairing & device revocation', () => {
  it('enforces family isolation between parent accounts', async () => {
    const { app } = createTestHarness();

    const p1 = await request(app).post('/api/v1/auth/register').send({
      email: 'family1@example.com',
      password: 'Password123!',
      full_name: 'Family One',
    });
    const p2 = await request(app).post('/api/v1/auth/register').send({
      email: 'family2@example.com',
      password: 'Password123!',
      full_name: 'Family Two',
    });

    const profRes = await request(app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${p1.body.access_token}`)
      .send({ display_name: 'Sam', birth_year: 2014 });
    expect(profRes.status).toBe(201);
    const profileId = profRes.body.profile.id;

    // Family 2 cannot list or modify Family 1's profile
    const listP2 = await request(app)
      .get('/api/v1/profiles')
      .set('Authorization', `Bearer ${p2.body.access_token}`);
    expect(listP2.body.profiles).toHaveLength(0);

    const patchByP2 = await request(app)
      .patch(`/api/v1/profiles/${profileId}`)
      .set('Authorization', `Bearer ${p2.body.access_token}`)
      .send({ display_name: 'Hijacked' });
    expect(patchByP2.status).toBe(404);

    const codeByP2 = await request(app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${p2.body.access_token}`)
      .send({ child_profile_id: profileId });
    expect(codeByP2.status).toBe(404);
  });

  it('pairs a device with single-use pairing code and revokes access cleanly', async () => {
    const { app } = createTestHarness();

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'owner@example.com',
      password: 'Password123!',
      full_name: 'Owner',
    });
    const parentToken = reg.body.access_token;

    const prof = await request(app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ display_name: 'Maya', birth_year: 2015 });

    const codeRes = await request(app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ child_profile_id: prof.body.profile.id });
    expect(codeRes.status).toBe(201);
    const code = codeRes.body.pairing_code;
    expect(code).toMatch(/^[A-Z0-9]{6}$/);

    const pairRes = await request(app).post('/api/v1/devices/pair').send({
      pairing_code: code.toLowerCase(),
      device_name: 'Pixel 8',
      manufacturer: 'Google',
      model: 'Pixel 8',
      android_version: 15,
      app_version: '1.0.0',
    });
    expect(pairRes.status).toBe(201);
    const deviceId = pairRes.body.device.id;
    const deviceToken = pairRes.body.access_token;
    const deviceRefresh = pairRes.body.refresh_token;

    // Pairing code is single-use
    const reuseCode = await request(app).post('/api/v1/devices/pair').send({
      pairing_code: code,
      device_name: 'Second Phone',
      android_version: 15,
      app_version: '1.0.0',
    });
    expect(reuseCode.status).toBe(400);
    expect(reuseCode.body.error.code).toBe('PAIRING_CODE_USED');

    // Device token cannot access parent endpoints
    const parentOnly = await request(app)
      .get('/api/v1/devices')
      .set('Authorization', `Bearer ${deviceToken}`);
    expect(parentOnly.status).toBe(403);

    // Revoke device
    const revoke = await request(app)
      .post(`/api/v1/devices/${deviceId}/revoke`)
      .set('Authorization', `Bearer ${parentToken}`);
    expect(revoke.status).toBe(200);
    expect(revoke.body.device.status).toBe('REVOKED');

    // Revoked device token & refresh token immediately stop working
    const hb = await request(app)
      .post('/api/v1/devices/heartbeat')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({ app_version: '1.0.0', android_version: 15, permissions: {} });
    expect(hb.status).toBe(401);

    const refresh = await request(app)
      .post('/api/v1/auth/device/refresh')
      .send({ refresh_token: deviceRefresh });
    expect(refresh.status).toBe(401);
  });
});
