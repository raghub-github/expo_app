-- Add banner colors if 0658 already created the table without them.
ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS bg_color text NOT NULL DEFAULT '#3ECF8E';

ALTER TABLE public.celebration_banners
  ADD COLUMN IF NOT EXISTS text_color text NOT NULL DEFAULT '#FFFFFF';
