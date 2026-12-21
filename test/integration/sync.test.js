const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const {
  prisma,
  resetTestDb,
  createCafeFixture,
  createStaffFixture,
} = require("../helpers/testDb");
const { createApp } = require("../../src/app");
const { pushPendingEvents } = require("../../src/sync/syncWorker");

describe("Sync endpoints", () => {
  const app = createApp();
  let cafe;
  let user;

  beforeEach(async () => {
    await resetTestDb();
    cafe = await createCafeFixture({ hubApiKey: "sync-test-key" });
    user = await createStaffFixture({ cafeId: cafe.id, phone: "9000000001" });
  });

  after(async () => {
    try {
      await resetTestDb();
    } finally {
      await prisma.$disconnect();
    }
  });

  it("acknowledges duplicate idempotency keys without creating duplicate events", async () => {
    const event = {
      entityType: "ATTENDANCE",
      entityId: "attendance-1",
      action: "UPSERT",
      payload: {
        id: "attendance-1",
        cafeId: cafe.id,
        userId: user.id,
        clockInAt: new Date().toISOString(),
        isLate: false,
        status: "PRESENT",
      },
      idempotencyKey: "attendance-1-clocked-in",
    };

    const response = await request(app)
      .post("/api/sync/push")
      .set("X-Hub-Api-Key", cafe.hubApiKey)
      .send({ events: [event, event] });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.acceptedKeys, [
      event.idempotencyKey,
      event.idempotencyKey,
    ]);
    assert.equal(
      await prisma.syncOutbox.count({
        where: { idempotencyKey: event.idempotencyKey },
      }),
      1,
    );
  });

  it("pulls changed cafe configuration without disclosing the hub API key", async () => {
    const item = await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: "Sync item",
        category: "Drinks",
        variants: { create: { name: "Regular", price: 4 } },
      },
      include: { variants: true },
    });
    const table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: "SYNC-1" },
    });

    const response = await request(app)
      .get("/api/sync/pull")
      .query({ since: new Date(0).toISOString() })
      .set("X-Hub-Api-Key", cafe.hubApiKey);

    assert.equal(response.status, 200);
    assert.equal(response.body.cafeId, cafe.id);
    assert.equal(response.body.cafe.hubApiKey, undefined);
    assert.equal(
      response.body.menuItems.some((row) => row.id === item.id),
      true,
    );
    assert.equal(
      response.body.menuVariants.some((row) => row.menuItemId === item.id),
      true,
    );
    assert.equal(
      response.body.tables.some((row) => row.id === table.id),
      true,
    );
    assert.equal(
      response.body.users.some((row) => row.id === user.id),
      true,
    );
  });

  it("upserts pushed orders and their session/customer records by UUID", async () => {
    const table = await prisma.table.create({
      data: { cafeId: cafe.id, tableCode: "ORDER-SYNC" },
    });
    const menuItem = await prisma.menuItem.create({
      data: { cafeId: cafe.id, name: "Cloud item", category: "Food" },
    });
    const customer = {
      id: "sync-customer-1",
      name: "Sync Guest",
      phone: "9000000011",
      poolWalletMinutes: 0,
      loyaltyPoints: 0,
      isVerified: false,
    };
    const session = {
      id: "sync-session-1",
      tableId: table.id,
      isTakeaway: false,
      primaryCustomerId: customer.id,
      status: "OPEN",
      openedAt: new Date().toISOString(),
      closedAt: null,
    };
    const event = {
      entityType: "ORDER",
      entityId: "sync-order-1",
      action: "UPSERT",
      idempotencyKey: "sync-order-1-created",
      payload: {
        order: {
          id: "sync-order-1",
          sessionId: session.id,
          orderedByCustomerId: customer.id,
          status: "PENDING_WAITER",
          createdAt: new Date().toISOString(),
        },
        session,
        customer,
        orderedByCustomer: customer,
        items: [
          {
            id: "sync-order-item-1",
            menuItemId: menuItem.id,
            quantity: 1,
            unitPrice: 12,
            taxPercentage: 0,
            kdsStatus: "QUEUED",
            addons: [],
          },
        ],
      },
    };

    const response = await request(app)
      .post("/api/sync/push")
      .set("X-Hub-Api-Key", cafe.hubApiKey)
      .send({ events: [event] });

    assert.equal(response.status, 200);
    assert.equal(
      (await prisma.order.findUnique({ where: { id: event.entityId } }))
        .sessionId,
      session.id,
    );
    assert.equal(
      await prisma.orderItem.count({ where: { orderId: event.entityId } }),
      1,
    );
  });

  it("marks only acknowledged worker events as synced", async () => {
    const event = await prisma.syncOutbox.create({
      data: {
        cafeId: cafe.id,
        entityType: "ATTENDANCE",
        entityId: "worker-attendance-1",
        action: "UPSERT",
        payload: { id: "worker-attendance-1" },
        idempotencyKey: "worker-accepted-1",
      },
    });
    const previousUrl = process.env.CLOUD_SYNC_URL;
    const previousKey = process.env.HUB_API_KEY;
    const previousFetch = global.fetch;
    process.env.CLOUD_SYNC_URL = "https://cloud.example.test";
    process.env.HUB_API_KEY = "worker-test-key";
    global.fetch = async (_url, options) => {
      assert.equal(options.headers["X-Hub-Api-Key"], "worker-test-key");
      return {
        ok: true,
        json: async () => ({ acceptedKeys: [event.idempotencyKey] }),
      };
    };

    try {
      await pushPendingEvents();
      const saved = await prisma.syncOutbox.findUnique({
        where: { id: event.id },
      });
      assert.equal(saved.status, "SYNCED");
      assert.ok(saved.syncedAt);
    } finally {
      global.fetch = previousFetch;
      if (previousUrl === undefined) delete process.env.CLOUD_SYNC_URL;
      else process.env.CLOUD_SYNC_URL = previousUrl;
      if (previousKey === undefined) delete process.env.HUB_API_KEY;
      else process.env.HUB_API_KEY = previousKey;
    }
  });

  it("leaves worker events pending and records an attempt when cloud is offline", async () => {
    const event = await prisma.syncOutbox.create({
      data: {
        cafeId: cafe.id,
        entityType: "ATTENDANCE",
        entityId: "worker-attendance-2",
        action: "UPSERT",
        payload: { id: "worker-attendance-2" },
        idempotencyKey: "worker-offline-1",
      },
    });
    const previousUrl = process.env.CLOUD_SYNC_URL;
    const previousKey = process.env.HUB_API_KEY;
    const previousFetch = global.fetch;
    process.env.CLOUD_SYNC_URL = "https://cloud.example.test";
    process.env.HUB_API_KEY = "worker-test-key";
    global.fetch = async () => {
      throw new Error("offline");
    };

    try {
      await pushPendingEvents();
      const saved = await prisma.syncOutbox.findUnique({
        where: { id: event.id },
      });
      assert.equal(saved.status, "PENDING");
      assert.equal(saved.attempts, 1);
      assert.match(saved.lastError, /offline/);
    } finally {
      global.fetch = previousFetch;
      if (previousUrl === undefined) delete process.env.CLOUD_SYNC_URL;
      else process.env.CLOUD_SYNC_URL = previousUrl;
      if (previousKey === undefined) delete process.env.HUB_API_KEY;
      else process.env.HUB_API_KEY = previousKey;
    }
  });
});
