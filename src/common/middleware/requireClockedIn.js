const prisma = require('../../config/db');
const AppError = require('../errors/AppError');
const asyncHandler = require('../utils/asyncHandler');

/**
 * Blocks order/KDS floor actions when the authenticated staff user has
 * requireClockInToOperate = true, cafe.enableAttendance = true, and no active StaffAttendance.
 */
const requireClockedIn = asyncHandler(async (req, res, next) => {
  if (!req.user || ['SUPER_ADMIN', 'OWNER'].includes(req.user.role)) {
    return next();
  }
  if (!req.user.requireClockInToOperate) {
    return next();
  }

  const cafeId = req.cafeId || req.user.cafeId;
  if (!cafeId) return next();

  const cafe = await prisma.cafe.findUnique({
    where: { id: cafeId },
    select: { enableAttendance: true },
  });
  if (cafe?.enableAttendance === false) {
    return next();
  }

  const active = await prisma.staffAttendance.findFirst({
    where: { cafeId, userId: req.user.id, clockOutAt: null },
    select: { id: true },
  });

  if (!active) {
    throw new AppError(
      'Clock-in required: please tap Clock In in the top bar before performing floor or KDS actions.',
      403,
      'CLOCK_IN_REQUIRED'
    );
  }

  return next();
});

module.exports = requireClockedIn;
