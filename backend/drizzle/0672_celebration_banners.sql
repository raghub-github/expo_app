-- Festival celebration banners shown to dashboard system users. Customer apps do not read these tables.
-- Server-only tables: RLS on, no anon/authenticated policies.
-- Idempotent. Rollback: 0672_celebration_banners_rollback.sql
-- Same schema as dashboard/drizzle/0658_celebration_banners.sql. First written as backend 0660 on the
-- dashboard celebrations branch; renumbered because 0660-0664 were already taken on main. Production got
-- these tables through the dashboard copies on 2026-12-24 (see GATIMITRA_MIGRATION_RECONCILIATION.md).

SET lock_timeout = '5s';
SET statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.celebration_banners (
  id bigserial PRIMARY KEY,
  festival_name text NOT NULL,
  message text NOT NULL,
  audience text NOT NULL,
  bg_color text NOT NULL DEFAULT '#3ECF8E',
  text_color text NOT NULL DEFAULT '#FFFFFF',
  is_active boolean NOT NULL DEFAULT true,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT celebration_banners_audience_chk
    CHECK (audience IN ('all', 'selected', 'individual')),
  CONSTRAINT celebration_banners_festival_name_chk
    CHECK (char_length(btrim(festival_name)) BETWEEN 1 AND 80),
  CONSTRAINT celebration_banners_message_chk
    CHECK (char_length(btrim(message)) BETWEEN 1 AND 240)
);

CREATE TABLE IF NOT EXISTS public.celebration_banner_targets (
  banner_id bigint NOT NULL REFERENCES public.celebration_banners(id) ON DELETE CASCADE,
  system_user_id bigint NOT NULL REFERENCES public.system_users(id) ON DELETE CASCADE,
  PRIMARY KEY (banner_id, system_user_id)
);

CREATE INDEX IF NOT EXISTS celebration_banners_active_created_idx
  ON public.celebration_banners (is_active, created_at DESC);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'celebration_banner_targets'
      AND column_name = 'system_user_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS celebration_banner_targets_system_user_idx
      ON public.celebration_banner_targets (system_user_id);
  END IF;
END $$;

ALTER TABLE public.celebration_banners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.celebration_banner_targets ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.celebration_banners FROM anon;
    REVOKE ALL ON TABLE public.celebration_banner_targets FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.celebration_banners FROM authenticated;
    REVOKE ALL ON TABLE public.celebration_banner_targets FROM authenticated;
  END IF;
END $$;
