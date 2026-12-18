const prisma = require('../../config/db');
const AppError = require('../errors/AppError');

const OPERATIONAL_ROLES = ['MANAGER', 'WAITER', 'KITCHEN'];
const SUBSCRIPTION_GRACE_DAYS = 3;

const isSubscriptionInGrace = (cafe, now = new Date()) => {
  if (!cafe?.planExpiresAt) return false;
  const expiryMs = new Date(cafe.planExpiresAt).getTime();
  const nowMs = now.getTime();
  const graceEndMs = expiryMs + SUBSCRIPTION_GRACE_DAYS * 24 * 60 * 60 * 1000;
  return nowMs > expiryMs && nowMs <= graceEndMs;
};

const isSubscriptionExpiredBeyondGrace = (cafe, now = new Date()) => {
  if (!cafe?.planExpiresAt) return false;
  const graceEndMs =
    new Date(cafe.planExpiresAt).getTime() + SUBSCRIPTION_GRACE_DAYS * 24 * 60 * 60 * 1000;
  return now.getTime() > graceEndMs;
};

/**
 * Synchronizes planLocked flags for active tables and active operational staff
 * when a cafe's SaaS limits change or when items are toggled active/inactive.
 * Keeps the oldest N active records unlocked (createdAt ASC) and locks excess records.
 */
const syncCafePlanLocks = async (tx, cafeId) => {
  const cafe = await tx.cafe.findUnique({
    where: { id: cafeId },
    select: { id: true, maxTables: true, maxOperationalUsers: true },
  });
  if (!cafe) return { lockedTableIds: [], unlockedTableIds: [], lockedUserIds: [] };

  const activeTables = await tx.table.findMany({
    where: { cafeId, isActive: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, planLocked: true },
  });

  const tablesToLock = [];
  const tablesToUnlock = [];
  activeTables.forEach((t, idx) => {
    const shouldLock = idx >= cafe.maxTables;
    if (shouldLock && !t.planLocked) tablesToLock.push(t.id);
    if (!shouldLock && t.planLocked) tablesToUnlock.push(t.id);
  });

  if (tablesToLock.length > 0) {
    await tx.table.updateMany({ where: { id: { in: tablesToLock } }, data: { planLocked: true } });
  }
  if (tablesToUnlock.length > 0) {
    await tx.table.updateMany({ where: { id: { in: tablesToUnlock } }, data: { planLocked: false } });
  }

  // Inactive tables are never operational, ensure they remain unlocked unless reactivated
  await tx.table.updateMany({
    where: { cafeId, isActive: false, planLocked: true },
    data: { planLocked: false },
  });

  const activeStaff = await tx.user.findMany({
    where: { cafeId, isActive: true, role: { in: OPERATIONAL_ROLES } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, planLocked: true },
  });

  const usersToLock = [];
  const usersToUnlock = [];
  activeStaff.forEach((u, idx) => {
    const shouldLock = idx >= cafe.maxOperationalUsers;
    if (shouldLock && !u.planLocked) usersToLock.push(u.id);
    if (!shouldLock && u.planLocked) usersToUnlock.push(u.id);
  });

  if (usersToLock.length > 0) {
    await tx.user.updateMany({ where: { id: { in: usersToLock } }, data: { planLocked: true } });
    await tx.refreshToken.updateMany({
      where: { userId: { in: usersToLock }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  if (usersToUnlock.length > 0) {
    await tx.user.updateMany({ where: { id: { in: usersToUnlock } }, data: { planLocked: false } });
  }

  await tx.user.updateMany({
    where: { cafeId, role: 'OWNER', planLocked: true },
    data: { planLocked: false },
  });

  return {
    lockedTableIds: tablesToLock,
    unlockedTableIds: tablesToUnlock,
    lockedUserIds: usersToLock,
    unlockedUserIds: usersToUnlock,
  };
};

const assertCanCreateOrActivateTable = async (cafeId, tx = prisma) => {
  const cafe = await tx.cafe.findUnique({
    where: { id: cafeId },
    select: { maxTables: true },
  });
  if (!cafe) throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');

  const activeCount = await tx.table.count({
    where: { cafeId, isActive: true },
  });
  if (activeCount >= cafe.maxTables) {
    throw new AppError(
      `Plan limit reached: your current plan allows up to ${cafe.maxTables} active tables.`,
      403,
      'PLAN_LIMIT_REACHED'
    );
  }
};

const assertCanCreateOrActivateOperationalUser = async (cafeId, role, tx = prisma) => {
  if (!OPERATIONAL_ROLES.includes(role)) return;
  const cafe = await tx.cafe.findUnique({
    where: { id: cafeId },
    select: { maxOperationalUsers: true },
  });
  if (!cafe) throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');

  const activeCount = await tx.user.count({
    where: { cafeId, isActive: true, role: { in: OPERATIONAL_ROLES } },
  });
  if (activeCount >= cafe.maxOperationalUsers) {
    throw new AppError(
      `Plan limit reached: your current plan allows up to ${cafe.maxOperationalUsers} active operational staff accounts.`,
      403,
      'PLAN_LIMIT_REACHED'
    );
  }
};

module.exports = {
  OPERATIONAL_ROLES,
  SUBSCRIPTION_GRACE_DAYS,
  isSubscriptionInGrace,
  isSubscriptionExpiredBeyondGrace,
  syncCafePlanLocks,
  assertCanCreateOrActivateTable,
  assertCanCreateOrActivateOperationalUser,
};
