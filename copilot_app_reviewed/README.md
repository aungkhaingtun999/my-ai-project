# Copilot App — reviewed package

## Neon database provisioned

- Neon project: `copilot-app-db`
- Project ID: `withered-haze-48768142`
- Region: `aws-ap-southeast-1`
- PostgreSQL: 17
- Database: `copilot_app`
- Owner role: `copilot_app_owner`
- Runtime role: `copilot_app_api`

The database contains 11 public tables. Seven tenant-owned tables have both RLS and FORCE RLS enabled. A runtime-role query without tenant context returned zero visible menu rows. Credentials were rotated after accidental disclosure and are not committed to this repository.

## Package layout

- `cloud_api/`: Node.js + Express + PostgreSQL SaaS API source, bootstrap script, and deployment docs.
- `lan_pos/`: Python + SQLite single-host LAN POS source and tests.
- `maker_checker_extension/`: optional platform-owner Maker/Checker SQL and JavaScript extension. It is preserved separately and is not yet integrated into the API.

## Verification already performed

- Cloud API JavaScript syntax: `node --check server.js` passed.
- LAN POS regression: `python lan_pos/tests/verify.py` passed (5-device race, stock guard, idempotent replay, invoice uniqueness, backup integrity, network-path rejection).
- Neon schema: 11 tables and 7 tenant RLS policies verified.
- Runtime role: no tenant context exposes no menu rows.
- GitHub work is on `copilot-app-reviewed-20261223`; original `main` remains unchanged. A pre-work backup branch is retained.

## Important deployment limits

- Cloud API has not yet been deployed to Render or another host.
- A platform-owner account has not been bootstrapped; use a unique strong password and remove bootstrap secrets immediately after the one-time operation.
- Do not place database credentials or JWT secrets in GitHub, browser code, or screenshots.
- LAN SQLite and Cloud API do not currently synchronize. Offline-first LAN transactions are not uploaded to Neon.
- Maker–Checker is not integrated into the Cloud API; its migration must not be applied until the two-person workflow and separate approver identities are fully tested.
- The current Cloud API uses email/password login and keeps Platform Owner routes separate from tenant routes. Sign-In ID-only authentication is not implemented.
- Cloud API features with PostgreSQL 17 HTTP E2E coverage include restaurant floor/table and order lifecycle, KDS ticket lifecycle, POS checkout, split bills, manual payment ledger (including manual KPay/Wave confirmation), partial/full refund ledger with idempotency and over-refund protection, cash drawer shifts, cash-in/out, Z-report, and manager variance approval. These are API-level capabilities; do not infer that every workflow has a finished production-grade browser UI.
- KPay/Wave are manual confirmation methods only; no payment-provider API integration is implemented.
- Full inventory/FEFO and LAN SQLite ↔ Cloud API synchronization remain unimplemented. Maker–Checker remains a separate extension, not integrated into Cloud API.
- Do not use for live customer transactions until production-host deployment and TLS, production-grade backup/restore, owner MFA, monitoring/alerting, full cross-tenant isolation review, complete browser workflow validation, and LAN/Cloud synchronization are implemented and tested. CI E2E success is not production-readiness approval.
