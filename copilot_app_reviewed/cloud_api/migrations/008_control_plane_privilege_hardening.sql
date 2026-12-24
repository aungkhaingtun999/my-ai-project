-- P1 control-plane privilege hardening.
-- The hosted API uses two isolated DB identities:
--   copilot_app_api: tenant operations + read-only control-plane lookups
--   copilot_app_platform: dedicated owner-only connection pool for platform provisioning
-- Apply as copilot_app_owner (or the migration owner).
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'copilot_app_platform') THEN
    CREATE ROLE copilot_app_platform NOLOGIN INHERIT;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO copilot_app_platform;

REVOKE ALL PRIVILEGES ON TABLE public.tenants, public.subscriptions, public.users, public.memberships FROM copilot_app_api;
GRANT SELECT ON TABLE public.tenants, public.subscriptions, public.users, public.memberships TO copilot_app_api;

-- Dedicated platform role: no membership is granted to the ordinary runtime role.
GRANT SELECT, INSERT ON TABLE public.tenants TO copilot_app_platform;
GRANT UPDATE (status, updated_at) ON TABLE public.tenants TO copilot_app_platform;

GRANT SELECT, INSERT ON TABLE public.subscriptions TO copilot_app_platform;
GRANT UPDATE (plan, status, current_period_end) ON TABLE public.subscriptions TO copilot_app_platform;

GRANT SELECT ON TABLE public.users TO copilot_app_platform;
GRANT INSERT (email, password_hash, full_name) ON TABLE public.users TO copilot_app_platform;

GRANT SELECT, INSERT ON TABLE public.memberships TO copilot_app_platform;

-- Explicitly ensure the platform role cannot grant its own access onward.
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
  public.tenants, public.subscriptions, public.users, public.memberships
  FROM copilot_app_platform;

COMMIT;
