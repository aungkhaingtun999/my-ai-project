-- DineCloud Batch 3A: multi-tender payment ledger.
-- Additive and backward-compatible: legacy cash rows remain confirmed.
-- Apply to a disposable Neon branch first; never auto-run against production.
BEGIN;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_tenant_id_order_id_key;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check
  CHECK (method IN ('cash','kpay','wave_money','card','bank_transfer'));

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'confirmed',
  ADD COLUMN IF NOT EXISTS idempotency_key uuid,
  ADD COLUMN IF NOT EXISTS reference text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS confirmed_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE payments
SET status='confirmed', confirmed_at=COALESCE(confirmed_at,created_at)
WHERE status IS NULL OR status='confirmed';

ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending','confirmed','failed','void','refunded'));
ALTER TABLE payments ADD CONSTRAINT payments_amount_positive_check
  CHECK (amount_ks > 0);
ALTER TABLE payments ADD CONSTRAINT payments_received_check
  CHECK ((method='cash' AND received_ks >= amount_ks) OR
         (method<>'cash' AND received_ks = amount_ks));

CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_unique
  ON payments(tenant_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS payments_order_status_idx
  ON payments(tenant_id,order_id,status,created_at);
CREATE INDEX IF NOT EXISTS payments_tenant_created_idx
  ON payments(tenant_id,created_at DESC);

COMMIT;
