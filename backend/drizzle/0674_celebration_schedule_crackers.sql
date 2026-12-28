-- I/O-safe: add schedule and crackers columns only when missing.
SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS show_crackers boolean NOT NULL DEFAULT false;

ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS starts_at timestamptz;

ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS ends_at timestamptz;
