const UNITS = ['GRAM', 'ML', 'PCS'];
const TX_TYPES = ['PURCHASE', 'WASTAGE', 'ADJUSTMENT', 'CANCEL_RESTOCK'];

const validateCreateInventory = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) {
    errors.push('Ingredient name is required');
  }
  if (body.unit !== undefined && !UNITS.includes(body.unit)) {
    errors.push('unit must be GRAM, ML, or PCS');
  }
  if (
    body.currentStock !== undefined &&
    (!Number.isFinite(Number(body.currentStock)) || Number(body.currentStock) < 0)
  ) {
    errors.push('currentStock must be a non-negative number');
  }
  if (
    body.lowStockThreshold !== undefined &&
    (!Number.isFinite(Number(body.lowStockThreshold)) || Number(body.lowStockThreshold) < 0)
  ) {
    errors.push('lowStockThreshold must be a non-negative number');
  }
  if (
    body.costPerUnit !== undefined &&
    (!Number.isFinite(Number(body.costPerUnit)) || Number(body.costPerUnit) < 0)
  ) {
    errors.push('costPerUnit must be a non-negative number');
  }
  return errors;
};

const validateUpdateInventory = (body) => {
  const errors = [];
  if (body.name !== undefined && !String(body.name).trim()) {
    errors.push('Ingredient name cannot be empty');
  }
  if (body.unit !== undefined && !UNITS.includes(body.unit)) {
    errors.push('unit must be GRAM, ML, or PCS');
  }
  if (
    body.lowStockThreshold !== undefined &&
    (!Number.isFinite(Number(body.lowStockThreshold)) || Number(body.lowStockThreshold) < 0)
  ) {
    errors.push('lowStockThreshold must be a non-negative number');
  }
  if (
    body.costPerUnit !== undefined &&
    (!Number.isFinite(Number(body.costPerUnit)) || Number(body.costPerUnit) < 0)
  ) {
    errors.push('costPerUnit must be a non-negative number');
  }
  return errors;
};

const validateAdjustStock = (body) => {
  const errors = [];
  if (!TX_TYPES.includes(body.type)) {
    errors.push('type must be PURCHASE, WASTAGE, ADJUSTMENT, or CANCEL_RESTOCK');
  }
  const qty = Number(body.quantity);
  if (!Number.isFinite(qty) || qty === 0) {
    errors.push('quantity must be a non-zero number');
  } else if (body.type !== 'ADJUSTMENT' && qty <= 0) {
    errors.push(`${body.type} quantity must be greater than 0`);
  }
  if (body.type === 'WASTAGE' && (!body.notes || !String(body.notes).trim())) {
    errors.push('notes reason is required when logging WASTAGE (e.g. spoiled, burnt, spilled)');
  }
  if (
    body.unitCost !== undefined &&
    body.unitCost !== null &&
    body.unitCost !== '' &&
    (!Number.isFinite(Number(body.unitCost)) || Number(body.unitCost) < 0)
  ) {
    errors.push('unitCost cannot be negative');
  }
  return errors;
};

const validateMenuRecipe = (body) => {
  const errors = [];
  if (!Array.isArray(body.ingredients)) {
    errors.push('ingredients must be an array');
    return errors;
  }
  for (let i = 0; i < body.ingredients.length; i += 1) {
    const row = body.ingredients[i] || {};
    if (!row.inventoryItemId || typeof row.inventoryItemId !== 'string') {
      errors.push(`ingredients[${i}].inventoryItemId is required`);
    }
    if (!Number.isFinite(Number(row.quantityUsed)) || Number(row.quantityUsed) <= 0) {
      errors.push(`ingredients[${i}].quantityUsed must be greater than 0`);
    }
  }
  return errors;
};

module.exports = {
  validateCreateInventory,
  validateUpdateInventory,
  validateAdjustStock,
  validateMenuRecipe,
};
