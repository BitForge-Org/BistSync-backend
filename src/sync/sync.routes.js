const express = require('express');
const prisma = require('../config/db');
const AppError = require('../common/errors/AppError');
const asyncHandler = require('../common/utils/asyncHandler');

const router = express.Router();

const requireHubApiKey = asyncHandler(async (req, _res, next) => {
  const apiKey = req.header('X-Hub-Api-Key');
  if (!apiKey) {
    throw new AppError('X-Hub-Api-Key header is required', 401, 'HUB_API_KEY_REQUIRED');
  }
  const cafe = await prisma.cafe.findUnique({
    where: { hubApiKey: String(apiKey).trim() },
  });
  if (!cafe) {
    throw new AppError('Invalid Hub API Key', 401, 'INVALID_HUB_API_KEY');
  }
  req.hubCafe = cafe;
  next();
});

// POST /api/sync/push
router.post(
  '/push',
  requireHubApiKey,
  asyncHandler(async (req, res) => {
    const events = Array.isArray(req.body?.events) ? req.body.events : [];
    const cafeId = req.hubCafe.id;
    const acceptedKeys = [];

    await prisma.$transaction(async (tx) => {
      for (const evt of events) {
        const key = evt?.idempotencyKey;
        if (!key || !evt?.entityType || !evt?.entityId) continue;

        const existing = await tx.syncOutbox.findUnique({
          where: { idempotencyKey: String(key) },
          select: { id: true },
        });

        if (existing) {
          // Duplicate idempotencyKey: safely skip and acknowledge
          acceptedKeys.push(key);
          continue;
        }

        await tx.syncOutbox.create({
          data: {
            cafeId,
            entityType: String(evt.entityType),
            entityId: String(evt.entityId),
            action: evt.action === 'DELETE' ? 'DELETE' : 'UPSERT',
            payload: evt.payload || {},
            idempotencyKey: String(key),
            status: 'SYNCED',
            syncedAt: new Date(),
          },
        });
        acceptedKeys.push(key);
      }
    });

    res.json({ acceptedKeys, count: acceptedKeys.length });
  })
);

// GET /api/sync/pull?since=<ISO>
router.get(
  '/pull',
  requireHubApiKey,
  asyncHandler(async (req, res) => {
    const cafeId = req.hubCafe.id;
    const sinceDate = req.query.since ? new Date(String(req.query.since)) : new Date(0);
    const validSince = Number.isNaN(sinceDate.getTime()) ? new Date(0) : sinceDate;

    const [cafe, menuItems, tables, users] = await Promise.all([
      prisma.cafe.findUnique({ where: { id: cafeId } }),
      prisma.menuItem.findMany({
        where: { cafeId },
        include: { variants: true },
      }),
      prisma.table.findMany({ where: { cafeId } }),
      prisma.user.findMany({
        where: { cafeId, createdAt: { gte: validSince } },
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
        },
      }),
    ]);

    res.json({
      pulledAt: new Date().toISOString(),
      cafe,
      menuItems,
      tables,
      users,
    });
  })
);

module.exports = router;
