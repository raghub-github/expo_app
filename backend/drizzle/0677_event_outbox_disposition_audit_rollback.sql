-- Rollback of 0677. Refuses while any audit row exists: dropping the table
-- would erase the record of who suppressed or restored which event and why.
-- Decide what to do with those records first.
--
-- Puts event_outbox_disposition_guard back to its 0664 body (no restore path:
-- a suppressed event is permanent again) and removes the audit trigger, the
-- audit table and their functions.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
DECLARE
  n bigint;
BEGIN
  IF to_regclass('public.event_outbox_disposition_audit') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.event_outbox_disposition_audit' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'refusing to roll back 0677: % outbox disposition audit row(s) would be lost', n;
    END IF;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS event_outbox_disposition_audit ON public.event_outbox;
DROP FUNCTION IF EXISTS public.event_outbox_disposition_audit_write();
DROP TABLE IF EXISTS public.event_outbox_disposition_audit;
DROP FUNCTION IF EXISTS public.event_outbox_disposition_audit_append_only();

-- 0664's guard, unchanged.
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

RESET lock_timeout;
RESET statement_timeout;
