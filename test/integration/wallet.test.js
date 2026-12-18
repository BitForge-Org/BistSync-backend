const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

const {
  prisma,
  resetTestDb,
  createCafeFixture,
  createStaffFixture,
} = require('../helpers/testDb');
const { authHeader } = require('../helpers/authHelper');
const { createApp } = require('../../src/app');

describe('Pool Wallet — QR Top-Up Requests, Staff Approvals & Direct Counter Recharge', () => {
  const app = createApp();
  let cafe;
  let otherCafe;
  let manager;
  let waiter;
  let kitchen;
  let poolTable;
  let customer;
  let session;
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

    cafe = await createCafeFixture({ name: 'Cue Club', upiId: 'cueclub@upi' });
    otherCafe = await createCafeFixture({ name: 'Other Cafe', upiId: 'other@upi' });

    manager = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Manager Vikram',
      phone: '6666666666',
      role: 'MANAGER',
    });
    waiter = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Waiter Sam',
      phone: '8888888888',
      role: 'WAITER',
    });
    kitchen = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Chef Raj',
      phone: '7777777777',
      role: 'KITCHEN',
    });

    poolTable = await prisma.table.create({
      data: {
        cafeId: cafe.id,
        tableCode: 'Pool001',
        type: 'POOL',
        hourlyRate: 240,
        zone: 'Club Lounge',
      },
    });

    const joinRes = await request(app)
      .post(`/api/public/t/${poolTable.qrToken}/session`)
      .send({ name: 'Arjun', phone: '9555555555' });
    customer = joinRes.body.customer;
    session = joinRes.body.session;
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('creates PENDING QR wallet top-up with UPI URI, leaves balance unchanged until approved, then credits atomically', async () => {
    const topupRes = await request(app)
      .post(`/api/public/t/${poolTable.qrToken}/wallet/topup`)
      .send({
        customerId: customer.id,
        sessionId: session.id,
        minutes: 60,
        amountPaid: 200,
        paymentMethod: 'UPI',
      });

    assert.equal(topupRes.status, 201);
    assert.equal(topupRes.body.transaction.status, 'PENDING');
    assert.equal(topupRes.body.transaction.minutes, 60);
    assert.equal(topupRes.body.transaction.balanceAfter, 0);
    assert.ok(topupRes.body.upiUri.startsWith('upi://pay?pa=cueclub%40upi'));
    assert.ok(topupRes.body.upiUri.includes('am=200.00'));

    // Emitted wallet_topup_requested to counter & waiters
    assert.ok(
      emittedEvents.some(
        (e) =>
          e.room === `cafe_${cafe.id}_counter` &&
          e.event === 'wallet_topup_requested' &&
          e.payload.transaction.id === topupRes.body.transaction.id
      )
    );
    assert.ok(
      emittedEvents.some(
        (e) => e.room === `cafe_${cafe.id}_waiters` && e.event === 'wallet_topup_requested'
      )
    );

    // Public wallet lookup without verification params must return 400
    const unverifiedWallet = await request(app).get(`/api/public/customers/${customer.id}/wallet`);
    assert.equal(unverifiedWallet.status, 400);
    assert.equal(unverifiedWallet.body.code, 'WALLET_VERIFICATION_REQUIRED');

    // Balance still 0 before approval (verified via sessionId)
    const walletBefore = await request(app).get(
      `/api/public/customers/${customer.id}/wallet?sessionId=${session.id}`
    );
    assert.equal(walletBefore.status, 200);
    assert.equal(walletBefore.body.poolWalletMinutes, 0);
    assert.equal(walletBefore.body.walletTxs[0].status, 'PENDING');

    // KITCHEN blocked from pending list; WAITER/MANAGER allowed
    const kitchenPending = await request(app)
      .get('/api/wallet-transactions/pending')
      .set(authHeader(kitchen));
    assert.equal(kitchenPending.status, 403);

    const pendingList = await request(app)
      .get('/api/wallet-transactions/pending')
      .set(authHeader(waiter));
    assert.equal(pendingList.status, 200);
    assert.equal(pendingList.body.length, 1);

    // Approve by Manager with Idempotency-Key
    emittedEvents = [];
    const approveKey = 'idem-approve-wallet-001';
    const approveRes = await request(app)
      .patch(`/api/wallet-transactions/${topupRes.body.transaction.id}/approve`)
      .set(authHeader(manager))
      .set('Idempotency-Key', approveKey);
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.transaction.status, 'APPROVED');
    assert.equal(approveRes.body.transaction.balanceAfter, 60);
    assert.equal(approveRes.body.customer.poolWalletMinutes, 60);

    // Replaying exact same Idempotency-Key returns cached 200 without double-crediting
    const approveReplay = await request(app)
      .patch(`/api/wallet-transactions/${topupRes.body.transaction.id}/approve`)
      .set(authHeader(manager))
      .set('Idempotency-Key', approveKey);
    assert.equal(approveReplay.status, 200);
    assert.equal(approveReplay.body.customer.poolWalletMinutes, 60);

    // Emits wallet_updated to session & counter
    assert.ok(
      emittedEvents.some(
        (e) =>
          e.room === `session_${session.id}` &&
          e.event === 'wallet_updated' &&
          e.payload.poolWalletMinutes === 60
      )
    );

    // AuditLog recorded
    const audit = await prisma.auditLog.findFirst({
      where: {
        cafeId: cafe.id,
        action: 'WALLET_RECHARGE_APPROVED',
        entityId: topupRes.body.transaction.id,
      },
    });
    assert.ok(audit);

    // Idempotency guard: re-approving already approved transaction must return 400
    const doubleApprove = await request(app)
      .patch(`/api/wallet-transactions/${topupRes.body.transaction.id}/approve`)
      .set(authHeader(manager));
    assert.equal(doubleApprove.status, 400);
    assert.equal(doubleApprove.body.code, 'INVALID_TX_STATUS');

    // Wallet public lookup reflects updated balance (verified via qrToken)
    const walletAfter = await request(app).get(
      `/api/public/customers/${customer.id}/wallet?qrToken=${poolTable.qrToken}`
    );
    assert.equal(walletAfter.status, 200);
    assert.equal(walletAfter.body.poolWalletMinutes, 60);
    assert.equal(walletAfter.body.walletTxs[0].status, 'APPROVED');
  });

  it('rejects pending QR wallet top-up without changing balance and enforces multi-tenant isolation', async () => {
    const topupRes = await request(app)
      .post(`/api/public/t/${poolTable.qrToken}/wallet/topup`)
      .send({
        customerId: customer.id,
        minutes: 120,
        amountPaid: 360,
        paymentMethod: 'CASH',
      });
    assert.equal(topupRes.status, 201);
    assert.equal(topupRes.body.upiUri, null);

    // Cross-cafe manager cannot approve/reject another cafe's transaction
    const otherManager = await createStaffFixture({
      cafeId: otherCafe.id,
      name: 'Other Mgr',
      phone: '6111111111',
      role: 'MANAGER',
    });
    const crossCafeReject = await request(app)
      .patch(`/api/wallet-transactions/${topupRes.body.transaction.id}/reject`)
      .set(authHeader(otherManager))
      .send({ reason: 'Wrong cafe' });
    assert.equal(crossCafeReject.status, 404);

    // Valid waiter rejection
    const rejectRes = await request(app)
      .patch(`/api/wallet-transactions/${topupRes.body.transaction.id}/reject`)
      .set(authHeader(waiter))
      .send({ reason: 'Cash not paid at desk' });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.body.transaction.status, 'REJECTED');

    const walletAfter = await request(app).get(
      `/api/public/customers/${customer.id}/wallet?sessionId=${session.id}`
    );
    assert.equal(walletAfter.status, 200);
    assert.equal(walletAfter.body.poolWalletMinutes, 0);

    const audit = await prisma.auditLog.findFirst({
      where: {
        cafeId: cafe.id,
        action: 'WALLET_RECHARGE_REJECTED',
        entityId: topupRes.body.transaction.id,
      },
    });
    assert.ok(audit);
  });

  it('supports direct counter recharge crediting minutes immediately as APPROVED and honors Idempotency-Key', async () => {
    const rechargeKey = 'idem-recharge-arjun-001';
    const rechargeRes = await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(waiter))
      .set('Idempotency-Key', rechargeKey)
      .send({
        name: 'Arjun',
        phone: '9555555555',
        minutes: 180,
        amountPaid: 500,
        paymentMethod: 'CARD',
      });
    assert.equal(rechargeRes.status, 201);
    assert.equal(rechargeRes.body.customer.poolWalletMinutes, 180);
    assert.equal(rechargeRes.body.transaction.status, 'APPROVED');
    assert.equal(rechargeRes.body.transaction.balanceAfter, 180);

    // Replay same Idempotency-Key does not credit another 180 mins
    const rechargeReplay = await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(waiter))
      .set('Idempotency-Key', rechargeKey)
      .send({
        name: 'Arjun',
        phone: '9555555555',
        minutes: 180,
        amountPaid: 500,
        paymentMethod: 'CARD',
      });
    assert.equal(rechargeReplay.status, 201);
    assert.equal(rechargeReplay.body.customer.poolWalletMinutes, 180);

    // Second recharge adds incrementally
    const secondRes = await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(manager))
      .send({
        phone: '9555555555',
        minutes: 30,
        amountPaid: 100,
        paymentMethod: 'CASH',
      });
    assert.equal(secondRes.status, 201);
    assert.equal(secondRes.body.customer.poolWalletMinutes, 210);

    const auditCount = await prisma.auditLog.count({
      where: { cafeId: cafe.id, action: 'WALLET_RECHARGED', entityId: customer.id },
    });
    assert.equal(auditCount, 2);
  });
});
