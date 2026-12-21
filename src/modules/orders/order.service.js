const crypto = require("crypto");
const QRCode = require("qrcode");
const prisma = require("../../config/db");
const AppError = require("../../common/errors/AppError");
const { recordAudit } = require("../../common/services/audit.service");
const { assertTableGeofence } = require("../../common/utils/geo");
const inventoryService = require("../inventory/inventory.service");
const { enqueueSyncEvent } = require("../../sync/outbox");

const ORDER_INCLUDE = {
  orderedByCustomer: { select: { id: true, name: true, phone: true } },
  session: {
    select: {
      id: true,
      cafeId: true,
      status: true,
      isTakeaway: true,
      takeawayCode: true,
      table: { select: { id: true, tableCode: true, type: true } },
      primaryCustomer: { select: { id: true, name: true, phone: true } },
    },
  },
  items: {
    include: {
      menuItem: {
        select: {
          id: true,
          name: true,
          category: true,
          dietType: true,
          imageUrl: true,
          requiresKitchen: true,
        },
      },
      menuVariant: { select: { id: true, name: true, price: true } },
      servedByUser: { select: { id: true, name: true, role: true } },
      addons: {
        include: {
          cafeAddon: { select: { id: true, name: true, category: true } },
        },
      },
    },
  },
};

const enqueueOrderSyncEvent = async (
  tx,
  cafeId,
  orderId,
  action = "UPSERT",
) => {
  if (action === "DELETE") {
    return enqueueSyncEvent(tx, {
      cafeId,
      entityType: "ORDER",
      entityId: orderId,
      action,
    });
  }
  const order = await tx.order.findFirst({
    where: { id: orderId, session: { cafeId } },
    include: {
      orderedByCustomer: true,
      items: { include: { addons: true } },
      session: { include: { primaryCustomer: true } },
    },
  });
  if (!order) return null;
  const { session, orderedByCustomer, ...orderData } = order;
  const { primaryCustomer, ...sessionData } = session;
  return enqueueSyncEvent(tx, {
    cafeId,
    entityType: "ORDER",
    entityId: order.id,
    payload: {
      order: orderData,
      session: sessionData,
      customer: primaryCustomer,
      orderedByCustomer,
    },
  });
};

const getActiveCafeMenu = async (cafeId) => {
  const rawMenuItems = await prisma.menuItem.findMany({
    where: { cafeId, isAvailable: true },
    include: {
      variants: { where: { isAvailable: true }, orderBy: { price: "asc" } },
      addonLinks: {
        where: { cafeAddon: { isAvailable: true } },
        include: { cafeAddon: true },
      },
    },
    orderBy: [{ category: "asc" }, { name: "asc" }],
  });

  return rawMenuItems.map(({ addonLinks, ...item }) => ({
    ...item,
    addons: addonLinks.map((l) => l.cafeAddon),
  }));
};

/**
 * 1A. Public QR Entry: Fetch cafe branding, table info, active menu (with shared add-ons) & open session.
 */
const getPublicTableContext = async (qrToken, { lat, lng } = {}) => {
  const table = await prisma.table.findUnique({
    where: { qrToken },
    include: {
      cafe: {
        select: {
          id: true,
          name: true,
          address: true,
          contactPhone: true,
          contactEmail: true,
          upiId: true,
          gstEnabled: true,
          taxInclusive: true,
          logoUrl: true,
          primaryColor: true,
          themeMode: true,
          isActive: true,
          planName: true,
          planExpiresAt: true,
          enablePool: true,
          enableWallet: true,
          enableLoyalty: true,
          requireQrGeofence: true,
          qrGeofenceMode: true,
          geoLat: true,
          geoLng: true,
          geoRadiusMeters: true,
        },
      },
    },
  });

  if (!table || !table.isActive) {
    throw new AppError(
      "Invalid or inactive table QR code",
      404,
      "TABLE_NOT_FOUND",
    );
  }
  if (!table.cafe.isActive) {
    throw new AppError(
      "This cafe is currently inactive. Operations are temporarily suspended.",
      403,
      "CAFE_INACTIVE",
    );
  }
  if (table.planLocked) {
    throw new AppError(
      "This table is currently locked under the cafe SaaS plan.",
      403,
      "TABLE_PLAN_LOCKED",
    );
  }

  assertTableGeofence({ cafe: table.cafe, table, lat, lng });

  const { geoLat: _geoLat, geoLng: _geoLng, ...publicCafe } = table.cafe;

  const [menu, activeSession] = await Promise.all([
    getActiveCafeMenu(table.cafeId),
    prisma.session.findFirst({
      where: { tableId: table.id, status: "OPEN" },
      include: {
        primaryCustomer: { select: { id: true, name: true, phone: true } },
      },
    }),
  ]);

  return {
    cafe: publicCafe,
    table: {
      id: table.id,
      tableCode: table.tableCode,
      type: table.type,
      hourlyRate: table.hourlyRate,
      planLocked: table.planLocked,
      geofenceBypassUntil: table.geofenceBypassUntil,
    },
    activeSession,
    menu,
  };
};

/**
 * 1B. Direct Name + Phone Entry: Upsert Customer & Create or Join OPEN Session.
 */
const startOrJoinTableSession = async (qrToken, { name, phone, lat, lng }) => {
  const table = await prisma.table.findUnique({
    where: { qrToken },
    include: {
      cafe: {
        select: {
          id: true,
          isActive: true,
          requireQrGeofence: true,
          qrGeofenceMode: true,
          geoLat: true,
          geoLng: true,
          geoRadiusMeters: true,
        },
      },
    },
  });

  if (!table || !table.isActive) {
    throw new AppError(
      "Invalid or inactive table QR code",
      404,
      "TABLE_NOT_FOUND",
    );
  }
  if (!table.cafe.isActive) {
    throw new AppError(
      "This cafe is currently inactive. Operations are temporarily suspended.",
      403,
      "CAFE_INACTIVE",
    );
  }
  if (table.planLocked) {
    throw new AppError(
      "This table is currently locked under the cafe SaaS plan.",
      403,
      "TABLE_PLAN_LOCKED",
    );
  }

  assertTableGeofence({ cafe: table.cafe, table, lat, lng });

  const cleanPhone = String(phone).trim();
  const cleanName = String(name).trim();

  const customer = await prisma.customer.upsert({
    where: { cafeId_phone: { cafeId: table.cafeId, phone: cleanPhone } },
    update: { name: cleanName },
    create: {
      cafeId: table.cafeId,
      name: cleanName,
      phone: cleanPhone,
    },
  });

  let session = await prisma.session.findFirst({
    where: { tableId: table.id, status: "OPEN" },
    include: {
      primaryCustomer: { select: { id: true, name: true, phone: true } },
      table: { select: { id: true, tableCode: true, type: true } },
    },
  });

  let joinedExisting = true;

  if (!session) {
    joinedExisting = false;
    session = await prisma.session.create({
      data: {
        cafeId: table.cafeId,
        tableId: table.id,
        primaryCustomerId: customer.id,
        status: "OPEN",
      },
      include: {
        primaryCustomer: { select: { id: true, name: true, phone: true } },
        table: { select: { id: true, tableCode: true, type: true } },
      },
    });
  }

  return {
    session,
    customer: {
      id: customer.id,
      name: customer.name,
      phone: customer.phone,
      poolWalletMinutes: customer.poolWalletMinutes,
      isVerified: customer.isVerified,
    },
    joinedExisting,
  };
};

/**
 * Shared helper: validate & snapshot price/variants/addons/tax for a batch of requested items.
 */
