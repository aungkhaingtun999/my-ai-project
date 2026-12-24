-- DineCloud Inventory Batch 3: purchase orders and ingredient cost visibility.
BEGIN;
CREATE TABLE inventory_purchase_orders (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, supplier_id uuid NOT NULL,
 order_number text NOT NULL CHECK(length(trim(order_number)) BETWEEN 1 AND 80),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','ordered','partially_received','received','cancelled')),
 notes text NOT NULL DEFAULT '', created_by uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,order_number),
 FOREIGN KEY(tenant_id,supplier_id) REFERENCES inventory_suppliers(tenant_id,id)
);
CREATE TABLE inventory_purchase_order_lines (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, purchase_order_id uuid NOT NULL,
 ingredient_id uuid NOT NULL, ordered_quantity numeric(14,3) NOT NULL CHECK(ordered_quantity>0),
 received_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK(received_quantity>=0 AND received_quantity<=ordered_quantity),
 unit_cost_ks bigint NOT NULL DEFAULT 0 CHECK(unit_cost_ks>=0),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,purchase_order_id) REFERENCES inventory_purchase_orders(tenant_id,id),
 FOREIGN KEY(tenant_id,ingredient_id) REFERENCES inventory_ingredients(tenant_id,id)
);
ALTER TABLE inventory_operations DROP CONSTRAINT inventory_operations_operation_type_check;
ALTER TABLE inventory_operations ADD CONSTRAINT inventory_operations_operation_type_check CHECK(operation_type IN ('receipt','recipe.consume','stock.adjust','purchase.receive'));
CREATE INDEX inventory_purchase_orders_status_idx ON inventory_purchase_orders(tenant_id,status,created_at DESC);
ALTER TABLE inventory_purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_purchase_orders FOR ALL TO copilot_app_api USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
ALTER TABLE inventory_purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_purchase_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_purchase_order_lines FOR ALL TO copilot_app_api USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
GRANT SELECT,INSERT,UPDATE ON inventory_purchase_orders,inventory_purchase_order_lines TO copilot_app_api;
COMMIT;
