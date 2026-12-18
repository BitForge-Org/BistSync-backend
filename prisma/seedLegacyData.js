require('dotenv').config();
const prisma = require('../src/config/db');

const TARGET_CAFE_ID = process.env.CAFE_ID || 'cafe-001-default';

const RAW_MATERIALS = [
  { name: 'Arabica Coffee Beans', category: 'Coffee & Tea', unit: 'GRAM', currentStock: 2500, lowStockThreshold: 400, costPerUnit: 1.6 },
  { name: 'Whole Milk', category: 'Dairy', unit: 'ML', currentStock: 12000, lowStockThreshold: 2500, costPerUnit: 0.07 },
  { name: 'Frozen French Fries', category: 'Frozen', unit: 'GRAM', currentStock: 5000, lowStockThreshold: 1000, costPerUnit: 0.22 },
  { name: 'Paneer Block', category: 'Dairy', unit: 'GRAM', currentStock: 2400, lowStockThreshold: 500, costPerUnit: 0.48 },
  { name: 'Burger Buns', category: 'Bakery', unit: 'PCS', currentStock: 48, lowStockThreshold: 12, costPerUnit: 12 },
  { name: 'Mozzarella Cheese', category: 'Dairy', unit: 'GRAM', currentStock: 3000, lowStockThreshold: 600, costPerUnit: 0.55 },
  { name: 'Chicken Wings', category: 'Meat', unit: 'PCS', currentStock: 72, lowStockThreshold: 18, costPerUnit: 22 },
  { name: 'Chocolate Syrup', category: 'Syrups', unit: 'ML', currentStock: 1800, lowStockThreshold: 300, costPerUnit: 0.45 },
  { name: 'Cola Cans', category: 'Beverages', unit: 'PCS', currentStock: 36, lowStockThreshold: 10, costPerUnit: 28 },
  { name: 'Pizza Base', category: 'Bakery', unit: 'PCS', currentStock: 24, lowStockThreshold: 6, costPerUnit: 24 },
  { name: 'Masala Spice Mix', category: 'Spices', unit: 'GRAM', currentStock: 800, lowStockThreshold: 150, costPerUnit: 0.8 },
  { name: 'Classic Tea Leaves', category: 'Coffee & Tea', unit: 'GRAM', currentStock: 1200, lowStockThreshold: 250, costPerUnit: 0.75 },
  { name: 'Mango Pulp', category: 'Seasonal', unit: 'ML', currentStock: 1500, lowStockThreshold: 300, costPerUnit: 0.32 },
  { name: 'Butter Salted', category: 'Dairy', unit: 'GRAM', currentStock: 1500, lowStockThreshold: 300, costPerUnit: 0.6 },
  { name: 'Croissant Pastry', category: 'Bakery', unit: 'PCS', currentStock: 12, lowStockThreshold: 4, costPerUnit: 38 },
  { name: 'Bournvita Powder', category: 'Beverages', unit: 'GRAM', currentStock: 900, lowStockThreshold: 200, costPerUnit: 0.52 },
  { name: 'Sandwich Bread Slices', category: 'Bakery', unit: 'PCS', currentStock: 60, lowStockThreshold: 12, costPerUnit: 8 },
  { name: 'Pasta & Sauce Base', category: 'Dry Goods', unit: 'GRAM', currentStock: 3200, lowStockThreshold: 600, costPerUnit: 0.35 },
  { name: 'Dessert & Waffle Batter', category: 'Bakery', unit: 'ML', currentStock: 2800, lowStockThreshold: 500, costPerUnit: 0.25 },
  { name: 'Soda & Mocktail Mix', category: 'Beverages', unit: 'ML', currentStock: 4000, lowStockThreshold: 800, costPerUnit: 0.14 },
];

