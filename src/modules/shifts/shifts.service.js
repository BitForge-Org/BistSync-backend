const prisma = require("../../config/db");
const AppError = require("../../common/errors/AppError");
const { recordAudit } = require("../../common/services/audit.service");
const { enqueueSyncEvent } = require("../../sync/outbox");

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const SHIFT_INCLUDE = {
  openedByUser: { select: { id: true, name: true, role: true } },
  closedByUser: { select: { id: true, name: true, role: true } },
  pettyCashExpenses: {
    include: {
      recordedByUser: { select: { id: true, name: true, role: true } },
    },
    orderBy: { createdAt: "desc" },
  },
};

const formatShift = (shift) => {
  if (!shift) return null;
  return {
    ...shift,
    openingFloat: round2(shift.openingFloat),
    expectedCash: round2(shift.expectedCash),
    actualCountedCash:
      shift.actualCountedCash !== null && shift.actualCountedCash !== undefined
        ? round2(shift.actualCountedCash)
        : null,
    variance:
      shift.variance !== null && shift.variance !== undefined
        ? round2(shift.variance)
        : null,
    pettyCashExpenses: (shift.pettyCashExpenses || []).map((e) => ({
      ...e,
      amount: round2(e.amount),
    })),
  };
};

const computeShiftLiveMetrics = async (db, cafeId, shift) => {
  const windowFilter = {
    gte: shift.openedAt,
    ...(shift.closedAt ? { lte: shift.closedAt } : {}),
  };

  const [cashPaymentsAgg, cashWalletAgg, cashExpenseAgg] = await Promise.all([
    db.payment.aggregate({
      where: {
        method: "CASH",
        paidAt: windowFilter,
        session: { cafeId },
      },
      _sum: { grandTotal: true },
    }),
    db.walletTransaction.aggregate({
      where: {
        type: "RECHARGE",
        status: "APPROVED",
        paymentMethod: "CASH",
        createdAt: windowFilter,
        customer: { cafeId },
      },
      _sum: { amountPaid: true },
    }),
    db.cafeExpense.aggregate({
      where: {
        cafeId,
        cashShiftId: shift.id,
        deductFromCashShift: true,
        paymentMethod: "CASH",
      },
      _sum: { amount: true },
    }),
  ]);

  const openingFloat = round2(shift.openingFloat || 0);
  const cashSales = round2(cashPaymentsAgg._sum?.grandTotal || 0);
  const cashWalletRecharges = round2(cashWalletAgg._sum?.amountPaid || 0);
  const pettyCashTotal = round2(
    (shift.pettyCashExpenses || []).reduce(
      (sum, exp) => sum + Number(exp.amount || 0),
      0,
    ),
  );
  const cashCafeExpenses = round2(cashExpenseAgg._sum?.amount || 0);
  const expectedCash = round2(
    openingFloat +
      cashSales +
      cashWalletRecharges -
      pettyCashTotal -
      cashCafeExpenses,
  );

  return {
    openingFloat,
    cashSales,
    cashWalletRecharges,
    pettyCashTotal,
    cashCafeExpenses,
    expectedCash,
  };
};

const getCurrentShift = async (cafeId) => {
  const [openShift, closedShifts] = await Promise.all([
    prisma.cashShift.findFirst({
      where: { cafeId, status: "OPEN" },
      include: SHIFT_INCLUDE,
      orderBy: { openedAt: "desc" },
    }),
    prisma.cashShift.findMany({
      where: { cafeId, status: "CLOSED" },
      include: SHIFT_INCLUDE,
      orderBy: { closedAt: "desc" },
      take: 25,
    }),
  ]);

  const liveMetrics = openShift
    ? await computeShiftLiveMetrics(prisma, cafeId, openShift)
    : null;

  return {
    activeShift: openShift
      ? formatShift({ ...openShift, expectedCash: liveMetrics.expectedCash })
      : null,
    liveMetrics,
    history: closedShifts.map(formatShift),
  };
};

const openShift = async (cafeId, actorUserId, { openingFloat = 0 } = {}) => {
  const floatAmount = round2(openingFloat || 0);

  return prisma.$transaction(async (tx) => {
    const existingOpen = await tx.cashShift.findFirst({
      where: { cafeId, status: "OPEN" },
    });
    if (existingOpen) {
      throw new AppError(
        "A cash drawer shift is already open for this cafe. Close it before opening another.",
        409,
        "SHIFT_ALREADY_OPEN",
      );
    }

    const created = await tx.cashShift.create({
      data: {
        cafeId,
        openedByUserId: actorUserId,
        status: "OPEN",
        openingFloat: floatAmount,
        expectedCash: floatAmount,
      },
      include: SHIFT_INCLUDE,
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "CASH_SHIFT",
      entityId: created.id,
      payload: created,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "SHIFT_OPENED",
        entityType: "CashShift",
        entityId: created.id,
        metadata: { openingFloat: floatAmount },
      },
      tx,
    );

    const liveMetrics = await computeShiftLiveMetrics(tx, cafeId, created);
    return {
      shift: formatShift(created),
      liveMetrics,
    };
  });
};

