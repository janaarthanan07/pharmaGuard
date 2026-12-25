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

test('history endpoints enforce authentication and user isolation', { skip: !hasTestDatabase }, async () => {
  const app = createApp({ prisma });
  await request(app).get('/api/history').expect(401);

  const clientA = request.agent(app);
  const csrfA = await clientA.get('/api/auth/csrf').expect(200);
  const regA = await clientA
    .post('/api/auth/register')
    .set('x-csrf-token', csrfA.body.csrfToken)
    .send({ email: `hist-a-${Date.now()}@example.test`, password: 'correct-horse-battery-staple' })
    .expect(201);

  const saved = await prisma.analysisHistory.create({
    data: {
      userId: regA.body.data.user.id,
      drugAId: 'd1',
      drugBId: 'd2',
      drugAName: 'Drug A',
      drugBName: 'Drug B',
      riskLevel: 'moderate',
      riskLabel: 'Potential pharmacodynamic relationship',
      analysisData: { drugs: [], sharedTargets: [], sharedPathways: [], enzymeInteractions: [] },
      researchData: { status: 'ready', papers: [] },
      aiExplanation: { status: 'unconfigured', message: 'Not configured' }
    }
  });

  const listA = await clientA.get('/api/history').expect(200);
  assert.equal(listA.body.data.length, 1);
  assert.equal(listA.body.data[0].id, saved.id);

  // Second user must not see or delete User A's history
  const clientB = request.agent(app);
  const csrfB = await clientB.get('/api/auth/csrf').expect(200);
  const regB = await clientB
    .post('/api/auth/register')
    .set('x-csrf-token', csrfB.body.csrfToken)
    .send({ email: `hist-b-${Date.now()}@example.test`, password: 'correct-horse-battery-staple' })
    .expect(201);

  const listB = await clientB.get('/api/history').expect(200);
  assert.equal(listB.body.data.length, 0);
  await clientB.get(`/api/history/${saved.id}`).expect(404);
  await clientB
    .delete(`/api/history/${saved.id}`)
    .set('x-csrf-token', regB.body.data.csrfToken)
    .expect(404);

  // User A can delete their own entry
  await clientA
    .delete(`/api/history/${saved.id}`)
    .set('x-csrf-token', regA.body.data.csrfToken)
    .expect(204);
});

test.after(async () => {
  await prisma.$disconnect();
});
