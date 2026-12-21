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
