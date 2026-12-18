const prisma = require('../../config/db');
const AppError = require('../../common/errors/AppError');
const { recordAudit } = require('../../common/services/audit.service');
const { syncMenuAvailabilityForInventoryItem } = require('../inventory/inventory.service');

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const listSuppliers = async (cafeId) => {
  const suppliers = await prisma.supplier.findMany({
    where: { cafeId },
    include: {
      _count: { select: { purchases: true, payments: true } },
    },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });

  const totalBalanceDue = round2(
    suppliers.reduce((sum, s) => sum + Number(s.balanceDue || 0), 0)
  );

  return { suppliers, totalBalanceDue };
};

const createSupplier = async ({ cafeId, actorUserId, name, phone, email, gstin, address }) => {
  const trimmedName = String(name).trim();
  const created = await prisma.supplier.create({
    data: {
      cafeId,
      name: trimmedName,
      phone: phone ? String(phone).trim() : null,
      email: email ? String(email).trim() : null,
      gstin: gstin ? String(gstin).trim().toUpperCase() : null,
      address: address ? String(address).trim() : null,
    },
  });

  await recordAudit({
    cafeId,
    actorUserId,
    action: 'SUPPLIER_CREATED',
    entityType: 'Supplier',
    entityId: created.id,
    metadata: { name: created.name },
  });

  return created;
};

const updateSupplier = async ({ cafeId, supplierId, data }) => {
  const existing = await prisma.supplier.findFirst({ where: { id: supplierId, cafeId } });
  if (!existing) throw new AppError('Supplier not found', 404, 'SUPPLIER_NOT_FOUND');

  return prisma.supplier.update({
    where: { id: existing.id },
    data: {
      ...(data.name !== undefined && { name: String(data.name).trim() }),
      ...(data.phone !== undefined && { phone: data.phone ? String(data.phone).trim() : null }),
      ...(data.email !== undefined && { email: data.email ? String(data.email).trim() : null }),
      ...(data.gstin !== undefined && {
        gstin: data.gstin ? String(data.gstin).trim().toUpperCase() : null,
      }),
      ...(data.address !== undefined && {
        address: data.address ? String(data.address).trim() : null,
      }),
      ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
    },
  });
};

const getSupplierLedger = async ({ cafeId, supplierId }) => {
  const supplier = await prisma.supplier.findFirst({
    where: { id: supplierId, cafeId },
    include: {
      purchases: {
        include: {
          inventoryItem: { select: { id: true, name: true, unit: true } },
          createdByUser: { select: { id: true, name: true } },
        },
        orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
        take: 50,
      },
      payments: {
        include: {
          createdByUser: { select: { id: true, name: true } },
        },
        orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
        take: 50,
      },
    },
  });

  if (!supplier) throw new AppError('Supplier not found', 404, 'SUPPLIER_NOT_FOUND');
  return supplier;
};

