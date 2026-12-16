-- Rollback for 0657_tighten_client_rls_policies.sql
-- Restores the exact pre-0657 client policies (captured from prod pg_policies
-- 2026-12-16), removes the owner-only policies, and restores the original
-- ensure_rider_location_events_partitions body. Re-opens the data listed in
-- 0657's header to the anon key — use only to unblock an outage.

BEGIN;

DROP POLICY IF EXISTS merchant_parents_owner_select ON public.merchant_parents;
DROP POLICY IF EXISTS merchant_store_bank_accounts_owner_select ON public.merchant_store_bank_accounts;
DROP POLICY IF EXISTS merchant_store_documents_owner_select ON public.merchant_store_documents;

DROP POLICY IF EXISTS "Allow read area managers" ON public.area_managers;
CREATE POLICY "Allow read area managers" ON public.area_managers
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Enable insert for all users" ON public.customer_reviews;
CREATE POLICY "Enable insert for all users" ON public.customer_reviews
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (true);

DROP POLICY IF EXISTS "Enable read access for all users" ON public.customer_reviews;
CREATE POLICY "Enable read access for all users" ON public.customer_reviews
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Enable update for all users" ON public.customer_reviews;
CREATE POLICY "Enable update for all users" ON public.customer_reviews
  AS PERMISSIVE FOR UPDATE TO public
  USING (true);

DROP POLICY IF EXISTS "Allow public delete registrations" ON public.gatimitra_registrations;
CREATE POLICY "Allow public delete registrations" ON public.gatimitra_registrations
  AS PERMISSIVE FOR DELETE TO public
  USING (true);

DROP POLICY IF EXISTS "Allow public insert registrations" ON public.gatimitra_registrations;
CREATE POLICY "Allow public insert registrations" ON public.gatimitra_registrations
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public read registrations" ON public.gatimitra_registrations;
CREATE POLICY "Allow public read registrations" ON public.gatimitra_registrations
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow public update registrations" ON public.gatimitra_registrations;
CREATE POLICY "Allow public update registrations" ON public.gatimitra_registrations
  AS PERMISSIVE FOR UPDATE TO public
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public delete" ON public.gatimitra_reviews;
CREATE POLICY "Allow public delete" ON public.gatimitra_reviews
  AS PERMISSIVE FOR DELETE TO public
  USING (true);

DROP POLICY IF EXISTS "Allow public insert" ON public.gatimitra_reviews;
CREATE POLICY "Allow public insert" ON public.gatimitra_reviews
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public read" ON public.gatimitra_reviews;
CREATE POLICY "Allow public read" ON public.gatimitra_reviews
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow public update" ON public.gatimitra_reviews;
CREATE POLICY "Allow public update" ON public.gatimitra_reviews
  AS PERMISSIVE FOR UPDATE TO public
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS job_applications_delete_all ON public.job_applications;
CREATE POLICY job_applications_delete_all ON public.job_applications
  AS PERMISSIVE FOR DELETE TO public
  USING (true);

DROP POLICY IF EXISTS job_applications_insert_all ON public.job_applications;
CREATE POLICY job_applications_insert_all ON public.job_applications
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (true);

DROP POLICY IF EXISTS job_applications_select_all ON public.job_applications;
CREATE POLICY job_applications_select_all ON public.job_applications
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS job_applications_update_all ON public.job_applications;
CREATE POLICY job_applications_update_all ON public.job_applications
  AS PERMISSIVE FOR UPDATE TO public
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS job_listings_delete_all ON public.job_listings;
CREATE POLICY job_listings_delete_all ON public.job_listings
  AS PERMISSIVE FOR DELETE TO public
  USING (true);

DROP POLICY IF EXISTS job_listings_insert_all ON public.job_listings;
CREATE POLICY job_listings_insert_all ON public.job_listings
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (true);

DROP POLICY IF EXISTS job_listings_update_all ON public.job_listings;
CREATE POLICY job_listings_update_all ON public.job_listings
  AS PERMISSIVE FOR UPDATE TO public
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS compat_merchant_portal_insert ON public.merchant_menu_categories;
CREATE POLICY compat_merchant_portal_insert ON public.merchant_menu_categories
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS compat_merchant_portal_update ON public.merchant_menu_categories;
CREATE POLICY compat_merchant_portal_update ON public.merchant_menu_categories
  AS PERMISSIVE FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS merchant_onboarding_payments_dashboard_select ON public.merchant_onboarding_payments;
