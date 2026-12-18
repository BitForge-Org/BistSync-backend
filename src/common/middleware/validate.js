const AppError = require('../errors/AppError');

/**
 * Validates req.body, req.params, or req.query using a lightweight validator function
 * that returns an array of error strings (empty array = valid).
 */
const validate = (validatorFn, source = 'body') => (req, res, next) => {
  const errors = validatorFn(req[source] || {});
  if (errors && errors.length > 0) {
    return next(new AppError(errors[0], 400, 'VALIDATION_ERROR', errors));
  }
  next();
};

module.exports = validate;