const addPettyCash = async (
  cafeId,
  shiftId,
  actorUserId,
  { amount, reason },
) => {
  const cleanAmount = round2(amount);
  const cleanReason = String(reason).trim();

  return prisma.$transaction(async (tx) => {
    const shift = await tx.cashShift.findFirst({
      where: { id: shiftId, cafeId },
      include: SHIFT_INCLUDE,
    });
    if (!shift) {
      throw new AppError(
        "Cash shift not found in this cafe",
        404,
        "SHIFT_NOT_FOUND",
      );
    }
    if (shift.status !== "OPEN") {
      throw new AppError(
        "Cannot record petty cash on a closed shift",
        400,
        "SHIFT_NOT_OPEN",
      );
    }

    const expense = await tx.pettyCashExpense.create({
      data: {
        shiftId: shift.id,
        amount: cleanAmount,
        reason: cleanReason,
        recordedByUserId: actorUserId,
      },
      include: {
        recordedByUser: { select: { id: true, name: true, role: true } },
      },
    });

    const refreshed = await tx.cashShift.findUnique({
      where: { id: shift.id },
      include: SHIFT_INCLUDE,
    });
    const liveMetrics = await computeShiftLiveMetrics(tx, cafeId, refreshed);

    const updatedShift = await tx.cashShift.update({
      where: { id: shift.id },
      data: { expectedCash: liveMetrics.expectedCash },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "CASH_SHIFT",
      entityId: updatedShift.id,
      payload: updatedShift,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "PETTY_CASH_LOGGED",
        entityType: "PettyCashExpense",
        entityId: expense.id,
        metadata: {
          shiftId: shift.id,
          amount: cleanAmount,
          reason: cleanReason,
        },
      },
      tx,
    );

    return {
      expense: { ...expense, amount: cleanAmount },
      liveMetrics,
    };
  });
};

const closeShift = async (
  cafeId,
  shiftId,
  actorUserId,
  { actualCountedCash, closingNotes = "" },
) => {
  const counted = round2(actualCountedCash);
  const cleanNotes = closingNotes ? String(closingNotes).trim() : null;

  const result = await prisma.$transaction(async (tx) => {
    const shift = await tx.cashShift.findFirst({
      where: { id: shiftId, cafeId },
      include: SHIFT_INCLUDE,
    });
    if (!shift) {
      throw new AppError(
        "Cash shift not found in this cafe",
        404,
        "SHIFT_NOT_FOUND",
      );
    }
    if (shift.status !== "OPEN") {
      throw new AppError(
        "Shift is already closed",
        400,
        "SHIFT_ALREADY_CLOSED",
      );
    }

    const closedAt = new Date();
    const liveMetrics = await computeShiftLiveMetrics(tx, cafeId, {
      ...shift,
      closedAt,
    });
    const variance = round2(counted - liveMetrics.expectedCash);

    const updated = await tx.cashShift.update({
      where: { id: shift.id },
      data: {
        status: "CLOSED",
        closedByUserId: actorUserId,
        expectedCash: liveMetrics.expectedCash,
        actualCountedCash: counted,
        variance,
        closingNotes: cleanNotes,
        closedAt,
      },
      include: SHIFT_INCLUDE,
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "CASH_SHIFT",
      entityId: updated.id,
      payload: updated,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "SHIFT_CLOSED",
        entityType: "CashShift",
        entityId: updated.id,
        metadata: {
          openingFloat: liveMetrics.openingFloat,
          cashSales: liveMetrics.cashSales,
          cashWalletRecharges: liveMetrics.cashWalletRecharges,
          pettyCashTotal: liveMetrics.pettyCashTotal,
          expectedCash: liveMetrics.expectedCash,
          actualCountedCash: counted,
          variance,
          closingNotes: cleanNotes,
        },
      },
      tx,
    );

    return {
      shift: formatShift(updated),
      liveMetrics,
    };
  });
  if (process.env.SYNC_MODE === "HUB") {
    const { runLocalBackup } = require("../../sync/localBackup");
    await runLocalBackup();
  }
  return result;
};

