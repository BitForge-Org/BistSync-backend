const express = require("express");
const prisma = require("../config/db");
const AppError = require("../common/errors/AppError");
const asyncHandler = require("../common/utils/asyncHandler");

const router = express.Router();
const entityFields = {
  PAYMENT: [
    "id",
    "sessionId",
    "foodTotal",
    "poolTotal",
    "taxAmount",
    "discountAmount",
    "discountReason",
    "loyaltyDiscountAmount",
    "loyaltyPointsEarned",
    "loyaltyPointsRedeemed",
    "roundOffAmount",
    "grandTotal",
    "method",
    "refundedAmount",
    "refundReason",
    "refundedAt",
    "paidAt",
  ],
  POOL_LOG: [
    "id",
    "sessionId",
    "billingMode",
    "startTime",
    "endTime",
    "allocatedMins",
    "actualMinsUsed",
    "billedAmount",
    "alertTriggered",
  ],
  CASH_SHIFT: [
    "id",
    "cafeId",
    "openedByUserId",
    "closedByUserId",
    "status",
    "openingFloat",
    "expectedCash",
    "actualCountedCash",
    "variance",
    "closingNotes",
    "openedAt",
    "closedAt",
  ],
  EXPENSE: [
    "id",
    "cafeId",
    "category",
    "amount",
    "paymentMethod",
    "vendorName",
    "notes",
    "billDate",
    "deductFromCashShift",
    "cashShiftId",
    "createdByUserId",
    "createdAt",
  ],
  ATTENDANCE: [
    "id",
    "cafeId",
    "userId",
    "clockInAt",
    "clockOutAt",
    "clockInIp",
    "clockInLat",
    "clockInLng",
    "isLate",
    "totalMinutes",
    "status",
    "notes",
    "createdAt",
  ],
};
const dateFields = new Set([
  "createdAt",
  "paidAt",
  "refundedAt",
  "startTime",
  "endTime",
  "openedAt",
  "closedAt",
  "billDate",
  "clockInAt",
  "clockOutAt",
  "servedAt",
]);

const pickFields = (value, fields) => {
  const data = {};
  for (const field of fields) {
    if (value[field] === undefined) continue;
    const fieldValue = value[field];
    if (dateFields.has(field) && fieldValue !== null) {
      const date = new Date(fieldValue);
      if (Number.isNaN(date.getTime())) {
        throw new AppError(
          `Invalid ${field} in sync payload`,
          400,
          "INVALID_SYNC_EVENT",
        );
      }
      data[field] = date;
    } else {
      data[field] = fieldValue;
    }
  }
  return data;
};

const assertUserBelongsToCafe = async (tx, userId, cafeId) => {
  if (!userId) return;
  const user = await tx.user.findFirst({
    where: { id: userId, cafeId },
    select: { id: true },
  });
  if (!user)
    throw new AppError(
      "Sync event references a user outside this cafe",
      400,
      "INVALID_SYNC_EVENT",
    );
};

const assertSessionBelongsToCafe = async (tx, sessionId, cafeId) => {
  const session = await tx.session.findFirst({
    where: { id: sessionId, cafeId },
    select: { id: true },
  });
  if (!session)
    throw new AppError(
      "Sync event references a session outside this cafe",
      400,
      "INVALID_SYNC_EVENT",
    );
};

const assertCashShiftBelongsToCafe = async (tx, shiftId, cafeId) => {
  if (!shiftId) return;
  const shift = await tx.cashShift.findFirst({
    where: { id: shiftId, cafeId },
    select: { id: true },
  });
  if (!shift)
    throw new AppError(
      "Sync event references a cash shift outside this cafe",
      400,
      "INVALID_SYNC_EVENT",
    );
};

const upsertCustomer = async (tx, cafeId, customer) => {
  const existing = await tx.customer.findUnique({
    where: { id: customer.id },
    select: { cafeId: true },
  });
  if (existing && existing.cafeId !== cafeId) {
    throw new AppError(
      "Order sync customer belongs to another cafe",
      403,
      "SYNC_TENANT_MISMATCH",
    );
  }
  await tx.customer.upsert({
    where: { id: customer.id },
    create: {
      id: customer.id,
      cafeId,
      name: customer.name,
      phone: customer.phone,
      poolWalletMinutes: customer.poolWalletMinutes || 0,
      loyaltyPoints: customer.loyaltyPoints || 0,
      isVerified: customer.isVerified || false,
      createdAt: customer.createdAt ? new Date(customer.createdAt) : new Date(),
    },
    update: {
      name: customer.name,
      phone: customer.phone,
      poolWalletMinutes: customer.poolWalletMinutes || 0,
      loyaltyPoints: customer.loyaltyPoints || 0,
      isVerified: customer.isVerified || false,
    },
  });
};

