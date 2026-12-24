-- Copilot App initial PostgreSQL 17 schema.
-- Apply as copilot_app_owner. Runtime role: copilot_app_api.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tenants (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 160),
 slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,62}$'),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','closed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE subscriptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 plan text NOT NULL CHECK(plan IN ('starter','pro','enterprise')),
 status text NOT NULL CHECK(status IN ('trialing','active','past_due','canceled')),
 current_period_end timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (tenant_id)
);
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL,
 password_hash text NOT NULL,
 full_name text NOT NULL,
 platform_admin boolean NOT NULL DEFAULT false,
 disabled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_unique ON users(lower(email));
CREATE TABLE memberships (
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 user_id uuid NOT NULL REFERENCES users(id),
 role text NOT NULL CHECK(role IN ('restaurant_admin','manager','cashier','waiter')),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,user_id)
);
CREATE INDEX memberships_user_idx ON memberships(user_id);
CREATE TABLE menu_categories (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
 sort_order integer NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,name)
);
CREATE TABLE menu_items (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 category_id uuid,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 160),
 price_ks bigint NOT NULL CHECK(price_ks >= 0 AND price_ks <= 1000000000),
 is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY (tenant_id,category_id) REFERENCES menu_categories(tenant_id,id)
);
CREATE INDEX menu_items_category_idx ON menu_items(tenant_id,category_id);
CREATE TABLE dining_tables (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 label text NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 40),
 is_active boolean NOT NULL DEFAULT true,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,label)
);
CREATE TABLE orders (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 order_number bigint GENERATED ALWAYS AS IDENTITY,
 idempotency_key uuid NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id),
 dining_table_id uuid,
 order_type text NOT NULL CHECK(order_type IN ('dine_in','takeaway')),
 status text NOT NULL DEFAULT 'paid' CHECK(status IN ('paid','refunded','void')),
 subtotal_ks bigint NOT NULL CHECK(subtotal_ks >= 0),
 discount_ks bigint NOT NULL DEFAULT 0 CHECK(discount_ks >= 0),
 total_ks bigint NOT NULL CHECK(total_ks >= 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,idempotency_key),
 FOREIGN KEY(tenant_id,dining_table_id) REFERENCES dining_tables(tenant_id,id),
 CHECK(total_ks=subtotal_ks-discount_ks),
 CHECK((order_type='takeaway' AND dining_table_id IS NULL) OR order_type='dine_in')
);
CREATE INDEX orders_created_idx ON orders (tenant_id,created_at DESC);
CREATE TABLE order_items (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 order_id uuid NOT NULL,
 menu_item_id uuid NOT NULL,
 name_snapshot text NOT NULL,
 unit_price_ks bigint NOT NULL CHECK(unit_price_ks>=0),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 1000),
 line_total_ks bigint GENERATED ALWAYS AS (unit_price_ks * quantity) STORED,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id),
 FOREIGN KEY(tenant_id,menu_item_id) REFERENCES menu_items(tenant_id,id)
);
CREATE INDEX order_items_order_idx ON order_items(tenant_id,order_id);
CREATE TABLE payments (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 order_id uuid NOT NULL,
 method text NOT NULL CHECK(method IN ('cash')),
 amount_ks bigint NOT NULL CHECK(amount_ks>=0),
 received_ks bigint NOT NULL CHECK(received_ks>=amount_ks),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,order_id),
 FOREIGN KEY(tenant_id,order_id) REFERENCES orders(tenant_id,id)
);
CREATE TABLE audit_events (
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 actor_id uuid NOT NULL REFERENCES users(id),
 action text NOT NULL,
 entity_id uuid,
 details jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id)
);
CREATE INDEX audit_events_time_idx ON audit_events(tenant_id,created_at DESC);

CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid
$$;

DO $$ DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['menu_categories','menu_items','dining_tables','orders','order_items','payments','audit_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tbl);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO copilot_app_api USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())',tbl);
 END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO copilot_app_api;
GRANT EXECUTE ON FUNCTION app_tenant_id() TO copilot_app_api;
GRANT SELECT,INSERT,UPDATE ON tenants,subscriptions,users,memberships TO copilot_app_api;
GRANT SELECT,INSERT,UPDATE,DELETE ON menu_categories,menu_items,dining_tables,orders,order_items,payments,audit_events TO copilot_app_api;
GRANT USAGE,SELECT ON SEQUENCE orders_order_number_seq TO copilot_app_api;
