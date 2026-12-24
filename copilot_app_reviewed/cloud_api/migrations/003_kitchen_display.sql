-- DineCloud Batch 2: Kitchen Display System and ticket lifecycle.
-- Additive schema only; run against a disposable database before production rollout.
BEGIN;
CREATE TABLE IF NOT EXISTS kitchen_stations (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 sort_order integer NOT NULL DEFAULT 0,
 is_active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,name)
);
CREATE TABLE IF NOT EXISTS kitchen_tickets (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 order_id uuid NOT NULL,
 ticket_number bigint GENERATED ALWAYS AS IDENTITY,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','preparing','ready','served','cancelled')),
 sent_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 ready_at timestamptz,
 served_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS kitchen_tickets_board_idx ON kitchen_tickets(tenant_id,status,sent_at);
CREATE TABLE IF NOT EXISTS kitchen_ticket_items (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 ticket_id uuid NOT NULL,
 order_item_id uuid NOT NULL,
 station_id uuid,
 item_name text NOT NULL,
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 1000),
 notes text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','preparing','ready','served','cancelled')),
 queued_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 ready_at timestamptz,
 served_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,order_item_id),
 FOREIGN KEY(tenant_id,ticket_id) REFERENCES kitchen_tickets(tenant_id,id),
 FOREIGN KEY(tenant_id,order_item_id) REFERENCES order_items(tenant_id,id),
 FOREIGN KEY(tenant_id,station_id) REFERENCES kitchen_stations(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS kitchen_ticket_items_board_idx ON kitchen_ticket_items(tenant_id,status,queued_at);
DO $$ DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['kitchen_stations','kitchen_tickets','kitchen_ticket_items'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I',tbl);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO copilot_app_api USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())',tbl);
 END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE,DELETE ON kitchen_stations,kitchen_tickets,kitchen_ticket_items TO copilot_app_api;
GRANT USAGE,SELECT ON SEQUENCE kitchen_tickets_ticket_number_seq TO copilot_app_api;
COMMIT;
