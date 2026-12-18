const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../../config/db');
const env = require('../../config/env');
const AppError = require('../../common/errors/AppError');
const { recordAudit } = require('../../common/services/audit.service');
const { clockInUser } = require('../attendance/attendance.service');
const { isLoopbackIp, isIpAllowed } = require('../../common/utils/ip');
const {
  OPERATIONAL_ROLES,
  isSubscriptionExpiredBeyondGrace,
  syncCafePlanLocks,
  assertCanCreateOrActivateOperationalUser,
} = require('../../common/services/entitlement.service');

const hashToken = (rawToken) =>
  crypto.createHash('sha256').update(rawToken).digest('hex');

const issueTokenPair = async ({ user, userAgent = null }, tx = prisma) => {
  const accessToken = jwt.sign(
    { id: user.id, cafeId: user.cafeId, role: user.role, type: 'access' },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.ACCESS_TOKEN_TTL }
  );

  const rawRefreshToken = crypto.randomBytes(48).toString('hex');
  const tokenHash = hashToken(rawRefreshToken);
  const expiresAt = new Date(
    Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000
  );

  await tx.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash,
      userAgent: userAgent ? String(userAgent).slice(0, 250) : null,
      expiresAt,
    },
  });

  return { accessToken, refreshToken: rawRefreshToken, expiresAt };
};

const loginUser = async ({
  phone,
  password,
  userAgent,
  clientIp = '',
  hasForwardedHeader = false,
}) => {
  const user = await prisma.user.findUnique({
    where: { phone: phone.trim() },
    include: { cafe: true },
  });

  if (!user || !user.isActive) {
    throw new AppError('Invalid credentials or inactive account', 401, 'INVALID_CREDENTIALS');
  }

  if (user.cafeId && !user.cafe?.isActive) {
    throw new AppError(
      'This cafe is currently inactive. Contact platform support.',
      403,
      'CAFE_INACTIVE'
    );
  }

  if (user.cafeId && isSubscriptionExpiredBeyondGrace(user.cafe)) {
    throw new AppError(
      'Cafe subscription has expired past its 3-day grace window. Please renew your plan.',
      403,
      'SUBSCRIPTION_EXPIRED'
    );
  }

  if (user.planLocked) {
    throw new AppError(
      'Your account is locked under the cafe SaaS plan limit. Contact your cafe owner.',
      403,
      'USER_PLAN_LOCKED'
    );
  }

  if (
    user.cafeId &&
    !['SUPER_ADMIN', 'OWNER'].includes(user.role) &&
    !user.allowAnyNetwork &&
    user.cafe?.requireStaffIpCheck
  ) {
    const devLoopback =
      env.NODE_ENV !== 'production' && !hasForwardedHeader && isLoopbackIp(clientIp);
    if (!devLoopback && !isIpAllowed(clientIp, user.cafe.allowedPublicIps)) {
      throw new AppError(
        'Access denied: you must be connected to the cafe network to log in.',
        403,
        'NETWORK_NOT_ALLOWED',
        { detectedIp: clientIp }
      );
    }
  }

  const isMatch = await bcrypt.compare(password, user.passwordHash);
  if (!isMatch) {
    throw new AppError('Invalid credentials', 401, 'INVALID_CREDENTIALS');
  }

  const tokens = await issueTokenPair({ user, userAgent });

  let attendance = null;
  if (
    user.cafeId &&
    ['MANAGER', 'WAITER', 'KITCHEN'].includes(user.role) &&
    user.cafe?.enableAttendance !== false
  ) {
    const checkInRes = await clockInUser({
      cafeId: user.cafeId,
      userId: user.id,
      ip: clientIp || null,
      source: 'AUTO_LOGIN',
    });
    attendance = checkInRes.attendance;
  }

  await recordAudit({
    cafeId: user.cafeId,
    actorUserId: user.id,
    action: 'USER_LOGIN',
    entityType: 'User',
    entityId: user.id,
    metadata: { role: user.role, userAgent: userAgent || null },
  });

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    token: tokens.accessToken,
    user: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      role: user.role,
      cafeId: user.cafeId,
      requireClockInToOperate: user.requireClockInToOperate,
      expectedShiftStart: user.expectedShiftStart,
      expectedShiftEnd: user.expectedShiftEnd,
    },
    cafe: user.cafe || null,
    attendance,
  };
};

