-- 0670: cache version counters for the billing configuration (W7-01).
--
-- Why: every quote and checkout bill read the billing configuration again
-- (ruleset version, pricing rules twice more for the delivery gate and the
-- inactive-fee strike-through) or used an in-process copy up to 60 s old,
-- including at order placement. Only explicit `billing_ruleset_version` bumps
-- invalidated that copy; merchant offer edits did not.
--
-- Two counters in cache_versions (same table, function and trigger style as
-- 0661), moved by triggers on every table the billing configuration snapshot
-- reads, whichever app writes it:
--   'billing'        global configuration: ruleset version, pricing rules and
--                    their conditions, delivery/packaging slabs, rate cards,
--                    tax configs, platform offers;
--   'billing_store'  per-store configuration: merchant offers, offer
--                    applicability, merchant billing overrides, menu item ids
--                    (the applicability join reads merchant_menu_items.item_id).
-- The backend reads both counters (one indexed statement) before using its
-- snapshot; a different counter means reload.
--
-- Hot counters do not move the version (they are re-read per request instead):
--   billing_platform_offers.budget_used   (every redemption, cancel, refund)
--   merchant_offers.current_uses          (every redemption; billing does not use it)
--   updated_at on both.
-- Those two tables therefore use a row-level UPDATE trigger whose WHEN clause
-- compares the whole row minus those columns: a column added later is covered
-- without changing this migration. A redemption takes no lock on the counter.
--
-- Safety:
--   • cache_versions and bump_cache_version() are created only if 0661 is not
--     applied yet (identical definitions); no other table is altered.
--   • Statement-level triggers bump once per statement; the row-level ones only
--     for rows whose configuration really changed.
--   • lock_timeout fails fast instead of queueing behind busy tables.
--   • Code works without this migration (no counter → previous behaviour).
-- Idempotent: safe to re-run. Rollback: 0670_billing_config_cache_versions_rollback.sql

SET lock_timeout = '5s';
SET statement_timeout = '60s';

CREATE TABLE IF NOT EXISTS public.cache_versions (
  scope       text        PRIMARY KEY,
  version     bigint      NOT NULL DEFAULT 1,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cache_versions_scope_format CHECK (scope ~ '^[a-z0-9_:.-]{1,64}$')
);

ALTER TABLE public.cache_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cache_versions FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.cache_versions FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.cache_versions FROM authenticated';
  END IF;
END $$;

-- Seeded from the clock, not 1: after a rollback and re-apply the counter can
-- never come back to a value an instance cached before the rollback.
INSERT INTO public.cache_versions (scope, version)
VALUES
  ('billing', (extract(epoch FROM clock_timestamp()) * 1000)::bigint),
  ('billing_store', (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
ON CONFLICT (scope) DO NOTHING;

CREATE OR REPLACE FUNCTION public.bump_cache_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.cache_versions AS cv (scope, version, updated_at)
  VALUES (TG_ARGV[0], 1, now())
  ON CONFLICT (scope) DO UPDATE SET version = cv.version + 1, updated_at = now();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.bump_cache_version() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.bump_cache_version() FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.bump_cache_version() FROM authenticated';
  END IF;
END $$;

DO $$
DECLARE
  t text;
BEGIN
  -- Global configuration: every change matters (no hot columns).
  FOREACH t IN ARRAY ARRAY[
    'billing_ruleset_version',
    'billing_pricing_rules',
    'billing_pricing_rule_conditions',
    'billing_delivery_slabs',
    'billing_packaging_slabs',
    'billing_delivery_rate_cards',
    'billing_tax_configs'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS cache_version_billing ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER cache_version_billing AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I '
        'FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version(%L)', t, 'billing');
    END IF;
  END LOOP;

  -- Per-store configuration without hot columns.
  FOREACH t IN ARRAY ARRAY['merchant_offer_applicability', 'merchant_billing_overrides'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS cache_version_billing_store ON public.%I', t);
      EXECUTE format(
        'CREATE TRIGGER cache_version_billing_store AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I '
        'FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version(%L)', t, 'billing_store');
    END IF;
  END LOOP;

  -- Platform offers: budget_used moves on every redemption; compare the rest.
  IF to_regclass('public.billing_platform_offers') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_billing_ins_del ON public.billing_platform_offers;
    CREATE TRIGGER cache_version_billing_ins_del
      AFTER INSERT OR DELETE OR TRUNCATE ON public.billing_platform_offers
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('billing');
    DROP TRIGGER IF EXISTS cache_version_billing_upd ON public.billing_platform_offers;
    CREATE TRIGGER cache_version_billing_upd
      AFTER UPDATE ON public.billing_platform_offers
      FOR EACH ROW
      WHEN ((to_jsonb(OLD) - 'budget_used' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'budget_used' - 'updated_at'))
      EXECUTE FUNCTION public.bump_cache_version('billing');
  END IF;

  -- Merchant offers: current_uses moves on every redemption; compare the rest.
  IF to_regclass('public.merchant_offers') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_billing_store_ins_del ON public.merchant_offers;
    CREATE TRIGGER cache_version_billing_store_ins_del
      AFTER INSERT OR DELETE OR TRUNCATE ON public.merchant_offers
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('billing_store');
    DROP TRIGGER IF EXISTS cache_version_billing_store_upd ON public.merchant_offers;
    CREATE TRIGGER cache_version_billing_store_upd
      AFTER UPDATE ON public.merchant_offers
      FOR EACH ROW
      WHEN ((to_jsonb(OLD) - 'current_uses' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'current_uses' - 'updated_at'))
      EXECUTE FUNCTION public.bump_cache_version('billing_store');
  END IF;

  -- Menu items: only the catalogue item id feeds billing (offer applicability join).
  IF to_regclass('public.merchant_menu_items') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_billing_store_item_id ON public.merchant_menu_items;
    CREATE TRIGGER cache_version_billing_store_item_id
      AFTER UPDATE OF item_id ON public.merchant_menu_items
      FOR EACH ROW
      WHEN (OLD.item_id IS DISTINCT FROM NEW.item_id)
      EXECUTE FUNCTION public.bump_cache_version('billing_store');
  END IF;
END $$;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
