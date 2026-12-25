-- Rollback for 0670_billing_config_cache_versions.sql.
-- Drops only the billing triggers and the two billing counters. cache_versions
-- and bump_cache_version() stay: 0661 (commission) owns them, and its rollback
-- removes them. Backend instances fall back to the previous billing cache
-- (ruleset version + 60 s) as soon as the counters are gone.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
DECLARE
  t text;
BEGIN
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
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['merchant_offer_applicability', 'merchant_billing_overrides'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS cache_version_billing_store ON public.%I', t);
    END IF;
  END LOOP;
  IF to_regclass('public.billing_platform_offers') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_billing_ins_del ON public.billing_platform_offers;
    DROP TRIGGER IF EXISTS cache_version_billing_upd ON public.billing_platform_offers;
  END IF;
  IF to_regclass('public.merchant_offers') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_billing_store_ins_del ON public.merchant_offers;
    DROP TRIGGER IF EXISTS cache_version_billing_store_upd ON public.merchant_offers;
  END IF;
  IF to_regclass('public.merchant_menu_items') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_billing_store_item_id ON public.merchant_menu_items;
  END IF;
  IF to_regclass('public.cache_versions') IS NOT NULL THEN
    DELETE FROM public.cache_versions WHERE scope IN ('billing', 'billing_store');
  END IF;
END $$;

RESET lock_timeout;
RESET statement_timeout;
