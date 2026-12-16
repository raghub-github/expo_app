-- Close the remaining wide-open RLS policies reachable with the public anon key.
--
-- 0656 switched RLS on for every public table, but tables that ALREADY had RLS
-- on kept their old policies — several of them `TO public USING (true)`, i.e.
-- readable / writable by anyone holding the anon key (shipped in the web
-- bundles) or any signed-up partner session:
--   * READ  riders (Aadhaar / PAN / DOB / address), system_users (staff
--           emails + mobiles), merchant_store_bank_accounts (account numbers),
--           merchant_store_documents, merchant_parents (owner email / phone),
--           merchant_onboarding_payments, job_applications (applicant PII),
--           customer_reviews, gatimitra_registrations / _reviews, area_managers,
--           merchant_store_notifications / _push_tokens / _scheduled_closures
--   * WRITE riders, merchant_stores, merchant_store_documents, customer_reviews,
--           gatimitra_*, job_applications, job_listings,
--           merchant_store_notifications / _push_tokens / _scheduled_closures,
--           merchant_menu_categories (compat insert/update from 0656)
--
-- Every server (backend, dashboard, partnersite, cxsite, Coredash) uses
-- `postgres` or `service_role` (BYPASSRLS) — unaffected. The client paths that
-- used these policies were moved server-side in the same change:
--   dashboard rider search  -> /api/riders/lookup
--   partnersite menu categories / item delete / store profile -> /api/merchant/*
--   partnersite profile bank accounts -> /api/merchant/bank-accounts
--   cxsite job applications -> service role
--
-- Kept (needed by browser clients, nothing sensitive):
--   merchant_stores SELECT (public listing + realtime), job_listings SELECT,
--   menu compat SELECTs, home_ads / plans / signal tables, realtime
--   merchant/order policies scoped by jwt_store_ids().
-- Narrowed (partner self-registration still reads its own rows in the browser):
--   merchant_parents / merchant_store_bank_accounts / merchant_store_documents
--   SELECT -> authenticated owner only (same owner rule partnersite enforces:
--   supabase_user_id, owner email, or registered phone from the verified JWT).
--
-- Apply AFTER the dashboard / partnersite / cxsite deploys that stop using the
-- client paths above. Idempotent. Rollback: 0657_..._rollback.sql.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Drop open policies.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Allow read area managers" ON public.area_managers;

DROP POLICY IF EXISTS "Enable insert for all users" ON public.customer_reviews;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.customer_reviews;
DROP POLICY IF EXISTS "Enable update for all users" ON public.customer_reviews;

DROP POLICY IF EXISTS "Allow public delete registrations" ON public.gatimitra_registrations;
DROP POLICY IF EXISTS "Allow public insert registrations" ON public.gatimitra_registrations;
DROP POLICY IF EXISTS "Allow public read registrations" ON public.gatimitra_registrations;
DROP POLICY IF EXISTS "Allow public update registrations" ON public.gatimitra_registrations;

DROP POLICY IF EXISTS "Allow public delete" ON public.gatimitra_reviews;
DROP POLICY IF EXISTS "Allow public insert" ON public.gatimitra_reviews;
DROP POLICY IF EXISTS "Allow public read" ON public.gatimitra_reviews;
DROP POLICY IF EXISTS "Allow public update" ON public.gatimitra_reviews;

DROP POLICY IF EXISTS job_applications_delete_all ON public.job_applications;
DROP POLICY IF EXISTS job_applications_insert_all ON public.job_applications;
DROP POLICY IF EXISTS job_applications_select_all ON public.job_applications;
DROP POLICY IF EXISTS job_applications_update_all ON public.job_applications;

DROP POLICY IF EXISTS job_listings_delete_all ON public.job_listings;
DROP POLICY IF EXISTS job_listings_insert_all ON public.job_listings;
DROP POLICY IF EXISTS job_listings_update_all ON public.job_listings;

DROP POLICY IF EXISTS compat_merchant_portal_insert ON public.merchant_menu_categories;
DROP POLICY IF EXISTS compat_merchant_portal_update ON public.merchant_menu_categories;

DROP POLICY IF EXISTS merchant_onboarding_payments_dashboard_select ON public.merchant_onboarding_payments;

DROP POLICY IF EXISTS "Allow read access to all" ON public.merchant_parents;

DROP POLICY IF EXISTS "Allow all read access" ON public.merchant_store_bank_accounts;

DROP POLICY IF EXISTS "Allow all read access" ON public.merchant_store_documents;
DROP POLICY IF EXISTS "Allow all update access" ON public.merchant_store_documents;
DROP POLICY IF EXISTS "Allow read for all" ON public.merchant_store_documents;

DROP POLICY IF EXISTS merchant_store_notifications_insert_policy ON public.merchant_store_notifications;
DROP POLICY IF EXISTS merchant_store_notifications_select_policy ON public.merchant_store_notifications;
DROP POLICY IF EXISTS merchant_store_notifications_update_policy ON public.merchant_store_notifications;

DROP POLICY IF EXISTS merchant_store_push_tokens_insert_policy ON public.merchant_store_push_tokens;
DROP POLICY IF EXISTS merchant_store_push_tokens_select_policy ON public.merchant_store_push_tokens;

DROP POLICY IF EXISTS merchant_store_scheduled_closures_insert_policy ON public.merchant_store_scheduled_closures;
DROP POLICY IF EXISTS merchant_store_scheduled_closures_select_policy ON public.merchant_store_scheduled_closures;
DROP POLICY IF EXISTS merchant_store_scheduled_closures_update_policy ON public.merchant_store_scheduled_closures;

DROP POLICY IF EXISTS "Allow all update access" ON public.merchant_stores;

DROP POLICY IF EXISTS "Allow all update access" ON public.riders;
DROP POLICY IF EXISTS "Allow read for all" ON public.riders;

DROP POLICY IF EXISTS "Allow read system users for area managers" ON public.system_users;

-- ---------------------------------------------------------------------------
-- 2. Owner-only reads for partner self-registration (browser client).
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS merchant_parents_owner_select ON public.merchant_parents;
CREATE POLICY merchant_parents_owner_select ON public.merchant_parents
  FOR SELECT TO authenticated
  USING (
    supabase_user_id = auth.uid()
    OR (
      coalesce(auth.jwt() ->> 'email', '') <> ''
      AND lower(trim(coalesce(owner_email, ''))) = lower(auth.jwt() ->> 'email')
    )
    OR (
      length(regexp_replace(coalesce(auth.jwt() ->> 'phone', ''), '\D', '', 'g')) >= 10
      AND registered_phone_normalized =
        right(regexp_replace(auth.jwt() ->> 'phone', '\D', '', 'g'), 10)
    )
  );

-- Store-scoped rows: visible when the parent row above is visible to the caller
-- (the subquery runs under merchant_parents' RLS, i.e. owner only).
DROP POLICY IF EXISTS merchant_store_bank_accounts_owner_select ON public.merchant_store_bank_accounts;
CREATE POLICY merchant_store_bank_accounts_owner_select ON public.merchant_store_bank_accounts
  FOR SELECT TO authenticated
  USING (
    store_id IN (
      SELECT s.id FROM public.merchant_stores s
      JOIN public.merchant_parents p ON p.id = s.parent_id
    )
  );

DROP POLICY IF EXISTS merchant_store_documents_owner_select ON public.merchant_store_documents;
CREATE POLICY merchant_store_documents_owner_select ON public.merchant_store_documents
  FOR SELECT TO authenticated
  USING (
    store_id IN (
      SELECT s.id FROM public.merchant_stores s
      JOIN public.merchant_parents p ON p.id = s.parent_id
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Partitions created later by the maintenance function start RLS-on
--    (a new public table is otherwise reachable through the Data API).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ensure_rider_location_events_partitions(months_back integer DEFAULT 2, months_ahead integer DEFAULT 4)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  start_month date;
  end_month date;
  part_name text;
  created_count integer := 0;
BEGIN
  IF to_regclass('public.rider_location_events') IS NULL THEN
    RETURN 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_partitioned_table pt
    JOIN pg_class c ON c.oid = pt.partrelid
    WHERE c.relname = 'rider_location_events'
  ) THEN
    RETURN 0;
  END IF;

  start_month := date_trunc('month', CURRENT_DATE - (months_back || ' months')::interval)::date;
  end_month := date_trunc('month', CURRENT_DATE + ((months_ahead + 1) || ' months')::interval)::date;

  WHILE start_month < end_month LOOP
    part_name := 'rider_location_events_' || to_char(start_month, 'YYYY_MM');
    IF to_regclass('public.' || part_name) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE public.%I PARTITION OF public.rider_location_events FOR VALUES FROM (%L) TO (%L)',
        part_name,
        start_month,
        (start_month + INTERVAL '1 month')::date
      );
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', part_name);
      created_count := created_count + 1;
    END IF;
    start_month := (start_month + INTERVAL '1 month')::date;
  END LOOP;

  RETURN created_count;
END $function$;

-- CREATE OR REPLACE keeps existing grants; re-assert 0656's lockdown anyway.
REVOKE EXECUTE ON FUNCTION public.ensure_rider_location_events_partitions(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_rider_location_events_partitions(integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Self-check: no client-role policy on these tables may still be USING(true)
--    / WITH CHECK(true) except the reads intentionally kept.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(format('%s.%s (%s)', tablename, policyname, cmd), ', ')
    INTO bad
  FROM pg_policies
  WHERE schemaname = 'public'
    AND roles && ARRAY['public', 'anon', 'authenticated']::name[]
    AND (coalesce(qual, '') = 'true' OR coalesce(with_check, '') = 'true')
    AND NOT (
      cmd = 'SELECT' AND tablename IN (
        'merchant_stores', 'job_listings', 'home_ads', 'learning_centre_signals',
        'merchant_menu_categories', 'merchant_menu_item_addons',
        'merchant_menu_item_customizations', 'merchant_menu_item_variants',
        'merchant_plans', 'prevent_service_signals', 'rider_online_check_signals',
        'service_points'
      )
    );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '0657: open client policies remain: %', bad;
  END IF;
END $$;

COMMIT;
