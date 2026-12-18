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
const { checkActivePoolTimers } = require('../../src/modules/pool/poolMonitor');

describe('Pool Timers — Manager-Only Start/Stop, Carry-Forward, Overtime, POSTPAID & Monitor', () => {
  const app = createApp();
  let cafe;
  let owner;
  let manager;
  let waiter;
  let poolTable;
  let poolTable2;
  let regularTable;
  let customer;
  let session;
  let emittedEvents;
  let mockIo;

  beforeEach(async () => {
    await resetTestDb();
    emittedEvents = [];
    mockIo = {
      to(room) {
        return {
          emit(event, payload) {
            emittedEvents.push({ room, event, payload });
          },
        };
      },
    };
    app.set('io', mockIo);

    cafe = await createCafeFixture({ name: 'Pool Arena', upiId: 'poolarena@upi' });
    owner = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Owner Tejas',
      phone: '9999999999',
      role: 'OWNER',
    });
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

    poolTable = await prisma.table.create({
      data: {
        cafeId: cafe.id,
        tableCode: 'Pool001',
        type: 'POOL',
        hourlyRate: 240, // ₹4 / minute
        zone: 'Club Lounge',
      },
    });
    poolTable2 = await prisma.table.create({
      data: {
        cafeId: cafe.id,
        tableCode: 'Pool002',
        type: 'POOL',
        hourlyRate: 300,
        zone: 'Club Lounge',
      },
    });
    regularTable = await prisma.table.create({
      data: {
        cafeId: cafe.id,
        tableCode: 'T01',
        type: 'REGULAR',
        hourlyRate: 0,
        zone: 'Main Floor',
      },
    });

    // Give Arjun 90 mins on his wallet
    const joinRes = await request(app)
      .post(`/api/public/t/${poolTable.qrToken}/session`)
      .send({ name: 'Arjun', phone: '9555555555' });
    customer = joinRes.body.customer;
    session = joinRes.body.session;

    await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(waiter))
      .send({
        phone: '9555555555',
        minutes: 90,
        amountPaid: 300,
        paymentMethod: 'CASH',
      });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('enforces MANAGER/OWNER RBAC (blocks WAITER 403 & public QR 404), supports phone lookup, and carries forward unused PREPAID mins', async () => {
    // Public QR start/stop must NOT exist (404)
    const qrStart = await request(app)
      .post(`/api/public/t/${poolTable.qrToken}/pool/start`)
      .send({ billingMode: 'POSTPAID' });
    assert.equal(qrStart.status, 404);

    // Waiter blocked from starting or stopping pool timers (403)
    const waiterStart = await request(app)
      .post('/api/pool/start')
      .set(authHeader(waiter))
      .send({ tableId: poolTable.id, billingMode: 'POSTPAID' });
    assert.equal(waiterStart.status, 403);

    // Phone lookup works for Manager/Waiter
    const lookupRes = await request(app)
      .get('/api/customers/9555555555/wallet')
      .set(authHeader(manager));
    assert.equal(lookupRes.status, 200);
    assert.equal(lookupRes.body.poolWalletMinutes, 90);

    // Reject REGULAR table
    const regFail = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({ tableId: regularTable.id, billingMode: 'POSTPAID' });
    assert.equal(regFail.status, 400);
    assert.equal(regFail.body.code, 'NOT_A_POOL_TABLE');

    // Reject PREPAID > available balance (90 mins available)
    const tooMuch = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({
        sessionId: session.id,
        customerId: customer.id,
        billingMode: 'PREPAID',
        allocatedMins: 120,
      });
    assert.equal(tooMuch.status, 400);
    assert.equal(tooMuch.body.code, 'INSUFFICIENT_WALLET_MINUTES');

    // Manager starts valid 60-min PREPAID run on Pool001
    emittedEvents = [];
    const startRes = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({
        tableId: poolTable.id,
        customerPhone: '9555555555',
        billingMode: 'PREPAID',
        allocatedMins: 60,
      });
    assert.equal(startRes.status, 201);
    assert.equal(startRes.body.poolLog.billingMode, 'PREPAID');
    assert.equal(startRes.body.poolLog.allocatedMins, 60);
    assert.equal(startRes.body.customer.poolWalletMinutes, 30); // 90 - 60

    // Duplicate run on same active table must fail with 409
    const dupRes = await request(app)
      .post('/api/pool/start')
      .set(authHeader(owner))
      .send({ tableId: poolTable.id, billingMode: 'POSTPAID' });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.code, 'POOL_ALREADY_RUNNING');

    // Waiter blocked from stopping timer (403)
    const poolLogId = startRes.body.poolLog.id;
    const waiterStop = await request(app)
      .post(`/api/pool/${poolLogId}/stop`)
      .set(authHeader(waiter));
    assert.equal(waiterStop.status, 403);

    // Simulate 18 minutes elapsed -> Manager stops early -> 42 mins carried forward
    await prisma.poolLog.update({
      where: { id: poolLogId },
      data: { startTime: new Date(Date.now() - 18 * 60 * 1000 + 5000) },
    });

    emittedEvents = [];
    const stopRes = await request(app)
      .post(`/api/pool/${poolLogId}/stop`)
      .set(authHeader(manager));
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.body.poolLog.actualMinsUsed, 18);
    assert.equal(stopRes.body.poolLog.billedAmount, 0);
    assert.equal(stopRes.body.carriedForwardMins, 42);
    assert.equal(stopRes.body.customer.poolWalletMinutes, 72); // 30 + 42

    // ADJUSTMENT tx recorded
    const adjTx = await prisma.walletTransaction.findFirst({
      where: { customerId: customer.id, sessionId: session.id, type: 'ADJUSTMENT' },
    });
    assert.ok(adjTx);
    assert.equal(adjTx.minutes, 42);
    assert.equal(adjTx.balanceAfter, 72);

    // Emits wallet_updated & floor_updated
    assert.ok(emittedEvents.some((e) => e.event === 'wallet_updated' && e.payload.poolWalletMinutes === 72));
    assert.ok(emittedEvents.some((e) => e.event === 'floor_updated' && e.payload.type === 'POOL_STOPPED'));
  });

  it('auto-opens session by customerPhone on empty POOL table, bills overtime/POSTPAID at hourlyRate, and fires monitor alerts', async () => {
    // Empty Pool002: Manager opens POSTPAID session directly using customerPhone + customerName
    const autoOpenStart = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({
        tableId: poolTable2.id,
        customerName: 'Rohan',
        customerPhone: '9444444444',
        billingMode: 'POSTPAID',
      });
    assert.equal(autoOpenStart.status, 201);
    assert.equal(autoOpenStart.body.customer.name, 'Rohan');
    const p2LogId = autoOpenStart.body.poolLog.id;

    // 30 mins elapsed @ ₹300/hr (₹5/min) = ₹150
    await prisma.poolLog.update({
      where: { id: p2LogId },
      data: { startTime: new Date(Date.now() - 30 * 60 * 1000 + 5000) },
    });
    const stopP2 = await request(app)
      .post(`/api/pool/${p2LogId}/stop`)
      .set(authHeader(owner));
    assert.equal(stopP2.status, 200);
    assert.equal(stopP2.body.poolLog.actualMinsUsed, 30);
    assert.equal(stopP2.body.poolLog.billedAmount, 150);

    // PREPAID overtime on Pool001 + monitor alerts
    const prepaidStart = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({
        sessionId: session.id,
        customerId: customer.id,
        billingMode: 'PREPAID',
        allocatedMins: 30,
      });
    assert.equal(prepaidStart.status, 201);
    const prepaidLogId = prepaidStart.body.poolLog.id;

    // Backdate startTime by 26.5 mins -> <= 5 mins remaining warning
    await prisma.poolLog.update({
      where: { id: prepaidLogId },
      data: { startTime: new Date(Date.now() - 26.5 * 60 * 1000) },
    });
    emittedEvents = [];
    await checkActivePoolTimers(mockIo);
    assert.ok(
      emittedEvents.some(
        (e) => e.room === `cafe_${cafe.id}_counter` && e.event === 'pool_time_warning'
      )
    );

    // Backdate startTime by 45 mins -> 15 mins overtime @ ₹240/hr (₹4/min) = ₹60 overtime bill
    await prisma.poolLog.update({
      where: { id: prepaidLogId },
      data: { startTime: new Date(Date.now() - 45 * 60 * 1000 + 5000) },
    });
    emittedEvents = [];
    await checkActivePoolTimers(mockIo);
    assert.ok(
      emittedEvents.some(
        (e) => e.room === `session_${session.id}` && e.event === 'pool_time_expired'
      )
    );

    const stopOvertime = await request(app)
      .post(`/api/pool/${prepaidLogId}/stop`)
      .set(authHeader(manager));
    assert.equal(stopOvertime.status, 200);
    assert.equal(stopOvertime.body.poolLog.actualMinsUsed, 45);
    assert.equal(stopOvertime.body.carriedForwardMins, 0);
    assert.equal(stopOvertime.body.poolLog.billedAmount, 60);
  });

  it('enforces directional POOL -> REGULAR transfer/merge guard, customer search, and wallet dashboard', async () => {
    // Seed wallet recharges & extra customer for search/dashboard
    await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(manager))
      .send({
        name: 'Vikram Player',
        phone: '9876501111',
        minutes: 120,
        amountPaid: 400,
        paymentMethod: 'UPI',
      });
    await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(owner))
      .send({
        name: 'Aman Guest',
        phone: '9876502222',
        minutes: 60,
        amountPaid: 200,
        paymentMethod: 'CASH',
      });

    // Search by phone prefix
    const searchRes = await request(app)
      .get('/api/customers/search?q=987650')
      .set(authHeader(waiter));
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.length, 2);
    assert.equal(searchRes.body[0].phone, '9876501111');
    assert.equal(searchRes.body[0].poolWalletMinutes, 120);

    // Wallet money dashboard totals (includes beforeEach Arjun ₹300/90m + 2 new customers)
    const dashRes = await request(app)
      .get('/api/wallets/dashboard')
      .set(authHeader(manager));
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.body.summary.totalWalletMoneyCollected, 900);
    assert.equal(dashRes.body.summary.totalMinutesRecharged, 270);
    assert.equal(dashRes.body.summary.totalOutstandingMinutes, 270);
    assert.equal(dashRes.body.summary.playersWithBalanceCount, 3);
    assert.equal(dashRes.body.recentTransactions.length, 3);

    // Attempt POOL -> REGULAR transfer (BLOCKED 400)
    const poolToReg = await request(app)
      .post('/api/tables/transfer')
      .set(authHeader(manager))
      .send({ fromTableId: poolTable.id, toTableId: regularTable.id });
    assert.equal(poolToReg.status, 400);
    assert.equal(poolToReg.body.code, 'POOL_TO_REGULAR_NOT_ALLOWED');

    // Attempt merging POOL into REGULAR primary (BLOCKED 400)
    const mergePoolIntoReg = await request(app)
      .post('/api/tables/merge')
      .set(authHeader(manager))
      .send({ primaryTableId: regularTable.id, sourceTableIds: [poolTable.id] });
    assert.equal(mergePoolIntoReg.status, 400);
    assert.equal(mergePoolIntoReg.body.code, 'POOL_TO_REGULAR_NOT_ALLOWED');

    // Transfer POOL -> POOL (ALLOWED 200) -> frees poolTable
    const poolToPool = await request(app)
      .post('/api/tables/transfer')
      .set(authHeader(manager))
      .send({ fromTableId: poolTable.id, toTableId: poolTable2.id });
    assert.equal(poolToPool.status, 200);
    assert.equal(poolToPool.body.toTableId, poolTable2.id);

    // Open session on REGULAR regularTable and transfer REGULAR -> POOL (ALLOWED 200)
    const regCust = await prisma.customer.findUnique({
      where: { cafeId_phone: { cafeId: cafe.id, phone: '9876501111' } },
    });
    await prisma.session.create({
      data: { cafeId: cafe.id, tableId: regularTable.id, primaryCustomerId: regCust.id },
    });

    const regToPool = await request(app)
      .post('/api/tables/transfer')
      .set(authHeader(waiter))
      .send({ fromTableId: regularTable.id, toTableId: poolTable.id });
    assert.equal(regToPool.status, 200);
    assert.equal(regToPool.body.toTableId, poolTable.id);
  });

  it('computes unified Food + Pool + GST bill, blocks checkout while pool timer active, and lists wallet recharges', async () => {
    // Enable GST & create direct-serve item so food can be marked SERVED fast
    await prisma.cafe.update({
      where: { id: cafe.id },
      data: { gstEnabled: true, taxInclusive: false },
    });
    const drink = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Iced Latte',
        category: 'Beverages',
        dietType: 'VEG',
        basePrice: 200,
        taxPercentage: 5,
        requiresKitchen: false,
      },
    });

    // Place direct-serve order & mark it SERVED
    const orderRes = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        sessionId: session.id,
        orderedByCustomerId: customer.id,
        autoAccept: true,
        items: [{ menuItemId: drink.id, quantity: 1 }],
      });
    assert.equal(orderRes.status, 201);
    const itemId = orderRes.body.items[0].id;
    const serveRes = await request(app)
      .patch(`/api/order-items/${itemId}/serve`)
      .set(authHeader(waiter));
    assert.equal(serveRes.status, 200);

    // Start POSTPAID pool timer on Pool001 (₹240/hr = ₹4/min)
    const startPool = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({ sessionId: session.id, billingMode: 'POSTPAID' });
    assert.equal(startPool.status, 201);
    const poolLogId = startPool.body.poolLog.id;

    // Close/checkout must block while pool timer is running
    const blockedClose = await request(app)
      .post(`/api/sessions/${session.id}/checkout`)
      .set(authHeader(manager))
      .send({ method: 'UPI' });
    assert.equal(blockedClose.status, 400);
    assert.equal(blockedClose.body.code, 'ACTIVE_POOL_TIMER_EXISTS');

    // Backdate pool start by 30 mins -> ₹120 pool charge
    await prisma.poolLog.update({
      where: { id: poolLogId },
      data: { startTime: new Date(Date.now() - 30 * 60 * 1000 + 5000) },
    });
    const stopRes = await request(app)
      .post(`/api/pool/${poolLogId}/stop`)
      .set(authHeader(manager));
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.body.poolLog.billedAmount, 120);

    // Inspect enriched bill endpoint: foodSubtotal=200, taxAmount=10, poolTotal=120, grandTotal=330
    const billRes = await request(app).get(`/api/sessions/${session.id}/bill`);
    assert.equal(billRes.status, 200);
    assert.equal(billRes.body.customer.poolWalletMinutes, 90);
    assert.equal(billRes.body.foodSubtotal, 200);
    assert.equal(billRes.body.taxAmount, 10);
    assert.equal(billRes.body.poolTotal, 120);
    assert.equal(billRes.body.grandTotal, 330);
    assert.ok(billRes.body.upiUri.includes('am=330.00'));

    // Settle via /checkout
    const checkoutRes = await request(app)
      .post(`/api/sessions/${session.id}/checkout`)
      .set(authHeader(manager))
      .send({ method: 'UPI' });
    assert.equal(checkoutRes.status, 200);
    assert.equal(checkoutRes.body.payment.foodTotal, 200);
    assert.equal(checkoutRes.body.payment.poolTotal, 120);
    assert.equal(checkoutRes.body.payment.taxAmount, 10);
    assert.equal(checkoutRes.body.payment.grandTotal, 330);

    // Wallet recharge history filters
    const rechargesAll = await request(app)
      .get('/api/wallets/recharges?status=APPROVED&search=9555555555')
      .set(authHeader(owner));
    assert.equal(rechargesAll.status, 200);
    assert.equal(rechargesAll.body.length, 1);
    assert.equal(rechargesAll.body[0].customer.phone, '9555555555');
    assert.equal(rechargesAll.body[0].amountPaid, 300);

    const rechargesPending = await request(app)
      .get('/api/wallets/recharges?status=PENDING')
      .set(authHeader(waiter));
    assert.equal(rechargesPending.status, 200);
    assert.equal(rechargesPending.body.length, 0);
  });
});
