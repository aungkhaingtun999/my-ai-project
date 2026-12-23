# DineCloud Cash Drawer & Cashier Shift (Batch 4)

## Scope

This is a tenant-scoped cash ledger. Only physical cash is included in drawer reconciliation. KPay, Wave Money, card and bank-transfer tenders do not change the cash drawer balance.

## Shift lifecycle

1. A tenant member opens their own shift with an opening cash float.
2. Only one open shift per cashier per tenant is permitted by a partial unique index.
3. Cash tenders are accepted only while the cashier has an open shift. This applies to normal order payments, split-bill payments and both legacy cash checkout routes.
4. Cash refunds are assigned to the manager's active shift when the refund is confirmed. The API rejects a cash refund if the active drawer does not contain enough physical cash.
5. Cash-in and cash-out movements require an open shift, reason, positive MMK amount and idempotency key. Cash-out cannot exceed the available drawer balance.
6. Closing a shift records the expected amount, counted amount and signed variance. A zero variance is marked not-required; any non-zero variance remains pending until a different manager/admin approves it. Self-approval is blocked. Closed shifts cannot accept new movements or cash tenders.

## Reconciliation formula

`expected_cash = opening_cash + confirmed_cash_sales - confirmed_cash_refunds + cash_in - cash_out`

`variance = counted_cash - expected_cash`

All amounts are integer MMK. No floating-point calculations are used.

## API

- `GET /v1/tenants/:tenantId/cash-drawer/current`
- `POST /v1/tenants/:tenantId/cash-drawer/shifts/open` — `{ opening_cash_ks }`
- `POST /v1/tenants/:tenantId/cash-drawer/movements` — `{ idempotency_key, movement_type, amount_ks, reason }`
- `GET /v1/tenants/:tenantId/cash-drawer/shifts/:id`
- `POST /v1/tenants/:tenantId/cash-drawer/shifts/:id/close` — `{ counted_cash_ks, close_note }`
- `GET /v1/tenants/:tenantId/cash-drawer/approvals/pending` — manager/admin only
- `POST /v1/tenants/:tenantId/cash-drawer/shifts/:id/approve` — `{ approval_note }`, manager/admin only; cannot approve own shift

## Data protection

- New shift and movement tables have ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY with tenant policies.
- Payment and refund rows link to the shift that physically received or disbursed the cash.
- Shift open/close and cash movements write audit events.
- The migration is additive; it does not backfill historical cash sales into newly created shifts.
- Migration 007 is included in the ephemeral PostgreSQL 17 CI schema setup. Do not apply it to production until the migration, API E2E and deployment plan have been reviewed and explicitly approved.

## Current implementation boundary

The POS screen exposes opening cash, cash-in/out, current shift totals and shift close/count reconciliation. Multi-drawer assignment, printed Z reports and historical shift reporting are subsequent hardening work.
