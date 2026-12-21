# Backend Architecture Guide

## 1. Directory Structure (`backend/`)

```text
backend/
├── .agents/skills/
│   └── api-docs-postman-sync/SKILL.md
├── docs/
│   ├── ARCHITECTURE.md
│   ├── openapi.yaml
│   └── postman/
│       ├── Cafe_POS_Local.postman_environment.json
│       ├── Cafe_Pool_POS_API.postman_collection.json
│       └── README.md
├── prisma/
│   ├── migrations/
│   ├── schema.prisma
│   └── seed.js
├── scripts/
│   └── sync-postman.js
├── src/
│   ├── common/
│   │   ├── errors/AppError.js
│   │   ├── middleware/
│   │   │   ├── auth.js
│   │   │   ├── errorHandler.js
│   │   │   ├── requestLogger.js
│   │   │   ├── requireActiveCafe.js
│   │   │   ├── upload.js
│   │   │   ├── validate.js
│   │   │   └── verifyPin.js
│   │   ├── services/audit.service.js
│   │   └── utils/
│   │       ├── asyncHandler.js
│   │       └── logger.js
│   ├── config/
│   │   ├── db.js
│   │   └── env.js
│   ├── modules/
│   │   ├── admin/
│   │   ├── auth/
│   │   ├── kds/
│   │   ├── orders/
│   │   ├── pool/
│   │   └── super-admin/
│   ├── sockets/
│   │   ├── socketEvents.js
│   │   └── socketHandler.js
│   ├── sync/
│   │   ├── localBackup.js
│   │   ├── outbox.js
│   │   ├── sync.routes.js
│   │   └── syncWorker.js
│   ├── app.js
│   └── server.js
└── test/
    ├── helpers/
    ├── integration/
    └── unit/
```

## 2. Layered Flow & High-Availability (HA) Practices

`requestLogger` → `Routes (*.routes.js)` → `RBAC / requireActiveCafe / verifyPin` → `Validation (*.schema.js)` → `Controllers (*.controller.js)` → `Services (*.service.js)` → `Prisma ORM (MySQL)`

- **Stateless Access + DB Refresh Rotation:** Short-lived access JWTs (`JWT_ACCESS_SECRET`, default `15m`) verify horizontally without per-token DB lookups, while SHA-256 hashed `RefreshToken` rows (`7d`, `httpOnly` `SameSite=Strict` cookie + JSON payload) support instant revocation and reuse breach detection (`REFRESH_TOKEN_REUSE_DETECTED` revokes all active tokens for that user).
- **Per-Request Observability & Immutable Audit Trail:** `requestLogger.js` sets `X-Request-Id` and writes structured Pino JSON logs (with authorization/password/PIN/refreshToken redaction) to `logs/app.log` and `logs/error.log`. `audit.service.js` records immutable staff/security events in `AuditLog`.
- **Readiness Probes & Graceful Drain:** `GET /api/ready` checks MySQL connectivity (`200 ready` / `503 not_ready`); `server.js` drains Socket.io, HTTP connections, and Prisma cleanly on `SIGTERM`/`SIGINT`.
- **Local Hub Sync:** Critical order, payment/refund, pool, cash shift, expense, and attendance mutations enqueue transactionally. A Hub key scopes cloud push/pull to one cafe; retries retain pending outbox rows until acknowledged. Config pulls run every three minutes, event pushes every 15 seconds, and SQL backups run nightly and after shift close with 30-day retention.
- **Interactive Docs & Postman Sync:** `/api/docs/` serves `docs/openapi.yaml`; `npm run docs:sync` regenerates `docs/postman/` from `docs/openapi.yaml`.

## 3. Multi-Tenancy, Graceful Cafe Deactivation & Operational Rules