const rotateRefreshToken = async ({ rawRefreshToken, userAgent }) => {
  if (!rawRefreshToken) {
    throw new AppError('Refresh token is required', 401, 'REFRESH_TOKEN_MISSING');
  }

  const tokenHash = hashToken(rawRefreshToken);
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { user: { include: { cafe: true } } },
  });

  if (!stored) {
    throw new AppError('Invalid refresh token', 401, 'INVALID_REFRESH_TOKEN');
  }

  if (stored.revokedAt) {
    await prisma.refreshToken.updateMany({
      where: { userId: stored.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    await recordAudit({
      cafeId: stored.user.cafeId,
      actorUserId: stored.userId,
      action: 'REFRESH_TOKEN_REUSE_DETECTED',
      entityType: 'User',
      entityId: stored.userId,
      metadata: { userAgent: userAgent || null },
    });

    throw new AppError(
      'Security alert: refresh token reuse detected. All sessions revoked.',
      401,
      'TOKEN_REUSE_DETECTED'
    );
  }

  if (new Date() > stored.expiresAt) {
    throw new AppError('Refresh token expired. Please log in again.', 401, 'REFRESH_TOKEN_EXPIRED');
  }

  const { user } = stored;
  if (!user.isActive || (user.cafeId && !user.cafe?.isActive)) {
    throw new AppError('Account or cafe is inactive', 403, 'ACCOUNT_OR_CAFE_INACTIVE');
  }

  if (user.planLocked) {
    throw new AppError('Account locked under cafe plan limits', 403, 'USER_PLAN_LOCKED');
  }

  if (user.cafeId && isSubscriptionExpiredBeyondGrace(user.cafe)) {
    throw new AppError(
      'Cafe subscription has expired past its 3-day grace window.',
      403,
      'SUBSCRIPTION_EXPIRED'
    );
  }

  const nextTokens = await prisma.$transaction(async (tx) => {
    await tx.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });
    return issueTokenPair({ user, userAgent }, tx);
  });

  return {
    accessToken: nextTokens.accessToken,
    refreshToken: nextTokens.refreshToken,
    token: nextTokens.accessToken,
  };
};

const revokeSingleRefreshToken = async (rawRefreshToken) => {
  if (!rawRefreshToken) return;
  const tokenHash = hashToken(rawRefreshToken);
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
};

const revokeAllUserSessions = async (userId, cafeId = null) => {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  await recordAudit({
    cafeId,
    actorUserId: userId,
    action: 'USER_LOGOUT_ALL',
    entityType: 'User',
    entityId: userId,
  });
};

const getUserProfile = async (userId) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      phone: true,
      role: true,
      cafeId: true,
      planLocked: true,
      allowAnyNetwork: true,
      expectedShiftStart: true,
      expectedShiftEnd: true,
      requireClockInToOperate: true,
      cafe: true,
    },
  });
  if (!user) throw new AppError('User not found', 404, 'USER_NOT_FOUND');
  return user;
};

