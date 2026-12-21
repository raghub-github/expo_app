-- 0662: reliable menu change tracking for the customer menu cache.
--
-- Why: the customer menu version (ETag, /menu/version, /menu/delta and the
-- backend menu snapshot cache) is the latest updated_at across a store's
-- items, categories and images. Two gaps made it unreliable:
--   1. updated_at was only set by writers that remembered to set it — about
--      60 write sites across the backend, dashboard and partner site.
--   2. Hard deletes leave no row behind, so the version could stay the same
--      or even go DOWN (back to an older value a client already holds).
--
-- This migration:
--   • sets updated_at = now() on UPDATE of items, categories and images when
--     the row really changed and the writer did not set updated_at itself;
--   • creates store_menu_price_versions, where the backend records when a
--     store's price inputs (commission, offers, flash sales) last changed;
--   • records a per-store "changed_at" in store_menu_versions whenever rows
--     are deleted, or moved to another store / item. The backend folds it into
--     the menu version, and a client whose version predates it gets a full
--     menu refresh (the rows are gone, so a delta cannot describe them).
--
-- Safety:
--   • New small table, no backfill, no rewrite of existing tables.
--   • DELETE triggers are AFTER … FOR EACH STATEMENT with transition tables
--     (one upsert per statement, not per row). Move triggers are row-level but
--     only fire when store_id / menu_item_id actually changes.
--   • changed_at is strictly increasing per store, even if the clock steps back.
--   • Trigger functions are SECURITY DEFINER with a fixed search_path so every
--     writer role can record a change without rights on the new table.
--   • RLS on, and no Data API access (anon/authenticated), per 0656.
--   • lock_timeout fails fast instead of queueing behind busy tables.
-- Idempotent: safe to re-run. Rollback: 0662_store_menu_versions_rollback.sql

