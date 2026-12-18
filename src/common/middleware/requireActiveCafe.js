const prisma = require('../../config/db');
const AppError = require('../errors/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { isSubscriptionExpiredBeyondGrace } = require('../services/entitlement.service');

/**
 * Ensures the target cafe is active and subscription is within grace.
 * @param {Object} options
 * @param {boolean} options.allowOpenSessionGrace - Allows viewing/settling an already OPEN session when cafe is inactive/expired.
 */
const requireActiveCafe = ({ allowOpenSessionGrace = false } = {}) =>
  asyncHandler(async (req, res, next) => {
    if (req.user?.role === 'SUPER_ADMIN') {
      return next();
    }

    let cafeId = req.cafeId || req.user?.cafeId || null;
    let sessionStatus = null;

    if (!cafeId && req.params.qrToken) {
      const table = await prisma.table.findUnique({
        where: { qrToken: req.params.qrToken },
        select: { cafeId: true, isActive: true },
      });
      if (!table || !table.isActive) {
        throw new AppError('Invalid or inactive table QR code', 404, 'TABLE_NOT_FOUND');
      }
      cafeId = table.cafeId;
    }

    const sessionId = req.params.sessionId || req.body?.sessionId;
    if (sessionId) {
      const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { cafeId: true, status: true },
      });
      if (!session) {
        throw new AppError('Session not found', 404, 'SESSION_NOT_FOUND');
      }
      if (!cafeId) {
        cafeId = session.cafeId;
      }
      sessionStatus = session.status;
    }

    if (!cafeId && req.body?.tableId) {
      const table = await prisma.table.findUnique({
        where: { id: req.body.tableId },
        select: { cafeId: true },
      });
      if (table) {
        cafeId = table.cafeId;
      }
    }

    if (!cafeId) {
      return next();
    }

    const cafe = await prisma.cafe.findUnique({
      where: { id: cafeId },
      select: { id: true, isActive: true, planExpiresAt: true },
    });

    if (!cafe) {
      throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
    }

    if (!cafe.isActive) {
      if (allowOpenSessionGrace && sessionStatus === 'OPEN') {
        req.cafeDeactivatedGrace = true;
        return next();
      }

      throw new AppError(
        'This cafe is currently inactive. Operations are temporarily suspended.',
        403,
        'CAFE_INACTIVE'
      );
    }

    if (isSubscriptionExpiredBeyondGrace(cafe)) {
      if (allowOpenSessionGrace && sessionStatus === 'OPEN') {
        req.cafeSubscriptionGrace = true;
        return next();
      }

      throw new AppError(
        'Cafe subscription has expired past its 3-day grace window. Please renew your plan to continue.',
        403,
        'SUBSCRIPTION_EXPIRED'
      );
    }

    next();
  });

module.exports = requireActiveCafe;