const getOwnerRedFlags = async (cafeId) => {
  const [shiftsWithVariance, pinCancelAudits, wastageTxs, rejectedWallets] =
    await Promise.all([
      prisma.cashShift.findMany({
        where: { cafeId, status: "CLOSED", variance: { not: 0 } },
        include: {
          openedByUser: { select: { id: true, name: true } },
          closedByUser: { select: { id: true, name: true } },
        },
        orderBy: { closedAt: "desc" },
        take: 25,
      }),
      prisma.auditLog.findMany({
        where: {
          cafeId,
          action: { in: ["ORDER_CANCELLED", "ORDER_ITEM_CANCELLED"] },
        },
        include: {
          actorUser: { select: { id: true, name: true, role: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
      prisma.inventoryTransaction.findMany({
        where: {
          type: "WASTAGE",
          inventoryItem: { cafeId },
        },
        include: {
          inventoryItem: {
            select: { id: true, name: true, unit: true, costPerUnit: true },
          },
          createdByUser: { select: { id: true, name: true, role: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
      prisma.walletTransaction.findMany({
        where: {
          status: "REJECTED",
          customer: { cafeId },
        },
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          approvedByUser: { select: { id: true, name: true, role: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
    ]);

  const alerts = [];

  for (const s of shiftsWithVariance) {
    const variance = round2(s.variance || 0);
    const isShortage = variance < 0;
    alerts.push({
      id: `shift-${s.id}`,
      category: "SHIFT_VARIANCE",
      severity: isShortage ? "HIGH" : "MEDIUM",
      title: isShortage
        ? `Cash Drawer Shortage of ₹${Math.abs(variance).toFixed(2)}`
        : `Cash Drawer Surplus of +₹${variance.toFixed(2)}`,
      description: `Expected ₹${round2(s.expectedCash).toFixed(2)}, Counted ₹${round2(s.actualCountedCash).toFixed(2)}${s.closingNotes ? ` · "${s.closingNotes}"` : ""}`,
      actorName: s.closedByUser?.name || s.openedByUser?.name || "Manager",
      amount: variance,
      occurredAt: s.closedAt || s.openedAt,
    });
  }

  for (const a of pinCancelAudits) {
    const meta = a.metadata && typeof a.metadata === "object" ? a.metadata : {};
    alerts.push({
      id: `audit-${a.id}`,
      category: "PIN_CANCELLATION",
      severity: "HIGH",
      title:
        a.action === "ORDER_CANCELLED"
          ? "PIN Order Cancellation"
          : "PIN Order Item Cancellation",
      description: `${meta.cancelReason || "Cancelled via staff PIN"}${meta.orderId ? ` (Order #${String(meta.orderId).slice(0, 6)})` : ""}`,
      actorName: a.actorUser?.name || "Staff",
      amount: null,
      occurredAt: a.createdAt,
    });
  }

  for (const w of wastageTxs) {
    const unitCost =
      w.unitCost !== null && w.unitCost !== undefined
        ? Number(w.unitCost)
        : Number(w.inventoryItem?.costPerUnit || 0);
    const loss = round2(Math.abs(Number(w.quantityChange || 0)) * unitCost);
    alerts.push({
      id: `waste-${w.id}`,
      category: "INVENTORY_WASTAGE",
      severity: loss >= 500 ? "HIGH" : "MEDIUM",
      title: `Wastage: ${w.inventoryItem?.name || "Ingredient"} (-${Math.abs(w.quantityChange)} ${w.inventoryItem?.unit || ""})`,
      description: `Loss ₹${loss.toFixed(2)} · ${w.notes || "Spoilage / wastage logged"}`,
      actorName: w.createdByUser?.name || "Staff",
      amount: -loss,
      occurredAt: w.createdAt,
    });
  }

  for (const r of rejectedWallets) {
    alerts.push({
      id: `wallet-${r.id}`,
      category: "REJECTED_WALLET_TOPUP",
      severity: "LOW",
      title: `Rejected Wallet Recharge (+${r.minutes} mins · ₹${round2(r.amountPaid).toFixed(0)})`,
      description: `${r.customer?.name || "Guest"} (${r.customer?.phone || ""})${r.notes ? ` · ${r.notes}` : ""}`,
      actorName: r.approvedByUser?.name || "Staff",
      amount: round2(r.amountPaid),
      occurredAt: r.createdAt,
    });
  }

  alerts.sort(
    (a, b) =>
      new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
  );

  return {
    summary: {
      totalFlags: alerts.length,
      shiftVarianceCount: shiftsWithVariance.length,
      pinCancelCount: pinCancelAudits.length,
      wastageCount: wastageTxs.length,
      rejectedWalletCount: rejectedWallets.length,
    },
    alerts: alerts.slice(0, 60),
  };
};

module.exports = {
  getCurrentShift,
  openShift,
  addPettyCash,
  closeShift,
  getOwnerRedFlags,
};
