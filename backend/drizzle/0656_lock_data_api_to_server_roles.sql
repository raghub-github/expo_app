-- Lock the Supabase Data API (the public anon key) out of server-only data.
--
-- What was open (prod audit 2026-12-15):
--   * 305 public tables had RLS OFF while anon/authenticated hold full table
--     grants. Anyone holding the anon key (shipped inside the cxsite and
--     partnersite web bundles) could SELECT/INSERT/UPDATE/DELETE them through
--     /rest/v1: ledger_entries, wallet_ledger_0..3, payment_transactions,
--     pending_orders, user_device_sessions, user_sessions, order_food_otps,
--     rider_document_files, verification_documents, ...
--   * 56 SECURITY DEFINER functions (run as postgres, bypass RLS) were
--     EXECUTE-able by anon/authenticated via /rest/v1/rpc: customer_wallet_credit,
--     merchant_wallet_credit, payment_complete_merchant_payout,
--     cascade_purge_merchant_store_data, ...
--   * 16 views (owner-rights, so they bypass base-table RLS) were readable and,
--     where auto-updatable, writable by anon/authenticated: rider_live_locations,
--     permission_matrix, active_system_users, v_order_core_payments_latest, ...
--
-- Who is NOT affected: every server (backend, dashboard, partnersite, cxsite,
-- Coredash, notification-worker) connects as `postgres` (BYPASSRLS, owner) or
-- uses the `service_role` key (BYPASSRLS). Neither is touched by RLS, and both
-- keep EXECUTE / view access.
--
-- Client-key paths that exist in code are kept working by the compat policies
-- below (behaviour preserved exactly, nothing wider than before):
--   * service_points           SELECT  anon+authenticated  cxsite /api/locations/*
--   * merchant_menu_categories SELECT  anon+authenticated  cxsite menu-categories, by-category
--                              INSERT/UPDATE authenticated  partnersite /mx/menu (browser client)
--   * merchant_menu_item_variants / _customizations / _addons
--                              SELECT  anon+authenticated  partnersite /mx/menu, cxsite grocery
--
-- Idempotent: safe to re-run. Policies are created BEFORE RLS is switched on so
-- the client paths above never see an empty window.

-- ---------------------------------------------------------------------------
-- 1. Compat policies (no effect until RLS is on for the table).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'service_points',
    'merchant_menu_categories',
    'merchant_menu_item_variants',
    'merchant_menu_item_customizations',
    'merchant_menu_item_addons'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS compat_public_read ON public.%I', t);
      EXECUTE format(
        'CREATE POLICY compat_public_read ON public.%I FOR SELECT TO anon, authenticated USING (true)', t);
    END IF;
  END LOOP;

  IF to_regclass('public.merchant_menu_categories') IS NOT NULL THEN
    DROP POLICY IF EXISTS compat_merchant_portal_insert ON public.merchant_menu_categories;
    CREATE POLICY compat_merchant_portal_insert ON public.merchant_menu_categories
      FOR INSERT TO authenticated WITH CHECK (true);
    DROP POLICY IF EXISTS compat_merchant_portal_update ON public.merchant_menu_categories;
    CREATE POLICY compat_merchant_portal_update ON public.merchant_menu_categories
      FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. RLS on for every public table (incl. partitions) that still has it off.
--    No FORCE: the owner (postgres) and service_role keep bypassing it.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS rel
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
      AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
    ORDER BY 1
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.rel);
    n := n + 1;
  END LOOP;
  RAISE NOTICE '0656: row level security enabled on % tables', n;
END $$;

-- ---------------------------------------------------------------------------
-- 3. SECURITY DEFINER functions: server roles only.
--    Trigger functions are skipped (not callable via RPC; triggers fire
--    without an EXECUTE check).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS fn
    FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public'
      AND p.prosecdef
      AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
           OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    ORDER BY 1
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.fn);
    n := n + 1;
  END LOOP;
  RAISE NOTICE '0656: EXECUTE revoked from anon/authenticated on % security definer functions', n;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Views / materialized views: server roles only (they run with the owner's
--    rights, so base-table RLS does not protect them).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS rel
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public'
      AND c.relkind IN ('v', 'm')
      AND (has_table_privilege('anon', c.oid, 'SELECT')
           OR has_table_privilege('authenticated', c.oid, 'SELECT'))
    ORDER BY 1
  LOOP
    EXECUTE format('REVOKE ALL ON %s FROM anon, authenticated', r.rel);
    n := n + 1;
  END LOOP;
  RAISE NOTICE '0656: anon/authenticated access revoked on % views', n;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Self-check: fail the migration rather than leave a hole behind.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  open_tables int;
  open_fns int;
  open_views int;
BEGIN
  SELECT count(*) INTO open_tables
  FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
  WHERE ns.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
    AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user);

  SELECT count(*) INTO open_fns
  FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
  WHERE ns.nspname = 'public' AND p.prosecdef AND p.prokind = 'f'
    AND p.prorettype <> 'trigger'::regtype
    AND (has_function_privilege('anon', p.oid, 'EXECUTE')
         OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));

  SELECT count(*) INTO open_views
  FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
  WHERE ns.nspname = 'public' AND c.relkind IN ('v', 'm')
    AND (has_table_privilege('anon', c.oid, 'SELECT')
         OR has_table_privilege('authenticated', c.oid, 'SELECT'));

  IF open_tables > 0 OR open_fns > 0 OR open_views > 0 THEN
    RAISE EXCEPTION '0656 self-check failed: % tables without RLS, % definer functions, % views still open',
      open_tables, open_fns, open_views;
  END IF;
END $$;
