const asyncHandler = require('../../common/utils/asyncHandler');
const suppliersService = require('./suppliers.service');

const listSuppliersHandler = asyncHandler(async (req, res) => {
  const data = await suppliersService.listSuppliers(req.cafeId);
  res.json(data);
});

const createSupplierHandler = asyncHandler(async (req, res) => {
  const created = await suppliersService.createSupplier({
    cafeId: req.cafeId,
    actorUserId: req.user.id,
    ...req.body,
  });
  res.status(201).json(created);
});

const updateSupplierHandler = asyncHandler(async (req, res) => {
  const updated = await suppliersService.updateSupplier({
    cafeId: req.cafeId,
    supplierId: req.params.id,
    data: req.body,
  });
  res.json(updated);
});

const getSupplierLedgerHandler = asyncHandler(async (req, res) => {
  const ledger = await suppliersService.getSupplierLedger({
    cafeId: req.cafeId,
    supplierId: req.params.id,
  });
  res.json(ledger);
});

const recordPurchaseHandler = asyncHandler(async (req, res) => {
  const result = await suppliersService.recordSupplierPurchase({
    cafeId: req.cafeId,
    supplierId: req.params.id,
    actorUserId: req.user.id,
    ...req.body,
  });
  res.status(201).json(result);
});

const recordPaymentHandler = asyncHandler(async (req, res) => {
  const result = await suppliersService.recordSupplierPayment({
    cafeId: req.cafeId,
    supplierId: req.params.id,
    actorUserId: req.user.id,
    ...req.body,
  });
  res.status(201).json(result);
});

module.exports = {
  listSuppliersHandler,
  createSupplierHandler,
  updateSupplierHandler,
  getSupplierLedgerHandler,
  recordPurchaseHandler,
  recordPaymentHandler,
};
