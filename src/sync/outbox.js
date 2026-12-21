const { randomUUID } = require("crypto");

/**
 * Enqueues a critical mutation into SyncOutbox inside an existing Prisma transaction
 * so local Hub PCs can reliably sync records to the cloud when online.
 */
const enqueueSyncEvent = async (
  tx,
  {
    cafeId,
    entityType,
    entityId,
    action = "UPSERT",
    payload = {},
    idempotencyKey = randomUUID(),
  },
) => {
  if (
    !tx?.syncOutbox ||
    !cafeId ||
    !entityType ||
    !entityId ||
    !idempotencyKey
  ) {
    throw new Error(
      "A Prisma transaction and complete sync event are required",
    );
  }
  if (!["UPSERT", "DELETE"].includes(action)) {
    throw new Error(`Unsupported sync action: ${action}`);
  }

  return tx.syncOutbox.create({
    data: {
      cafeId,
      entityType,
      entityId: String(entityId),
      action,
      payload: JSON.parse(JSON.stringify(payload)),
      idempotencyKey: String(idempotencyKey),
    },
  });
};

module.exports = { enqueueSyncEvent };