const upsertOrder = async (tx, cafeId, event) => {
  const payload = event.payload || {};
  const order = payload.order || payload;
  const session = payload.session;
  const customer = payload.customer || session?.primaryCustomer;
  const orderedByCustomer =
    payload.orderedByCustomer ||
    (order.orderedByCustomerId === customer?.id ? customer : null);
  if (
    order.id !== event.entityId ||
    !session?.id ||
    !customer?.id ||
    !orderedByCustomer?.id
  ) {
    throw new AppError(
      "Order sync payload is incomplete",
      400,
      "INVALID_SYNC_EVENT",
    );
  }
  if (order.sessionId && order.sessionId !== session.id) {
    throw new AppError(
      "Order session does not match sync payload",
      400,
      "INVALID_SYNC_EVENT",
    );
  }
  await upsertCustomer(tx, cafeId, customer);
  if (orderedByCustomer.id !== customer.id)
    await upsertCustomer(tx, cafeId, orderedByCustomer);
  const existingSession = await tx.session.findUnique({
    where: { id: session.id },
    select: { cafeId: true },
  });
  if (existingSession && existingSession.cafeId !== cafeId) {
    throw new AppError(
      "Order sync session belongs to another cafe",
      403,
      "SYNC_TENANT_MISMATCH",
    );
  }
  if (session.tableId) {
    const table = await tx.table.findFirst({
      where: { id: session.tableId, cafeId },
      select: { id: true },
    });
    if (!table)
      throw new AppError(
        "Order sync table belongs to another cafe",
        400,
        "INVALID_SYNC_EVENT",
      );
  }

  await tx.session.upsert({
    where: { id: session.id },
    create: {
      id: session.id,
      cafeId,
      tableId: session.tableId || null,
      isTakeaway: session.isTakeaway || false,
      takeawayCode: session.takeawayCode || null,
      primaryCustomerId: customer.id,
      status: session.status,
      openedAt: new Date(session.openedAt),
      closedAt: session.closedAt ? new Date(session.closedAt) : null,
    },
    update: {
      tableId: session.tableId || null,
      isTakeaway: session.isTakeaway || false,
      takeawayCode: session.takeawayCode || null,
      status: session.status,
      closedAt: session.closedAt ? new Date(session.closedAt) : null,
    },
  });

  const orderData = pickFields(order, [
    "id",
    "sessionId",
    "orderedByCustomerId",
    "status",
    "cancelReason",
    "createdAt",
  ]);
  orderData.sessionId = session.id;
  orderData.orderedByCustomerId = orderedByCustomer.id;
  if (!orderData.createdAt) orderData.createdAt = new Date();
  await tx.order.upsert({
    where: { id: event.entityId },
    create: orderData,
    update: Object.fromEntries(
      Object.entries(orderData).filter(
        ([key]) => key !== "id" && key !== "createdAt",
      ),
    ),
  });

  for (const item of payload.items || order.items || []) {
    const itemData = pickFields(item, [
      "id",
      "menuItemId",
      "menuVariantId",
      "quantity",
      "unitPrice",
      "taxPercentage",
      "notes",
      "kdsStatus",
      "servedByUserId",
      "servedAt",
    ]);
    if (!itemData.id || !itemData.menuItemId) {
      throw new AppError(
        "Order item sync payload is incomplete",
        400,
        "INVALID_SYNC_EVENT",
      );
    }
    const [existingItem, menuItem] = await Promise.all([
      tx.orderItem.findUnique({
        where: { id: itemData.id },
        select: {
          orderId: true,
          order: { select: { session: { select: { cafeId: true } } } },
        },
      }),
      tx.menuItem.findFirst({
        where: { id: itemData.menuItemId, cafeId },
        select: { id: true },
      }),
    ]);
    if (
      existingItem &&
      (existingItem.orderId !== event.entityId ||
        existingItem.order.session.cafeId !== cafeId)
    ) {
      throw new AppError(
        "Order item sync id belongs to another cafe",
        403,
        "SYNC_TENANT_MISMATCH",
      );
    }
    if (!menuItem)
      throw new AppError(
        "Order item references a menu item outside this cafe",
        400,
        "INVALID_SYNC_EVENT",
      );
    if (itemData.menuVariantId) {
      const variant = await tx.menuVariant.findFirst({
        where: { id: itemData.menuVariantId, menuItemId: itemData.menuItemId },
        select: { id: true },
      });
      if (!variant)
        throw new AppError(
          "Order item references an invalid menu variant",
          400,
          "INVALID_SYNC_EVENT",
        );
    }
    itemData.orderId = event.entityId;
    await tx.orderItem.upsert({
      where: { id: itemData.id },
      create: itemData,
      update: Object.fromEntries(
        Object.entries(itemData).filter(
          ([key]) => key !== "id" && key !== "orderId",
        ),
      ),
    });
    await tx.orderItemAddon.deleteMany({ where: { orderItemId: itemData.id } });
    const addons = item.addons || [];
    if (addons.length) {
      const addonIds = addons.map((addon) => addon.cafeAddonId);
      const cafeAddons = await tx.cafeAddon.findMany({
        where: { id: { in: addonIds }, cafeId },
        select: { id: true },
      });
      if (cafeAddons.length !== addonIds.length) {
        throw new AppError(
          "Order item references an addon outside this cafe",
          400,
          "INVALID_SYNC_EVENT",
        );
      }
      await tx.orderItemAddon.createMany({
        data: addons.map((addon) => ({
          id: addon.id,
          orderItemId: itemData.id,
          cafeAddonId: addon.cafeAddonId,
          unitPrice: addon.unitPrice,
        })),
      });
    }
  }
};