const createStaffAccount = async ({
  actorId,
  actorRole,
  cafeId,
  name,
  phone,
  password,
  role,
  allowAnyNetwork = false,
  expectedShiftStart = null,
  expectedShiftEnd = null,
  requireClockInToOperate = false,
}) => {
  if (role === 'OWNER' && actorRole !== 'SUPER_ADMIN') {
    throw new AppError('Only SUPER_ADMIN can create OWNER accounts', 403, 'FORBIDDEN');
  }
  if (actorRole === 'MANAGER' && !['WAITER', 'KITCHEN'].includes(role)) {
    throw new AppError('Managers can only create WAITER or KITCHEN accounts', 403, 'FORBIDDEN');
  }

  const trimmedPhone = phone.trim();
  const existing = await prisma.user.findUnique({ where: { phone: trimmedPhone } });
  if (existing) {
    throw new AppError('Phone number already registered', 409, 'DUPLICATE_PHONE');
  }

  const passwordHash = await bcrypt.hash(password, 10);

  return prisma.$transaction(async (tx) => {
    await assertCanCreateOrActivateOperationalUser(cafeId, role, tx);

    const created = await tx.user.create({
      data: {
        cafeId,
        name: name.trim(),
        phone: trimmedPhone,
        passwordHash,
        role,
        allowAnyNetwork: Boolean(allowAnyNetwork),
        expectedShiftStart: expectedShiftStart ? String(expectedShiftStart).trim() : null,
        expectedShiftEnd: expectedShiftEnd ? String(expectedShiftEnd).trim() : null,
        requireClockInToOperate: Boolean(requireClockInToOperate),
      },
      select: {
        id: true,
        name: true,
        phone: true,
        role: true,
        cafeId: true,
        isActive: true,
        planLocked: true,
        allowAnyNetwork: true,
        expectedShiftStart: true,
        expectedShiftEnd: true,
        requireClockInToOperate: true,
        createdAt: true,
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId: actorId,
        action: 'STAFF_CREATED',
        entityType: 'User',
        entityId: created.id,
        metadata: { role: created.role, phone: created.phone },
      },
      tx
    );

    return created;
  });
};

const listCafeStaff = async (cafeId) => {
  return prisma.user.findMany({
    where: { cafeId },
    select: {
      id: true,
      name: true,
      phone: true,
      role: true,
      isActive: true,
      planLocked: true,
      allowAnyNetwork: true,
      expectedShiftStart: true,
      expectedShiftEnd: true,
      requireClockInToOperate: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  });
};

const updateStaffAccount = async ({ actorId, cafeId, staffId, data }) => {
  const existing = await prisma.user.findFirst({ where: { id: staffId, cafeId } });
  if (!existing) {
    throw new AppError('Staff account not found in this cafe', 404, 'STAFF_NOT_FOUND');
  }
  if (existing.role === 'OWNER' && data.role && data.role !== 'OWNER') {
    throw new AppError('Cannot downgrade cafe OWNER role', 403, 'FORBIDDEN');
  }

  const nextPhone = data.phone !== undefined ? String(data.phone).trim() : existing.phone;
  if (nextPhone !== existing.phone) {
    const dup = await prisma.user.findUnique({ where: { phone: nextPhone } });
    if (dup && dup.id !== staffId) {
      throw new AppError('Phone number already registered', 409, 'DUPLICATE_PHONE');
    }
  }

  let passwordHash;
  if (data.password !== undefined && data.password !== '') {
    passwordHash = await bcrypt.hash(String(data.password), 10);
  }

  const nextRole = data.role !== undefined ? data.role : existing.role;
  const activating = !existing.isActive && data.isActive === true;

  return prisma.$transaction(async (tx) => {
    if (activating && OPERATIONAL_ROLES.includes(nextRole)) {
      await assertCanCreateOrActivateOperationalUser(cafeId, nextRole, tx);
    }

    const updated = await tx.user.update({
      where: { id: staffId },
      data: {
        ...(data.name !== undefined && { name: String(data.name).trim() }),
        ...(data.phone !== undefined && { phone: nextPhone }),
        ...(data.role !== undefined && { role: data.role }),
        ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
        ...(data.allowAnyNetwork !== undefined && {
          allowAnyNetwork: Boolean(data.allowAnyNetwork),
        }),
        ...(data.expectedShiftStart !== undefined && {
          expectedShiftStart: data.expectedShiftStart ? String(data.expectedShiftStart).trim() : null,
        }),
        ...(data.expectedShiftEnd !== undefined && {
          expectedShiftEnd: data.expectedShiftEnd ? String(data.expectedShiftEnd).trim() : null,
        }),
        ...(data.requireClockInToOperate !== undefined && {
          requireClockInToOperate: Boolean(data.requireClockInToOperate),
        }),
        ...(passwordHash && { passwordHash }),
      },
      select: {
        id: true,
        name: true,
        phone: true,
        role: true,
        cafeId: true,
        isActive: true,
        planLocked: true,
        allowAnyNetwork: true,
        expectedShiftStart: true,
        expectedShiftEnd: true,
        requireClockInToOperate: true,
        createdAt: true,
      },
    });

    if (data.isActive !== undefined) {
      await syncCafePlanLocks(tx, cafeId);
    }

    if (data.isActive === false) {
      await tx.refreshToken.updateMany({
        where: { userId: staffId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    await recordAudit(
      {
        cafeId,
        actorUserId: actorId,
        action: 'STAFF_UPDATED',
        entityType: 'User',
        entityId: updated.id,
        metadata: {
          updatedFields: Object.keys(data).filter((k) => k !== 'password'),
          passwordReset: Boolean(passwordHash),
          isActive: updated.isActive,
        },
      },
      tx
    );

    return updated;
  });
};

module.exports = {
  loginUser,
  rotateRefreshToken,
  revokeSingleRefreshToken,
  revokeAllUserSessions,
  getUserProfile,
  createStaffAccount,
  listCafeStaff,
  updateStaffAccount,
};
