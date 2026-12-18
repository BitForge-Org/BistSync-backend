require('dotenv').config();
const crypto = require('crypto');
const prisma = require('../src/config/db');

// Target cafe (defaults to seeded 'cafe-001-default', or pass CAFE_ID env var)
const TARGET_CAFE_ID = process.env.CAFE_ID || 'cafe-001-default';

const ZONES = [
  { name: 'Main Floor', description: 'Indoor air-conditioned dining & coffee bar', sortOrder: 1 },
  { name: 'Garden Patio', description: 'Open-air courtyard seating', sortOrder: 2 },
  { name: 'Club Lounge', description: 'Pool tables & VIP gaming lounge', sortOrder: 3 },
];

const TABLES = [
  // Main Floor (4 Regular Tables)
  { tableCode: 'M01', zoneName: 'Main Floor', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 2 },
  { tableCode: 'M02', zoneName: 'Main Floor', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 4 },
  { tableCode: 'M03', zoneName: 'Main Floor', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 4 },
  { tableCode: 'M04', zoneName: 'Main Floor', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 6 },
  // Garden Patio (3 Regular Tables)
  { tableCode: 'G01', zoneName: 'Garden Patio', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 4 },
  { tableCode: 'G02', zoneName: 'Garden Patio', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 4 },
  { tableCode: 'G03', zoneName: 'Garden Patio', type: 'REGULAR', hourlyRate: 0, seatingCapacity: 6 },
  // Club Lounge (3 Pool Tables)
  { tableCode: 'Pool001', zoneName: 'Club Lounge', type: 'POOL', hourlyRate: 240, seatingCapacity: 4 },
  { tableCode: 'Pool002', zoneName: 'Club Lounge', type: 'POOL', hourlyRate: 240, seatingCapacity: 4 },
  { tableCode: 'Pool003', zoneName: 'Club Lounge', type: 'POOL', hourlyRate: 300, seatingCapacity: 6 },
];