const applyEvent = async (tx, cafeId, event) => {
  if (event.entityType === "ORDER") {
    if (event.action === "DELETE") {
      await tx.order.deleteMany({
        where: { id: event.entityId, session: { cafeId } },
      });
      return;
    }
    await upsertOrder(tx, cafeId, event);
    return;
  }

  if (event.entityType === "REFUND") {
    if (event.action === "DELETE")
      throw new AppError(
        "Refund delete events are not supported",
        400,
        "INVALID_SYNC_EVENT",
      );
    const paymentId = event.payload.paymentId || event.entityId;
    const payment = await tx.payment.findFirst({
      where: { id: paymentId, session: { cafeId } },
      select: { id: true },
    });
    if (!payment)
      throw new AppError(
        "Refund references a payment outside this cafe",
        400,
        "INVALID_SYNC_EVENT",
      );
    await tx.payment.update({
      where: { id: paymentId },
      data: {
        refundedAmount: event.payload.refundedAmount,
        refundReason: event.payload.refundReason,
        refundedAt: event.payload.refundedAt
          ? new Date(event.payload.refundedAt)
          : new Date(),
      },
    });
    return;
  }

  const delegates = {
    PAYMENT: { model: tx.payment, relation: { session: { cafeId } } },
    POOL_LOG: { model: tx.poolLog, relation: { session: { cafeId } } },
    CASH_SHIFT: { model: tx.cashShift, relation: { cafeId } },
    EXPENSE: { model: tx.cafeExpense, relation: { cafeId } },
    ATTENDANCE: { model: tx.staffAttendance, relation: { cafeId } },
  };
  const config = delegates[event.entityType];
  if (!config)
    throw new AppError(
      "Unsupported sync entity type",
      400,
      "INVALID_SYNC_EVENT",
    );

  if (event.action === "DELETE") {
    await config.model.deleteMany({
      where: { id: event.entityId, ...config.relation },
    });
    return;
  }

  const data = pickFields(event.payload || {}, entityFields[event.entityType]);
  if (data.id !== event.entityId)
    throw new AppError(
      "Sync payload id does not match entityId",
      400,
      "INVALID_SYNC_EVENT",
    );
  if ("cafeId" in data) data.cafeId = cafeId;
  if (event.entityType === "PAYMENT" || event.entityType === "POOL_LOG") {
    await assertSessionBelongsToCafe(tx, data.sessionId, cafeId);
  }
  if (event.entityType === "CASH_SHIFT") {
    await assertUserBelongsToCafe(tx, data.openedByUserId, cafeId);
    await assertUserBelongsToCafe(tx, data.closedByUserId, cafeId);
  }
  if (event.entityType === "EXPENSE") {
    await assertUserBelongsToCafe(tx, data.createdByUserId, cafeId);
    await assertCashShiftBelongsToCafe(tx, data.cashShiftId, cafeId);
  }
  if (event.entityType === "ATTENDANCE") {
    await assertUserBelongsToCafe(tx, data.userId, cafeId);
  }

  const existing = await config.model.findUnique({
    where: { id: event.entityId },
    select: { id: true },
  });
  if (existing) {
    const scoped = await config.model.findFirst({
      where: { id: event.entityId, ...config.relation },
      select: { id: true },
    });
    if (!scoped)
      throw new AppError(
        "Sync event id belongs to another cafe",
        403,
        "SYNC_TENANT_MISMATCH",
      );
  }
  await config.model.upsert({
    where: { id: event.entityId },
    create: data,
    update: Object.fromEntries(
      Object.entries(data).filter(([key]) => key !== "id" && key !== "cafeId"),
    ),
  });
};

