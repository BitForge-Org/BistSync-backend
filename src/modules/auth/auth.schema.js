const validateLogin = (body) => {
  const errors = [];
  if (!body.phone || typeof body.phone !== 'string') errors.push('Phone is required');
  if (!body.password || typeof body.password !== 'string') errors.push('Password is required');
  return errors;
};

const validateCreateStaff = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('name is required');
  if (!body.phone || !String(body.phone).trim()) errors.push('phone is required');
  if (!body.password || String(body.password).length < 6) {
    errors.push('password (min 6 chars) is required');
  }
  if (!['OWNER', 'MANAGER', 'WAITER', 'KITCHEN'].includes(body.role)) {
    errors.push('role must be OWNER, MANAGER, WAITER, or KITCHEN');
  }
  return errors;
};

const validateUpdateStaff = (body) => {
  const errors = [];
  if (body.name !== undefined && !String(body.name).trim()) {
    errors.push('name cannot be empty');
  }
  if (body.phone !== undefined && !String(body.phone).trim()) {
    errors.push('phone cannot be empty');
  }
  if (body.password !== undefined && body.password !== '' && String(body.password).length < 6) {
    errors.push('password must be at least 6 characters');
  }
  if (body.role !== undefined && !['MANAGER', 'WAITER', 'KITCHEN'].includes(body.role)) {
    errors.push('role must be MANAGER, WAITER, or KITCHEN');
  }
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') {
    errors.push('isActive must be a boolean');
  }
  if (body.allowAnyNetwork !== undefined && typeof body.allowAnyNetwork !== 'boolean') {
    errors.push('allowAnyNetwork must be a boolean');
  }
  if (
    body.requireClockInToOperate !== undefined &&
    typeof body.requireClockInToOperate !== 'boolean'
  ) {
    errors.push('requireClockInToOperate must be a boolean');
  }
  return errors;
};

module.exports = { validateLogin, validateCreateStaff, validateUpdateStaff };
