-- 0661: cache version counters + commission change triggers.
--
-- Why: commission rules are written by several apps (dashboard, partner site,
-- backend, SQL console). Only the backend could invalidate its own cache, so a
-- dashboard change reached cached readers only when their cache expired.
-- A per-scope counter, bumped by statement-level triggers on every table the
-- commission resolver reads, gives every reader a cheap "has anything changed?"
-- check (one indexed single-row read):
--   • money paths (order placement, commission snapshots, server pricing)
--     re-resolve whenever the version differs from the cached entry's;
--   • backend instances poll the counter and drop their display caches.
--
-- Safety:
--   • New small table, no backfill, no rewrite of existing tables.
--   • Triggers are AFTER … FOR EACH STATEMENT (one bump per statement, never
--     per row) and limited to the columns the resolver reads.
--   • The bump is an upsert, so a missing counter row heals itself.
--   • The trigger function is SECURITY DEFINER with a fixed search_path so
--     every writer role can bump the counter without UPDATE rights on it.
--   • RLS on, and no Data API access (anon/authenticated), per 0656.
--   • lock_timeout fails fast instead of queueing behind busy tables.
-- Idempotent: safe to re-run. Rollback: 0661_cache_versions_commission_rollback.sql

SET lock_timeout = '5s';
SET statement_timeout = '30s';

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

INSERT INTO public.cache_versions (scope) VALUES ('commission') ON CONFLICT (scope) DO NOTHING;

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
BEGIN
  -- Store-level rules (manual override, promotional): every change matters.
  IF to_regclass('public.merchant_store_commission_rules') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_commission_rules ON public.merchant_store_commission_rules;
    CREATE TRIGGER cache_version_commission_rules
      AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.merchant_store_commission_rules
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('commission');
  END IF;

  -- Subscriptions: only the columns the resolver reads.
  IF to_regclass('public.merchant_subscriptions') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_commission_subs_ins_del ON public.merchant_subscriptions;
    CREATE TRIGGER cache_version_commission_subs_ins_del
      AFTER INSERT OR DELETE OR TRUNCATE ON public.merchant_subscriptions
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('commission');
    DROP TRIGGER IF EXISTS cache_version_commission_subs_upd ON public.merchant_subscriptions;
    CREATE TRIGGER cache_version_commission_subs_upd
      AFTER UPDATE OF store_id, plan_id, is_active, subscription_status, expiry_date, start_date
      ON public.merchant_subscriptions
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('commission');
  END IF;

  -- Plans: the commission benefit columns (and the name used in the label).
  IF to_regclass('public.merchant_plans') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_commission_plans_ins_del ON public.merchant_plans;
    CREATE TRIGGER cache_version_commission_plans_ins_del
      AFTER INSERT OR DELETE OR TRUNCATE ON public.merchant_plans
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('commission');
    DROP TRIGGER IF EXISTS cache_version_commission_plans_upd ON public.merchant_plans;
    CREATE TRIGGER cache_version_commission_plans_upd
      AFTER UPDATE OF commission_benefit_active, commission_percent_override, plan_name
      ON public.merchant_plans
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('commission');
  END IF;

  -- Global default (singleton).
  IF to_regclass('public.store_onboarding_commission_config') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS cache_version_commission_default ON public.store_onboarding_commission_config;
    CREATE TRIGGER cache_version_commission_default
      AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.store_onboarding_commission_config
      FOR EACH STATEMENT EXECUTE FUNCTION public.bump_cache_version('commission');
  END IF;
END $$;

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