- **Multi-Tenant Scoping:** Every cafe-owned table (`User`, `Customer`, `CafeZone`, `Table`, `CafeAddonCategory`, `CafeAddon`, `MenuItem`, `Session`) stores `cafeId` (with `CafeAddonCategory.cafeId: null` reserved for platform templates). `resolveCafeScope` derives `req.cafeId` from the staff JWT (or `x-cafe-id` / `query.cafeId` / `body.cafeId` for `SUPER_ADMIN`).
- **Graceful Cafe Deactivation (`requireActiveCafe`):** When `cafe.isActive` is set to `false`, staff refresh tokens are revoked, staff logins and new QR scans/sessions/orders return `403 CAFE_INACTIVE`, while already-seated guests and staff retain `allowOpenSessionGrace: true` access to `GET /api/sessions/:sessionId` and `POST /api/sessions/:sessionId/close` so existing guests can complete checkout and leave.
- **Skip-Kitchen Direct-Serve & Direct Table Orders:** Authenticated staff (`WAITER`, `MANAGER`, `OWNER`, `SUPER_ADMIN`) can place `POST /api/orders` using either `sessionId` or `tableId` (auto-opening an `OPEN` session if the table is free). Accepted items with `menuItem.requiresKitchen === false` skip KDS (`kdsStatus = 'READY'`) and emit `direct_serve_ready` to `cafe_<cafeId>_waiters`; kitchen items (`requiresKitchen === true`) start `QUEUED` and route to `cafe_<cafeId>_kds` across `SINGLE`, `VEG_NONVEG`, or `CATEGORY_SPLIT` layouts.
- **Unserved-Order Guard Before Closing Table (`POST /api/sessions/:sessionId/close`):** Rejects closing with `400 UNSERVED_ITEMS_EXIST` if any order is `PENDING_WAITER` or any accepted item has `kdsStatus` outside `['SERVED', 'CANCELLED']`. Once all items are served or cancelled via PIN, settles into `Payment`, sets `Session.status = 'CLOSED'`, unlinks any merged child tables, and logs `SESSION_CLOSED`.
- **Item-Level CGST/SGST Math:** Each `OrderItem` snapshots `menuItem.taxPercentage`, and `GET /api/sessions/:sessionId` computes `foodSubtotal`, `foodTaxTotal`, `cgstAmount`, `sgstAmount`, and `runningFoodTotal` honoring `cafe.gstEnabled` and `cafe.taxInclusive`.

## 4. Implemented Modules & Endpoints