const LEGACY_MENU_ITEMS = [
  // --- 15 ACTIVE RECIPE-LINKED ITEMS ---
  {
    name: 'Legacy Espresso Shot',
    category: 'Hot Coffee',
    basePrice: 95,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: true,
    description: 'Single-origin 100% Arabica double ristretto espresso',
    recipe: [{ material: 'Arabica Coffee Beans', quantityUsed: 18 }],
  },
  {
    name: 'Classic Cafe Mocha',
    category: 'Hot Coffee',
    basePrice: 165,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: true,
    description: 'Rich espresso folded into steamed whole milk & dark chocolate',
    recipe: [
      { material: 'Arabica Coffee Beans', quantityUsed: 18 },
      { material: 'Whole Milk', quantityUsed: 180 },
      { material: 'Chocolate Syrup', quantityUsed: 25 },
    ],
  },
  {
    name: 'Classic Cold Coffee',
    category: 'Cold Beverages',
    basePrice: 155,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: true,
    description: 'House signature blended iced coffee',
    variants: [
      { name: 'Regular', price: 155 },
      { name: 'Large', price: 195 },
    ],
    recipe: [
      { material: 'Arabica Coffee Beans', quantityUsed: 20 },
      { material: 'Whole Milk', quantityUsed: 220 },
    ],
    variantRecipes: {
      Large: [
        { material: 'Arabica Coffee Beans', quantityUsed: 28 },
        { material: 'Whole Milk', quantityUsed: 300 },
      ],
    },
  },
  {
    name: 'Belgian Chocolate Cold Shake',
    category: 'Cold Beverages',
    basePrice: 185,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: true,
    description: 'Creamy cold shake swirled with dark cocoa syrup',
    recipe: [
      { material: 'Whole Milk', quantityUsed: 240 },
      { material: 'Chocolate Syrup', quantityUsed: 40 },
    ],
  },
  {
    name: 'Adrak Chai Pot',
    category: 'Hot Beverages',
    basePrice: 80,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: true,
    description: 'Slow-brewed Assam leaf chai with fresh ginger spice',
    recipe: [
      { material: 'Classic Tea Leaves', quantityUsed: 12 },
      { material: 'Whole Milk', quantityUsed: 150 },
    ],
  },
  {
    name: 'Chilled Cola Can',
    category: 'Cold Beverages',
    basePrice: 60,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: true,
    description: '330ml ice-cold canned cola',
    recipe: [{ material: 'Cola Cans', quantityUsed: 1 }],
  },
  {
    name: 'Golden Salted French Fries',
    category: 'Snacks',
    basePrice: 120,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Crisp shoestring fries seasoned lightly with sea salt & spice',
    recipe: [
      { material: 'Frozen French Fries', quantityUsed: 180 },
      { material: 'Masala Spice Mix', quantityUsed: 5 },
    ],
  },
  {
    name: 'Peri Peri Cheese Fries',
    category: 'Snacks',
    basePrice: 165,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Spicy dusted fries loaded with melted mozzarella',
    recipe: [
      { material: 'Frozen French Fries', quantityUsed: 180 },
      { material: 'Masala Spice Mix', quantityUsed: 10 },
      { material: 'Mozzarella Cheese', quantityUsed: 45 },
    ],
  },
  {
    name: 'Crispy Paneer Patty Burger',
    category: 'Burgers',
    basePrice: 180,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Herb-crusted paneer patty with melted cheese on toasted bun',
    recipe: [
      { material: 'Burger Buns', quantityUsed: 1 },
      { material: 'Paneer Block', quantityUsed: 90 },
      { material: 'Mozzarella Cheese', quantityUsed: 25 },
    ],
  },
  {
    name: 'Double Cheese Paneer Burger',
    category: 'Burgers',
    basePrice: 225,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Loaded double paneer & extra mozzarella butter-toasted burger',
    recipe: [
      { material: 'Burger Buns', quantityUsed: 1 },
      { material: 'Paneer Block', quantityUsed: 140 },
      { material: 'Mozzarella Cheese', quantityUsed: 50 },
      { material: 'Butter Salted', quantityUsed: 15 },
    ],
  },
  {
    name: 'Smoky BBQ Chicken Wings (6 pcs)',
    category: 'Starters',
    basePrice: 260,
    dietType: 'NON_VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Glazed tender chicken wings tossed in smoky house butter rub',
    recipe: [
      { material: 'Chicken Wings', quantityUsed: 6 },
      { material: 'Butter Salted', quantityUsed: 20 },
      { material: 'Masala Spice Mix', quantityUsed: 8 },
    ],
  },
  {
    name: 'Peri Peri Chicken Wings (6 pcs)',
    category: 'Starters',
    basePrice: 265,
    dietType: 'NON_VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Fiery roasted chicken wings tossed in peri peri spice mix',
    recipe: [
      { material: 'Chicken Wings', quantityUsed: 6 },
      { material: 'Masala Spice Mix', quantityUsed: 12 },
    ],
  },
  {
    name: 'Classic Margherita Pizza (8")',
    category: 'Pizza',
    basePrice: 240,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Stone-baked pizza topped with melted mozzarella & butter',
    recipe: [
      { material: 'Pizza Base', quantityUsed: 1 },
      { material: 'Mozzarella Cheese', quantityUsed: 90 },
      { material: 'Butter Salted', quantityUsed: 15 },
    ],
  },
  {
    name: 'Tandoori Paneer Pizza (8")',
    category: 'Pizza',
    basePrice: 295,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Spiced tandoori paneer cubes & bubbling mozzarella',
    recipe: [
      { material: 'Pizza Base', quantityUsed: 1 },
      { material: 'Paneer Block', quantityUsed: 80 },
      { material: 'Mozzarella Cheese', quantityUsed: 90 },
      { material: 'Masala Spice Mix', quantityUsed: 8 },
    ],
  },
  {
    name: 'Toasted Garlic Cheese Bun',
    category: 'Snacks',
    basePrice: 110,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: true,
    description: 'Warm buttered cafe bun baked with melted mozzarella',
    recipe: [
      { material: 'Burger Buns', quantityUsed: 1 },
      { material: 'Mozzarella Cheese', quantityUsed: 35 },
      { material: 'Butter Salted', quantityUsed: 20 },
    ],
  },

  // --- 5 OLDER / SEASONAL INACTIVE ITEMS ---
  {
    name: 'Seasonal Mango Thickshake',
    category: 'Cold Beverages',
    basePrice: 195,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: false,
    description: 'Summer special Alphonso mango thickshake (Off-season)',
    recipe: [
      { material: 'Whole Milk', quantityUsed: 200 },
      { material: 'Mango Pulp', quantityUsed: 100 },
    ],
  },
  {
    name: 'Winter Hot Toddy Mocktail',
    category: 'Hot Beverages',
    basePrice: 170,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: false,
    description: 'Spiced honey-cinnamon warm citrus brew (Winter seasonal)',
    recipe: [{ material: 'Masala Spice Mix', quantityUsed: 5 }],
  },
  {
    name: 'Classic Club Croissant',
    category: 'Snacks',
    basePrice: 185,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: false,
    description: 'Flaky butter croissant club sandwich (Legacy archive)',
    recipe: [
      { material: 'Croissant Pastry', quantityUsed: 1 },
      { material: 'Mozzarella Cheese', quantityUsed: 40 },
      { material: 'Butter Salted', quantityUsed: 15 },
    ],
  },
  {
    name: 'Retro Masala Maggi',
    category: 'Snacks',
    basePrice: 95,
    dietType: 'VEG',
    requiresKitchen: true,
    isAvailable: false,
    description: 'Classic butter-tossed late-night masala noodles (Archived)',
    recipe: [
      { material: 'Masala Spice Mix', quantityUsed: 10 },
      { material: 'Butter Salted', quantityUsed: 15 },
    ],
  },
  {
    name: 'Old-School Cold Bournvita',
    category: 'Cold Beverages',
    basePrice: 130,
    dietType: 'VEG',
    requiresKitchen: false,
    isAvailable: false,
    description: 'Nostalgic chilled malted chocolate milk (Archived)',
    recipe: [
      { material: 'Whole Milk', quantityUsed: 240 },
      { material: 'Bournvita Powder', quantityUsed: 30 },
      { material: 'Chocolate Syrup', quantityUsed: 15 },
    ],
  },
];

