-- Rollback for 0683_kot_ticket_printers.sql: back to one automatic job per order (0678).
-- Refuses while any order has two automatic jobs: the 0678 unique index could not be built and
-- print history is never deleted. Idempotent.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.kot_print_jobs WHERE job_kind = 'AUTO_ACCEPT'
              GROUP BY orders_core_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION '0683 rollback refused: some orders have separate merchant and kitchen jobs (print history). Set both ticket printers back to the default instead.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS kot_print_jobs_one_auto_per_order_uq
  ON public.kot_print_jobs (orders_core_id) WHERE job_kind = 'AUTO_ACCEPT';
DROP INDEX IF EXISTS public.kot_print_jobs_one_auto_manager_uq;
DROP INDEX IF EXISTS public.kot_print_jobs_one_auto_kitchen_uq;

-- The 0678 function, unchanged. Replaced before the columns it no longer reads are dropped.
CREATE OR REPLACE FUNCTION public.gm_kot_enqueue_auto_job()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_core    bigint;
  v_auto    boolean := true;
  v_mgr     boolean := true;
  v_kit     boolean := true;
  v_tickets text[];
BEGIN
  IF upper(btrim(coalesce(NEW.order_status, ''))) <> 'ACCEPTED' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND upper(btrim(coalesce(OLD.order_status, ''))) = 'ACCEPTED' THEN
    RETURN NULL;
  END IF;
  IF NEW.merchant_store_id IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    -- Engine off (no recent sweep): record nothing, so nothing can print later.
    -- Store not served (KOT_PRINT_STORES): likewise nothing.
    IF NOT EXISTS (SELECT 1 FROM public.kot_print_engine_state e
                    WHERE e.last_sweep_at > now() - interval '10 minutes'
                      AND (e.store_ids IS NULL OR NEW.merchant_store_id = ANY (e.store_ids))) THEN
      RETURN NULL;
    END IF;

    v_core := NEW.order_id;
    IF v_core IS NULL AND nullif(btrim(coalesce(NEW.core_order_id, '')), '') IS NOT NULL THEN
      SELECT oc.id INTO v_core FROM public.orders_core oc WHERE oc.order_id = NEW.core_order_id LIMIT 1;
    END IF;
    IF v_core IS NULL THEN
      RAISE WARNING 'gm_kot_enqueue_auto_job: orders_food % has no core order; no print job (sweep will retry)', NEW.id;
      RETURN NULL;
    END IF;

    SELECT s.auto_print_enabled, s.manager_ticket_enabled, s.kitchen_ticket_enabled
      INTO v_auto, v_mgr, v_kit
      FROM public.store_print_settings s
     WHERE s.store_id = NEW.merchant_store_id;
    IF NOT FOUND THEN
      v_auto := true; v_mgr := true; v_kit := true;
    END IF;
    IF NOT v_auto THEN
      RETURN NULL;
    END IF;

    v_tickets := ARRAY[]::text[];
    IF v_mgr THEN v_tickets := array_append(v_tickets, 'MANAGER'::text); END IF;
    IF v_kit THEN v_tickets := array_append(v_tickets, 'KITCHEN'::text); END IF;

    INSERT INTO public.kot_print_jobs
      (store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key,
       tickets, pending_tickets, status)
    VALUES
      (NEW.merchant_store_id, v_core, NEW.id, 'AUTO_ACCEPT',
       coalesce(nullif(btrim(coalesce(NEW.acceptance_source, '')), ''), 'unknown'),
       'auto:' || v_core, v_tickets, v_tickets, 'CREATED')
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- Never block an acceptance because of printing. The backend sweep creates
    -- the job later with the same idempotency key.
    RAISE WARNING 'gm_kot_enqueue_auto_job: orders_food %: % (%); acceptance kept, sweep will retry',
      NEW.id, SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END
$$;

ALTER TABLE public.store_print_settings DROP CONSTRAINT IF EXISTS store_print_settings_copies_chk;
ALTER TABLE public.store_print_settings
  DROP COLUMN IF EXISTS manager_printer_id,
  DROP COLUMN IF EXISTS kitchen_printer_id,
  DROP COLUMN IF EXISTS manager_copies,
  DROP COLUMN IF EXISTS kitchen_copies;

RESET lock_timeout;
RESET statement_timeout;
