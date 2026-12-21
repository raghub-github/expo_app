-- 0664: record why an outbox event was closed — delivered or suppressed — and
-- make a suppressed event permanently undeliverable.
--
-- Until now an outbox row had only published_at: NULL = waiting, set = sent.
-- There was no way to close an event WITHOUT sending it (for example an old
-- customer notice that would be misleading if sent months late) while keeping
-- the record and saying so.
--
-- New columns (all NULL for existing rows; NULL disposition keeps its old
-- meaning: published_at set = delivered):
--   disposition         'DELIVERED' | 'SUPPRESSED'
--   disposition_reason  why (required for SUPPRESSED)
--   disposition_at      when
--   disposition_by      who or which procedure
--
-- Backward compatible by design: a SUPPRESSED row also has published_at set,
-- so every worker and relay version — old or new — that waits on
-- "published_at IS NULL" already skips it. No application change is needed.
--
-- Guard trigger (event_outbox_disposition_guard):
--   * suppressing is allowed only for a row that was never delivered
--     (published_at IS NULL before), must set published_at, reason, time and
--     actor, and must not change topic, payload, created_at, attempts or
--     last_error — the original record and its delivery history stay intact;
--   * a suppressed row can never be updated again (so it can never be re-queued
--     by clearing published_at) and never deleted.
-- The rollback refuses to run while suppressed rows exist, so the record of
-- what was suppressed cannot be dropped by accident.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

ALTER TABLE public.event_outbox
  ADD COLUMN IF NOT EXISTS disposition text,
  ADD COLUMN IF NOT EXISTS disposition_reason text,
  ADD COLUMN IF NOT EXISTS disposition_at timestamptz,
  ADD COLUMN IF NOT EXISTS disposition_by text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_outbox_disposition_chk'
                 AND conrelid = 'public.event_outbox'::regclass) THEN
    ALTER TABLE public.event_outbox
      ADD CONSTRAINT event_outbox_disposition_chk CHECK (
        disposition IS NULL
        OR (disposition = 'DELIVERED' AND published_at IS NOT NULL)
        OR (disposition = 'SUPPRESSED'
            AND published_at IS NOT NULL
            AND disposition_at IS NOT NULL
            AND length(btrim(coalesce(disposition_reason, ''))) > 0
            AND length(btrim(coalesce(disposition_by, ''))) > 0)
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.event_outbox_disposition_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.disposition = 'SUPPRESSED' THEN
      RAISE EXCEPTION 'event_outbox %: a suppressed event is kept as a record and cannot be deleted', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.disposition = 'SUPPRESSED' THEN
    RAISE EXCEPTION 'event_outbox %: a suppressed event cannot be changed or re-queued', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.disposition = 'SUPPRESSED' THEN
    IF OLD.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'event_outbox %: already delivered at %, cannot be marked suppressed', OLD.id, OLD.published_at
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.topic IS DISTINCT FROM OLD.topic
       OR NEW.payload IS DISTINCT FROM OLD.payload
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.attempts IS DISTINCT FROM OLD.attempts
       OR NEW.last_error IS DISTINCT FROM OLD.last_error THEN
      RAISE EXCEPTION 'event_outbox %: suppressing must not change the original event or its delivery history', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.event_outbox_disposition_guard() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_guard() FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.event_outbox_disposition_guard() FROM authenticated';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS event_outbox_disposition_guard ON public.event_outbox;
CREATE TRIGGER event_outbox_disposition_guard
  BEFORE UPDATE OR DELETE ON public.event_outbox
  FOR EACH ROW EXECUTE FUNCTION public.event_outbox_disposition_guard();

-- Session settings back to defaults (a pooled server connection must not keep them).
RESET lock_timeout;
RESET statement_timeout;
