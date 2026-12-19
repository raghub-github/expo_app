-- Updated menu item name uniqueness: unique per category, not per store.
-- Idempotent and I/O-safe:
--   • Catalog checks skip DDL when the target index already exists and the old
--     store-wide index is already gone, so re-runs do no index build and emit no NOTICE.
--   • No table rewrite and no row updates.
--   • lock_timeout fails fast instead of waiting on a busy table.
--   • The new unique index is created only when it is missing.
-- Rollback: 0659_menu_item_name_unique_per_category_io_safe_rollback.sql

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
      AND c.relname = 'merchant_menu_items_store_category_item_name_ci_uniq'
  ) THEN
    CREATE UNIQUE INDEX merchant_menu_items_store_category_item_name_ci_uniq
    ON public.merchant_menu_items (
      store_id,
      COALESCE(category_id, 0),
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
      AND c.relname = 'merchant_menu_items_store_item_name_ci_uniq'
  ) THEN
    DROP INDEX public.merchant_menu_items_store_item_name_ci_uniq;
  END IF;
END $$;
