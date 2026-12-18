/**
 * Enqueues a critical mutation into SyncOutbox inside an existing Prisma transaction
 * so local Hub PCs can reliably sync records to the cloud when online.
 */
const enqueueSyncEvent = async (
  tx,
  { cafeId, entityType, entityId, action = 'UPSERT', payload = {}, idempotencyKey }
) => {
  if (!tx || !cafeId || !entityType || !entityId) return null;

  const key =
    idempotencyKey ||
    `${cafeId}:${entityType}:${entityId}:${action}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

  return tx.syncOutbox.upsert({
    where: { idempotencyKey: key },
    update: {},
    create: {
      cafeId,
      entityType,
      entityId: String(entityId),
      action,
      payload,
      idempotencyKey: key,
      status: 'PENDING',
    },
  });
};

module.exports = { enqueueSyncEvent };
