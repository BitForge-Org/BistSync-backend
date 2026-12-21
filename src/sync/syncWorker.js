const prisma = require("../config/db");
const logger = require("../common/utils/logger");

let pushTimer = null;
let pullTimer = null;
let lastPullAt = new Date(0).toISOString();

const configFields = {
  cafe: [
    "name",
    "address",
    "contactPhone",
    "contactEmail",
    "upiId",
    "backupUpiId",
    "gstEnabled",
    "gstPercentage",
    "taxInclusive",
    "kdsMode",
    "staffCancelPin",
    "logoUrl",
    "primaryColor",
    "themeMode",
    "gstin",
    "printerPaperWidth",
    "printerHeaderText",
    "printerFooterText",
    "autoPrintOnClose",
    "isActive",
    "planName",
    "planExpiresAt",
    "maxTables",
    "maxOperationalUsers",
    "enablePool",
    "enableInventory",
    "enableWallet",
    "enableAttendance",
    "enableExpenses",
    "enableLoyalty",
    "enableSuppliers",
    "enableWhatsApp",
    "requireQrGeofence",
    "qrGeofenceMode",
    "geoLat",
    "geoLng",
    "geoRadiusMeters",
    "requireStaffIpCheck",
    "allowedPublicIps",
    "enableAutoRoundOff",
    "loyaltyPointsPer100",
    "loyaltyPointValueInr",
  ],
  menuItem: [
    "name",
    "description",
    "category",
    "imageUrl",
    "basePrice",
    "dietType",
    "requiresKitchen",
    "taxPercentage",
    "isAvailable",
    "autoDisabledByInventory",
  ],
  menuVariant: [
    "name",
    "price",
    "isDefault",
    "isAvailable",
    "autoDisabledByInventory",
  ],
  table: [
    "tableCode",
    "type",
    "zoneId",
    "zone",
    "seatingCapacity",
    "hourlyRate",
    "qrToken",
    "mergedIntoTableId",
    "isActive",
    "planLocked",
    "geofenceBypassUntil",
  ],
  user: [
    "name",
    "phone",
    "role",
    "isActive",
    "planLocked",
    "allowAnyNetwork",
    "expectedShiftStart",
    "expectedShiftEnd",
    "requireClockInToOperate",
  ],
};

const pick = (source, fields) =>
  Object.fromEntries(
    fields
      .filter((field) => source[field] !== undefined)
      .map((field) => [field, source[field]]),
  );

const applyPulledConfiguration = async (data) => {
  await prisma.$transaction(async (tx) => {
    if (data.cafe) {
      await tx.cafe.updateMany({
        where: { id: data.cafe.id },
        data: pick(data.cafe, configFields.cafe),
      });
    }

    for (const item of data.menuItems || []) {
      const itemData = {
        id: item.id,
        cafeId: item.cafeId,
        ...pick(item, configFields.menuItem),
      };
      await tx.menuItem.upsert({
        where: { id: item.id },
        create: itemData,
        update: pick(item, configFields.menuItem),
      });
    }

    for (const variant of data.menuVariants || []) {
      const parent = await tx.menuItem.findFirst({
        where: { id: variant.menuItemId, cafeId: reqCafeId(data) },
        select: { id: true },
      });
      if (!parent) continue;
      const variantData = {
        id: variant.id,
        menuItemId: variant.menuItemId,
        ...pick(variant, configFields.menuVariant),
      };
      await tx.menuVariant.upsert({
        where: { id: variant.id },
        create: variantData,
        update: pick(variant, configFields.menuVariant),
      });
    }

    for (const table of data.tables || []) {
      const tableData = {
        id: table.id,
        cafeId: table.cafeId,
        ...pick(table, configFields.table),
      };
      await tx.table.upsert({
        where: { id: table.id },
        create: tableData,
        update: pick(table, configFields.table),
      });
    }

    for (const user of data.users || []) {
      await tx.user.updateMany({
        where: { id: user.id, cafeId: data.cafeId },
        data: pick(user, configFields.user),
      });
    }
  });
};

