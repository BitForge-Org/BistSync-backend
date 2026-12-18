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

describe('Auth Login', () => {
  const app = createApp();
  let activeCafe;

  beforeEach(async () => {
    await resetTestDb();
    activeCafe = await createCafeFixture({ name: 'Test Cafe', upiId: 'test@upi' });
    await createStaffFixture({
      cafeId: activeCafe.id,
      name: 'Owner User',
      phone: '9999999999',
      role: 'OWNER',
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

  it('POST /api/auth/login returns accessToken, refreshToken, httpOnly cookie, and USER_LOGIN audit', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });

    assert.equal(res.status, 200);
    assert.ok(typeof res.body.accessToken === 'string' && res.body.accessToken.length > 0);
    assert.ok(typeof res.body.refreshToken === 'string' && res.body.refreshToken.length > 0);
    assert.equal(res.body.token, res.body.accessToken);
    assert.equal(res.body.user.phone, '9999999999');
    assert.equal(res.body.user.role, 'OWNER');
    assert.equal(res.body.user.passwordHash, undefined);
    assert.equal(res.body.cafe.id, activeCafe.id);

    const setCookie = res.headers['set-cookie']?.[0] || '';
    assert.match(setCookie, /refresh_token=/);
    assert.match(setCookie, /HttpOnly/i);

    const audits = await prisma.auditLog.findMany({ where: { action: 'USER_LOGIN' } });
    assert.equal(audits.length, 1);
  });

  it('POST /api/auth/login returns 400 when phone or password is missing', async () => {
    const res = await request(app).post('/api/auth/login').send({ phone: '9999999999' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'VALIDATION_ERROR');
  });

  it('POST /api/auth/login returns 401 for wrong password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'wrong' });
    assert.equal(res.status, 401);
  });

  it('POST /api/auth/login returns 401 when user is inactive', async () => {
    await prisma.user.update({
      where: { phone: '9999999999' },
      data: { isActive: false },
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    assert.equal(res.status, 401);
  });

  it('POST /api/auth/login returns 403 CAFE_INACTIVE when user belongs to an inactive cafe', async () => {
    await prisma.cafe.update({
      where: { id: activeCafe.id },
      data: { isActive: false },
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'CAFE_INACTIVE');
  });
});

describe('Refresh Token Rotation, Reuse Detection & Logout', () => {
  const app = createApp();
  let cafe;
  let owner;

  beforeEach(async () => {
    await resetTestDb();
    cafe = await createCafeFixture({ name: 'Rotation Cafe' });
    owner = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Owner',
      phone: '9999999999',
      role: 'OWNER',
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

  it('POST /api/auth/refresh rotates tokens and detects reuse by revoking all user sessions', async () => {
    const login1 = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    const firstRefresh = login1.body.refreshToken;

    // A second independent login session on another device
    const login2 = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    const secondDeviceRefresh = login2.body.refreshToken;

    // Legitimate rotation of firstRefresh -> rotatedRefresh
    const rotated = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: firstRefresh });
    assert.equal(rotated.status, 200);
    assert.ok(rotated.body.accessToken);
    assert.ok(rotated.body.refreshToken && rotated.body.refreshToken !== firstRefresh);

    // Replay of already-rotated firstRefresh triggers breach lockdown across ALL sessions
    const reuse = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: firstRefresh });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.code, 'TOKEN_REUSE_DETECTED');

    // Second device token must also now be revoked
    const secondDeviceAttempt = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: secondDeviceRefresh });
    assert.equal(secondDeviceAttempt.status, 401);
    assert.equal(secondDeviceAttempt.body.code, 'TOKEN_REUSE_DETECTED');

    const reuseAudits = await prisma.auditLog.findMany({
      where: { action: 'REFRESH_TOKEN_REUSE_DETECTED', actorUserId: owner.id },
    });
    assert.ok(reuseAudits.length >= 1);
  });

  it('POST /api/auth/logout and /logout-all revoke single or all user sessions', async () => {
    const loginA = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });
    const loginB = await request(app)
      .post('/api/auth/login')
      .send({ phone: '9999999999', password: 'secret123' });

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .send({ refreshToken: loginA.body.refreshToken });
    assert.equal(logoutRes.status, 200);

    // Session B still works until logout-all
    const refreshB = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: loginB.body.refreshToken });
    assert.equal(refreshB.status, 200);

    const logoutAllRes = await request(app)
      .post('/api/auth/logout-all')
      .set(authHeader(owner));
    assert.equal(logoutAllRes.status, 200);

    const activeTokens = await prisma.refreshToken.count({
      where: { userId: owner.id, revokedAt: null },
    });
    assert.equal(activeTokens, 0);

    const logoutAllAudit = await prisma.auditLog.findFirst({
      where: { action: 'USER_LOGOUT_ALL', actorUserId: owner.id },
    });
    assert.ok(logoutAllAudit);
  });
});

