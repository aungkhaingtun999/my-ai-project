-- Staff provisioning and immutable audit hardening.
-- Apply as copilot_app_owner. Runtime API receives EXECUTE only; it never receives
-- direct INSERT/UPDATE privileges on users or memberships.
BEGIN;

REVOKE UPDATE, DELETE ON TABLE public.audit_events FROM copilot_app_api;

-- SECURITY DEFINER routines below run as the migration/table owner. FORCE RLS is
-- retained; this scoped INSERT policy lets the trusted owner routine append an
-- audit row while still requiring the transaction tenant context.
DROP POLICY IF EXISTS audit_events_staff_owner_insert ON public.audit_events;
CREATE POLICY audit_events_staff_owner_insert
  ON public.audit_events FOR INSERT TO PUBLIC
  WITH CHECK (tenant_id = app_tenant_id());

CREATE OR REPLACE FUNCTION public.dinecloud_staff_actor_is_owner()
RETURNS TABLE (tenant_id uuid, actor_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tenant uuid;
  v_actor uuid;
BEGIN
  v_tenant := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_actor := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  IF v_tenant IS NULL OR v_actor IS NULL THEN
    RAISE EXCEPTION 'Tenant and actor context are required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.tenant_id = v_tenant
      AND m.user_id = v_actor
      AND m.active = true
      AND m.role = 'restaurant_admin'
      AND u.disabled = false
      AND u.platform_admin = false
  ) THEN
    RAISE EXCEPTION 'Active tenant owner membership required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT v_tenant, v_actor;
END;
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_create_staff(
  p_email text,
  p_password_hash text,
  p_full_name text,
  p_role text
)
RETURNS TABLE (id uuid, email text, full_name text, role text, active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tenant uuid;
  v_actor uuid;
  v_user_id uuid;
BEGIN
  SELECT x.tenant_id, x.actor_id INTO v_tenant, v_actor
  FROM public.dinecloud_staff_actor_is_owner() x;
  IF p_role NOT IN ('manager', 'cashier', 'waiter') THEN
    RAISE EXCEPTION 'Role is not assignable by a tenant owner' USING ERRCODE = '22023';
  END IF;
  IF p_email IS NULL OR length(trim(p_email)) NOT BETWEEN 3 AND 254
     OR p_password_hash IS NULL OR length(p_password_hash) < 20
     OR p_full_name IS NULL OR length(trim(p_full_name)) NOT BETWEEN 2 AND 160 THEN
    RAISE EXCEPTION 'Invalid staff account fields' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.users(email, password_hash, full_name, platform_admin, disabled)
  VALUES (lower(trim(p_email)), p_password_hash, trim(p_full_name), false, false)
  RETURNING users.id INTO v_user_id;
  INSERT INTO public.memberships(tenant_id, user_id, role, active)
  VALUES (v_tenant, v_user_id, p_role, true);
  INSERT INTO public.audit_events(tenant_id, actor_id, action, entity_id, details)
  VALUES (v_tenant, v_actor, 'staff.created', v_user_id,
          jsonb_build_object('email', lower(trim(p_email)), 'role', p_role));
  RETURN QUERY SELECT u.id, u.email, u.full_name, m.role, m.active
  FROM public.users u JOIN public.memberships m ON m.user_id = u.id
  WHERE u.id = v_user_id AND m.tenant_id = v_tenant;
END;
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_assign_staff_role(p_user_id uuid, p_role text)
RETURNS TABLE (id uuid, email text, full_name text, role text, active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tenant uuid;
  v_actor uuid;
BEGIN
  SELECT x.tenant_id, x.actor_id INTO v_tenant, v_actor
  FROM public.dinecloud_staff_actor_is_owner() x;
  IF p_role NOT IN ('manager', 'cashier', 'waiter') THEN
    RAISE EXCEPTION 'Role is not assignable by a tenant owner' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  UPDATE public.memberships m
     SET role = p_role
    FROM public.users u
   WHERE m.tenant_id = v_tenant
     AND m.user_id = p_user_id
     AND m.active = true
     AND m.role IN ('manager', 'cashier', 'waiter')
     AND u.id = m.user_id
     AND u.disabled = false
     AND u.platform_admin = false
  RETURNING u.id, u.email, u.full_name, m.role, m.active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active staff member not found in this tenant' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.audit_events(tenant_id, actor_id, action, entity_id, details)
  VALUES (v_tenant, v_actor, 'staff.role_changed', p_user_id,
          jsonb_build_object('role', p_role));
END;
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_deactivate_staff(p_user_id uuid)
RETURNS TABLE (id uuid, email text, full_name text, role text, active boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tenant uuid;
  v_actor uuid;
BEGIN
  SELECT x.tenant_id, x.actor_id INTO v_tenant, v_actor
  FROM public.dinecloud_staff_actor_is_owner() x;
  IF p_user_id = v_actor THEN
    RAISE EXCEPTION 'Tenant owner cannot deactivate their own account' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  UPDATE public.memberships m
     SET active = false
    FROM public.users u
   WHERE m.tenant_id = v_tenant
     AND m.user_id = p_user_id
     AND m.active = true
     AND m.role IN ('manager', 'cashier', 'waiter')
     AND u.id = m.user_id
     AND u.disabled = false
     AND u.platform_admin = false
  RETURNING u.id, u.email, u.full_name, m.role, m.active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active staff member not found in this tenant' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.audit_events(tenant_id, actor_id, action, entity_id, details)
  VALUES (v_tenant, v_actor, 'staff.deactivated', p_user_id, '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.dinecloud_staff_actor_is_owner() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_create_staff(text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_assign_staff_role(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_deactivate_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dinecloud_staff_actor_is_owner() TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_create_staff(text,text,text,text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_assign_staff_role(uuid,text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_deactivate_staff(uuid) TO copilot_app_api;

COMMIT;
