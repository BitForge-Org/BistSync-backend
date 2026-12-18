const prisma = require('../../config/db');
const AppError = require('../../common/errors/AppError');
const { recordAudit } = require('../../common/services/audit.service');

const VALID_TRANSITIONS = {
  QUEUED: ['PREPARING'],
  PREPARING: ['READY'],
  READY: ['SERVED'],
};

const getKdsQueue = async (cafeId) => {
  const cafe = await prisma.cafe.findUnique({
    where: { id: cafeId },
    select: { id: true, kdsMode: true },
  });

  if (!cafe) {
    throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
  }

  const items = await prisma.orderItem.findMany({
    where: {
      kdsStatus: { in: ['QUEUED', 'PREPARING', 'READY'] },
      menuItem: { requiresKitchen: true },
      order: {
        status: 'ACCEPTED',
        session: { cafeId, status: 'OPEN' },
      },
    },
    include: {
      menuItem: {
        select: {
          id: true,
          name: true,
          category: true,
          dietType: true,
          imageUrl: true,
          requiresKitchen: true,
        },
      },
      menuVariant: { select: { id: true, name: true } },
      addons: { include: { cafeAddon: { select: { id: true, name: true } } } },
      order: {
        select: {
          id: true,
          createdAt: true,
          sessionId: true,
          session: {
            select: {
              id: true,
              isTakeaway: true,
              takeawayCode: true,
              table: { select: { id: true, tableCode: true, type: true } },
            },
          },
        },
      },
    },
    orderBy: { order: { createdAt: 'asc' } },
  });

  if (cafe.kdsMode === 'VEG_NONVEG') {
    return {
      kdsMode: 'VEG_NONVEG',
      vegItems: items.filter((i) => i.menuItem.dietType === 'VEG'),
      nonVegItems: items.filter((i) => i.menuItem.dietType === 'NON_VEG'),
    };
  }

  if (cafe.kdsMode === 'CATEGORY_SPLIT') {
    const byCategory = items.reduce((acc, item) => {
      const cat = item.menuItem?.category || 'General';
      if (!acc[cat]) acc[cat] = [];
      acc[cat].push(item);
      return acc;
    }, {});
    return {
      kdsMode: 'CATEGORY_SPLIT',
      byCategory,
      items,
    };
  }

  return {
    kdsMode: 'SINGLE',
    items,
  };
};

const updateKdsItemStatus = async (cafeId, itemId, nextStatus, actorUserId) => {
  const item = await prisma.orderItem.findUnique({
    where: { id: itemId },
    include: {
      menuItem: { select: { name: true, requiresKitchen: true } },
      order: {
        include: {
          session: { select: { id: true, cafeId: true, table: { select: { tableCode: true } } } },
        },
      },
    },
  });

  if (!item || item.order.session.cafeId !== cafeId) {
    throw new AppError('KDS item not found in this cafe', 404, 'KDS_ITEM_NOT_FOUND');
  }

  if (item.order.status !== 'ACCEPTED') {
    throw new AppError('Order has not been accepted by waiter yet', 400, 'ORDER_NOT_ACCEPTED');
  }

  const allowedNext = VALID_TRANSITIONS[item.kdsStatus] || [];
  if (!allowedNext.includes(nextStatus)) {
    throw new AppError(
      `Invalid status transition from ${item.kdsStatus} to ${nextStatus}`,
      400,
      'INVALID_STATUS_TRANSITION'
    );
  }

  return prisma.$transaction(async (tx) => {
    const isServed = nextStatus === 'SERVED';
    const servedAt = isServed ? new Date() : undefined;

    const updated = await tx.orderItem.update({
      where: { id: itemId },
      data: {
        kdsStatus: nextStatus,
        ...(isServed && { servedByUserId: actorUserId, servedAt }),
      },
      include: {
        menuItem: { select: { id: true, name: true, dietType: true, requiresKitchen: true } },
        menuVariant: { select: { id: true, name: true } },
        servedByUser: { select: { id: true, name: true, role: true } },
        addons: { include: { cafeAddon: { select: { id: true, name: true } } } },
        order: {
          select: {
            id: true,
            sessionId: true,
            session: { select: { id: true, table: { select: { tableCode: true } } } },
          },
        },
      },
    });

    if (isServed) {
      await recordAudit(
        {
          cafeId,
          actorUserId,
          action: 'ITEM_SERVED',
          entityType: 'OrderItem',
          entityId: itemId,
          metadata: {
            orderId: item.orderId,
            sessionId: item.order.sessionId,
            itemName: item.menuItem.name,
            servedAt: servedAt.toISOString(),
          },
        },
        tx
      );
    }

    return updated;
  });
};

module.exports = {
  getKdsQueue,
  updateKdsItemStatus,
};
