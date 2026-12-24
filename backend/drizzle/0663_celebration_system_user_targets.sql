-- I/O-safe: retarget celebration banners from customers to dashboard system users.
-- Same change as dashboard/drizzle/0661_celebration_system_user_targets.sql.
-- Safe to re-run. Customer target rows are cleared because they cannot map to system users.

SET lock_timeout = '5s';
SET statement_timeout = '30s';

DO $$
BEGIN
  IF to_regclass('public.celebration_banner_targets') IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'celebration_banner_targets'
      AND column_name = 'customer_id'
  ) THEN
    DELETE FROM public.celebration_banner_targets;

    UPDATE public.celebration_banners
    SET is_active = false, updated_at = now()
    WHERE audience IN ('selected', 'individual')
      AND is_active = true;
  END IF;
END $$;

ALTER TABLE public.celebration_banner_targets
  ADD COLUMN IF NOT EXISTS system_user_id bigint;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'celebration_banner_targets'
      AND column_name = 'customer_id'
  ) THEN
    ALTER TABLE public.celebration_banner_targets
      DROP CONSTRAINT IF EXISTS celebration_banner_targets_pkey;
    ALTER TABLE public.celebration_banner_targets
      DROP CONSTRAINT IF EXISTS celebration_banner_targets_customer_id_fkey;
    DROP INDEX IF EXISTS public.celebration_banner_targets_customer_idx;
    ALTER TABLE public.celebration_banner_targets
      DROP COLUMN customer_id;
  END IF;
END $$;

ALTER TABLE public.celebration_banner_targets
  ALTER COLUMN system_user_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'celebration_banner_targets_system_user_id_fkey'
  ) THEN
    ALTER TABLE public.celebration_banner_targets
      ADD CONSTRAINT celebration_banner_targets_system_user_id_fkey
      FOREIGN KEY (system_user_id) REFERENCES public.system_users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'celebration_banner_targets_pkey'
  ) THEN
    ALTER TABLE public.celebration_banner_targets
      ADD CONSTRAINT celebration_banner_targets_pkey
      PRIMARY KEY (banner_id, system_user_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS celebration_banner_targets_system_user_idx
  ON public.celebration_banner_targets (system_user_id);
