const validateQrTopupRequest = (body) => {
  const errors = [];
  if (!body.customerId || typeof body.customerId !== 'string') {
    errors.push('customerId is required');
  }
  const mins = Number(body.minutes);
  if (!Number.isInteger(mins) || mins < 15) {
    errors.push('minutes must be an integer of at least 15');
  }
  const paid = Number(body.amountPaid);
  if (Number.isNaN(paid) || paid <= 0) {
    errors.push('amountPaid must be greater than 0');
  }
  if (!['UPI', 'CASH'].includes(body.paymentMethod)) {
    errors.push('paymentMethod for QR top-up must be UPI or CASH');
  }
  return errors;
};

const validateDirectWalletRecharge = (body) => {
  const errors = [];
  if (!body.phone || !/^\d{8,15}$/.test(String(body.phone).trim())) {
    errors.push('Valid customer phone (8-15 digits) is required');
  }
  const mins = Number(body.minutes);
  if (!Number.isInteger(mins) || mins <= 0) {
    errors.push('minutes must be a positive integer');
  }
  const paid = Number(body.amountPaid);
  if (body.amountPaid === undefined || body.amountPaid === '' || Number.isNaN(paid) || paid < 0) {
    errors.push('amountPaid must be a valid non-negative number');
  }
  if (!['UPI', 'CARD', 'CASH'].includes(body.paymentMethod)) {
    errors.push('paymentMethod must be UPI, CARD, or CASH');
  }
  return errors;
};

const validateStartPool = (body) => {
  const errors = [];
  if (!body.tableId && !body.sessionId) {
    errors.push('Either tableId or sessionId is required');
  }
  if (body.customerPhone && !/^\d{8,15}$/.test(String(body.customerPhone).trim())) {
    errors.push('customerPhone must be 8-15 digits');
  }
  if (!['PREPAID', 'POSTPAID'].includes(body.billingMode)) {
    errors.push('billingMode must be PREPAID or POSTPAID');
  }
  if (body.billingMode === 'PREPAID') {
    const allocated = Number(body.allocatedMins);
    if (!Number.isInteger(allocated) || allocated < 15) {
      errors.push('PREPAID mode requires allocatedMins of at least 15 minutes');
    }
  }
  return errors;
};

module.exports = {
  validateQrTopupRequest,
  validateDirectWalletRecharge,
  validateStartPool,
};
