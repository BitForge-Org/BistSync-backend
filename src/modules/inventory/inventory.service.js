const prisma = require('../../config/db');
const AppError = require('../../common/errors/AppError');
const { recordAudit } = require('../../common/services/audit.service');

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;

/**
 * Evaluate menu availability for all recipes referencing `inventoryItemId` inside `tx`.
 * - Disables MenuItem / MenuVariant if stock < quantityUsed and autoDisableMenu is true.
 * - Re-enables MenuItem / MenuVariant if autoDisabledByInventory is true and ALL its ingredients meet stock.
 */
const syncMenuAvailabilityForInventoryItem = async ({
  tx,
  cafeId,
  inventoryItem,
  actorUserId = null,
}) => {
  const links = await tx.menuItemIngredient.findMany({
    where: {
      inventoryItemId: inventoryItem.id,
      menuItem: { cafeId },
    },
    include: {
      menuItem: {
        include: {
          variants: true,
          ingredients: { include: { inventoryItem: true } },
        },
      },
      menuVariant: true,
    },
  });

  const autoDisabledItems = [];
  const reenabledItems = [];
  let menuUpdated = false;
  const processedMenuIds = new Set();

  for (const link of links) {
    const item = link.menuItem;
    if (!item) continue;

    // 1. Auto-disable when stock drops below required serving quantity
    if (inventoryItem.autoDisableMenu && inventoryItem.currentStock < link.quantityUsed) {
      if (link.menuVariantId && link.menuVariant?.isAvailable) {
        await tx.menuVariant.update({
          where: { id: link.menuVariantId },
          data: { isAvailable: false, autoDisabledByInventory: true },
        });
        menuUpdated = true;
      } else if (!link.menuVariantId && item.isAvailable) {
        await tx.menuItem.update({
          where: { id: item.id },
          data: { isAvailable: false, autoDisabledByInventory: true },
        });
        autoDisabledItems.push({ menuItemId: item.id, name: item.name, ingredient: inventoryItem.name });
        menuUpdated = true;

        await recordAudit(
          {
            cafeId,
            actorUserId,
            action: 'INVENTORY_AUTO_OUT_OF_STOCK',
            entityType: 'MenuItem',
            entityId: item.id,
            metadata: {
              menuItemName: item.name,
              inventoryItemId: inventoryItem.id,
              ingredientName: inventoryItem.name,
              currentStock: inventoryItem.currentStock,
              requiredQty: link.quantityUsed,
            },
          },
          tx
        );
      }

      // If variant was disabled and all variants on item are now unavailable, hide parent item too
      if (link.menuVariantId && item.isAvailable && item.variants.length > 0) {
        const refreshedVariants = await tx.menuVariant.findMany({
          where: { menuItemId: item.id },
          select: { isAvailable: true },
        });
        if (refreshedVariants.every((v) => !v.isAvailable)) {
          await tx.menuItem.update({
            where: { id: item.id },
            data: { isAvailable: false, autoDisabledByInventory: true },
          });
          autoDisabledItems.push({ menuItemId: item.id, name: item.name, ingredient: inventoryItem.name });
          menuUpdated = true;
          await recordAudit(
            {
              cafeId,
              actorUserId,
              action: 'INVENTORY_AUTO_OUT_OF_STOCK',
              entityType: 'MenuItem',
              entityId: item.id,
              metadata: {
                menuItemName: item.name,
                inventoryItemId: inventoryItem.id,
                ingredientName: inventoryItem.name,
                reason: 'ALL_VARIANTS_OUT_OF_STOCK',
              },
            },
            tx
          );
        }
      }
      continue;
    }

    // 2. Auto re-enable when stock was previously auto-disabled by inventory and is now sufficient
    if (link.menuVariantId && link.menuVariant && !link.menuVariant.isAvailable && link.menuVariant.autoDisabledByInventory) {
      const variantIngredients = item.ingredients.filter((ing) => ing.menuVariantId === link.menuVariantId);
      const canMakeVariant = variantIngredients.every(
        (ing) => (ing.inventoryItemId === inventoryItem.id ? inventoryItem.currentStock : ing.inventoryItem.currentStock) >= ing.quantityUsed
      );
      if (canMakeVariant) {
        await tx.menuVariant.update({
          where: { id: link.menuVariantId },
          data: { isAvailable: true, autoDisabledByInventory: false },
        });
        menuUpdated = true;
      }
    }

    if (!processedMenuIds.has(item.id) && !item.isAvailable && item.autoDisabledByInventory) {
      processedMenuIds.add(item.id);
      const baseIngredients = item.ingredients.filter((ing) => !ing.menuVariantId);
      const allBaseAvailable =
        baseIngredients.length === 0 ||
        baseIngredients.every(
          (ing) =>
            (ing.inventoryItemId === inventoryItem.id
              ? inventoryItem.currentStock
              : ing.inventoryItem.currentStock) >= ing.quantityUsed
        );

      let hasAvailableVariant = true;
      if (item.variants.length > 0) {
        const refreshedVariants = await tx.menuVariant.findMany({
          where: { menuItemId: item.id },
          select: { isAvailable: true },
        });
        hasAvailableVariant = refreshedVariants.some((v) => v.isAvailable);
      }

      if (allBaseAvailable && hasAvailableVariant) {
        await tx.menuItem.update({
          where: { id: item.id },
          data: { isAvailable: true, autoDisabledByInventory: false },
        });
        reenabledItems.push({ menuItemId: item.id, name: item.name });
        menuUpdated = true;

        await recordAudit(
          {
            cafeId,
            actorUserId,
            action: 'INVENTORY_AUTO_RESTOCKED',
            entityType: 'MenuItem',
            entityId: item.id,
            metadata: {
              menuItemName: item.name,
              inventoryItemId: inventoryItem.id,
              ingredientName: inventoryItem.name,
            },
          },
          tx
        );
      }
    }
  }

  return { autoDisabledItems, reenabledItems, menuUpdated };
};

