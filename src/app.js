const path = require("path");
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const syncRoutes = require("./sync/sync.routes");
const { rateLimit } = require("express-rate-limit");
const { Prisma } = require("@prisma/client");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yamljs");

const env = require("./config/env");
const prisma = require("./config/db");
const requestLogger = require("./common/middleware/requestLogger");
const errorHandler = require("./common/middleware/errorHandler");
const authRoutes = require("./modules/auth/auth.routes");
const adminRoutes = require("./modules/admin/admin.routes");
const superAdminRoutes = require("./modules/super-admin/superAdmin.routes");
const orderRoutes = require("./modules/orders/order.routes");
const kdsRoutes = require("./modules/kds/kds.routes");
const poolRoutes = require("./modules/pool/pool.routes");
const inventoryRoutes = require("./modules/inventory/inventory.routes");
const shiftsRoutes = require("./modules/shifts/shifts.routes");
const attendanceRoutes = require("./modules/attendance/attendance.routes");
const expensesRoutes = require("./modules/expenses/expenses.routes");
const suppliersRoutes = require("./modules/suppliers/suppliers.routes");

function convertDecimals(value) {
  if (value === null || value === undefined) return value;
  if (Prisma.Decimal.isDecimal(value)) return Number(value.toString());
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(convertDecimals);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = convertDecimals(value[key]);
    }
    return out;
  }
  return value;
}