const requireHubApiKey = asyncHandler(async (req, _res, next) => {
  const apiKey = req.header("X-Hub-Api-Key");
  if (!apiKey) {
    throw new AppError(
      "X-Hub-Api-Key header is required",
      401,
      "HUB_API_KEY_REQUIRED",
    );
  }
  const cafe = await prisma.cafe.findUnique({
    where: { hubApiKey: String(apiKey).trim() },
  });
  if (!cafe) {
    throw new AppError("Invalid Hub API Key", 401, "INVALID_HUB_API_KEY");
  }
  req.hubCafe = cafe;
  next();
});

// POST /api/sync/push
router.post(
  "/push",
  requireHubApiKey,
  asyncHandler(async (req, res) => {
    const events = req.body?.events;
    if (!Array.isArray(events) || events.length > 50) {
      throw new AppError(
        "events must be an array containing at most 50 items",
        400,
        "INVALID_SYNC_BATCH",
      );
    }
    const cafeId = req.hubCafe.id;
    const acceptedKeys = [];

    await prisma.$transaction(async (tx) => {
      for (const evt of events) {
        const key = evt?.idempotencyKey;
        if (
          !key ||
          !evt?.entityType ||
          !evt?.entityId ||
          !["UPSERT", "DELETE"].includes(evt.action)
        ) {
          throw new AppError(
            "Sync event is missing required fields",
            400,
            "INVALID_SYNC_EVENT",
          );
        }

        const existing = await tx.syncOutbox.findUnique({
          where: { idempotencyKey: String(key) },
          select: { id: true },
        });

        if (existing) {
          // Duplicate idempotencyKey: safely skip and acknowledge
          acceptedKeys.push(key);
          continue;
        }

        await applyEvent(tx, cafeId, evt);
        await tx.syncOutbox.create({
          data: {
            cafeId,
            entityType: String(evt.entityType),
            entityId: String(evt.entityId),
            action: evt.action === "DELETE" ? "DELETE" : "UPSERT",
            payload: evt.payload || {},
            idempotencyKey: String(key),
            status: "SYNCED",
            syncedAt: new Date(),
          },
        });
        acceptedKeys.push(key);
      }
    });

    res.json({ acceptedKeys, count: acceptedKeys.length });
  }),
);

// GET /api/sync/pull?since=<ISO>
router.get(
  "/pull",
  requireHubApiKey,
  asyncHandler(async (req, res) => {
    const cafeId = req.hubCafe.id;
    const sinceDate = req.query.since
      ? new Date(String(req.query.since))
      : new Date(0);
    if (Number.isNaN(sinceDate.getTime())) {
      throw new AppError(
        "since must be a valid ISO date",
        400,
        "INVALID_SYNC_CURSOR",
      );
    }

    const [rawCafe, menuItems, menuVariants, tables, users] = await Promise.all(
      [
        prisma.cafe.findUnique({ where: { id: cafeId } }),
        prisma.menuItem.findMany({
          where: { cafeId, updatedAt: { gt: sinceDate } },
        }),
        prisma.menuVariant.findMany({
          where: { menuItem: { cafeId }, updatedAt: { gt: sinceDate } },
        }),
        prisma.table.findMany({
          where: { cafeId, updatedAt: { gt: sinceDate } },
        }),
        prisma.user.findMany({
          where: { cafeId, updatedAt: { gt: sinceDate } },
          select: {
            id: true,
            name: true,
            phone: true,
            role: true,
            isActive: true,
            planLocked: true,
            allowAnyNetwork: true,
            expectedShiftStart: true,
            expectedShiftEnd: true,
            requireClockInToOperate: true,
            updatedAt: true,
          },
        }),
      ],
    );
    const { hubApiKey: _hubApiKey, ...cafe } = rawCafe || {};

    res.json({
      pulledAt: new Date().toISOString(),
      cafeId,
      cafe: cafe.updatedAt && cafe.updatedAt > sinceDate ? cafe : null,
      menuItems,
      menuVariants,
      tables,
      users,
    });
  }),
);

module.exports = router;