/**
 * Deduct raw material stock for a list of ordered items inside an active Prisma transaction.
 */
const deductInventoryForItems = async ({
  tx,
  cafeId,
  items = [],
  orderId = null,
  actorUserId = null,
}) => {
  if (!items || items.length === 0) {
    return { lowStockAlerts: [], autoDisabledItems: [], menuUpdated: false };
  }

  const menuItemIds = [...new Set(items.map((i) => i.menuItemId).filter(Boolean))];
  if (menuItemIds.length === 0) {
    return { lowStockAlerts: [], autoDisabledItems: [], menuUpdated: false };
  }

  const allRecipeRows = await tx.menuItemIngredient.findMany({
    where: {
      menuItemId: { in: menuItemIds },
      inventoryItem: { cafeId, isActive: true },
    },
  });

  if (allRecipeRows.length === 0) {
    return { lowStockAlerts: [], autoDisabledItems: [], menuUpdated: false };
  }

  const deductionByInventoryId = new Map();

  for (const ordered of items) {
    const qty = Number(ordered.quantity || 1);
    if (qty <= 0) continue;

    const itemRecipes = allRecipeRows.filter((r) => r.menuItemId === ordered.menuItemId);
    if (itemRecipes.length === 0) continue;

    // Prefer variant-specific recipe when present, else fall back to base recipe
    const variantRecipes = ordered.menuVariantId
      ? itemRecipes.filter((r) => r.menuVariantId === ordered.menuVariantId)
      : [];
    const activeRecipes =
      variantRecipes.length > 0
        ? variantRecipes
        : itemRecipes.filter((r) => !r.menuVariantId);

    for (const r of activeRecipes) {
      const prev = deductionByInventoryId.get(r.inventoryItemId) || 0;
      deductionByInventoryId.set(r.inventoryItemId, round3(prev + r.quantityUsed * qty));
    }
  }

  const lowStockAlerts = [];
  const autoDisabledItems = [];
  let menuUpdated = false;
  let inventoryUpdated = false;

  for (const [inventoryItemId, deductQty] of deductionByInventoryId.entries()) {
    if (deductQty <= 0) continue;
    const inv = await tx.inventoryItem.findFirst({
      where: { id: inventoryItemId, cafeId },
    });
    if (!inv) continue;

    inventoryUpdated = true;
    const newStock = Math.max(0, round3(inv.currentStock - deductQty));
    const updatedInv = await tx.inventoryItem.update({
      where: { id: inv.id },
      data: { currentStock: newStock },
    });

    await tx.inventoryTransaction.create({
      data: {
        inventoryItemId: inv.id,
        type: 'ORDER_DEDUCTION',
        quantityChange: -deductQty,
        balanceAfter: newStock,
        unitCost: inv.costPerUnit,
        referenceId: orderId,
        notes: orderId ? `Order #${orderId.slice(0, 6)}` : 'Order deduction',
        createdByUserId: actorUserId,
      },
    });

    if (newStock <= inv.lowStockThreshold) {
      lowStockAlerts.push({
        inventoryItemId: inv.id,
        name: inv.name,
        unit: inv.unit,
        currentStock: newStock,
        lowStockThreshold: inv.lowStockThreshold,
      });
    }

    const syncRes = await syncMenuAvailabilityForInventoryItem({
      tx,
      cafeId,
      inventoryItem: updatedInv,
      actorUserId,
    });
    if (syncRes.menuUpdated) menuUpdated = true;
    autoDisabledItems.push(...syncRes.autoDisabledItems);
  }

  return { lowStockAlerts, autoDisabledItems, menuUpdated, inventoryUpdated };
};

