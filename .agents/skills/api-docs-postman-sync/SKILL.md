---
name: api-docs-postman-sync
description: Audits Express routes, request validators, Socket.io events, and Prisma seed data to sync docs/openapi.yaml, docs/ARCHITECTURE.md, and Postman v2.1 files in docs/postman/. Use after completing any backend stage, modifying API routes or schemas, or when the user asks to sync API docs and Postman.
---

# API Docs & Postman Auto-Sync Workflow

Execute these 4 steps in order whenever backend routes, schemas, or socket events change.

## 1. Audit Current Codebase State
Inspect source files directly (never document unimplemented routes as active):
- `src/app.js` (mounted route prefixes and `/api/docs`)
- `src/modules/**/*.routes.js` (HTTP methods, paths, RBAC roles, PIN middleware)
- `src/modules/**/*.schema.js` (required/optional fields and validation rules)
- `src/sockets/socketEvents.js` & `src/sockets/socketHandler.js` (rooms and event payloads)
- `prisma/seed.js` & `.env` (port, seeded credentials, default IDs)

## 2. Sync OpenAPI 3.0 Spec (`docs/openapi.yaml`)
- Match `servers[0].url` to `http://localhost:<PORT>` from `.env`.
- Tag every operation by domain folder (e.g. `01. Health & Docs`, `02. Auth & Staff`, `03. Owner Admin`, `04. Customer QR & Orders`, `05. Waiter & PIN Cancellations`, `06. Kitchen Display (KDS)`).
- Document `bearerAuth` security, path/query parameters, realistic request examples matching `*.schema.js`, and all status codes (`200`, `201`, `400`, `401`, `403`, `404`, `409`).
- Remove any paths not mounted in `src/app.js`.

## 3. Regenerate Postman Collection & Environment
Run the automated generator from `backend/`:
```bash
npm run docs:sync
```
Confirm `scripts/sync-postman.js` converts `docs/openapi.yaml` via `openapi-to-postmanv2` into `docs/postman/Cafe_Pool_POS_API.postman_collection.json`, injects `pm.test` status assertions and environment auto-chaining scripts, and updates `docs/postman/Cafe_POS_Local.postman_environment.json`.

## 4. Sync Architecture Guide & Verify
- Update module tree, endpoint summary, and Socket.io room/event reference in `docs/ARCHITECTURE.md` and runner notes in `docs/postman/README.md`.
- Run `npm test` to confirm Swagger UI (`/api/docs/`), Postman JSON validity, and all unit/integration tests pass.
