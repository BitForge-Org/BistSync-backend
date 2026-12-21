# Postman Collection & Environment Guide

The Postman files in this folder are **auto-generated from `docs/openapi.yaml`** via:

```bash
npm run docs:sync
```

`scripts/sync-postman.js` converts `docs/openapi.yaml` using `openapi-to-postmanv2`, injects `pm.test(...)` status assertions and variable-chaining scripts, and writes:

- `Cafe_Pool_POS_API.postman_collection.json` (Schema v2.1.0)
- `Cafe_POS_Local.postman_environment.json` (`base_url` synced from `.env` `PORT`, currently `http://localhost:5001`)

## Setup & Import

1. Start and seed the backend:
   ```bash
   cd backend
   npx prisma migrate deploy
   npx prisma db seed
   npm run dev
   ```
2. Open Postman → **Import** → select both JSON files in `docs/postman/`.
3. Select **Cafe POS - Local Dev** in Postman's environment selector.

## Seeded Credentials (`prisma/seed.js`)

All seeded staff accounts use password `admin123`:

- **Super Admin:** `9000000000`
- **Owner:** `9999999999`
- **Manager:** `6666666666`
- **Waiter:** `8888888888`
- **Kitchen:** `7777777777`

## Collection Runner Execution Order

Run **Cafe & Pool Table POS API (Production)** top-to-bottom in Postman's Collection Runner:

1. **`01. Health`** — `GET /api/health`, `GET /api/ready`, and `GET /api/docs/`.
2. **`02. Auth & Sessions`** — Logs in as seeded **Waiter**, **Kitchen**, **Super Admin**, and **Owner** (saving all tokens, `refresh_token`, and `cafe_id`), rotates `refresh_token`, checks `/me` and `/staff`, creates (`staff_id`) and updates a dynamic staff account (`PUT /api/auth/staff/{{staff_id}}`).
3. **`03. Super Admin`** — Lists/inspects/edits cafes (`new_cafe_id`), manages global template add-on categories, toggles new cafe status, and queries `audit-logs`.
4. **`04. Owner Admin`** — Updates cafe settings (`staff_cancel_pin`), tests `/api/admin/upload`, manages dynamic `CafeZone`s (`zone_id`), `CafeAddonCategory`s (`addon_category_id`), shared `CafeAddon`s (`addon_id`), menu items (`menu_item_id`, `variant_id`), tables (`table_id`, `qr_token`), `staff-activity`, and `dashboard` KPIs.
5. **`05. Customer QR & Orders`** — Scans `{{qr_token}}`, opens/joins a session (`session_id`, `customer_id`), places a pending Customer QR order (`order_id`) and Staff Walk-In `autoAccept: true` order, verifies running CGST/SGST totals (`GET /api/sessions/{{session_id}}`), and tests `POST /api/sessions/{{session_id}}/close`.
6. **`06. Waiter & Audit`** — Fetches waiter dashboard, accepts/edits `{{order_id}}`, marks items served, tests PIN cancellations, and exercises table merge/split/transfer and takeaway order creation.
7. **`07. Kitchen Display (KDS)`** — Fetches active kitchen items into `{{order_item_id}}` and transitions `PREPARING` → `READY` → `SERVED`.
8. **`11. Cloud Sync`** — Calls `/api/sync/push` and `/api/sync/pull` using `{{hub_api_key}}`. Set this secret environment variable to the `Cafe.hubApiKey` for the target cafe before running either request; the generated push example is an empty batch.
