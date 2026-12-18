const VALID_METHODS = ['CASH', 'UPI', 'BANK', 'CARD'];

const validateCreateSupplier = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('Supplier name is required');
  return errors;
};

const validateSupplierPurchase = (body) => {
  const errors = [];
  const totalAmount = Number(body.totalAmount);
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    errors.push('totalAmount must be greater than 0');
  }
  const paidAmount = Number(body.paidAmount ?? 0);
  if (!Number.isFinite(paidAmount) || paidAmount < 0) {
    errors.push('paidAmount cannot be negative');
  }
  if (paidAmount > totalAmount) {
    errors.push('paidAmount cannot exceed totalAmount');
  }
  if (body.paymentMethod !== undefined && !VALID_METHODS.includes(body.paymentMethod)) {
    errors.push(`paymentMethod must be one of: ${VALID_METHODS.join(', ')}`);
  }
  return errors;
};

const validateSupplierPayment = (body) => {
  const errors = [];
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    errors.push('amount must be greater than 0');
  }
  if (body.paymentMethod !== undefined && !VALID_METHODS.includes(body.paymentMethod)) {
    errors.push(`paymentMethod must be one of: ${VALID_METHODS.join(', ')}`);
  }
  return errors;
};

module.exports = {
  validateCreateSupplier,
  validateSupplierPurchase,
  validateSupplierPayment,
};
