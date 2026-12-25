'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const hasTestDatabase = Boolean(process.env.TEST_DATABASE_URL);

if (hasTestDatabase) {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-only-session-secret-that-is-long-enough';
}

const request = require('supertest');
const { prisma } = require('../src/db');
const { createApp } = require('../src/app');

test('registration creates a revocable server-side session and logout revokes it', { skip: !hasTestDatabase }, async () => {
  const app = createApp({ prisma });
  const client = request.agent(app);
  const email = `auth-${Date.now()}@example.test`;

  const csrf = await client.get('/api/auth/csrf').expect(200);
  const registration = await client
    .post('/api/auth/register')
    .set('x-csrf-token', csrf.body.csrfToken)
    .send({ email, password: 'correct-horse-battery-staple' })
    .expect(201);

  assert.equal(registration.body.data.user.email, email);
  assert.ok(registration.body.data.csrfToken);
  await client.get('/api/auth/me').expect(200);

  await client
    .post('/api/auth/logout')
    .set('x-csrf-token', registration.body.data.csrfToken)
    .expect(204);
  await client.get('/api/auth/me').expect(401);
});

test('auth endpoints reject a missing CSRF token and analysis requires a user session', { skip: !hasTestDatabase }, async () => {
  const app = createApp({ prisma });
  await request(app)
    .post('/api/auth/register')
    .send({ email: 'no-csrf@example.test', password: 'correct-horse-battery-staple' })
    .expect(403);

  const client = request.agent(app);
  const csrf = await client.get('/api/auth/csrf').expect(200);
  await client
    .post('/api/interactions/analyze')
    .set('x-csrf-token', csrf.body.csrfToken)
    .send({ drugAId: 'd1', drugBId: 'd2' })
    .expect(401);
});

test.after(async () => {
  await prisma.$disconnect();
});
