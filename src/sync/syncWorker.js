const prisma = require('../config/db');
const logger = require('../config/logger');

let pushTimer = null;
let pullTimer = null;
let lastPullAt = new Date(0).toISOString();

const pushPendingEvents = async () => {
  const cloudUrl = process.env.CLOUD_SYNC_URL;
  const hubKey = process.env.HUB_API_KEY;
  if (!cloudUrl || !hubKey) return;

  const pending = await prisma.syncOutbox.findMany({
    where: { status: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });

  if (pending.length === 0) return;

  try {
    const res = await fetch(`${cloudUrl.replace(/\/$/, '')}/api/sync/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Api-Key': hubKey,
      },
      body: JSON.stringify({ events: pending }),
    });

    if (!res.ok) {
      throw new Error(`Cloud sync push failed with status ${res.status}`);
    }

    const data = await res.json();
    const acceptedKeys = Array.isArray(data?.acceptedKeys) ? data.acceptedKeys : [];
    if (acceptedKeys.length > 0) {
      await prisma.syncOutbox.updateMany({
        where: { idempotencyKey: { in: acceptedKeys } },
        data: { status: 'SYNCED', syncedAt: new Date(), lastError: null },
      });
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'SyncWorker push deferred (offline or cloud unreachable)');
    await prisma.syncOutbox.updateMany({
      where: { id: { in: pending.map((p) => p.id) } },
      data: { attempts: { increment: 1 }, lastError: String(err.message).slice(0, 250) },
    });
  }
};

const pullCloudConfig = async () => {
  const cloudUrl = process.env.CLOUD_SYNC_URL;
  const hubKey = process.env.HUB_API_KEY;
  if (!cloudUrl || !hubKey) return;

  try {
    const res = await fetch(
      `${cloudUrl.replace(/\/$/, '')}/api/sync/pull?since=${encodeURIComponent(lastPullAt)}`,
      {
        headers: { 'X-Hub-Api-Key': hubKey },
      }
    );
    if (!res.ok) return;
    const data = await res.json();
    if (data?.pulledAt) lastPullAt = data.pulledAt;
  } catch (err) {
    logger.warn({ err: err.message }, 'SyncWorker pull skipped (offline or cloud unreachable)');
  }
};

const startSyncWorker = () => {
  if (process.env.SYNC_MODE !== 'HUB') return;
  if (!process.env.CLOUD_SYNC_URL || !process.env.HUB_API_KEY) {
    logger.warn('SYNC_MODE=HUB set, but CLOUD_SYNC_URL or HUB_API_KEY is missing');
    return;
  }

  logger.info('Starting Local Hub background sync worker (15s push / 3m pull)');
  pushTimer = setInterval(pushPendingEvents, 15000);
  pullTimer = setInterval(pullCloudConfig, 180000);
};

const stopSyncWorker = () => {
  if (pushTimer) clearInterval(pushTimer);
  if (pullTimer) clearInterval(pullTimer);
  pushTimer = null;
  pullTimer = null;
};

module.exports = {
  startSyncWorker,
  stopSyncWorker,
  pushPendingEvents,
  pullCloudConfig,
};
