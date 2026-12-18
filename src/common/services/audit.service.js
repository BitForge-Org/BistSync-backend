const prisma = require('../../config/db');
const logger = require('../utils/logger');

/**
 * Records an immutable staff/system action into AuditLog.
 * Accepts an optional Prisma transaction client `tx`.
 */
const recordAudit = async (
  { cafeId = null, actorUserId = null, action, entityType, entityId, metadata = null },
  tx = prisma
) => {
  try {
    return await tx.auditLog.create({
      data: {
        cafeId,
        actorUserId,
        action,
        entityType,
        entityId: String(entityId),
        ...(metadata !== null && { metadata }),
      },
    });
  } catch (err) {
    logger.error({ err, action, entityType, entityId }, 'Failed to write AuditLog entry');
    return null;
  }
};

/**
 * Fetch paginated audit logs scoped by cafeId (or platform-wide if cafeId is null).
 */
const getAuditLogs = async ({ cafeId = null, entityType, action, limit = 50 } = {}) => {
  return prisma.auditLog.findMany({
    where: {
      ...(cafeId && { cafeId }),
      ...(entityType && { entityType }),
      ...(action && { action }),
    },
    include: {
      actorUser: { select: { id: true, name: true, role: true, phone: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Number(limit) || 50, 200),
  });
};

module.exports = { recordAudit, getAuditLogs };
