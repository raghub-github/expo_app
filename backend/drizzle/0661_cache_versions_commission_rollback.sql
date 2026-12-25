-- Rollback for 0661. The backend treats a missing cache_versions table as
-- "versioning unavailable" and resolves money-path commission from the
-- database on every call, so rolling back is safe with the new code deployed.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

DROP TRIGGER IF EXISTS cache_version_commission_rules ON public.merchant_store_commission_rules;
DROP TRIGGER IF EXISTS cache_version_commission_subs_ins_del ON public.merchant_subscriptions;
DROP TRIGGER IF EXISTS cache_version_commission_subs_upd ON public.merchant_subscriptions;
DROP TRIGGER IF EXISTS cache_version_commission_plans_ins_del ON public.merchant_plans;
DROP TRIGGER IF EXISTS cache_version_commission_plans_upd ON public.merchant_plans;
DROP TRIGGER IF EXISTS cache_version_commission_default ON public.store_onboarding_commission_config;
DROP FUNCTION IF EXISTS public.bump_cache_version();
DROP TABLE IF EXISTS public.cache_versions;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
