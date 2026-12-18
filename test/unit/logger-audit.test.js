const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const {
  prisma,
  resetTestDb,
  createCafeFixture,
  createStaffFixture,
} = require('../helpers/testDb');
const { createApp } = require('../../src/app');
const { recordAudit, getAuditLogs } = require('../../src/common/services/audit.service');

describe('Request Logger & Audit Service', () => {
  const app = createApp();

  beforeEach(async () => {
    await resetTestDb();
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('generates X-Request-Id and propagates incoming x-request-id into headers and error payloads', async () => {
    const autoRes = await request(app).get('/api/health');
    assert.ok(typeof autoRes.headers['x-request-id'] === 'string');
    assert.ok(autoRes.headers['x-request-id'].length > 0);

    const customId = 'req-trace-12345';
    const errRes = await request(app)
      .get('/api/admin/cafe')
      .set('x-request-id', customId);

    assert.equal(errRes.status, 401);
    assert.equal(errRes.headers['x-request-id'], customId);
    assert.equal(errRes.body.requestId, customId);
  });

  it('recordAudit persists immutable entries inside transactions and getAuditLogs filters by cafe/action', async () => {
    const cafeA = await createCafeFixture({ name: 'Cafe A' });
    const cafeB = await createCafeFixture({ name: 'Cafe B' });
    const ownerA = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Owner A',
      phone: '9999999999',
      role: 'OWNER',
    });

    await prisma.$transaction(async (tx) => {
      const entry = await recordAudit(
        {
          cafeId: cafeA.id,
          actorUserId: ownerA.id,
          action: 'CAFE_DEACTIVATED',
          entityType: 'Cafe',
          entityId: cafeA.id,
          metadata: { reason: 'Maintenance' },
        },
        tx
      );
      assert.ok(entry && entry.id);
    });

    await recordAudit({
      cafeId: cafeB.id,
      actorUserId: null,
      action: 'ORDER_ACCEPTED',
      entityType: 'Order',
      entityId: 'ord-999',
    });

    const cafeALogs = await getAuditLogs({ cafeId: cafeA.id });
    assert.equal(cafeALogs.length, 1);
    assert.equal(cafeALogs[0].action, 'CAFE_DEACTIVATED');
    assert.equal(cafeALogs[0].actorUser.id, ownerA.id);
    assert.deepEqual(cafeALogs[0].metadata, { reason: 'Maintenance' });

    const orderLogs = await getAuditLogs({ action: 'ORDER_ACCEPTED' });
    assert.equal(orderLogs.length, 1);
    assert.equal(orderLogs[0].entityId, 'ord-999');
  });
});
