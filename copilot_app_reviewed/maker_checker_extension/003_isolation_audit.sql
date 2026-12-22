-- Read-only deployment gate: execute under a privileged audit account.
SELECT c.relname AS unsafe_table,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind='r'
 AND c.relname IN ('menu_categories','menu_items','dining_tables','orders','order_items','payments','audit_events')
 AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity);
SELECT t.table_name FROM information_schema.tables t
WHERE t.table_schema='public' AND t.table_name IN ('menu_categories','menu_items','dining_tables','orders','order_items','payments','audit_events')
AND NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t.table_name AND c.column_name='tenant_id');
SELECT rolname,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='copilot_app_api';
SELECT table_name,privilege_type FROM information_schema.role_table_grants
WHERE grantee='copilot_app_api' AND table_name IN ('users','memberships','tenants','subscriptions');
