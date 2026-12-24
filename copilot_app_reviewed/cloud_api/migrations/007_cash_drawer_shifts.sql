-- DineCloud Batch 4A: tenant-scoped cash drawer and cashier shift ledger.
-- Additive only. Apply to a disposable PostgreSQL branch first; never run against production without review.
BEGIN;

CREATE TABLE IF NOT EXISTS cash_drawer_shifts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  cashier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opening_cash_ks bigint NOT NULL CHECK (opening_cash_ks BETWEEN 0 AND 1000000000),
  expected_cash_ks bigint,
  counted_cash_ks bigint,
  variance_ks bigint,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  opened_by uuid NOT NULL REFERENCES users(id),
  closed_by uuid REFERENCES users(id),
  close_note text NOT NULL DEFAULT '',
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,cashier_id) REFERENCES memberships(tenant_id,user_id),
  CHECK (
    (status='open' AND closed_at IS NULL AND closed_by IS NULL AND expected_cash_ks IS NULL AND counted_cash_ks IS NULL AND variance_ks IS NULL)
    OR
    (status='closed' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND expected_cash_ks IS NOT NULL AND counted_cash_ks IS NOT NULL AND variance_ks = counted_cash_ks - expected_cash_ks)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cash_drawer_one_open_shift_per_cashier
  ON cash_drawer_shifts(tenant_id,cashier_id) WHERE status='open';
CREATE INDEX IF NOT EXISTS cash_drawer_shifts_history_idx
  ON cash_drawer_shifts(tenant_id,opened_at DESC);

CREATE TABLE IF NOT EXISTS cash_drawer_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('cash_in','cash_out')),
  amount_ks bigint NOT NULL CHECK (amount_ks BETWEEN 1 AND 1000000000),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 2 AND 240),
  idempotency_key uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,shift_id) REFERENCES cash_drawer_shifts(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS cash_drawer_movements_shift_idx
  ON cash_drawer_movements(tenant_id,shift_id,created_at,id);

ALTER TABLE cash_drawer_shifts
  ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required','pending','approved')),
  ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approval_note text NOT NULL DEFAULT '';

ALTER TABLE payments ADD COLUMN IF NOT EXISTS shift_id uuid;
ALTER TABLE payments ADD CONSTRAINT payments_tenant_shift_fkey
  FOREIGN KEY (tenant_id,shift_id) REFERENCES cash_drawer_shifts(tenant_id,id);

ALTER TABLE payment_refunds ADD COLUMN IF NOT EXISTS shift_id uuid;
ALTER TABLE payment_refunds ADD CONSTRAINT refunds_tenant_shift_fkey
  FOREIGN KEY (tenant_id,shift_id) REFERENCES cash_drawer_shifts(tenant_id,id);

ALTER TABLE cash_drawer_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_drawer_shifts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_drawer_shifts;
CREATE POLICY tenant_isolation ON cash_drawer_shifts FOR ALL TO copilot_app_api
  USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id());

ALTER TABLE cash_drawer_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_drawer_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cash_drawer_movements;
CREATE POLICY tenant_isolation ON cash_drawer_movements FOR ALL TO copilot_app_api
  USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id());

GRANT SELECT,INSERT,UPDATE ON cash_drawer_shifts TO copilot_app_api;
GRANT SELECT,INSERT ON cash_drawer_movements TO copilot_app_api;
GRANT SELECT,INSERT,UPDATE ON payments,payment_refunds TO copilot_app_api;

COMMIT;