const MENU_ITEMS = [
  // --- BEVERAGES: HOT COFFEE (7) ---
  { name: 'Espresso Single Shot', category: 'Hot Coffee', basePrice: 90, dietType: 'VEG', requiresKitchen: false, description: 'Rich 100% Arabica espresso shot' },
  { name: 'Double Espresso Doppio', category: 'Hot Coffee', basePrice: 110, dietType: 'VEG', requiresKitchen: false, description: 'Bold double shot espresso' },
  { name: 'Classic Americano', category: 'Hot Coffee', basePrice: 120, dietType: 'VEG', requiresKitchen: false, description: 'Espresso topped with hot water' },
  { name: 'Cappuccino', category: 'Hot Coffee', basePrice: 140, dietType: 'VEG', requiresKitchen: false, description: 'Velvety steamed milk foam over espresso', variants: [{ name: 'Regular', price: 140 }, { name: 'Large', price: 175 }] },
  { name: 'Cafe Latte', category: 'Hot Coffee', basePrice: 150, dietType: 'VEG', requiresKitchen: false, description: 'Silky micro-foam espresso latte', variants: [{ name: 'Regular', price: 150 }, { name: 'Large', price: 185 }] },
  { name: 'Caramel Macchiato', category: 'Hot Coffee', basePrice: 175, dietType: 'VEG', requiresKitchen: false, description: 'Vanilla milk marked with espresso & caramel drizzle' },
  { name: 'Hazelnut Mocha', category: 'Hot Coffee', basePrice: 185, dietType: 'VEG', requiresKitchen: false, description: 'Dark chocolate espresso with roasted hazelnut' },

  // --- BEVERAGES: COLD COFFEE & SHAKES (8) ---
  { name: 'Iced Americano', category: 'Cold Beverages', basePrice: 130, dietType: 'VEG', requiresKitchen: false, description: 'Chilled espresso over crystal ice' },
  { name: 'Vietnamese Iced Coffee', category: 'Cold Beverages', basePrice: 165, dietType: 'VEG', requiresKitchen: false, description: 'Strong dark roast drip over sweetened condensed milk' },
  { name: 'Hazelnut Cold Frappe', category: 'Cold Beverages', basePrice: 180, dietType: 'VEG', requiresKitchen: false, description: 'Blended cold coffee with roasted hazelnut syrup' },
  { name: 'Belgian Chocolate Shake', category: 'Cold Beverages', basePrice: 195, dietType: 'VEG', requiresKitchen: false, description: 'Thick dark cocoa milkshake topped with choco chips' },
  { name: 'Oreo Crumble Shake', category: 'Cold Beverages', basePrice: 190, dietType: 'VEG', requiresKitchen: false, description: 'Creamy vanilla shake blended with crushed Oreos' },
  { name: 'Fresh Lime Soda', category: 'Cold Beverages', basePrice: 95, dietType: 'VEG', requiresKitchen: false, description: 'Refreshing sweet & salted sparkling lime', variants: [{ name: 'Sweet', price: 95 }, { name: 'Salted', price: 95 }, { name: 'Mix', price: 95 }] },
  { name: 'Peach Iced Tea', category: 'Cold Beverages', basePrice: 125, dietType: 'VEG', requiresKitchen: false, description: 'Brewed black tea infused with ripe peach' },
  { name: 'Virgin Mint Mojito', category: 'Cold Beverages', basePrice: 135, dietType: 'VEG', requiresKitchen: false, description: 'Muddled garden mint, lime wedges & club soda' },

  // --- SNACKS & FRIES (9) ---
  { name: 'Classic Salted Fries', category: 'Snacks & Sides', basePrice: 115, dietType: 'VEG', requiresKitchen: true, description: 'Crispy golden potato fries tossed in sea salt' },
  { name: 'Cheesy Jalapeno Fries', category: 'Snacks & Sides', basePrice: 165, dietType: 'VEG', requiresKitchen: true, description: 'Loaded with warm cheddar sauce & pickled jalapenos' },
  { name: 'Garlic Bread with Cheese', category: 'Snacks & Sides', basePrice: 145, dietType: 'VEG', requiresKitchen: true, description: 'Toasted baguette slices with herb garlic butter & mozzarella' },
  { name: 'Crispy Onion Rings', category: 'Snacks & Sides', basePrice: 140, dietType: 'VEG', requiresKitchen: true, description: 'Golden panko-crusted onion rings with spicy mayo' },
  { name: 'Nachos Supreme', category: 'Snacks & Sides', basePrice: 185, dietType: 'VEG', requiresKitchen: true, description: 'Corn tortilla chips with salsa, sour cream, beans & cheese' },
  { name: 'Paneer Tikka Skewers', category: 'Snacks & Sides', basePrice: 220, dietType: 'VEG', requiresKitchen: true, description: 'Char-grilled cottage cheese cubes marinated in tandoori spices' },
  { name: 'Crispy Corn Salt & Pepper', category: 'Snacks & Sides', basePrice: 160, dietType: 'VEG', requiresKitchen: true, description: 'Wok-tossed sweet corn kernels with scallions & crushed pepper' },
  { name: 'Peri Peri Chicken Wings', category: 'Snacks & Sides', basePrice: 245, dietType: 'NON_VEG', requiresKitchen: true, description: 'Juicy chicken wings glazed in fiery African peri-peri sauce', variants: [{ name: '6 Pcs', price: 245 }, { name: '12 Pcs', price: 440 }] },
  { name: 'Chicken Popcorn', category: 'Snacks & Sides', basePrice: 195, dietType: 'NON_VEG', requiresKitchen: true, description: 'Bite-sized crunchy spiced chicken nuggets with garlic dip' },

  // --- SANDWICHES & BURGERS (9) ---
  { name: 'Bombay Masala Toast Sandwich', category: 'Sandwiches & Burgers', basePrice: 135, dietType: 'VEG', requiresKitchen: true, description: 'Spiced potato mash, green chutney, veggies & grilled bread' },
  { name: 'Spinach & Corn Cheese Sandwich', category: 'Sandwiches & Burgers', basePrice: 160, dietType: 'VEG', requiresKitchen: true, description: 'Creamy spinach and sweet corn grilled in sourdough' },
  { name: 'Pesto Mozzarella Panini', category: 'Sandwiches & Burgers', basePrice: 190, dietType: 'VEG', requiresKitchen: true, description: 'Basil pesto, sun-dried tomatoes & fresh mozzarella' },
  { name: 'Smoky Chicken Tikka Sandwich', category: 'Sandwiches & Burgers', basePrice: 210, dietType: 'NON_VEG', requiresKitchen: true, description: 'Tandoori chicken chunks, mint mayo & caramelized onions' },
  { name: 'Classic Veg Aloo Tikki Burger', category: 'Sandwiches & Burgers', basePrice: 145, dietType: 'VEG', requiresKitchen: true, description: 'Crispy herb potato patty with lettuce & tangy burger sauce' },
  { name: 'Crispy Paneer Makhani Burger', category: 'Sandwiches & Burgers', basePrice: 185, dietType: 'VEG', requiresKitchen: true, description: 'Panko paneer patty drizzled with rich makhani glaze' },
  { name: 'Crunchy Chicken Zinger Burger', category: 'Sandwiches & Burgers', basePrice: 215, dietType: 'NON_VEG', requiresKitchen: true, description: 'Crispy fried chicken breast fillet with jalapeno slaw' },
  { name: 'Double Smash Chicken Burger', category: 'Sandwiches & Burgers', basePrice: 255, dietType: 'NON_VEG', requiresKitchen: true, description: 'Twin seared minced chicken patties with double cheddar' },
  { name: 'Club House Triple Decker', category: 'Sandwiches & Burgers', basePrice: 240, dietType: 'NON_VEG', requiresKitchen: true, description: 'Roasted chicken, fried egg, cheese, lettuce & tomato layers' },

  // --- PIZZA & PASTA (9) ---
  { name: 'Margherita Basil Pizza', category: 'Pizza & Pasta', basePrice: 220, dietType: 'VEG', requiresKitchen: true, description: 'San Marzano tomato sauce, mozzarella & fresh basil', variants: [{ name: '8 Inch', price: 220 }, { name: '11 Inch', price: 340 }] },
  { name: 'Farmhouse Veggie Pizza', category: 'Pizza & Pasta', basePrice: 265, dietType: 'VEG', requiresKitchen: true, description: 'Bell peppers, olives, mushrooms, onions & sweet corn', variants: [{ name: '8 Inch', price: 265 }, { name: '11 Inch', price: 395 }] },
  { name: 'Tandoori Paneer Pizza', category: 'Pizza & Pasta', basePrice: 285, dietType: 'VEG', requiresKitchen: true, description: 'Marinated paneer, red paprika, onions & mint drizzle', variants: [{ name: '8 Inch', price: 285 }, { name: '11 Inch', price: 420 }] },
  { name: 'BBQ Chicken Overload Pizza', category: 'Pizza & Pasta', basePrice: 310, dietType: 'NON_VEG', requiresKitchen: true, description: 'Smoky barbecue chicken, jalapenos & extra mozzarella', variants: [{ name: '8 Inch', price: 310 }, { name: '11 Inch', price: 450 }] },
  { name: 'Chicken Pepperoni Pizza', category: 'Pizza & Pasta', basePrice: 325, dietType: 'NON_VEG', requiresKitchen: true, description: 'Classic spiced chicken pepperoni slices on crispy crust' },
  { name: 'Penne Arrabbiata (Red Sauce)', category: 'Pizza & Pasta', basePrice: 215, dietType: 'VEG', requiresKitchen: true, description: 'Penne tossed in spicy garlic-chilli tomato basil sauce' },
  { name: 'Creamy Alfredo White Pasta', category: 'Pizza & Pasta', basePrice: 235, dietType: 'VEG', requiresKitchen: true, description: 'Rich parmesan cream sauce with broccoli & mushrooms' },
  { name: 'Pink Sauce Mix Pasta', category: 'Pizza & Pasta', basePrice: 245, dietType: 'VEG', requiresKitchen: true, description: 'Blend of tangy marinara and velvety cheese sauce' },
  { name: 'Grilled Chicken Alfredo Pasta', category: 'Pizza & Pasta', basePrice: 275, dietType: 'NON_VEG', requiresKitchen: true, description: 'Creamy parmesan pasta topped with herb-grilled chicken' },

  // --- DESSERTS & QUICK BITES (8) ---
  { name: 'Warm Walnut Chocolate Brownie', category: 'Desserts', basePrice: 145, dietType: 'VEG', requiresKitchen: true, description: 'Fudgy dark chocolate brownie loaded with roasted walnuts' },
  { name: 'Sizzling Brownie with Ice Cream', category: 'Desserts', basePrice: 195, dietType: 'VEG', requiresKitchen: true, description: 'Hot skillet brownie topped with vanilla scoop & hot fudge' },
  { name: 'New York Baked Cheesecake', category: 'Desserts', basePrice: 210, dietType: 'VEG', requiresKitchen: false, description: 'Creamy classic cheesecake on a buttery biscuit base' },
  { name: 'Tiramisu Jar', category: 'Desserts', basePrice: 195, dietType: 'VEG', requiresKitchen: false, description: 'Espresso-soaked sponge layered with mascarpone cream' },
  { name: 'Belgian Chocolate Waffle', category: 'Desserts', basePrice: 175, dietType: 'VEG', requiresKitchen: true, description: 'Crispy golden waffle drenched in melted milk & dark chocolate' },
  { name: 'Nutella Banana Crepe', category: 'Desserts', basePrice: 185, dietType: 'VEG', requiresKitchen: true, description: 'Thin French crepe filled with Nutella & sliced bananas' },
  { name: 'Butter Croissant', category: 'Bakery', basePrice: 110, dietType: 'VEG', requiresKitchen: false, description: 'Flaky French laminated all-butter croissant' },
  { name: 'Choco Lava Cup', category: 'Desserts', basePrice: 130, dietType: 'VEG', requiresKitchen: true, description: 'Soft chocolate cake with a molten dark ganache center' },
];

