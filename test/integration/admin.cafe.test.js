const fs = require('fs');
const path = require('path');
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

describe('Owner Admin — Cafe Settings, Theme & Image Upload', () => {
  const app = createApp();
  const uploadedFiles = [];
  let cafeA;
  let owner;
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

    cafeA = await createCafeFixture({
      name: 'Cue & Brew',
      upiId: 'old@upi',
      primaryColor: '#D97706',
      themeMode: 'LIGHT',
    });

    owner = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Owner',
      phone: '9999999999',
      role: 'OWNER',
    });
    waiter = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Waiter',
      phone: '8888888888',
      role: 'WAITER',
    });
  });

  after(async () => {
    for (const filename of uploadedFiles) {
      const filePath = path.join(__dirname, '../../uploads', filename);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it('GET /api/admin/cafe enforces OWNER/SUPER_ADMIN role and returns cafe settings', async () => {
    const noAuth = await request(app).get('/api/admin/cafe');
    assert.equal(noAuth.status, 401);

    const waiterRes = await request(app).get('/api/admin/cafe').set(authHeader(waiter));
    assert.equal(waiterRes.status, 403);

    const okRes = await request(app).get('/api/admin/cafe').set(authHeader(owner));
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.id, cafeA.id);
    assert.equal(okRes.body.themeMode, 'LIGHT');
  });

  it('PUT /api/admin/cafe updates contact, backupUpiId, taxInclusive, CATEGORY_SPLIT, audits & emits socket event', async () => {
    const res = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({
        contactPhone: '9123456789',
        contactEmail: 'ops@cueandbrew.in',
        upiId: 'new@upi',
        backupUpiId: 'backup@upi',
        gstEnabled: true,
        gstPercentage: 5,
        taxInclusive: true,
        kdsMode: 'CATEGORY_SPLIT',
        staffCancelPin: '4321',
        primaryColor: '#0EA5E9',
        themeMode: 'DARK',
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.contactPhone, '9123456789');
    assert.equal(res.body.contactEmail, 'ops@cueandbrew.in');
    assert.equal(res.body.upiId, 'new@upi');
    assert.equal(res.body.backupUpiId, 'backup@upi');
    assert.equal(res.body.taxInclusive, true);
    assert.equal(res.body.kdsMode, 'CATEGORY_SPLIT');
    assert.equal(res.body.staffCancelPin, '4321');
    assert.equal(res.body.themeMode, 'DARK');
    assert.equal(emittedEvents.length, 1);
    assert.equal(emittedEvents[0].room, `cafe_${cafeA.id}`);
    assert.equal(emittedEvents[0].event, 'cafe_settings_updated');

    const audit = await prisma.auditLog.findFirst({
      where: { cafeId: cafeA.id, action: 'CAFE_SETTINGS_UPDATED' },
    });
    assert.ok(audit);
  });

  it('PUT /api/admin/cafe validates 4-digit PIN, enums, email, and gstPercentage', async () => {
    const badPin = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({ staffCancelPin: '12a' });
    assert.equal(badPin.status, 400);

    const badKds = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({ kdsMode: 'INVALID' });
    assert.equal(badKds.status, 400);

    const badTheme = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({ themeMode: 'SEPIA' });
    assert.equal(badTheme.status, 400);

    const badEmail = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({ contactEmail: 'not-an-email' });
    assert.equal(badEmail.status, 400);

    const badGst = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({ gstPercentage: -2 });
    assert.equal(badGst.status, 400);
  });

  it('POST /api/admin/upload saves PNG/JPEG locally, serves /uploads/*, and rejects unsupported types', async () => {
    const invalidType = await request(app)
      .post('/api/admin/upload')
      .set(authHeader(owner))
      .attach('image', Buffer.from('hello text'), {
        filename: 'notes.txt',
        contentType: 'text/plain',
      });
    assert.equal(invalidType.status, 400);
    assert.equal(invalidType.body.code, 'INVALID_FILE_TYPE');

    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d76360f8cf00000201010018dd8d280000000049454e44ae426082',
      'hex'
    );
    const uploadRes = await request(app)
      .post('/api/admin/upload')
      .set(authHeader(owner))
      .attach('image', pngBytes, { filename: 'logo.png', contentType: 'image/png' });

    assert.equal(uploadRes.status, 201);
    assert.ok(uploadRes.body.filename.endsWith('.png'));
    assert.equal(uploadRes.body.imageUrl, `/uploads/${uploadRes.body.filename}`);
    assert.ok(uploadRes.body.fullUrl.endsWith(uploadRes.body.imageUrl));
    uploadedFiles.push(uploadRes.body.filename);

    const staticRes = await request(app).get(uploadRes.body.imageUrl);
    assert.equal(staticRes.status, 200);
  });

  it('enforces MANAGER RBAC boundaries across cafe settings, menu toggles, and floor staff creation', async () => {
    const manager = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Floor Manager',
      phone: '6666666666',
      role: 'MANAGER',
    });

    const getCafe = await request(app).get('/api/admin/cafe').set(authHeader(manager));
    assert.equal(getCafe.status, 200);
    assert.equal(getCafe.body.id, cafeA.id);

    const putCafeForbidden = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(manager))
      .send({ staffCancelPin: '9999', upiId: 'hijack@upi' });
    assert.equal(putCafeForbidden.status, 403);

    const createWaiter = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(manager))
      .send({ name: 'New Waiter', phone: '8111111111', password: 'password123', role: 'WAITER' });
    assert.equal(createWaiter.status, 201);
    assert.equal(createWaiter.body.role, 'WAITER');

    const createManagerForbidden = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(manager))
      .send({ name: 'Rogue Manager', phone: '6111111111', password: 'password123', role: 'MANAGER' });
    assert.equal(createManagerForbidden.status, 403);

    const listStaff = await request(app).get('/api/auth/staff').set(authHeader(manager));
    assert.equal(listStaff.status, 200);
    assert.ok(listStaff.body.some((s) => s.phone === '8111111111'));

    // Manager can toggle menu items, variants, and add-ons active/out-of-stock
    const addon = await prisma.cafeAddon.create({
      data: { cafeId: cafeA.id, name: 'Oat Milk', price: 40 },
    });
    const item = await prisma.menuItem.create({
      data: {
        cafeId: cafeA.id,
        name: 'Latte',
        category: 'Beverages',
        dietType: 'VEG',
        basePrice: 150,
        variants: { create: [{ name: 'Regular', price: 150, isDefault: true }] },
      },
      include: { variants: true },
    });

    const toggleItemRes = await request(app)
      .patch(`/api/admin/menu/${item.id}/toggle`)
      .set(authHeader(manager))
      .send({ isAvailable: false });
    assert.equal(toggleItemRes.status, 200);
    assert.equal(toggleItemRes.body.isAvailable, false);

    const toggleVariantRes = await request(app)
      .patch(`/api/admin/menu/variants/${item.variants[0].id}/toggle`)
      .set(authHeader(manager))
      .send({ isAvailable: false });
    assert.equal(toggleVariantRes.status, 200);
    assert.equal(toggleVariantRes.body.isAvailable, false);

    const toggleAddonRes = await request(app)
      .patch(`/api/admin/addons/${addon.id}/toggle`)
      .set(authHeader(manager))
      .send({ isAvailable: false });
    assert.equal(toggleAddonRes.status, 200);
    assert.equal(toggleAddonRes.body.isAvailable, false);
  });
});
