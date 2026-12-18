const validateOpenShift = (body) => {
  const errors = [];
  if (
    body.openingFloat !== undefined &&
    body.openingFloat !== null &&
    body.openingFloat !== '' &&
    (!Number.isFinite(Number(body.openingFloat)) || Number(body.openingFloat) < 0)
  ) {
    errors.push('openingFloat must be a non-negative number');
  }
  return errors;
};

const validatePettyCash = (body) => {
  const errors = [];
  if (!Number.isFinite(Number(body.amount)) || Number(body.amount) <= 0) {
    errors.push('amount must be greater than 0');
  }
  if (!body.reason || !String(body.reason).trim()) {
    errors.push('reason is required for petty cash expense');
  }
  return errors;
};

const validateCloseShift = (body) => {
  const errors = [];
  if (
    body.actualCountedCash === undefined ||
    body.actualCountedCash === null ||
    body.actualCountedCash === '' ||
    !Number.isFinite(Number(body.actualCountedCash)) ||
    Number(body.actualCountedCash) < 0
  ) {
    errors.push('actualCountedCash must be a non-negative number');
  }
  return errors;
};

module.exports = {
  validateOpenShift,
  validatePettyCash,
  validateCloseShift,
};