const prepareOrderItems = async ({ cafeId, items, autoAccept = false }) => {
  const menuItemIds = [...new Set(items.map((i) => i.menuItemId))];
  const dbMenuItems = await prisma.menuItem.findMany({
    where: { id: { in: menuItemIds }, cafeId },
    include: {
      variants: true,
      addonLinks: { include: { cafeAddon: true } },
    },
  });

  const menuMap = new Map(dbMenuItems.map((m) => [m.id, m]));
  const preparedItems = [];

  for (const reqItem of items) {
    const menuItem = menuMap.get(reqItem.menuItemId);
    if (!menuItem || !menuItem.isAvailable) {
      throw new AppError(
        `Menu item unavailable or not found: ${reqItem.menuItemId}`,
        400,
        "ITEM_UNAVAILABLE",
      );
    }

    let unitPrice = menuItem.basePrice;
    let menuVariantId = null;
    const requestedVariantId = reqItem.menuVariantId || reqItem.variantId;

    if (requestedVariantId) {
      const variant = menuItem.variants.find(
        (v) => v.id === requestedVariantId,
      );
      if (!variant || !variant.isAvailable) {
        throw new AppError(
          `Selected variant is unavailable for ${menuItem.name}`,
          400,
          "VARIANT_UNAVAILABLE",
        );
      }
      unitPrice = variant.price;
      menuVariantId = variant.id;
    } else if (menuItem.variants.length > 0) {
      const defaultVariant =
        menuItem.variants.find((v) => v.isDefault && v.isAvailable) ||
        menuItem.variants.find((v) => v.isAvailable);
      if (defaultVariant) {
        unitPrice = defaultVariant.price;
        menuVariantId = defaultVariant.id;
      }
    }

    const allowedAddonsMap = new Map(
      menuItem.addonLinks.map((link) => [link.cafeAddon.id, link.cafeAddon]),
    );

    const addonCreates = [];
    if (Array.isArray(reqItem.addonIds) && reqItem.addonIds.length > 0) {
      for (const addonId of reqItem.addonIds) {
        const addon = allowedAddonsMap.get(addonId);
        if (!addon || !addon.isAvailable) {
          throw new AppError(
            `Selected add-on is unavailable or not linked to ${menuItem.name}`,
            400,
            "ADDON_UNAVAILABLE",
          );
        }
        addonCreates.push({
          cafeAddonId: addon.id,
          unitPrice: addon.price,
        });
      }
    }

    const initialKdsStatus =
      autoAccept && !menuItem.requiresKitchen ? "READY" : "QUEUED";

    preparedItems.push({
      menuItemId: menuItem.id,
      menuVariantId,
      quantity: Number(reqItem.quantity) || 1,
      unitPrice,
      taxPercentage: menuItem.taxPercentage || 0,
      notes: reqItem.notes ? String(reqItem.notes).trim() : null,
      kdsStatus: initialKdsStatus,
      ...(addonCreates.length > 0 && { addons: { create: addonCreates } }),
    });
  }

  return preparedItems;
};

/**
 * 2A. Place Order Batch (Customer QR or Staff Walk-in / Direct Table Order) with Price & Tax Snapshotting
 *     and Skip-Kitchen Direct-Serve status assignment when autoAccepted.
 */
const createOrderBatch = async ({
  sessionId = null,
  tableId = null,
  orderedByCustomerId = null,
  customerName = null,
  customerPhone = null,
  items,
  autoAccept = false,
  actorUser = null,
}) => {
  const isStaffActor = Boolean(
    actorUser &&
    ["WAITER", "MANAGER", "OWNER", "SUPER_ADMIN"].includes(actorUser.role),
  );

  if (autoAccept && !isStaffActor) {
    throw new AppError(
      "Only authorized staff can place auto-accepted walk-in orders",
      403,
      "FORBIDDEN",
    );
  }

  if (!sessionId && tableId && !isStaffActor) {
    throw new AppError(
      "Only authorized staff can place direct table orders",
      403,
      "FORBIDDEN",
    );
  }

  let session = null;
  let targetCafeId = null;

  if (sessionId) {
    session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        cafe: { select: { id: true, isActive: true } },
        table: { select: { id: true, planLocked: true } },
      },
    });

    if (!session || session.status !== "OPEN") {
      throw new AppError(
        "Active open session not found",
        404,
        "SESSION_NOT_OPEN",
      );
    }

    if (session.table?.planLocked) {
      throw new AppError(
        "This table is currently locked under the cafe SaaS plan.",
        403,
        "TABLE_PLAN_LOCKED",
      );
    }

    if (
      actorUser &&
      actorUser.role !== "SUPER_ADMIN" &&
      actorUser.cafeId !== session.cafeId
    ) {
      throw new AppError(
        "Session does not belong to your cafe",
        403,
        "FORBIDDEN",
      );
    }
    targetCafeId = session.cafeId;
  } else if (tableId) {
    const table = await prisma.table.findUnique({
      where: { id: tableId },
      include: {
        sessions: { where: { status: "OPEN" }, take: 1 },
      },
    });
    if (!table || !table.isActive) {
      throw new AppError("Active table not found", 404, "TABLE_NOT_FOUND");
    }
    if (table.planLocked) {
      throw new AppError(
        "This table is currently locked under the cafe SaaS plan.",
        403,
        "TABLE_PLAN_LOCKED",
      );
    }
    if (
      actorUser &&
      actorUser.role !== "SUPER_ADMIN" &&
      actorUser.cafeId !== table.cafeId
    ) {
      throw new AppError(
        "Table does not belong to your cafe",
        403,
        "FORBIDDEN",
      );
    }
    if (table.mergedIntoTableId) {
      throw new AppError(
        "Table is merged into another table. Add items to the primary table instead.",
        400,
        "TABLE_MERGED",
      );
    }

    targetCafeId = table.cafeId;
    session = table.sessions[0] || null;
  }

  const effectiveAutoAccept = Boolean(
    autoAccept || (!sessionId && tableId && isStaffActor),
  );

  const preparedItems = await prepareOrderItems({
    cafeId: targetCafeId,
    items,
    autoAccept: effectiveAutoAccept,
  });

  return prisma.$transaction(async (tx) => {
    let activeSession = session;
    let openedNewSession = false;

    if (!activeSession && tableId) {
      const existingOpen = await tx.session.findFirst({
        where: { cafeId: targetCafeId, tableId, status: "OPEN" },
      });

      if (existingOpen) {
        activeSession = existingOpen;
      } else {
        const cleanPhone = String(customerPhone || "").trim() || "0000000000";
        const cleanName = String(customerName || "").trim() || "Walk-in Guest";
        const customer = await tx.customer.upsert({
          where: { cafeId_phone: { cafeId: targetCafeId, phone: cleanPhone } },
          update:
            customerName && String(customerName).trim()
              ? { name: cleanName }
              : {},
          create: { cafeId: targetCafeId, name: cleanName, phone: cleanPhone },
        });

        activeSession = await tx.session.create({
          data: {
            cafeId: targetCafeId,
            tableId,
            primaryCustomerId: customer.id,
            status: "OPEN",
          },
        });
        openedNewSession = true;
      }
    }

    const resolvedCustomerId =
      orderedByCustomerId || activeSession.primaryCustomerId;
    const cust = await tx.customer.findFirst({
      where: { id: resolvedCustomerId, cafeId: targetCafeId },
    });
    if (!cust) {
      throw new AppError(
        "Customer does not belong to this cafe",
        400,
        "INVALID_CUSTOMER",
      );
    }

    const order = await tx.order.create({
      data: {
        sessionId: activeSession.id,
        orderedByCustomerId: resolvedCustomerId,
        status: effectiveAutoAccept ? "ACCEPTED" : "PENDING_WAITER",
        items: { create: preparedItems },
      },
      include: ORDER_INCLUDE,
    });
    await enqueueOrderSyncEvent(tx, targetCafeId, order.id);

    let inventoryEffects = null;
    if (effectiveAutoAccept) {
      inventoryEffects = await inventoryService.deductInventoryForItems({
        tx,
        cafeId: targetCafeId,
        items: preparedItems,
        orderId: order.id,
        actorUserId: actorUser?.id || null,
      });

      if (actorUser?.id) {
        await recordAudit(
          {
            cafeId: targetCafeId,
            actorUserId: actorUser.id,
            action: "WALKIN_ORDER_ACCEPTED",
            entityType: "Order",
            entityId: order.id,
            metadata: {
              sessionId: activeSession.id,
              tableId: activeSession.tableId || tableId || null,
              openedNewSession,
              itemCount: order.items.length,
            },
          },
          tx,
        );
      }
    }

    if (inventoryEffects) {
      Object.defineProperty(order, "_inventoryEffects", {
        value: inventoryEffects,
        enumerable: false,
      });
    }

    return order;
  });
};

const round2 = (num) => Math.round((Number(num) + Number.EPSILON) * 100) / 100;

const formatReceiptNumber = (session) => {
  const year = new Date(session?.openedAt || Date.now()).getFullYear();
  return `INV-${year}-${String(session?.id || "")
    .slice(0, 6)
    .toUpperCase()}`;
};

const formatBillComment = (session, receiptNumber) => {
  const ref = session?.table?.tableCode || session?.takeawayCode || "";
  return ref ? `Bill ${receiptNumber} (${ref})` : `Bill ${receiptNumber}`;
};

const buildUpiUri = (cafe, amount, note = "") => {
  if (!cafe?.upiId || Number(amount) <= 0) return null;
  const tnPart = note
    ? `&tn=${encodeURIComponent(String(note).slice(0, 50))}`
    : "";
  return `upi://pay?pa=${encodeURIComponent(cafe.upiId)}&pn=${encodeURIComponent(
    cafe.name || "Cafe",
  )}&am=${Number(amount).toFixed(2)}&cu=INR${tnPart}`;
};

