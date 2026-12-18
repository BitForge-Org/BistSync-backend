const prisma = require('../../config/db');
const AppError = require('../errors/AppError');
const asyncHandler = require('../utils/asyncHandler');

/**
 * Ensures one or more cafe-level feature module flags are enabled on the target cafe.
 */
const requireModule = (...moduleFlags) =>
  asyncHandler(async (req, res, next) => {
    let cafeId = req.cafeId || req.user?.cafeId || null;

    if (!cafeId && req.params.qrToken) {
      const table = await prisma.table.findUnique({
        where: { qrToken: req.params.qrToken },
        select: { cafeId: true },
      });
      cafeId = table?.cafeId || null;
    }

    if (!cafeId && req.params.customerId) {
      const customer = await prisma.customer.findUnique({
        where: { id: req.params.customerId },
        select: { cafeId: true },
      });
      cafeId = customer?.cafeId || null;
    }

    const sessionId = req.params.sessionId || req.body?.sessionId;
    if (!cafeId && sessionId) {
      const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { cafeId: true },
      });
      cafeId = session?.cafeId || null;
    }

    if (!cafeId) {
      return next();
    }

    const cafe = await prisma.cafe.findUnique({
      where: { id: cafeId },
      select: {
        enablePool: true,
        enableInventory: true,
        enableWallet: true,
        enableAttendance: true,
        enableExpenses: true,
        enableLoyalty: true,
        enableSuppliers: true,
        enableWhatsApp: true,
      },
    });

    if (!cafe) {
      throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
    }

    for (const flag of moduleFlags) {
      if (cafe[flag] === false) {
        throw new AppError(
          `The ${flag.replace(/^enable/, '')} module is disabled on your current cafe plan.`,
          403,
          'MODULE_DISABLED',
          { module: flag }
        );
      }
    }

    next();
  });

module.exports = requireModule;
