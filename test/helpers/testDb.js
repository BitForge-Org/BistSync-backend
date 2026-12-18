const path = require("path");
const bcrypt = require("bcryptjs");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

function deriveTestDatabaseUrl(baseUrl) {
  if (process.env.TEST_DATABASE_URL) {
    return process.env.TEST_DATABASE_URL;
  }
  const url = new URL(baseUrl);
  const dbName = url.pathname.replace(/^\//, "") || "cafe_pool_pos";
  url.pathname = dbName.endsWith("_test") ? `/${dbName}` : `/${dbName}_test`;
  return url.toString();
}

process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.DATABASE_URL = deriveTestDatabaseUrl(process.env.DATABASE_URL);
process.env.JWT_SECRET = process.env.JWT_SECRET || "test_jwt_secret";
process.env.FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";

const prisma = require("../../src/config/db");

const resetTestDb = async () => {
  await prisma.syncOutbox.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.staffAttendance.deleteMany();
  await prisma.supplierPayment.deleteMany();
  await prisma.supplierPurchase.deleteMany();
  await prisma.supplier.deleteMany();
  await prisma.cafeExpense.deleteMany();
  await prisma.pettyCashExpense.deleteMany();
  await prisma.cashShift.deleteMany();
  await prisma.inventoryTransaction.deleteMany();
  await prisma.menuItemIngredient.deleteMany();
  await prisma.inventoryItem.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.poolLog.deleteMany();
  await prisma.walletTransaction.deleteMany();
  await prisma.orderItemAddon.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.session.deleteMany();
  await prisma.menuItemAddon.deleteMany();
  await prisma.cafeAddon.deleteMany();
  await prisma.cafeAddonCategory.deleteMany();
  await prisma.menuVariant.deleteMany();
  await prisma.menuItem.deleteMany();
  await prisma.table.deleteMany();
  await prisma.cafeZone.deleteMany();
  await prisma.customer.deleteMany();
  await prisma.user.deleteMany();
  await prisma.cafe.deleteMany();
};

const createCafeFixture = async (overrides = {}) => {
  return prisma.cafe.create({
    data: {
      name: "Test Cafe",
      upiId: "test@upi",
      gstEnabled: true,
      gstPercentage: 5,
      kdsMode: "VEG_NONVEG",
      staffCancelPin: "1234",
      ...overrides,
    },
  });
};

const createStaffFixture = async ({
  cafeId = null,
  role = "OWNER",
  phone,
  name = "Test User",
  password = "secret123",
  isActive = true,
}) => {
  const passwordHash = await bcrypt.hash(password, 6);
  return prisma.user.create({
    data: { cafeId, role, phone, name, passwordHash, isActive },
  });
};

module.exports = { prisma, resetTestDb, createCafeFixture, createStaffFixture };
