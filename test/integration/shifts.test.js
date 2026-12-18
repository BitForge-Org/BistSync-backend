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

describe('Cash Shifts — Open, Petty Cash, Close Reconciliation & Owner Red-Flag Feed', () => {
  const app = createApp();
  let cafe;
  let owner;
  let manager;
  let waiter;
  let table;
  let menuItem;
  let emittedEvents;

  after(async () => {
    await prisma.$disconnect();
  });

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

    cafe = await createCafeFixture({ name: 'Shift Test Cafe', gstEnabled: false });
    owner = await createStaffFixture({ cafeId: cafe.id, role: 'OWNER', phone: '9999990011' });
    manager = await createStaffFixture({ cafeId: cafe.id, role: 'MANAGER', phone: '6666660011' });
    waiter = await createStaffFixture({ cafeId: cafe.id, role: 'WAITER', phone: '8888880011' });

    table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR' },
    });

    menuItem = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Espresso Shot',
        category: 'Coffee',
        dietType: 'VEG',
        basePrice: 120,
        requiresKitchen: false,
      },
    });
  });

  it('enforces RBAC, opens shift, tracks cash bills + cash wallet recharges + petty cash, closes with variance, and aggregates owner red flags', async () => {
    // 1. Waiter blocked from shift endpoints; Manager blocked from /admin/red-flags
    const waiterRes = await request(app).get('/api/shifts/current').set(authHeader(waiter));
    assert.equal(waiterRes.status, 403);

    const mgrFlagsRes = await request(app).get('/api/admin/red-flags').set(authHeader(manager));
    assert.equal(mgrFlagsRes.status, 403);

    // 2. Initially no active shift
    const initRes = await request(app).get('/api/shifts/current').set(authHeader(manager));
    assert.equal(initRes.status, 200);
    assert.equal(initRes.body.activeShift, null);
    assert.deepEqual(initRes.body.history, []);

    // 3. Manager opens shift with ₹2000 opening float; duplicate open returns 409
    const openRes = await request(app)
      .post('/api/shifts/open')
      .set(authHeader(manager))
      .send({ openingFloat: 2000 });
    assert.equal(openRes.status, 201);
    const shiftId = openRes.body.shift.id;
    assert.equal(openRes.body.shift.status, 'OPEN');
    assert.equal(openRes.body.liveMetrics.expectedCash, 2000);

    const dupOpen = await request(app)
      .post('/api/shifts/open')
      .set(authHeader(owner))
      .send({ openingFloat: 500 });
    assert.equal(dupOpen.status, 409);

    // 4. Process a CASH walk-in food sale (2 * ₹120 = ₹240)
    const orderRes = await request(app)
      .post('/api/orders')
      .set(authHeader(manager))
      .send({
        tableId: table.id,
        customerName: 'Kabir',
        customerPhone: '9123456789',
        items: [{ menuItemId: menuItem.id, quantity: 2 }],
      });
    assert.equal(orderRes.status, 201);
    const sessionId = orderRes.body.sessionId;
    const orderId = orderRes.body.id;

    // Serve direct-serve item and close session with CASH
    await request(app)
      .patch(`/api/order-items/${orderRes.body.items[0].id}/serve`)
      .set(authHeader(waiter));
    const closeTableRes = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(manager))
      .send({ method: 'CASH' });
    assert.equal(closeTableRes.status, 200);

    // 5. Direct CASH wallet recharge (₹500)
    const rechargeRes = await request(app)
      .post('/api/customers/wallet/recharge')
      .set(authHeader(manager))
      .send({
        name: 'Kabir',
        phone: '9123456789',
        minutes: 120,
        amountPaid: 500,
        paymentMethod: 'CASH',
      });
    assert.equal(rechargeRes.status, 201);

    // 6. Log Petty Cash Expense (₹300 for Ice Blocks)
    const pettyRes = await request(app)
      .post(`/api/shifts/${shiftId}/petty-cash`)
      .set(authHeader(manager))
      .send({ amount: 300, reason: 'Ice blocks emergency purchase' });
    assert.equal(pettyRes.status, 201);
    // Expected Cash = 2000 (float) + 240 (cash sale) + 500 (cash wallet) - 300 (petty) = 2440
    assert.equal(pettyRes.body.liveMetrics.cashSales, 240);
    assert.equal(pettyRes.body.liveMetrics.cashWalletRecharges, 500);
    assert.equal(pettyRes.body.liveMetrics.pettyCashTotal, 300);
    assert.equal(pettyRes.body.liveMetrics.expectedCash, 2440);

    // 7. Create another order & PIN-cancel it + log Inventory WASTAGE + reject a wallet top-up so Red-Flag feed has all 4 signal types
    const order2 = await request(app)
      .post('/api/orders')
      .set(authHeader(manager))
      .send({
        tableId: table.id,
        items: [{ menuItemId: menuItem.id, quantity: 1 }],
      });
    assert.equal(order2.status, 201);
    const pinCancelRes = await request(app)
      .patch(`/api/orders/${order2.body.id}/cancel`)
      .set(authHeader(waiter))
      .send({ pin: cafe.staffCancelPin, cancelReason: 'Guest left early' });
    assert.equal(pinCancelRes.status, 200);

    const invRes = await request(app)
      .post('/api/inventory')
      .set(authHeader(owner))
      .send({ name: 'Milk', unit: 'ML', currentStock: 1000, lowStockThreshold: 200, costPerUnit: 0.6 });
    await request(app)
      .post(`/api/inventory/${invRes.body.id}/adjust`)
      .set(authHeader(manager))
      .send({ type: 'WASTAGE', quantity: 1000, notes: 'Soured batch' }); // ₹600 wastage

    const topupReq = await request(app)
      .post(`/api/public/t/${table.qrToken}/wallet/topup`)
      .send({
        customerId: orderRes.body.orderedByCustomerId,
        minutes: 60,
        amountPaid: 200,
        paymentMethod: 'UPI',
      });
    await request(app)
      .patch(`/api/wallet-transactions/${topupReq.body.transaction.id}/reject`)
      .set(authHeader(manager))
      .send({ reason: 'Payment screenshot not verified' });

    // 8. Close shift with actualCountedCash = ₹2390 -> ₹50 shortage variance (-50)
    emittedEvents = [];
    const closeShiftRes = await request(app)
      .post(`/api/shifts/${shiftId}/close`)
      .set(authHeader(manager))
      .send({ actualCountedCash: 2390, closingNotes: 'Short by ₹50 change' });
    assert.equal(closeShiftRes.status, 200);
    assert.equal(closeShiftRes.body.shift.status, 'CLOSED');
    assert.equal(closeShiftRes.body.shift.expectedCash, 2440);
    assert.equal(closeShiftRes.body.shift.actualCountedCash, 2390);
    assert.equal(closeShiftRes.body.shift.variance, -50);
    assert.ok(
      emittedEvents.some(
        (e) => e.room === `cafe_${cafe.id}_counter` && e.event === 'shift_closed'
      )
    );

    // Closed shift appears in history & activeShift is null
    const afterCloseRes = await request(app).get('/api/shifts/current').set(authHeader(owner));
    assert.equal(afterCloseRes.body.activeShift, null);
    assert.equal(afterCloseRes.body.history.length, 1);
    assert.equal(afterCloseRes.body.history[0].variance, -50);

    // 9. Owner Red-Flag Audit Feed returns all 4 red-flag categories
    const redFlagsRes = await request(app).get('/api/admin/red-flags').set(authHeader(owner));
    assert.equal(redFlagsRes.status, 200);
    assert.equal(redFlagsRes.body.summary.shiftVarianceCount, 1);
    assert.equal(redFlagsRes.body.summary.pinCancelCount, 1);
    assert.equal(redFlagsRes.body.summary.wastageCount, 1);
    assert.equal(redFlagsRes.body.summary.rejectedWalletCount, 1);
    assert.equal(redFlagsRes.body.alerts.length, 4);
    assert.ok(orderId);
  });
});
