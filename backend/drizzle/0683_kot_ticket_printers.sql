-- 0683: separate merchant and kitchen ticket printers, and copies per ticket.
--
-- Additive to 0678 (KOT print engine). Nothing prints because of this migration: the
-- engine is still gated by KOT_PRINT_ENGINE / KOT_PRINT_STORES in the backend.
--
--   store_print_settings.manager_printer_id / kitchen_printer_id
--     NULL = the default printer (or, with no default, the last connected one).
--   store_print_settings.manager_copies / kitchen_copies   1..3
--
-- When the two tickets go to different printers, an acceptance creates two automatic
-- jobs (MANAGER, KITCHEN) instead of one job with both tickets. The guard "one automatic
-- job per order" becomes "each ticket of an order is in at most one automatic job",
-- enforced by two partial unique indexes; for a single-printer store it is the same rule.
-- The new indexes are created before the old one is dropped, so there is no gap.
--
-- Idempotent. Rollback: 0683_kot_ticket_printers_rollback.sql.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

ALTER TABLE public.store_print_settings
  ADD COLUMN IF NOT EXISTS manager_printer_id bigint REFERENCES public.store_printers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS kitchen_printer_id bigint REFERENCES public.store_printers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS manager_copies smallint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS kitchen_copies smallint NOT NULL DEFAULT 1;

ALTER TABLE public.store_print_settings DROP CONSTRAINT IF EXISTS store_print_settings_copies_chk;
ALTER TABLE public.store_print_settings ADD CONSTRAINT store_print_settings_copies_chk
  CHECK (manager_copies BETWEEN 1 AND 3 AND kitchen_copies BETWEEN 1 AND 3);

CREATE UNIQUE INDEX IF NOT EXISTS kot_print_jobs_one_auto_manager_uq
  ON public.kot_print_jobs (orders_core_id)
  WHERE job_kind = 'AUTO_ACCEPT' AND 'MANAGER' = ANY (tickets);
CREATE UNIQUE INDEX IF NOT EXISTS kot_print_jobs_one_auto_kitchen_uq
  ON public.kot_print_jobs (orders_core_id)
  WHERE job_kind = 'AUTO_ACCEPT' AND 'KITCHEN' = ANY (tickets);
DROP INDEX IF EXISTS public.kot_print_jobs_one_auto_per_order_uq;

-- Same function as 0678 (same gates, same "never block an acceptance" handler) with the
-- two-printer case added. CREATE OR REPLACE keeps its owner and its revoked grants.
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
  v_split   boolean := false;
  v_source  text;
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

    SELECT s.auto_print_enabled, s.manager_ticket_enabled, s.kitchen_ticket_enabled,
           s.manager_ticket_enabled AND s.kitchen_ticket_enabled
             AND coalesce(s.manager_printer_id, s.default_printer_id)
                 IS DISTINCT FROM coalesce(s.kitchen_printer_id, s.default_printer_id)
      INTO v_auto, v_mgr, v_kit, v_split
      FROM public.store_print_settings s
     WHERE s.store_id = NEW.merchant_store_id;
    IF NOT FOUND THEN
      v_auto := true; v_mgr := true; v_kit := true; v_split := false;
    END IF;
    IF NOT v_auto THEN
      RETURN NULL;
    END IF;

    v_tickets := ARRAY[]::text[];
    IF v_mgr THEN v_tickets := array_append(v_tickets, 'MANAGER'::text); END IF;
    IF v_kit THEN v_tickets := array_append(v_tickets, 'KITCHEN'::text); END IF;

    v_source := coalesce(nullif(btrim(coalesce(NEW.acceptance_source, '')), ''), 'unknown');

    IF v_split THEN
      -- Two printers: one job per ticket, so one printer being away never holds back the other.
      INSERT INTO public.kot_print_jobs
        (store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key,
         tickets, pending_tickets, status)
      VALUES
        (NEW.merchant_store_id, v_core, NEW.id, 'AUTO_ACCEPT', v_source, 'auto:' || v_core,
         ARRAY['MANAGER']::text[], ARRAY['MANAGER']::text[], 'CREATED'),
        (NEW.merchant_store_id, v_core, NEW.id, 'AUTO_ACCEPT', v_source, 'auto:' || v_core || ':kitchen',
         ARRAY['KITCHEN']::text[], ARRAY['KITCHEN']::text[], 'CREATED')
      ON CONFLICT DO NOTHING;
    ELSE
      INSERT INTO public.kot_print_jobs
        (store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key,
         tickets, pending_tickets, status)
      VALUES
        (NEW.merchant_store_id, v_core, NEW.id, 'AUTO_ACCEPT', v_source,
         'auto:' || v_core, v_tickets, v_tickets, 'CREATED')
      ON CONFLICT DO NOTHING;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Never block an acceptance because of printing. The backend sweep creates
    -- the job later with the same idempotency key.
    RAISE WARNING 'gm_kot_enqueue_auto_job: orders_food %: % (%); acceptance kept, sweep will retry',
      NEW.id, SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END
$$;

RESET lock_timeout;
RESET statement_timeout;