- **Health & Docs:** `GET /api/health`, `GET /api/ready`, `GET /api/docs/`, static `/uploads/*`
- **Auth (`src/modules/auth/`):** `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `POST /api/auth/logout-all`, `GET /api/auth/me`, `GET /api/auth/staff`, `POST /api/auth/staff`, `PUT /api/auth/staff/:id`
- **Super Admin (`src/modules/super-admin/`):** `GET /api/super-admin/cafes`, `POST /api/super-admin/cafes`, `GET /api/super-admin/cafes/:id`, `PUT /api/super-admin/cafes/:id`, `PATCH /api/super-admin/cafes/:id/status`, `GET /api/super-admin/audit-logs`, `GET /api/super-admin/addon-categories`, `POST /api/super-admin/addon-categories`
- **Owner Admin & Manager (`src/modules/admin/`):**
  - Cafe & Uploads: `GET /api/admin/cafe`, `PUT /api/admin/cafe`, `POST /api/admin/upload`
  - Dynamic Add-on Categories & Shared Add-ons: `GET /api/admin/addon-categories`, `POST /api/admin/addon-categories`, `PUT /api/admin/addon-categories/:id`, `GET /api/admin/addons`, `POST /api/admin/addons`, `PUT /api/admin/addons/:addonId`, `PATCH /api/admin/addons/:addonId/toggle`
  - Menu & Variants: `GET /api/admin/menu`, `POST /api/admin/menu`, `PUT /api/admin/menu/:id`, `PATCH /api/admin/menu/:id/toggle`, `PATCH /api/admin/menu/variants/:variantId/toggle`
  - Zones & Tables: `GET /api/admin/zones`, `POST /api/admin/zones`, `PUT /api/admin/zones/:id`, `GET /api/admin/tables`, `POST /api/admin/tables`, `PUT /api/admin/tables/:id`, `POST /api/admin/tables/:id/regenerate-qr`
  - Analytics & Accountability: `GET /api/admin/staff-activity`, `GET /api/admin/dashboard`
- **Orders, Floor & Waiter (`src/modules/orders/`):** `GET /api/public/t/:qrToken`, `POST /api/public/t/:qrToken/session`, `POST /api/orders`, `GET /api/sessions/:sessionId`, `POST /api/sessions/:sessionId/close`, `GET /api/waiter/orders`, `PATCH /api/orders/:id/accept`, `PATCH /api/orders/:id/reject`, `PATCH /api/orders/:id/cancel`, `PATCH /api/orders/:id/items`, `PATCH /api/order-items/:itemId/cancel`, `PATCH /api/order-items/:itemId/serve`, `POST /api/tables/merge`, `POST /api/tables/split`, `POST /api/tables/transfer`, `POST /api/orders/takeaway`
- **KDS (`src/modules/kds/`):** `GET /api/kds/items`, `PATCH /api/kds/items/:id/status`
- **Pool Wallet & Billing (`src/modules/pool/`):** `POST /api/public/t/:qrToken/wallet/topup`, `GET /api/public/customers/:customerId/wallet`, `GET /api/wallet-transactions/pending`, `PATCH /api/wallet-transactions/:id/approve`, `PATCH /api/wallet-transactions/:id/reject`, `GET /api/customers/:phone/wallet`, `POST /api/customers/wallet/recharge`, `POST /api/pool/start` (`MANAGER`, `OWNER`, `SUPER_ADMIN` only), `POST /api/pool/:poolLogId/stop` (`MANAGER`, `OWNER`, `SUPER_ADMIN` only; `poolMonitor.js` checks active `PREPAID` runs every 15s)
- **Cloud Sync (`src/sync/`):** `POST /api/sync/push` receives up to 50 idempotent events and applies cafe-scoped UUID upserts; `GET /api/sync/pull?since=<ISO>` returns changed cafe settings, menu items/variants, tables, and users. Both require `X-Hub-Api-Key` matching `Cafe.hubApiKey`.

## 5. Socket.io Room Topology & Events

### Rooms (`src/sockets/socketHandler.js`)

| Room                    | Join Event     | Auth Requirement                                   | Purpose                                                    |
| ----------------------- | -------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| `cafe_<cafeId>`         | `join_cafe`    | Public                                             | Theme, cafe settings, status, and menu updates             |
| `cafe_<cafeId>_waiters` | `join_cafe`    | JWT (`OWNER`, `MANAGER`, `WAITER`, `SUPER_ADMIN`)  | New QR orders, direct-serve alerts, floor & waiter updates |
| `cafe_<cafeId>_counter` | `join_cafe`    | JWT (`OWNER`, `MANAGER`, `WAITER`, `SUPER_ADMIN`)  | Counter/billing notifications                              |
| `cafe_<cafeId>_kds`     | `join_cafe`    | JWT (`OWNER`, `MANAGER`, `KITCHEN`, `SUPER_ADMIN`) | Kitchen Display System tickets                             |
| `session_<sessionId>`   | `join_session` | Public                                             | Active table session live updates & closure receipt        |

### Emitted Events (`src/sockets/socketEvents.js`)

- `cafe_settings_updated`, `menu_updated`, `cafe_status_changed` → `cafe_<cafeId>`
- `order_created`, `direct_serve_ready`, `order_updated`, `order_cancelled`, `kds_item_updated`, `floor_updated`, `wallet_topup_requested`, `wallet_updated`, `pool_time_warning`, `pool_time_expired` → `cafe_<cafeId>_waiters` / `cafe_<cafeId>_counter`
- `kds_new_order`, `kds_item_cancelled`, `kds_item_updated` → `cafe_<cafeId>_kds`
- `session_updated` (`ORDER_CREATED`, `ORDER_ACCEPTED`, `ORDER_REJECTED`, `ORDER_CANCELLED`, `ITEM_STATUS_UPDATED`, `ORDER_ITEMS_EDITED`, `TABLE_TRANSFER`, `POOL_STARTED`, `POOL_STOPPED`, `SESSION_CLOSED`), `wallet_updated`, `pool_time_warning`, `pool_time_expired` → `session_<sessionId>`
- `joined_cafe`, `auth_error` → requesting socket
