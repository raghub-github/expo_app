-- Same change as dashboard/drizzle/0662_celebration_schedule_window.sql
-- I/O-safe: keep start and end optional, and reject an end that is not after the start.
-- Safe to re-run. Existing banner times are left unchanged.
SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS starts_at timestamptz;

ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS ends_at timestamptz;

ALTER TABLE public.celebration_banners
  ALTER COLUMN starts_at DROP NOT NULL;

ALTER TABLE public.celebration_banners
  ALTER COLUMN ends_at DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'celebration_banners_window_chk'
      AND conrelid = 'public.celebration_banners'::regclass
  ) THEN
    ALTER TABLE public.celebration_banners
      ADD CONSTRAINT celebration_banners_window_chk
      CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at);
  END IF;
END $$;
