-- Restores store-wide unique item names. Fails if the same live name
-- already exists under more than one category.
-- Catalog checks skip DDL when the schema is already in the rolled-back state.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('public.merchant_menu_items') IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'i'
      AND c.relname = 'merchant_menu_items_store_item_name_ci_uniq'
  ) THEN
    CREATE UNIQUE INDEX merchant_menu_items_store_item_name_ci_uniq
    ON public.merchant_menu_items (
      store_id,
      LOWER(TRIM(item_name))
    )
    WHERE (is_deleted IS NULL OR is_deleted = FALSE)
      AND item_name IS NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'i'
      AND c.relname = 'merchant_menu_items_store_category_item_name_ci_uniq'
  ) THEN
    DROP INDEX public.merchant_menu_items_store_category_item_name_ci_uniq;
  END IF;
END $$;