const reqCafeId = (data) => data.cafeId || data.cafe?.id;

const pushPendingEvents = async () => {
  const cloudUrl = process.env.CLOUD_SYNC_URL;
  const hubKey = process.env.HUB_API_KEY;
  if (!cloudUrl || !hubKey) return;

  let pending = [];
  try {
    pending = await prisma.syncOutbox.findMany({
      where: { status: "PENDING" },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    if (pending.length === 0) return;

    const res = await fetch(`${cloudUrl.replace(/\/$/, "")}/api/sync/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Api-Key": hubKey,
      },
      body: JSON.stringify({ events: pending }),
    });

    if (!res.ok) {
      throw new Error(`Cloud sync push failed with status ${res.status}`);
    }

    const data = await res.json();
    const acceptedKeys = Array.isArray(data?.acceptedKeys)
      ? data.acceptedKeys
      : [];
    if (acceptedKeys.length > 0) {
      await prisma.syncOutbox.updateMany({
        where: {
          status: "PENDING",
          idempotencyKey: {
            in: acceptedKeys.filter((key) =>
              pending.some((event) => event.idempotencyKey === key),
            ),
          },
        },
        data: { status: "SYNCED", syncedAt: new Date(), lastError: null },
      });
    }
    const notAccepted = pending.filter(
      (event) => !acceptedKeys.includes(event.idempotencyKey),
    );
    if (notAccepted.length) {
      await prisma.syncOutbox.updateMany({
        where: {
          id: { in: notAccepted.map((event) => event.id) },
          status: "PENDING",
        },
        data: {
          attempts: { increment: 1 },
          lastError: "Cloud did not acknowledge this event",
        },
      });
    }
  } catch (err) {
    logger.warn(
      { err: err.message },
      "SyncWorker push deferred (offline or cloud unreachable)",
    );
    if (pending.length) {
      await prisma.syncOutbox.updateMany({
        where: { id: { in: pending.map((p) => p.id) }, status: "PENDING" },
        data: {
          attempts: { increment: 1 },
          lastError: String(err.message).slice(0, 250),
        },
      });
    }
  }
};

const pullCloudConfig = async () => {
  const cloudUrl = process.env.CLOUD_SYNC_URL;
  const hubKey = process.env.HUB_API_KEY;
  if (!cloudUrl || !hubKey) return;

  try {
    const res = await fetch(
      `${cloudUrl.replace(/\/$/, "")}/api/sync/pull?since=${encodeURIComponent(lastPullAt)}`,
      {
        headers: { "X-Hub-Api-Key": hubKey },
      },
    );
    if (!res.ok)
      throw new Error(`Cloud sync pull failed with status ${res.status}`);
    const data = await res.json();
    data.cafeId = data.cafe?.id || reqCafeId(data);
    await applyPulledConfiguration(data);
    if (data?.pulledAt) lastPullAt = data.pulledAt;
  } catch (err) {
    logger.warn(
      { err: err.message },
      "SyncWorker pull skipped (offline or cloud unreachable)",
    );
  }
};

const startSyncWorker = () => {
  if (process.env.SYNC_MODE !== "HUB") return;
  if (!process.env.CLOUD_SYNC_URL || !process.env.HUB_API_KEY) {
    logger.warn(
      "SYNC_MODE=HUB set, but CLOUD_SYNC_URL or HUB_API_KEY is missing",
    );
    return;
  }

  logger.info("Starting Local Hub background sync worker (15s push / 3m pull)");
  void pushPendingEvents();
  void pullCloudConfig();
  pushTimer = setInterval(() => void pushPendingEvents(), 15000);
  pullTimer = setInterval(() => void pullCloudConfig(), 180000);
  pushTimer.unref?.();
  pullTimer.unref?.();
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