async function main() {
  const cafe =
    (await prisma.cafe.findUnique({ where: { id: TARGET_CAFE_ID } })) ||
    (await prisma.cafe.findFirst({ where: { isActive: true } }));

  if (!cafe) {
    throw new Error('No active cafe found in database. Run prisma/seed.js first.');
  }

  console.log(`Seeding 10 tables & 50 menu items into cafe: ${cafe.name} (${cafe.id})...`);

  // 1. Upsert Floor Zones
  const zoneMap = new Map();
  for (const z of ZONES) {
    const zone = await prisma.cafeZone.upsert({
      where: { cafeId_name: { cafeId: cafe.id, name: z.name } },
      update: { description: z.description, sortOrder: z.sortOrder, isActive: true },
      create: {
        cafeId: cafe.id,
        name: z.name,
        description: z.description,
        sortOrder: z.sortOrder,
        isActive: true,
      },
    });
    zoneMap.set(z.name, zone);
  }

  // 2. Upsert 10 Tables across the 3 Floor Zones
  for (const t of TABLES) {
    const zone = zoneMap.get(t.zoneName);
    await prisma.table.upsert({
      where: { cafeId_tableCode: { cafeId: cafe.id, tableCode: t.tableCode } },
      update: {
        zone: t.zoneName,
        zoneId: zone?.id || null,
        type: t.type,
        hourlyRate: t.hourlyRate,
        seatingCapacity: t.seatingCapacity,
        isActive: true,
      },
      create: {
        cafeId: cafe.id,
        tableCode: t.tableCode,
        zone: t.zoneName,
        zoneId: zone?.id || null,
        type: t.type,
        hourlyRate: t.hourlyRate,
        seatingCapacity: t.seatingCapacity,
        qrToken: crypto.randomUUID(),
        isActive: true,
      },
    });
  }
  console.log(`✓ Upserted ${TABLES.length} tables across ${ZONES.length} floor zones.`);

  // 3. Insert 50 Menu Items (skips duplicates by name)
  let createdCount = 0;
  for (const item of MENU_ITEMS) {
    const exists = await prisma.menuItem.findFirst({
      where: { cafeId: cafe.id, name: item.name },
    });
    if (exists) continue;

    await prisma.menuItem.create({
      data: {
        cafeId: cafe.id,
        name: item.name,
        description: item.description,
        category: item.category,
        basePrice: item.basePrice,
        dietType: item.dietType,
        requiresKitchen: item.requiresKitchen,
        isAvailable: true,
        ...(item.variants && {
          variants: {
            create: item.variants.map((v, idx) => ({
              name: v.name,
              price: v.price,
              isDefault: idx === 0,
              isAvailable: true,
            })),
          },
        }),
      },
    });
    createdCount += 1;
  }

  const totalItems = await prisma.menuItem.count({ where: { cafeId: cafe.id } });
  const totalTables = await prisma.table.count({ where: { cafeId: cafe.id } });

  console.log(
    `✓ Added ${createdCount} new items (Cafe now has ${totalItems} menu items & ${totalTables} tables).`
  );
}

main()
  .catch((err) => {
    console.error('Seed test data failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