CREATE POLICY merchant_onboarding_payments_dashboard_select ON public.merchant_onboarding_payments
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow read access to all" ON public.merchant_parents;
CREATE POLICY "Allow read access to all" ON public.merchant_parents
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow all read access" ON public.merchant_store_bank_accounts;
CREATE POLICY "Allow all read access" ON public.merchant_store_bank_accounts
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow all read access" ON public.merchant_store_documents;
CREATE POLICY "Allow all read access" ON public.merchant_store_documents
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow all update access" ON public.merchant_store_documents;
CREATE POLICY "Allow all update access" ON public.merchant_store_documents
  AS PERMISSIVE FOR UPDATE TO public
  USING (true);

DROP POLICY IF EXISTS "Allow read for all" ON public.merchant_store_documents;
CREATE POLICY "Allow read for all" ON public.merchant_store_documents
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS merchant_store_notifications_insert_policy ON public.merchant_store_notifications;
CREATE POLICY merchant_store_notifications_insert_policy ON public.merchant_store_notifications
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_notifications.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_notifications_select_policy ON public.merchant_store_notifications;
CREATE POLICY merchant_store_notifications_select_policy ON public.merchant_store_notifications
  AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_notifications.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_notifications_update_policy ON public.merchant_store_notifications;
CREATE POLICY merchant_store_notifications_update_policy ON public.merchant_store_notifications
  AS PERMISSIVE FOR UPDATE TO public
  USING ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_notifications.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_push_tokens_insert_policy ON public.merchant_store_push_tokens;
CREATE POLICY merchant_store_push_tokens_insert_policy ON public.merchant_store_push_tokens
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_push_tokens.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_push_tokens_select_policy ON public.merchant_store_push_tokens;
CREATE POLICY merchant_store_push_tokens_select_policy ON public.merchant_store_push_tokens
  AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_push_tokens.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_scheduled_closures_insert_policy ON public.merchant_store_scheduled_closures;
CREATE POLICY merchant_store_scheduled_closures_insert_policy ON public.merchant_store_scheduled_closures
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_scheduled_closures.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_scheduled_closures_select_policy ON public.merchant_store_scheduled_closures;
CREATE POLICY merchant_store_scheduled_closures_select_policy ON public.merchant_store_scheduled_closures
  AS PERMISSIVE FOR SELECT TO public
  USING ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_scheduled_closures.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS merchant_store_scheduled_closures_update_policy ON public.merchant_store_scheduled_closures;
CREATE POLICY merchant_store_scheduled_closures_update_policy ON public.merchant_store_scheduled_closures
  AS PERMISSIVE FOR UPDATE TO public
  USING ((EXISTS ( SELECT 1
   FROM merchant_stores ms
  WHERE ((ms.id = merchant_store_scheduled_closures.store_id) AND (ms.deleted_at IS NULL)))));

DROP POLICY IF EXISTS "Allow all update access" ON public.merchant_stores;
CREATE POLICY "Allow all update access" ON public.merchant_stores
  AS PERMISSIVE FOR UPDATE TO public
  USING (true);

DROP POLICY IF EXISTS "Allow all update access" ON public.riders;
CREATE POLICY "Allow all update access" ON public.riders
  AS PERMISSIVE FOR UPDATE TO public
  USING (true);

DROP POLICY IF EXISTS "Allow read for all" ON public.riders;
CREATE POLICY "Allow read for all" ON public.riders
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

DROP POLICY IF EXISTS "Allow read system users for area managers" ON public.system_users;
CREATE POLICY "Allow read system users for area managers" ON public.system_users
  AS PERMISSIVE FOR SELECT TO public
  USING (true);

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
      created_count := created_count + 1;
    END IF;
    start_month := (start_month + INTERVAL '1 month')::date;
  END LOOP;

  RETURN created_count;
END $function$;

COMMIT;
