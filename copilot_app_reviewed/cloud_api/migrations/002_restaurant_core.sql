-- DineCloud Batch 1: restaurant floor and open-order lifecycle.
-- Additive only. Apply manually to a reviewed non-production branch/database first.
BEGIN;

CREATE TABLE IF NOT EXISTS floor_areas (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  sort_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,name)
);

ALTER TABLE dining_tables
  ADD COLUMN IF NOT EXISTS area_id uuid,
  ADD COLUMN IF NOT EXISTS capacity integer NOT NULL DEFAULT 4 CHECK (capacity BETWEEN 1 AND 100),
  ADD COLUMN IF NOT EXISTS pos_x numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pos_y numeric(7,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS table_status text NOT NULL DEFAULT 'free';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dining_tables_area_fk') THEN
    ALTER TABLE dining_tables ADD CONSTRAINT dining_tables_area_fk
      FOREIGN KEY (tenant_id,area_id) REFERENCES floor_areas(tenant_id,id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='dining_tables_status_check') THEN
    ALTER TABLE dining_tables ADD CONSTRAINT dining_tables_status_check
      CHECK (table_status IN ('free','occupied','reserved','cleaning'));
  END IF;
END $$;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('open','held','paid','refunded','void'));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS waiter_id uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS opened_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS closed_at timestamptz;

CREATE INDEX IF NOT EXISTS orders_open_lookup_idx
  ON orders(tenant_id,status,created_at DESC) WHERE status IN ('open','held');
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_active_per_table_idx
  ON orders(tenant_id,dining_table_id)
  WHERE dining_table_id IS NOT NULL AND status IN ('open','held');

ALTER TABLE floor_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE floor_areas FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON floor_areas;
CREATE POLICY tenant_isolation ON floor_areas FOR ALL TO copilot_app_api
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

GRANT SELECT,INSERT,UPDATE,DELETE ON floor_areas TO copilot_app_api;
GRANT SELECT,INSERT,UPDATE,DELETE ON dining_tables,orders,order_items TO copilot_app_api;

COMMIT;
