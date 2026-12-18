const prisma = require('../../config/db');
const AppError = require('../errors/AppError');
const asyncHandler = require('../utils/asyncHandler');

/**
 * Verifies the 4-digit staff cancellation PIN configured on the cafe.
 */
const verifyPin = asyncHandler(async (req, res, next) => {
  const { pin } = req.body || {};
  if (!pin || !/^\d{4}$/.test(String(pin))) {
    throw new AppError('Valid 4-digit staff cancellation PIN is required', 400, 'PIN_REQUIRED');
  }

  const cafe = await prisma.cafe.findUnique({
    where: { id: req.cafeId },
    select: { staffCancelPin: true },
  });

  if (!cafe || String(pin) !== cafe.staffCancelPin) {
    throw new AppError('Invalid staff cancellation PIN', 403, 'INVALID_CANCEL_PIN');
  }

  next();
});

module.exports = verifyPin;
