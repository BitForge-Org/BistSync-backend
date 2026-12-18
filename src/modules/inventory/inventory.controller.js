const asyncHandler = require('../../common/utils/asyncHandler');
const inventoryService = require('./inventory.service');
const { emitLowStockAlert, emitMenuUpdated, emitInventoryUpdated } = require('../../sockets/socketEvents');

const listInventoryHandler = asyncHandler(async (req, res) => {
  const result = await inventoryService.listInventory(req.cafeId);
  res.json(result);
});

const createInventoryItemHandler = asyncHandler(async (req, res) => {
  const created = await inventoryService.createInventoryItem(req.cafeId, req.user.id, req.body);
  const io = req.app.get('io');
  emitInventoryUpdated(io, req.cafeId, { inventoryItemId: created.id });
  if (created.isLowStock) {
    emitLowStockAlert(io, req.cafeId, {
      inventoryItemId: created.id,
      name: created.name,
      unit: created.unit,
      currentStock: created.currentStock,
      lowStockThreshold: created.lowStockThreshold,
    });
  }
  res.status(201).json(created);
});

const updateInventoryItemHandler = asyncHandler(async (req, res) => {
  const updated = await inventoryService.updateInventoryItem(
    req.cafeId,
    req.params.id,
    req.user.id,
    req.body
  );
  res.json(updated);
});

const adjustInventoryStockHandler = asyncHandler(async (req, res) => {
  const result = await inventoryService.adjustInventoryStock(
    req.cafeId,
    req.params.id,
    req.user.id,
    req.body
  );
  const io = req.app.get('io');
  emitInventoryUpdated(io, req.cafeId, { inventoryItemId: req.params.id });
  if (result.lowStockAlert) {
    emitLowStockAlert(io, req.cafeId, result.lowStockAlert);
  }
  if (result.menuUpdated) {
    emitMenuUpdated(io, req.cafeId);
  }
  res.json(result);
});

const listInventoryTransactionsHandler = asyncHandler(async (req, res) => {
  const rows = await inventoryService.listInventoryTransactions(req.cafeId, {
    inventoryItemId: req.query.inventoryItemId || '',
    type: req.query.type || '',
  });
  res.json(rows);
});

const getMenuRecipeHandler = asyncHandler(async (req, res) => {
  const recipe = await inventoryService.getMenuRecipe(req.cafeId, req.params.menuItemId);
  res.json(recipe);
});

const saveMenuRecipeHandler = asyncHandler(async (req, res) => {
  const recipe = await inventoryService.saveMenuRecipe(
    req.cafeId,
    req.params.menuItemId,
    req.user.id,
    req.body.ingredients
  );
  res.json(recipe);
});

module.exports = {
  listInventoryHandler,
  createInventoryItemHandler,
  updateInventoryItemHandler,
  adjustInventoryStockHandler,
  listInventoryTransactionsHandler,
  getMenuRecipeHandler,
  saveMenuRecipeHandler,
};