const computeSessionTotals = (session) => {
  let foodSubtotal = 0;
  let foodTaxTotal = 0;

  for (const order of session.orders || []) {
    if (order.status === "CANCELLED") continue;
    for (const item of order.items || []) {
      if (item.kdsStatus === "CANCELLED") continue;
      const addonsSum = (item.addons || []).reduce(
        (sum, a) => sum + Number(a.unitPrice || 0),
        0,
      );
      const lineGross =
        (Number(item.unitPrice || 0) + addonsSum) * Number(item.quantity || 1);

      if (session.cafe?.gstEnabled && Number(item.taxPercentage || 0) > 0) {
        if (session.cafe.taxInclusive) {
          const base = lineGross / (1 + Number(item.taxPercentage) / 100);
          foodSubtotal += base;
          foodTaxTotal += lineGross - base;
        } else {
          foodSubtotal += lineGross;
          foodTaxTotal += lineGross * (Number(item.taxPercentage) / 100);
        }
      } else {
        foodSubtotal += lineGross;
      }
    }
  }

  foodSubtotal = round2(foodSubtotal);
  foodTaxTotal = round2(foodTaxTotal);
  const cgstAmount = round2(foodTaxTotal / 2);
  const sgstAmount = round2(foodTaxTotal - cgstAmount);
  const runningFoodTotal = round2(foodSubtotal + foodTaxTotal);

  let billedPoolTotal = 0;
  let runningPoolEstimate = 0;
  const hourlyRate = Number(session.table?.hourlyRate || 0);
  const ratePerMin = hourlyRate / 60;
  const nowMs = Date.now();

  for (const log of session.poolLogs || []) {
    if (log.endTime) {
      billedPoolTotal += Number(log.billedAmount || 0);
    } else if (ratePerMin > 0) {
      const elapsedMins = Math.max(
        1,
        Math.ceil(
          Math.max(0, nowMs - new Date(log.startTime).getTime()) / 60000,
        ),
      );
      if (log.billingMode === "POSTPAID") {
        runningPoolEstimate += elapsedMins * ratePerMin;
      } else if (log.billingMode === "PREPAID") {
        const overtimeMins = Math.max(
          0,
          elapsedMins - Number(log.allocatedMins || 0),
        );
        runningPoolEstimate += overtimeMins * ratePerMin;
      }
    }
  }

  billedPoolTotal = round2(billedPoolTotal);
  runningPoolEstimate = round2(runningPoolEstimate);
  const poolTotal = round2(billedPoolTotal + runningPoolEstimate);
  const taxAmount = foodTaxTotal;
  const grandTotal = round2(runningFoodTotal + poolTotal);
  const receiptNumber = formatReceiptNumber(session);
  const upiUri = buildUpiUri(
    session.cafe,
    grandTotal,
    formatBillComment(session, receiptNumber),
  );

  return {
    receiptNumber,
    foodSubtotal,
    foodTaxTotal,
    taxAmount,
    cgstAmount,
    sgstAmount,
    runningFoodTotal,
    billedPoolTotal,
    runningPoolEstimate,
    poolTotal,
    grandTotal,
    upiUri,
  };
};

/**
 * 2B. Fetch Session Tracker & Running Food Subtotal + Pool Table Charges + GST + UPI URI.
 */
const getSessionDetails = async (sessionId) => {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: {
      cafe: {
        select: {
          id: true,
          name: true,
          gstEnabled: true,
          taxInclusive: true,
          upiId: true,
          printerPaperWidth: true,
          autoPrintOnClose: true,
        },
      },
      table: {
        select: { id: true, tableCode: true, type: true, hourlyRate: true },
      },
      primaryCustomer: {
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      },
      orders: {
        orderBy: { createdAt: "asc" },
        include: {
          orderedByCustomer: { select: { id: true, name: true } },
          items: {
            include: {
              menuItem: {
                select: {
                  id: true,
                  name: true,
                  category: true,
                  dietType: true,
                  requiresKitchen: true,
                },
              },
              menuVariant: { select: { id: true, name: true } },
              servedByUser: { select: { id: true, name: true } },
              addons: {
                include: { cafeAddon: { select: { id: true, name: true } } },
              },
            },
          },
        },
      },
      poolLogs: { orderBy: { startTime: "asc" } },
      payment: true,
    },
  });

  if (!session) {
    throw new AppError("Session not found", 404, "SESSION_NOT_FOUND");
  }

  const totals = computeSessionTotals(session);
  const upiQrDataUrl = totals.upiUri
    ? await QRCode.toDataURL(totals.upiUri, { width: 260, margin: 2 })
    : null;

  return {
    ...session,
    customer: session.primaryCustomer,
    ...totals,
    upiQrDataUrl,
  };
};

/**
 * 3A. Waiter Queue & Active Floor Overview (Includes Direct-Serve Ready Items).
 */
const getWaiterDashboard = async (cafeId) => {
  const sessionOrdersInclude = {
    where: { status: { not: "CANCELLED" } },
    orderBy: { createdAt: "asc" },
    include: {
      orderedByCustomer: { select: { id: true, name: true } },
      items: {
        include: {
          menuItem: {
            select: {
              id: true,
              name: true,
              dietType: true,
              requiresKitchen: true,
            },
          },
          menuVariant: { select: { id: true, name: true } },
          addons: {
            include: { cafeAddon: { select: { id: true, name: true } } },
          },
        },
      },
    },
  };

  const [
    cafe,
    pendingOrders,
    readyToServeItems,
    tables,
    rawTakeawaySessions,
    menu,
  ] = await Promise.all([
    prisma.cafe.findUnique({
      where: { id: cafeId },
      select: {
        id: true,
        name: true,
        gstEnabled: true,
        taxInclusive: true,
        upiId: true,
        printerPaperWidth: true,
        autoPrintOnClose: true,
      },
    }),
    prisma.order.findMany({
      where: {
        status: "PENDING_WAITER",
        session: { cafeId, status: "OPEN" },
      },
      include: ORDER_INCLUDE,
      orderBy: { createdAt: "asc" },
    }),
    prisma.orderItem.findMany({
      where: {
        kdsStatus: "READY",
        order: {
          status: "ACCEPTED",
          session: { cafeId, status: "OPEN" },
        },
      },
      include: {
        menuItem: {
          select: {
            id: true,
            name: true,
            requiresKitchen: true,
            dietType: true,
          },
        },
        menuVariant: { select: { id: true, name: true } },
        addons: {
          include: { cafeAddon: { select: { id: true, name: true } } },
        },
        order: {
          select: {
            id: true,
            sessionId: true,
            session: {
              select: {
                isTakeaway: true,
                takeawayCode: true,
                table: { select: { id: true, tableCode: true } },
              },
            },
          },
        },
      },
      orderBy: { order: { createdAt: "asc" } },
    }),
    prisma.table.findMany({
      where: { cafeId, isActive: true },
      orderBy: [{ zone: "asc" }, { tableCode: "asc" }],
      include: {
        mergedChildTables: {
          select: { id: true, tableCode: true, seatingCapacity: true },
        },
        sessions: {
          where: { status: "OPEN" },
          take: 1,
          include: {
            primaryCustomer: {
              select: {
                id: true,
                name: true,
                phone: true,
                poolWalletMinutes: true,
              },
            },
            orders: sessionOrdersInclude,
            poolLogs: { orderBy: { startTime: "asc" } },
          },
        },
      },
    }),
    prisma.session.findMany({
      where: { cafeId, isTakeaway: true, status: "OPEN" },
      include: {
        primaryCustomer: {
          select: {
            id: true,
            name: true,
            phone: true,
            poolWalletMinutes: true,
          },
        },
        orders: sessionOrdersInclude,
        poolLogs: { orderBy: { startTime: "asc" } },
      },
      orderBy: { openedAt: "desc" },
    }),
    getActiveCafeMenu(cafeId),
  ]);

  const enrichOpenSession = (session, table = null) => {
    if (!session) return null;
    const totals = computeSessionTotals({ ...session, cafe, table });
    return {
      ...session,
      customer: session.primaryCustomer,
      ...totals,
      runningTotal: totals.grandTotal,
    };
  };

  const takeawaySessions = rawTakeawaySessions.map((s) =>
    enrichOpenSession(s, null),
  );

  const floorTables = tables.map((t) => {
    const openSession = enrichOpenSession(t.sessions[0] || null, t);
    return {
      id: t.id,
      tableCode: t.tableCode,
      type: t.type,
      zone: t.zone,
      seatingCapacity: t.seatingCapacity,
      hourlyRate: t.hourlyRate,
      mergedIntoTableId: t.mergedIntoTableId,
      mergedChildTables: t.mergedChildTables,
      state: !openSession
        ? "FREE"
        : openSession.poolLogs.some((p) => !p.endTime)
          ? "POOL_RUNNING"
          : "ACTIVE_SESSION",
      openSession,
    };
  });

  return {
    cafe,
    pendingOrders,
    readyToServeItems,
    floorTables,
    takeawaySessions,
    menu,
  };
};

/**
 * 3B. Waiter Accept Order -> Routes Kitchen items to KDS & marks Direct-Serve items READY.
 */
