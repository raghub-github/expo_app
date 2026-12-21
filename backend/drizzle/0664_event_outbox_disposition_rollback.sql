-- Rollback of 0664. Refuses while any event is SUPPRESSED: dropping the columns
-- would erase the record of what was suppressed and why (and leave those rows
-- looking delivered). Decide what to do with those records first.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
DECLARE
  n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'event_outbox' AND column_name = 'disposition') THEN
    EXECUTE 'SELECT count(*) FROM public.event_outbox WHERE disposition = ''SUPPRESSED''' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION 'refusing to roll back 0664: % suppressed outbox event(s) would lose their record', n;
    END IF;
  END IF;
END
$$;

DROP TRIGGER IF EXISTS event_outbox_disposition_guard ON public.event_outbox;
DROP FUNCTION IF EXISTS public.event_outbox_disposition_guard();
ALTER TABLE public.event_outbox DROP CONSTRAINT IF EXISTS event_outbox_disposition_chk;
ALTER TABLE public.event_outbox
  DROP COLUMN IF EXISTS disposition_by,
  DROP COLUMN IF EXISTS disposition_at,
  DROP COLUMN IF EXISTS disposition_reason,
  DROP COLUMN IF EXISTS disposition;

RESET lock_timeout;
RESET statement_timeout;
