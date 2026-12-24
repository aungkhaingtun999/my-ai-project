-- Signed tenant context: Runtime cannot forge RLS tenant/actor identity by setting GUCs.
-- Apply as copilot_app_owner after migration 009.
BEGIN;

CREATE TABLE IF NOT EXISTS public.app_context_secret (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  secret bytea NOT NULL CHECK (octet_length(secret) >= 32),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE public.app_context_secret FROM PUBLIC, copilot_app_api, copilot_app_platform;

CREATE OR REPLACE FUNCTION public.app_configure_context_secret(p_secret text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_secret bytea;
BEGIN
  IF NOT pg_has_role(session_user, 'copilot_app_platform', 'member') THEN
    RAISE EXCEPTION 'Platform database role required' USING ERRCODE = '42501';
  END IF;
  IF p_secret IS NULL OR octet_length(convert_to(p_secret, 'UTF8')) < 32 THEN
    RAISE EXCEPTION 'Context secret must contain at least 32 bytes' USING ERRCODE = '22023';
  END IF;
  v_secret := convert_to(p_secret, 'UTF8');
  INSERT INTO public.app_context_secret(singleton, secret)
  VALUES (true, v_secret)
  ON CONFLICT (singleton) DO NOTHING;
  SELECT secret INTO v_secret FROM public.app_context_secret WHERE singleton = true;
  RETURN v_secret = convert_to(p_secret, 'UTF8');
END;
$$;

CREATE OR REPLACE FUNCTION public.app_context_claims()
RETURNS TABLE (tenant_id uuid, actor_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_token text;
  v_tenant_text text;
  v_actor_text text;
  v_exp_text text;
  v_signature text;
  v_payload text;
  v_secret bytea;
  v_tenant uuid;
  v_actor uuid;
  v_exp bigint;
BEGIN
  v_token := current_setting('app.context_token', true);
  IF v_token IS NULL OR length(v_token) > 256 THEN
    RETURN;
  END IF;
  IF v_token !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.][0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.][0-9]{10}[.][0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  v_tenant_text := split_part(v_token, '.', 1);
  v_actor_text := split_part(v_token, '.', 2);
  v_exp_text := split_part(v_token, '.', 3);
  v_signature := split_part(v_token, '.', 4);
  v_payload := v_tenant_text || '.' || v_actor_text || '.' || v_exp_text;
  v_tenant := v_tenant_text::uuid;
  v_actor := v_actor_text::uuid;
  v_exp := v_exp_text::bigint;

  IF v_exp <= floor(extract(epoch FROM clock_timestamp()))::bigint
     OR v_exp > floor(extract(epoch FROM clock_timestamp()))::bigint + 120 THEN
    RETURN;
  END IF;
  SELECT secret INTO v_secret FROM public.app_context_secret WHERE singleton = true;
  IF v_secret IS NULL
     OR public.hmac(convert_to(v_payload, 'UTF8'), v_secret, 'sha256') <> decode(v_signature, 'hex') THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.tenants t ON t.id = m.tenant_id
    JOIN public.subscriptions s ON s.tenant_id = t.id
    WHERE m.tenant_id = v_tenant
      AND m.user_id = v_actor
      AND m.active = true
      AND u.disabled = false
      AND u.platform_admin = false
      AND t.status = 'active'
      AND s.status IN ('active', 'trialing')
      AND s.current_period_end > now()
  ) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_tenant, v_actor;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT c.tenant_id FROM public.app_context_claims() c LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.app_actor_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT c.actor_id FROM public.app_context_claims() c LIMIT 1
$$;

-- Staff provisioning must consume the same verified claims, never caller-set legacy GUCs.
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
  SELECT c.tenant_id, c.actor_id INTO v_tenant, v_actor
  FROM public.app_context_claims() c;
  IF v_tenant IS NULL OR v_actor IS NULL THEN
    RAISE EXCEPTION 'Verified tenant context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.tenant_id = v_tenant
      AND m.user_id = v_actor
      AND m.active = true
      AND m.role = 'restaurant_admin'
  ) THEN
    RAISE EXCEPTION 'Active tenant owner membership required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT v_tenant, v_actor;
END;
$$;

REVOKE ALL ON FUNCTION public.app_configure_context_secret(text) FROM PUBLIC, copilot_app_api;
REVOKE ALL ON FUNCTION public.app_context_claims() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_tenant_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_actor_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_staff_actor_is_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_configure_context_secret(text) TO copilot_app_platform;
GRANT EXECUTE ON FUNCTION public.app_context_claims() TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.app_tenant_id() TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.app_actor_id() TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_staff_actor_is_owner() TO copilot_app_api;

COMMIT;
