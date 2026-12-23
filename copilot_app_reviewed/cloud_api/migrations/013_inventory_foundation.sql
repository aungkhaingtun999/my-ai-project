-- DineCloud Inventory Batch 1: ingredients, recipes, received lots and FEFO consumption.
-- Additive tenant-scoped schema. Apply only through disposable PostgreSQL 17 CI/Neon first.
BEGIN;
CREATE TABLE inventory_ingredients (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 160),
 base_unit text NOT NULL CHECK(base_unit IN ('g','kg','ml','l','pcs')),
 is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,name)
);
CREATE TABLE inventory_recipes (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, menu_item_id uuid NOT NULL,
 yield_quantity numeric(14,3) NOT NULL DEFAULT 1 CHECK(yield_quantity>0),
 is_active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,menu_item_id),
 FOREIGN KEY(tenant_id,menu_item_id) REFERENCES menu_items(tenant_id,id)
);
CREATE TABLE inventory_recipe_lines (
 tenant_id uuid NOT NULL, recipe_id uuid NOT NULL, ingredient_id uuid NOT NULL,
 quantity_per_yield numeric(14,3) NOT NULL CHECK(quantity_per_yield>0),
 PRIMARY KEY(tenant_id,recipe_id,ingredient_id),
 FOREIGN KEY(tenant_id,recipe_id) REFERENCES inventory_recipes(tenant_id,id),
 FOREIGN KEY(tenant_id,ingredient_id) REFERENCES inventory_ingredients(tenant_id,id)
);
CREATE TABLE inventory_batches (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, ingredient_id uuid NOT NULL,
 batch_code text NOT NULL CHECK(length(trim(batch_code)) BETWEEN 1 AND 100), expiry_date date,
 received_quantity numeric(14,3) NOT NULL CHECK(received_quantity>0),
 remaining_quantity numeric(14,3) NOT NULL CHECK(remaining_quantity>=0 AND remaining_quantity<=received_quantity),
 unit_cost_ks bigint NOT NULL DEFAULT 0 CHECK(unit_cost_ks>=0),
 received_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL REFERENCES users(id),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,ingredient_id,batch_code),
 FOREIGN KEY(tenant_id,ingredient_id) REFERENCES inventory_ingredients(tenant_id,id)
);
CREATE INDEX inventory_batches_fefo_idx ON inventory_batches(tenant_id,ingredient_id,expiry_date,received_at,id) WHERE remaining_quantity>0;
CREATE TABLE inventory_operations (
 tenant_id uuid NOT NULL, idempotency_key uuid NOT NULL,
 operation_type text NOT NULL CHECK(operation_type IN ('receipt','recipe.consume')),
 request_hash text NOT NULL, response_json jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,idempotency_key)
);
CREATE TABLE inventory_movements (
 id uuid NOT NULL DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, ingredient_id uuid NOT NULL,
 batch_id uuid NOT NULL, movement_type text NOT NULL CHECK(movement_type IN ('receipt','consumption')),
 quantity_delta numeric(14,3) NOT NULL CHECK(quantity_delta<>0), reference_id uuid,
 idempotency_key uuid NOT NULL, actor_id uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,ingredient_id) REFERENCES inventory_ingredients(tenant_id,id),
 FOREIGN KEY(tenant_id,batch_id) REFERENCES inventory_batches(tenant_id,id)
);
CREATE INDEX inventory_movements_history_idx ON inventory_movements(tenant_id,ingredient_id,created_at DESC,id);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['inventory_ingredients','inventory_recipes','inventory_recipe_lines','inventory_batches','inventory_operations','inventory_movements'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON public.%I FOR ALL TO copilot_app_api USING (tenant_id=app_tenant_id()) WITH CHECK (tenant_id=app_tenant_id())',t);
 END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE ON inventory_ingredients,inventory_recipes,inventory_recipe_lines,inventory_batches TO copilot_app_api;
GRANT SELECT,INSERT ON inventory_operations,inventory_movements TO copilot_app_api;
REVOKE UPDATE,DELETE ON inventory_movements,inventory_operations FROM copilot_app_api;
COMMIT;
