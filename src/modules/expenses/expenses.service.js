const prisma = require("../../config/db");
const AppError = require("../../common/errors/AppError");
const { recordAudit } = require("../../common/services/audit.service");
const { enqueueSyncEvent } = require("../../sync/outbox");

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const listExpenses = async ({
  cafeId,
  category = null,
  paymentMethod = null,
  from = null,
  to = null,
}) => {
  const where = {
    cafeId,
    ...(category ? { category } : {}),
    ...(paymentMethod ? { paymentMethod } : {}),
    ...(from || to
      ? {
          billDate: {
            ...(from ? { gte: new Date(from) } : {}),
            ...(to ? { lte: new Date(to) } : {}),
          },
        }
      : {}),
  };

  const expenses = await prisma.cafeExpense.findMany({
    where,
    include: {
      createdByUser: { select: { id: true, name: true, role: true } },
    },
    orderBy: [{ billDate: "desc" }, { createdAt: "desc" }],
    take: 200,
  });

  const categoryTotals = {};
  let totalSpend = 0;
  let cashDrawerSpend = 0;
  for (const exp of expenses) {
    const amt = round2(exp.amount);
    totalSpend += amt;
    if (exp.deductFromCashShift) cashDrawerSpend += amt;
    categoryTotals[exp.category] = round2(
      (categoryTotals[exp.category] || 0) + amt,
    );
  }

  return {
    expenses,
    summary: {
      count: expenses.length,
      totalSpend: round2(totalSpend),
      cashDrawerSpend: round2(cashDrawerSpend),
      categoryTotals,
    },
  };
};

const createExpense = async ({
  cafeId,
  actorUserId,
  category = "OTHER",
  amount,
  paymentMethod = "CASH",
  vendorName = null,
  notes = null,
  billDate = null,
  deductFromCashShift = false,
}) => {
  const numericAmount = round2(amount);
  const useCashDrawer = Boolean(deductFromCashShift);

  if (useCashDrawer && paymentMethod !== "CASH") {
    throw new AppError(
      "Only CASH expenses can be deducted from an open cash shift drawer",
      400,
      "CASH_REQUIRED_FOR_SHIFT_DEDUCTION",
    );
  }

  return prisma.$transaction(async (tx) => {
    let linkedShiftId = null;
    if (useCashDrawer) {
      const openShift = await tx.cashShift.findFirst({
        where: { cafeId, status: "OPEN" },
        select: { id: true },
      });
      if (!openShift) {
        throw new AppError(
          "No open cash shift found. Open a cash shift or uncheck Deduct from Active Cash.",
          400,
          "NO_OPEN_SHIFT",
        );
      }
      linkedShiftId = openShift.id;
    }

    const created = await tx.cafeExpense.create({
      data: {
        cafeId,
        category,
        amount: numericAmount,
        paymentMethod,
        vendorName: vendorName ? String(vendorName).trim() : null,
        notes: notes ? String(notes).trim() : null,
        billDate: billDate ? new Date(billDate) : new Date(),
        deductFromCashShift: useCashDrawer,
        cashShiftId: linkedShiftId,
        createdByUserId: actorUserId,
      },
      include: {
        createdByUser: { select: { id: true, name: true, role: true } },
      },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "EXPENSE",
      entityId: created.id,
      payload: created,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "CAFE_EXPENSE_RECORDED",
        entityType: "CafeExpense",
        entityId: created.id,
        metadata: {
          category: created.category,
          amount: numericAmount,
          paymentMethod: created.paymentMethod,
          deductFromCashShift: useCashDrawer,
        },
      },
      tx,
    );

    return created;
  });
};

const deleteExpense = async ({ cafeId, actorUserId, expenseId }) => {
  const existing = await prisma.cafeExpense.findFirst({
    where: { id: expenseId, cafeId },
  });
  if (!existing) {
    throw new AppError("Expense record not found", 404, "EXPENSE_NOT_FOUND");
  }

  return prisma.$transaction(async (tx) => {
    await tx.cafeExpense.delete({ where: { id: existing.id } });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "EXPENSE",
      entityId: existing.id,
      action: "DELETE",
      payload: existing,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: "CAFE_EXPENSE_DELETED",
        entityType: "CafeExpense",
        entityId: existing.id,
        metadata: {
          category: existing.category,
          amount: Number(existing.amount),
        },
      },
      tx,
    );

    return { deletedId: existing.id };
  });
};

module.exports = {
  listExpenses,
  createExpense,
  deleteExpense,
};
