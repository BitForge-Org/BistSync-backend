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

describe('KDS — 3 Display Modes, Direct-Serve Exclusion & Status Transitions', () => {
  const app = createApp();
  let cafe;
  let kitchen;
  let waiter;
  let table;
  let customer;
  let session;
  let coldDrink;
  let vegDish;
  let nonVegDish;

  beforeEach(async () => {
    await resetTestDb();
    cafe = await createCafeFixture({ name: 'KDS Cafe', kdsMode: 'VEG_NONVEG' });
    kitchen = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Chef',
      phone: '7777777777',
      role: 'KITCHEN',
    });
    waiter = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Waiter',
      phone: '8888888888',
      role: 'WAITER',
    });

    table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR' },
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
        name: 'Canned Juice',
        category: 'Beverages',
        basePrice: 70,
        dietType: 'VEG',
        requiresKitchen: false,
      },
    });
    vegDish = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Paneer Tikka',
        category: 'Starters',
        basePrice: 220,
        dietType: 'VEG',
        requiresKitchen: true,
      },
    });
    nonVegDish = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Chicken Wings',
        category: 'Grill',
        basePrice: 260,
        dietType: 'NON_VEG',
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

  it('excludes direct-serve items and groups kitchen items by VEG_NONVEG, SINGLE, and CATEGORY_SPLIT', async () => {
    await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        sessionId: session.id,
        autoAccept: true,
        items: [
          { menuItemId: coldDrink.id, quantity: 1 },
          { menuItemId: vegDish.id, quantity: 1 },
          { menuItemId: nonVegDish.id, quantity: 1 },
        ],
      });

    // 1. VEG_NONVEG
    const vegNonVegRes = await request(app).get('/api/kds/items').set(authHeader(kitchen));
    assert.equal(vegNonVegRes.status, 200);
    assert.equal(vegNonVegRes.body.kdsMode, 'VEG_NONVEG');
    assert.equal(vegNonVegRes.body.vegItems.length, 1);
    assert.equal(vegNonVegRes.body.vegItems[0].menuItem.name, 'Paneer Tikka');
    assert.equal(vegNonVegRes.body.nonVegItems.length, 1);
    assert.equal(vegNonVegRes.body.nonVegItems[0].menuItem.name, 'Chicken Wings');

    // 2. CATEGORY_SPLIT
    await prisma.cafe.update({ where: { id: cafe.id }, data: { kdsMode: 'CATEGORY_SPLIT' } });
    const splitRes = await request(app).get('/api/kds/items').set(authHeader(kitchen));
    assert.equal(splitRes.status, 200);
    assert.equal(splitRes.body.kdsMode, 'CATEGORY_SPLIT');
    assert.equal(splitRes.body.byCategory.Starters.length, 1);
    assert.equal(splitRes.body.byCategory.Grill.length, 1);
    assert.equal(splitRes.body.byCategory.Beverages, undefined);
    assert.equal(splitRes.body.items.length, 2);

    // 3. SINGLE
    await prisma.cafe.update({ where: { id: cafe.id }, data: { kdsMode: 'SINGLE' } });
    const singleRes = await request(app).get('/api/kds/items').set(authHeader(kitchen));
    assert.equal(singleRes.status, 200);
    assert.equal(singleRes.body.kdsMode, 'SINGLE');
    assert.equal(singleRes.body.items.length, 2);
  });

  it('enforces QUEUED -> PREPARING -> READY -> SERVED transitions and records ITEM_SERVED audit', async () => {
    const orderRes = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        sessionId: session.id,
        autoAccept: true,
        items: [{ menuItemId: vegDish.id, quantity: 1 }],
      });
    const itemId = orderRes.body.items[0].id;

    // Invalid jump QUEUED -> READY
    const badJump = await request(app)
      .patch(`/api/kds/items/${itemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'READY' });
    assert.equal(badJump.status, 400);
    assert.equal(badJump.body.code, 'INVALID_STATUS_TRANSITION');

    const prep = await request(app)
      .patch(`/api/kds/items/${itemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'PREPARING' });
    assert.equal(prep.status, 200);
    assert.equal(prep.body.kdsStatus, 'PREPARING');

    const ready = await request(app)
      .patch(`/api/kds/items/${itemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'READY' });
    assert.equal(ready.status, 200);
    assert.equal(ready.body.kdsStatus, 'READY');

    const served = await request(app)
      .patch(`/api/kds/items/${itemId}/status`)
      .set(authHeader(waiter))
      .send({ status: 'SERVED' });
    assert.equal(served.status, 200);
    assert.equal(served.body.kdsStatus, 'SERVED');
    assert.equal(served.body.servedByUserId, waiter.id);
    assert.ok(served.body.servedAt);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'ITEM_SERVED', entityId: itemId, actorUserId: waiter.id },
    });
    assert.ok(audit);
  });

  it('queues a second order or edit addition of the same dish (Fries) after the first is SERVED, and supports direct tableId order', async () => {
    const fries = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Loaded Fries',
        category: 'Snacks',
        basePrice: 140,
        dietType: 'VEG',
        requiresKitchen: true,
      },
    });

    const emptyTable = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T02', type: 'REGULAR', zone: 'Main Floor' },
    });

    // Staff places direct table order without prior sessionId -> auto-opens session & ACCEPTED order
    const firstRes = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: emptyTable.id,
        autoAccept: true,
        items: [{ menuItemId: fries.id, quantity: 1 }],
      });
    assert.equal(firstRes.status, 201);
    assert.equal(firstRes.body.status, 'ACCEPTED');
    const firstOrderId = firstRes.body.id;
    const firstItemId = firstRes.body.items[0].id;

    // Move first plate of Fries all the way through SERVED
    await request(app)
      .patch(`/api/kds/items/${firstItemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'PREPARING' });
    await request(app)
      .patch(`/api/kds/items/${firstItemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'READY' });
    await request(app)
      .patch(`/api/kds/items/${firstItemId}/status`)
      .set(authHeader(waiter))
      .send({ status: 'SERVED' });

    // 1. Add a second plate of Fries by editing the existing order
    const editRes = await request(app)
      .patch(`/api/orders/${firstOrderId}/items`)
      .set(authHeader(waiter))
      .send({ addItems: [{ menuItemId: fries.id, quantity: 2, notes: 'Extra peri-peri' }] });
    assert.equal(editRes.status, 200);

    // 2. Also place another table order for Fries on the same occupied tableId
    const secondRes = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: emptyTable.id,
        autoAccept: true,
        items: [{ menuItemId: fries.id, quantity: 1 }],
      });
    assert.equal(secondRes.status, 201);
    assert.equal(secondRes.body.sessionId, firstRes.body.sessionId);

    const kdsRes = await request(app).get('/api/kds/items').set(authHeader(kitchen));
    assert.equal(kdsRes.status, 200);
    const activeFriesTickets = kdsRes.body.vegItems.filter(
      (i) => i.menuItem.id === fries.id && i.kdsStatus === 'QUEUED'
    );
    assert.equal(activeFriesTickets.length, 2);
  });
});
