const jwt = require('jsonwebtoken');
const prisma = require('../../config/db');
const env = require('../../config/env');
const AppError = require('../errors/AppError');

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('Authentication token required', 401, 'UNAUTHORIZED');
    }

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET);

    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: {
        id: true,
        cafeId: true,
        name: true,
        phone: true,
        role: true,
        isActive: true,
        planLocked: true,
        allowAnyNetwork: true,
        requireClockInToOperate: true,
        cafe: { select: { isActive: true, planExpiresAt: true } },
      },
    });

    if (!user || !user.isActive || (user.cafeId && !user.cafe?.isActive)) {
      throw new AppError('User or cafe account inactive or not found', 401, 'ACCOUNT_INACTIVE');
    }

    if (user.planLocked) {
      throw new AppError(
        'Your account is currently locked due to cafe plan limits. Contact your cafe owner.',
        403,
        'USER_PLAN_LOCKED'
      );
    }

    req.user = {
      id: user.id,
      cafeId: user.cafeId,
      name: user.name,
      phone: user.phone,
      role: user.role,
      isActive: user.isActive,
      planLocked: user.planLocked,
      allowAnyNetwork: user.allowAnyNetwork,
      requireClockInToOperate: user.requireClockInToOperate,
    };
    next();
  } catch (err) {
    if (err instanceof AppError) return next(err);
    return next(new AppError('Invalid or expired token', 401, 'INVALID_TOKEN'));
  }
};

const authorizeRoles = (...allowedRoles) => (req, res, next) => {
  if (!req.user || !allowedRoles.includes(req.user.role)) {
    return next(
      new AppError(
        `Access denied. Required role: ${allowedRoles.join(' or ')}`,
        403,
        'FORBIDDEN'
      )
    );
  }
  next();
};

const resolveCafeScope = (req, res, next) => {
  if (req.user.role === 'SUPER_ADMIN') {
    req.cafeId = req.headers['x-cafe-id'] || req.query.cafeId || req.body?.cafeId;
  } else {
    req.cafeId = req.user.cafeId;
  }

  if (!req.cafeId) {
    return next(new AppError('Cafe context (cafeId) is required', 400, 'CAFE_CONTEXT_REQUIRED'));
  }
  next();
};

module.exports = { authenticate, authorizeRoles, resolveCafeScope };
