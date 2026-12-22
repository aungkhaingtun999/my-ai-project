# DineCloud Cloud API

Node.js 20+ / Express / PostgreSQL API for the Copilot App package.

## Local setup

1. Copy `.env.example` to `.env`.
2. Set a Neon runtime-role `DATABASE_URL` and a cryptographically random `JWT_SECRET` of at least 32 characters.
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

Use the runtime role for the hosted application and owner role only for migrations/administration. Do not commit connection strings. Keep the database URL and JWT secret in the hosting provider's encrypted environment-variable settings.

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
- Global owner/user/membership/subscription tables require further privilege isolation and dedicated security review.
- Complete tenant-isolation/API regression, TLS, monitoring, backup/restore and disaster-recovery tests before live data.
