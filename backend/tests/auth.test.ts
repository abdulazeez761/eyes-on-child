import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestHarness } from './testHelper.js';

describe('Authentication & refresh-token rotation', () => {
  it('registers, logs in, rejects duplicate email, and logs out', async () => {
    const { app } = createTestHarness();

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'parent@example.com',
      password: 'StrongPassword!1',
      full_name: 'Alice Parent',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe('parent@example.com');
    expect(reg.body.access_token).toBeTruthy();
    expect(reg.body.refresh_token).toBeTruthy();

    const dup = await request(app).post('/api/v1/auth/register').send({
      email: 'parent@example.com',
      password: 'StrongPassword!1',
      full_name: 'Alice Duplicate',
    });
    expect(dup.status).toBe(409);

    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'parent@example.com',
      password: 'StrongPassword!1',
    });
    expect(login.status).toBe(200);
    expect(login.body.access_token).toBeTruthy();

    const badPass = await request(app).post('/api/v1/auth/login').send({
      email: 'parent@example.com',
      password: 'WrongPassword',
    });
    expect(badPass.status).toBe(401);

    const logout = await request(app)
      .post('/api/v1/auth/logout')
      .send({ refresh_token: login.body.refresh_token });
    expect(logout.status).toBe(204);

    const refreshAfterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: login.body.refresh_token });
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('rotates refresh tokens and revokes the entire family on reuse', async () => {
    const { app } = createTestHarness();

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'rotate@example.com',
      password: 'StrongPassword!1',
      full_name: 'Bob Parent',
    });
    const rt1 = reg.body.refresh_token;

    const r1 = await request(app).post('/api/v1/auth/refresh').send({ refresh_token: rt1 });
    expect(r1.status).toBe(200);
    const rt2 = r1.body.refresh_token;
    expect(rt2).not.toBe(rt1);

    // Replaying revoked rt1 triggers reuse detection and invalidates rt2 as well
    const replay = await request(app).post('/api/v1/auth/refresh').send({ refresh_token: rt1 });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('TOKEN_REUSE_DETECTED');

    const afterReuse = await request(app).post('/api/v1/auth/refresh').send({ refresh_token: rt2 });
    expect(afterReuse.status).toBe(401);
  });

  it('rejects expired JWTs with TOKEN_EXPIRED', async () => {
    const { app } = createTestHarness({ jwtAccessTtl: '1s' });
    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'expire@example.com',
      password: 'StrongPassword!1',
      full_name: 'Carol Parent',
    });

    await new Promise((r) => setTimeout(r, 1150));

    const res = await request(app)
      .get('/api/v1/profiles')
      .set('Authorization', `Bearer ${reg.body.access_token}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });
});