/**
 * Restore raw material stock when accepted order items are reduced or cancelled with PIN.
 */
const restoreInventoryForItems = async ({
  tx,
  cafeId,
  items = [],
  orderId = null,
  actorUserId = null,
  notes = 'Order reduction restock',
}) => {
  if (!items || items.length === 0) {
    return { menuUpdated: false, inventoryUpdated: false };
  }

  const menuItemIds = [...new Set(items.map((i) => i.menuItemId).filter(Boolean))];
  if (menuItemIds.length === 0) {
    return { menuUpdated: false, inventoryUpdated: false };
  }

  const allRecipeRows = await tx.menuItemIngredient.findMany({
    where: {
      menuItemId: { in: menuItemIds },
      inventoryItem: { cafeId, isActive: true },
    },
  });

  if (allRecipeRows.length === 0) {
    return { menuUpdated: false, inventoryUpdated: false };
  }

  const restoreByInventoryId = new Map();

  for (const reduced of items) {
    const qty = Number(reduced.quantity || 0);
    if (qty <= 0) continue;

    const itemRecipes = allRecipeRows.filter((r) => r.menuItemId === reduced.menuItemId);
    if (itemRecipes.length === 0) continue;

    const variantRecipes = reduced.menuVariantId
      ? itemRecipes.filter((r) => r.menuVariantId === reduced.menuVariantId)
      : [];
    const activeRecipes =
      variantRecipes.length > 0
        ? variantRecipes
        : itemRecipes.filter((r) => !r.menuVariantId);

    for (const r of activeRecipes) {
      const prev = restoreByInventoryId.get(r.inventoryItemId) || 0;
      restoreByInventoryId.set(r.inventoryItemId, round3(prev + r.quantityUsed * qty));
    }
  }

  let menuUpdated = false;
  let inventoryUpdated = false;

  for (const [inventoryItemId, restoreQty] of restoreByInventoryId.entries()) {
    if (restoreQty <= 0) continue;
    const inv = await tx.inventoryItem.findFirst({
      where: { id: inventoryItemId, cafeId },
    });
    if (!inv) continue;

    inventoryUpdated = true;
    const newStock = round3(inv.currentStock + restoreQty);
    const updatedInv = await tx.inventoryItem.update({
      where: { id: inv.id },
      data: { currentStock: newStock },
    });

    await tx.inventoryTransaction.create({
      data: {
        inventoryItemId: inv.id,
        type: 'CANCEL_RESTOCK',
        quantityChange: restoreQty,
        balanceAfter: newStock,
        unitCost: inv.costPerUnit,
        referenceId: orderId,
        notes,
        createdByUserId: actorUserId,
      },
    });

    const syncRes = await syncMenuAvailabilityForInventoryItem({
      tx,
      cafeId,
      inventoryItem: updatedInv,
      actorUserId,
    });
    if (syncRes.menuUpdated) menuUpdated = true;
  }

  return { menuUpdated, inventoryUpdated };
};

/**
 * Compute recipe cost, margin %, and max servings possible from live ingredient stock.
 */
