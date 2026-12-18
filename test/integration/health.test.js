const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const { prisma } = require('../helpers/testDb');
const { createApp } = require('../../src/app');

describe('Health, Docs & 404', () => {
  const app = createApp();

  after(async () => {
    await prisma.$disconnect();
  });

  it('GET /api/health returns 200 with connected database status', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.database, 'connected');
    assert.ok(typeof res.body.timestamp === 'string');
  });

  it('GET /api/ready returns 200 readiness status when database is reachable', async () => {
    const res = await request(app).get('/api/ready');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ready');
    assert.equal(res.body.database, 'connected');
  });

  it('GET /api/docs/ serves interactive Swagger UI', async () => {
    const res = await request(app).get('/api/docs/');
    assert.equal(res.status, 200);
    assert.match(res.text, /swagger-ui/i);
  });

  it('returns 404 JSON for unknown routes', async () => {
    const res = await request(app).get('/api/unknown-route');
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'ROUTE_NOT_FOUND');
    assert.match(res.body.error, /not found/i);
  });
});
