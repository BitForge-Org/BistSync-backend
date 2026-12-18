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

describe('Task 3B.1 — Staff Attendance, Action Gate, Cafe Expenses & Supplier Ledger', () => {
  const app = createApp();
  let cafe;
  let owner;
  let manager;
  let waiter;
  let kitchen;
  let table1;
  let sandwich;

  beforeEach(async () => {
    await resetTestDb();
    app.set('io', {
      to() {
        return { emit() {} };
      },
    });

    cafe = await createCafeFixture({ name: 'Ops Bistro', upiId: 'ops@upi' });
    owner = await createStaffFixture({ cafeId: cafe.id, name: 'Owner', phone: '9999999999', role: 'OWNER' });
    manager = await createStaffFixture({ cafeId: cafe.id, name: 'Manager', phone: '6666666666', role: 'MANAGER' });
    waiter = await createStaffFixture({ cafeId: cafe.id, name: 'Waiter', phone: '8888888888', role: 'WAITER' });
    kitchen = await createStaffFixture({ cafeId: cafe.id, name: 'Kitchen', phone: '7777777777', role: 'KITCHEN' });

    table1 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', type: 'REGULAR' },
    });
    sandwich = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Club Sandwich',
        category: 'Snacks',
        basePrice: 180,
        dietType: 'VEG',
        requiresKitchen: true,
      },
    });
  });

  after(async () => {
    await prisma.$disconnect();
  });

  it('auto-clocks in on login (no duplicate check-in), enforces requireClockInToOperate gate, and aggregates monthly summary', async () => {
    // Configure Waiter with expectedShiftStart "00:00" (any login after 00:10 IST is marked LATE) and requireClockInToOperate = true
    await request(app)
      .put(`/api/auth/staff/${waiter.id}`)
      .set(authHeader(owner))
      .send({ expectedShiftStart: '00:00', expectedShiftEnd: '23:00', requireClockInToOperate: true });

    // Before clock-in: gated action fails with 403 CLOCK_IN_REQUIRED
    const gatedBefore = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: table1.id,
        items: [{ menuItemId: sandwich.id, quantity: 1 }],
      });
    assert.equal(gatedBefore.status, 403);
    assert.equal(gatedBefore.body.code, 'CLOCK_IN_REQUIRED');

    // Login triggers idempotent auto-clock-in
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ phone: waiter.phone, password: 'secret123' });
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.attendance);

    // Second login returns same open attendance (no duplicate rows created)
    await request(app)
      .post('/api/auth/login')
      .send({ phone: waiter.phone, password: 'secret123' });

    const openCount = await prisma.staffAttendance.count({
      where: { userId: waiter.id, clockOutAt: null },
    });
    assert.equal(openCount, 1);

    // Waiter can now operate orders
    const orderOk = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: table1.id,
        customerName: 'Guest',
        customerPhone: '9111111111',
        items: [{ menuItemId: sandwich.id, quantity: 1 }],
      });
    assert.equal(orderOk.status, 201);

    // Clock out -> compute totalMinutes, blocks operations again
    const clockOutRes = await request(app)
      .post('/api/attendance/clock-out')
      .set(authHeader(waiter))
      .send({ notes: 'Done for the day' });
    assert.equal(clockOutRes.status, 200);
    assert.ok(clockOutRes.body.clockOutAt);
    assert.ok(clockOutRes.body.totalMinutes >= 1);

    const gatedAfterOut = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: table1.id,
        items: [{ menuItemId: sandwich.id, quantity: 1 }],
      });
    assert.equal(gatedAfterOut.status, 403);
    assert.equal(gatedAfterOut.body.code, 'CLOCK_IN_REQUIRED');

    // Manual clock-in works and Manager summary shows liveRoster + monthlyStaffStats
    const manualIn = await request(app)
      .post('/api/attendance/clock-in')
      .set(authHeader(kitchen))
      .send({});
    assert.equal(manualIn.status, 201);

    const myRes = await request(app).get('/api/attendance/me').set(authHeader(waiter));
    assert.equal(myRes.status, 200);
    assert.equal(myRes.body.monthlySummary.shiftsCount, 1);

    const summaryRes = await request(app).get('/api/attendance/summary').set(authHeader(manager));
    assert.equal(summaryRes.status, 200);
    assert.ok(summaryRes.body.liveRoster.some((r) => r.id === kitchen.id && r.isClockedIn));
    assert.ok(summaryRes.body.monthlyStaffStats.some((s) => s.userId === waiter.id));
  });

  it('tracks standalone CafeExpense separate from CashShift by default, and supports optional CashShift deduction', async () => {
    // Open cash drawer shift with ₹1000 float
    await request(app)
      .post('/api/shifts/open')
      .set(authHeader(manager))
      .send({ openingFloat: 1000 });

    // Record standalone Rent expense paid via BANK (does NOT affect CashShift)
    const rentRes = await request(app)
      .post('/api/expenses')
      .set(authHeader(owner))
      .send({
        category: 'RENT',
        amount: 25000,
        paymentMethod: 'BANK',
        vendorName: 'Space Landlord',
        notes: 'Monthly rent',
      });
    assert.equal(rentRes.status, 201);
    assert.equal(rentRes.body.deductFromCashShift, false);
    assert.equal(rentRes.body.cashShiftId, null);

    // Record Utility expense paid in CASH without shift deduction -> keeps drawer untouched
    const iceCashSeparate = await request(app)
      .post('/api/expenses')
      .set(authHeader(manager))
      .send({
        category: 'UTILITY',
        amount: 300,
        paymentMethod: 'CASH',
        vendorName: 'Ice Delivery',
        deductFromCashShift: false,
      });
    assert.equal(iceCashSeparate.status, 201);

    let shiftNow = await request(app).get('/api/shifts/current').set(authHeader(manager));
    assert.equal(shiftNow.body.activeShift.expectedCash, 1000);

    // Record Maintenance expense paid from Active Cash drawer (deductFromCashShift: true)
    const drawerExp = await request(app)
      .post('/api/expenses')
      .set(authHeader(manager))
      .send({
        category: 'MAINTENANCE',
        amount: 250,
        paymentMethod: 'CASH',
        vendorName: 'Plumber',
        deductFromCashShift: true,
      });
    assert.equal(drawerExp.status, 201);
    assert.equal(drawerExp.body.deductFromCashShift, true);
    assert.ok(drawerExp.body.cashShiftId);

    shiftNow = await request(app).get('/api/shifts/current').set(authHeader(manager));
    assert.equal(shiftNow.body.liveMetrics.cashCafeExpenses, 250);
    assert.equal(shiftNow.body.activeShift.expectedCash, 750);

    // Verify category breakdown
    const listRes = await request(app).get('/api/expenses').set(authHeader(owner));
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.summary.totalSpend, 25550);
    assert.equal(listRes.body.summary.cashDrawerSpend, 250);
    assert.equal(listRes.body.summary.categoryTotals.RENT, 25000);
  });

  it('manages Supplier credit purchases, links inventory restock + auto-enables menu, and records balance payments', async () => {
    const coffeeBeans = await prisma.inventoryItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Arabica Beans',
        unit: 'GRAM',
        currentStock: 0,
        lowStockThreshold: 200,
        autoDisableMenu: true,
      },
    });
    const espresso = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Espresso',
        category: 'Coffee',
        basePrice: 120,
        dietType: 'VEG',
        isAvailable: false,
        autoDisabledByInventory: true,
      },
    });
    await prisma.menuItemIngredient.create({
      data: {
        menuItemId: espresso.id,
        inventoryItemId: coffeeBeans.id,
        quantityUsed: 18,
      },
    });

    const supRes = await request(app)
      .post('/api/suppliers')
      .set(authHeader(owner))
      .send({ name: 'Roasters India', phone: '9876543210', gstin: '27AAAAA0000A1Z5' });
    assert.equal(supRes.status, 201);
    const supplierId = supRes.body.id;

    // Purchase ₹5000 worth of beans (₹1500 paid upfront, ₹3500 due) + auto-restock 5000g
    const purchaseRes = await request(app)
      .post(`/api/suppliers/${supplierId}/purchases`)
      .set(authHeader(manager))
      .send({
        invoiceNo: 'INV-ROAST-88',
        totalAmount: 5000,
        paidAmount: 1500,
        paymentMethod: 'UPI',
        inventoryItemId: coffeeBeans.id,
        restockQty: 5000,
      });
    assert.equal(purchaseRes.status, 201);
    assert.equal(purchaseRes.body.supplier.balanceDue, 3500);

    // Inventory updated & out-of-stock espresso auto-enabled!
    const updatedBeans = await prisma.inventoryItem.findUnique({ where: { id: coffeeBeans.id } });
    assert.equal(updatedBeans.currentStock, 5000);
    const updatedEspresso = await prisma.menuItem.findUnique({ where: { id: espresso.id } });
    assert.equal(updatedEspresso.isAvailable, true);

    // Attempting overpayment must fail with 400 PAYMENT_EXCEEDS_DUE
    const overpayRes = await request(app)
      .post(`/api/suppliers/${supplierId}/payments`)
      .set(authHeader(owner))
      .send({ amount: 4000, paymentMethod: 'BANK' });
    assert.equal(overpayRes.status, 400);
    assert.equal(overpayRes.body.code, 'PAYMENT_EXCEEDS_DUE');

    // Valid payment reduces balanceDue from ₹3500 -> ₹1500
    const payRes = await request(app)
      .post(`/api/suppliers/${supplierId}/payments`)
      .set(authHeader(owner))
      .send({ amount: 2000, paymentMethod: 'BANK', referenceNo: 'NEFT-1234' });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.body.supplier.balanceDue, 1500);

    const ledgerRes = await request(app)
      .get(`/api/suppliers/${supplierId}/ledger`)
      .set(authHeader(manager));
    assert.equal(ledgerRes.status, 200);
    assert.equal(ledgerRes.body.purchases.length, 1);
    assert.equal(ledgerRes.body.payments.length, 2); // ₹1500 upfront + ₹2000 payment
  });
});
