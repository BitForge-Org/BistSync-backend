const prisma = require('../../config/db');
const env = require('../../config/env');
const logger = require('../../common/utils/logger');
const { emitPoolAlert } = require('../../sockets/socketEvents');

const warnedPoolLogIds = new Set();

const checkActivePoolTimers = async (io) => {
  const activeRuns = await prisma.poolLog.findMany({
    where: {
      endTime: null,
      billingMode: 'PREPAID',
      allocatedMins: { gt: 0 },
    },
    include: {
      session: {
        select: {
          id: true,
          cafeId: true,
          status: true,
          table: { select: { id: true, tableCode: true } },
          primaryCustomer: { select: { id: true, name: true, phone: true } },
        },
      },
    },
  });

  const activeIdSet = new Set(activeRuns.map((r) => r.id));
  for (const id of warnedPoolLogIds) {
    if (!activeIdSet.has(id)) {
      warnedPoolLogIds.delete(id);
    }
  }

  const nowMs = Date.now();

  for (const log of activeRuns) {
    if (!log.session || log.session.status !== 'OPEN') continue;

    const elapsedMins = Math.max(0, (nowMs - new Date(log.startTime).getTime()) / 60000);
    const remainingMins = Math.ceil(log.allocatedMins - elapsedMins);
    const payload = {
      poolLogId: log.id,
      sessionId: log.sessionId,
      tableId: log.session.table?.id || null,
      tableCode: log.session.table?.tableCode || 'POOL',
      customerName: log.session.primaryCustomer?.name || 'Guest',
      allocatedMins: log.allocatedMins,
      remainingMins: Math.max(0, remainingMins),
    };

    if (elapsedMins >= log.allocatedMins && !log.alertTriggered) {
      const claimed = await prisma.poolLog.updateMany({
        where: { id: log.id, alertTriggered: false },
        data: { alertTriggered: true },
      });
      if (claimed.count > 0) {
        emitPoolAlert(io, log.session.cafeId, log.sessionId, 'pool_time_expired', payload);
      }
    } else if (remainingMins > 0 && remainingMins <= 5 && !warnedPoolLogIds.has(log.id)) {
      warnedPoolLogIds.add(log.id);
      emitPoolAlert(io, log.session.cafeId, log.sessionId, 'pool_time_warning', payload);
    }
  }
};

const startPoolMonitor = (io) => {
  if (env.NODE_ENV === 'test') {
    return () => {};
  }

  const intervalId = setInterval(() => {
    checkActivePoolTimers(io).catch((err) => {
      logger.error({ err }, 'Pool timer monitor tick failed');
    });
  }, 15000);

  intervalId.unref();
  return () => clearInterval(intervalId);
};

module.exports = { checkActivePoolTimers, startPoolMonitor };
