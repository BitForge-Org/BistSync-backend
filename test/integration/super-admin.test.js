const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');

const {
  prisma,
  resetTestDb,
  createCafeFixture,
  createStaffFixture,
} = require('../helpers/testDb');
const { authHeader } = require('../helpers/authHelper');
const { createApp } = require('../../src/app');
const requireActiveCafe = require('../../src/common/middleware/requireActiveCafe');
const errorHandler = require('../../src/common/middleware/errorHandler');

describe('Super Admin — Tenant Management & Graceful Cafe Deactivation', () => {
  const app = createApp();
  let superAdmin;
  let emittedEvents;

  beforeEach(async () => {
    await resetTestDb();
    emittedEvents = [];
    app.set('io', {
      to(room) {
        return {
          emit(event, payload) {
            emittedEvents.push({ room, event, payload });
          },
        };
      },
    });

    superAdmin = await createStaffFixture({
      cafeId: null,
      name: 'Platform Admin',
      phone: '9000000000',
      role: 'SUPER_ADMIN',
    });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('enforces SUPER_ADMIN RBAC on /api/super-admin/* and onboards a new cafe + owner atomically', async () => {
    const existingCafe = await createCafeFixture({ name: 'Existing Cafe' });
    const owner = await createStaffFixture({
      cafeId: existingCafe.id,
      name: 'Owner',
      phone: '9999999999',
      role: 'OWNER',
    });

    const forbidden = await request(app)
      .get('/api/super-admin/cafes')
      .set(authHeader(owner));
    assert.equal(forbidden.status, 403);

    const onboard = await request(app)
      .post('/api/super-admin/cafes')
      .set(authHeader(superAdmin))
      .send({
        name: 'Break & Brew',
        contactPhone: '9111111111',
        upiId: 'breakbrew@upi',
        ownerName: 'Vikram',
        ownerPhone: '9111111111',
        ownerPassword: 'password123',
      });

    assert.equal(onboard.status, 201);
    assert.equal(onboard.body.cafe.name, 'Break & Brew');
    assert.equal(onboard.body.owner.role, 'OWNER');
    assert.equal(onboard.body.owner.cafeId, onboard.body.cafe.id);

    const dupPhone = await request(app)
      .post('/api/super-admin/cafes')
      .set(authHeader(superAdmin))
      .send({
        name: 'Dup Cafe',
        ownerName: 'Other',
        ownerPhone: '9111111111',
        ownerPassword: 'password123',
      });
    assert.equal(dupPhone.status, 409);

    const cafesRes = await request(app)
      .get('/api/super-admin/cafes')
      .set(authHeader(superAdmin));
    assert.equal(cafesRes.status, 200);
    assert.equal(cafesRes.body.length, 2);
    assert.ok(cafesRes.body[0]._count);

    const logsRes = await request(app)
      .get('/api/super-admin/audit-logs')
      .query({ cafeId: onboard.body.cafe.id, action: 'CAFE_ONBOARDED' })
      .set(authHeader(superAdmin));
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.body.length, 1);
  });

  it('deactivating a cafe revokes staff refresh tokens, emits socket event, and enforces open-session grace', async () => {
    const cafe = await createCafeFixture({ name: 'Grace Cafe' });
    await createStaffFixture({
      cafeId: cafe.id,
      name: 'Owner',
      phone: '9999999999',
      role: 'OWNER',
      password: 'secret123',
    });

    const table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR' },
    });
    const customer = await prisma.customer.create({
      data: { cafeId: cafe.id, name: 'Guest', phone: '9876543210' },
    });
    const openSession = await prisma.session.create({
      data: {
        cafeId: cafe.id,
        tableId: table.id,
        primaryCustomerId: customer.id,
        status: 'OPEN',
      },
    });
    const closedSession = await prisma.session.create({
      data: {
        cafeId: cafe.id,
        tableId: table.id,
        primaryCustomerId: customer.id,
        status: 'CLOSED',
        closedAt: new Date(),
      },
    });

    // Staff logs in while cafe is active
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    assert.equal(loginRes.status, 200);

    // Super Admin deactivates cafe
    const deactivateRes = await request(app)
      .patch(`/api/super-admin/cafes/${cafe.id}/status`)
      .set(authHeader(superAdmin))
      .send({ isActive: false, reason: 'Billing hold' });

    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.body.cafe.isActive, false);
    assert.equal(deactivateRes.body.revokedTokensCount, 1);
    assert.equal(deactivateRes.body.openSessionsInGrace, 1);
    assert.ok(
      emittedEvents.some(
        (e) =>
          e.room === `cafe_${cafe.id}` &&
          e.event === 'cafe_status_changed' &&
          e.payload.isActive === false
      )
    );

    // Staff refresh & new login are blocked
    const refreshBlocked = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: loginRes.body.refreshToken });
    assert.equal(refreshBlocked.status, 401);

    const loginBlocked = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    assert.equal(loginBlocked.status, 403);
    assert.equal(loginBlocked.body.code, 'CAFE_INACTIVE');

    // SUPER_ADMIN bypasses requireActiveCafe on /api/admin/cafe
    const superBypass = await request(app)
      .get('/api/admin/cafe')
      .set(authHeader(superAdmin))
      .set('x-cafe-id', cafe.id);
    assert.equal(superBypass.status, 200);

    // Verify requireActiveCafe() on QR scan / new order / OPEN vs CLOSED session grace
    const guardProbeApp = express();
    guardProbeApp.use(express.json());
    guardProbeApp.get('/public/t/:qrToken', requireActiveCafe(), (req, res) =>
      res.json({ ok: true })
    );
    guardProbeApp.post('/orders', requireActiveCafe(), (req, res) => res.json({ ok: true }));
    guardProbeApp.get(
      '/sessions/:sessionId',
      requireActiveCafe({ allowOpenSessionGrace: true }),
      (req, res) => res.json({ ok: true, grace: Boolean(req.cafeDeactivatedGrace) })
    );
    guardProbeApp.use(errorHandler);

    const qrBlocked = await request(guardProbeApp).get(`/public/t/${table.qrToken}`);
    assert.equal(qrBlocked.status, 403);
    assert.equal(qrBlocked.body.code, 'CAFE_INACTIVE');

    const newOrderBlocked = await request(guardProbeApp)
      .post('/orders')
      .send({ sessionId: openSession.id });
    assert.equal(newOrderBlocked.status, 403);
    assert.equal(newOrderBlocked.body.code, 'CAFE_INACTIVE');

    const openGraceAllowed = await request(guardProbeApp).get(`/sessions/${openSession.id}`);
    assert.equal(openGraceAllowed.status, 200);
    assert.equal(openGraceAllowed.body.grace, true);

    const closedBlocked = await request(guardProbeApp).get(`/sessions/${closedSession.id}`);
    assert.equal(closedBlocked.status, 403);
    assert.equal(closedBlocked.body.code, 'CAFE_INACTIVE');

    // Reactivate cafe
    const reactivateRes = await request(app)
      .patch(`/api/super-admin/cafes/${cafe.id}/status`)
      .set(authHeader(superAdmin))
      .send({ isActive: true });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.body.cafe.isActive, true);

    const loginRestored = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    assert.equal(loginRestored.status, 200);
  });

  it('GET and PUT /api/super-admin/cafes/:id inspects details, updates settings, audits & emits socket event', async () => {
    const cafe = await createCafeFixture({ name: 'Editable Cafe', upiId: 'init@upi' });
    await createStaffFixture({
      cafeId: cafe.id,
      name: 'Owner One',
      phone: '9777777777',
      role: 'OWNER',
    });

    const details = await request(app)
      .get(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin));
    assert.equal(details.status, 200);
    assert.equal(details.body.id, cafe.id);
    assert.equal(details.body.users.length, 1);
    assert.ok(Array.isArray(details.body.recentLogs));
    assert.ok(details.body._count);

    const badUpdate = await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ staffCancelPin: 'abc', kdsMode: 'BAD_MODE' });
    assert.equal(badUpdate.status, 400);

    const updated = await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({
        name: 'Updated Premier Cafe',
        contactPhone: '9666666666',
        contactEmail: 'admin@premier.in',
        upiId: 'premier@upi',
        backupUpiId: 'premier.backup@upi',
        gstEnabled: true,
        taxInclusive: true,
        kdsMode: 'CATEGORY_SPLIT',
        staffCancelPin: '7890',
        primaryColor: '#10B981',
        themeMode: 'DARK',
      });

    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, 'Updated Premier Cafe');
    assert.equal(updated.body.backupUpiId, 'premier.backup@upi');
    assert.equal(updated.body.kdsMode, 'CATEGORY_SPLIT');
    assert.equal(updated.body.staffCancelPin, '7890');
    assert.equal(updated.body.themeMode, 'DARK');
    assert.ok(
      emittedEvents.some(
        (e) =>
          e.room === `cafe_${cafe.id}` &&
          e.event === 'cafe_settings_updated' &&
          e.payload.name === 'Updated Premier Cafe'
      )
    );

    const afterDetails = await request(app)
      .get(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin));
    assert.equal(afterDetails.status, 200);
    assert.ok(
      afterDetails.body.recentLogs.some((l) => l.action === 'CAFE_UPDATED_BY_SUPER_ADMIN')
    );
  });
});
