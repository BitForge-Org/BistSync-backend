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

describe('Orders — Public QR, Multi-Customer Sessions, Direct-Serve & Tax Math', () => {
  const app = createApp();
  let cafe;
  let waiter;
  let table;
  let oatMilk;
  let coldCoffee;
  let sandwich;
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

    cafe = await createCafeFixture({
      name: 'Cue & Brew',
      gstEnabled: true,
      taxInclusive: false,
    });
    waiter = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Rahul',
      phone: '8888888888',
      role: 'WAITER',
    });
    table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR' },
    });

    oatMilk = await prisma.cafeAddon.create({
      data: { cafeId: cafe.id, name: 'Oat Milk', category: 'DAIRY', price: 40, isAvailable: true },
    });
    await prisma.cafeAddon.create({
      data: { cafeId: cafe.id, name: 'Sold Out Syrup', category: 'EXTRAS', price: 20, isAvailable: false },
    });

    coldCoffee = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Cold Coffee',
        category: 'Beverages',
        basePrice: 120,
        dietType: 'VEG',
        requiresKitchen: false,
        taxPercentage: 5,
        variants: {
          create: [
            { name: 'Regular', price: 120, isDefault: true, isAvailable: true },
            { name: 'Large', price: 160, isDefault: false, isAvailable: true },
          ],
        },
        addonLinks: { create: [{ cafeAddonId: oatMilk.id }] },
      },
      include: { variants: true },
    });

    sandwich = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Paneer Sandwich',
        category: 'Snacks',
        basePrice: 150,
        dietType: 'VEG',
        requiresKitchen: true,
        taxPercentage: 5,
        variants: { create: [{ name: 'Regular', price: 150, isDefault: true }] },
      },
      include: { variants: true },
    });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('GET /api/public/t/:qrToken returns active menu with shared addons & handles multi-user session join', async () => {
    const publicRes = await request(app).get(`/api/public/t/${table.qrToken}`);
    assert.equal(publicRes.status, 200);
    assert.equal(publicRes.body.cafe.name, 'Cue & Brew');
    assert.equal(publicRes.body.menu.length, 2);
    const coffeeMenu = publicRes.body.menu.find((m) => m.id === coldCoffee.id);
    assert.equal(coffeeMenu.addons.length, 1);
    assert.equal(coffeeMenu.addons[0].id, oatMilk.id);
    assert.equal(publicRes.body.activeSession, null);

    // First guest opens session
    const firstJoin = await request(app)
      .post(`/api/public/t/${table.qrToken}/session`)
      .send({ name: 'Aarav', phone: '9876543210' });
    assert.equal(firstJoin.status, 201);
    assert.equal(firstJoin.body.joinedExisting, false);

    // Second guest joins the same OPEN session
    const secondJoin = await request(app)
      .post(`/api/public/t/${table.qrToken}/session`)
      .send({ name: 'Diya', phone: '9876543211' });
    assert.equal(secondJoin.status, 200);
    assert.equal(secondJoin.body.joinedExisting, true);
    assert.equal(secondJoin.body.session.id, firstJoin.body.session.id);
  });

  it('POST /api/orders snapshots tax/addons, guards autoAccept, and routes direct-serve vs kitchen items', async () => {
    const { body: join } = await request(app)
      .post(`/api/public/t/${table.qrToken}/session`)
      .send({ name: 'Aarav', phone: '9876543210' });

    // Customer cannot pass autoAccept: true
    const unauthWalkin = await request(app)
      .post('/api/orders')
      .send({
        sessionId: join.session.id,
        autoAccept: true,
        items: [{ menuItemId: coldCoffee.id, quantity: 1 }],
      });
    assert.equal(unauthWalkin.status, 403);

    // Customer places pending batch with variant + shared addon: (160 + 40) * 2 = 400 + 5% tax = 420
    const largeVariant = coldCoffee.variants.find((v) => v.name === 'Large');
    const custOrder = await request(app)
      .post('/api/orders')
      .send({
        sessionId: join.session.id,
        customerId: join.customer.id,
        items: [
          {
            menuItemId: coldCoffee.id,
            menuVariantId: largeVariant.id,
            quantity: 2,
            addonIds: [oatMilk.id],
          },
        ],
      });
    assert.equal(custOrder.status, 201);
    assert.equal(custOrder.body.status, 'PENDING_WAITER');
    assert.equal(custOrder.body.items[0].unitPrice, 160);
    assert.equal(custOrder.body.items[0].taxPercentage, 5);
    assert.equal(custOrder.body.items[0].addons[0].unitPrice, 40);
    assert.ok(
      emittedEvents.some((e) => e.room === `cafe_${cafe.id}_waiters` && e.event === 'order_created')
    );

    // Waiter places autoAccept walk-in with mixed direct-serve + kitchen item
    emittedEvents = [];
    const walkinOrder = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        sessionId: join.session.id,
        autoAccept: true,
        items: [
          { menuItemId: coldCoffee.id, quantity: 1 }, // Regular 120, requiresKitchen: false -> READY
          { menuItemId: sandwich.id, quantity: 1 }, // 150, requiresKitchen: true -> QUEUED
        ],
      });
    assert.equal(walkinOrder.status, 201);
    assert.equal(walkinOrder.body.status, 'ACCEPTED');

    const coffeeItem = walkinOrder.body.items.find((i) => i.menuItemId === coldCoffee.id);
    const sandwichItem = walkinOrder.body.items.find((i) => i.menuItemId === sandwich.id);
    assert.equal(coffeeItem.kdsStatus, 'READY');
    assert.equal(sandwichItem.kdsStatus, 'QUEUED');
    assert.ok(
      emittedEvents.some(
        (e) => e.room === `cafe_${cafe.id}_waiters` && e.event === 'direct_serve_ready'
      )
    );
    assert.ok(
      emittedEvents.some((e) => e.room === `cafe_${cafe.id}_kds` && e.event === 'kds_new_order')
    );

    // Check exclusive tax running bill: (400 + 120 + 150) = 670 subtotal, 5% tax = 33.50 (16.75 + 16.75)
    const sessionRes = await request(app).get(`/api/sessions/${join.session.id}`);
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.body.foodSubtotal, 670);
    assert.equal(sessionRes.body.foodTaxTotal, 33.5);
    assert.equal(sessionRes.body.cgstAmount, 16.75);
    assert.equal(sessionRes.body.sgstAmount, 16.75);
    assert.equal(sessionRes.body.runningFoodTotal, 703.5);
  });

  it('GET /api/sessions/:sessionId computes tax-inclusive CGST/SGST and allows open-session grace when cafe deactivated', async () => {
    await prisma.cafe.update({ where: { id: cafe.id }, data: { taxInclusive: true } });

    const { body: join } = await request(app)
      .post(`/api/public/t/${table.qrToken}/session`)
      .send({ name: 'Aarav', phone: '9876543210' });

    // 105 gross @ 5% inclusive => 100 subtotal + 5 tax (2.5 + 2.5)
    const inclusiveItem = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Iced Tea',
        category: 'Beverages',
        basePrice: 105,
        taxPercentage: 5,
      },
    });

    await request(app)
      .post('/api/orders')
      .send({
        sessionId: join.session.id,
        customerId: join.customer.id,
        items: [{ menuItemId: inclusiveItem.id, quantity: 1 }],
      });

    // Deactivate cafe mid-meal
    await prisma.cafe.update({ where: { id: cafe.id }, data: { isActive: false } });

    // New QR scan is blocked
    const qrBlocked = await request(app).get(`/api/public/t/${table.qrToken}`);
    assert.equal(qrBlocked.status, 403);
    assert.equal(qrBlocked.body.code, 'CAFE_INACTIVE');

    // Seated guest can still view session & running inclusive tax breakdown
    const sessionRes = await request(app).get(`/api/sessions/${join.session.id}`);
    assert.equal(sessionRes.status, 200);
    assert.equal(sessionRes.body.foodSubtotal, 100);
    assert.equal(sessionRes.body.foodTaxTotal, 5);
    assert.equal(sessionRes.body.cgstAmount, 2.5);
    assert.equal(sessionRes.body.sgstAmount, 2.5);
    assert.equal(sessionRes.body.runningFoodTotal, 105);
  });
});
