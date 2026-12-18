const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireModule = require('../../common/middleware/requireModule');
const validate = require('../../common/middleware/validate');
const {
  validateCreateSupplier,
  validateSupplierPurchase,
  validateSupplierPayment,
} = require('./suppliers.schema');
const suppliersController = require('./suppliers.controller');

const router = express.Router();

const guard = [
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableSuppliers'),
];

router.get('/suppliers', ...guard, suppliersController.listSuppliersHandler);
router.post('/suppliers', ...guard, validate(validateCreateSupplier), suppliersController.createSupplierHandler);
router.put('/suppliers/:id', ...guard, suppliersController.updateSupplierHandler);
router.get('/suppliers/:id/ledger', ...guard, suppliersController.getSupplierLedgerHandler);
router.post(
  '/suppliers/:id/purchases',
  ...guard,
  validate(validateSupplierPurchase),
  suppliersController.recordPurchaseHandler
);
router.post(
  '/suppliers/:id/payments',
  ...guard,
  validate(validateSupplierPayment),
  suppliersController.recordPaymentHandler
);

module.exports = router;
