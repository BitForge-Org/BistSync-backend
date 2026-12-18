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

describe('Task 3A.1 — SaaS Entitlements, Plan Auto-Lock, Geofencing & Staff Public IP Guard', () => {
  const app = createApp();
  let superAdmin;
  let cafe;
  let owner;
  let manager;
  let waiter;
  let kitchen;
  let t1;
  let t2;
  let t3;
  let poolTable;
  let pasta;

  beforeEach(async () => {
    await resetTestDb();
    app.set('io', {
      to() {
        return { emit() {} };
      },
    });

    superAdmin = await createStaffFixture({
      cafeId: null,
      name: 'Super Admin',
      phone: '9000000000',
      role: 'SUPER_ADMIN',
    });

    cafe = await createCafeFixture({ name: 'SaaS Cafe', upiId: 'saas@upi' });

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
      name: 'Waiter',
      phone: '8888888888',
      role: 'WAITER',
    });
    kitchen = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Kitchen',
      phone: '7777777777',
      role: 'KITCHEN',
    });

    const baseMs = Date.now() - 10000;
    t1 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR', createdAt: new Date(baseMs + 1000) },
    });
    t2 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T02', type: 'REGULAR', createdAt: new Date(baseMs + 2000) },
    });
    t3 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T03', type: 'REGULAR', createdAt: new Date(baseMs + 3000) },
    });
    poolTable = await prisma.table.create({
      data: {
        cafeId: cafe.id,
        tableCode: 'Pool001',
        type: 'POOL',
        hourlyRate: 300,
        createdAt: new Date(baseMs + 4000),
      },
    });

    // Order staff createdAt explicitly so operational cap order is deterministic
    await prisma.user.update({ where: { id: manager.id }, data: { createdAt: new Date(baseMs + 1000) } });
    await prisma.user.update({ where: { id: waiter.id }, data: { createdAt: new Date(baseMs + 2000) } });
    await prisma.user.update({ where: { id: kitchen.id }, data: { createdAt: new Date(baseMs + 3000) } });

    pasta = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Truffle Pasta',
        category: 'Mains',
        basePrice: 250,
        dietType: 'VEG',
        requiresKitchen: false,
      },
    });
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it('auto-locks excess tables & non-OWNER staff on downgrade, allows graceful finish on OPEN session, and unlocks on upgrade', async () => {
    // Open a session + place a direct-serve order on T02 BEFORE downgrade
    const preOrder = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: t2.id,
        customerName: 'Guest Pre',
        customerPhone: '9111111111',
        autoAccept: true,
        items: [{ menuItemId: pasta.id, quantity: 1 }],
      });
    assert.equal(preOrder.status, 201);
    const t2SessionId = preOrder.body.sessionId;
    const t2ItemId = preOrder.body.items[0].id;

    // Downgrade cafe to maxTables=1 (only oldest T01 stays unlocked), maxOperationalUsers=2 (Manager + Waiter stay unlocked; Kitchen locked; Owner excluded)
    const downgradeRes = await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ maxTables: 1, maxOperationalUsers: 2 });
    assert.equal(downgradeRes.status, 200);

    const tablesAfter = await prisma.table.findMany({ where: { cafeId: cafe.id } });
    const lockByCode = Object.fromEntries(tablesAfter.map((t) => [t.tableCode, t.planLocked]));
    assert.equal(lockByCode.T01, false);
    assert.equal(lockByCode.T02, true);
    assert.equal(lockByCode.T03, true);
    assert.equal(lockByCode.Pool001, true);

    const usersAfter = await prisma.user.findMany({ where: { cafeId: cafe.id } });
    const lockByRole = Object.fromEntries(usersAfter.map((u) => [u.role, u.planLocked]));
    assert.equal(lockByRole.OWNER, false);
    assert.equal(lockByRole.MANAGER, false);
    assert.equal(lockByRole.WAITER, false);
    assert.equal(lockByRole.KITCHEN, true);

    // Locked KITCHEN user blocked on login & existing JWT
    const kitchenLogin = await request(app)
      .post('/api/auth/login')
      .send({ phone: kitchen.phone, password: 'secret123' });
    assert.equal(kitchenLogin.status, 403);
    assert.equal(kitchenLogin.body.code, 'USER_PLAN_LOCKED');

    const kitchenApi = await request(app).get('/api/kds/items').set(authHeader(kitchen));
    assert.equal(kitchenApi.status, 403);
    assert.equal(kitchenApi.body.code, 'USER_PLAN_LOCKED');

    // Creating new tables or operational staff hits 403 PLAN_LIMIT_REACHED
    const newTableRes = await request(app)
      .post('/api/admin/tables')
      .set(authHeader(owner))
      .send({ tableCode: 'T99', type: 'REGULAR' });
    assert.equal(newTableRes.status, 403);
    assert.equal(newTableRes.body.code, 'PLAN_LIMIT_REACHED');

    const newStaffRes = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(owner))
      .send({ name: 'Extra', phone: '9123456789', password: 'password123', role: 'WAITER' });
    assert.equal(newStaffRes.status, 403);
    assert.equal(newStaffRes.body.code, 'PLAN_LIMIT_REACHED');

    // Locked empty table T03 & already-occupied locked table T02 block new QR scans & new orders
    const qrBlocked = await request(app).get(`/api/public/t/${t3.qrToken}`);
    assert.equal(qrBlocked.status, 403);
    assert.equal(qrBlocked.body.code, 'TABLE_PLAN_LOCKED');

    const newOrderBlocked = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({ tableId: t2.id, items: [{ menuItemId: pasta.id, quantity: 1 }] });
    assert.equal(newOrderBlocked.status, 403);
    assert.equal(newOrderBlocked.body.code, 'TABLE_PLAN_LOCKED');

    // Graceful finish on T02's existing OPEN session STILL allows serving & settling
    const serveRes = await request(app)
      .patch(`/api/order-items/${t2ItemId}/serve`)
      .set(authHeader(waiter));
    assert.equal(serveRes.status, 200);

    const closeRes = await request(app)
      .post(`/api/sessions/${t2SessionId}/close`)
      .set(authHeader(manager))
      .send({ method: 'CASH' });
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.body.session.status, 'CLOSED');

    // Upgrade restores locks automatically
    const upgradeRes = await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ maxTables: 10, maxOperationalUsers: 10 });
    assert.equal(upgradeRes.status, 200);

    const unlockedKitchen = await prisma.user.findUnique({ where: { id: kitchen.id } });
    assert.equal(unlockedKitchen.planLocked, false);
    const unlockedT3 = await prisma.table.findUnique({ where: { id: t3.id } });
    assert.equal(unlockedT3.planLocked, false);
  });

  it('enforces 3-day subscription grace window and expires into open-session grace lock cleanly', async () => {
    // Open a session first
    const sessRes = await request(app)
      .post(`/api/public/t/${t1.qrToken}/session`)
      .send({ name: 'Grace Guest', phone: '9333333333' });
    assert.equal(sessRes.status, 201);
    const sessionId = sessRes.body.session.id;

    // 1 day expired (within 3-day grace): login & orders still work
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ planExpiresAt: oneDayAgo });

    const graceLogin = await request(app)
      .post('/api/auth/login')
      .send({ phone: waiter.phone, password: 'secret123' });
    assert.equal(graceLogin.status, 200);

    // 5 days expired (beyond 3-day grace): new logins & QR scans blocked, OPEN session settlement allowed
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ planExpiresAt: fiveDaysAgo });

    const expiredLogin = await request(app)
      .post('/api/auth/login')
      .send({ phone: waiter.phone, password: 'secret123' });
    assert.equal(expiredLogin.status, 403);
    assert.equal(expiredLogin.body.code, 'SUBSCRIPTION_EXPIRED');

    const expiredQr = await request(app).get(`/api/public/t/${t1.qrToken}`);
    assert.equal(expiredQr.status, 403);
    assert.equal(expiredQr.body.code, 'SUBSCRIPTION_EXPIRED');

    const viewOpenBill = await request(app).get(`/api/sessions/${sessionId}`);
    assert.equal(viewOpenBill.status, 200);

    const closeOpenSession = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(manager))
      .send({ method: 'UPI' });
    assert.equal(closeOpenSession.status, 200);
  });

  it('enforces module gating: POSTPAID pool works when enableWallet=false, and blocks disabled modules with 403 MODULE_DISABLED', async () => {
    await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ enablePool: true, enableWallet: false, enableInventory: false });

    const invBlocked = await request(app).get('/api/inventory').set(authHeader(manager));
    assert.equal(invBlocked.status, 403);
    assert.equal(invBlocked.body.code, 'MODULE_DISABLED');

    const walletBlocked = await request(app)
      .get('/api/wallets/dashboard')
      .set(authHeader(manager));
    assert.equal(walletBlocked.status, 403);
    assert.equal(walletBlocked.body.code, 'MODULE_DISABLED');

    // PREPAID timer blocked when enableWallet=false
    const prepaidBlocked = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({ tableId: poolTable.id, customerPhone: '9444444444', billingMode: 'PREPAID', allocatedMins: 60 });
    assert.equal(prepaidBlocked.status, 403);
    assert.equal(prepaidBlocked.body.code, 'MODULE_DISABLED');

    // POSTPAID pool desk payment STILL allowed
    const postpaidOk = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({ tableId: poolTable.id, customerPhone: '9444444444', billingMode: 'POSTPAID' });
    assert.equal(postpaidOk.status, 201);

    // Disabling enablePool blocks /pool/start too
    await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({ enablePool: false });

    const poolDisabled = await request(app)
      .post('/api/pool/start')
      .set(authHeader(manager))
      .send({ tableId: poolTable.id, customerPhone: '9555555555', billingMode: 'POSTPAID' });
    assert.equal(poolDisabled.status, 403);
    assert.equal(poolDisabled.body.code, 'MODULE_DISABLED');
  });

  it('enforces QR geofencing distance checks and 2-hour waiter bypass window', async () => {
    await request(app)
      .put(`/api/super-admin/cafes/${cafe.id}`)
      .set(authHeader(superAdmin))
      .send({
        requireQrGeofence: true,
        qrGeofenceMode: 'SOFT_BYPASS',
        geoLat: 19.076,
        geoLng: 72.8777,
        geoRadiusMeters: 150,
      });

    // Missing coordinates -> 403 LOCATION_REQUIRED
    const missingCoords = await request(app).get(`/api/public/t/${t1.qrToken}`);
    assert.equal(missingCoords.status, 403);
    assert.equal(missingCoords.body.code, 'LOCATION_REQUIRED');

    // Far away (~1.1km north) -> 403 OUTSIDE_CAFE_RADIUS
    const farAway = await request(app).get(
      `/api/public/t/${t1.qrToken}?lat=19.0860&lng=72.8777`
    );
    assert.equal(farAway.status, 403);
    assert.equal(farAway.body.code, 'OUTSIDE_CAFE_RADIUS');

    // Nearby (~55m away) -> 200
    const nearby = await request(app).get(
      `/api/public/t/${t1.qrToken}?lat=19.0764&lng=72.8779`
    );
    assert.equal(nearby.status, 200);

    // Waiter grants 2-hour geofence unlock -> guest can scan without coordinates
    const unlockRes = await request(app)
      .post(`/api/tables/${t1.id}/geofence-unlock`)
      .set(authHeader(waiter));
    assert.equal(unlockRes.status, 200);
    assert.ok(unlockRes.body.geofenceBypassUntil);

    const unlockedScan = await request(app).get(`/api/public/t/${t1.qrToken}`);
    assert.equal(unlockedScan.status, 200);
  });

  it('enforces public IP restriction with OWNER exempt, allowAnyNetwork override, my-ip & manager toggle', async () => {
    // Enable IP restriction from cafe network IP 203.0.113.10 -> sets CIDR/IP cleanly
    const toggleRes = await request(app)
      .patch('/api/admin/network/toggle')
      .set(authHeader(owner))
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ requireStaffIpCheck: true, allowedPublicIps: '203.0.113.0/24' });
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.body.requireStaffIpCheck, true);

    // Off-site waiter (198.51.100.55) blocked at login and API
    const offSiteLogin = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.55')
      .send({ phone: waiter.phone, password: 'secret123' });
    assert.equal(offSiteLogin.status, 403);
    assert.equal(offSiteLogin.body.code, 'NETWORK_NOT_ALLOWED');

    const offSiteApi = await request(app)
      .get('/api/waiter/orders')
      .set(authHeader(waiter))
      .set('X-Forwarded-For', '198.51.100.55');
    assert.equal(offSiteApi.status, 403);
    assert.equal(offSiteApi.body.code, 'NETWORK_NOT_ALLOWED');

    // OWNER off-site is ALWAYS exempt
    const ownerOffSite = await request(app)
      .get('/api/admin/network/my-ip')
      .set(authHeader(owner))
      .set('X-Forwarded-For', '198.51.100.55');
    assert.equal(ownerOffSite.status, 200);
    assert.equal(ownerOffSite.body.ip, '198.51.100.55');

    // On-site MANAGER (inside 203.0.113.0/24) works and can toggle IP check off
    const onSiteManager = await request(app)
      .get('/api/admin/network/my-ip')
      .set(authHeader(manager))
      .set('X-Forwarded-For', '203.0.113.42');
    assert.equal(onSiteManager.status, 200);
    assert.equal(onSiteManager.body.ip, '203.0.113.42');

    // Waiter with allowAnyNetwork=true can access off-site
    await request(app)
      .put(`/api/auth/staff/${waiter.id}`)
      .set(authHeader(owner))
      .send({ allowAnyNetwork: true });

    const overrideOk = await request(app)
      .get('/api/waiter/orders')
      .set(authHeader(waiter))
      .set('X-Forwarded-For', '198.51.100.55');
    assert.equal(overrideOk.status, 200);

    // Manager on-site toggles requireStaffIpCheck off
    const mgrToggleOff = await request(app)
      .patch('/api/admin/network/toggle')
      .set(authHeader(manager))
      .set('X-Forwarded-For', '203.0.113.42')
      .send({ requireStaffIpCheck: false });
    assert.equal(mgrToggleOff.status, 200);
    assert.equal(mgrToggleOff.body.requireStaffIpCheck, false);
  });
});
