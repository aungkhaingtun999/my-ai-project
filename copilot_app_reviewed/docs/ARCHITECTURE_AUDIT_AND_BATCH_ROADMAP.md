# DineCloud — Architecture Audit & Batch Implementation Plan
Date: 2026-12-23

## Repository boundaries
- Product repository: aungkhaingtun999/my-ai-project
- Working branch: copilot-app-reviewed-20261223
- Reference only (read-only): aungkhaingtun999/akt-mm-pos-v4
- Reference only (read-only): aungkhaingtun999/Akt_Firebase_POS_app
- Do not write to either reference repository. Do not copy customer data, credentials, Firebase configuration, production database dumps, or secrets.
- Reimplement selected business rules and tests in this repository using its Node.js + Neon PostgreSQL + SQLite-compatible future architecture.
- Do not merge to main without explicit approval.

## Current verified product baseline
- Node.js API with PostgreSQL pool, JWT authentication, tenant membership/subscription guard and transaction-local app.tenant_id.
- Tenant-scoped menu categories, menu items and dining table endpoints.
- Current schema includes tenants, subscriptions, users, memberships, menu_categories, menu_items, dining_tables, orders, order_items, payments and audit_events.
- Tenant-owned operational tables have RLS enabled and FORCE RLS.
- POS currently creates an order and cash payment together at POST /v1/tenants/:tenantId/orders/checkout.
- Current order status constraint is paid/refunded/void; payments currently allow cash only and one payment per order.
- Current dining_tables only has label/is_active; no floor area, coordinates, seats, or table lifecycle.
- No durable open-order/Kitchen Ticket lifecycle is present in the current schema.
- Existing POS calculation unit tests cover totals, discount, change, insufficient cash, invalid quantity and unknown menu item. They do not validate live checkout, DB migration or KDS.

## Target architecture
- Keep existing Node.js API and Neon PostgreSQL as cloud operational database.
- Add SQLite as a separate local operational store for future offline-capable terminals; never pretend offline sync exists until implemented and tested.
- Keep tenant_id on every tenant-owned row, composite tenant-aware foreign keys, RLS + FORCE RLS, transaction-local tenant context.
- Model business lifecycle explicitly: draft/open order -> submitted to kitchen -> preparing -> ready -> served -> bill requested -> partially paid/paid -> closed; cancellations/refunds are controlled transitions with audit events.
- Keep immutable order-item snapshots and append-only payment/refund/audit records.
- Use idempotency keys for order submission and each payment operation.
- Separate platform-owner auth from restaurant tenant users.

## Batch roadmap
### Batch 0 — Foundation audit and contracts
- Verify current branch, CI, deployed commit and runtime health.
- Produce source-to-feature mapping from both read-only reference repositories.
- Define schema migration/rollback, API contracts and test matrix.
- No production database writes.

### Batch 1 — Restaurant floor and open orders
- Floor areas and table layout (position, size, seats, status).
- Table status: available, occupied, bill_requested, cleaning, disabled.
- Open/hold/resume order; waiter assignment; transfer/merge table.
- Draft order and item add/change/remove; no payment side effect.
- Concurrency guard: one active dine-in order per table unless split-seat policy explicitly designed.

### Batch 2 — Kitchen Display
- Kitchen tickets generated transactionally from submitted order items.
- Station routing, item-level status, prep timer, ready/served.
- Ticket updates audited and tenant scoped.
- Realtime transport only after polling/API behavior and authorization are tested.

### Batch 3 — Checkout and payment ledger
- Multiple payment methods and multiple tenders per order.
- Split bill by item/amount, partial payment, change calculation.
- Refund/void with role and approval controls.
- Immutable payment ledger, idempotent operations and cash reconciliation.
- KPay/Wave integration only after provider credentials and official API requirements are verified; until then record as externally confirmed/manual tender, not fake online processing.

### Batch 4 — Menu and recipe
- Modifiers/add-ons, option groups, availability and price snapshots.
- Recipe/BOM and ingredient consumption on finalized sale.
- Costing and waste adjustments with audit trail.

### Batch 5 — Inventory and procurement
- Stock ledger, warehouses, transfers, FIFO/FEFO policy.
- Units/conversions, barcode, expiry and low-stock alerts.
- Supplier, purchase order, goods receipt, returns, supplier balances.

### Batch 6 — Staff and operations
- Sign-in ID, roles and granular permissions.
- Shifts, cash drawer, opening/closing reconciliation.
- Maker-checker for sensitive changes and immutable audit trail.

### Batch 7 — Reports
- Sales, tax, discounts, tender reconciliation, product mix.
- Inventory valuation, food cost, purchasing and margin.
- Business timezone configuration; Myanmar timezone is current initial default only if tenant confirms it.

### Batch 8 — Offline-first and device sync
- SQLite schema and migration versioning.
- Durable outbox/inbox, retry/backoff, idempotency and conflict rules.
- Device identity, per-tenant authorization and sync observability.
- LAN mode only after device trust and threat model are designed.

### Batch 9 — SaaS control plane
- Tenant/branch lifecycle, plan entitlements, usage limits, billing.
- Platform administration, tenant support and operational audit.
- Subscription enforcement and safe suspension/recovery.

### Batch 10 — Production release gates
- Security review, tenant isolation adversarial tests, backup/restore drill.
- Migration rehearsal, load tests, payment/order concurrency tests.
- Monitoring, incident/rollback plan and user acceptance test.
- Deploy only after CI and explicit user approval.

## Mandatory quality gates per batch
1. Unit tests for business rules.
2. API integration tests against isolated test database.
3. Tenant A/B isolation and cross-tenant foreign-key tests.
4. Duplicate request/idempotency and concurrency tests.
5. Money arithmetic and ledger reconciliation tests.
6. Migration up/down or forward-recovery test on disposable DB.
7. Regression test all previous batch workflows.
8. Build/typecheck/CI pass.
9. Deploy only after explicit approval; no production migration without backup, reviewed plan and approval.

## Immediate next implementation task
Start Batch 1 design and implementation only after verifying deployed code and current branch. First introduce additive migration for floor areas/table geometry, table lifecycle and open-order lifecycle. Then API and UI; do not repurpose the current paid-only checkout endpoint for draft orders. Preserve current cash checkout compatibility until new lifecycle is fully tested.

## Explicit non-goals
- No direct changes to reference repositories.
- No automatic PR merge or main-branch changes.
- No fake KPay/Wave online payment.
- No production data migration or destructive schema change without separate approval.
- No claims of offline support, kitchen integration or payment-provider integration until end-to-end tested.
