const { describe, it, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");

const { prisma, resetTestDb, createCafeFixture } = require("../helpers/testDb");
const { createApp } = require("../../src/app");

describe("Sync endpoints", () => {
  const app = createApp();
  let cafe;

  beforeEach(async () => {
    await resetTestDb();
    cafe = await createCafeFixture({ hubApiKey: "sync-test-key" });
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
      entityType: "ORDER",
      entityId: "order-1",
      action: "UPSERT",
      payload: { id: "order-1" },
      idempotencyKey: "order-1-created",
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
});
