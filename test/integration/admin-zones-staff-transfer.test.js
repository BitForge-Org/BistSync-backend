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

describe('Task 7A — Zones, Add-on Categories, Staff Edit, Table Transfer & Staff Activity', () => {
  const app = createApp();
  let cafe;
  let superAdmin;
  let owner;
  let manager;
  let waiter;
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
      name: 'Super Admin',
      phone: '9000000000',
      role: 'SUPER_ADMIN',
    });

    cafe = await createCafeFixture({ name: '7A Cafe', staffCancelPin: '1234' });
    owner = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Owner',
      phone: '9999999999',
      role: 'OWNER',
    });
    manager = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Manager',
      phone: '6666666666',
      role: 'MANAGER',
    });
    waiter = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Waiter Sam',
      phone: '8888888888',
      role: 'WAITER',
      password: 'secret123',
    });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('manages dynamic CafeZones and links Table.zoneId with synced zone name', async () => {
    const createdZone = await request(app)
      .post('/api/admin/zones')
      .set(authHeader(manager))
      .send({ name: 'Rooftop Patio', description: 'Open sky', sortOrder: 1 });
    assert.equal(createdZone.status, 201);
    assert.equal(createdZone.body.name, 'Rooftop Patio');

    const table = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(manager))
      .send({ tableCode: 'R01', zoneId: createdZone.body.id, seatingCapacity: 6 });
    assert.equal(table.status, 201);
    assert.equal(table.body.zoneId, createdZone.body.id);
    assert.equal(table.body.zone, 'Rooftop Patio');

    const renamedZone = await request(app)
      .put(`/api/admin/zones/${createdZone.body.id}`)
      .set(authHeader(manager))
      .send({ name: 'Sky Deck' });
    assert.equal(renamedZone.status, 200);
    assert.equal(renamedZone.body.name, 'Sky Deck');

    const zonesRes = await request(app).get('/api/admin/zones').set(authHeader(manager));
    assert.equal(zonesRes.status, 200);
    assert.equal(zonesRes.body[0]._count.tables, 1);

    const tablesRes = await request(app).get('/api/admin/tables').set(authHeader(manager));
    assert.equal(tablesRes.body[0].zone, 'Sky Deck');
  });

  it('supports platform template & cafe-specific Add-on Categories linked to CafeAddon', async () => {
    const templateRes = await request(app)
      .post('/api/super-admin/addon-categories')
      .set(authHeader(superAdmin))
      .send({ name: 'Dairy & Milk', sortOrder: 1 });
    assert.equal(templateRes.status, 201);

    const dupTemplate = await request(app)
      .post('/api/super-admin/addon-categories')
      .set(authHeader(superAdmin))
      .send({ name: 'Dairy & Milk' });
    assert.equal(dupTemplate.status, 409);

    const cafeCatRes = await request(app)
      .post('/api/admin/addon-categories')
      .set(authHeader(manager))
      .send({ name: 'Artisan Syrups', sortOrder: 2 });
    assert.equal(cafeCatRes.status, 201);

    const forbidTemplateEdit = await request(app)
      .put(`/api/admin/addon-categories/${templateRes.body.id}`)
      .set(authHeader(owner))
      .send({ name: 'Hacked Template' });
    assert.equal(forbidTemplateEdit.status, 403);

    const catsList = await request(app)
      .get('/api/admin/addon-categories')
      .set(authHeader(manager));
    assert.equal(catsList.status, 200);
    assert.equal(catsList.body.length, 2);

    const addonRes = await request(app)
      .post('/api/admin/addons')
      .set(authHeader(owner))
      .send({ name: 'Hazelnut Syrup', categoryId: cafeCatRes.body.id, price: 45 });
    assert.equal(addonRes.status, 201);
    assert.equal(addonRes.body.category, 'Artisan Syrups');
    assert.equal(addonRes.body.categoryId, cafeCatRes.body.id);

    const renameCat = await request(app)
      .put(`/api/admin/addon-categories/${cafeCatRes.body.id}`)
      .set(authHeader(manager))
      .send({ name: 'Premium Syrups' });
    assert.equal(renameCat.status, 200);

    const addonsAfter = await request(app).get('/api/admin/addons').set(authHeader(manager));
    assert.equal(addonsAfter.body[0].category, 'Premium Syrups');
  });

  it('allows OWNER to edit staff via PUT /api/auth/staff/:id and revokes refresh tokens when deactivated', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ phone: '8888888888', password: 'secret123' });
    assert.equal(loginRes.status, 200);

    const managerForbidden = await request(app)
      .put(`/api/auth/staff/${waiter.id}`)
      .set(authHeader(manager))
      .send({ name: 'Unauthorized Edit' });
    assert.equal(managerForbidden.status, 403);

    const updated = await request(app)
      .put(`/api/auth/staff/${waiter.id}`)
      .set(authHeader(owner))
      .send({ name: 'Sam Senior', role: 'MANAGER', isActive: false, password: 'newpass123' });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, 'Sam Senior');
    assert.equal(updated.body.role, 'MANAGER');
    assert.equal(updated.body.isActive, false);

    // Refresh token must be revoked immediately
    const refreshAfterDeactivate = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: loginRes.body.refreshToken });
    assert.equal(refreshAfterDeactivate.status, 401);

    const audit = await prisma.auditLog.findFirst({
      where: { cafeId: cafe.id, action: 'STAFF_UPDATED', entityId: waiter.id },
    });
    assert.ok(audit);
  });

  it('transfers an OPEN session between tables and aggregates staff activity metrics', async () => {
    const t1 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', zone: 'Main Floor' },
    });
    const t2 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T02', zone: 'Garden' },
    });
    const t3 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T03', zone: 'Garden' },
    });

    const s1 = await request(app)
      .post(`/api/public/t/${t1.qrToken}/session`)
      .send({ name: 'Guest 1', phone: '9111111111' });
    await request(app)
      .post(`/api/public/t/${t3.qrToken}/session`)
      .send({ name: 'Guest 3', phone: '9333333333' });

    // Reject transfer to occupied table T03
    const occupiedTransfer = await request(app)
      .post('/api/tables/transfer')
      .set(authHeader(waiter))
      .send({ fromTableId: t1.id, toTableId: t3.id });
    assert.equal(occupiedTransfer.status, 409);

    // Transfer T01 -> empty T02
    const transferRes = await request(app)
      .post('/api/tables/transfer')
      .set(authHeader(waiter))
      .send({ fromTableId: t1.id, toTableId: t2.id });
    assert.equal(transferRes.status, 200);
    assert.equal(transferRes.body.session.tableId, t2.id);
    assert.ok(emittedEvents.some((e) => e.event === 'floor_updated' && e.payload.type === 'TABLE_TRANSFER'));
    assert.ok(emittedEvents.some((e) => e.room === `session_${s1.body.session.id}`));

    // Place order, accept, serve 1 item, PIN-cancel 1 item -> check staff-activity
    const coffee = await prisma.menuItem.create({
      data: { cafeId: cafe.id, name: 'Coffee', category: 'Drinks', basePrice: 100, requiresKitchen: false },
    });
    const tea = await prisma.menuItem.create({
      data: { cafeId: cafe.id, name: 'Tea', category: 'Drinks', basePrice: 80, requiresKitchen: false },
    });

    const order = await request(app).post('/api/orders').send({
      sessionId: s1.body.session.id,
      orderedByCustomerId: s1.body.customer.id,
      items: [
        { menuItemId: coffee.id, quantity: 1 },
        { menuItemId: tea.id, quantity: 1 },
      ],
    });
    await request(app).patch(`/api/orders/${order.body.id}/accept`).set(authHeader(waiter));
    await request(app).patch(`/api/order-items/${order.body.items[0].id}/serve`).set(authHeader(waiter));
    await request(app)
      .patch(`/api/order-items/${order.body.items[1].id}/cancel`)
      .set(authHeader(manager))
      .send({ pin: '1234', cancelReason: 'Guest changed mind' });

    const activityRes = await request(app)
      .get('/api/admin/staff-activity')
      .set(authHeader(owner));
    assert.equal(activityRes.status, 200);

    const waiterRow = activityRes.body.find((r) => r.id === waiter.id);
    const managerRow = activityRes.body.find((r) => r.id === manager.id);
    assert.equal(waiterRow.ordersAccepted, 1);
    assert.equal(waiterRow.itemsServed, 1);
    assert.equal(managerRow.pinCancellations, 1);
  });
});
