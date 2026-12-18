const validateJoinSession = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('name is required');
  if (!body.phone || !/^\d{8,15}$/.test(String(body.phone).trim())) {
    errors.push('Valid phone (8-15 digits) is required');
  }
  return errors;
};

const validateItemInputs = (items, prefix = 'items') => {
  const errors = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item.menuItemId) errors.push(`${prefix}[${i}].menuItemId is required`);
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      errors.push(`${prefix}[${i}].quantity must be a positive integer`);
    }
    if (item.addonIds !== undefined && !Array.isArray(item.addonIds)) {
      errors.push(`${prefix}[${i}].addonIds must be an array`);
    }
  }
  return errors;
};

const validateCreateOrder = (body) => {
  const errors = [];
  const hasSessionId = Boolean(body.sessionId && String(body.sessionId).trim());
  const hasTableId = Boolean(body.tableId && String(body.tableId).trim());
  if (!hasSessionId && !hasTableId) {
    errors.push('Either sessionId or tableId is required');
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push('items must be a non-empty array');
  } else {
    errors.push(...validateItemInputs(body.items, 'items'));
  }
  return errors;
};

const validatePinCancel = (body) => {
  const errors = [];
  if (!body.pin || !/^\d{4}$/.test(String(body.pin))) {
    errors.push('Valid 4-digit pin is required');
  }
  const reason = body.cancelReason ?? body.reason;
  if (!reason || !String(reason).trim()) {
    errors.push('cancelReason is required');
  }
  return errors;
};

const validateMergeTables = (body) => {
  const errors = [];
  if (!body.primaryTableId || typeof body.primaryTableId !== 'string') {
    errors.push('primaryTableId is required');
  }
  if (!Array.isArray(body.sourceTableIds) || body.sourceTableIds.length === 0) {
    errors.push('sourceTableIds must be a non-empty array of table IDs');
  } else if (body.sourceTableIds.includes(body.primaryTableId)) {
    errors.push('primaryTableId cannot be inside sourceTableIds');
  }
  return errors;
};

const validateSplitTables = (body) => {
  const errors = [];
  if (!body.primaryTableId || typeof body.primaryTableId !== 'string') {
    errors.push('primaryTableId is required');
  }
  if (!body.targetTableId || typeof body.targetTableId !== 'string') {
    errors.push('targetTableId (table to unmerge/split out) is required');
  }
  if (body.moveOrderItemIds !== undefined && !Array.isArray(body.moveOrderItemIds)) {
    errors.push('moveOrderItemIds must be an array of OrderItem IDs');
  }
  return errors;
};

const validateTakeawayOrder = (body) => {
  const errors = [];
  if (!body.customerName || !String(body.customerName).trim()) {
    errors.push('customerName is required for takeaway orders');
  }
  if (!body.customerPhone || !/^\d{8,15}$/.test(String(body.customerPhone).trim())) {
    errors.push('Valid customerPhone (8-15 digits) is required');
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push('Takeaway order must include at least one item');
  } else {
    errors.push(...validateItemInputs(body.items, 'items'));
  }
  return errors;
};

const validateEditOrderItems = (body) => {
  const errors = [];
  const hasAdds = Array.isArray(body.addItems) && body.addItems.length > 0;
  const hasUpdates = Array.isArray(body.updateItems) && body.updateItems.length > 0;
  if (!hasAdds && !hasUpdates) {
    errors.push('Provide addItems and/or updateItems');
  }
  if (hasAdds) {
    errors.push(...validateItemInputs(body.addItems, 'addItems'));
  }
  if (hasUpdates) {
    for (let i = 0; i < body.updateItems.length; i += 1) {
      const upd = body.updateItems[i];
      if (!upd.orderItemId) errors.push(`updateItems[${i}].orderItemId is required`);
      if (
        upd.quantity !== undefined &&
        (!Number.isInteger(Number(upd.quantity)) || Number(upd.quantity) < 1)
      ) {
        errors.push(`updateItems[${i}].quantity must be an integer >= 1`);
      }
    }
  }
  return errors;
};

const validateTransferTable = (body) => {
  const errors = [];
  if (!body.fromTableId || typeof body.fromTableId !== 'string') {
    errors.push('fromTableId is required');
  }
  if (!body.toTableId || typeof body.toTableId !== 'string') {
    errors.push('toTableId is required');
  }
  if (body.fromTableId && body.toTableId && body.fromTableId === body.toTableId) {
    errors.push('fromTableId and toTableId must be different tables');
  }
  return errors;
};

const validateCloseSession = (body) => {
  const errors = [];
  if (body.method !== undefined && !['CASH', 'UPI', 'CARD'].includes(body.method)) {
    errors.push('method must be CASH, UPI, or CARD');
  }
  if (body.forceClose !== undefined && typeof body.forceClose !== 'boolean') {
    errors.push('forceClose must be a boolean');
  }
  return errors;
};

module.exports = {
  validateJoinSession,
  validateCreateOrder,
  validatePinCancel,
  validateMergeTables,
  validateSplitTables,
  validateTakeawayOrder,
  validateEditOrderItems,
  validateTransferTable,
  validateCloseSession,
};
