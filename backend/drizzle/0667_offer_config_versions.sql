-- 0667: change tracking for the shared part of the customer home offers carousel
-- (GET /v1/offers/featured).
--
-- Why: the carousel's platform banners, checkout-coupon banners, geo bindings
-- and merchant offer banners are the same for every customer at a location, so
-- the backend can reuse them across requests — but only if it learns about
-- every change. Offers are written by the admin dashboard, the partner site,
-- the merchant app (backend) and scheduled jobs; no single writer can be
-- trusted to invalidate a cache.
--
-- This migration keeps one row per scope in offer_config_versions; scope
-- 'featured' moves on every write statement to what the carousel reads:
--   billing_platform_offers, geo_platform_offer_bindings,
--   billing_discounts, geo_billing_discount_bindings,
--   merchant_offers, merchant_offer_applicability.
-- Usage counters that change on every order are NOT tracked (column lists on
-- the UPDATE triggers): billing_platform_offers.budget_used,
-- billing_discounts.used_count, merchant_offers.current_uses (and updated_at).
-- Those counters are never shown by the carousel; a coupon that reaches its
-- usage limit is re-checked by the backend on every request instead.
--
-- Switch (default OFF): offer_config_versions.enabled. While it is false the
-- triggers write nothing and take no lock (the UPDATE skips a row that fails its
-- WHERE without locking it), so applying this migration changes no writer's
-- behaviour, and the backend shares nothing (it reads `enabled` with the
-- version), exactly as without the migration. The owner turns it on with
--   UPDATE public.offer_config_versions SET enabled = true WHERE scope = 'featured';
-- and off again with enabled = false. Every flip moves the version (BEFORE UPDATE
-- OF enabled trigger), so nothing cached before a flip is used after it. A write
-- that is in flight at the moment of turning on can be missed for at most the
-- backend's FEATURED_OFFERS_CACHE_TTL_MS (60 s). Re-running this migration keeps
-- the current value.
--
-- Safety:
--   • New small table, no backfill, no rewrite of existing tables.
--   • AFTER … FOR EACH STATEMENT triggers: one upsert per write statement,
--     never per row.
--   • changed_at is strictly increasing (GREATEST(clock, last + 1 ms)), so every
--     committed write produces a new value even if the clock steps back.
--   • Only when switched on: the update row-locks the scope row until the writer
--     commits, so offer and coupon writes (admin, partner site, offer lifecycle
--     job) queue behind each other for the length of a writer's transaction. None
--     of the tracked columns is written by order placement or payment.
--   • Trigger function is SECURITY DEFINER with a fixed search_path so every
--     writer role can record a change without rights on the new table.
--   • RLS on, and no Data API access (anon/authenticated), per 0656.
--   • lock_timeout fails fast instead of queueing behind busy tables.
-- Independent of 0661/0662/0666.
-- Idempotent: safe to re-run. Rollback: 0667_offer_config_versions_rollback.sql

SET lock_timeout = '5s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.offer_config_versions (
  scope       text        PRIMARY KEY,
  changed_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  enabled     boolean     NOT NULL DEFAULT false,
  CONSTRAINT offer_config_versions_scope_format CHECK (scope ~ '^[a-z0-9_:.-]{1,64}$')
);
-- A table created by an earlier local copy of this migration has no switch yet.
ALTER TABLE public.offer_config_versions ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.offer_config_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.offer_config_versions FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.offer_config_versions FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.offer_config_versions FROM authenticated';
  END IF;
END $$;

INSERT INTO public.offer_config_versions (scope) VALUES ('featured') ON CONFLICT (scope) DO NOTHING;

CREATE OR REPLACE FUNCTION public.gm_offer_config_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Switched off, or no scope row: nothing written and no lock taken.
  UPDATE public.offer_config_versions AS v
     SET changed_at = GREATEST(clock_timestamp(), v.changed_at + interval '1 millisecond')
   WHERE v.scope = TG_ARGV[0]
     AND v.enabled;
  RETURN NULL;
END;
$$;

-- Turning the switch on or off moves the version.
CREATE OR REPLACE FUNCTION public.gm_offer_config_switch_moves_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.enabled IS DISTINCT FROM OLD.enabled THEN
    NEW.changed_at := GREATEST(clock_timestamp(), OLD.changed_at + interval '1 millisecond');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS gm_offer_config_switch ON public.offer_config_versions;
CREATE TRIGGER gm_offer_config_switch BEFORE UPDATE OF enabled ON public.offer_config_versions
  FOR EACH ROW EXECUTE FUNCTION public.gm_offer_config_switch_moves_version();

REVOKE ALL ON FUNCTION public.gm_offer_config_changed() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_offer_config_switch_moves_version() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_offer_config_changed() FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_offer_config_switch_moves_version() FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_offer_config_changed() FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.gm_offer_config_switch_moves_version() FROM authenticated';
  END IF;
END $$;

-- Per table: INSERT, DELETE and TRUNCATE always; UPDATE only of the columns the
-- carousel reads (a statement-level UPDATE OF trigger fires when any listed
-- column is in the statement's SET list).
DO $$
DECLARE
  spec record;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('billing_platform_offers',
       'name, coupon_code, service_type, offer_kind, discount_type, value_numeric, max_discount_amount, '
       'min_order_amount, target_scope, offer_audience, customer_segment, merchant_ids, starts_at, ends_at, '
       'priority, conditions, promo_config, is_active, is_hidden'),
      ('billing_discounts',
       'code, discount_type, value_numeric, max_discount_cap, usage_limit, valid_from, valid_until, is_active, '
       'is_hidden, service_type, offer_audience, per_user_usage_limit, metadata, coupon_config'),
      ('merchant_offers',
       'store_id, offer_title, offer_type, offer_sub_type, coupon_code, discount_value, discount_percentage, '
       'max_discount_amount, min_order_amount, first_order_only, new_user_only, display_priority, '
       'offer_image_url, offer_metadata, valid_from, valid_till, is_active, lifecycle_status'),
      ('merchant_offer_applicability', NULL),
      ('geo_platform_offer_bindings', NULL),
      ('geo_billing_discount_bindings', NULL)
    ) AS t(tbl, update_cols)
  LOOP
    IF to_regclass('public.' || spec.tbl) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS gm_offer_config_ins_del ON public.%I', spec.tbl);
    EXECUTE format(
      'CREATE TRIGGER gm_offer_config_ins_del AFTER INSERT OR DELETE OR TRUNCATE ON public.%I '
      'FOR EACH STATEMENT EXECUTE FUNCTION public.gm_offer_config_changed(%L)', spec.tbl, 'featured');
    EXECUTE format('DROP TRIGGER IF EXISTS gm_offer_config_upd ON public.%I', spec.tbl);
    IF spec.update_cols IS NULL THEN
      EXECUTE format(
        'CREATE TRIGGER gm_offer_config_upd AFTER UPDATE ON public.%I '
        'FOR EACH STATEMENT EXECUTE FUNCTION public.gm_offer_config_changed(%L)', spec.tbl, 'featured');
    ELSE
      EXECUTE format(
        'CREATE TRIGGER gm_offer_config_upd AFTER UPDATE OF %s ON public.%I '
        'FOR EACH STATEMENT EXECUTE FUNCTION public.gm_offer_config_changed(%L)', spec.update_cols, spec.tbl, 'featured');
    END IF;
  END LOOP;
END $$;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