const computeRecipeMetrics = (menuItem) => {
  const ingredients = menuItem.ingredients || [];
  const baseIngredients = ingredients.filter((i) => !i.menuVariantId);

  const calcForSet = (list, sellPrice) => {
    if (list.length === 0) {
      return {
        unitFoodCost: 0,
        marginPercent: null,
        maxServingsPossible: null,
      };
    }
    let cost = 0;
    let maxServings = Infinity;
    for (const ing of list) {
      const inv = ing.inventoryItem;
      if (!inv) continue;
      cost += Number(ing.quantityUsed || 0) * Number(inv.costPerUnit || 0);
      if (Number(ing.quantityUsed) > 0) {
        const possible = Math.floor(Number(inv.currentStock || 0) / Number(ing.quantityUsed));
        if (possible < maxServings) maxServings = possible;
      }
    }
    const unitFoodCost = round2(cost);
    const price = Number(sellPrice || 0);
    const marginPercent = price > 0 ? round2(((price - unitFoodCost) / price) * 100) : null;
    return {
      unitFoodCost,
      marginPercent,
      foodCostMarginPercent: marginPercent,
      maxServingsPossible: Number.isFinite(maxServings) ? maxServings : null,
    };
  };

  const defaultVariant =
    (menuItem.variants || []).find((v) => v.isDefault) || menuItem.variants?.[0] || null;
  const sellingPrice = defaultVariant ? defaultVariant.price : menuItem.basePrice;

  return {
    sellingPrice: Number(sellingPrice || 0),
    ...calcForSet(baseIngredients.length > 0 ? baseIngredients : ingredients, sellingPrice),
  };
};

// ==================== INVENTORY CRUD & LEDGER ====================

const listInventory = async (cafeId) => {
  const items = await prisma.inventoryItem.findMany({
    where: { cafeId },
    include: {
      recipes: {
        select: { menuItemId: true },
      },
      _count: { select: { transactions: true } },
    },
    orderBy: [{ category: 'asc' }, { name: 'asc' }],
  });

  let lowStockCount = 0;
  let outOfStockCount = 0;
  let totalValuation = 0;

  const formatted = items.map((item) => {
    const isOutOfStock = item.currentStock <= 0;
    const isLowStock = item.currentStock <= item.lowStockThreshold;
    if (isOutOfStock) outOfStockCount += 1;
    if (isLowStock) lowStockCount += 1;
    const stockValue = round2(item.currentStock * item.costPerUnit);
    totalValuation = round2(totalValuation + stockValue);

    const uniqueMenus = new Set(item.recipes.map((r) => r.menuItemId));
    return {
      id: item.id,
      cafeId: item.cafeId,
      name: item.name,
      category: item.category,
      unit: item.unit,
      currentStock: item.currentStock,
      lowStockThreshold: item.lowStockThreshold,
      costPerUnit: item.costPerUnit,
      autoDisableMenu: item.autoDisableMenu,
      isActive: item.isActive,
      isLowStock,
      isOutOfStock,
      stockValue,
      linkedMenuCount: uniqueMenus.size,
      transactionCount: item._count.transactions,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  });

  return {
    summary: {
      totalItems: formatted.length,
      lowStockCount,
      outOfStockCount,
      totalValuation,
    },
    items: formatted,
  };
};

const createInventoryItem = async (cafeId, actorUserId, data) => {
  const name = String(data.name).trim();
  const initialStock = round3(data.currentStock ?? 0);

  return prisma.$transaction(async (tx) => {
    const created = await tx.inventoryItem.create({
      data: {
        cafeId,
        name,
        category: data.category ? String(data.category).trim() : 'General',
        unit: data.unit || 'GRAM',
        currentStock: initialStock,
        lowStockThreshold: Number(data.lowStockThreshold ?? 0),
        costPerUnit: Number(data.costPerUnit ?? 0),
        autoDisableMenu:
          data.autoDisableMenu !== undefined ? Boolean(data.autoDisableMenu) : true,
        isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
      },
    });

    if (initialStock > 0) {
      await tx.inventoryTransaction.create({
        data: {
          inventoryItemId: created.id,
          type: 'PURCHASE',
          quantityChange: initialStock,
          balanceAfter: initialStock,
          unitCost: created.costPerUnit,
          notes: 'Opening stock',
          createdByUserId: actorUserId,
        },
      });
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'INVENTORY_ITEM_CREATED',
        entityType: 'InventoryItem',
        entityId: created.id,
        metadata: { name: created.name, unit: created.unit, initialStock },
      },
      tx
    );

    return {
      ...created,
      isLowStock: created.currentStock <= created.lowStockThreshold,
      isOutOfStock: created.currentStock <= 0,
      stockValue: round2(created.currentStock * created.costPerUnit),
      linkedMenuCount: 0,
    };
  });
};

