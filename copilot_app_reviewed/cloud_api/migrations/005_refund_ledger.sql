-- DineCloud Batch 3B: immutable refund ledger.
-- Refunds are separate entries; original payment rows are never overwritten.
BEGIN;

CREATE TABLE IF NOT EXISTS payment_refunds (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  amount_ks bigint NOT NULL CHECK (amount_ks > 0),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','confirmed','failed','void')),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 240),
  reference text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES users(id),
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,idempotency_key),
  FOREIGN KEY (tenant_id,order_id) REFERENCES orders(tenant_id,id),
  FOREIGN KEY (tenant_id,payment_id) REFERENCES payments(tenant_id,id)
);

CREATE INDEX IF NOT EXISTS payment_refunds_payment_status_idx
  ON payment_refunds(tenant_id,payment_id,status,created_at);
CREATE INDEX IF NOT EXISTS payment_refunds_order_status_idx
  ON payment_refunds(tenant_id,order_id,status,created_at DESC);

ALTER TABLE payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_refunds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON payment_refunds;
CREATE POLICY tenant_isolation ON payment_refunds FOR ALL TO copilot_app_api
  USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id());
GRANT SELECT,INSERT,UPDATE ON payment_refunds TO copilot_app_api;

COMMIT;
