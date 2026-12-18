const VALID_CATEGORIES = [
  'INVENTORY',
  'RENT',
  'UTILITY',
  'SALARY_ADVANCE',
  'MAINTENANCE',
  'OTHER',
];
const VALID_METHODS = ['CASH', 'UPI', 'BANK', 'CARD'];

const validateCreateExpense = (body) => {
  const errors = [];
  if (body.category !== undefined && !VALID_CATEGORIES.includes(body.category)) {
    errors.push(`category must be one of: ${VALID_CATEGORIES.join(', ')}`);
  }
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    errors.push('amount must be a positive number');
  }
  if (body.paymentMethod !== undefined && !VALID_METHODS.includes(body.paymentMethod)) {
    errors.push(`paymentMethod must be one of: ${VALID_METHODS.join(', ')}`);
  }
  if (body.deductFromCashShift !== undefined && typeof body.deductFromCashShift !== 'boolean') {
    errors.push('deductFromCashShift must be a boolean');
  }
  if (body.billDate !== undefined && Number.isNaN(new Date(body.billDate).getTime())) {
    errors.push('billDate must be a valid date');
  }
  return errors;
};

module.exports = {
  VALID_CATEGORIES,
  VALID_METHODS,
  validateCreateExpense,
};
