-- PostgreSQL SaaS migration. Apply with schema owner to an existing DineCloud DB.
CREATE TABLE IF NOT EXISTS owner_change_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),target_tenant_id uuid NOT NULL REFERENCES tenants(id),
 proposed jsonb NOT NULL CHECK(jsonb_typeof(proposed)='object'),maker_user_id uuid NOT NULL REFERENCES users(id),
 checker_user_id uuid REFERENCES users(id),status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),resolved_at timestamptz,
 CHECK(checker_user_id IS NULL OR checker_user_id <> maker_user_id),
 CHECK((status='pending' AND checker_user_id IS NULL AND resolved_at IS NULL) OR (status<>'pending' AND checker_user_id IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS owner_change_requests_queue ON owner_change_requests(status,created_at);
CREATE TABLE IF NOT EXISTS owner_change_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,request_id uuid NOT NULL REFERENCES owner_change_requests(id),
 actor_user_id uuid NOT NULL REFERENCES users(id),event text NOT NULL CHECK(event IN ('proposed','approved','rejected')),
 at_time timestamptz NOT NULL DEFAULT now(),details jsonb NOT NULL DEFAULT '{}'::jsonb
);
-- IMPORTANT: grants must be adapted to the actual application role. This extension is not applied.
