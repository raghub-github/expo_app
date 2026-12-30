-- Rollback for 0678_kot_print_engine.sql.
--
-- Removes the acceptance triggers first (so no new jobs appear), then the print
-- tables and functions. Refuses while any print job or job event exists: print
-- history is not thrown away by a rollback. To roll back after jobs exist,
-- disable automatic printing instead (drop the two orders_food triggers only):
--
--   DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_upd ON public.orders_food;
--   DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_ins ON public.orders_food;
--
-- Idempotent: safe to run again.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
BEGIN
  IF to_regclass('public.kot_print_jobs') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.kot_print_jobs) THEN
    RAISE EXCEPTION '0678 rollback refused: kot_print_jobs has rows (print history). Drop the orders_food acceptance triggers instead.';
  END IF;
  IF to_regclass('public.kot_print_job_events') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.kot_print_job_events) THEN
    RAISE EXCEPTION '0678 rollback refused: kot_print_job_events has rows (print history).';
  END IF;
END
$$;

DO $$
BEGIN
  IF to_regclass('public.orders_food') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_upd ON public.orders_food';
    EXECUTE 'DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_ins ON public.orders_food';
  END IF;
END
$$;

DROP FUNCTION IF EXISTS public.gm_kot_install_order_triggers();
DROP FUNCTION IF EXISTS public.gm_kot_enqueue_auto_job();

DROP TABLE IF EXISTS public.kot_print_job_attempts;
DROP TABLE IF EXISTS public.kot_print_jobs;
DROP TABLE IF EXISTS public.kot_print_job_events;
DROP TABLE IF EXISTS public.kot_print_engine_state;
DROP TABLE IF EXISTS public.store_print_remote_grants;
DROP TABLE IF EXISTS public.store_print_settings;
DROP TABLE IF EXISTS public.store_printers;
DROP TABLE IF EXISTS public.store_print_devices;

DROP FUNCTION IF EXISTS public.kot_print_jobs_event_write();
DROP FUNCTION IF EXISTS public.kot_print_jobs_guard();
DROP FUNCTION IF EXISTS public.kot_print_job_transition_ok(text, text);
DROP FUNCTION IF EXISTS public.kot_print_job_events_append_only();

RESET lock_timeout;
RESET statement_timeout;