const updateInventoryItem = async (cafeId, id, actorUserId, data) => {
  const existing = await prisma.inventoryItem.findFirst({ where: { id, cafeId } });
  if (!existing) {
    throw new AppError('Inventory item not found in this cafe', 404, 'INVENTORY_ITEM_NOT_FOUND');
  }

  const updated = await prisma.inventoryItem.update({
    where: { id: existing.id },
    data: {
      ...(data.name !== undefined && { name: String(data.name).trim() }),
      ...(data.category !== undefined && { category: String(data.category).trim() || 'General' }),
      ...(data.unit !== undefined && { unit: data.unit }),
      ...(data.lowStockThreshold !== undefined && {
        lowStockThreshold: Number(data.lowStockThreshold),
      }),
      ...(data.costPerUnit !== undefined && { costPerUnit: Number(data.costPerUnit) }),
      ...(data.autoDisableMenu !== undefined && {
        autoDisableMenu: Boolean(data.autoDisableMenu),
      }),
      ...(data.isActive !== undefined && { isActive: Boolean(data.isActive) }),
    },
  });

  await recordAudit({
    cafeId,
    actorUserId,
    action: 'INVENTORY_ITEM_UPDATED',
    entityType: 'InventoryItem',
    entityId: updated.id,
    metadata: { name: updated.name, lowStockThreshold: updated.lowStockThreshold },
  });

  return {
    ...updated,
    isLowStock: updated.currentStock <= updated.lowStockThreshold,
    isOutOfStock: updated.currentStock <= 0,
    stockValue: round2(updated.currentStock * updated.costPerUnit),
  };
};

const adjustInventoryStock = async (cafeId, id, actorUserId, data) => {
  const existing = await prisma.inventoryItem.findFirst({ where: { id, cafeId } });
  if (!existing) {
    throw new AppError('Inventory item not found in this cafe', 404, 'INVENTORY_ITEM_NOT_FOUND');
  }

  const qty = Number(data.quantity);
  let delta = qty;
  if (data.type === 'WASTAGE') {
    delta = -Math.abs(qty);
  } else if (data.type === 'PURCHASE' || data.type === 'CANCEL_RESTOCK') {
    delta = Math.abs(qty);
  }

  return prisma.$transaction(async (tx) => {
    const newStock = Math.max(0, round3(existing.currentStock + delta));
    const nextCost =
      data.type === 'PURCHASE' && data.unitCost !== undefined && data.unitCost !== null && data.unitCost !== ''
        ? Number(data.unitCost)
        : existing.costPerUnit;

    const updatedItem = await tx.inventoryItem.update({
      where: { id: existing.id },
      data: {
        currentStock: newStock,
        costPerUnit: nextCost,
      },
    });

    const txRow = await tx.inventoryTransaction.create({
      data: {
        inventoryItemId: existing.id,
        type: data.type,
        quantityChange: round3(delta),
        balanceAfter: newStock,
        unitCost: nextCost,
        notes: data.notes ? String(data.notes).trim() : null,
        createdByUserId: actorUserId,
      },
    });

    const syncRes = await syncMenuAvailabilityForInventoryItem({
      tx,
      cafeId,
      inventoryItem: updatedItem,
      actorUserId,
    });

    const lowStockAlert =
      newStock <= updatedItem.lowStockThreshold
        ? {
            inventoryItemId: updatedItem.id,
            name: updatedItem.name,
            unit: updatedItem.unit,
            currentStock: newStock,
            lowStockThreshold: updatedItem.lowStockThreshold,
          }
        : null;

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: `INVENTORY_${data.type}`,
        entityType: 'InventoryItem',
        entityId: updatedItem.id,
        metadata: {
          name: updatedItem.name,
          delta: round3(delta),
          balanceAfter: newStock,
          notes: data.notes || null,
        },
      },
      tx
    );

    return {
      item: {
        ...updatedItem,
        isLowStock: updatedItem.currentStock <= updatedItem.lowStockThreshold,
        isOutOfStock: updatedItem.currentStock <= 0,
        stockValue: round2(updatedItem.currentStock * updatedItem.costPerUnit),
      },
      transaction: txRow,
      lowStockAlert,
      ...syncRes,
    };
  });
};

