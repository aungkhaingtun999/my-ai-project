-- P1 control-plane privilege hardening.
-- Apply as copilot_app_owner; runtime keeps read-only access to global identity/control-plane tables.
BEGIN;

REVOKE ALL PRIVILEGES ON TABLE public.tenants, public.subscriptions, public.users, public.memberships FROM copilot_app_api;
GRANT SELECT ON TABLE public.tenants, public.subscriptions, public.users, public.memberships TO copilot_app_api;

CREATE OR REPLACE FUNCTION public.platform_create_tenant(
  p_actor_id uuid,
  p_name text,
  p_slug text,
  p_plan text,
  p_period_end timestamptz,
  p_admin_email text,
  p_admin_password_hash text,
  p_admin_name text
)
RETURNS TABLE(id uuid, name text, slug text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tenant_id uuid;
  v_user_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE users.id = p_actor_id AND users.platform_admin = true AND users.disabled = false
  ) THEN
    RAISE EXCEPTION 'Platform owner authorization required' USING ERRCODE = '42501';
  END IF;
  IF p_period_end IS NULL OR p_period_end <= clock_timestamp() THEN
    RAISE EXCEPTION 'Subscription period must end in the future' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tenants(name, slug)
  VALUES (p_name, p_slug)
  RETURNING tenants.id INTO v_tenant_id;

  INSERT INTO public.subscriptions(tenant_id, plan, status, current_period_end)
  VALUES (v_tenant_id, p_plan, 'active', p_period_end);

  INSERT INTO public.users(email, password_hash, full_name)
  VALUES (lower(p_admin_email), p_admin_password_hash, p_admin_name)
  ON CONFLICT DO NOTHING
  RETURNING users.id INTO v_user_id;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Admin email already exists' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.memberships(tenant_id, user_id, role)
  VALUES (v_tenant_id, v_user_id, 'restaurant_admin');

  RETURN QUERY
    SELECT t.id, t.name, t.slug, t.status
    FROM public.tenants AS t WHERE t.id = v_tenant_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.platform_update_tenant(
  p_actor_id uuid,
  p_tenant_id uuid,
  p_tenant_status text DEFAULT NULL,
  p_plan text DEFAULT NULL,
  p_subscription_status text DEFAULT NULL,
  p_period_end timestamptz DEFAULT NULL
)
RETURNS TABLE(id uuid, status text, plan text, subscription_status text, current_period_end timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE users.id = p_actor_id AND users.platform_admin = true AND users.disabled = false
  ) THEN
    RAISE EXCEPTION 'Platform owner authorization required' USING ERRCODE = '42501';
  END IF;
  IF p_tenant_status IS NULL AND p_plan IS NULL
     AND p_subscription_status IS NULL AND p_period_end IS NULL THEN
    RAISE EXCEPTION 'At least one tenant or subscription field is required' USING ERRCODE = '22023';
  END IF;
  IF p_period_end IS NOT NULL AND p_period_end <= clock_timestamp() THEN
    RAISE EXCEPTION 'Subscription period must end in the future' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE tenants.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Tenant not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_tenant_status IS NOT NULL THEN
    UPDATE public.tenants AS t
    SET status = p_tenant_status, updated_at = now()
    WHERE t.id = p_tenant_id;
  END IF;
  IF p_plan IS NOT NULL OR p_subscription_status IS NOT NULL OR p_period_end IS NOT NULL THEN
    UPDATE public.subscriptions AS s
    SET plan = COALESCE(p_plan, s.plan),
        status = COALESCE(p_subscription_status, s.status),
        current_period_end = COALESCE(p_period_end, s.current_period_end)
    WHERE s.tenant_id = p_tenant_id;
  END IF;

  RETURN QUERY
    SELECT t.id, t.status, s.plan, s.status, s.current_period_end
    FROM public.tenants AS t
    JOIN public.subscriptions AS s ON s.tenant_id = t.id
    WHERE t.id = p_tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION public.platform_create_tenant(uuid,text,text,text,timestamptz,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_update_tenant(uuid,uuid,text,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_create_tenant(uuid,text,text,text,timestamptz,text,text,text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.platform_update_tenant(uuid,uuid,text,text,text,timestamptz) TO copilot_app_api;

COMMIT;
