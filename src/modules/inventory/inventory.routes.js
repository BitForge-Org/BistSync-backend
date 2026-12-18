const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireModule = require('../../common/middleware/requireModule');
const validate = require('../../common/middleware/validate');
const {
  validateCreateInventory,
  validateUpdateInventory,
  validateAdjustStock,
  validateMenuRecipe,
} = require('./inventory.schema');
const inventoryController = require('./inventory.controller');

const router = express.Router();

const inventoryGuard = [
  authenticate,
  authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableInventory'),
];

router.get('/inventory', ...inventoryGuard, inventoryController.listInventoryHandler);
router.post(
  '/inventory',
  ...inventoryGuard,
  validate(validateCreateInventory),
  inventoryController.createInventoryItemHandler
);
router.put(
  '/inventory/:id',
  ...inventoryGuard,
  validate(validateUpdateInventory),
  inventoryController.updateInventoryItemHandler
);
router.post(
  '/inventory/:id/adjust',
  ...inventoryGuard,
  validate(validateAdjustStock),
  inventoryController.adjustInventoryStockHandler
);
router.get(
  '/inventory/transactions',
  ...inventoryGuard,
  inventoryController.listInventoryTransactionsHandler
);

router.get(
  '/admin/menu/:menuItemId/recipe',
  ...inventoryGuard,
  inventoryController.getMenuRecipeHandler
);
router.put(
  '/admin/menu/:menuItemId/recipe',
  ...inventoryGuard,
  validate(validateMenuRecipe),
  inventoryController.saveMenuRecipeHandler
);

module.exports = router;