const recordSupplierPurchase = async ({
  cafeId,
  supplierId,
  actorUserId,
  invoiceNo = null,
  totalAmount,
  paidAmount = 0,
  paymentMethod = 'BANK',
  notes = null,
  purchaseDate = null,
  inventoryItemId = null,
  restockQty = null,
}) => {
  const total = round2(totalAmount);
  const paid = round2(paidAmount || 0);
  const dueDelta = round2(total - paid);

  return prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.findFirst({
      where: { id: supplierId, cafeId },
    });
    if (!supplier) throw new AppError('Supplier not found', 404, 'SUPPLIER_NOT_FOUND');

    let validInventoryItem = null;
    const qtyToAdd = Number(restockQty || 0);
    if (inventoryItemId && qtyToAdd > 0) {
      validInventoryItem = await tx.inventoryItem.findFirst({
        where: { id: inventoryItemId, cafeId },
      });
      if (!validInventoryItem) {
        throw new AppError('Inventory item not found in this cafe', 404, 'INVENTORY_NOT_FOUND');
      }
    }

    const purchase = await tx.supplierPurchase.create({
      data: {
        cafeId,
        supplierId,
        invoiceNo: invoiceNo ? String(invoiceNo).trim() : null,
        totalAmount: total,
        paidAmount: paid,
        notes: notes ? String(notes).trim() : null,
        purchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),
        inventoryItemId: validInventoryItem?.id || null,
        restockQty: validInventoryItem && qtyToAdd > 0 ? qtyToAdd : null,
        createdByUserId: actorUserId,
      },
    });

    if (paid > 0) {
      await tx.supplierPayment.create({
        data: {
          cafeId,
          supplierId,
          amount: paid,
          paymentMethod,
          referenceNo: invoiceNo ? String(invoiceNo).trim() : null,
          notes: `Paid at purchase${invoiceNo ? ` (${invoiceNo})` : ''}`,
          createdByUserId: actorUserId,
        },
      });
    }

    const updatedSupplier = await tx.supplier.update({
      where: { id: supplierId },
      data: {
        balanceDue: round2(Number(supplier.balanceDue || 0) + dueDelta),
      },
    });

    if (validInventoryItem && qtyToAdd > 0) {
      const nextStock = round2(Number(validInventoryItem.currentStock || 0) + qtyToAdd);
      const updatedInv = await tx.inventoryItem.update({
        where: { id: validInventoryItem.id },
        data: { currentStock: nextStock },
      });
      await tx.inventoryTransaction.create({
        data: {
          inventoryItemId: validInventoryItem.id,
          type: 'PURCHASE',
          quantityChange: qtyToAdd,
          balanceAfter: nextStock,
          unitCost: round2(total / qtyToAdd),
          referenceId: purchase.id,
          notes: `Supplier purchase (${supplier.name})${invoiceNo ? ` #${invoiceNo}` : ''}`,
          createdByUserId: actorUserId,
        },
      });
      await syncMenuAvailabilityForInventoryItem({
        tx,
        cafeId,
        inventoryItem: updatedInv,
        actorUserId,
      });
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'SUPPLIER_PURCHASE_RECORDED',
        entityType: 'SupplierPurchase',
        entityId: purchase.id,
        metadata: { supplierId, totalAmount: total, paidAmount: paid, dueDelta },
      },
      tx
    );

    return { purchase, supplier: updatedSupplier };
  });
};

const recordSupplierPayment = async ({
  cafeId,
  supplierId,
  actorUserId,
  amount,
  paymentMethod = 'BANK',
  referenceNo = null,
  notes = null,
}) => {
  const payAmt = round2(amount);

  return prisma.$transaction(async (tx) => {
    const supplier = await tx.supplier.findFirst({ where: { id: supplierId, cafeId } });
    if (!supplier) throw new AppError('Supplier not found', 404, 'SUPPLIER_NOT_FOUND');

    const currentDue = round2(supplier.balanceDue || 0);
    if (payAmt > currentDue) {
      throw new AppError(
        `Payment amount (₹${payAmt}) exceeds remaining balance due (₹${currentDue})`,
        400,
        'PAYMENT_EXCEEDS_DUE'
      );
    }

    const payment = await tx.supplierPayment.create({
      data: {
        cafeId,
        supplierId,
        amount: payAmt,
        paymentMethod,
        referenceNo: referenceNo ? String(referenceNo).trim() : null,
        notes: notes ? String(notes).trim() : null,
        createdByUserId: actorUserId,
      },
    });

    const updatedSupplier = await tx.supplier.update({
      where: { id: supplierId },
      data: { balanceDue: round2(currentDue - payAmt) },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'SUPPLIER_PAYMENT_RECORDED',
        entityType: 'SupplierPayment',
        entityId: payment.id,
        metadata: { supplierId, amount: payAmt, paymentMethod, remainingDue: updatedSupplier.balanceDue },
      },
      tx
    );

    return { payment, supplier: updatedSupplier };
  });
};

module.exports = {
  listSuppliers,
  createSupplier,
  updateSupplier,
  getSupplierLedger,
  recordSupplierPurchase,
  recordSupplierPayment,
};
