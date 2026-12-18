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

describe('Waiter Flow — Accept, Reject, Direct-Serve & PIN Cancellations', () => {
  const app = createApp();
  let cafe;
  let waiter;
  let table;
  let coldDrink;
  let pasta;
  let session;
  let customer;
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

    cafe = await createCafeFixture({ name: 'Waiter Cafe', staffCancelPin: '4321' });
    waiter = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Rahul',
      phone: '8888888888',
      role: 'WAITER',
    });
    table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T02', type: 'REGULAR' },
    });
    customer = await prisma.customer.create({
      data: { cafeId: cafe.id, name: 'Guest', phone: '9876543210' },
    });
    session = await prisma.session.create({
      data: {
        cafeId: cafe.id,
        tableId: table.id,
        primaryCustomerId: customer.id,
        status: 'OPEN',
      },
    });

    coldDrink = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Lemon Soda',
        category: 'Beverages',
        basePrice: 80,
        requiresKitchen: false,
      },
    });
    pasta = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Alfredo Pasta',
        category: 'Mains',
        basePrice: 240,
        requiresKitchen: true,
      },
    });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('accepts pending order, marks direct-serve READY, lists in waiter queue, and records ITEM_SERVED audit', async () => {
    const placed = await request(app)
      .post('/api/orders')
      .send({
        sessionId: session.id,
        customerId: customer.id,
        items: [
          { menuItemId: coldDrink.id, quantity: 1 },
          { menuItemId: pasta.id, quantity: 1 },
        ],
      });
    assert.equal(placed.status, 201);

    const queueBefore = await request(app).get('/api/waiter/orders').set(authHeader(waiter));
    assert.equal(queueBefore.status, 200);
    assert.equal(queueBefore.body.pendingOrders.length, 1);
    assert.equal(queueBefore.body.floorTables[0].state, 'ACTIVE_SESSION');

    const accepted = await request(app)
      .patch(`/api/orders/${placed.body.id}/accept`)
      .set(authHeader(waiter));
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.status, 'ACCEPTED');

    const drinkItem = accepted.body.items.find((i) => i.menuItemId === coldDrink.id);
    const pastaItem = accepted.body.items.find((i) => i.menuItemId === pasta.id);
    assert.equal(drinkItem.kdsStatus, 'READY');
    assert.equal(pastaItem.kdsStatus, 'QUEUED');
    assert.ok(
      emittedEvents.some(
        (e) => e.room === `cafe_${cafe.id}_waiters` && e.event === 'direct_serve_ready'
      )
    );

    const queueAfter = await request(app).get('/api/waiter/orders').set(authHeader(waiter));
    assert.equal(queueAfter.body.readyToServeItems.length, 1);
    assert.equal(queueAfter.body.readyToServeItems[0].id, drinkItem.id);

    // Waiter marks direct-serve item as SERVED
    const served = await request(app)
      .patch(`/api/order-items/${drinkItem.id}/serve`)
      .set(authHeader(waiter));
    assert.equal(served.status, 200);
    assert.equal(served.body.kdsStatus, 'SERVED');
    assert.equal(served.body.servedByUserId, waiter.id);
    assert.ok(served.body.servedAt);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'ITEM_SERVED', entityId: drinkItem.id, actorUserId: waiter.id },
    });
    assert.ok(audit);
  });

  it('rejects pending orders and enforces 4-digit PIN for order/item cancellations', async () => {
    const order1 = await request(app)
      .post('/api/orders')
      .send({
        sessionId: session.id,
        customerId: customer.id,
        items: [{ menuItemId: pasta.id, quantity: 1 }],
      });

    const rejected = await request(app)
      .patch(`/api/orders/${order1.body.id}/reject`)
      .set(authHeader(waiter))
      .send({ reason: 'Out of pasta' });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.status, 'CANCELLED');

    const order2 = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        sessionId: session.id,
        autoAccept: true,
        items: [
          { menuItemId: coldDrink.id, quantity: 1 },
          { menuItemId: pasta.id, quantity: 1 },
        ],
      });

    const drinkItem = order2.body.items.find((i) => i.menuItemId === coldDrink.id);

    const badPin = await request(app)
      .patch(`/api/order-items/${drinkItem.id}/cancel`)
      .set(authHeader(waiter))
      .send({ pin: '9999', cancelReason: 'Mistake' });
    assert.equal(badPin.status, 403);
    assert.equal(badPin.body.code, 'INVALID_CANCEL_PIN');

    const itemCancel = await request(app)
      .patch(`/api/order-items/${drinkItem.id}/cancel`)
      .set(authHeader(waiter))
      .send({ pin: '4321', cancelReason: 'Guest changed mind' });
    assert.equal(itemCancel.status, 200);
    assert.equal(itemCancel.body.item.kdsStatus, 'CANCELLED');
    assert.equal(itemCancel.body.allItemsCancelled, false);

    const fullCancel = await request(app)
      .patch(`/api/orders/${order2.body.id}/cancel`)
      .set(authHeader(waiter))
      .send({ pin: '4321', cancelReason: 'Table leaving' });
    assert.equal(fullCancel.status, 200);
    assert.equal(fullCancel.body.status, 'CANCELLED');

    const cancelAudit = await prisma.auditLog.findFirst({
      where: { action: 'ORDER_CANCELLED', entityId: order2.body.id },
    });
    assert.ok(cancelAudit);
  });
});
