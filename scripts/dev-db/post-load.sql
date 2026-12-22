-- Local-only marker: harnesses refuse to write unless this table exists.
-- It never exists in production.
CREATE TABLE IF NOT EXISTS public.gm_local_dev_marker (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  note text NOT NULL DEFAULT 'local development database — synthetic data only'
);
INSERT INTO public.gm_local_dev_marker DEFAULT VALUES ON CONFLICT DO NOTHING;