const acceptOrder = async (cafeId, orderId, actorUserId) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      session: true,
      items: { include: { menuItem: { select: { requiresKitchen: true } } } },
    },
  });

  if (!order || order.session.cafeId !== cafeId) {
    throw new AppError("Order not found in this cafe", 404, "ORDER_NOT_FOUND");
  }
  if (order.status !== "PENDING_WAITER") {
    throw new AppError(
      `Cannot accept order with status ${order.status}`,
      400,
      "INVALID_ORDER_STATE",
    );
  }

  const directServeIds = order.items
    .filter((i) => i.menuItem.requiresKitchen === false)
    .map((i) => i.id);

  return prisma.$transaction(async (tx) => {
    if (directServeIds.length > 0) {
      await tx.orderItem.updateMany({
        where: { id: { in: directServeIds } },
        data: { kdsStatus: "READY" },
      });
    }

    const updated = await tx.order.update({
      where: { id: orderId },
      data: { status: "ACCEPTED" },
      include: ORDER_INCLUDE,
    });

    const inventoryEffects = await inventoryService.deductInventoryForItems({
      tx,
      cafeId,
      items: updated.items,
      orderId,
      actorUserId,
    });
    await enqueueOrderSyncEvent(tx, cafeId, updated.id);

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "ORDER_ACCEPTED",
        entityType: "Order",
        entityId: orderId,
        metadata: {
          sessionId: order.sessionId,
          directServeCount: directServeIds.length,
          kitchenItemCount: order.items.length - directServeIds.length,
        },
      },
      tx,
    );

    Object.defineProperty(updated, "_inventoryEffects", {
      value: inventoryEffects,
      enumerable: false,
    });

    return updated;
  });
};

/**
 * 3C. Waiter Reject Pending Order.
 */
const rejectOrder = async (
  cafeId,
  orderId,
  actorUserId,
  cancelReason = "Rejected by waiter",
) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { session: true },
  });

  if (!order || order.session.cafeId !== cafeId) {
    throw new AppError("Order not found in this cafe", 404, "ORDER_NOT_FOUND");
  }
  if (order.status !== "PENDING_WAITER") {
    throw new AppError(
      `Cannot reject order with status ${order.status}`,
      400,
      "INVALID_ORDER_STATE",
    );
  }

  return prisma.$transaction(async (tx) => {
    await tx.orderItem.updateMany({
      where: { orderId },
      data: { kdsStatus: "CANCELLED" },
    });

    const updated = await tx.order.update({
      where: { id: orderId },
      data: { status: "CANCELLED", cancelReason },
      include: ORDER_INCLUDE,
    });
    await enqueueOrderSyncEvent(tx, cafeId, updated.id);

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "ORDER_REJECTED",
        entityType: "Order",
        entityId: orderId,
        metadata: { cancelReason },
      },
      tx,
    );

    return updated;
  });
};

/**
 * 3D. Waiter Mark Item Served (Records servedByUserId, servedAt & AuditLog).
 */
const markItemServed = async (cafeId, orderItemId, actorUserId) => {
  const item = await prisma.orderItem.findUnique({
    where: { id: orderItemId },
    include: {
      menuItem: { select: { name: true, requiresKitchen: true } },
      order: { include: { session: true } },
    },
  });

  if (!item || item.order.session.cafeId !== cafeId) {
    throw new AppError(
      "Order item not found in this cafe",
      404,
      "ORDER_ITEM_NOT_FOUND",
    );
  }
  if (item.order.status !== "ACCEPTED") {
    throw new AppError(
      "Order must be accepted before serving items",
      400,
      "ORDER_NOT_ACCEPTED",
    );
  }
  if (item.kdsStatus === "CANCELLED") {
    throw new AppError("Cannot serve a cancelled item", 400, "ITEM_CANCELLED");
  }
  if (item.kdsStatus === "SERVED") {
    throw new AppError("Item is already marked SERVED", 400, "ALREADY_SERVED");
  }

  return prisma.$transaction(async (tx) => {
    const servedAt = new Date();
    const updated = await tx.orderItem.update({
      where: { id: orderItemId },
      data: {
        kdsStatus: "SERVED",
        servedByUserId: actorUserId,
        servedAt,
      },
      include: {
        menuItem: {
          select: {
            id: true,
            name: true,
            dietType: true,
            requiresKitchen: true,
          },
        },
        menuVariant: { select: { id: true, name: true } },
        servedByUser: { select: { id: true, name: true, role: true } },
        order: { select: { id: true, sessionId: true } },
      },
    });
    await enqueueOrderSyncEvent(tx, cafeId, updated.order.id);

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "ITEM_SERVED",
        entityType: "OrderItem",
        entityId: orderItemId,
        metadata: {
          orderId: item.orderId,
          sessionId: item.order.sessionId,
          itemName: item.menuItem.name,
          directServe: !item.menuItem.requiresKitchen,
          servedAt: servedAt.toISOString(),
        },
      },
      tx,
    );

    return updated;
  });
};

/**
 * 4A. PIN-Protected Full Order Cancellation.
 */
const cancelOrderWithPin = async (
  cafeId,
  orderId,
  actorUserId,
  cancelReason,
) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { session: true },
  });

  if (!order || order.session.cafeId !== cafeId) {
    throw new AppError("Order not found in this cafe", 404, "ORDER_NOT_FOUND");
  }
  if (order.status === "CANCELLED") {
    throw new AppError("Order is already cancelled", 400, "ALREADY_CANCELLED");
  }

  return prisma.$transaction(async (tx) => {
    await tx.orderItem.updateMany({
      where: { orderId },
      data: { kdsStatus: "CANCELLED" },
    });

    const updated = await tx.order.update({
      where: { id: orderId },
      data: { status: "CANCELLED", cancelReason: cancelReason.trim() },
      include: ORDER_INCLUDE,
    });
    await enqueueOrderSyncEvent(tx, cafeId, updated.id);

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "ORDER_CANCELLED",
        entityType: "Order",
        entityId: orderId,
        metadata: { cancelReason: cancelReason.trim() },
      },
      tx,
    );

    return updated;
  });
};

/**
 * 4B. PIN-Protected Single Order Item Cancellation.
 */
const cancelOrderItemWithPin = async (
  cafeId,
  orderItemId,
  actorUserId,
  cancelReason,
) => {
  const item = await prisma.orderItem.findUnique({
    where: { id: orderItemId },
    include: {
      order: { include: { session: true } },
    },
  });

  if (!item || item.order.session.cafeId !== cafeId) {
    throw new AppError(
      "Order item not found in this cafe",
      404,
      "ORDER_ITEM_NOT_FOUND",
    );
  }
  if (item.kdsStatus === "CANCELLED") {
    throw new AppError(
      "Order item is already cancelled",
      400,
      "ALREADY_CANCELLED",
    );
  }

  return prisma.$transaction(async (tx) => {
    const updatedItem = await tx.orderItem.update({
      where: { id: orderItemId },
      data: {
        kdsStatus: "CANCELLED",
        notes: item.notes
          ? `${item.notes} [CANCELLED: ${cancelReason.trim()}]`
          : `[CANCELLED: ${cancelReason.trim()}]`,
      },
      include: {
        menuItem: { select: { id: true, name: true, dietType: true } },
        menuVariant: { select: { id: true, name: true } },
        addons: {
          include: { cafeAddon: { select: { id: true, name: true } } },
        },
      },
    });

    const remainingActive = await tx.orderItem.count({
      where: { orderId: item.orderId, kdsStatus: { not: "CANCELLED" } },
    });

    if (remainingActive === 0) {
      await tx.order.update({
        where: { id: item.orderId },
        data: { status: "CANCELLED", cancelReason: cancelReason.trim() },
      });
    }
    await enqueueOrderSyncEvent(tx, cafeId, item.orderId);

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "ORDER_ITEM_CANCELLED",
        entityType: "OrderItem",
        entityId: orderItemId,
        metadata: { orderId: item.orderId, cancelReason: cancelReason.trim() },
      },
      tx,
    );

    return {
      item: updatedItem,
      orderId: item.orderId,
      sessionId: item.order.sessionId,
      allItemsCancelled: remainingActive === 0,
    };
  });
};

/**
 * 5A. Merge Tables: Links sourceTableIds into primaryTableId and consolidates active sessions/orders.
 */
