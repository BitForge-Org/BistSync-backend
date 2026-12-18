const env = require('../../config/env');
const prisma = require('../../config/db');
const AppError = require('../errors/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getClientIp, isLoopbackIp, isIpAllowed } = require('../utils/ip');

/**
 * Enforces cafe public IP whitelist for operational floor staff (MANAGER, WAITER, KITCHEN).
 * OWNER and SUPER_ADMIN are always exempt so they can manage IP settings remotely without lockout.
 */
const requireCafeIp = asyncHandler(async (req, res, next) => {
  if (!req.user) return next();
  if (['SUPER_ADMIN', 'OWNER'].includes(req.user.role) || req.user.allowAnyNetwork) {
    return next();
  }

  const cafeId = req.cafeId || req.user.cafeId;
  if (!cafeId) return next();

  const cafe = await prisma.cafe.findUnique({
    where: { id: cafeId },
    select: { requireStaffIpCheck: true, allowedPublicIps: true },
  });

  if (!cafe?.requireStaffIpCheck) {
    return next();
  }

  const clientIp = getClientIp(req);
  const hasForwardedHeader = Boolean(req.headers['x-forwarded-for']);

  if (env.NODE_ENV !== 'production' && !hasForwardedHeader && isLoopbackIp(clientIp)) {
    return next();
  }

  if (!isIpAllowed(clientIp, cafe.allowedPublicIps)) {
    throw new AppError(
      'Access denied: connect to your authorized cafe Wi-Fi / public IP to continue.',
      403,
      'NETWORK_NOT_ALLOWED',
      { detectedIp: clientIp }
    );
  }

  return next();
});

module.exports = requireCafeIp;
