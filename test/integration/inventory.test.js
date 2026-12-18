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

describe('Inventory — Recipes, Auto Stock Deduction, Auto Out-of-Stock & Restock', () => {
  const app = createApp();
  let cafe;
  let owner;
  let manager;
  let waiter;
  let table;
  let coldCoffee;
  let paneerBurger;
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

    cafe = await createCafeFixture({ name: 'Inventory Cafe' });
    owner = await createStaffFixture({ cafeId: cafe.id, role: 'OWNER', phone: '9999990001' });
    manager = await createStaffFixture({ cafeId: cafe.id, role: 'MANAGER', phone: '6666660001' });
    waiter = await createStaffFixture({ cafeId: cafe.id, role: 'WAITER', phone: '8888880001' });

    table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR' },
    });

    coldCoffee = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Classic Cold Coffee',
        category: 'Beverages',
        dietType: 'VEG',
        basePrice: 180,
        requiresKitchen: false,
      },
    });

    paneerBurger = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Paneer Burger',
        category: 'Burgers',
        dietType: 'VEG',
        basePrice: 200,
        requiresKitchen: true,
        variants: {
          create: [
            { name: 'Regular', price: 200, isDefault: true },
            { name: 'Double Cheese', price: 260, isDefault: false },
          ],
        },
      },
      include: { variants: true },
    });
  });

  it('enforces OWNER/MANAGER RBAC, manages raw materials, maps recipes, deducts on order accept, auto-disables on zero stock & re-enables on restock', async () => {
    // 1. Waiter blocked (403)
    const waiterBlocked = await request(app)
      .get('/api/inventory')
      .set(authHeader(waiter));
    assert.equal(waiterBlocked.status, 403);

    // 2. Create Coffee Beans (40g stock, threshold 25g, cost ₹2/g) & Burger Buns (4 pcs)
    const createBeans = await request(app)
      .post('/api/inventory')
      .set(authHeader(manager))
      .send({
        name: 'Arabica Coffee Beans',
        category: 'Dry Store',
        unit: 'GRAM',
        currentStock: 40,
        lowStockThreshold: 25,
        costPerUnit: 2,
        autoDisableMenu: true,
      });
    assert.equal(createBeans.status, 201);
    const beansId = createBeans.body.id;

    const createBuns = await request(app)
      .post('/api/inventory')
      .set(authHeader(owner))
      .send({
        name: 'Brioche Burger Buns',
        category: 'Bakery',
        unit: 'PCS',
        currentStock: 4,
        lowStockThreshold: 2,
        costPerUnit: 15,
        autoDisableMenu: true,
      });
    assert.equal(createBuns.status, 201);
    const bunsId = createBuns.body.id;

    // 3. Map Cold Coffee recipe (20g beans per glass -> 2 servings possible, ₹40 cost on ₹180 price)
    const saveRecipe = await request(app)
      .put(`/api/admin/menu/${coldCoffee.id}/recipe`)
      .set(authHeader(manager))
      .send({
        ingredients: [{ inventoryItemId: beansId, quantityUsed: 20 }],
      });
    assert.equal(saveRecipe.status, 200);
    assert.equal(saveRecipe.body.maxServingsPossible, 2);
    assert.equal(saveRecipe.body.unitFoodCost, 40);

    // Map variant-specific recipe on Paneer Burger (Regular = 1 bun, Double = 2 buns)
    const regVar = paneerBurger.variants.find((v) => v.name === 'Regular');
    const dblVar = paneerBurger.variants.find((v) => v.name === 'Double Cheese');
    await request(app)
      .put(`/api/admin/menu/${paneerBurger.id}/recipe`)
      .set(authHeader(owner))
      .send({
        ingredients: [
          { inventoryItemId: bunsId, menuVariantId: regVar.id, quantityUsed: 1 },
          { inventoryItemId: bunsId, menuVariantId: dblVar.id, quantityUsed: 2 },
        ],
      });

    // Check GET /api/admin/menu exposes maxServingsPossible & foodCostMarginPercent
    const adminMenuRes = await request(app).get('/api/admin/menu').set(authHeader(manager));
    const coffeeFromMenu = adminMenuRes.body.find((m) => m.id === coldCoffee.id);
    assert.equal(coffeeFromMenu.maxServingsPossible, 2);
    assert.equal(coffeeFromMenu.ingredientCount, 1);

    const recipeRes = await request(app)
      .get(`/api/admin/menu/${coldCoffee.id}/recipe`)
      .set(authHeader(manager));
    assert.equal(recipeRes.status, 200);
    assert.equal(recipeRes.body.unitFoodCost, 40); // 20g * ₹2.00
    assert.equal(recipeRes.body.foodCostMarginPercent, 77.78); // ((180 - 40) / 180) * 100

    // 4. Customer places QR order for 1x Cold Coffee (PENDING_WAITER -> stock NOT deducted yet)
    const joinRes = await request(app)
      .post(`/api/public/t/${table.qrToken}/session`)
      .send({ name: 'Riya', phone: '9111222333' });
    const sessionId = joinRes.body.session.id;

    const qrOrder = await request(app)
      .post('/api/orders')
      .send({
        sessionId,
        orderedByCustomerId: joinRes.body.customer.id,
        items: [{ menuItemId: coldCoffee.id, quantity: 1 }],
      });
    assert.equal(qrOrder.status, 201);
    const beansBeforeAccept = await prisma.inventoryItem.findUnique({ where: { id: beansId } });
    assert.equal(beansBeforeAccept.currentStock, 40);

    // 5. Waiter accepts order -> deducts 20g -> 20g left (<= 25g threshold -> emits low_stock_alert, item STILL available for 1 more glass)
    emittedEvents = [];
    const accept1 = await request(app)
      .patch(`/api/orders/${qrOrder.body.id}/accept`)
      .set(authHeader(waiter));
    assert.equal(accept1.status, 200);

    const beansAfter1 = await prisma.inventoryItem.findUnique({ where: { id: beansId } });
    assert.equal(beansAfter1.currentStock, 20);
    assert.ok(
      emittedEvents.some(
        (e) =>
          e.room === `cafe_${cafe.id}_counter` &&
          e.event === 'low_stock_alert' &&
          e.payload.inventoryItemId === beansId
      )
    );
    const coffeeAfter1 = await prisma.menuItem.findUnique({ where: { id: coldCoffee.id } });
    assert.equal(coffeeAfter1.isAvailable, true);

    // 6. Staff places 2nd order (1x Cold Coffee + 2x Double Burger = 20g beans + 4 buns -> both drop to 0!)
    emittedEvents = [];
    const staffOrder2 = await request(app)
      .post('/api/orders')
      .set(authHeader(manager))
      .send({
        sessionId,
        autoAccept: true,
        items: [
          { menuItemId: coldCoffee.id, quantity: 1 },
          { menuItemId: paneerBurger.id, menuVariantId: dblVar.id, quantity: 2 },
        ],
      });
    assert.equal(staffOrder2.status, 201);

    const beansAfter2 = await prisma.inventoryItem.findUnique({ where: { id: beansId } });
    const bunsAfter2 = await prisma.inventoryItem.findUnique({ where: { id: bunsId } });
    assert.equal(beansAfter2.currentStock, 0);
    assert.equal(bunsAfter2.currentStock, 0);

    // Cold Coffee AND Paneer Burger auto-disabled + menu_updated emitted + audit logged!
    const coffeeAfter2 = await prisma.menuItem.findUnique({ where: { id: coldCoffee.id } });
    const burgerAfter2 = await prisma.menuItem.findUnique({ where: { id: paneerBurger.id } });
    assert.equal(coffeeAfter2.isAvailable, false);
    assert.equal(coffeeAfter2.autoDisabledByInventory, true);
    assert.equal(burgerAfter2.isAvailable, false);
    assert.ok(emittedEvents.some((e) => e.event === 'menu_updated'));

    const autoAudit = await prisma.auditLog.findFirst({
      where: { cafeId: cafe.id, action: 'INVENTORY_AUTO_OUT_OF_STOCK', entityId: coldCoffee.id },
    });
    assert.ok(autoAudit);

    // 7. Restock Arabica Coffee Beans (+100g PURCHASE) -> Cold Coffee automatically re-enables!
    emittedEvents = [];
    const restockRes = await request(app)
      .post(`/api/inventory/${beansId}/adjust`)
      .set(authHeader(manager))
      .send({
        type: 'PURCHASE',
        quantity: 100,
        unitCost: 2.1,
        notes: 'Fresh vendor bag',
      });
    assert.equal(restockRes.status, 200);
    assert.equal(restockRes.body.item.currentStock, 100);
    assert.equal(restockRes.body.menuUpdated, true);
    assert.ok(emittedEvents.some((e) => e.event === 'menu_updated'));

    const coffeeRestocked = await prisma.menuItem.findUnique({ where: { id: coldCoffee.id } });
    assert.equal(coffeeRestocked.isAvailable, true);
    assert.equal(coffeeRestocked.autoDisabledByInventory, false);

    // 8. Enforce mandatory notes for WASTAGE, then record WASTAGE (10g spilled) & check transactions + ₹ loss summary
    const badWaste = await request(app)
      .post(`/api/inventory/${beansId}/adjust`)
      .set(authHeader(manager))
      .send({ type: 'WASTAGE', quantity: 5, notes: '' });
    assert.equal(badWaste.status, 400);

    const wasteRes = await request(app)
      .post(`/api/inventory/${beansId}/adjust`)
      .set(authHeader(manager))
      .send({ type: 'WASTAGE', quantity: 10, notes: 'Spilled hopper' });
    assert.equal(wasteRes.status, 200);
    assert.equal(wasteRes.body.item.currentStock, 90);

    const txRes = await request(app)
      .get(`/api/inventory/transactions?inventoryItemId=${beansId}`)
      .set(authHeader(owner));
    assert.equal(txRes.status, 200);
    assert.ok(txRes.body.transactions.some((t) => t.type === 'ORDER_DEDUCTION'));
    assert.ok(txRes.body.transactions.some((t) => t.type === 'PURCHASE'));
    assert.ok(txRes.body.transactions.some((t) => t.type === 'WASTAGE'));
    assert.equal(txRes.body.summary.wastageCount, 1);
    assert.equal(txRes.body.summary.totalWastageLoss, 21); // 10g * ₹2.10/g

    const invList = await request(app).get('/api/inventory').set(authHeader(manager));
    assert.equal(invList.status, 200);
    assert.equal(invList.body.summary.totalItems, 2);
    assert.equal(invList.body.summary.outOfStockCount, 1); // Buns still 0
  });
});
