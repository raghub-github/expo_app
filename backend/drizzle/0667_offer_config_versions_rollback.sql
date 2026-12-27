-- Rollback for 0667. The backend treats a missing offer_config_versions table as
-- "no version available" and builds the offers carousel from the database on
-- every request (no shared entry), so rolling back is safe with the new code
-- deployed.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'billing_platform_offers',
    'billing_discounts',
    'merchant_offers',
    'merchant_offer_applicability',
    'geo_platform_offer_bindings',
    'geo_billing_discount_bindings'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS gm_offer_config_ins_del ON public.%I', t);
      EXECUTE format('DROP TRIGGER IF EXISTS gm_offer_config_upd ON public.%I', t);
    END IF;
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.gm_offer_config_changed();
DROP TABLE IF EXISTS public.offer_config_versions;
DROP FUNCTION IF EXISTS public.gm_offer_config_switch_moves_version();

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
