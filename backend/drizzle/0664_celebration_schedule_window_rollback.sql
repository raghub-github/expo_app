-- Rollback for 0664_celebration_schedule_window.sql
-- Drops only the window check. start and end columns stay, because earlier migrations added them.
SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE public.celebration_banners
  DROP CONSTRAINT IF EXISTS celebration_banners_window_chk;
