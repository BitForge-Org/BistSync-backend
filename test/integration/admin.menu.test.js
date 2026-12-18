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

describe('Owner Admin — Menu, Variants & Shared Cafe Add-on Library', () => {
  const app = createApp();
  let cafeA;
  let cafeB;
  let ownerA;
  let ownerB;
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

    cafeA = await createCafeFixture({ name: 'Cafe A' });
    cafeB = await createCafeFixture({ name: 'Cafe B' });
    ownerA = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Owner A',
      phone: '9999999999',
      role: 'OWNER',
    });
    ownerB = await createStaffFixture({
      cafeId: cafeB.id,
      name: 'Owner B',
      phone: '9888888888',
      role: 'OWNER',
    });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('POST /api/admin/addons & /api/admin/menu link shared CafeAddons across multiple items and toggle globally', async () => {
    const oatMilk = await request(app)
      .post('/api/admin/addons')
      .set(authHeader(ownerA))
      .send({ name: 'Oat Milk', category: 'DAIRY', price: 40 });
    assert.equal(oatMilk.status, 201);
    assert.equal(oatMilk.body.category, 'DAIRY');

    const cafeBAddon = await request(app)
      .post('/api/admin/addons')
      .set(authHeader(ownerB))
      .send({ name: 'Soy Milk', category: 'DAIRY', price: 35 });
    assert.equal(cafeBAddon.status, 201);

    // Reject cross-tenant addonIds
    const badAddonLink = await request(app)
      .post('/api/admin/menu')
      .set(authHeader(ownerA))
      .send({
        name: 'Coffee',
        category: 'Beverages',
        basePrice: 120,
        addonIds: [cafeBAddon.body.id],
      });
    assert.equal(badAddonLink.status, 400);
    assert.equal(badAddonLink.body.code, 'INVALID_ADDON_IDS');

    // Create two drinks sharing Oat Milk
    const drink1 = await request(app)
      .post('/api/admin/menu')
      .set(authHeader(ownerA))
      .send({
        name: 'Cold Coffee',
        category: 'Beverages',
        imageUrl: '/uploads/cold-coffee.png',
        dietType: 'VEG',
        requiresKitchen: false,
        taxPercentage: 5,
        variants: [
          { name: 'Regular', price: 120, isDefault: true },
          { name: 'Large', price: 160, isDefault: false },
        ],
        addonIds: [oatMilk.body.id],
      });
    assert.equal(drink1.status, 201);
    assert.equal(drink1.body.requiresKitchen, false);
    assert.equal(drink1.body.taxPercentage, 5);
    assert.equal(drink1.body.imageUrl, '/uploads/cold-coffee.png');
    assert.equal(drink1.body.addons.length, 1);
    assert.equal(drink1.body.addons[0].id, oatMilk.body.id);

    const drink2 = await request(app)
      .post('/api/admin/menu')
      .set(authHeader(ownerA))
      .send({
        name: 'Hot Latte',
        category: 'Beverages',
        imageUrl: 'https://cdn.example.com/latte.jpg',
        basePrice: 140,
        requiresKitchen: true,
        taxPercentage: 5,
        addonIds: [oatMilk.body.id],
      });
    assert.equal(drink2.status, 201);

    // Toggle Oat Milk out of stock once -> both drinks reflect isAvailable: false
    const toggleRes = await request(app)
      .patch(`/api/admin/addons/${oatMilk.body.id}/toggle`)
      .set(authHeader(ownerA))
      .send({ isAvailable: false });
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.body.isAvailable, false);

    const menuList = await request(app).get('/api/admin/menu').set(authHeader(ownerA));
    assert.equal(menuList.status, 200);
    assert.equal(menuList.body.length, 2);
    assert.ok(menuList.body.every((item) => item.addons[0].isAvailable === false));
    assert.ok(emittedEvents.some((e) => e.room === `cafe_${cafeA.id}` && e.event === 'menu_updated'));
  });

  it('GET /api/admin/addons and /api/admin/menu isolate records by cafe and support PUT /addons/:addonId', async () => {
    const addonA = await request(app)
      .post('/api/admin/addons')
      .set(authHeader(ownerA))
      .send({ name: 'Extra Cheese', category: 'TOPPINGS', price: 30 });

    await request(app)
      .post('/api/admin/addons')
      .set(authHeader(ownerB))
      .send({ name: 'Truffle Oil', category: 'SAUCES', price: 80 });

    const listAddonsA = await request(app).get('/api/admin/addons').set(authHeader(ownerA));
    assert.equal(listAddonsA.status, 200);
    assert.equal(listAddonsA.body.length, 1);
    assert.equal(listAddonsA.body[0].name, 'Extra Cheese');

    const crossUpdate = await request(app)
      .put(`/api/admin/addons/${addonA.body.id}`)
      .set(authHeader(ownerB))
      .send({ price: 99 });
    assert.equal(crossUpdate.status, 404);

    const updatedAddon = await request(app)
      .put(`/api/admin/addons/${addonA.body.id}`)
      .set(authHeader(ownerA))
      .send({ price: 35 });
    assert.equal(updatedAddon.status, 200);
    assert.equal(updatedAddon.body.price, 35);
  });

  it('PUT /api/admin/menu/:id preserves variant IDs, updates addonIds, and enforces cafe isolation', async () => {
    const cheese = await request(app)
      .post('/api/admin/addons')
      .set(authHeader(ownerA))
      .send({ name: 'Extra Cheese', category: 'TOPPINGS', price: 30 });

    const mayo = await request(app)
      .post('/api/admin/addons')
      .set(authHeader(ownerA))
      .send({ name: 'Garlic Mayo', category: 'SAUCES', price: 20 });

    const created = await request(app)
      .post('/api/admin/menu')
      .set(authHeader(ownerA))
      .send({
        name: 'Sandwich',
        category: 'Snacks',
        basePrice: 150,
        variants: [
          { name: 'Half', price: 90, isDefault: false },
          { name: 'Full', price: 150, isDefault: true },
        ],
        addonIds: [cheese.body.id],
      });

    const halfVariant = created.body.variants.find((v) => v.name === 'Half');

    const crossTenant = await request(app)
      .put(`/api/admin/menu/${created.body.id}`)
      .set(authHeader(ownerB))
      .send({ name: 'Hacked' });
    assert.equal(crossTenant.status, 404);

    const updated = await request(app)
      .put(`/api/admin/menu/${created.body.id}`)
      .set(authHeader(ownerA))
      .send({
        name: 'Grilled Sandwich',
        requiresKitchen: true,
        taxPercentage: 5,
        variants: [
          { id: halfVariant.id, name: 'Half', price: 95, isDefault: true },
          { name: 'Jumbo', price: 210, isDefault: false },
        ],
        addonIds: [mayo.body.id],
      });

    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, 'Grilled Sandwich');
    assert.equal(updated.body.variants.length, 2);
    const preservedHalf = updated.body.variants.find((v) => v.id === halfVariant.id);
    assert.ok(preservedHalf);
    assert.equal(preservedHalf.price, 95);
    assert.equal(preservedHalf.isDefault, true);
    assert.equal(updated.body.addons.length, 1);
    assert.equal(updated.body.addons[0].id, mayo.body.id);
  });

  it('PATCH toggle endpoints update item and variant availability within cafe scope', async () => {
    const created = await request(app)
      .post('/api/admin/menu')
      .set(authHeader(ownerA))
      .send({
        name: 'Fries',
        category: 'Snacks',
        basePrice: 110,
        variants: [{ name: 'Regular', price: 110, isDefault: true }],
      });

    const itemId = created.body.id;
    const variantId = created.body.variants[0].id;

    const toggleItem = await request(app)
      .patch(`/api/admin/menu/${itemId}/toggle`)
      .set(authHeader(ownerA))
      .send({});
    assert.equal(toggleItem.status, 200);
    assert.equal(toggleItem.body.isAvailable, false);

    const toggleVariant = await request(app)
      .patch(`/api/admin/menu/variants/${variantId}/toggle`)
      .set(authHeader(ownerA))
      .send({});
    assert.equal(toggleVariant.status, 200);
    assert.equal(toggleVariant.body.isAvailable, false);

    const crossTenantToggle = await request(app)
      .patch(`/api/admin/menu/variants/${variantId}/toggle`)
      .set(authHeader(ownerB))
      .send({});
    assert.equal(crossTenantToggle.status, 404);
  });
});
