const validateKdsStatus = (body) => {
  const errors = [];
  if (!['PREPARING', 'READY', 'SERVED'].includes(body.status)) {
    errors.push('status must be PREPARING, READY, or SERVED');
  }
  return errors;
};

module.exports = { validateKdsStatus };