describe('Auth Profile (/me) & Staff RBAC', () => {
  const app = createApp();
  let cafeA;
  let cafeB;
  let ownerA;
  let superAdmin;

  beforeEach(async () => {
    await resetTestDb();
    cafeA = await createCafeFixture({ name: 'Cafe A' });
    cafeB = await createCafeFixture({ name: 'Cafe B' });

    superAdmin = await createStaffFixture({
      cafeId: null,
      name: 'Super',
      phone: '9000000000',
      role: 'SUPER_ADMIN',
    });
    ownerA = await createStaffFixture({
      cafeId: cafeA.id,
      name: 'Owner A',
      phone: '9999999999',
      role: 'OWNER',
    });
    await createStaffFixture({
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

  it('GET /api/auth/me requires valid active user & active cafe', async () => {
    const noAuth = await request(app).get('/api/auth/me');
    assert.equal(noAuth.status, 401);

    const ok = await request(app).get('/api/auth/me').set(authHeader(ownerA));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.phone, '9999999999');
    assert.equal(ok.body.cafe.id, cafeA.id);
    assert.equal(ok.body.passwordHash, undefined);

    await prisma.user.update({ where: { id: ownerA.id }, data: { isActive: false } });
    const deactivated = await request(app).get('/api/auth/me').set(authHeader(ownerA));
    assert.equal(deactivated.status, 401);
  });

  it('GET /api/auth/me rejects token when cafe is deactivated after login', async () => {
    await prisma.cafe.update({ where: { id: cafeA.id }, data: { isActive: false } });
    const res = await request(app).get('/api/auth/me').set(authHeader(ownerA));
    assert.equal(res.status, 401);
  });

  it('OWNER can create WAITER/KITCHEN in own cafe, gets 403 for OWNER, and WAITER gets 403', async () => {
    const waiterRes = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(ownerA))
      .send({ name: 'Waiter 1', phone: '8888888888', password: 'secret123', role: 'WAITER' });
    assert.equal(waiterRes.status, 201);
    assert.equal(waiterRes.body.cafeId, cafeA.id);
    assert.equal(waiterRes.body.role, 'WAITER');
    assert.equal(waiterRes.body.passwordHash, undefined);

    const dupRes = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(ownerA))
      .send({ name: 'Dup', phone: '8888888888', password: 'secret123', role: 'KITCHEN' });
    assert.equal(dupRes.status, 409);

    const createOwnerRes = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(ownerA))
      .send({ name: 'Other Owner', phone: '7777777777', password: 'secret123', role: 'OWNER' });
    assert.equal(createOwnerRes.status, 403);

    const waiterPost = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(waiterRes.body))
      .send({ name: 'Kitchen 1', phone: '6666666666', password: 'secret123', role: 'KITCHEN' });
    assert.equal(waiterPost.status, 403);

    const waiterGet = await request(app).get('/api/auth/staff').set(authHeader(waiterRes.body));
    assert.equal(waiterGet.status, 403);
  });

  it('SUPER_ADMIN can create OWNER via x-cafe-id and GET /api/auth/staff isolates by cafe', async () => {
    const missingCafe = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(superAdmin))
      .send({ name: 'New Owner', phone: '7777777777', password: 'secret123', role: 'OWNER' });
    assert.equal(missingCafe.status, 400);

    const createdOwner = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(superAdmin))
      .set('x-cafe-id', cafeA.id)
      .send({ name: 'New Owner', phone: '7777777777', password: 'secret123', role: 'OWNER' });
    assert.equal(createdOwner.status, 201);
    assert.equal(createdOwner.body.cafeId, cafeA.id);

    const staffList = await request(app).get('/api/auth/staff').set(authHeader(ownerA));
    assert.equal(staffList.status, 200);
    assert.equal(staffList.body.length, 2);
    assert.ok(staffList.body.every((s) => s.phone !== '9888888888' && s.passwordHash === undefined));
  });
});
