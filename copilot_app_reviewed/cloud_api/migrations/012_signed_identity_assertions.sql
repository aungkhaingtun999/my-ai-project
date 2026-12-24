-- Bind global identity lookups to short-lived HMAC assertions issued only after API authentication.
-- Apply as copilot_app_owner after migration 011.
BEGIN;

CREATE OR REPLACE FUNCTION public.dinecloud_identity_assertion_actor(p_token text)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_text text;
  v_exp_text text;
  v_signature text;
  v_payload text;
  v_secret bytea;
  v_exp bigint;
BEGIN
  IF p_token IS NULL OR length(p_token) > 180
     OR p_token !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.][0-9]{10}[.][0-9a-f]{64}$' THEN
    RETURN NULL;
  END IF;
  v_actor_text := split_part(p_token,'.',1);
  v_exp_text := split_part(p_token,'.',2);
  v_signature := split_part(p_token,'.',3);
  v_payload := v_actor_text || '.' || v_exp_text;
  v_exp := v_exp_text::bigint;
  IF v_exp <= floor(extract(epoch FROM clock_timestamp()))::bigint
     OR v_exp > floor(extract(epoch FROM clock_timestamp()))::bigint + 90 THEN
    RETURN NULL;
  END IF;
  SELECT secret INTO v_secret FROM public.app_context_secret WHERE singleton=true;
  IF v_secret IS NULL
     OR public.hmac(convert_to(v_payload,'UTF8'),v_secret,'sha256') <> decode(v_signature,'hex') THEN
    RETURN NULL;
  END IF;
  RETURN v_actor_text::uuid;
END;
$$;

DROP FUNCTION public.dinecloud_actor_profile(uuid);
DROP FUNCTION public.dinecloud_auth_memberships(uuid);
DROP FUNCTION public.dinecloud_tenant_access(uuid,uuid);

CREATE FUNCTION public.dinecloud_actor_profile(p_assertion text)
RETURNS TABLE (id uuid, email text, full_name text, platform_admin boolean, disabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id,u.email,u.full_name,u.platform_admin,u.disabled
  FROM public.users u
  WHERE u.id = public.dinecloud_identity_assertion_actor(p_assertion)
  LIMIT 1
$$;

CREATE FUNCTION public.dinecloud_auth_memberships(p_assertion text)
RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT m.tenant_id,m.role
  FROM public.memberships m
  WHERE m.user_id = public.dinecloud_identity_assertion_actor(p_assertion)
    AND m.active=true
  ORDER BY m.created_at,m.tenant_id
$$;

CREATE FUNCTION public.dinecloud_tenant_access(p_tenant_id uuid,p_actor_id uuid,p_context_token text)
RETURNS TABLE (role text,status text,subscription_status text,current_period_end timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE v_claims record;
BEGIN
  PERFORM set_config('app.context_token',p_context_token,true);
  SELECT * INTO v_claims FROM public.app_context_claims();
  IF v_claims.tenant_id IS NULL OR v_claims.actor_id IS NULL
     OR v_claims.tenant_id <> p_tenant_id OR v_claims.actor_id <> p_actor_id THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT m.role,t.status,s.status,s.current_period_end
  FROM public.memberships m
  JOIN public.users u ON u.id=m.user_id
  JOIN public.tenants t ON t.id=m.tenant_id
  JOIN public.subscriptions s ON s.tenant_id=t.id
  WHERE m.tenant_id=p_tenant_id AND m.user_id=p_actor_id
    AND m.active=true AND u.disabled=false AND u.platform_admin=false
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.dinecloud_identity_assertion_actor(p_token text)
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_text text;
  v_exp_text text;
  v_signature text;
  v_payload text;
  v_secret bytea;
  v_exp bigint;
BEGIN
  IF p_token IS NULL OR length(p_token) > 180
     OR p_token !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.][0-9]{10}[.][0-9a-f]{64}$' THEN
    RETURN NULL;
  END IF;
  v_actor_text := split_part(p_token,'.',1);
  v_exp_text := split_part(p_token,'.',2);
  v_signature := split_part(p_token,'.',3);
  v_payload := v_actor_text || '.' || v_exp_text;
  v_exp := v_exp_text::bigint;
  IF v_exp <= floor(extract(epoch FROM clock_timestamp()))::bigint
     OR v_exp > floor(extract(epoch FROM clock_timestamp()))::bigint + 90 THEN RETURN NULL; END IF;
  SELECT secret INTO v_secret FROM public.app_context_secret WHERE singleton=true;
  IF v_secret IS NULL OR public.hmac(convert_to(v_payload,'UTF8'),v_secret,'sha256') <> decode(v_signature,'hex') THEN RETURN NULL; END IF;
  RETURN v_actor_text::uuid;
END;
$$;

REVOKE ALL ON FUNCTION public.dinecloud_identity_assertion_actor(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_actor_profile(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_auth_memberships(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dinecloud_tenant_access(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dinecloud_identity_assertion_actor(text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_actor_profile(text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_auth_memberships(text) TO copilot_app_api;
GRANT EXECUTE ON FUNCTION public.dinecloud_tenant_access(uuid,uuid,text) TO copilot_app_api;

COMMIT;
