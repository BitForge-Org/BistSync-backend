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

describe('Floor Operations — Merge/Split Tables, Takeaway & Order Editing', () => {
  const app = createApp();
  let cafe;
  let manager;
  let waiter;
  let kitchen;
  let t1;
  let t2;
  let pasta;
  let coldCoffee;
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

    cafe = await createCafeFixture({ name: 'Floor Ops Cafe', staffCancelPin: '1234' });
    manager = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Manager Vikram',
      phone: '6666666666',
      role: 'MANAGER',
    });
    waiter = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Waiter Sam',
      phone: '8888888888',
      role: 'WAITER',
    });
    kitchen = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Chef Raj',
      phone: '7777777777',
      role: 'KITCHEN',
    });

    t1 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T01', zone: 'Main Floor', seatingCapacity: 4 },
    });
    t2 = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: 'T02', zone: 'Main Floor', seatingCapacity: 4 },
    });

    pasta = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Penne Alfredo',
        category: 'Mains',
        dietType: 'VEG',
        basePrice: 240,
        requiresKitchen: true,
        taxPercentage: 5,
      },
    });

    coldCoffee = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Classic Cold Coffee',
        category: 'Beverages',
        dietType: 'VEG',
        basePrice: 120,
        requiresKitchen: false,
        taxPercentage: 5,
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

  it('merges two active tables cleanly and splits selected items back out', async () => {
    const s1 = await request(app)
      .post(`/api/public/t/${t1.qrToken}/session`)
      .send({ name: 'Rahul', phone: '9111111111' });
    const s2 = await request(app)
      .post(`/api/public/t/${t2.qrToken}/session`)
      .send({ name: 'Priya', phone: '9222222222' });

    const ord1 = await request(app).post('/api/orders').send({
      sessionId: s1.body.session.id,
      orderedByCustomerId: s1.body.customer.id,
      items: [{ menuItemId: pasta.id, quantity: 1 }],
    });
    const ord2 = await request(app).post('/api/orders').send({
      sessionId: s2.body.session.id,
      orderedByCustomerId: s2.body.customer.id,
      items: [{ menuItemId: coldCoffee.id, quantity: 2 }],
    });

    const mergeRes = await request(app)
      .post('/api/tables/merge')
      .set(authHeader(manager))
      .send({ primaryTableId: t1.id, sourceTableIds: [t2.id] });

    assert.equal(mergeRes.status, 200);
    assert.equal(mergeRes.body.primaryTableId, t1.id);
    assert.equal(mergeRes.body.sessionId, s1.body.session.id);

    const absorbedSession = await prisma.session.findUnique({ where: { id: s2.body.session.id } });
    assert.equal(absorbedSession.status, 'CLOSED');

    const consolidatedOrders = await prisma.order.findMany({
      where: { sessionId: s1.body.session.id },
    });
    assert.equal(consolidatedOrders.length, 2);

    const floorBeforeSplit = await request(app)
      .get('/api/waiter/orders')
      .set(authHeader(manager));
    assert.equal(floorBeforeSplit.status, 200);
    const primaryFloor = floorBeforeSplit.body.floorTables.find((t) => t.id === t1.id);
    assert.equal(primaryFloor.zone, 'Main Floor');
    assert.equal(primaryFloor.seatingCapacity, 4);
    assert.equal(primaryFloor.mergedChildTables.length, 1);

    // Split T02 out and move Priya's Cold Coffee item into the new split session
    const coffeeItemId = ord2.body.items[0].id;
    const splitRes = await request(app)
      .post('/api/tables/split')
      .set(authHeader(manager))
      .send({
        primaryTableId: t1.id,
        targetTableId: t2.id,
        moveOrderItemIds: [coffeeItemId],
      });

    assert.equal(splitRes.status, 200);
    assert.equal(splitRes.body.unmergedTableId, t2.id);
    assert.ok(splitRes.body.newSession?.id);

    const movedItems = await prisma.orderItem.findMany({
      where: { order: { sessionId: splitRes.body.newSession.id } },
    });
    assert.equal(movedItems.length, 1);
    assert.equal(movedItems[0].id, coffeeItemId);

    // Original empty order #2 in T01 should have been cleaned up
    const remainingT1Orders = await prisma.order.findMany({
      where: { sessionId: s1.body.session.id },
    });
    assert.equal(remainingT1Orders.length, 1);
    assert.equal(remainingT1Orders[0].id, ord1.body.id);

    assert.ok(emittedEvents.some((e) => e.event === 'floor_updated'));
    const audits = await prisma.auditLog.findMany({
      where: { cafeId: cafe.id, action: { in: ['TABLES_MERGED', 'TABLES_SPLIT'] } },
    });
    assert.equal(audits.length, 2);
  });

  it('creates takeaway orders routed to KDS and Waiter ready queue without occupying physical tables', async () => {
    const res = await request(app)
      .post('/api/orders/takeaway')
      .set(authHeader(manager))
      .send({
        customerName: 'Ananya',
        customerPhone: '9333333333',
        items: [
          { menuItemId: pasta.id, quantity: 1, notes: 'Pack separately' },
          { menuItemId: coldCoffee.id, quantity: 1 },
        ],
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.session.isTakeaway, true);
    assert.equal(res.body.session.tableId, null);
    assert.match(res.body.session.takeawayCode, /^TW-\d{3}$/);
    assert.equal(res.body.order.status, 'ACCEPTED');

    const kdsRes = await request(app).get('/api/kds/items').set(authHeader(kitchen));
    assert.equal(kdsRes.status, 200);
    assert.equal(kdsRes.body.vegItems.length, 1);
    assert.equal(kdsRes.body.vegItems[0].order.session.takeawayCode, res.body.session.takeawayCode);

    const waiterDash = await request(app).get('/api/waiter/orders').set(authHeader(waiter));
    assert.equal(waiterDash.status, 200);
    assert.equal(waiterDash.body.takeawaySessions.length, 1);
    assert.equal(waiterDash.body.readyToServeItems.length, 1);
    assert.equal(waiterDash.body.readyToServeItems[0].menuItem.name, 'Classic Cold Coffee');

    const audit = await prisma.auditLog.findFirst({
      where: { cafeId: cafe.id, action: 'TAKEAWAY_ORDER_CREATED' },
    });
    assert.ok(audit);
  });

  it('allows Waiter/Manager to add items and update quantities/notes on an active order', async () => {
    const sess = await request(app)
      .post(`/api/public/t/${t1.qrToken}/session`)
      .send({ name: 'Rohan', phone: '9444444444' });

    const createdOrder = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        sessionId: sess.body.session.id,
        orderedByCustomerId: sess.body.customer.id,
        autoAccept: true,
        items: [{ menuItemId: pasta.id, quantity: 1 }],
      });
    assert.equal(createdOrder.status, 201);
    const existingItemId = createdOrder.body.items[0].id;

    // Quantity 0 must be rejected (use PIN cancel instead)
    const zeroQty = await request(app)
      .patch(`/api/orders/${createdOrder.body.id}/items`)
      .set(authHeader(waiter))
      .send({ updateItems: [{ orderItemId: existingItemId, quantity: 0 }] });
    assert.equal(zeroQty.status, 400);

    const editRes = await request(app)
      .patch(`/api/orders/${createdOrder.body.id}/items`)
      .set(authHeader(waiter))
      .send({
        updateItems: [{ orderItemId: existingItemId, quantity: 3, notes: 'Extra garlic bread' }],
        addItems: [{ menuItemId: coldCoffee.id, quantity: 2 }],
      });

    assert.equal(editRes.status, 200);
    assert.equal(editRes.body.items.length, 2);
    const updatedPasta = editRes.body.items.find((i) => i.id === existingItemId);
    const addedCoffee = editRes.body.items.find((i) => i.menuItemId === coldCoffee.id);
    assert.equal(updatedPasta.quantity, 3);
    assert.equal(updatedPasta.notes, 'Extra garlic bread');
    assert.equal(addedCoffee.kdsStatus, 'READY'); // ACCEPTED order + requiresKitchen: false

    assert.ok(emittedEvents.some((e) => e.event === 'order_updated'));
    assert.ok(emittedEvents.some((e) => e.event === 'direct_serve_ready'));
    assert.ok(
      emittedEvents.some(
        (e) => e.event === 'session_updated' && e.payload.type === 'ORDER_ITEMS_EDITED'
      )
    );

    const audit = await prisma.auditLog.findFirst({
      where: { cafeId: cafe.id, action: 'ORDER_ITEMS_EDITED', entityId: createdOrder.body.id },
    });
    assert.ok(audit);
  });

  it('blocks closing with 400 UNSERVED_ITEMS_EXIST while items are PENDING/QUEUED/PREPARING/READY, then closes cleanly once all are SERVED or CANCELLED & populates dashboard', async () => {
    await prisma.cafe.update({
      where: { id: cafe.id },
      data: { gstEnabled: true, taxInclusive: false },
    });

    // Place direct table order on T01 (1 kitchen item QUEUED + 1 direct-serve item READY)
    const directOrder = await request(app)
      .post('/api/orders')
      .set(authHeader(manager))
      .send({
        tableId: t1.id,
        customerName: 'Kavya',
        customerPhone: '9333333333',
        autoAccept: true,
        items: [
          { menuItemId: pasta.id, quantity: 2 }, // 480 + 24 GST (QUEUED)
          { menuItemId: coldCoffee.id, quantity: 1 }, // 120 + 6 GST (READY direct-serve)
        ],
      });
    assert.equal(directOrder.status, 201);
    const sessionId = directOrder.body.sessionId;
    const pastaItemId = directOrder.body.items.find((i) => i.menuItemId === pasta.id).id;
    const coffeeItemId = directOrder.body.items.find((i) => i.menuItemId === coldCoffee.id).id;

    // Verify GET /api/waiter/orders returns enriched item details & runningTotal on floorTables
    const liveFloorRes = await request(app).get('/api/waiter/orders').set(authHeader(manager));
    assert.equal(liveFloorRes.status, 200);
    const liveT1 = liveFloorRes.body.floorTables.find((t) => t.id === t1.id);
    assert.ok(liveT1.openSession);
    assert.equal(liveT1.openSession.runningTotal, 630);
    const livePasta = liveT1.openSession.orders[0].items.find(
      (i) => i.menuItem.name === 'Penne Alfredo'
    );
    assert.ok(livePasta);
    assert.equal(livePasta.kdsStatus, 'QUEUED');

    // Merge T02 into T01
    const mergeRes = await request(app)
      .post('/api/tables/merge')
      .set(authHeader(manager))
      .send({ primaryTableId: t1.id, sourceTableIds: [t2.id] });
    assert.equal(mergeRes.status, 200);

    // Add a pending QR order -> closing must return 400 UNSERVED_ITEMS_EXIST
    const pendingRes = await request(app)
      .post('/api/orders')
      .send({
        sessionId,
        items: [{ menuItemId: coldCoffee.id, quantity: 1 }],
      });
    assert.equal(pendingRes.status, 201);

    const blockedPending = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(waiter))
      .send({ method: 'UPI' });
    assert.equal(blockedPending.status, 400);
    assert.equal(blockedPending.body.code, 'UNSERVED_ITEMS_EXIST');

    // Accept pending order, move Pasta to PREPARING, check still blocked with 400
    const acceptRes = await request(app)
      .patch(`/api/orders/${pendingRes.body.id}/accept`)
      .set(authHeader(waiter));
    const pendingCoffeeItemId = acceptRes.body.items[0].id;

    await request(app)
      .patch(`/api/kds/items/${pastaItemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'PREPARING' });

    const blockedPreparing = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(waiter))
      .send({ method: 'UPI' });
    assert.equal(blockedPreparing.status, 400);
    assert.equal(blockedPreparing.body.code, 'UNSERVED_ITEMS_EXIST');

    // Move Pasta to READY (still blocked until SERVED)
    await request(app)
      .patch(`/api/kds/items/${pastaItemId}/status`)
      .set(authHeader(kitchen))
      .send({ status: 'READY' });

    const blockedReady = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(waiter))
      .send({ method: 'UPI' });
    assert.equal(blockedReady.status, 400);
    assert.equal(blockedReady.body.code, 'UNSERVED_ITEMS_EXIST');

    // Mark Pasta SERVED, first Cold Coffee SERVED, and cancel second Cold Coffee with PIN
    await request(app)
      .patch(`/api/order-items/${pastaItemId}/serve`)
      .set(authHeader(waiter));
    await request(app)
      .patch(`/api/order-items/${coffeeItemId}/serve`)
      .set(authHeader(waiter));
    await request(app)
      .patch(`/api/order-items/${pendingCoffeeItemId}/cancel`)
      .set(authHeader(waiter))
      .send({ pin: '1234', cancelReason: 'Guest declined' });

    emittedEvents = [];
    const closeRes = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(manager))
      .send({ method: 'UPI' });
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.body.session.status, 'CLOSED');
    assert.equal(closeRes.body.payment.method, 'UPI');
    assert.equal(closeRes.body.payment.poolTotal, 0);
    // 2*240 + 1*120 = 600 foodTotal, 5% GST = 30, grandTotal = 630
    assert.equal(closeRes.body.payment.foodTotal, 600);
    assert.equal(closeRes.body.payment.taxAmount, 30);
    assert.equal(closeRes.body.payment.grandTotal, 630);
    assert.deepEqual(closeRes.body.unmergedTableIds, [t2.id]);

    // Merged child T02 unlinked & both T01, T02 are FREE on waiter floor dashboard
    const refreshedT2 = await prisma.table.findUnique({ where: { id: t2.id } });
    assert.equal(refreshedT2.mergedIntoTableId, null);

    const floorRes = await request(app).get('/api/waiter/orders').set(authHeader(waiter));
    assert.equal(floorRes.status, 200);
    assert.ok(floorRes.body.floorTables.every((t) => t.state === 'FREE'));

    // Socket events emitted
    assert.ok(
      emittedEvents.some(
        (e) => e.event === 'floor_updated' && e.payload.type === 'SESSION_CLOSED'
      )
    );
    assert.ok(
      emittedEvents.some(
        (e) =>
          e.room === `session_${sessionId}` &&
          e.event === 'session_updated' &&
          e.payload.type === 'SESSION_CLOSED'
      )
    );

    // Waiter blocked from GET /api/admin/dashboard
    const waiterDashForbidden = await request(app)
      .get('/api/admin/dashboard')
      .set(authHeader(waiter));
    assert.equal(waiterDashForbidden.status, 403);

    // Manager views Operations Dashboard
    const dashRes = await request(app).get('/api/admin/dashboard').set(authHeader(manager));
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.body.todayRevenue, 630);
    assert.equal(dashRes.body.todayTaxCollected, 30);
    assert.equal(dashRes.body.todayCompletedSessions, 1);
    assert.equal(dashRes.body.activeTablesCount, 0);
    assert.equal(dashRes.body.totalTablesCount, 2);
    assert.equal(dashRes.body.paymentBreakdown.UPI, 630);
    assert.equal(dashRes.body.topSellingItems.length, 2);
    assert.equal(dashRes.body.recentClosedSessions.length, 1);
    assert.equal(dashRes.body.recentClosedSessions[0].tableCode, 'T01');
    assert.equal(dashRes.body.recentClosedSessions[0].grandTotal, 630);
  });

  it('updates cafe printer settings and returns printable receipts for OPEN and CLOSED sessions', async () => {
    const owner = await createStaffFixture({
      cafeId: cafe.id,
      name: 'Owner Test',
      phone: '9999999999',
      role: 'OWNER',
    });

    // Reject invalid printerPaperWidth
    const badPrint = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({ printerPaperWidth: 'LETTER_INVALID' });
    assert.equal(badPrint.status, 400);

    // Update printer settings & GSTIN as OWNER
    const updateRes = await request(app)
      .put('/api/admin/cafe')
      .set(authHeader(owner))
      .send({
        upiId: 'cuebrew@okaxis',
        gstin: '27ABCDE1234F1Z5',
        printerPaperWidth: 'THERMAL_58MM',
        printerHeaderText: 'Fresh Brews & Snooker!',
        printerFooterText: 'WiFi: CueBrew / Pass: 1234',
        autoPrintOnClose: true,
        gstEnabled: true,
      });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.gstin, '27ABCDE1234F1Z5');
    assert.equal(updateRes.body.printerPaperWidth, 'THERMAL_58MM');
    assert.equal(updateRes.body.autoPrintOnClose, true);

    // Place direct-serve order on T01 (pro-forma OPEN receipt)
    const orderRes = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: t1.id,
        customerName: 'Riya',
        customerPhone: '9444444444',
        autoAccept: true,
        items: [{ menuItemId: coldCoffee.id, quantity: 2 }],
      });
    assert.equal(orderRes.status, 201);
    const sessionId = orderRes.body.sessionId;
    const itemId = orderRes.body.items[0].id;

    // Open pro-forma receipt
    const proformaRes = await request(app)
      .get(`/api/sessions/${sessionId}/receipt`)
      .set(authHeader(waiter));
    assert.equal(proformaRes.status, 200);
    assert.equal(proformaRes.body.isClosed, false);
    assert.equal(proformaRes.body.cafe.gstin, '27ABCDE1234F1Z5');
    assert.equal(proformaRes.body.cafe.printerPaperWidth, 'THERMAL_58MM');
    assert.equal(proformaRes.body.cafe.autoPrintOnClose, true);
    assert.equal(proformaRes.body.items.length, 1);
    assert.equal(proformaRes.body.items[0].lineTotal, 240);
    assert.equal(proformaRes.body.totals.foodSubtotal, 240);
    assert.equal(proformaRes.body.totals.grandTotal, 252); // +5% GST = 12
    assert.ok(proformaRes.body.receiptNumber.startsWith('INV-'));
    assert.ok(proformaRes.body.upiQrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(
      proformaRes.body.upiUri.includes(`tn=${encodeURIComponent(`Bill ${proformaRes.body.receiptNumber} (T01)`)}`)
    );

    // Serve item & close session
    await request(app).patch(`/api/order-items/${itemId}/serve`).set(authHeader(waiter));
    const closeRes = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(manager))
      .send({ method: 'CASH' });
    assert.equal(closeRes.status, 200);

    // Closed tax invoice receipt
    const finalRes = await request(app)
      .get(`/api/sessions/${sessionId}/receipt`)
      .set(authHeader(manager));
    assert.equal(finalRes.status, 200);
    assert.equal(finalRes.body.isClosed, true);
    assert.equal(finalRes.body.totals.paymentMethod, 'CASH');
    assert.equal(finalRes.body.totals.grandTotal, 252);
  });

  it('requires PIN + reason when reducing ACCEPTED item quantity, restores recipe stock, and honors Idempotency-Key on session close', async () => {
    // Attach raw ingredient + recipe to Pasta (150g per serving, initial stock 1000g)
    const flour = await prisma.inventoryItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Pasta Flour Test',
        unit: 'GRAM',
        currentStock: 1000,
        lowStockThreshold: 100,
      },
    });
    await prisma.menuItemIngredient.create({
      data: {
        menuItemId: pasta.id,
        inventoryItemId: flour.id,
        quantityUsed: 150,
      },
    });

    const directOrder = await request(app)
      .post('/api/orders')
      .set(authHeader(waiter))
      .send({
        tableId: t1.id,
        customerName: 'Sanya',
        customerPhone: '9222222222',
        autoAccept: true,
        items: [{ menuItemId: pasta.id, quantity: 3 }], // deducts 450g -> 550g left
      });
    assert.equal(directOrder.status, 201);
    const pastaItemId = directOrder.body.items[0].id;
    const sessionId = directOrder.body.sessionId;

    const afterOrderFlour = await prisma.inventoryItem.findUnique({ where: { id: flour.id } });
    assert.equal(Number(afterOrderFlour.currentStock), 550);

    // Reducing qty from 3 -> 1 without PIN must fail with 403 PIN_REQUIRED_FOR_REDUCTION
    const missingPinRes = await request(app)
      .patch(`/api/orders/${directOrder.body.id}/items`)
      .set(authHeader(waiter))
      .send({
        updateItems: [{ orderItemId: pastaItemId, quantity: 1 }],
      });
    assert.equal(missingPinRes.status, 403);
    assert.equal(missingPinRes.body.code, 'PIN_REQUIRED_FOR_REDUCTION');

    // Wrong 4-digit PIN must also fail with 403 PIN_REQUIRED_FOR_REDUCTION
    const wrongPinRes = await request(app)
      .patch(`/api/orders/${directOrder.body.id}/items`)
      .set(authHeader(waiter))
      .send({
        updateItems: [{ orderItemId: pastaItemId, quantity: 1 }],
        pin: '9999',
        reason: 'Wrong PIN attempt',
      });
    assert.equal(wrongPinRes.status, 403);
    assert.equal(wrongPinRes.body.code, 'PIN_REQUIRED_FOR_REDUCTION');

    // Valid PIN without reason must fail with 400 REASON_REQUIRED
    const missingReasonRes = await request(app)
      .patch(`/api/orders/${directOrder.body.id}/items`)
      .set(authHeader(waiter))
      .send({
        updateItems: [{ orderItemId: pastaItemId, quantity: 1 }],
        pin: '1234',
      });
    assert.equal(missingReasonRes.status, 400);
    assert.equal(missingReasonRes.body.code, 'REASON_REQUIRED');

    // Valid PIN + reason reduces qty 3 -> 1, logs audit, and restores 2*150g = +300g (850g)
    const reduceRes = await request(app)
      .patch(`/api/orders/${directOrder.body.id}/items`)
      .set(authHeader(waiter))
      .send({
        updateItems: [{ orderItemId: pastaItemId, quantity: 1 }],
        pin: '1234',
        reason: 'Guest changed mind',
      });
    assert.equal(reduceRes.status, 200);
    assert.equal(reduceRes.body.items[0].quantity, 1);

    const afterReduceFlour = await prisma.inventoryItem.findUnique({ where: { id: flour.id } });
    assert.equal(Number(afterReduceFlour.currentStock), 850);

    const restockTx = await prisma.inventoryTransaction.findFirst({
      where: {
        inventoryItemId: flour.id,
        type: 'CANCEL_RESTOCK',
      },
    });
    assert.ok(restockTx);
    assert.equal(restockTx.quantityChange, 300);

    const qtyAudit = await prisma.auditLog.findFirst({
      where: {
        cafeId: cafe.id,
        action: 'ORDER_ITEM_QTY_REDUCED',
        entityId: pastaItemId,
      },
    });
    assert.ok(qtyAudit);

    // Serve remaining item & verify Idempotency-Key on session close
    await request(app).patch(`/api/order-items/${pastaItemId}/serve`).set(authHeader(waiter));
    const closeKey = 'idem-close-session-001';
    const closeFirst = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(manager))
      .set('Idempotency-Key', closeKey)
      .send({ method: 'UPI' });
    assert.equal(closeFirst.status, 200);

    const closeReplay = await request(app)
      .post(`/api/sessions/${sessionId}/close`)
      .set(authHeader(manager))
      .set('Idempotency-Key', closeKey)
      .send({ method: 'UPI' });
    assert.equal(closeReplay.status, 200);
    assert.equal(closeReplay.body.payment.id, closeFirst.body.payment.id);
  });
});
