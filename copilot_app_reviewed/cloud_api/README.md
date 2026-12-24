# DineCloud Cloud API

Node.js 20+ / Express / PostgreSQL API for the Copilot App package.

## Local setup

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the restricted `copilot_app_api` login, `PLATFORM_DATABASE_URL` to the separate restricted `copilot_app_platform_login`, and `JWT_SECRET` to a cryptographically random value of at least 32 characters.
3. For the one-time platform-owner bootstrap only, set `BOOTSTRAP_DATABASE_URL` to the separate `copilot_app_owner` connection. The bootstrap script verifies the database name and role before making changes. Never use this URL as either application connection.
4. Install dependencies with `npm install`.
5. Run `npm run check` and `npm test`.
6. Only after verifying the database target and environment, run `npm run bootstrap`.
7. Immediately remove `BOOTSTRAP_DATABASE_URL`, `BOOTSTRAP_EMAIL`, and `BOOTSTRAP_PASSWORD` from the environment after bootstrap. Never store the owner connection in the hosted runtime.
8. Start with `npm start`; health check is `GET /health`.

## Provisioned Neon target

- Project: `copilot-app-db`
- Project ID: `withered-haze-48768142`
- Region: `aws-ap-southeast-1`
- PostgreSQL: 17
- Database: `copilot_app`
- Runtime role: `copilot_app_api`
- Platform role group: `copilot_app_platform`
- One-time migration/bootstrap owner: `copilot_app_owner`

Use `copilot_app_api` only for ordinary API operations. Use a separate login role that is a member of `copilot_app_platform` for `PLATFORM_DATABASE_URL`; this role is limited to tenant provisioning and subscription changes and cannot change `users.platform_admin` or delete global records. Keep `copilot_app_owner` out of the hosted application. Do not commit connection strings. Keep application URLs and JWT secret in encrypted host settings. Owner endpoints return 503 until `PLATFORM_DATABASE_URL` is configured.

## Current endpoints

- `GET /health` — liveness check (runtime database).
- `GET /ready` — readiness check (runtime and dedicated platform database must both be reachable; returns 503 when platform access is not configured).
- `POST /v1/auth/login`
- `GET /v1/me`
- `GET /v1/owner/tenants`
- `POST /v1/owner/tenants`
- `PATCH /v1/owner/tenants/:id`
- Tenant categories, menu, tables, checkout, orders, and daily report endpoints under `/v1/tenants/:tenantId`.

Tenant data requests validate active membership, user state, tenant state, and subscription through a short-lived server-signed tenant-context token (`app.context_token`) set transaction-locally. Legacy caller-controlled `app.tenant_id` / `app.actor_id` settings are not trusted. Tenant-owned tables use RLS and FORCE RLS. Global identity lookups use short-lived HMAC-signed identity assertions; the runtime role has no direct `users` or `memberships` table access.

## Not production-ready

- No deployed Render service or verified live HTTP endpoint yet.
- No platform-owner account has been created.
- No Sign-In ID-only login, staff identity preservation, refresh-token revocation, owner MFA, or invitation/recovery flow.
- No LAN SQLite to Neon synchronization or conflict-resolution engine.
- Refund ledger and confirmation endpoints are implemented with idempotency and over-refund protection; KPay/Wave are manual-confirmation ledger methods only, with no provider API integration. Inventory/FEFO and Maker–Checker are not integrated into this Cloud API.
- Apply `migrations/008_control_plane_privilege_hardening.sql` as migration owner on the intended target only after backup and rollback preparation; then provision a dedicated `copilot_app_platform_login` role and grant it membership in `copilot_app_platform`. Do not apply this migration to production until the dedicated credential is provisioned and verified.
- The reviewed branch has automated syntax/unit/regression checks and PostgreSQL 17 real-HTTP API E2E coverage for tenant isolation, staff-role authorization, KDS ticket lifecycle, split bills, manual payment confirmation, refunds, cash drawer reconciliation, variance approval and Z-report. These CI checks do not replace independent security review, TLS/host configuration verification, monitoring, backup/restore and disaster-recovery drills before live data.