const mergeTables = async ({
  cafeId,
  primaryTableId,
  sourceTableIds,
  actorUserId,
}) => {
  const uniqueSources = [...new Set(sourceTableIds)].filter(
    (id) => id !== primaryTableId,
  );
  if (uniqueSources.length === 0) {
    throw new AppError(
      "At least one distinct source table is required",
      400,
      "INVALID_MERGE",
    );
  }

  const allIds = [primaryTableId, ...uniqueSources];
  const tables = await prisma.table.findMany({
    where: { id: { in: allIds }, cafeId, isActive: true },
    include: {
      sessions: { where: { status: "OPEN" } },
    },
  });

  if (tables.length !== allIds.length) {
    throw new AppError(
      "One or more tables were not found in this cafe",
      404,
      "TABLE_NOT_FOUND",
    );
  }

  const primaryTable = tables.find((t) => t.id === primaryTableId);
  if (primaryTable.mergedIntoTableId) {
    throw new AppError(
      "Primary table is already merged into another table",
      400,
      "TABLE_ALREADY_MERGED",
    );
  }

  const sourceTables = tables.filter((t) => uniqueSources.includes(t.id));
  if (sourceTables.some((t) => t.mergedIntoTableId)) {
    throw new AppError(
      "One or more source tables are already merged",
      400,
      "TABLE_ALREADY_MERGED",
    );
  }
  if (
    primaryTable.type !== "POOL" &&
    sourceTables.some((t) => t.type === "POOL")
  ) {
    throw new AppError(
      "A Pool table cannot be merged into a regular dining table",
      400,
      "POOL_TO_REGULAR_NOT_ALLOWED",
    );
  }

  return prisma.$transaction(async (tx) => {
    let targetSession = primaryTable.sessions[0] || null;
    const sourceOpenSessions = sourceTables.flatMap((t) => t.sessions);

    if (!targetSession && sourceOpenSessions.length > 0) {
      targetSession = await tx.session.create({
        data: {
          cafeId,
          tableId: primaryTable.id,
          primaryCustomerId: sourceOpenSessions[0].primaryCustomerId,
          status: "OPEN",
        },
      });
    }

    for (const srcSession of sourceOpenSessions) {
      await tx.order.updateMany({
        where: { sessionId: srcSession.id },
        data: { sessionId: targetSession.id },
      });
      await tx.session.update({
        where: { id: srcSession.id },
        data: { status: "CLOSED", closedAt: new Date() },
      });
    }
    if (targetSession) {
      const movedOrders = await tx.order.findMany({
        where: { sessionId: targetSession.id },
        select: { id: true },
      });
      for (const movedOrder of movedOrders) {
        await enqueueOrderSyncEvent(tx, cafeId, movedOrder.id);
      }
    }

    await tx.table.updateMany({
      where: { id: { in: uniqueSources } },
      data: { mergedIntoTableId: primaryTable.id },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "TABLES_MERGED",
        entityType: "Table",
        entityId: primaryTable.id,
        metadata: {
          primaryTableCode: primaryTable.tableCode,
          mergedTableCodes: sourceTables.map((t) => t.tableCode),
          consolidatedSessionId: targetSession?.id || null,
        },
      },
      tx,
    );

    return {
      primaryTableId: primaryTable.id,
      mergedTableIds: uniqueSources,
      sessionId: targetSession?.id || null,
    };
  });
};

/**
 * 5B. Split / Unmerge Table: Detaches targetTableId and optionally moves selected OrderItems to a new session.
 */
const splitTable = async ({
  cafeId,
  primaryTableId,
  targetTableId,
  moveOrderItemIds = [],
  actorUserId,
}) => {
  const [primaryTable, targetTable] = await Promise.all([
    prisma.table.findFirst({
      where: { id: primaryTableId, cafeId },
      include: { sessions: { where: { status: "OPEN" }, take: 1 } },
    }),
    prisma.table.findFirst({
      where: { id: targetTableId, cafeId },
    }),
  ]);

  if (!primaryTable || !targetTable) {
    throw new AppError(
      "Primary or target table not found",
      404,
      "TABLE_NOT_FOUND",
    );
  }
  if (targetTable.mergedIntoTableId !== primaryTable.id) {
    throw new AppError(
      "Target table is not currently merged into the primary table",
      400,
      "NOT_MERGED",
    );
  }

  return prisma.$transaction(async (tx) => {
    await tx.table.update({
      where: { id: targetTable.id },
      data: { mergedIntoTableId: null },
    });

    let newSplitSession = null;
    const primarySession = primaryTable.sessions[0];

    if (primarySession && moveOrderItemIds.length > 0) {
      const movableItems = await tx.orderItem.findMany({
        where: {
          id: { in: moveOrderItemIds },
          order: { sessionId: primarySession.id },
        },
        select: { id: true, orderId: true },
      });

      if (movableItems.length > 0) {
        newSplitSession = await tx.session.create({
          data: {
            cafeId,
            tableId: targetTable.id,
            primaryCustomerId: primarySession.primaryCustomerId,
            status: "OPEN",
          },
        });

        const splitOrder = await tx.order.create({
          data: {
            sessionId: newSplitSession.id,
            orderedByCustomerId: primarySession.primaryCustomerId,
            status: "ACCEPTED",
          },
        });

        await tx.orderItem.updateMany({
          where: { id: { in: movableItems.map((i) => i.id) } },
          data: { orderId: splitOrder.id },
        });

        // Clean up any source orders left completely empty after moving items out
        const touchedOrderIds = [
          ...new Set(movableItems.map((i) => i.orderId)),
        ];
        for (const oid of touchedOrderIds) {
          const remaining = await tx.orderItem.count({
            where: { orderId: oid },
          });
          if (remaining === 0) {
            await tx.order.delete({ where: { id: oid } });
            await enqueueOrderSyncEvent(tx, cafeId, oid, "DELETE");
          } else {
            await enqueueOrderSyncEvent(tx, cafeId, oid);
          }
        }
        await enqueueOrderSyncEvent(tx, cafeId, splitOrder.id);
      }
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "TABLES_SPLIT",
        entityType: "Table",
        entityId: targetTable.id,
        metadata: {
          primaryTableCode: primaryTable.tableCode,
          splitTableCode: targetTable.tableCode,
          movedItemsCount: moveOrderItemIds.length,
          newSessionId: newSplitSession?.id || null,
        },
      },
      tx,
    );

    return {
      unmergedTableId: targetTable.id,
      newSession: newSplitSession,
    };
  });
};

/**
 * 5C. Place Takeaway Order (Manager / Waiter / Owner).
 */
const createTakeawayOrder = async ({
  cafeId,
  customerName,
  customerPhone,
  items,
  actorUser,
}) => {
  const cleanPhone = String(customerPhone).trim();
  const cleanName = String(customerName).trim();

  const customer = await prisma.customer.upsert({
    where: { cafeId_phone: { cafeId, phone: cleanPhone } },
    update: { name: cleanName },
    create: { cafeId, name: cleanName, phone: cleanPhone },
  });

  const takeawayCode = `TW-${crypto.randomInt(100, 1000)}`;

  const session = await prisma.session.create({
    data: {
      cafeId,
      tableId: null,
      isTakeaway: true,
      takeawayCode,
      primaryCustomerId: customer.id,
      status: "OPEN",
    },
  });

  const order = await createOrderBatch({
    sessionId: session.id,
    orderedByCustomerId: customer.id,
    items,
    autoAccept: true,
    actorUser,
  });

  await recordAudit({
    cafeId,
    actorUserId: actorUser.id,
    action: "TAKEAWAY_ORDER_CREATED",
    entityType: "Session",
    entityId: session.id,
    metadata: { takeawayCode, orderId: order.id, customerPhone: cleanPhone },
  });

  return { session, order };
};

/**
 * 5D. Waiter / Manager Edit Existing Order (Add new items or update quantities/notes).
 */