SET lock_timeout = '5s';
SET statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.store_menu_versions (
  store_id    bigint      PRIMARY KEY,
  changed_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.store_menu_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_menu_versions FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.store_menu_versions FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.store_menu_versions FROM authenticated';
  END IF;
END $$;

-- Customer prices also depend on commission, item offers and flash sales,
-- several of which start and end on a schedule. The backend fingerprints
-- exactly what the menu pricer reads and records here when that fingerprint
-- last changed (compare-and-set, so all instances agree on one time). Written
-- only by the backend; no trigger.
CREATE TABLE IF NOT EXISTS public.store_menu_price_versions (
  store_id     bigint      PRIMARY KEY,
  fingerprint  text        NOT NULL,
  changed_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.store_menu_price_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.store_menu_price_versions FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.store_menu_price_versions FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.store_menu_price_versions FROM authenticated';
  END IF;
END $$;

-- Record a menu change for each store id (NULLs ignored, duplicates collapsed).
CREATE OR REPLACE FUNCTION public.gm_store_menu_changed(p_store_ids bigint[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.store_menu_versions AS v (store_id, changed_at)
  SELECT d.store_id, clock_timestamp()
  FROM (SELECT DISTINCT s AS store_id FROM unnest(p_store_ids) AS s WHERE s IS NOT NULL) d
  ORDER BY d.store_id
  ON CONFLICT (store_id) DO UPDATE
    SET changed_at = GREATEST(clock_timestamp(), v.changed_at + interval '1 millisecond');
$$;

-- BEFORE UPDATE: keep updated_at truthful without relying on every writer.
-- A writer that sets updated_at itself keeps its value.
-- The row comparison uses the text form: with updated_at already equal, the
-- rows differ exactly when another column's value differs. It works for every
-- column type (a plain row comparison fails on types without "=" such as
-- json), and it is about 10x cheaper than comparing to_jsonb() copies of the
-- 79-column item row (measured: 36 ms vs 364 ms of trigger time per 1,000
-- updated items). Its only extra positives are value-equal rewrites in a
-- different text form (none of the current column types have one); those
-- just refresh the cache.
CREATE OR REPLACE FUNCTION public.gm_menu_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at
     AND NEW::text IS DISTINCT FROM OLD::text THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

-- AFTER DELETE (statement): stores that lost items / categories / images.
CREATE OR REPLACE FUNCTION public.gm_menu_rows_deleted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'merchant_menu_item_images' THEN
    -- When the parent item was deleted in the same statement (cascade), the
    -- item's own DELETE trigger has already recorded its store.
    PERFORM public.gm_store_menu_changed(ARRAY(
      SELECT DISTINCT mi.store_id
      FROM old_rows o
      JOIN public.merchant_menu_items mi ON mi.id = o.menu_item_id
    ));
  ELSE
    PERFORM public.gm_store_menu_changed(ARRAY(SELECT DISTINCT o.store_id FROM old_rows o));
  END IF;
  RETURN NULL;
END;
$$;

-- AFTER UPDATE (row, only when the owner changes): the old owner lost a row.
CREATE OR REPLACE FUNCTION public.gm_menu_row_moved()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'merchant_menu_item_images' THEN
    PERFORM public.gm_store_menu_changed(ARRAY(
      SELECT mi.store_id FROM public.merchant_menu_items mi WHERE mi.id = OLD.menu_item_id
    ));
  ELSE
    PERFORM public.gm_store_menu_changed(ARRAY[OLD.store_id]);
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.gm_store_menu_changed(bigint[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_menu_touch_updated_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_menu_rows_deleted() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_menu_row_moved() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_store_menu_changed(bigint[]) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_touch_updated_at() FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_rows_deleted() FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_row_moved() FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_store_menu_changed(bigint[]) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_touch_updated_at() FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_rows_deleted() FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_menu_row_moved() FROM authenticated';
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.merchant_menu_items') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS gm_menu_touch_updated_at ON public.merchant_menu_items;
    CREATE TRIGGER gm_menu_touch_updated_at
      BEFORE UPDATE ON public.merchant_menu_items
      FOR EACH ROW EXECUTE FUNCTION public.gm_menu_touch_updated_at();

    DROP TRIGGER IF EXISTS gm_store_menu_rows_deleted ON public.merchant_menu_items;
    CREATE TRIGGER gm_store_menu_rows_deleted
      AFTER DELETE ON public.merchant_menu_items
      REFERENCING OLD TABLE AS old_rows
      FOR EACH STATEMENT EXECUTE FUNCTION public.gm_menu_rows_deleted();

    DROP TRIGGER IF EXISTS gm_store_menu_row_moved ON public.merchant_menu_items;
    CREATE TRIGGER gm_store_menu_row_moved
      AFTER UPDATE OF store_id ON public.merchant_menu_items
      FOR EACH ROW WHEN (OLD.store_id IS DISTINCT FROM NEW.store_id)
      EXECUTE FUNCTION public.gm_menu_row_moved();
  END IF;

  IF to_regclass('public.merchant_menu_categories') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS gm_menu_touch_updated_at ON public.merchant_menu_categories;
    CREATE TRIGGER gm_menu_touch_updated_at
      BEFORE UPDATE ON public.merchant_menu_categories
      FOR EACH ROW EXECUTE FUNCTION public.gm_menu_touch_updated_at();

    DROP TRIGGER IF EXISTS gm_store_menu_rows_deleted ON public.merchant_menu_categories;
    CREATE TRIGGER gm_store_menu_rows_deleted
      AFTER DELETE ON public.merchant_menu_categories
      REFERENCING OLD TABLE AS old_rows
      FOR EACH STATEMENT EXECUTE FUNCTION public.gm_menu_rows_deleted();

    DROP TRIGGER IF EXISTS gm_store_menu_row_moved ON public.merchant_menu_categories;
    CREATE TRIGGER gm_store_menu_row_moved
      AFTER UPDATE OF store_id ON public.merchant_menu_categories
      FOR EACH ROW WHEN (OLD.store_id IS DISTINCT FROM NEW.store_id)
      EXECUTE FUNCTION public.gm_menu_row_moved();
  END IF;

  IF to_regclass('public.merchant_menu_item_images') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS gm_menu_touch_updated_at ON public.merchant_menu_item_images;
    CREATE TRIGGER gm_menu_touch_updated_at
      BEFORE UPDATE ON public.merchant_menu_item_images
      FOR EACH ROW EXECUTE FUNCTION public.gm_menu_touch_updated_at();

    DROP TRIGGER IF EXISTS gm_store_menu_rows_deleted ON public.merchant_menu_item_images;
    CREATE TRIGGER gm_store_menu_rows_deleted
      AFTER DELETE ON public.merchant_menu_item_images
      REFERENCING OLD TABLE AS old_rows
      FOR EACH STATEMENT EXECUTE FUNCTION public.gm_menu_rows_deleted();

    DROP TRIGGER IF EXISTS gm_store_menu_row_moved ON public.merchant_menu_item_images;
    CREATE TRIGGER gm_store_menu_row_moved
      AFTER UPDATE OF menu_item_id ON public.merchant_menu_item_images
      FOR EACH ROW WHEN (OLD.menu_item_id IS DISTINCT FROM NEW.menu_item_id)
      EXECUTE FUNCTION public.gm_menu_row_moved();
  END IF;
END $$;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