const listInventoryTransactions = async (cafeId, { inventoryItemId = '', type = '' } = {}) => {
  const baseWhere = {
    inventoryItem: { cafeId },
    ...(inventoryItemId ? { inventoryItemId } : {}),
  };

  const [transactions, wastageRows] = await Promise.all([
    prisma.inventoryTransaction.findMany({
      where: {
        ...baseWhere,
        ...(type ? { type } : {}),
      },
      include: {
        inventoryItem: { select: { id: true, name: true, unit: true, category: true, costPerUnit: true } },
        createdByUser: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 120,
    }),
    prisma.inventoryTransaction.findMany({
      where: {
        ...baseWhere,
        type: 'WASTAGE',
      },
      include: {
        inventoryItem: { select: { costPerUnit: true } },
      },
    }),
  ]);

  let totalWastageLoss = 0;
  for (const w of wastageRows) {
    const unitCost = w.unitCost !== null && w.unitCost !== undefined
      ? Number(w.unitCost)
      : Number(w.inventoryItem?.costPerUnit || 0);
    totalWastageLoss += Math.abs(Number(w.quantityChange || 0)) * unitCost;
  }

  return {
    transactions,
    summary: {
      totalWastageLoss: round2(totalWastageLoss),
      wastageCount: wastageRows.length,
    },
  };
};

// ==================== MENU RECIPE MAPPING ====================

const getMenuRecipe = async (cafeId, menuItemId) => {
  const menuItem = await prisma.menuItem.findFirst({
    where: { id: menuItemId, cafeId },
    include: {
      variants: { orderBy: { price: 'asc' } },
      ingredients: {
        include: {
          inventoryItem: true,
          menuVariant: { select: { id: true, name: true } },
        },
      },
    },
  });

  if (!menuItem) {
    throw new AppError('Menu item not found in this cafe', 404, 'MENU_ITEM_NOT_FOUND');
  }

  const metrics = computeRecipeMetrics(menuItem);

  return {
    menuItem: {
      id: menuItem.id,
      name: menuItem.name,
      basePrice: menuItem.basePrice,
      isAvailable: menuItem.isAvailable,
      variants: menuItem.variants,
    },
    ingredients: menuItem.ingredients.map((ing) => ({
      id: ing.id,
      inventoryItemId: ing.inventoryItemId,
      menuVariantId: ing.menuVariantId,
      menuVariantName: ing.menuVariant?.name || null,
      quantityUsed: ing.quantityUsed,
      inventoryItem: {
        id: ing.inventoryItem.id,
        name: ing.inventoryItem.name,
        unit: ing.inventoryItem.unit,
        currentStock: ing.inventoryItem.currentStock,
        costPerUnit: ing.inventoryItem.costPerUnit,
        lowStockThreshold: ing.inventoryItem.lowStockThreshold,
      },
    })),
    ...metrics,
  };
};

const saveMenuRecipe = async (cafeId, menuItemId, actorUserId, ingredients = []) => {
  const menuItem = await prisma.menuItem.findFirst({
    where: { id: menuItemId, cafeId },
    include: { variants: { select: { id: true } } },
  });
  if (!menuItem) {
    throw new AppError('Menu item not found in this cafe', 404, 'MENU_ITEM_NOT_FOUND');
  }

  const invIds = [...new Set(ingredients.map((i) => i.inventoryItemId))];
  if (invIds.length > 0) {
    const found = await prisma.inventoryItem.findMany({
      where: { id: { in: invIds }, cafeId },
      select: { id: true },
    });
    if (found.length !== invIds.length) {
      throw new AppError('One or more inventory items do not belong to this cafe', 400, 'INVALID_INVENTORY_ITEM');
    }
  }

  const validVariantIds = new Set(menuItem.variants.map((v) => v.id));
  for (const ing of ingredients) {
    if (ing.menuVariantId && !validVariantIds.has(ing.menuVariantId)) {
      throw new AppError('Invalid menuVariantId for this dish', 400, 'INVALID_VARIANT');
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.menuItemIngredient.deleteMany({ where: { menuItemId } });
    if (ingredients.length > 0) {
      await tx.menuItemIngredient.createMany({
        data: ingredients.map((ing) => ({
          menuItemId,
          menuVariantId: ing.menuVariantId || null,
          inventoryItemId: ing.inventoryItemId,
          quantityUsed: Number(ing.quantityUsed),
        })),
      });
    }

    await recordAudit(
      {
        cafeId,
        actorUserId,
        action: 'MENU_RECIPE_UPDATED',
        entityType: 'MenuItem',
        entityId: menuItemId,
        metadata: { ingredientCount: ingredients.length },
      },
      tx
    );
  });

  return getMenuRecipe(cafeId, menuItemId);
};

module.exports = {
  deductInventoryForItems,
  restoreInventoryForItems,
  syncMenuAvailabilityForInventoryItem,
  computeRecipeMetrics,
  listInventory,
  createInventoryItem,
  updateInventoryItem,
  adjustInventoryStock,
  listInventoryTransactions,
  getMenuRecipe,
  saveMenuRecipe,
};
