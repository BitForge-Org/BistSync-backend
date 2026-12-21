const crypto = require('crypto');
const QRCode = require('qrcode');
const prisma = require('../../config/db');
const env = require('../../config/env');
const AppError = require('../../common/errors/AppError');
const { recordAudit } = require('../../common/services/audit.service');
const {
  syncCafePlanLocks,
  assertCanCreateOrActivateTable,
} = require('../../common/services/entitlement.service');
const { computeRecipeMetrics } = require('../inventory/inventory.service');

const MENU_INCLUDE = {
  variants: { orderBy: { price: 'asc' } },
  addonLinks: {
    include: { cafeAddon: true },
  },
};

const formatMenuItem = (item) => {
  if (!item) return item;
  const { addonLinks = [], ...rest } = item;
  const addons = addonLinks
    .map((link) => link.cafeAddon)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { ...rest, addons };
};

const formatTableWithQr = async (table) => {
  let slug = table.cafe?.slug;
  if (slug === undefined && table.cafeId && env.QR_DOMAIN_TEMPLATE) {
    const cafe = await prisma.cafe.findUnique({
      where: { id: table.cafeId },
      select: { slug: true },
    });
    slug = cafe?.slug;
  }
  const baseUrl =
    slug && env.QR_DOMAIN_TEMPLATE
      ? env.QR_DOMAIN_TEMPLATE.replace('{slug}', String(slug).trim().toLowerCase())
      : env.FRONTEND_URL;
  const qrUrl = `${baseUrl}/t/${table.qrToken}`;
  const qrDataUrl = await QRCode.toDataURL(qrUrl, { width: 300, margin: 2 });
  return { ...table, qrUrl, qrDataUrl };
};

const mapVariantInput = (v, idx) => ({
  name: String(v.name || 'Regular').trim(),
  price: Number(v.price),
  isDefault: v.isDefault !== undefined ? Boolean(v.isDefault) : idx === 0,
  isAvailable: v.isAvailable !== undefined ? Boolean(v.isAvailable) : true,
});

// ==================== CAFE SETTINGS & BRANDING ====================

const getCafeSettings = async (cafeId) => {
  const cafe = await prisma.cafe.findUnique({ where: { id: cafeId } });
  if (!cafe) throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');
  return cafe;
};

const updateCafeSettings = async (cafeId, actorUserId, data) => {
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
    gstin,
    printerPaperWidth,
    printerHeaderText,
    printerFooterText,
    autoPrintOnClose,
    requireQrGeofence,
    qrGeofenceMode,
    geoLat,
    geoLng,
    geoRadiusMeters,
    requireStaffIpCheck,
    allowedPublicIps,
    slug,
  } = data;

  let normalizedSlug;
  if (slug !== undefined) {
    const currentCafe = await prisma.cafe.findUnique({
      where: { id: cafeId },
      select: { slug: true },
    });
    normalizedSlug = slug
      ? String(slug)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '')
      : null;

    if (currentCafe?.slug && normalizedSlug !== currentCafe.slug) {
      throw new AppError(
        'Subdomain slug can only be set once and cannot be changed or deleted',
        400,
        'SLUG_IMMUTABLE'
      );
    }

    const RESERVED_SLUGS = [
      'www', 'api', 'owner', 'manager', 'waiter', 'kitchen',
      'super-admin', 'superadmin', 'admin', 'mail', 'static', 'assets',
    ];
    if (normalizedSlug && RESERVED_SLUGS.includes(normalizedSlug)) {
      throw new AppError('This subdomain slug is reserved', 400, 'RESERVED_SLUG');
    }
    if (normalizedSlug) {
      const existingSlug = await prisma.cafe.findFirst({
        where: { slug: normalizedSlug, id: { not: cafeId } },
        select: { id: true },
      });
      if (existingSlug) {
        throw new AppError('Subdomain slug is already taken', 409, 'SLUG_TAKEN');
      }
    }
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.cafe.update({
      where: { id: cafeId },
      data: {
        ...(normalizedSlug !== undefined && { slug: normalizedSlug }),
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
        ...(gstin !== undefined && { gstin: gstin ? String(gstin).trim() : null }),
        ...(printerPaperWidth !== undefined && { printerPaperWidth }),
        ...(printerHeaderText !== undefined && {
          printerHeaderText: printerHeaderText ? String(printerHeaderText).trim() : null,
        }),
        ...(printerFooterText !== undefined && {
          printerFooterText: printerFooterText ? String(printerFooterText).trim() : null,
        }),
        ...(autoPrintOnClose !== undefined && {
          autoPrintOnClose: Boolean(autoPrintOnClose),
        }),
        ...(requireQrGeofence !== undefined && {
          requireQrGeofence: Boolean(requireQrGeofence),
        }),
        ...(qrGeofenceMode !== undefined && { qrGeofenceMode }),
        ...(geoLat !== undefined && {
          geoLat: geoLat === null || geoLat === '' ? null : Number(geoLat),
        }),
        ...(geoLng !== undefined && {
          geoLng: geoLng === null || geoLng === '' ? null : Number(geoLng),
        }),
        ...(geoRadiusMeters !== undefined && {
          geoRadiusMeters: Number(geoRadiusMeters) || 150,
        }),
        ...(requireStaffIpCheck !== undefined && {
          requireStaffIpCheck: Boolean(requireStaffIpCheck),
        }),
        ...(allowedPublicIps !== undefined && {
          allowedPublicIps: allowedPublicIps ? String(allowedPublicIps).trim() : null,
        }),
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'CAFE_SETTINGS_UPDATED',
        entityType: 'Cafe',
        entityId: cafeId,
        metadata: {
          kdsMode: updated.kdsMode,
          gstEnabled: updated.gstEnabled,
          taxInclusive: updated.taxInclusive,
          printerPaperWidth: updated.printerPaperWidth,
          autoPrintOnClose: updated.autoPrintOnClose,
        },
      },
      tx
    );

    return updated;
  });
};

