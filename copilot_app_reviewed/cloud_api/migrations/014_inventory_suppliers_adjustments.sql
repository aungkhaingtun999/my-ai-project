-- DineCloud Inventory Batch 2: suppliers and append-only stock adjustments.
-- Additive tenant-scoped changes; validate in disposable PostgreSQL before any shared DB use.
BEGIN;
CREATE TABLE inventory_suppliers (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 160),
 phone text, notes text, is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name)
);
ALTER TABLE inventory_batches ADD COLUMN supplier_id uuid;
ALTER TABLE inventory_batches ADD CONSTRAINT inventory_batches_supplier_fk
 FOREIGN KEY(tenant_id,supplier_id) REFERENCES inventory_suppliers(tenant_id,id);
DO $$
DECLARE constraint_row record;
BEGIN
 FOR constraint_row IN
  SELECT conname FROM pg_constraint
  WHERE conrelid='public.inventory_batches'::regclass
    AND contype='c'
    AND pg_get_constraintdef(oid) ILIKE '%remaining_quantity%'
    AND pg_get_constraintdef(oid) ILIKE '%received_quantity%'
 LOOP
  EXECUTE format('ALTER TABLE public.inventory_batches DROP CONSTRAINT %I',constraint_row.conname);
 END LOOP;
END $$;
ALTER TABLE inventory_batches ADD CONSTRAINT inventory_batches_remaining_nonnegative CHECK(remaining_quantity>=0);
ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_movement_type_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_movement_type_check
 CHECK(movement_type IN ('receipt','consumption','adjustment_in','adjustment_out','wastage'));
ALTER TABLE inventory_operations DROP CONSTRAINT inventory_operations_operation_type_check;
ALTER TABLE inventory_operations ADD CONSTRAINT inventory_operations_operation_type_check
 CHECK(operation_type IN ('receipt','recipe.consume','stock.adjust'));
ALTER TABLE inventory_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON inventory_suppliers FOR ALL TO copilot_app_api
 USING(tenant_id=app_tenant_id()) WITH CHECK(tenant_id=app_tenant_id());
GRANT SELECT,INSERT,UPDATE ON inventory_suppliers TO copilot_app_api;
COMMIT;
