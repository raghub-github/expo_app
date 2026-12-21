-- Rollback for 0662. The backend treats a missing store_menu_versions table as
-- "no recorded deletes" and computes the menu version from updated_at only
-- (the behaviour before 0662), so rolling back is safe with the new code deployed.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.merchant_menu_items',
    'public.merchant_menu_categories',
    'public.merchant_menu_item_images'
  ] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS gm_menu_touch_updated_at ON %s', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_store_menu_rows_deleted ON %s', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_store_menu_row_moved ON %s', t);
    END IF;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.gm_menu_row_moved();
DROP FUNCTION IF EXISTS public.gm_menu_rows_deleted();
DROP FUNCTION IF EXISTS public.gm_menu_touch_updated_at();
DROP FUNCTION IF EXISTS public.gm_store_menu_changed(bigint[]);
DROP TABLE IF EXISTS public.store_menu_versions;
DROP TABLE IF EXISTS public.store_menu_price_versions;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
