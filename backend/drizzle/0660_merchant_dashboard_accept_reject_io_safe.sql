-- 0660: columns required for control-dashboard merchant accept/reject.
-- I/O-safe and idempotent:
--   • Each column is added only when information_schema says it is missing.
--   • New columns are nullable with no default, so PostgreSQL records metadata
--     and does not rewrite orders_food or merchant_stores.
--   • No backfill, no index, no CHECK, no table scan.
--   • lock_timeout fails fast instead of waiting on a busy table.
-- Safe to re-run. Apply in the Supabase SQL editor or the normal migration runner.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.orders_food') IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'acceptance_source'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN acceptance_source TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'accepted_by_label'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN accepted_by_label TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'cancelled_by_label'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN cancelled_by_label TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'cancelled_by_type'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN cancelled_by_type TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'cancellation_details'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN cancellation_details JSONB;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'prep_time_source'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN prep_time_source TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'prep_ready_by_at'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN prep_ready_by_at TIMESTAMPTZ;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'preparation_time_minutes'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN preparation_time_minutes INTEGER;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'prepared_late_minutes'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN prepared_late_minutes INTEGER;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'merchant_acceptance_deadline_at'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN merchant_acceptance_deadline_at TIMESTAMPTZ;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'merchant_acceptance_window_seconds'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN merchant_acceptance_window_seconds INTEGER;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'decision_device_id'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN decision_device_id TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders_food' AND column_name = 'decision_user_id'
  ) THEN
    ALTER TABLE public.orders_food ADD COLUMN decision_user_id TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.merchant_stores') IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'merchant_stores' AND column_name = 'food_categories'
  ) THEN
    ALTER TABLE public.merchant_stores ADD COLUMN food_categories TEXT[];
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.orders_food') IS NULL THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.orders_food'::regclass
      AND conname = 'orders_food_cancelled_by_type_check'
  ) THEN
    ALTER TABLE public.orders_food
      ADD CONSTRAINT orders_food_cancelled_by_type_check
      CHECK (
        cancelled_by_type IS NULL
        OR cancelled_by_type IN ('store', 'customer', 'system', 'rider', 'admin')
      );
  END IF;
END $$;

COMMENT ON COLUMN public.orders_food.acceptance_source IS
  'Canonical accept channel: DASH-MX-PORT (dashboard merchant portal), PARTNERSITE, MX-APP. Null = infer from accepted_by_label.';
