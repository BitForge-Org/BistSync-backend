require('dotenv').config();
const bcrypt = require('bcryptjs');
const prisma = require('../src/config/db');

async function main() {
  console.log('Seeding database...');

  const cafe = await prisma.cafe.upsert({
    where: { id: 'cafe-001-default' },
    update: {
      slug: 'cueandbrew',
      contactPhone: '9999999999',
      contactEmail: 'hello@cueandbrew.in',
      backupUpiId: 'cueandbrew.backup@upi',
      taxInclusive: false,
    },
    create: {
      id: 'cafe-001-default',
      name: 'Cue & Brew Cafe',
      slug: 'cueandbrew',
      address: '101 Main Street, Pune',
      contactPhone: '9999999999',
      contactEmail: 'hello@cueandbrew.in',
      upiId: 'cueandbrew@upi',
      backupUpiId: 'cueandbrew.backup@upi',
      gstEnabled: true,
      gstPercentage: 5.0,
      taxInclusive: false,
      kdsMode: 'VEG_NONVEG',
      staffCancelPin: '1234',
      logoUrl: 'https://placehold.co/200x200/D97706/FFFFFF?text=Cue+%26+Brew',
      primaryColor: '#D97706',
      themeMode: 'LIGHT',
    },
  });

  const defaultPassword = await bcrypt.hash('admin123', 10);

  const staffUsers = [
    {
      cafeId: null,
      name: 'Platform Super Admin',
      phone: '9421041540',
      role: 'SUPER_ADMIN',
    },
    {
      cafeId: cafe.id,
      name: 'Cafe Owner',
      phone: '9999999999',
      role: 'OWNER',
    },
    {
      cafeId: cafe.id,
      name: 'Vikram (Manager)',
      phone: '6666666666',
      role: 'MANAGER',
    },
    {
      cafeId: cafe.id,
      name: 'Rahul (Waiter)',
      phone: '8888888888',
      role: 'WAITER',
    },
    {
      cafeId: cafe.id,
      name: 'Chef Kabir (Kitchen)',
      phone: '7777777777',
      role: 'KITCHEN',
    },
  ];

  for (const user of staffUsers) {
    await prisma.user.upsert({
      where: { phone: user.phone },
      update: {},
      create: {
        ...user,
        passwordHash: defaultPassword,
      },
    });
  }

  const zoneSeeds = [
    { name: 'Main Floor', description: 'Indoor regular cafe seating', sortOrder: 1 },
    { name: 'Garden', description: 'Open-air patio seating', sortOrder: 2 },
    { name: 'Club Lounge', description: 'Pool tables and lounge area', sortOrder: 3 },
  ];

  const zonesByName = {};
  for (const z of zoneSeeds) {
    zonesByName[z.name] = await prisma.cafeZone.upsert({
      where: { cafeId_name: { cafeId: cafe.id, name: z.name } },
      update: { description: z.description, sortOrder: z.sortOrder },
      create: { cafeId: cafe.id, ...z, isActive: true },
    });
  }

  const tables = [
    { tableCode: 'T01', type: 'REGULAR', hourlyRate: 0, zone: 'Main Floor', seatingCapacity: 4 },
    { tableCode: 'T02', type: 'REGULAR', hourlyRate: 0, zone: 'Garden', seatingCapacity: 6 },
    { tableCode: 'Pool001', type: 'POOL', hourlyRate: 240, zone: 'Club Lounge', seatingCapacity: 4 },
  ];

  for (const t of tables) {
    const zoneId = zonesByName[t.zone]?.id || null;
    await prisma.table.upsert({
      where: { cafeId_tableCode: { cafeId: cafe.id, tableCode: t.tableCode } },
      update: {
        zoneId,
        zone: t.zone,
        seatingCapacity: t.seatingCapacity,
      },
      create: {
        cafeId: cafe.id,
        tableCode: t.tableCode,
        type: t.type,
        hourlyRate: t.hourlyRate,
        zoneId,
        zone: t.zone,
        seatingCapacity: t.seatingCapacity,
      },
    });
  }

  // Platform Template Add-on Categories (cafeId: null)
  const addonCategorySeeds = [
    { name: 'Dairy & Milk', sortOrder: 1 },
    { name: 'Toppings', sortOrder: 2 },
    { name: 'Sauces', sortOrder: 3 },
    { name: 'Sides', sortOrder: 4 },
    { name: 'Extras', sortOrder: 5 },
  ];

  const addonCategoriesByName = {};
  for (const cat of addonCategorySeeds) {
    let existing = await prisma.cafeAddonCategory.findFirst({
      where: { cafeId: null, name: cat.name },
    });
    if (!existing) {
      existing = await prisma.cafeAddonCategory.create({
        data: { cafeId: null, name: cat.name, sortOrder: cat.sortOrder, isActive: true },
      });
    } else {
      existing = await prisma.cafeAddonCategory.update({
        where: { id: existing.id },
        data: { sortOrder: cat.sortOrder },
      });
    }
    addonCategoriesByName[cat.name] = existing;
  }

  // Shared Cafe Add-on Catalog
  const addonSeeds = [
    { name: 'Oat Milk', category: 'Dairy & Milk', price: 40 },
    { name: 'Extra Espresso Shot', category: 'Extras', price: 30 },
    { name: 'Extra Cheese', category: 'Toppings', price: 35 },
  ];

  const addonsByName = {};
  for (const a of addonSeeds) {
    const categoryId = addonCategoriesByName[a.category]?.id || null;
    addonsByName[a.name] = await prisma.cafeAddon.upsert({
      where: { cafeId_name: { cafeId: cafe.id, name: a.name } },
      update: { categoryId, category: a.category },
      create: {
        cafeId: cafe.id,
        categoryId,
        name: a.name,
        category: a.category,
        price: a.price,
        isAvailable: true,
      },
    });
  }

  // Direct-serve item (skips KDS -> READY)
  const existingColdCoffee = await prisma.menuItem.findFirst({
    where: { cafeId: cafe.id, name: 'Classic Cold Coffee' },
  });

  if (!existingColdCoffee) {
    await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Classic Cold Coffee',
        description: 'Chilled blended espresso with creamy milk',
        category: 'Beverages',
        basePrice: 120,
        dietType: 'VEG',
        requiresKitchen: false,
        taxPercentage: 5,
        isAvailable: true,
        variants: {
          create: [
            { name: 'Regular (300ml)', price: 120, isDefault: true, isAvailable: true },
            { name: 'Large (450ml)', price: 160, isDefault: false, isAvailable: true },
          ],
        },
        addonLinks: {
          create: [
            { cafeAddonId: addonsByName['Oat Milk'].id },
            { cafeAddonId: addonsByName['Extra Espresso Shot'].id },
          ],
        },
      },
    });
  } else {
    await prisma.menuItem.update({
      where: { id: existingColdCoffee.id },
      data: { requiresKitchen: false, taxPercentage: 5 },
    });
    for (const addonName of ['Oat Milk', 'Extra Espresso Shot']) {
      await prisma.menuItemAddon.upsert({
        where: {
          menuItemId_cafeAddonId: {
            menuItemId: existingColdCoffee.id,
            cafeAddonId: addonsByName[addonName].id,
          },
        },
        update: {},
        create: {
          menuItemId: existingColdCoffee.id,
          cafeAddonId: addonsByName[addonName].id,
        },
      });
    }
  }

  // Kitchen dish (requiresKitchen: true)
  const existingSandwich = await prisma.menuItem.findFirst({
    where: { cafeId: cafe.id, name: 'Classic Paneer Sandwich' },
  });

  if (!existingSandwich) {
    await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: 'Classic Paneer Sandwich',
        description: 'Grilled spiced paneer with herb butter',
        category: 'Snacks',
        basePrice: 150,
        dietType: 'VEG',
        requiresKitchen: true,
        taxPercentage: 5,
        isAvailable: true,
        variants: {
          create: [{ name: 'Regular', price: 150, isDefault: true, isAvailable: true }],
        },
        addonLinks: {
          create: [{ cafeAddonId: addonsByName['Extra Cheese'].id }],
        },
      },
    });
  }

  console.log('Seed completed. Owner Login -> Phone: 9999999999 | Password: admin123');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
