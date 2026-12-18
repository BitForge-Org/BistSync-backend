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

describe('Owner Admin — Tables & QR Generation', () => {
  const app = createApp();
  let cafeA;
  let cafeB;
  let ownerA;
  let ownerB;

  beforeEach(async () => {
    await resetTestDb();
    cafeA = await createCafeFixture({ name: 'Cafe A' });
    cafeB = await createCafeFixture({ name: 'Cafe B' });
    ownerA = await createStaffFixture({ cafeId: cafeA.id, name: 'Owner A', phone: '9999999999', role: 'OWNER' });
    ownerB = await createStaffFixture({ cafeId: cafeB.id, name: 'Owner B', phone: '9888888888', role: 'OWNER' });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('POST /api/admin/tables creates REGULAR and POOL tables with qrUrl + qrDataUrl and validates rate/duplicates', async () => {
    const invalidPool = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerA))
      .send({ tableCode: 'Pool001', type: 'POOL', hourlyRate: 0 });
    assert.equal(invalidPool.status, 400);

    const regular = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerA))
      .send({ tableCode: 'T01', type: 'REGULAR', hourlyRate: 500 });
    assert.equal(regular.status, 201);
    assert.equal(regular.body.hourlyRate, 0);
    assert.match(regular.body.qrUrl, new RegExp(`/t/${regular.body.qrToken}$`));
    assert.ok(regular.body.qrDataUrl.startsWith('data:image/png;base64,'));

    const dup = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerA))
      .send({ tableCode: 'T01' });
    assert.equal(dup.status, 409);

    const otherCafeSameCode = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerB))
      .send({ tableCode: 'T01' });
    assert.equal(otherCafeSameCode.status, 201);
  });

  it('GET /api/admin/tables returns cafe-isolated tables with qrUrl and qrDataUrl', async () => {
    await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerA))
      .send({ tableCode: 'Pool001', type: 'POOL', hourlyRate: 240 });

    await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerB))
      .send({ tableCode: 'T99' });

    const listA = await request(app).get('/api/admin/tables').set(authHeader(ownerA));
    assert.equal(listA.status, 200);
    assert.equal(listA.body.length, 1);
    assert.equal(listA.body[0].tableCode, 'Pool001');
    assert.ok(listA.body[0].qrUrl.includes(listA.body[0].qrToken));
    assert.ok(listA.body[0].qrDataUrl.startsWith('data:image/png;base64,'));
  });

  it('PUT /api/admin/tables/:id and POST /regenerate-qr update table and rotate token safely', async () => {
    const created = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(ownerA))
      .send({ tableCode: 'Pool001', type: 'POOL', hourlyRate: 200 });
    const tableId = created.body.id;
    const initialToken = created.body.qrToken;

    const crossPut = await request(app)
      .put(`/api/admin/tables/${tableId}`)
      .set(authHeader(ownerB))
      .send({ hourlyRate: 300 });
    assert.equal(crossPut.status, 404);

    const updated = await request(app)
      .put(`/api/admin/tables/${tableId}`)
      .set(authHeader(ownerA))
      .send({ hourlyRate: 250, isActive: false });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.hourlyRate, 250);
    assert.equal(updated.body.isActive, false);
    assert.ok(updated.body.qrDataUrl.startsWith('data:image/png;base64,'));

    const regen = await request(app)
      .post(`/api/admin/tables/${tableId}/regenerate-qr`)
      .set(authHeader(ownerA));
    assert.equal(regen.status, 200);
    assert.notEqual(regen.body.qrToken, initialToken);
    assert.match(regen.body.qrUrl, new RegExp(`/t/${regen.body.qrToken}$`));
    assert.ok(regen.body.qrDataUrl.startsWith('data:image/png;base64,'));
  });

  it('supports table zone, seatingCapacity, mergedChildTables, and MANAGER table access', async () => {
    const managerA = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Manager A',
      phone: '6666666666',
      role: 'MANAGER',
    });

    const badCap = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(managerA))
      .send({ tableCode: 'G01', zone: 'Garden', seatingCapacity: 0 });
    assert.equal(badCap.status, 400);

    const gardenTable = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(managerA))
      .send({ tableCode: 'G01', type: 'REGULAR', zone: 'Garden', seatingCapacity: 6 });
    assert.equal(gardenTable.status, 201);
    assert.equal(gardenTable.body.zone, 'Garden');
    assert.equal(gardenTable.body.seatingCapacity, 6);
    assert.ok(Array.isArray(gardenTable.body.mergedChildTables));

    const updatedGarden = await request(app)
      .put(`/api/admin/tables/${gardenTable.body.id}`)
      .set(authHeader(managerA))
      .send({ zone: 'Club Lounge', seatingCapacity: 8 });
    assert.equal(updatedGarden.status, 200);
    assert.equal(updatedGarden.body.zone, 'Club Lounge');
    assert.equal(updatedGarden.body.seatingCapacity, 8);

    const listA = await request(app).get('/api/admin/tables').set(authHeader(managerA));
    assert.equal(listA.status, 200);
    assert.equal(listA.body[0].zone, 'Club Lounge');
    assert.ok(Array.isArray(listA.body[0].mergedChildTables));
  });
});
