-- DineCloud Batch 3D: split-bill allocation ledger.
-- Original order_items remain canonical; bill rows allocate their quantities.
BEGIN;

CREATE TABLE IF NOT EXISTS order_bills (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  order_id uuid NOT NULL,
  bill_number integer NOT NULL CHECK (bill_number BETWEEN 1 AND 100),
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  subtotal_ks bigint NOT NULL CHECK (subtotal_ks >= 0),
  discount_ks bigint NOT NULL DEFAULT 0 CHECK (discount_ks >= 0),
  total_ks bigint NOT NULL CHECK (total_ks >= 0),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,order_id,bill_number),
  UNIQUE (tenant_id,id,order_id),
  FOREIGN KEY (tenant_id,order_id) REFERENCES orders(tenant_id,id),
  CHECK (total_ks = subtotal_ks - discount_ks),
  CHECK (discount_ks <= subtotal_ks)
);

CREATE TABLE IF NOT EXISTS order_bill_items (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  unit_price_ks bigint NOT NULL CHECK (unit_price_ks >= 0),
  subtotal_ks bigint NOT NULL CHECK (subtotal_ks >= 0),
  discount_ks bigint NOT NULL DEFAULT 0 CHECK (discount_ks >= 0),
  total_ks bigint NOT NULL CHECK (total_ks >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,bill_id,order_item_id),
  FOREIGN KEY (tenant_id,bill_id,order_id)
    REFERENCES order_bills(tenant_id,id,order_id),
  FOREIGN KEY (tenant_id,order_item_id)
    REFERENCES order_items(tenant_id,id),
  FOREIGN KEY (tenant_id,order_id)
    REFERENCES orders(tenant_id,id),
  CHECK (subtotal_ks = quantity * unit_price_ks),
  CHECK (total_ks = subtotal_ks - discount_ks),
  CHECK (discount_ks <= subtotal_ks)
);

CREATE INDEX IF NOT EXISTS order_bills_order_idx
  ON order_bills(tenant_id,order_id,bill_number);
CREATE INDEX IF NOT EXISTS order_bill_items_order_item_idx
  ON order_bill_items(tenant_id,order_id,order_item_id);

ALTER TABLE payments ADD COLUMN IF NOT EXISTS bill_id uuid;
ALTER TABLE payments
  ADD CONSTRAINT payments_tenant_bill_order_fkey
  FOREIGN KEY (tenant_id,bill_id,order_id)
  REFERENCES order_bills(tenant_id,id,order_id);
CREATE UNIQUE INDEX IF NOT EXISTS payments_tenant_id_bill_order_unique
  ON payments(tenant_id,id,bill_id,order_id);

ALTER TABLE payment_refunds ADD COLUMN IF NOT EXISTS bill_id uuid;
ALTER TABLE payment_refunds
  ADD CONSTRAINT refunds_tenant_bill_order_fkey
  FOREIGN KEY (tenant_id,bill_id,order_id)
  REFERENCES order_bills(tenant_id,id,order_id);
ALTER TABLE payment_refunds
  ADD CONSTRAINT refunds_tenant_payment_bill_order_fkey
  FOREIGN KEY (tenant_id,payment_id,bill_id,order_id)
  REFERENCES payments(tenant_id,id,bill_id,order_id);

ALTER TABLE order_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_bills FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON order_bills;
CREATE POLICY tenant_isolation ON order_bills FOR ALL TO copilot_app_api
  USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id());
GRANT SELECT,INSERT,UPDATE ON order_bills TO copilot_app_api;

ALTER TABLE order_bill_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_bill_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON order_bill_items;
CREATE POLICY tenant_isolation ON order_bill_items FOR ALL TO copilot_app_api
  USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id());
GRANT SELECT,INSERT,UPDATE ON order_bill_items TO copilot_app_api;

COMMIT;