function createApp() {
  const app = express();
  app.set("etag", false);
  app.set("trust proxy", true);

  app.use((req, res, next) => {
    const origJson = res.json.bind(res);
    res.json = (body) => origJson(convertDecimals(body));
    next();
  });

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );

  const loginLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 15,
    skip: () => env.NODE_ENV === "test",
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Too many login attempts. Please wait a minute.",
      code: "RATE_LIMITED",
    },
  });

  const publicLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    skip: () => env.NODE_ENV === "test",
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Too many requests. Please slow down.",
      code: "RATE_LIMITED",
    },
  });

  app.use("/api/auth/login", loginLimiter);
  app.use("/api/public", publicLimiter);

  app.use(requestLogger);
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (env.isAllowedOrigin(origin)) return callback(null, true);
        if (/^https:\/\/([a-z0-9-]+\.)?tabcore\.tech$/i.test(origin)) {
          return callback(null, true);
        }
        if (/^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/i.test(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json());
  app.use("/uploads", express.static(path.join(__dirname, "../uploads")));

  // Interactive OpenAPI Docs at /api/docs
  const openApiSpec = YAML.load(path.join(__dirname, "../docs/openapi.yaml"));
  app.use(
    "/api/docs",
    (req, res, next) => {
      res.removeHeader("Content-Security-Policy");
      next();
    },
    swaggerUi.serve,
    swaggerUi.setup(openApiSpec),
  );

  // Health & Readiness Probes
  app.get("/api/health", async (req, res, next) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        status: "ok",
        database: "connected",
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/ready", async (req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        status: "ready",
        database: "connected",
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      res.status(503).json({ status: "not_ready", database: "disconnected" });
    }
  });

  app.use("/api/sync", syncRoutes);
  // Domain Modules
  app.use("/api/auth", authRoutes);
  app.use("/api/admin", adminRoutes);
  app.get("/api/public/cafe-by-slug/:slug", async (req, res, next) => {
    try {
      const prisma = require("./config/db");
      const slug = String(req.params.slug || "").trim().toLowerCase();
      const cafe = await prisma.cafe.findFirst({
        where: { slug, isActive: true },
        select: {
          id: true,
          name: true,
          slug: true,
          logoUrl: true,
          primaryColor: true,
          themeMode: true,
          isActive: true,
          enablePool: true,
          enableWallet: true,
        },
      });
      if (!cafe) {
        return res.status(404).json({ error: "Cafe not found or inactive", code: "CAFE_NOT_FOUND" });
      }
      res.json(cafe);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/public/trial-signup", async (req, res, next) => {
    try {
      const bcrypt = require("bcryptjs");
      const crypto = require("crypto");
      const prisma = require("./config/db");
      const { cafeName, slug, city, address, ownerName, phone, email, password } = req.body || {};

      if (!cafeName || !slug || !ownerName || !phone || !password) {
        return res.status(400).json({
          error: "Cafe name, subdomain slug, owner name, phone, and password are required",
        });
      }

      const normalizedSlug = String(slug)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");

      const RESERVED = [
        "www", "api", "owner", "manager", "waiter", "kitchen",
        "super-admin", "superadmin", "admin", "mail", "static", "assets",
      ];
      if (!normalizedSlug || RESERVED.includes(normalizedSlug)) {
        return res.status(400).json({ error: "Invalid or reserved subdomain slug" });
      }

      const cleanPhone = String(phone).trim();
      const [existingSlug, existingPhone] = await Promise.all([
        prisma.cafe.findUnique({ where: { slug: normalizedSlug }, select: { id: true } }),
        prisma.user.findUnique({ where: { phone: cleanPhone }, select: { id: true } }),
      ]);

      if (existingSlug) {
        return res.status(409).json({ error: "Subdomain slug is already taken", code: "SLUG_TAKEN" });
      }
      if (existingPhone) {
        return res.status(409).json({ error: "Phone number is already registered", code: "PHONE_TAKEN" });
      }

      const ownerHash = await bcrypt.hash(String(password), 10);
      const staffHash = await bcrypt.hash("trial123", 10);
      const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const prefix = normalizedSlug.replace(/[^a-z0-9]/g, "").slice(0, 4) || "demo";
      const randSuffix = Math.floor(100 + Math.random() * 900);

      const result = await prisma.$transaction(async (tx) => {
        const cafe = await tx.cafe.create({
          data: {
            name: String(cafeName).trim(),
            slug: normalizedSlug,
            address: [address, city].filter(Boolean).join(", ") || null,
            contactPhone: cleanPhone,
            contactEmail: email ? String(email).trim() : null,
            isTrial: true,
            trialEndsAt,
            planName: "TRIAL",
            planExpiresAt: trialEndsAt,
          },
        });

        await tx.user.create({
          data: {
            cafeId: cafe.id,
            name: String(ownerName).trim(),
            phone: cleanPhone,
            passwordHash: ownerHash,
            role: "OWNER",
            allowAnyNetwork: true,
          },
        });

        const staffLogins = [];
        const createStaff = async (name, role, idx) => {
          const staffPhone = `${prefix}-${role.toLowerCase()}${idx}-${randSuffix}`;
          await tx.user.create({
            data: {
              cafeId: cafe.id,
              name,
              phone: staffPhone,
              passwordHash: staffHash,
              role,
              allowAnyNetwork: true,
            },
          });
          staffLogins.push({ role, name, loginId: staffPhone, password: "trial123" });
        };

        await createStaff("Manager 1", "MANAGER", 1);
        for (let i = 1; i <= 5; i += 1) {
          await createStaff(`Waiter ${i}`, "WAITER", i);
        }
        for (let i = 1; i <= 2; i += 1) {
          await createStaff(`Kitchen ${i}`, "KITCHEN", i);
        }

        const zone = await tx.cafeZone.create({
          data: { cafeId: cafe.id, name: "Main Floor", sortOrder: 1 },
        });
        await tx.table.createMany({
          data: [
            { cafeId: cafe.id, zoneId: zone.id, zone: "Main Floor", tableCode: "T01", qrToken: crypto.randomUUID() },
            { cafeId: cafe.id, zoneId: zone.id, zone: "Main Floor", tableCode: "T02", qrToken: crypto.randomUUID() },
          ],
        });

        return { cafe, staffLogins };
      });

      res.status(201).json({
        cafe: {
          id: result.cafe.id,
          name: result.cafe.name,
          slug: result.cafe.slug,
          isTrial: true,
          trialEndsAt,
        },
        ownerLogin: { phone: cleanPhone, password: "Your chosen password" },
        staffLogins: result.staffLogins,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/public/demo-requests", async (req, res, next) => {
    try {
      const prisma = require("./config/db");
      const { name, businessName, phone, deployment } = req.body || {};
      if (!name || !businessName || !phone) {
        return res.status(400).json({ error: "Name, business name, and phone are required" });
      }
      const created = await prisma.demoRequest.create({
        data: {
          name: String(name).trim(),
          businessName: String(businessName).trim(),
          phone: String(phone).trim(),
          deployment: deployment ? String(deployment).trim() : "Cloud + Local Hybrid",
        },
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  app.use("/api/super-admin", superAdminRoutes);
  app.use("/api/kds", kdsRoutes);
  app.use("/api", orderRoutes);
  app.use("/api", poolRoutes);
  app.use("/api", inventoryRoutes);
  app.use("/api", shiftsRoutes);
  app.use("/api", attendanceRoutes);
  app.use("/api", expensesRoutes);
  app.use("/api", suppliersRoutes);

  if (process.env.SERVE_FRONTEND === "true") {
    const distDir =
      process.env.FRONTEND_DIST_DIR || path.join(__dirname, "../../frontend/dist");
    app.use(express.static(distDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  // 404 Handler
  app.use((req, res) => {
    res.status(404).json({
      error: `Route ${req.originalUrl} not found`,
      code: "ROUTE_NOT_FOUND",
    });
  });

  // Centralized Error Handler
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
