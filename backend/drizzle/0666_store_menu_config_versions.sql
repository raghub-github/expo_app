-- 0666: change tracking for customer item options (GET /v1/merchants/:id/menu/items/:itemId/full-config).
--
-- Why: the item-options sheet (variants, customisation groups, add-ons, the
-- item's own fields and its customer-visible photo) is the same for every
-- customer, so the backend can build it once per store and reuse it — but only
-- if it knows when any of those rows changed. They are written by the merchant
-- app (backend), the partner site, the admin dashboard (incl. bulk import) and
-- the menu review flow; no single writer can be trusted to invalidate a cache.
--
-- This migration records, per store, the last time any row the item-options
-- response reads was inserted, updated or deleted:
--   merchant_menu_items, merchant_menu_item_images,
--   merchant_menu_item_variants, merchant_menu_item_customizations,
--   merchant_menu_item_addons,
-- and the store's menu categories (merchant_menu_categories), which the
-- grocery home category chips read together with items and photos.
-- The backend keys its shared item-options snapshot and its grocery category
-- chips by this time; a write moves it, and the next read loads anew. Customer
-- prices (commission, offers, flash sales) are NOT in either and are applied
-- per request.
--
-- Safety:
--   • New small table, no backfill, no rewrite of existing tables.
--   • AFTER … FOR EACH STATEMENT triggers with transition tables: one upsert
--     per statement and store, never per row; a statement that changes no row
--     records nothing.
--   • changed_at is strictly increasing per store (GREATEST(clock, last + 1 ms)),
--     so every committed write produces a new value even if the clock steps back.
--   • The upsert row-locks the store's version row until the writer commits:
--     concurrent menu writes to the SAME store queue behind each other for the
--     length of the writer's transaction (menu writes are short; other stores
--     are not affected).
--   • Trigger functions are SECURITY DEFINER with a fixed search_path so every
--     writer role can record a change without rights on the new table.
--   • RLS on, and no Data API access (anon/authenticated), per 0656.
--   • lock_timeout fails fast instead of queueing behind busy tables.
-- Independent of 0661/0662 (does not use their objects).
-- Idempotent: safe to re-run. Rollback: 0666_store_menu_config_versions_rollback.sql

SET lock_timeout = '5s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.store_menu_config_versions (
  store_id    bigint      PRIMARY KEY,
  changed_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.store_menu_config_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_menu_config_versions FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.store_menu_config_versions FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.store_menu_config_versions FROM authenticated';
  END IF;
END $$;

-- Record an item-options change for each store id (NULLs ignored, duplicates
-- collapsed, locked in store order so two multi-store statements cannot deadlock
-- on each other inside one statement).
CREATE OR REPLACE FUNCTION public.gm_store_menu_config_changed(p_store_ids bigint[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.store_menu_config_versions AS v (store_id, changed_at)
  SELECT d.store_id, clock_timestamp()
  FROM (SELECT DISTINCT s AS store_id FROM unnest(p_store_ids) AS s WHERE s IS NOT NULL) d
  ORDER BY d.store_id
  ON CONFLICT (store_id) DO UPDATE
    SET changed_at = GREATEST(clock_timestamp(), v.changed_at + interval '1 millisecond');
$$;

-- AFTER INSERT / UPDATE / DELETE (statement): the stores whose rows changed.
-- INSERT sees new_rows, DELETE old_rows, UPDATE both (a row moved to another
-- item or store changes both owners). Child rows are mapped to their store
-- through the parent item; when the parent was deleted in the same statement
-- (cascade), the parent's own trigger has already recorded its store.
CREATE OR REPLACE FUNCTION public.gm_menu_config_rows_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids bigint[] := ARRAY[]::bigint[];
BEGIN
  IF TG_TABLE_NAME IN ('merchant_menu_items', 'merchant_menu_categories') THEN
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_ids := v_ids || ARRAY(SELECT DISTINCT n.store_id FROM new_rows n);
    END IF;
    IF TG_OP IN ('DELETE', 'UPDATE') THEN
      v_ids := v_ids || ARRAY(SELECT DISTINCT o.store_id FROM old_rows o);
    END IF;
  ELSIF TG_TABLE_NAME IN ('merchant_menu_item_images', 'merchant_menu_item_variants', 'merchant_menu_item_customizations') THEN
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_ids := v_ids || ARRAY(
        SELECT DISTINCT mi.store_id FROM new_rows n JOIN public.merchant_menu_items mi ON mi.id = n.menu_item_id
      );
    END IF;
    IF TG_OP IN ('DELETE', 'UPDATE') THEN
      v_ids := v_ids || ARRAY(
        SELECT DISTINCT mi.store_id FROM old_rows o JOIN public.merchant_menu_items mi ON mi.id = o.menu_item_id
      );
    END IF;
  ELSIF TG_TABLE_NAME = 'merchant_menu_item_addons' THEN
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_ids := v_ids || ARRAY(
        SELECT DISTINCT mi.store_id
        FROM new_rows n
        JOIN public.merchant_menu_item_customizations c ON c.id = n.customization_id
        JOIN public.merchant_menu_items mi ON mi.id = c.menu_item_id
      );
    END IF;
    IF TG_OP IN ('DELETE', 'UPDATE') THEN
      v_ids := v_ids || ARRAY(
        SELECT DISTINCT mi.store_id
        FROM old_rows o
        JOIN public.merchant_menu_item_customizations c ON c.id = o.customization_id
        JOIN public.merchant_menu_items mi ON mi.id = c.menu_item_id
      );
    END IF;
  END IF;
  IF cardinality(v_ids) > 0 THEN
    PERFORM public.gm_store_menu_config_changed(v_ids);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.gm_store_menu_config_changed(bigint[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_menu_config_rows_changed() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_store_menu_config_changed(bigint[]) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_config_rows_changed() FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_store_menu_config_changed(bigint[]) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_config_rows_changed() FROM authenticated';
  END IF;
END $$;

-- Three triggers per table (a trigger with transition tables may have only one event).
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
      EXECUTE format(
        'CREATE TRIGGER gm_menu_config_ins AFTER INSERT ON public.%I '
        'REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.gm_menu_config_rows_changed()', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_menu_config_upd ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER gm_menu_config_upd AFTER UPDATE ON public.%I '
        'REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.gm_menu_config_rows_changed()', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_menu_config_del ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER gm_menu_config_del AFTER DELETE ON public.%I '
        'REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.gm_menu_config_rows_changed()', t);
    END IF;
  END LOOP;
END $$;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