async function main() {
  const cafe = await prisma.cafe.findUnique({ where: { id: TARGET_CAFE_ID } });
  if (!cafe) {
    throw new Error(`Target cafe "${TARGET_CAFE_ID}" not found. Run prisma db seed first.`);
  }

  console.log(`Seeding legacy inventory & 20 classic menu items for cafe: ${cafe.name} (${cafe.id})`);

  // 1. Upsert raw materials idempotently by (cafeId, name)
  const materialMap = new Map();
  let newMaterials = 0;

  for (const mat of RAW_MATERIALS) {
    let existing = await prisma.inventoryItem.findFirst({
      where: { cafeId: cafe.id, name: mat.name },
    });

    if (!existing) {
      existing = await prisma.inventoryItem.create({
        data: {
          cafeId: cafe.id,
          name: mat.name,
          category: mat.category,
          unit: mat.unit,
          currentStock: mat.currentStock,
          lowStockThreshold: mat.lowStockThreshold,
          costPerUnit: mat.costPerUnit,
          autoDisableMenu: true,
          isActive: true,
        },
      });

      await prisma.inventoryTransaction.create({
        data: {
          inventoryItemId: existing.id,
          type: 'PURCHASE',
          quantityChange: mat.currentStock,
          balanceAfter: mat.currentStock,
          unitCost: mat.costPerUnit,
          notes: 'Initial legacy inventory stock seed',
        },
      });
      newMaterials += 1;
    }

    materialMap.set(mat.name, existing);
  }

  // 2. Upsert 20 legacy menu items & wire recipes idempotently
  let newMenuItems = 0;
  let recipesWired = 0;

  for (const item of LEGACY_MENU_ITEMS) {
    let menuItem = await prisma.menuItem.findFirst({
      where: { cafeId: cafe.id, name: item.name },
      include: { variants: true, ingredients: true },
    });

    if (!menuItem) {
      menuItem = await prisma.menuItem.create({
        data: {
          cafeId: cafe.id,
          name: item.name,
          description: item.description,
          category: item.category,
          basePrice: item.basePrice,
          dietType: item.dietType,
          requiresKitchen: item.requiresKitchen,
          isAvailable: item.isAvailable,
          ...(item.variants && {
            variants: {
              create: item.variants.map((v, idx) => ({
                name: v.name,
                price: v.price,
                isDefault: idx === 0,
                isAvailable: item.isAvailable,
              })),
            },
          }),
        },
        include: { variants: true, ingredients: true },
      });
      newMenuItems += 1;
    }

    if (menuItem.ingredients.length === 0) {
      const ingredientRows = [];

      for (const r of item.recipe || []) {
        const inv = materialMap.get(r.material);
        if (inv) {
          ingredientRows.push({
            menuItemId: menuItem.id,
            menuVariantId: null,
            inventoryItemId: inv.id,
            quantityUsed: r.quantityUsed,
          });
        }
      }

      if (item.variantRecipes && menuItem.variants.length > 0) {
        for (const [variantName, rows] of Object.entries(item.variantRecipes)) {
          const matchedVariant = menuItem.variants.find(
            (v) => v.name.toLowerCase() === variantName.toLowerCase() ||
              v.name.toLowerCase().includes(variantName.toLowerCase())
          );
          if (!matchedVariant) continue;
          for (const r of rows) {
            const inv = materialMap.get(r.material);
            if (inv) {
              ingredientRows.push({
                menuItemId: menuItem.id,
                menuVariantId: matchedVariant.id,
                inventoryItemId: inv.id,
                quantityUsed: r.quantityUsed,
              });
            }
          }
        }
      }

      if (ingredientRows.length > 0) {
        await prisma.menuItemIngredient.createMany({ data: ingredientRows });
        recipesWired += 1;
      }
    }
  }

  // 3. Auto-wire sensible recipes onto any remaining unmapped menu items in the cafe
  const unmappedMenuItems = await prisma.menuItem.findMany({
    where: { cafeId: cafe.id, ingredients: { none: {} } },
  });

  const inferRecipeByNameAndCategory = (menu) => {
    const text = `${menu.name} ${menu.category}`.toLowerCase();
    const pick = [];
    const add = (matName, quantityUsed) => {
      const inv = materialMap.get(matName);
      if (inv && !pick.some((p) => p.inventoryItemId === inv.id)) {
        pick.push({ inventoryItemId: inv.id, quantityUsed });
      }
    };

    if (text.includes('croissant')) {
      add('Croissant Pastry', 1);
      add('Butter Salted', 15);
    } else if (menu.name.toLowerCase().includes('pasta') || text.includes('alfredo') || text.includes('penne')) {
      add('Pasta & Sauce Base', 180);
      add('Mozzarella Cheese', 45);
      add('Butter Salted', 15);
      if (text.includes('chicken')) add('Chicken Wings', 2);
    } else if (text.includes('pizza')) {
      add('Pizza Base', 1);
      add('Mozzarella Cheese', 90);
      if (text.includes('chicken') || text.includes('pepperoni') || text.includes('bbq')) {
        add('Chicken Wings', 2);
      }
      if (text.includes('paneer')) add('Paneer Block', 80);
      add('Masala Spice Mix', 8);
    } else if (text.includes('fries')) {
      add('Frozen French Fries', 180);
      add('Masala Spice Mix', 8);
      if (text.includes('cheesy') || text.includes('cheese')) add('Mozzarella Cheese', 40);
    } else if (text.includes('burger')) {
      add('Burger Buns', 1);
      add('Mozzarella Cheese', 30);
      if (text.includes('chicken')) add('Chicken Wings', 3);
      else if (text.includes('paneer')) add('Paneer Block', 90);
      else add('Frozen French Fries', 80);
    } else if (text.includes('sandwich') || text.includes('panini') || text.includes('club')) {
      add('Sandwich Bread Slices', 3);
      add('Butter Salted', 15);
      add('Mozzarella Cheese', 35);
      if (text.includes('paneer')) add('Paneer Block', 70);
      if (text.includes('chicken')) add('Chicken Wings', 2);
    } else if (text.includes('wing') || text.includes('chicken')) {
      add('Chicken Wings', 5);
      add('Masala Spice Mix', 10);
      add('Butter Salted', 15);
    } else if (text.includes('garlic bread')) {
      add('Sandwich Bread Slices', 2);
      add('Butter Salted', 20);
      add('Mozzarella Cheese', 45);
    } else if (text.includes('paneer')) {
      add('Paneer Block', 120);
      add('Masala Spice Mix', 10);
    } else if (text.includes('espresso') || text.includes('americano') || text.includes('doppio')) {
      add('Arabica Coffee Beans', 18);
    } else if (
      text.includes('coffee') ||
      text.includes('latte') ||
      text.includes('cappuccino') ||
      text.includes('macchiato') ||
      text.includes('mocha') ||
      text.includes('frappe')
    ) {
      add('Arabica Coffee Beans', 18);
      add('Whole Milk', 200);
      if (text.includes('mocha')) add('Chocolate Syrup', 20);
    } else if (text.includes('shake') || text.includes('chocolate')) {
      add('Whole Milk', 220);
      add('Chocolate Syrup', 35);
    } else if (text.includes('tea') || text.includes('chai')) {
      add('Classic Tea Leaves', 12);
    } else if (text.includes('mojito') || text.includes('soda') || text.includes('lime')) {
      add('Soda & Mocktail Mix', 250);
    } else if (
      text.includes('waffle') ||
      text.includes('brownie') ||
      text.includes('cake') ||
      text.includes('tiramisu') ||
      text.includes('crepe') ||
      text.includes('choco')
    ) {
      add('Dessert & Waffle Batter', 150);
      add('Chocolate Syrup', 25);
    } else {
      add('Masala Spice Mix', 10);
      add('Butter Salted', 15);
    }
    return pick;
  };

  for (const menu of unmappedMenuItems) {
    const inferred = inferRecipeByNameAndCategory(menu);
    if (inferred.length > 0) {
      await prisma.menuItemIngredient.createMany({
        data: inferred.map((r) => ({
          menuItemId: menu.id,
          menuVariantId: null,
          inventoryItemId: r.inventoryItemId,
          quantityUsed: r.quantityUsed,
        })),
      });
      recipesWired += 1;
    }
  }

  const [invTotal, menuTotal, inactiveTotal, mappedCount] = await Promise.all([
    prisma.inventoryItem.count({ where: { cafeId: cafe.id } }),
    prisma.menuItem.count({ where: { cafeId: cafe.id } }),
    prisma.menuItem.count({ where: { cafeId: cafe.id, isAvailable: false } }),
    prisma.menuItem.count({ where: { cafeId: cafe.id, ingredients: { some: {} } } }),
  ]);

  console.log(
    `✓ Legacy seed complete: +${newMaterials} raw materials (total ${invTotal}), +${newMenuItems} menu items (total ${menuTotal}, inactive ${inactiveTotal}), wired recipes on ${recipesWired} items (${mappedCount}/${menuTotal} mapped).`
  );
}

main()
  .catch((err) => {
    console.error('Legacy seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