const editOrderItems = async ({
  cafeId,
  orderId,
  addItems = [],
  updateItems = [],
  pin = "",
  reason = "",
  actorUserId,
}) => {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      session: {
        include: { cafe: { select: { staffCancelPin: true } } },
      },
      items: {
        include: { menuItem: { select: { id: true, name: true } } },
      },
    },
  });

  if (!order || order.session.cafeId !== cafeId) {
    throw new AppError("Order not found in this cafe", 404, "ORDER_NOT_FOUND");
  }
  if (order.session.status !== "OPEN" || order.status === "CANCELLED") {
    throw new AppError(
      "Cannot edit a closed or cancelled order",
      400,
      "ORDER_NOT_EDITABLE",
    );
  }

  // Validate quantity reductions on ACCEPTED orders require valid 4-digit PIN + reason
  const reductionTargets = [];
  for (const upd of updateItems) {
    if (upd.quantity === undefined) continue;
    const prevItem = order.items.find((i) => i.id === upd.orderItemId);
    if (!prevItem) continue;
    const nextQty = Number(upd.quantity);
    if (order.status === "ACCEPTED" && nextQty < Number(prevItem.quantity)) {
      reductionTargets.push({
        existingItem: prevItem,
        previousQty: Number(prevItem.quantity),
        newQty: nextQty,
        deltaReduced: Number(prevItem.quantity) - nextQty,
      });
    }
  }

  if (reductionTargets.length > 0) {
    const cleanPin = pin ? String(pin).trim() : "";
    if (
      !/^\d{4}$/.test(cleanPin) ||
      cleanPin !== order.session.cafe.staffCancelPin
    ) {
      throw new AppError(
        "Valid 4-digit staff cancellation PIN is required to reduce item quantity on an accepted order",
        403,
        "PIN_REQUIRED_FOR_REDUCTION",
      );
    }
    if (!reason || !String(reason).trim()) {
      throw new AppError(
        "A reason is required when reducing item quantity on an accepted order",
        400,
        "REASON_REQUIRED",
      );
    }
  }

  const preparedNewItems =
    addItems.length > 0
      ? await prepareOrderItems({
          cafeId,
          items: addItems,
          autoAccept: order.status === "ACCEPTED",
        })
      : [];

  return prisma.$transaction(async (tx) => {
    const existingItemIds = new Set(order.items.map((i) => i.id));

    for (const itemData of preparedNewItems) {
      await tx.orderItem.create({
        data: { orderId: order.id, ...itemData },
      });
    }

    for (const upd of updateItems) {
      const existingItem = order.items.find((i) => i.id === upd.orderItemId);
      if (!existingItem || existingItem.kdsStatus === "CANCELLED") {
        throw new AppError(
          `Order item not editable: ${upd.orderItemId}`,
          400,
          "ITEM_NOT_EDITABLE",
        );
      }
      if (upd.quantity !== undefined && Number(upd.quantity) < 1) {
        throw new AppError(
          "Quantity must be >= 1 (use PIN cancel endpoint to remove an item)",
          400,
          "INVALID_QUANTITY",
        );
      }

      await tx.orderItem.update({
        where: { id: existingItem.id },
        data: {
          ...(upd.quantity !== undefined && { quantity: Number(upd.quantity) }),
          ...(upd.notes !== undefined && {
            notes: upd.notes ? String(upd.notes).trim() : null,
          }),
        },
      });
    }

    const updatedOrder = await tx.order.findUnique({
      where: { id: order.id },
      include: ORDER_INCLUDE,
    });

    const newlyAddedItems = updatedOrder.items.filter(
      (i) => !existingItemIds.has(i.id),
    );

    let inventoryEffects = null;
    if (order.status === "ACCEPTED") {
      const deductLines = [
        ...preparedNewItems.map((i) => ({
          menuItemId: i.menuItemId,
          menuVariantId: i.menuVariantId || null,
          quantity: i.quantity,
        })),
      ];
      for (const upd of updateItems) {
        if (upd.quantity === undefined) continue;
        const prevItem = order.items.find((i) => i.id === upd.orderItemId);
        const delta = prevItem
          ? Number(upd.quantity) - Number(prevItem.quantity)
          : 0;
        if (delta > 0) {
          deductLines.push({
            menuItemId: prevItem.menuItemId,
            menuVariantId: prevItem.menuVariantId || null,
            quantity: delta,
          });
        }
      }
      if (deductLines.length > 0) {
        inventoryEffects = await inventoryService.deductInventoryForItems({
          tx,
          cafeId,
          items: deductLines,
          orderId: order.id,
          actorUserId,
        });
      }

      if (reductionTargets.length > 0) {
        const cleanReason = String(reason).trim();
        for (const red of reductionTargets) {
          await recordAudit(
            {
              cafeId,
              actorUserId,
              action: "ORDER_ITEM_QTY_REDUCED",
              entityType: "OrderItem",
              entityId: red.existingItem.id,
              metadata: {
                orderId: order.id,
                itemName: red.existingItem.menuItem?.name || "Item",
                previousQty: red.previousQty,
                newQty: red.newQty,
                deltaReduced: red.deltaReduced,
                reason: cleanReason,
              },
            },
            tx,
          );
        }

        const restoreRes = await inventoryService.restoreInventoryForItems({
          tx,
          cafeId,
          items: reductionTargets.map((red) => ({
            menuItemId: red.existingItem.menuItemId,
            menuVariantId: red.existingItem.menuVariantId || null,
            quantity: red.deltaReduced,
          })),
          orderId: order.id,
          actorUserId,
          notes: `Qty reduced on Order #${order.id.slice(0, 6)}: ${cleanReason}`,
        });

        inventoryEffects = {
          lowStockAlerts: inventoryEffects?.lowStockAlerts || [],
          autoDisabledItems: inventoryEffects?.autoDisabledItems || [],
          menuUpdated: Boolean(
            inventoryEffects?.menuUpdated || restoreRes.menuUpdated,
          ),
          inventoryUpdated: Boolean(
            inventoryEffects?.inventoryUpdated || restoreRes.inventoryUpdated,
          ),
        };
      }
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "ORDER_ITEMS_EDITED",
        entityType: "Order",
        entityId: order.id,
        metadata: {
          addedCount: preparedNewItems.length,
          updatedCount: updateItems.length,
        },
      },
      tx,
    );

    return { order: updatedOrder, newlyAddedItems, inventoryEffects };
  });
};

/**
 * 5E. Transfer an OPEN session from one table to an empty, active destination table.
 */
