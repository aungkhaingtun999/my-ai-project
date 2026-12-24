-- Global identity access hardening.
-- Runtime API loses direct SELECT on users and memberships. Narrow SECURITY DEFINER
-- functions expose only the identity fields required by each application flow.
-- Apply as copilot_app_owner after migration 010.
BEGIN;

CREATE OR REPLACE FUNCTION public.dinecloud_auth_lookup(p_email text)
RETURNS TABLE (
  id uuid, email text, full_name text, password_hash text,
  platform_admin boolean, disabled boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.email, u.full_name, u.password_hash, u.platform_admin, u.disabled
  FROM public.users u
  WHERE lower(u.email) = lower(trim(p_email))
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_actor_profile(p_user_id uuid)
RETURNS TABLE (id uuid, email text, full_name text, platform_admin boolean, disabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.email, u.full_name, u.platform_admin, u.disabled
  FROM public.users u
  WHERE u.id = p_user_id
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_auth_memberships(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT m.tenant_id, m.role
  FROM public.memberships m
  WHERE m.user_id = p_user_id AND m.active = true
  ORDER BY m.created_at, m.tenant_id
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_tenant_access(p_tenant_id uuid, p_actor_id uuid)
RETURNS TABLE (role text, status text, subscription_status text, current_period_end timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT m.role, t.status, s.status, s.current_period_end
  FROM public.memberships m
  JOIN public.users u ON u.id = m.user_id
  JOIN public.tenants t ON t.id = m.tenant_id
  JOIN public.subscriptions s ON s.tenant_id = t.id
  WHERE m.tenant_id = p_tenant_id
    AND m.user_id = p_actor_id
    AND m.active = true
    AND u.disabled = false
    AND u.platform_admin = false
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_tenant_staff_list()
RETURNS TABLE (id uuid, email text, full_name text, role text, active boolean, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT c.tenant_id INTO v_tenant FROM public.app_context_claims() c;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Verified tenant context is required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT u.id, u.email, u.full_name, m.role, m.active, m.created_at
  FROM public.memberships m
  JOIN public.users u ON u.id = m.user_id
  WHERE m.tenant_id = v_tenant
    AND m.role IN ('manager','cashier','waiter')
  ORDER BY m.active DESC, m.created_at, u.email;
END;
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_active_waiter(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT c.tenant_id INTO v_tenant FROM public.app_context_claims() c;
  IF v_tenant IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.memberships m
    JOIN public.users u ON u.id=m.user_id
    WHERE m.tenant_id=v_tenant AND m.user_id=p_user_id
      AND m.active=true AND m.role='waiter'
      AND u.disabled=false AND u.platform_admin=false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_tenant_user_name(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_tenant uuid; v_name text;
BEGIN
  SELECT c.tenant_id INTO v_tenant FROM public.app_context_claims() c;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Verified tenant context is required' USING ERRCODE = '42501';
  END IF;
  SELECT u.full_name INTO v_name
  FROM public.users u
  JOIN public.memberships m ON m.user_id=u.id
  WHERE m.tenant_id=v_tenant AND m.user_id=p_user_id
  LIMIT 1;
  RETURN v_name;
END;
$$;

-- No application code may query global identity tables directly, including password hashes.
REVOKE SELECT ON TABLE public.users, public.memberships FROM copilot_app_api;

REVOKE ALL ON FUNCTION public.dinecloud_auth_lookup(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_actor_profile(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_auth_memberships(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_tenant_access(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_tenant_staff_list() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_active_waiter(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_tenant_user_name(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.dinecloud_auth_lookup(text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_actor_profile(uuid) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_auth_memberships(uuid) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_tenant_access(uuid,uuid) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_tenant_staff_list() TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_active_waiter(uuid) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_tenant_user_name(uuid) TO copilot_app_api;

COMMIT;
