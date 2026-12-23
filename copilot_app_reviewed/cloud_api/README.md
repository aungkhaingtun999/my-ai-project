# DineCloud Cloud API

Node.js 20+ / Express / PostgreSQL API for the Copilot App package.

## Local setup

1. Copy `.env.example` to `.env`.
2. Set a Neon runtime-role `DATABASE_URL`, a separate restricted `PLATFORM_DATABASE_URL`, and a cryptographically random `JWT_SECRET` of at least 32 characters. Never reuse the owner or runtime credentials for the platform connection.
3. Install dependencies with `npm install`.
4. Run `npm run check`.
5. Only after verifying the database target and environment, run the one-time owner bootstrap.
6. Remove `BOOTSTRAP_EMAIL`, `BOOTSTRAP_PASSWORD` and other bootstrap-only variables immediately after bootstrap.
7. Start with `npm start`; health check is `GET /health`.

## Provisioned Neon target

- Project: `copilot-app-db`
- Project ID: `withered-haze-48768142`
- Region: `aws-ap-southeast-1`
- PostgreSQL: 17
- Database: `copilot_app`
- Runtime role: `copilot_app_api`
- Owner role: `copilot_app_owner`

Use `copilot_app_api` only for ordinary API operations. Use a separate login role that is a member of `copilot_app_platform` for `PLATFORM_DATABASE_URL`; this role is limited to tenant provisioning and subscription changes and cannot change `users.platform_admin` or delete global records. Keep `copilot_app_owner` out of the hosted application. Do not commit connection strings. Keep both application URLs and JWT secret in encrypted host settings. Owner endpoints return 503 until `PLATFORM_DATABASE_URL` is configured.

## Current endpoints

- `POST /v1/auth/login`
- `GET /v1/me`
- `GET /v1/owner/tenants`
- `POST /v1/owner/tenants`
- `PATCH /v1/owner/tenants/:id`
- Tenant categories, menu, tables, checkout, orders, and daily report endpoints under `/v1/tenants/:tenantId`.

Tenant data requests validate membership/subscription and set `app.tenant_id` transaction-locally before querying tenant tables. Tenant-owned tables use RLS and FORCE RLS.

## Not production-ready

- No deployed Render service or verified live HTTP endpoint yet.
- No platform-owner account has been created.
- No Sign-In ID-only login, staff identity preservation, refresh-token revocation, owner MFA, or invitation/recovery flow.
- No LAN SQLite to Neon synchronization or conflict-resolution engine.
- No refund, inventory/FEFO, Maker–Checker integration, or KPay/Wave Money payment workflow.
- Apply `migrations/008_control_plane_privilege_hardening.sql` as migration owner, then provision a dedicated `copilot_app_platform_login` role and grant it membership in `copilot_app_platform`; set its URL only as `PLATFORM_DATABASE_URL`. Do not apply this migration to production until the dedicated credential is provisioned and verified.
- Complete tenant-isolation/API regression, TLS, monitoring, backup/restore and disaster-recovery tests before live data.