// ==================== DYNAMIC ADD-ON CATEGORIES & SHARED CAFE ADD-ON LIBRARY ====================

const listAddonCategories = async (cafeId) => {
  return prisma.cafeAddonCategory.findMany({
    where: {
      OR: [{ cafeId: null }, { cafeId }],
    },
    include: {
      _count: { select: { addons: { where: { cafeId } } } },
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
};

const createAddonCategory = async (cafeId, { name, sortOrder = 0, isActive = true }) => {
  return prisma.cafeAddonCategory.create({
    data: {
      cafeId,
      name: String(name).trim(),
      sortOrder: Number(sortOrder) || 0,
      isActive: Boolean(isActive),
    },
  });
};

const updateAddonCategory = async (cafeId, categoryId, { name, sortOrder, isActive }) => {
  const existing = await prisma.cafeAddonCategory.findUnique({ where: { id: categoryId } });
  if (!existing) throw new AppError('Add-on category not found', 404, 'CATEGORY_NOT_FOUND');
  if (existing.cafeId === null) {
    throw new AppError(
      'Platform template categories cannot be edited at cafe level',
      403,
      'FORBIDDEN'
    );
  }
  if (existing.cafeId !== cafeId) {
    throw new AppError('Add-on category not found', 404, 'CATEGORY_NOT_FOUND');
  }

  return prisma.$transaction(async (tx) => {
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const updated = await tx.cafeAddonCategory.update({
      where: { id: categoryId },
      data: {
        ...(name !== undefined && { name: nextName }),
        ...(sortOrder !== undefined && { sortOrder: Number(sortOrder) }),
        ...(isActive !== undefined && { isActive: Boolean(isActive) }),
      },
    });

    if (name !== undefined && nextName !== existing.name) {
      await tx.cafeAddon.updateMany({
        where: { cafeId, categoryId },
        data: { category: nextName },
      });
    }

    return updated;
  });
};

const resolveAddonCategory = async (cafeId, { categoryId, category }) => {
  if (categoryId) {
    const found = await prisma.cafeAddonCategory.findFirst({
      where: {
        id: categoryId,
        OR: [{ cafeId }, { cafeId: null }],
      },
    });
    if (!found) {
      throw new AppError('Invalid add-on categoryId for this cafe', 400, 'INVALID_CATEGORY_ID');
    }
    return { categoryId: found.id, category: found.name };
  }

  if (category !== undefined) {
    const cleanName = String(category).trim();
    const matched = await prisma.cafeAddonCategory.findFirst({
      where: {
        name: cleanName,
        OR: [{ cafeId }, { cafeId: null }],
      },
      orderBy: { cafeId: 'desc' },
    });
    return { categoryId: matched?.id || null, category: cleanName };
  }

  return { categoryId: undefined, category: undefined };
};

const listCafeAddons = async (cafeId) => {
  return prisma.cafeAddon.findMany({
    where: { cafeId },
    include: { categoryRef: { select: { id: true, name: true, cafeId: true } } },
    orderBy: [{ category: 'asc' }, { name: 'asc' }],
  });
};

const createCafeAddon = async (
  cafeId,
  { name, category = 'Extras', categoryId = null, price, isAvailable = true }
) => {
  const resolved = await resolveAddonCategory(cafeId, { categoryId, category });
  return prisma.cafeAddon.create({
    data: {
      cafeId,
      name: String(name).trim(),
      categoryId: resolved.categoryId ?? null,
      category: resolved.category || 'Extras',
      price: Number(price),
      isAvailable: Boolean(isAvailable),
    },
    include: { categoryRef: { select: { id: true, name: true, cafeId: true } } },
  });
};

const updateCafeAddon = async (
  cafeId,
  addonId,
  { name, category, categoryId, price, isAvailable }
) => {
  const existing = await prisma.cafeAddon.findFirst({ where: { id: addonId, cafeId } });
  if (!existing) throw new AppError('Cafe add-on not found', 404, 'ADDON_NOT_FOUND');

  const resolved = await resolveAddonCategory(cafeId, { categoryId, category });
  return prisma.cafeAddon.update({
    where: { id: addonId },
    data: {
      ...(name !== undefined && { name: String(name).trim() }),
      ...(resolved.categoryId !== undefined && { categoryId: resolved.categoryId }),
      ...(resolved.category !== undefined && { category: resolved.category }),
      ...(price !== undefined && { price: Number(price) }),
      ...(isAvailable !== undefined && { isAvailable: Boolean(isAvailable) }),
    },
    include: { categoryRef: { select: { id: true, name: true, cafeId: true } } },
  });
};

const toggleCafeAddon = async (cafeId, addonId, isAvailable) => {
  const addon = await prisma.cafeAddon.findFirst({ where: { id: addonId, cafeId } });
  if (!addon) throw new AppError('Cafe add-on not found', 404, 'ADDON_NOT_FOUND');

  const nextState = isAvailable !== undefined ? Boolean(isAvailable) : !addon.isAvailable;
  return prisma.cafeAddon.update({
    where: { id: addon.id },
    data: { isAvailable: nextState },
  });
};

// ==================== MENU ITEMS, VARIANTS & ADD-ON LINKS ====================

const verifyCafeAddonIds = async (cafeId, addonIds, tx = prisma) => {
  if (!addonIds || addonIds.length === 0) return [];
  const uniqueIds = [...new Set(addonIds)];
  const found = await tx.cafeAddon.findMany({
    where: { id: { in: uniqueIds }, cafeId },
    select: { id: true },
  });
  if (found.length !== uniqueIds.length) {
    throw new AppError('One or more addonIds do not belong to this cafe', 400, 'INVALID_ADDON_IDS');
  }
  return uniqueIds;
};

const listMenu = async (cafeId) => {
  const items = await prisma.menuItem.findMany({
    where: { cafeId },
    include: {
      ...MENU_INCLUDE,
      ingredients: {
        include: { inventoryItem: true },
      },
    },
    orderBy: [{ category: 'asc' }, { name: 'asc' }],
  });
  return items.map((item) => {
    const metrics = computeRecipeMetrics(item);
    const { ingredients = [], ...clean } = formatMenuItem(item);
    return {
      ...clean,
      ingredientCount: ingredients.length,
      ...metrics,
    };
  });
};

const createMenuItem = async (cafeId, payload) => {
  const {
    name,
    description,
    category,
    imageUrl,
    basePrice,
    dietType,
    requiresKitchen = true,
    taxPercentage = 0,
    isAvailable = true,
    variants = [],
    addonIds = [],
  } = payload;

  const validAddonIds = await verifyCafeAddonIds(cafeId, addonIds);
  const defaultVariant = variants.find((v) => v.isDefault) || variants[0];
  const resolvedBasePrice =
    basePrice !== undefined ? Number(basePrice) : Number(defaultVariant.price);

  const created = await prisma.menuItem.create({
    data: {
      cafeId,
      name: String(name).trim(),
      description: description || null,
      category: String(category).trim(),
      imageUrl: imageUrl || null,
      basePrice: resolvedBasePrice,
      dietType: dietType === 'NON_VEG' ? 'NON_VEG' : 'VEG',
      requiresKitchen: Boolean(requiresKitchen),
      taxPercentage: Number(taxPercentage),
      isAvailable: Boolean(isAvailable),
      variants: { create: variants.map(mapVariantInput) },
      ...(validAddonIds.length > 0 && {
        addonLinks: {
          create: validAddonIds.map((cafeAddonId) => ({ cafeAddonId })),
        },
      }),
    },
    include: MENU_INCLUDE,
  });

  return formatMenuItem(created);
};

const updateMenuItem = async (cafeId, itemId, payload) => {
  const {
    name,
    description,
    category,
    imageUrl,
    basePrice,
    dietType,
    requiresKitchen,
    taxPercentage,
    isAvailable,
    variants,
    addonIds,
  } = payload;

  const existing = await prisma.menuItem.findFirst({ where: { id: itemId, cafeId } });
  if (!existing) throw new AppError('Menu item not found', 404, 'MENU_ITEM_NOT_FOUND');

  const updated = await prisma.$transaction(async (tx) => {
    await tx.menuItem.update({
      where: { id: itemId },
      data: {
        ...(name !== undefined && { name: String(name).trim() }),
        ...(description !== undefined && { description }),
        ...(category !== undefined && { category: String(category).trim() }),
        ...(imageUrl !== undefined && { imageUrl }),
        ...(basePrice !== undefined && { basePrice: Number(basePrice) }),
        ...(dietType !== undefined && { dietType }),
        ...(requiresKitchen !== undefined && { requiresKitchen: Boolean(requiresKitchen) }),
        ...(taxPercentage !== undefined && { taxPercentage: Number(taxPercentage) }),
        ...(isAvailable !== undefined && { isAvailable: Boolean(isAvailable) }),
      },
    });

    if (Array.isArray(variants)) {
      const existingIds = new Set(
        (await tx.menuVariant.findMany({ where: { menuItemId: itemId }, select: { id: true } })).map(
          (row) => row.id
        )
      );
      const keptIds = variants.filter((v) => v.id && existingIds.has(v.id)).map((v) => v.id);

      await tx.menuVariant.deleteMany({
        where: { menuItemId: itemId, id: { notIn: keptIds } },
      });

      for (let idx = 0; idx < variants.length; idx += 1) {
        const v = variants[idx];
        const data = mapVariantInput(v, idx);
        if (v.id && existingIds.has(v.id)) {
          await tx.menuVariant.updateMany({ where: { id: v.id, menuItemId: itemId }, data });
        } else {
          await tx.menuVariant.create({ data: { menuItemId: itemId, ...data } });
        }
      }
    }

    if (Array.isArray(addonIds)) {
      const validAddonIds = await verifyCafeAddonIds(cafeId, addonIds, tx);
      await tx.menuItemAddon.deleteMany({ where: { menuItemId: itemId } });
      if (validAddonIds.length > 0) {
        await tx.menuItemAddon.createMany({
          data: validAddonIds.map((cafeAddonId) => ({ menuItemId: itemId, cafeAddonId })),
        });
      }
    }

    return tx.menuItem.findUnique({ where: { id: itemId }, include: MENU_INCLUDE });
  });

  return formatMenuItem(updated);
};

const toggleMenuItem = async (cafeId, itemId, isAvailable) => {
  const item = await prisma.menuItem.findFirst({ where: { id: itemId, cafeId } });
  if (!item) throw new AppError('Menu item not found', 404, 'MENU_ITEM_NOT_FOUND');

  const nextState = isAvailable !== undefined ? Boolean(isAvailable) : !item.isAvailable;
  return prisma.menuItem.update({
    where: { id: item.id },
    data: { isAvailable: nextState, autoDisabledByInventory: false },
  });
};

const toggleMenuVariant = async (cafeId, variantId, isAvailable) => {
  const variant = await prisma.menuVariant.findFirst({
    where: { id: variantId, menuItem: { cafeId } },
  });
  if (!variant) throw new AppError('Variant not found', 404, 'VARIANT_NOT_FOUND');

  const nextState = isAvailable !== undefined ? Boolean(isAvailable) : !variant.isAvailable;
  return prisma.menuVariant.update({
    where: { id: variant.id },
    data: { isAvailable: nextState, autoDisabledByInventory: false },
  });
};

// ==================== DYNAMIC CAFE ZONES ====================

const listZones = async (cafeId) => {
  return prisma.cafeZone.findMany({
    where: { cafeId },
    include: { _count: { select: { tables: true } } },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
};

const createZone = async (cafeId, { name, description = null, sortOrder = 0, isActive = true }) => {
  return prisma.cafeZone.create({
    data: {
      cafeId,
      name: String(name).trim(),
      description: description || null,
      sortOrder: Number(sortOrder) || 0,
      isActive: Boolean(isActive),
    },
  });
};

const updateZone = async (cafeId, zoneId, { name, description, sortOrder, isActive }) => {
  const existing = await prisma.cafeZone.findFirst({ where: { id: zoneId, cafeId } });
  if (!existing) throw new AppError('Cafe zone not found', 404, 'ZONE_NOT_FOUND');

  return prisma.$transaction(async (tx) => {
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const updated = await tx.cafeZone.update({
      where: { id: zoneId },
      data: {
        ...(name !== undefined && { name: nextName }),
        ...(description !== undefined && { description }),
        ...(sortOrder !== undefined && { sortOrder: Number(sortOrder) }),
        ...(isActive !== undefined && { isActive: Boolean(isActive) }),
      },
    });

    if (name !== undefined && nextName !== existing.name) {
      await tx.table.updateMany({
        where: { cafeId, zoneId },
        data: { zone: nextName },
      });
    }

    return updated;
  });
};

const resolveTableZone = async (cafeId, { zoneId, zone }) => {
  if (zoneId) {
    const found = await prisma.cafeZone.findFirst({ where: { id: zoneId, cafeId } });
    if (!found) {
      throw new AppError('Invalid zoneId for this cafe', 400, 'INVALID_ZONE_ID');
    }
    return { zoneId: found.id, zone: found.name };
  }

  if (zone !== undefined) {
    const cleanZone = String(zone || 'Main Floor').trim();
    const matched = await prisma.cafeZone.findFirst({ where: { cafeId, name: cleanZone } });
    return { zoneId: matched?.id || null, zone: cleanZone };
  }

  return { zoneId: undefined, zone: undefined };
};

// ==================== TABLES & QR CODES ====================

const listTables = async (cafeId) => {
  const tables = await prisma.table.findMany({
    where: { cafeId },
    include: {
      zoneRef: { select: { id: true, name: true, sortOrder: true } },
      mergedChildTables: { select: { id: true, tableCode: true, seatingCapacity: true } },
    },
    orderBy: [{ zone: 'asc' }, { type: 'asc' }, { tableCode: 'asc' }],
  });
  return Promise.all(tables.map(formatTableWithQr));
};

const createTable = async (
  cafeId,
  { tableCode, type = 'REGULAR', zoneId = null, zone = 'Main Floor', seatingCapacity = 4, hourlyRate = 0 }
) => {
  await assertCanCreateOrActivateTable(cafeId);
  const resolvedZone = await resolveTableZone(cafeId, { zoneId, zone });
  const table = await prisma.table.create({
    data: {
      cafeId,
      tableCode: String(tableCode).trim(),
      type,
      zoneId: resolvedZone.zoneId ?? null,
      zone: resolvedZone.zone || 'Main Floor',
      seatingCapacity: Number(seatingCapacity) || 4,
      hourlyRate: type === 'POOL' ? Number(hourlyRate) : 0,
      qrToken: crypto.randomUUID(),
    },
    include: {
      zoneRef: { select: { id: true, name: true, sortOrder: true } },
      mergedChildTables: { select: { id: true, tableCode: true, seatingCapacity: true } },
    },
  });
  return formatTableWithQr(table);
};

const updateTable = async (
  cafeId,
  tableId,
  { tableCode, type, zoneId, zone, seatingCapacity, hourlyRate, isActive }
) => {
  const existing = await prisma.table.findFirst({ where: { id: tableId, cafeId } });
  if (!existing) throw new AppError('Table not found', 404, 'TABLE_NOT_FOUND');

  const nextType = type || existing.type;
  if (!['REGULAR', 'POOL'].includes(nextType)) {
    throw new AppError('type must be REGULAR or POOL', 400, 'VALIDATION_ERROR');
  }

  const resolvedRate =
    nextType === 'POOL'
      ? Number(hourlyRate !== undefined ? hourlyRate : existing.hourlyRate)
      : 0;
  if (nextType === 'POOL' && (!Number.isFinite(resolvedRate) || resolvedRate <= 0)) {
    throw new AppError('POOL tables require an hourlyRate greater than 0', 400, 'VALIDATION_ERROR');
  }

  if (
    seatingCapacity !== undefined &&
    (!Number.isInteger(Number(seatingCapacity)) || Number(seatingCapacity) < 1)
  ) {
    throw new AppError('seatingCapacity must be a positive integer', 400, 'VALIDATION_ERROR');
  }

  const resolvedZone = await resolveTableZone(cafeId, { zoneId, zone });
  const activating = !existing.isActive && isActive === true;

  const updated = await prisma.$transaction(async (tx) => {
    if (activating) {
      await assertCanCreateOrActivateTable(cafeId, tx);
    }

    const row = await tx.table.update({
      where: { id: existing.id },
      data: {
        ...(tableCode !== undefined && { tableCode: String(tableCode).trim() }),
        ...(type !== undefined && { type }),
        ...(resolvedZone.zoneId !== undefined && { zoneId: resolvedZone.zoneId }),
        ...(resolvedZone.zone !== undefined && { zone: resolvedZone.zone }),
        ...(seatingCapacity !== undefined && { seatingCapacity: Number(seatingCapacity) }),
        hourlyRate: resolvedRate,
        ...(isActive !== undefined && { isActive: Boolean(isActive) }),
      },
      include: {
        zoneRef: { select: { id: true, name: true, sortOrder: true } },
        mergedChildTables: { select: { id: true, tableCode: true, seatingCapacity: true } },
      },
    });

    if (isActive !== undefined) {
      await syncCafePlanLocks(tx, cafeId);
      return tx.table.findUnique({
        where: { id: row.id },
        include: {
          zoneRef: { select: { id: true, name: true, sortOrder: true } },
          mergedChildTables: { select: { id: true, tableCode: true, seatingCapacity: true } },
        },
      });
    }

    return row;
  });
  return formatTableWithQr(updated);
};

const toggleCafeNetworkSecurity = async ({
  cafeId,
  actorUserId,
  requireStaffIpCheck,
  allowedPublicIps,
  useCurrentIp = false,
  currentIp = '',
}) => {
  const existing = await prisma.cafe.findUnique({
    where: { id: cafeId },
    select: { id: true, requireStaffIpCheck: true, allowedPublicIps: true },
  });
  if (!existing) throw new AppError('Cafe not found', 404, 'CAFE_NOT_FOUND');

  let nextIps =
    allowedPublicIps !== undefined
      ? allowedPublicIps
        ? String(allowedPublicIps).trim()
        : null
      : existing.allowedPublicIps;

  if (useCurrentIp && currentIp) {
    nextIps = currentIp;
  }

  const nextCheck =
    requireStaffIpCheck !== undefined ? Boolean(requireStaffIpCheck) : existing.requireStaffIpCheck;

  if (nextCheck && !nextIps && currentIp) {
    nextIps = currentIp;
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.cafe.update({
      where: { id: cafeId },
      data: {
        ...(normalizedSlug !== undefined && { slug: normalizedSlug }),
        requireStaffIpCheck: nextCheck,
        allowedPublicIps: nextIps,
      },
    });

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'CAFE_NETWORK_SETTINGS_UPDATED',
        entityType: 'Cafe',
        entityId: cafeId,
        metadata: { requireStaffIpCheck: nextCheck, allowedPublicIps: nextIps, currentIp },
      },
      tx
    );

    return updated;
  });
};

const regenerateTableQr = async (cafeId, tableId) => {
  const existing = await prisma.table.findFirst({ where: { id: tableId, cafeId } });
  if (!existing) throw new AppError('Table not found', 404, 'TABLE_NOT_FOUND');

  const updated = await prisma.table.update({
    where: { id: existing.id },
    data: { qrToken: crypto.randomUUID() },
  });
  return formatTableWithQr(updated);
};

// ==================== STAFF ACTIVITY AGGREGATION ====================

const getStaffActivity = async (cafeId) => {
  const [staff, servedGroups, auditGroups] = await Promise.all([
    prisma.user.findMany({
      where: { cafeId },
      select: { id: true, name: true, phone: true, role: true, isActive: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.orderItem.groupBy({
      by: ['servedByUserId'],
      where: {
        servedByUserId: { not: null },
        order: { session: { cafeId } },
      },
      _count: { _all: true },
    }),
    prisma.auditLog.groupBy({
      by: ['actorUserId', 'action'],
      where: {
        cafeId,
        actorUserId: { not: null },
        action: {
          in: ['ORDER_ACCEPTED', 'ORDER_REJECTED', 'ORDER_CANCELLED', 'ORDER_ITEM_CANCELLED'],
        },
      },
      _count: { _all: true },
    }),
  ]);

  const servedMap = new Map(servedGroups.map((g) => [g.servedByUserId, g._count._all]));
  const auditMap = new Map();

  for (const row of auditGroups) {
    if (!auditMap.has(row.actorUserId)) {
      auditMap.set(row.actorUserId, { accepted: 0, rejected: 0, cancellations: 0 });
    }
    const bucket = auditMap.get(row.actorUserId);
    if (row.action === 'ORDER_ACCEPTED') bucket.accepted += row._count._all;
    if (row.action === 'ORDER_REJECTED') bucket.rejected += row._count._all;
    if (row.action === 'ORDER_CANCELLED' || row.action === 'ORDER_ITEM_CANCELLED') {
      bucket.cancellations += row._count._all;
    }
  }

  return staff.map((user) => {
    const auditCounts = auditMap.get(user.id) || { accepted: 0, rejected: 0, cancellations: 0 };
    return {
      ...user,
      itemsServed: servedMap.get(user.id) || 0,
      ordersAccepted: auditCounts.accepted,
      ordersRejected: auditCounts.rejected,
      pinCancellations: auditCounts.cancellations,
    };
  });
};

// ==================== OPERATIONS & REVENUE DASHBOARD ====================

const round2 = (num) => Math.round((Number(num) + Number.EPSILON) * 100) / 100;

const getDashboardStats = async (cafeId) => {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const [
    todayPayments,
    activeTablesRaw,
    openTakeawaysCount,
    pendingApprovalsCount,
    activeKdsItemsCount,
    todayOrderItems,
    recentClosedRaw,
  ] = await Promise.all([
    prisma.payment.findMany({
      where: {
        paidAt: { gte: startOfToday },
        session: { cafeId },
      },
      select: {
        grandTotal: true,
        taxAmount: true,
        method: true,
      },
    }),
    prisma.table.findMany({
      where: { cafeId, isActive: true },
      select: {
        id: true,
        mergedIntoTableId: true,
        sessions: {
          where: { status: 'OPEN' },
          select: { id: true },
          take: 1,
        },
      },
    }),
    prisma.session.count({
      where: { cafeId, status: 'OPEN', isTakeaway: true },
    }),
    prisma.order.count({
      where: {
        status: 'PENDING_WAITER',
        session: { cafeId, status: 'OPEN' },
      },
    }),
    prisma.orderItem.count({
      where: {
        kdsStatus: { in: ['QUEUED', 'PREPARING', 'READY'] },
        menuItem: { requiresKitchen: true },
        order: {
          status: 'ACCEPTED',
          session: { cafeId, status: 'OPEN' },
        },
      },
    }),
    prisma.orderItem.findMany({
      where: {
        kdsStatus: { not: 'CANCELLED' },
        order: {
          status: 'ACCEPTED',
          createdAt: { gte: startOfToday },
          session: { cafeId },
        },
      },
      select: {
        menuItemId: true,
        quantity: true,
        unitPrice: true,
        menuItem: { select: { id: true, name: true, category: true } },
        addons: { select: { unitPrice: true } },
      },
    }),
    prisma.session.findMany({
      where: { cafeId, status: 'CLOSED' },
      orderBy: { closedAt: 'desc' },
      take: 10,
      include: {
        table: { select: { id: true, tableCode: true, zone: true } },
        primaryCustomer: { select: { id: true, name: true, phone: true } },
        payment: true,
      },
    }),
  ]);

  let todayRevenue = 0;
  let todayTaxCollected = 0;
  const paymentBreakdown = { CASH: 0, UPI: 0, CARD: 0 };

  for (const p of todayPayments) {
    const grand = Number(p.grandTotal || 0);
    const tax = Number(p.taxAmount || 0);
    todayRevenue += grand;
    todayTaxCollected += tax;
    if (paymentBreakdown[p.method] !== undefined) {
      paymentBreakdown[p.method] = round2(paymentBreakdown[p.method] + grand);
    }
  }

  const occupiedPrimaryIds = new Set(
    activeTablesRaw.filter((t) => t.sessions.length > 0).map((t) => t.id)
  );
  const activeTablesCount = activeTablesRaw.filter(
    (t) =>
      occupiedPrimaryIds.has(t.id) ||
      (t.mergedIntoTableId && occupiedPrimaryIds.has(t.mergedIntoTableId))
  ).length;

  const itemAgg = new Map();
  for (const line of todayOrderItems) {
    const addonsSum = (line.addons || []).reduce((s, a) => s + Number(a.unitPrice || 0), 0);
    const lineTotal = (Number(line.unitPrice || 0) + addonsSum) * Number(line.quantity || 1);
    const prev = itemAgg.get(line.menuItemId) || {
      menuItemId: line.menuItemId,
      name: line.menuItem?.name || 'Unknown Item',
      category: line.menuItem?.category || 'General',
      quantitySold: 0,
      revenue: 0,
    };
    prev.quantitySold += Number(line.quantity || 0);
    prev.revenue = round2(prev.revenue + lineTotal);
    itemAgg.set(line.menuItemId, prev);
  }

  const topSellingItems = Array.from(itemAgg.values())
    .sort((a, b) => b.quantitySold - a.quantitySold || b.revenue - a.revenue)
    .slice(0, 5);

  const recentClosedSessions = recentClosedRaw.map((s) => ({
    id: s.id,
    tableCode: s.isTakeaway ? s.takeawayCode || 'TAKEAWAY' : s.table?.tableCode || 'N/A',
    isTakeaway: s.isTakeaway,
    customerName: s.primaryCustomer?.name || 'Walk-in Guest',
    customerPhone: s.primaryCustomer?.phone || null,
    grandTotal: round2(s.payment?.grandTotal ?? 0),
    taxAmount: round2(s.payment?.taxAmount ?? 0),
    paymentMethod: s.payment?.method || null,
    closedAt: s.closedAt,
  }));

  return {
    todayRevenue: round2(todayRevenue),
    todayTaxCollected: round2(todayTaxCollected),
    todayCompletedSessions: todayPayments.length,
    activeTablesCount,
    totalTablesCount: activeTablesRaw.length,
    openTakeawaysCount,
    pendingApprovalsCount,
    activeKdsItemsCount,
    paymentBreakdown,
    topSellingItems,
    recentClosedSessions,
  };
};

module.exports = {
  getCafeSettings,
  updateCafeSettings,
  listAddonCategories,
  createAddonCategory,
  updateAddonCategory,
  listCafeAddons,
  createCafeAddon,
  updateCafeAddon,
  toggleCafeAddon,
  listMenu,
  createMenuItem,
  updateMenuItem,
  toggleMenuItem,
  toggleMenuVariant,
  listZones,
  createZone,
  updateZone,
  listTables,
  createTable,
  updateTable,
  regenerateTableQr,
  getStaffActivity,
  getDashboardStats,
  toggleCafeNetworkSecurity,
};
