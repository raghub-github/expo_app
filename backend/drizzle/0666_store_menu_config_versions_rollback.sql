-- Rollback for 0666. The backend treats a missing store_menu_config_versions
-- table as "no version available" and loads item options from the database on
-- every request (no shared snapshot), so rolling back is safe with the new code
-- deployed.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'merchant_menu_items',
    'merchant_menu_categories',
    'merchant_menu_item_images',
    'merchant_menu_item_variants',
    'merchant_menu_item_customizations',
    'merchant_menu_item_addons'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS gm_menu_config_ins ON public.%I', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_menu_config_upd ON public.%I', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_menu_config_del ON public.%I', t);
    END IF;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.gm_menu_config_rows_changed();
DROP FUNCTION IF EXISTS public.gm_store_menu_config_changed(bigint[]);
DROP TABLE IF EXISTS public.store_menu_config_versions;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
