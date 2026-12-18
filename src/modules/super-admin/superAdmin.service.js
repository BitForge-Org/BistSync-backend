const bcrypt = require('bcryptjs');
const prisma = require('../../config/db');
const AppError = require('../../common/errors/AppError');
const { recordAudit } = require('../../common/services/audit.service');
const { syncCafePlanLocks } = require('../../common/services/entitlement.service');

/**
 * List all cafes on the platform with operational counts (users, tables, menuItems, open sessions).
 */
const listAllCafes = async () => {
  return prisma.cafe.findMany({
    include: {
      _count: {
        select: {
          users: true,
          tables: true,
          menuItems: true,
          sessions: { where: { status: 'OPEN' } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
};

/**
 * Onboard a new Cafe and its initial OWNER user in one atomic transaction.
 */
const onboardNewCafe = async ({
  actorUserId,
  name,
  address,
  contactPhone,
  contactEmail,
  upiId,
  backupUpiId,
  gstEnabled = false,
  taxInclusive = false,
  kdsMode = 'VEG_NONVEG',
  primaryColor = '#D97706',
  themeMode = 'LIGHT',
  ownerName,
  ownerPhone,
  ownerPassword,
}) => {
  const trimmedPhone = String(ownerPhone).trim();
  const existingPhone = await prisma.user.findUnique({
    where: { phone: trimmedPhone },
  });
  if (existingPhone) {
    throw new AppError('Owner phone number is already registered', 409, 'DUPLICATE_PHONE');
  }

  const passwordHash = await bcrypt.hash(String(ownerPassword), 10);

  return prisma.$transaction(async (tx) => {
    const cafe = await tx.cafe.create({
      data: {
        name: String(name).trim(),
        address: address || null,
        contactPhone: contactPhone || null,
        contactEmail: contactEmail || null,
        upiId: upiId || null,
        backupUpiId: backupUpiId || null,
        gstEnabled: Boolean(gstEnabled),
        taxInclusive: Boolean(taxInclusive),
        kdsMode,
        primaryColor,
        themeMode,
        isActive: true,
      },
    });

    const owner = await tx.user.create({
      data: {
        cafeId: cafe.id,
        name: String(ownerName).trim(),
        phone: trimmedPhone,
        passwordHash,
        role: 'OWNER',
        isActive: true,
      },
      select: { id: true, name: true, phone: true, role: true, cafeId: true },
    });

    await recordAudit(
      {
        cafeId: cafe.id,
        actorUserId,
        action: 'CAFE_ONBOARDED',
        entityType: 'Cafe',
        entityId: cafe.id,
        metadata: { cafeName: cafe.name, ownerPhone: owner.phone },
      },
      tx
    );

    return { cafe, owner };
  });
};

/**
 * Activate or Deactivate a Cafe.
 * When deactivated (isActive = false):
 * - Immediately revokes all active RefreshTokens for staff in this cafe.
 * - Counts existing OPEN sessions (which retain graceful view/checkout access).
 */
const setCafeActiveStatus = async ({ actorUserId, cafeId, isActive, reason = null }) => {
  const existing = await prisma.cafe.findUnique({
    where: { id: cafeId },
    include: {
      _count: { select: { sessions: { where: { status: 'OPEN' } } } },
    },
  });

  if (!existing) {
    throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
  }

  return prisma.$transaction(async (tx) => {
    const updatedCafe = await tx.cafe.update({
      where: { id: cafeId },
      data: { isActive },
    });

    let revokedTokensCount = 0;
    if (!isActive) {
      const revoked = await tx.refreshToken.updateMany({
        where: {
          user: { cafeId },
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      revokedTokensCount = revoked.count;
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: isActive ? 'CAFE_ACTIVATED' : 'CAFE_DEACTIVATED',
        entityType: 'Cafe',
        entityId: cafeId,
        metadata: {
          reason,
          revokedTokensCount,
          openSessionsInGrace: existing._count.sessions,
        },
      },
      tx
    );

    return {
      cafe: updatedCafe,
      revokedTokensCount,
      openSessionsInGrace: existing._count.sessions,
    };
  });
};

/**
 * Fetch detailed cafe configuration, staff roster, operational counts, and recent 25 audit logs.
 */
const getCafeDetailsById = async (cafeId) => {
  const cafe = await prisma.cafe.findUnique({
    where: { id: cafeId },
    include: {
      users: {
        select: {
          id: true,
          name: true,
          phone: true,
          role: true,
          isActive: true,
          planLocked: true,
          allowAnyNetwork: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      },
      _count: {
        select: {
          tables: true,
          menuItems: true,
          sessions: { where: { status: 'OPEN' } },
        },
      },
    },
  });

  if (!cafe) {
    throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
  }

  const recentLogs = await prisma.auditLog.findMany({
    where: { cafeId },
    include: { actorUser: { select: { id: true, name: true, role: true } } },
    orderBy: { createdAt: 'desc' },
    take: 25,
  });

  return { ...cafe, recentLogs };
};

/**
 * Update a cafe's profile, contact info, UPIs, GST, KDS mode, PIN, or branding as Super Admin.
 */
const updateCafeBySuperAdmin = async ({ actorUserId, cafeId, data }) => {
  const existing = await prisma.cafe.findUnique({ where: { id: cafeId } });
  if (!existing) {
    throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
  }

  const {
    name,
    address,
    contactPhone,
    contactEmail,
    upiId,
    backupUpiId,
    gstEnabled,
    gstPercentage,
    taxInclusive,
    kdsMode,
    staffCancelPin,
    logoUrl,
    primaryColor,
    themeMode,
    planName,
    planExpiresAt,
    maxTables,
    maxOperationalUsers,
    enablePool,
    enableInventory,
    enableWallet,
    enableAttendance,
    enableExpenses,
    enableLoyalty,
    enableSuppliers,
    enableWhatsApp,
    requireQrGeofence,
    qrGeofenceMode,
    geoLat,
    geoLng,
    geoRadiusMeters,
    requireStaffIpCheck,
    allowedPublicIps,
  } = data;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.cafe.update({
      where: { id: cafeId },
      data: {
        ...(name !== undefined && { name: String(name).trim() }),
        ...(address !== undefined && { address }),
        ...(contactPhone !== undefined && {
          contactPhone: contactPhone ? String(contactPhone).trim() : null,
        }),
        ...(contactEmail !== undefined && {
          contactEmail: contactEmail ? String(contactEmail).trim() : null,
        }),
        ...(upiId !== undefined && { upiId: upiId ? String(upiId).trim() : null }),
        ...(backupUpiId !== undefined && {
          backupUpiId: backupUpiId ? String(backupUpiId).trim() : null,
        }),
        ...(gstEnabled !== undefined && { gstEnabled: Boolean(gstEnabled) }),
        ...(gstPercentage !== undefined && { gstPercentage: Number(gstPercentage) }),
        ...(taxInclusive !== undefined && { taxInclusive: Boolean(taxInclusive) }),
        ...(kdsMode !== undefined && { kdsMode }),
        ...(staffCancelPin !== undefined && { staffCancelPin: String(staffCancelPin) }),
        ...(logoUrl !== undefined && { logoUrl }),
        ...(primaryColor !== undefined && { primaryColor }),
        ...(themeMode !== undefined && { themeMode }),
        ...(planName !== undefined && { planName: String(planName).trim() || 'PRO' }),
        ...(planExpiresAt !== undefined && {
          planExpiresAt: planExpiresAt ? new Date(planExpiresAt) : null,
        }),
        ...(maxTables !== undefined && { maxTables: Number(maxTables) }),
        ...(maxOperationalUsers !== undefined && {
          maxOperationalUsers: Number(maxOperationalUsers),
        }),
        ...(enablePool !== undefined && { enablePool: Boolean(enablePool) }),
        ...(enableInventory !== undefined && { enableInventory: Boolean(enableInventory) }),
        ...(enableWallet !== undefined && { enableWallet: Boolean(enableWallet) }),
        ...(enableAttendance !== undefined && { enableAttendance: Boolean(enableAttendance) }),
        ...(enableExpenses !== undefined && { enableExpenses: Boolean(enableExpenses) }),
        ...(enableLoyalty !== undefined && { enableLoyalty: Boolean(enableLoyalty) }),
        ...(enableSuppliers !== undefined && { enableSuppliers: Boolean(enableSuppliers) }),
        ...(enableWhatsApp !== undefined && { enableWhatsApp: Boolean(enableWhatsApp) }),
        ...(requireQrGeofence !== undefined && { requireQrGeofence: Boolean(requireQrGeofence) }),
        ...(qrGeofenceMode !== undefined && { qrGeofenceMode }),
        ...(geoLat !== undefined && {
          geoLat: geoLat === null || geoLat === '' ? null : Number(geoLat),
        }),
        ...(geoLng !== undefined && {
          geoLng: geoLng === null || geoLng === '' ? null : Number(geoLng),
        }),
        ...(geoRadiusMeters !== undefined && { geoRadiusMeters: Number(geoRadiusMeters) }),
        ...(requireStaffIpCheck !== undefined && {
          requireStaffIpCheck: Boolean(requireStaffIpCheck),
        }),
        ...(allowedPublicIps !== undefined && {
          allowedPublicIps: allowedPublicIps ? String(allowedPublicIps).trim() : null,
        }),
      },
    });

    let planSync = null;
    if (maxTables !== undefined || maxOperationalUsers !== undefined) {
      planSync = await syncCafePlanLocks(tx, cafeId);
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'CAFE_UPDATED_BY_SUPER_ADMIN',
        entityType: 'Cafe',
        entityId: cafeId,
        metadata: { updatedFields: Object.keys(data), ...(planSync ? { planSync } : {}) },
      },
      tx
    );

    return updated;
  });
};

const listPlatformAddonCategories = async () => {
  return prisma.cafeAddonCategory.findMany({
    where: { cafeId: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
};

const createPlatformAddonCategory = async ({ actorUserId, name, sortOrder = 0, isActive = true }) => {
  const trimmedName = String(name).trim();
  const existing = await prisma.cafeAddonCategory.findFirst({
    where: { cafeId: null, name: trimmedName },
  });
  if (existing) {
    throw new AppError('Platform add-on category already exists', 409, 'DUPLICATE_CATEGORY');
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.cafeAddonCategory.create({
      data: {
        cafeId: null,
        name: trimmedName,
        sortOrder: Number(sortOrder) || 0,
        isActive: Boolean(isActive),
      },
    });

    await recordAudit(
      {
        cafeId: null,
        actorUserId,
        action: 'PLATFORM_ADDON_CATEGORY_CREATED',
        entityType: 'CafeAddonCategory',
        entityId: created.id,
        metadata: { name: created.name },
      },
      tx
    );

    return created;
  });
};

module.exports = {
  listAllCafes,
  onboardNewCafe,
  setCafeActiveStatus,
  getCafeDetailsById,
  updateCafeBySuperAdmin,
  listPlatformAddonCategories,
  createPlatformAddonCategory,
};