const transferTableSession = async ({
  cafeId,
  fromTableId,
  toTableId,
  actorUserId,
}) => {
  if (fromTableId === toTableId) {
    throw new AppError(
      "Source and destination tables must differ",
      400,
      "INVALID_TRANSFER",
    );
  }

  const [fromTable, toTable] = await Promise.all([
    prisma.table.findFirst({
      where: { id: fromTableId, cafeId },
      include: { sessions: { where: { status: "OPEN" }, take: 1 } },
    }),
    prisma.table.findFirst({
      where: { id: toTableId, cafeId },
      include: { sessions: { where: { status: "OPEN" }, take: 1 } },
    }),
  ]);

  if (!fromTable || !toTable) {
    throw new AppError(
      "Source or destination table not found in this cafe",
      404,
      "TABLE_NOT_FOUND",
    );
  }

  const openSession = fromTable.sessions[0];
  if (!openSession) {
    throw new AppError(
      `Table ${fromTable.tableCode} has no active open session`,
      400,
      "NO_OPEN_SESSION",
    );
  }
  if (fromTable.type === "POOL" && toTable.type !== "POOL") {
    throw new AppError(
      "A Pool table session cannot be transferred to a regular dining table",
      400,
      "POOL_TO_REGULAR_NOT_ALLOWED",
    );
  }
  if (!toTable.isActive) {
    throw new AppError(
      `Destination table ${toTable.tableCode} is inactive`,
      400,
      "TABLE_INACTIVE",
    );
  }
  if (toTable.mergedIntoTableId) {
    throw new AppError(
      `Destination table ${toTable.tableCode} is currently merged into another table`,
      400,
      "TABLE_ALREADY_MERGED",
    );
  }
  if (toTable.sessions.length > 0) {
    throw new AppError(
      `Destination table ${toTable.tableCode} already has an active open session`,
      409,
      "TARGET_TABLE_OCCUPIED",
    );
  }

  return prisma.$transaction(async (tx) => {
    const updatedSession = await tx.session.update({
      where: { id: openSession.id },
      data: { tableId: toTable.id },
      include: {
        table: {
          select: { id: true, tableCode: true, type: true, zone: true },
        },
        primaryCustomer: { select: { id: true, name: true, phone: true } },
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "TABLE_TRANSFER",
        entityType: "Session",
        entityId: openSession.id,
        metadata: {
          fromTableId: fromTable.id,
          fromTableCode: fromTable.tableCode,
          toTableId: toTable.id,
          toTableCode: toTable.tableCode,
        },
      },
      tx,
    );

    return {
      session: updatedSession,
      fromTableId: fromTable.id,
      toTableId: toTable.id,
    };
  });
};

/**
 * 5F. Close & Settle an OPEN table/takeaway session, create Payment, unlink merged tables & log audit.
 */
const closeSession = async ({
  cafeId,
  sessionId,
  method = "CASH",
  discountType = null,
  discountValue = 0,
  discountReason = null,
  redeemLoyaltyPoints = 0,
  actorUserId,
}) => {
  const sessionInclude = {
    cafe: {
      select: {
        id: true,
        name: true,
        gstEnabled: true,
        taxInclusive: true,
        upiId: true,
        enableAutoRoundOff: true,
        enableLoyalty: true,
        loyaltyPointsPer100: true,
        loyaltyPointValueInr: true,
        enableWhatsApp: true,
      },
    },
    table: {
      select: {
        id: true,
        tableCode: true,
        type: true,
        zone: true,
        hourlyRate: true,
      },
    },
    primaryCustomer: {
      select: {
        id: true,
        name: true,
        phone: true,
        poolWalletMinutes: true,
        loyaltyPoints: true,
      },
    },
    poolLogs: { orderBy: { startTime: "asc" } },
    orders: {
      include: {
        items: {
          include: {
            menuItem: { select: { id: true, name: true } },
            addons: true,
          },
        },
      },
    },
  };

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: sessionInclude,
  });

  if (!session || session.cafeId !== cafeId) {
    throw new AppError(
      "Session not found in this cafe",
      404,
      "SESSION_NOT_FOUND",
    );
  }
  if (session.status !== "OPEN") {
    throw new AppError(
      "Session is already closed",
      400,
      "SESSION_ALREADY_CLOSED",
    );
  }

  const blockingItems = [];
  for (const order of session.orders) {
    if (order.status === "PENDING_WAITER") {
      if (order.items.length === 0) {
        blockingItems.push({
          orderId: order.id,
          orderItemId: null,
          name: `Order #${order.id.slice(0, 6)}`,
          quantity: 1,
          status: "PENDING_WAITER",
        });
      } else {
        for (const item of order.items) {
          blockingItems.push({
            orderId: order.id,
            orderItemId: item.id,
            name: item.menuItem?.name || "Item",
            quantity: item.quantity,
            status: "PENDING_WAITER",
          });
        }
      }
    } else if (order.status === "ACCEPTED") {
      for (const item of order.items) {
        if (!["SERVED", "CANCELLED"].includes(item.kdsStatus)) {
          blockingItems.push({
            orderId: order.id,
            orderItemId: item.id,
            name: item.menuItem?.name || "Item",
            quantity: item.quantity,
            status: item.kdsStatus,
          });
        }
      }
    }
  }

  if (blockingItems.length > 0) {
    const summaryList = blockingItems
      .map((b) => `${b.quantity}x ${b.name} (${b.status})`)
      .join(", ");
    throw new AppError(
      `Cannot close table while unapproved or unserved items remain: ${summaryList}. Mark them SERVED or cancel them with the 4-digit PIN first.`,
      400,
      "UNSERVED_ITEMS_EXIST",
      { blockingItems },
    );
  }

  const activePoolRun = (session.poolLogs || []).find((p) => !p.endTime);
  if (activePoolRun) {
    throw new AppError(
      `Stop active Pool timer on ${session.table?.tableCode || "this table"} before closing and settling`,
      400,
      "ACTIVE_POOL_TIMER_EXISTS",
      { poolLogId: activePoolRun.id },
    );
  }

  return prisma.$transaction(async (tx) => {
    const {
      foodSubtotal,
      foodTaxTotal,
      cgstAmount,
      sgstAmount,
      poolTotal,
      grandTotal: rawGrandTotal,
    } = computeSessionTotals(session);

    // 1. Discount calculation
    let discountAmount = 0;
    const numDiscountVal = Number(discountValue || 0);
    if (numDiscountVal > 0) {
      if (discountType === "PERCENT") {
        if (numDiscountVal > 100) {
          throw new AppError(
            "Percentage discount cannot exceed 100%",
            400,
            "INVALID_DISCOUNT",
          );
        }
        discountAmount = round2((rawGrandTotal * numDiscountVal) / 100);
      } else {
        discountAmount = round2(Math.min(numDiscountVal, rawGrandTotal));
      }
    }

    const afterDiscount = round2(Math.max(0, rawGrandTotal - discountAmount));

    // 2. Loyalty redemption
    let pointsToRedeem = Math.max(
      0,
      Math.floor(Number(redeemLoyaltyPoints || 0)),
    );
    let loyaltyDiscountAmount = 0;
    if (pointsToRedeem > 0) {
      if (!session.cafe.enableLoyalty) {
        throw new AppError(
          "Loyalty module is disabled for this cafe",
          403,
          "MODULE_DISABLED",
        );
      }
      const availablePts = session.primaryCustomer?.loyaltyPoints || 0;
      if (pointsToRedeem > availablePts) {
        throw new AppError(
          `Insufficient loyalty points (available: ${availablePts})`,
          400,
          "INSUFFICIENT_LOYALTY_POINTS",
        );
      }
      const ptValue = Number(session.cafe.loyaltyPointValueInr || 1);
      const maxRedeemableInr = afterDiscount;
      loyaltyDiscountAmount = round2(
        Math.min(pointsToRedeem * ptValue, maxRedeemableInr),
      );
    }

    const beforeRoundOff = round2(
      Math.max(0, afterDiscount - loyaltyDiscountAmount),
    );

    // 3. Auto Round-Off
    let roundOffAmount = 0;
    let grandTotal = beforeRoundOff;
    if (session.cafe.enableAutoRoundOff) {
      const rounded = Math.round(beforeRoundOff);
      roundOffAmount = round2(rounded - beforeRoundOff);
      grandTotal = rounded;
    }

    // 4. Loyalty Earning
    let loyaltyPointsEarned = 0;
    if (session.cafe.enableLoyalty && grandTotal > 0) {
      const per100 = Number(session.cafe.loyaltyPointsPer100 || 1);
      loyaltyPointsEarned = Math.floor(grandTotal / 100) * per100;
    }

    if (
      session.cafe.enableLoyalty &&
      session.primaryCustomerId &&
      (pointsToRedeem > 0 || loyaltyPointsEarned > 0)
    ) {
      let runningPts = session.primaryCustomer?.loyaltyPoints || 0;
      if (pointsToRedeem > 0) {
        runningPts -= pointsToRedeem;
        await tx.loyaltyTransaction.create({
          data: {
            customerId: session.primaryCustomerId,
            sessionId: session.id,
            type: "REDEEMED",
            points: -pointsToRedeem,
            balanceAfter: runningPts,
            notes: `Redeemed at checkout (₹${loyaltyDiscountAmount})`,
          },
        });
      }
      if (loyaltyPointsEarned > 0) {
        runningPts += loyaltyPointsEarned;
        await tx.loyaltyTransaction.create({
          data: {
            customerId: session.primaryCustomerId,
            sessionId: session.id,
            type: "EARNED",
            points: loyaltyPointsEarned,
            balanceAfter: runningPts,
            notes: `Earned on bill ₹${grandTotal}`,
          },
        });
      }
      await tx.customer.update({
        where: { id: session.primaryCustomerId },
        data: { loyaltyPoints: runningPts },
      });
    }

    const payment = await tx.payment.create({
      data: {
        sessionId: session.id,
        foodTotal: foodSubtotal,
        poolTotal,
        taxAmount: foodTaxTotal,
        discountAmount,
        discountReason: discountReason ? String(discountReason).trim() : null,
        loyaltyDiscountAmount,
        loyaltyPointsEarned,
        loyaltyPointsRedeemed: pointsToRedeem,
        roundOffAmount,
        grandTotal,
        method,
      },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "PAYMENT",
      entityId: payment.id,
      payload: payment,
    });

    const closedAt = new Date();
    const closedSession = await tx.session.update({
      where: { id: session.id },
      data: { status: "CLOSED", closedAt },
      include: {
        table: {
          select: { id: true, tableCode: true, type: true, zone: true },
        },
        primaryCustomer: { select: { id: true, name: true, phone: true } },
        payment: true,
      },
    });

    let unmergedTableIds = [];
    if (session.tableId) {
      const childTables = await tx.table.findMany({
        where: { cafeId, mergedIntoTableId: session.tableId },
        select: { id: true },
      });
      if (childTables.length > 0) {
        unmergedTableIds = childTables.map((t) => t.id);
        await tx.table.updateMany({
          where: { id: { in: unmergedTableIds } },
          data: { mergedIntoTableId: null },
        });
      }
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "SESSION_CLOSED",
        entityType: "Session",
        entityId: session.id,
        metadata: {
          tableId: session.tableId || null,
          tableCode: session.table?.tableCode || null,
          isTakeaway: session.isTakeaway,
          method,
          foodSubtotal,
          poolTotal,
          taxAmount: foodTaxTotal,
          grandTotal,
          unmergedTableIds,
        },
      },
      tx,
    );

    return {
      session: closedSession,
      payment,
      breakdown: {
        foodSubtotal,
        poolTotal,
        taxAmount: foodTaxTotal,
        cgstAmount,
        sgstAmount,
        grandTotal,
      },
      unmergedTableIds,
    };
  });
};

/**
 * 5G. Printable Customer Bill / Tax Invoice Receipt (Open Pro-Forma or Closed Tax Invoice)
 */
