const prisma = require("../../config/db");
const AppError = require("../../common/errors/AppError");
const { recordAudit } = require("../../common/services/audit.service");
const { enqueueSyncEvent } = require("../../sync/outbox");

const round2 = (num) => Math.round((Number(num) + Number.EPSILON) * 100) / 100;

/**
 * 1. Guest QR Top-Up Request (Creates PENDING WalletTransaction for Staff Verification)
 */
const requestQrWalletTopup = async ({
  qrToken,
  customerId,
  sessionId = null,
  minutes,
  amountPaid,
  paymentMethod,
}) => {
  const table = await prisma.table.findUnique({
    where: { qrToken },
    include: {
      cafe: { select: { id: true, name: true, upiId: true, isActive: true } },
      sessions: { where: { status: "OPEN" }, select: { id: true }, take: 1 },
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

  const customer = await prisma.customer.findFirst({
    where: { id: customerId, cafeId: table.cafeId },
  });

  if (!customer) {
    throw new AppError(
      "Customer not found in this cafe",
      404,
      "CUSTOMER_NOT_FOUND",
    );
  }

  let resolvedSessionId = sessionId || table.sessions[0]?.id || null;
  if (sessionId) {
    const sess = await prisma.session.findFirst({
      where: { id: sessionId, cafeId: table.cafeId },
      select: { id: true },
    });
    if (!sess) {
      throw new AppError(
        "Session not found in this cafe",
        404,
        "SESSION_NOT_FOUND",
      );
    }
    resolvedSessionId = sess.id;
  }

  const mins = Number(minutes);
  const amount = round2(amountPaid);

  const tx = await prisma.walletTransaction.create({
    data: {
      customerId: customer.id,
      sessionId: resolvedSessionId,
      type: "RECHARGE",
      status: "PENDING",
      minutes: mins,
      balanceAfter: customer.poolWalletMinutes,
      amountPaid: amount,
      paymentMethod,
      notes: `QR Top-up request (${mins} mins) at ${table.tableCode}`,
    },
    include: {
      customer: {
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      },
      session: { select: { id: true, table: { select: { tableCode: true } } } },
    },
  });

  const upiUri =
    paymentMethod === "UPI" && table.cafe.upiId
      ? `upi://pay?pa=${encodeURIComponent(table.cafe.upiId)}&pn=${encodeURIComponent(
          table.cafe.name,
        )}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(
          `Wallet ${mins}m - ${table.tableCode}`,
        )}`
      : null;

  return {
    transaction: tx,
    cafeId: table.cafeId,
    tableCode: table.tableCode,
    upiUri,
  };
};

/**
 * 2. Staff / Manager Approves Pending QR Wallet Top-Up (Atomic & Idempotent)
 */
const approveWalletTopup = async ({ cafeId, transactionId, actorUserId }) => {
  const existing = await prisma.walletTransaction.findUnique({
    where: { id: transactionId },
    include: { customer: true },
  });

  if (!existing || existing.customer.cafeId !== cafeId) {
    throw new AppError(
      "Wallet top-up request not found",
      404,
      "WALLET_TX_NOT_FOUND",
    );
  }
  if (existing.status !== "PENDING") {
    throw new AppError(
      `Cannot approve transaction with status ${existing.status}`,
      400,
      "INVALID_TX_STATUS",
    );
  }

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.walletTransaction.updateMany({
      where: { id: transactionId, status: "PENDING" },
      data: {
        status: "APPROVED",
        approvedByUserId: actorUserId,
      },
    });

    if (claimed.count === 0) {
      throw new AppError(
        "Wallet top-up request was already processed",
        400,
        "INVALID_TX_STATUS",
      );
    }

    const updatedCustomer = await tx.customer.update({
      where: { id: existing.customerId },
      data: {
        poolWalletMinutes: { increment: existing.minutes },
      },
      select: {
        id: true,
        name: true,
        phone: true,
        poolWalletMinutes: true,
      },
    });

    const approvedTx = await tx.walletTransaction.update({
      where: { id: transactionId },
      data: { balanceAfter: updatedCustomer.poolWalletMinutes },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "WALLET_RECHARGE_APPROVED",
        entityType: "WalletTransaction",
        entityId: approvedTx.id,
        metadata: {
          customerPhone: updatedCustomer.phone,
          minutesAdded: existing.minutes,
          newBalance: updatedCustomer.poolWalletMinutes,
          amountPaid: existing.amountPaid,
          paymentMethod: existing.paymentMethod,
        },
      },
      tx,
    );

    return {
      transaction: approvedTx,
      customer: updatedCustomer,
      sessionId: existing.sessionId,
    };
  });
};

/**
 * 3. Staff / Manager Rejects Pending QR Wallet Top-Up
 */
const rejectWalletTopup = async ({
  cafeId,
  transactionId,
  reason,
  actorUserId,
}) => {
  const existing = await prisma.walletTransaction.findUnique({
    where: { id: transactionId },
    include: { customer: true },
  });

  if (!existing || existing.customer.cafeId !== cafeId) {
    throw new AppError(
      "Wallet top-up request not found",
      404,
      "WALLET_TX_NOT_FOUND",
    );
  }
  if (existing.status !== "PENDING") {
    throw new AppError(
      `Cannot reject transaction with status ${existing.status}`,
      400,
      "INVALID_TX_STATUS",
    );
  }

  const cleanReason = reason ? String(reason).trim() : "Payment not received";

  return prisma.$transaction(async (tx) => {
    const rejectedTx = await tx.walletTransaction.update({
      where: { id: transactionId },
      data: {
        status: "REJECTED",
        approvedByUserId: actorUserId,
        notes: existing.notes
          ? `${existing.notes} [REJECTED: ${cleanReason}]`
          : cleanReason,
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "WALLET_RECHARGE_REJECTED",
        entityType: "WalletTransaction",
        entityId: rejectedTx.id,
        metadata: {
          customerPhone: existing.customer.phone,
          reason: cleanReason,
        },
      },
      tx,
    );

    return {
      transaction: rejectedTx,
      customer: {
        id: existing.customer.id,
        name: existing.customer.name,
        phone: existing.customer.phone,
        poolWalletMinutes: existing.customer.poolWalletMinutes,
      },
      sessionId: existing.sessionId,
      customerId: existing.customerId,
    };
  });
};

/**
 * 4. List Pending Wallet Top-Ups & Public / Scoped Customer Wallet Lookup
 */
const getPendingWalletTopups = async (cafeId) => {
  return prisma.walletTransaction.findMany({
    where: {
      status: "PENDING",
      customer: { cafeId },
    },
    include: {
      customer: {
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      },
      session: { select: { id: true, table: { select: { tableCode: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });
};

const getPublicCustomerWallet = async (
  customerId,
  { sessionId = "", qrToken = "" } = {},
) => {
  const cleanSessionId = sessionId ? String(sessionId).trim() : "";
  const cleanQrToken = qrToken ? String(qrToken).trim() : "";

  if (!cleanSessionId && !cleanQrToken) {
    throw new AppError(
      "sessionId or qrToken query parameter is required to look up wallet balance",
      400,
      "WALLET_VERIFICATION_REQUIRED",
    );
  }

  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    include: {
      cafe: { select: { id: true, isActive: true } },
      walletTxs: {
        orderBy: { createdAt: "desc" },
        take: 15,
      },
    },
  });
  if (!customer)
    throw new AppError("Customer not found", 404, "CUSTOMER_NOT_FOUND");

  if (cleanSessionId) {
    const sess = await prisma.session.findFirst({
      where: { id: cleanSessionId, cafeId: customer.cafeId },
      select: { id: true },
    });
    if (!sess) {
      throw new AppError(
        "Invalid session context for customer wallet",
        403,
        "FORBIDDEN",
      );
    }
  } else if (cleanQrToken) {
    const table = await prisma.table.findFirst({
      where: { qrToken: cleanQrToken, cafeId: customer.cafeId, isActive: true },
      select: { id: true },
    });
    if (!table) {
      throw new AppError(
        "Invalid table QR context for customer wallet",
        403,
        "FORBIDDEN",
      );
    }
  }

  const { cafe, ...rest } = customer;
  return rest;
};

const getCustomerWalletById = async (cafeId, customerId) => {
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, cafeId },
    include: {
      walletTxs: {
        orderBy: { createdAt: "desc" },
        take: 15,
      },
    },
  });
  if (!customer)
    throw new AppError("Customer not found", 404, "CUSTOMER_NOT_FOUND");
  return customer;
};

const getCustomerWalletByPhone = async (cafeId, phone) => {
  const cleanPhone = String(phone).trim();
  const customer = await prisma.customer.findUnique({
    where: { cafeId_phone: { cafeId, phone: cleanPhone } },
    include: {
      walletTxs: {
        orderBy: { createdAt: "desc" },
        take: 15,
      },
    },
  });
  if (!customer)
    throw new AppError("Customer not found", 404, "CUSTOMER_NOT_FOUND");
  return customer;
};

/**
 * 5. Direct Counter Top-Up (Immediate APPROVED credit by Manager / Owner / Waiter)
 */
const directCounterRecharge = async ({
  cafeId,
  name,
  phone,
  minutes,
  amountPaid,
  paymentMethod,
  notes,
  actorUserId,
}) => {
  const cleanPhone = String(phone).trim();
  const minsToAdd = Number(minutes);
  const paid = round2(amountPaid);

  return prisma.$transaction(async (tx) => {
    const customer = await tx.customer.upsert({
      where: { cafeId_phone: { cafeId, phone: cleanPhone } },
      update: {
        ...(name && name.trim() && { name: name.trim() }),
        poolWalletMinutes: { increment: minsToAdd },
      },
      create: {
        cafeId,
        name: name?.trim() || "Pool Player",
        phone: cleanPhone,
        poolWalletMinutes: minsToAdd,
      },
    });

    const walletTx = await tx.walletTransaction.create({
      data: {
        customerId: customer.id,
        type: "RECHARGE",
        status: "APPROVED",
        approvedByUserId: actorUserId,
        minutes: minsToAdd,
        balanceAfter: customer.poolWalletMinutes,
        amountPaid: paid,
        paymentMethod,
        notes: notes
          ? String(notes).trim()
          : `Counter recharge (${minsToAdd} mins)`,
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "WALLET_RECHARGED",
        entityType: "Customer",
        entityId: customer.id,
        metadata: {
          phone: cleanPhone,
          minutesAdded: minsToAdd,
          newBalance: customer.poolWalletMinutes,
          amountPaid: paid,
          paymentMethod,
        },
      },
      tx,
    );

    const openSession = await tx.session.findFirst({
      where: { cafeId, primaryCustomerId: customer.id, status: "OPEN" },
      select: { id: true },
    });

    return {
      customer,
      transaction: walletTx,
      sessionId: openSession?.id || null,
    };
  });
};

/**
 * 6. Manager-Only: Start a Pool Table Timer Run (PREPAID wallet deduction or POSTPAID stopwatch)
 */
const startPoolSessionRun = async ({
  cafeId,
  tableId = null,
  sessionId = null,
  customerId = null,
  customerPhone = null,
  customerName = null,
  billingMode,
  allocatedMins = 0,
  actorUserId,
}) => {
  return prisma.$transaction(async (tx) => {
    const cafeFlags = await tx.cafe.findUnique({
      where: { id: cafeId },
      select: { enableWallet: true },
    });
    if (billingMode === "PREPAID" && cafeFlags?.enableWallet === false) {
      throw new AppError(
        "Prepaid wallet is disabled on this cafe plan. Use POSTPAID desk payment mode.",
        403,
        "MODULE_DISABLED",
        { module: "enableWallet" },
      );
    }

    const sessionInclude = {
      table: true,
      primaryCustomer: true,
      poolLogs: { where: { endTime: null } },
    };

    const resolveOrUpsertCustomerByPhone = async () => {
      const cleanPhone = String(customerPhone).trim();
      return tx.customer.upsert({
        where: { cafeId_phone: { cafeId, phone: cleanPhone } },
        update: customerName?.trim() ? { name: customerName.trim() } : {},
        create: {
          cafeId,
          name: customerName?.trim() || "Pool Player",
          phone: cleanPhone,
        },
      });
    };

    let session = null;

    if (sessionId) {
      session = await tx.session.findUnique({
        where: { id: sessionId },
        include: sessionInclude,
      });
    } else if (tableId) {
      const table = await tx.table.findFirst({
        where: { id: tableId, cafeId, isActive: true },
        include: {
          sessions: {
            where: { status: "OPEN" },
            take: 1,
            include: sessionInclude,
          },
        },
      });

      if (!table)
        throw new AppError("Pool table not found", 404, "TABLE_NOT_FOUND");
      if (table.planLocked) {
        throw new AppError(
          "This pool table is locked under the cafe SaaS plan.",
          403,
          "TABLE_PLAN_LOCKED",
        );
      }
      if (table.type !== "POOL") {
        throw new AppError(
          "Timers can only run on POOL tables",
          400,
          "NOT_A_POOL_TABLE",
        );
      }
      if (table.mergedIntoTableId) {
        throw new AppError(
          "Table is merged into another table",
          400,
          "TABLE_MERGED",
        );
      }

      session = table.sessions[0] || null;
      if (!session) {
        let resolvedCustomerId = customerId || null;
        if (resolvedCustomerId) {
          const exists = await tx.customer.findFirst({
            where: { id: resolvedCustomerId, cafeId },
            select: { id: true },
          });
          if (!exists) {
            throw new AppError(
              "Customer does not belong to this cafe",
              400,
              "INVALID_CUSTOMER",
            );
          }
        } else if (customerPhone && String(customerPhone).trim()) {
          const upserted = await resolveOrUpsertCustomerByPhone();
          resolvedCustomerId = upserted.id;
        } else if (billingMode === "PREPAID") {
          throw new AppError(
            "Enter player phone or select an active customer before starting a PREPAID pool timer",
            400,
            "CUSTOMER_REQUIRED",
          );
        } else {
          const walkIn = await tx.customer.upsert({
            where: { cafeId_phone: { cafeId, phone: "0000000000" } },
            update: {},
            create: {
              cafeId,
              name: customerName?.trim() || "Walk-in Guest",
              phone: "0000000000",
            },
          });
          resolvedCustomerId = walkIn.id;
        }

        session = await tx.session.create({
          data: {
            cafeId,
            tableId: table.id,
            primaryCustomerId: resolvedCustomerId,
            status: "OPEN",
          },
          include: sessionInclude,
        });
      }
    }

    if (!session || session.cafeId !== cafeId || session.status !== "OPEN") {
      throw new AppError(
        "Active open session not found",
        404,
        "SESSION_NOT_OPEN",
      );
    }
    if (session.table?.type !== "POOL") {
      throw new AppError(
        "Timers can only run on POOL tables",
        400,
        "NOT_A_POOL_TABLE",
      );
    }
    if (session.table?.planLocked) {
      throw new AppError(
        "This pool table is locked under the cafe SaaS plan.",
        403,
        "TABLE_PLAN_LOCKED",
      );
    }
    if (session.poolLogs.length > 0) {
      throw new AppError(
        "A pool timer is already active on this table",
        409,
        "POOL_ALREADY_RUNNING",
      );
    }

    let payerCustomerId = customerId || null;
    if (!payerCustomerId && customerPhone && String(customerPhone).trim()) {
      const phonePlayer = await resolveOrUpsertCustomerByPhone();
      payerCustomerId = phonePlayer.id;
    }
    if (!payerCustomerId) {
      payerCustomerId = session.primaryCustomerId;
    }

    const minsToAllocate =
      billingMode === "PREPAID" ? Number(allocatedMins) : 0;
    let updatedPayer = null;

    if (billingMode === "PREPAID") {
      const payerCheck = await tx.customer.findFirst({
        where: { id: payerCustomerId, cafeId },
        select: { id: true, poolWalletMinutes: true },
      });
      if (!payerCheck) {
        throw new AppError(
          "Customer not found in this cafe",
          404,
          "CUSTOMER_NOT_FOUND",
        );
      }

      const deducted = await tx.customer.updateMany({
        where: {
          id: payerCheck.id,
          poolWalletMinutes: { gte: minsToAllocate },
        },
        data: { poolWalletMinutes: { decrement: minsToAllocate } },
      });

      if (deducted.count === 0) {
        throw new AppError(
          `Insufficient wallet balance (${payerCheck.poolWalletMinutes || 0} mins available, ${minsToAllocate} mins requested)`,
          400,
          "INSUFFICIENT_WALLET_MINUTES",
        );
      }

      updatedPayer = await tx.customer.findUnique({
        where: { id: payerCheck.id },
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      });

      await tx.walletTransaction.create({
        data: {
          customerId: payerCheck.id,
          sessionId: session.id,
          type: "DEDUCTION",
          status: "APPROVED",
          approvedByUserId: actorUserId,
          minutes: -minsToAllocate,
          balanceAfter: updatedPayer.poolWalletMinutes,
          amountPaid: 0,
          notes: `Allocated ${minsToAllocate} mins on ${session.table.tableCode}`,
        },
      });
    }

    const poolLog = await tx.poolLog.create({
      data: {
        sessionId: session.id,
        billingMode,
        startTime: new Date(),
        allocatedMins: minsToAllocate,
      },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "POOL_LOG",
      entityId: poolLog.id,
      payload: poolLog,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "POOL_TIMER_STARTED",
        entityType: "PoolLog",
        entityId: poolLog.id,
        metadata: {
          tableId: session.table.id,
          tableCode: session.table.tableCode,
          billingMode,
          allocatedMins: minsToAllocate,
          payerCustomerId,
          initiatedBy: "STAFF",
        },
      },
      tx,
    );

    return {
      poolLog,
      customer: updatedPayer || {
        id: session.primaryCustomer.id,
        name: session.primaryCustomer.name,
        phone: session.primaryCustomer.phone,
        poolWalletMinutes: session.primaryCustomer.poolWalletMinutes,
      },
      sessionId: session.id,
      cafeId,
      tableId: session.table.id,
      tableCode: session.table.tableCode,
    };
  });
};

/**
 * 7. Manager-Only: Stop Pool Table Timer Run (Refund unused PREPAID mins OR bill overtime/POSTPAID at hourlyRate)
 */
const stopPoolSessionRun = async ({ poolLogId, cafeId, actorUserId }) => {
  const poolLog = await prisma.poolLog.findUnique({
    where: { id: poolLogId },
    include: {
      session: {
        include: {
          cafe: { select: { id: true, isActive: true } },
          table: true,
          primaryCustomer: true,
        },
      },
    },
  });

  if (!poolLog || poolLog.session.cafeId !== cafeId) {
    throw new AppError("Pool run not found", 404, "POOL_LOG_NOT_FOUND");
  }
  if (poolLog.endTime) {
    throw new AppError(
      "Pool timer is already stopped",
      400,
      "POOL_ALREADY_STOPPED",
    );
  }

  const now = new Date();
  const elapsedMs = Math.max(
    0,
    now.getTime() - new Date(poolLog.startTime).getTime(),
  );
  const actualMinsUsed = Math.max(1, Math.ceil(elapsedMs / 60000));
  const ratePerMin = Number(poolLog.session.table?.hourlyRate || 0) / 60;

  let billedAmount = 0;
  let carriedForwardMins = 0;

  if (poolLog.billingMode === "PREPAID") {
    if (actualMinsUsed < poolLog.allocatedMins) {
      carriedForwardMins = poolLog.allocatedMins - actualMinsUsed;
    } else if (actualMinsUsed > poolLog.allocatedMins) {
      const overtimeMins = actualMinsUsed - poolLog.allocatedMins;
      billedAmount = round2(overtimeMins * ratePerMin);
    }
  } else {
    billedAmount = round2(actualMinsUsed * ratePerMin);
  }

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.poolLog.updateMany({
      where: { id: poolLog.id, endTime: null },
      data: {
        endTime: now,
        actualMinsUsed,
        billedAmount,
      },
    });

    if (claimed.count === 0) {
      throw new AppError(
        "Pool timer is already stopped",
        400,
        "POOL_ALREADY_STOPPED",
      );
    }

    const updatedLog = await tx.poolLog.findUnique({
      where: { id: poolLog.id },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "POOL_LOG",
      entityId: updatedLog.id,
      payload: updatedLog,
    });
    let updatedCustomer = null;

    if (carriedForwardMins > 0) {
      const lastDeduction = await tx.walletTransaction.findFirst({
        where: { sessionId: poolLog.sessionId, type: "DEDUCTION" },
        orderBy: { createdAt: "desc" },
        select: { customerId: true },
      });
      const refundCustomerId =
        lastDeduction?.customerId || poolLog.session.primaryCustomerId;

      updatedCustomer = await tx.customer.update({
        where: { id: refundCustomerId },
        data: { poolWalletMinutes: { increment: carriedForwardMins } },
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      });

      await tx.walletTransaction.create({
        data: {
          customerId: refundCustomerId,
          sessionId: poolLog.sessionId,
          type: "ADJUSTMENT",
          status: "APPROVED",
          ...(actorUserId && { approvedByUserId: actorUserId }),
          minutes: carriedForwardMins,
          balanceAfter: updatedCustomer.poolWalletMinutes,
          amountPaid: 0,
          notes: `Carried forward ${carriedForwardMins} unused mins from ${poolLog.session.table?.tableCode || "POOL"}`,
        },
      });
    }

    await recordAudit(
      {
        cafeId: poolLog.session.cafeId,
        actorUserId,
        action: "POOL_TIMER_STOPPED",
        entityType: "PoolLog",
        entityId: poolLog.id,
        metadata: {
          tableCode: poolLog.session.table?.tableCode || null,
          billingMode: poolLog.billingMode,
          actualMinsUsed,
          carriedForwardMins,
          billedAmount,
          stoppedBy: actorUserId ? "STAFF" : "QR_GUEST",
        },
      },
      tx,
    );

    return {
      poolLog: updatedLog,
      carriedForwardMins,
      customer: updatedCustomer || {
        id: poolLog.session.primaryCustomer.id,
        name: poolLog.session.primaryCustomer.name,
        phone: poolLog.session.primaryCustomer.phone,
        poolWalletMinutes: poolLog.session.primaryCustomer.poolWalletMinutes,
      },
      sessionId: poolLog.sessionId,
      cafeId: poolLog.session.cafeId,
      tableId: poolLog.session.tableId,
      tableCode: poolLog.session.table?.tableCode || null,
    };
  });
};

/**
 * 8. Fast Customer Search by Mobile Number or Name (for Global Typeahead)
 */
const searchCustomersByPhone = async (cafeId, query = "") => {
  const q = String(query || "").trim();
  return prisma.customer.findMany({
    where: {
      cafeId,
      ...(q && {
        OR: [{ phone: { contains: q } }, { name: { contains: q } }],
      }),
    },
    select: {
      id: true,
      name: true,
      phone: true,
      poolWalletMinutes: true,
      createdAt: true,
    },
    orderBy: [{ poolWalletMinutes: "desc" }, { name: "asc" }],
    take: 15,
  });
};

/**
 * 9. Wallet Money & Player Balance Dashboard
 */
const getWalletDashboard = async (cafeId, search = "") => {
  const q = String(search || "").trim();
  const customerFilter = {
    cafeId,
    ...(q && {
      OR: [{ phone: { contains: q } }, { name: { contains: q } }],
    }),
  };

  const [customers, approvedRecharges, recentTransactions] = await Promise.all([
    prisma.customer.findMany({
      where: customerFilter,
      select: {
        id: true,
        name: true,
        phone: true,
        poolWalletMinutes: true,
        createdAt: true,
        _count: { select: { walletTxs: true } },
      },
      orderBy: [{ poolWalletMinutes: "desc" }, { createdAt: "desc" }],
      take: 100,
    }),
    prisma.walletTransaction.aggregate({
      where: {
        type: "RECHARGE",
        status: "APPROVED",
        customer: { cafeId },
      },
      _sum: { amountPaid: true, minutes: true },
      _count: { id: true },
    }),
    prisma.walletTransaction.findMany({
      where: {
        customer: customerFilter,
      },
      include: {
        customer: {
          select: {
            id: true,
            name: true,
            phone: true,
            poolWalletMinutes: true,
          },
        },
        approvedByUser: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
  ]);

  const totalOutstandingMinutes = customers.reduce(
    (sum, c) => sum + (c.poolWalletMinutes || 0),
    0,
  );

  return {
    summary: {
      totalWalletMoneyCollected: round2(approvedRecharges._sum.amountPaid || 0),
      totalMinutesRecharged: Number(approvedRecharges._sum.minutes || 0),
      totalRechargeCount: approvedRecharges._count.id || 0,
      totalOutstandingMinutes,
      playersWithBalanceCount: customers.filter((c) => c.poolWalletMinutes > 0)
        .length,
    },
    customers,
    recentTransactions,
  };
};

/**
 * 10. Wallet Recharge History Endpoint
 */
const getWalletRecharges = async (
  cafeId,
  { status = "ALL", search = "" } = {},
) => {
  const cleanStatus = String(status || "ALL").toUpperCase();
  const q = String(search || "").trim();
  const allowedStatuses = ["PENDING", "APPROVED", "REJECTED"];

  return prisma.walletTransaction.findMany({
    where: {
      type: "RECHARGE",
      ...(allowedStatuses.includes(cleanStatus) ? { status: cleanStatus } : {}),
      customer: {
        cafeId,
        ...(q && {
          OR: [{ phone: { contains: q } }, { name: { contains: q } }],
        }),
      },
    },
    include: {
      customer: {
        select: { id: true, name: true, phone: true, poolWalletMinutes: true },
      },
      approvedByUser: { select: { id: true, name: true } },
      session: { select: { id: true, table: { select: { tableCode: true } } } },
    },
    orderBy: { createdAt: "desc" },
    take: 150,
  });
};

module.exports = {
  requestQrWalletTopup,
  approveWalletTopup,
  rejectWalletTopup,
  getPendingWalletTopups,
  getPublicCustomerWallet,
  getCustomerWalletById,
  getCustomerWalletByPhone,
  searchCustomersByPhone,
  getWalletDashboard,
  getWalletRecharges,
  directCounterRecharge,
  startPoolSessionRun,
  stopPoolSessionRun,
};