const getSessionReceipt = async (cafeId, sessionId) => {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: {
      cafe: {
        select: {
          id: true,
          name: true,
          address: true,
          contactPhone: true,
          contactEmail: true,
          gstin: true,
          upiId: true,
          logoUrl: true,
          gstEnabled: true,
          taxInclusive: true,
          printerPaperWidth: true,
          printerHeaderText: true,
          printerFooterText: true,
          autoPrintOnClose: true,
        },
      },
      table: {
        select: {
          id: true,
          tableCode: true,
          type: true,
          zone: true,
          hourlyRate: true,
        },
      },
      primaryCustomer: {
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      },
      orders: {
        where: { status: { not: "CANCELLED" } },
        orderBy: { createdAt: "asc" },
        include: {
          items: {
            include: {
              menuItem: {
                select: {
                  id: true,
                  name: true,
                  category: true,
                  dietType: true,
                },
              },
              menuVariant: { select: { id: true, name: true } },
              addons: {
                include: { cafeAddon: { select: { id: true, name: true } } },
              },
            },
          },
        },
      },
      poolLogs: { orderBy: { startTime: "asc" } },
      payment: true,
    },
  });

  if (!session || session.cafeId !== cafeId) {
    throw new AppError(
      "Session not found in this cafe",
      404,
      "SESSION_NOT_FOUND",
    );
  }

  const computed = computeSessionTotals(session);
  const items = [];
  for (const ord of session.orders || []) {
    for (const item of ord.items || []) {
      if (item.kdsStatus === "CANCELLED") continue;
      const addons = (item.addons || []).map((a) => ({
        id: a.cafeAddonId,
        name: a.cafeAddon?.name || "Add-on",
        price: Number(a.unitPrice || 0),
      }));
      const addonsSum = addons.reduce((s, a) => s + a.price, 0);
      const unitWithAddons = Number(item.unitPrice || 0) + addonsSum;
      items.push({
        id: item.id,
        name: item.menuItem?.name || "Item",
        variantName: item.menuVariant?.name || null,
        addons,
        quantity: item.quantity,
        unitPrice: Number(item.unitPrice || 0),
        taxPercentage: Number(item.taxPercentage || 0),
        lineTotal: round2(unitWithAddons * Number(item.quantity || 1)),
      });
    }
  }

  const payment = session.payment;
  const foodSubtotal = payment
    ? Number(payment.foodTotal)
    : computed.foodSubtotal;
  const poolTotal = payment ? Number(payment.poolTotal) : computed.poolTotal;
  const taxAmount = payment ? Number(payment.taxAmount) : computed.taxAmount;
  const cgstAmount = round2(taxAmount / 2);
  const sgstAmount = round2(taxAmount - cgstAmount);
  const receiptNumber = formatReceiptNumber(session);
  const grandTotal = payment ? Number(payment.grandTotal) : computed.grandTotal;
  const upiUri = buildUpiUri(
    session.cafe,
    grandTotal,
    formatBillComment(session, receiptNumber),
  );
  const upiQrDataUrl = upiUri
    ? await QRCode.toDataURL(upiUri, { width: 220, margin: 2 })
    : null;

  return {
    sessionId: session.id,
    receiptNumber,
    isClosed: session.status === "CLOSED",
    printedAt: new Date().toISOString(),
    openedAt: session.openedAt,
    closedAt: session.closedAt,
    tableCode: session.table?.tableCode || null,
    zone: session.table?.zone || null,
    isTakeaway: session.isTakeaway,
    takeawayCode: session.takeawayCode || null,
    cafe: session.cafe,
    customer: session.primaryCustomer,
    items,
    poolLogs: session.poolLogs,
    totals: {
      foodSubtotal,
      poolTotal,
      cgstAmount,
      sgstAmount,
      taxAmount,
      grandTotal,
      paymentMethod: payment?.method || null,
      paidAt: payment?.paidAt || null,
    },
    upiUri,
    upiQrDataUrl,
  };
};

const unlockTableGeofence = async ({ cafeId, tableId, actorUserId }) => {
  const existing = await prisma.table.findFirst({
    where: { id: tableId, cafeId, isActive: true },
  });
  if (!existing) {
    throw new AppError("Table not found in this cafe", 404, "TABLE_NOT_FOUND");
  }

  const bypassUntil = new Date(Date.now() + 2 * 60 * 60 * 1000);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.table.update({
      where: { id: existing.id },
      data: { geofenceBypassUntil: bypassUntil },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "TABLE_GEOFENCE_UNLOCKED",
        entityType: "Table",
        entityId: existing.id,
        metadata: {
          tableCode: existing.tableCode,
          bypassUntil: bypassUntil.toISOString(),
        },
      },
      tx,
    );

    return updated;
  });
};

const refundSessionPayment = async ({
  cafeId,
  sessionId,
  amount,
  reason,
  pin,
  actorUserId,
}) => {
  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount <= 0) {
    throw new AppError(
      "Refund amount must be greater than 0",
      400,
      "INVALID_REFUND_AMOUNT",
    );
  }
  if (!reason || !String(reason).trim()) {
    throw new AppError(
      "Refund reason is required",
      400,
      "REFUND_REASON_REQUIRED",
    );
  }
  if (!pin || !/^\d{4}$/.test(String(pin))) {
    throw new AppError(
      "Valid 4-digit staff PIN is required for refunds",
      403,
      "PIN_REQUIRED",
    );
  }

  return prisma.$transaction(async (tx) => {
    const session = await tx.session.findUnique({
      where: { id: sessionId },
      include: {
        cafe: { select: { id: true, staffCancelPin: true } },
        payment: true,
      },
    });

    if (!session || session.cafeId !== cafeId) {
      throw new AppError(
        "Session not found in this cafe",
        404,
        "SESSION_NOT_FOUND",
      );
    }
    if (!session.payment) {
      throw new AppError(
        "No payment found for this session",
        400,
        "PAYMENT_NOT_FOUND",
      );
    }
    if (String(session.cafe.staffCancelPin) !== String(pin)) {
      throw new AppError("Invalid 4-digit staff PIN", 403, "INVALID_STAFF_PIN");
    }

    const grandTotal = Number(session.payment.grandTotal);
    const alreadyRefunded = Number(session.payment.refundedAmount || 0);
    if (alreadyRefunded + numAmount > grandTotal) {
      throw new AppError(
        `Refund exceeds remaining paid amount (₹${round2(grandTotal - alreadyRefunded)})`,
        400,
        "REFUND_EXCEEDS_PAYMENT",
      );
    }

    const updatedPayment = await tx.payment.update({
      where: { id: session.payment.id },
      data: {
        refundedAmount: round2(alreadyRefunded + numAmount),
        refundReason: String(reason).trim(),
        refundedAt: new Date(),
      },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "REFUND",
      entityId: updatedPayment.id,
      payload: {
        paymentId: updatedPayment.id,
        refundedAmount: updatedPayment.refundedAmount,
        refundReason: updatedPayment.refundReason,
        refundedAt: updatedPayment.refundedAt,
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "PAYMENT_REFUNDED",
        entityType: "Payment",
        entityId: session.payment.id,
        metadata: {
          sessionId,
          amount: numAmount,
          reason: String(reason).trim(),
          totalRefunded: Number(updatedPayment.refundedAmount),
        },
      },
      tx,
    );

    return updatedPayment;
  });
};

const getWhatsAppReceiptLink = async ({ cafeId, sessionId }) => {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: {
      cafe: { select: { id: true, name: true, enableWhatsApp: true } },
      table: { select: { tableCode: true } },
      primaryCustomer: { select: { name: true, phone: true } },
      payment: true,
    },
  });

  if (!session || session.cafeId !== cafeId) {
    throw new AppError(
      "Session not found in this cafe",
      404,
      "SESSION_NOT_FOUND",
    );
  }
  if (!session.cafe.enableWhatsApp) {
    throw new AppError(
      "WhatsApp receipt sharing is disabled for this cafe",
      403,
      "MODULE_DISABLED",
    );
  }

  const phone = String(session.primaryCustomer?.phone || "").replace(/\D/g, "");
  const waPhone = phone.length === 10 ? `91${phone}` : phone;
  const billNo = `INV-${session.id.slice(0, 8).toUpperCase()}`;
  const total = session.payment
    ? Number(session.payment.grandTotal).toFixed(2)
    : "0.00";
  const label = session.isTakeaway
    ? `Takeaway ${session.takeawayCode || ""}`.trim()
    : `Table ${session.table?.tableCode || ""}`.trim();

  const text = [
    `*${session.cafe.name}*`,
    `Bill No: ${billNo} (${label})`,
    `Guest: ${session.primaryCustomer?.name || "Guest"}`,
    `Total Paid: ₹${total}`,
    session.payment?.loyaltyPointsEarned
      ? `Loyalty Points Earned: +${session.payment.loyaltyPointsEarned} pts`
      : null,
    `Thank you for visiting!`,
  ]
    .filter(Boolean)
    .join("\n");

  const whatsappUrl = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;

  return { whatsappUrl, message: text, billNo, phone: waPhone };
};

module.exports = {
  getPublicTableContext,
  startOrJoinTableSession,
  createOrderBatch,
  getSessionDetails,
  getSessionReceipt,
  getWaiterDashboard,
  acceptOrder,
  rejectOrder,
  markItemServed,
  cancelOrderWithPin,
  cancelOrderItemWithPin,
  mergeTables,
  splitTable,
  createTakeawayOrder,
  editOrderItems,
  transferTableSession,
  closeSession,
  unlockTableGeofence,
  refundSessionPayment,
  getWhatsAppReceiptLink,
};
