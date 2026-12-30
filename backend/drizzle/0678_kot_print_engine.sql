-- 0678: KOT print engine — devices, printers, store print settings, remote-print
-- grants, print jobs, attempts and an append-only job event log, plus the
-- acceptance trigger that creates exactly one automatic print job per accepted
-- food order.
--
-- Why a database trigger: orders are accepted by four writers (backend
-- patchMerchantFoodOrderStatus — merchant app, auto-accept, acceptance-timeout;
-- the partner website's own route, which updates orders_food directly; the
-- dashboard; and future external order sources). The one place all of them
-- meet is the orders_food row. The trigger runs inside the accepting
-- transaction, so a job exists if and only if the acceptance commits, and it is
-- invisible to every device until then.
--
-- Safety:
--   * The trigger can never block or fail an acceptance: its body runs in an
--     exception block and only raises a WARNING on error. A backend sweep
--     creates any job the trigger missed (same idempotency key).
--   * One automatic job per order, ever: unique (orders_core_id) WHERE
--     job_kind = 'AUTO_ACCEPT', and a unique idempotency key.
--   * The job state machine, the immutable ticket snapshot and the monotonic
--     claim generation (fencing token) are enforced by a guard trigger, so no
--     writer can skip a state or reuse a stale claim.
--   * Every status change is recorded in kot_print_job_events (append-only).
--   * RLS on, no access for anon / authenticated. Only the backend (owner) and
--     the partner website's service role use these tables.
--   * No backlog while the engine is off: the trigger creates a job only while
--     the backend sweep is running (kot_print_engine_state.last_sweep_at within
--     the last 10 minutes). Applying this migration before the engine is turned
--     on, or leaving the engine off, creates no jobs that could print later.
--
-- Idempotent: safe to run again. Rollback: 0678_kot_print_engine_rollback.sql
-- (refuses while any print job exists).

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- ─── Devices ────────────────────────────────────────────────────────────────
-- A merchant device (phone, tablet, browser profile or local print agent)
-- registered for one store. A device signed into several stores has one row
-- per store. No pairing secrets are stored.
CREATE TABLE IF NOT EXISTS public.store_print_devices (
  id                   bigserial PRIMARY KEY,
  store_id             bigint      NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
  device_id            text        NOT NULL,
  platform             text        NOT NULL,
  app_version          text,
  device_name          text,
  capabilities         jsonb       NOT NULL DEFAULT '{}'::jsonb,
  push_token           text,
  registered_by_user   text,
  registered_by_staff  bigint,
  first_seen_at        timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at    timestamptz,
  last_print_at        timestamptz,
  revoked_at           timestamptz,
  revoked_by           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_print_devices_platform_chk
    CHECK (platform IN ('android', 'ios', 'web', 'agent', 'simulator')),
  CONSTRAINT store_print_devices_device_id_chk
    CHECK (length(btrim(device_id)) BETWEEN 8 AND 128),
  CONSTRAINT store_print_devices_store_device_uq UNIQUE (store_id, device_id)
);

-- ─── Printers ───────────────────────────────────────────────────────────────
-- A printer reachable from one host device. local_key is a device-side hash of
-- the printer's local address (Bluetooth address, IP, USB ids) so the same
-- printer is not registered twice; the address itself stays on the device.
CREATE TABLE IF NOT EXISTS public.store_printers (
  id                bigserial PRIMARY KEY,
  store_id          bigint      NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
  host_device_pk    bigint      NOT NULL REFERENCES public.store_print_devices(id) ON DELETE CASCADE,
  local_key         text        NOT NULL,
  display_name      text        NOT NULL,
  manufacturer      text,
  model             text,
  connection_type   text        NOT NULL,
  protocol          text        NOT NULL DEFAULT 'ESC_POS',
  paper_width_mm    smallint    NOT NULL DEFAULT 80,
  capabilities      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  status            text        NOT NULL DEFAULT 'UNKNOWN',
  status_detail     text,
  last_connected_at timestamptz,
  last_success_at   timestamptz,
  removed_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_printers_connection_chk CHECK (connection_type IN
    ('BLUETOOTH_CLASSIC', 'BLE', 'USB', 'NETWORK', 'SYSTEM_DIALOG', 'BROWSER', 'LOCAL_AGENT', 'SIMULATED')),
  CONSTRAINT store_printers_protocol_chk CHECK (protocol IN ('ESC_POS', 'SYSTEM_PRINT', 'UNKNOWN')),
  CONSTRAINT store_printers_width_chk CHECK (paper_width_mm IN (58, 80)),
  CONSTRAINT store_printers_status_chk CHECK (status IN ('CONNECTED', 'DISCONNECTED', 'ERROR', 'UNKNOWN')),
  CONSTRAINT store_printers_name_chk CHECK (length(btrim(display_name)) BETWEEN 1 AND 80),
  CONSTRAINT store_printers_local_key_chk CHECK (length(btrim(local_key)) BETWEEN 8 AND 128)
);

CREATE UNIQUE INDEX IF NOT EXISTS store_printers_host_local_uq
  ON public.store_printers (host_device_pk, local_key) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS store_printers_store_idx
  ON public.store_printers (store_id) WHERE removed_at IS NULL;

-- ─── Store print settings ───────────────────────────────────────────────────
-- A missing row means the defaults below (automatic KOT on, both tickets).
CREATE TABLE IF NOT EXISTS public.store_print_settings (
  store_id               bigint PRIMARY KEY REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
  auto_print_enabled     boolean     NOT NULL DEFAULT true,
  manager_ticket_enabled boolean     NOT NULL DEFAULT true,
  kitchen_ticket_enabled boolean     NOT NULL DEFAULT true,
  default_printer_id     bigint      REFERENCES public.store_printers(id) ON DELETE SET NULL,
  failover_policy        text        NOT NULL DEFAULT 'MANUAL',
  staff_can_reprint      boolean     NOT NULL DEFAULT false,
  updated_by             text,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_print_settings_ticket_chk CHECK (manager_ticket_enabled OR kitchen_ticket_enabled),
  CONSTRAINT store_print_settings_failover_chk CHECK (failover_policy IN ('MANUAL'))
);

-- ─── Remote-print grants ────────────────────────────────────────────────────
-- "Always allow this device to print orders accepted elsewhere for this store."
-- Revoking sets revoked_at; rows are never deleted (audit).
CREATE TABLE IF NOT EXISTS public.store_print_remote_grants (
  id              bigserial PRIMARY KEY,
  store_id        bigint      NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
  device_pk       bigint      NOT NULL REFERENCES public.store_print_devices(id) ON DELETE CASCADE,
  granted_by_user text        NOT NULL,
  granted_by_role text        NOT NULL,
  granted_by_staff bigint,
  granted_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  revoked_by      text,
  CONSTRAINT store_print_remote_grants_role_chk CHECK (granted_by_role IN ('OWNER', 'MANAGER'))
);

CREATE UNIQUE INDEX IF NOT EXISTS store_print_remote_grants_active_uq
  ON public.store_print_remote_grants (store_id, device_pk) WHERE revoked_at IS NULL;

-- ─── Print jobs ─────────────────────────────────────────────────────────────
-- orders_core_id / orders_food_id carry no foreign key on purpose: print
-- history must survive if an order row is ever removed.
CREATE TABLE IF NOT EXISTS public.kot_print_jobs (
  id                    bigserial PRIMARY KEY,
  store_id              bigint      NOT NULL REFERENCES public.merchant_stores(id) ON DELETE CASCADE,
  orders_core_id        bigint,
  orders_food_id        bigint,
  job_kind              text        NOT NULL,
  trigger_source        text        NOT NULL,
  idempotency_key       text        NOT NULL,
  reprint_of_job_id     bigint      REFERENCES public.kot_print_jobs(id),
  tickets               text[]      NOT NULL,
  pending_tickets       text[]      NOT NULL,
  tickets_done          text[]      NOT NULL DEFAULT '{}',
  snapshot              jsonb,
  snapshot_version      smallint,
  snapshot_at           timestamptz,
  target_printer_id     bigint      REFERENCES public.store_printers(id) ON DELETE SET NULL,
  target_device_pk      bigint      REFERENCES public.store_print_devices(id) ON DELETE SET NULL,
  accepted_on_device_id text,
  -- "Print once" approval of a remote print by an owner or manager (see WAITING_FOR_APPROVAL).
  remote_approved_by    text,
  remote_approved_at    timestamptz,
  status                text        NOT NULL DEFAULT 'CREATED',
  status_reason         text,
  claim_generation      integer     NOT NULL DEFAULT 0,
  claimed_by_device_pk  bigint      REFERENCES public.store_print_devices(id) ON DELETE SET NULL,
  lease_expires_at      timestamptz,
  requested_by_user     text,
  requested_by_role     text,
  requested_by_staff    bigint,
  created_at            timestamptz NOT NULL DEFAULT now(),
  routed_at             timestamptz,
  claimed_at            timestamptz,
  dispatch_started_at   timestamptz,
  finished_at           timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kot_print_jobs_kind_chk CHECK (job_kind IN ('AUTO_ACCEPT', 'MANUAL_REPRINT', 'TEST_PRINT')),
  CONSTRAINT kot_print_jobs_status_chk CHECK (status IN (
    'CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL',
    'CLAIMED', 'DISPATCHING', 'TRANSPORT_WRITE_COMPLETED', 'PRINTER_ACKNOWLEDGED',
    'PARTIALLY_PRINTED', 'FAILED', 'OUTCOME_UNKNOWN', 'CANCELLED_BEFORE_DISPATCH', 'COMPLETED')),
  CONSTRAINT kot_print_jobs_tickets_chk CHECK (
    cardinality(tickets) BETWEEN 1 AND 2
    AND tickets <@ ARRAY['MANAGER', 'KITCHEN']::text[]
    AND pending_tickets <@ tickets
    AND tickets_done <@ tickets),
  CONSTRAINT kot_print_jobs_order_chk CHECK (job_kind = 'TEST_PRINT' OR orders_core_id IS NOT NULL),
  -- A manual print may reference the job it reprints; an order printed manually without an
  -- automatic job (automatic printing off, or accepted before this engine) has none.
  CONSTRAINT kot_print_jobs_reprint_chk CHECK (reprint_of_job_id IS NULL OR job_kind = 'MANUAL_REPRINT'),
  CONSTRAINT kot_print_jobs_idem_chk CHECK (length(btrim(idempotency_key)) BETWEEN 4 AND 160),
  CONSTRAINT kot_print_jobs_idem_uq UNIQUE (idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS kot_print_jobs_one_auto_per_order_uq
  ON public.kot_print_jobs (orders_core_id) WHERE job_kind = 'AUTO_ACCEPT';
CREATE INDEX IF NOT EXISTS kot_print_jobs_store_created_idx
  ON public.kot_print_jobs (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS kot_print_jobs_active_idx
  ON public.kot_print_jobs (store_id, status)
  WHERE status IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL', 'CLAIMED', 'DISPATCHING');
CREATE INDEX IF NOT EXISTS kot_print_jobs_target_device_idx
  ON public.kot_print_jobs (target_device_pk, status)
  WHERE status IN ('CREATED', 'WAITING_FOR_DEVICE', 'CLAIMED', 'DISPATCHING');
CREATE INDEX IF NOT EXISTS kot_print_jobs_order_idx
  ON public.kot_print_jobs (orders_core_id);

-- ─── Attempts ───────────────────────────────────────────────────────────────
-- One row per claim. A manual retry is a new attempt on the same job.
CREATE TABLE IF NOT EXISTS public.kot_print_job_attempts (
  id                  bigserial PRIMARY KEY,
  job_id              bigint      NOT NULL REFERENCES public.kot_print_jobs(id) ON DELETE CASCADE,
  attempt_no          integer     NOT NULL,
  claim_generation    integer     NOT NULL,
  device_pk           bigint      REFERENCES public.store_print_devices(id) ON DELETE SET NULL,
  printer_id          bigint      REFERENCES public.store_printers(id) ON DELETE SET NULL,
  initiated_by        text        NOT NULL,
  tickets_requested   text[]      NOT NULL,
  tickets_done        text[]      NOT NULL DEFAULT '{}',
  transport_state     text        NOT NULL DEFAULT 'CLAIMED',
  error_code          text,
  error_message       text,
  started_at          timestamptz NOT NULL DEFAULT now(),
  dispatch_started_at timestamptz,
  finished_at         timestamptz,
  CONSTRAINT kot_print_job_attempts_state_chk CHECK (transport_state IN (
    'CLAIMED', 'DISPATCHING', 'TRANSPORT_WRITE_COMPLETED', 'PRINTER_ACKNOWLEDGED',
    'PARTIAL', 'FAILED', 'OUTCOME_UNKNOWN', 'RELEASED_BEFORE_DISPATCH')),
  CONSTRAINT kot_print_job_attempts_no_uq UNIQUE (job_id, attempt_no),
  CONSTRAINT kot_print_job_attempts_gen_uq UNIQUE (job_id, claim_generation)
);

-- ─── Engine liveness ────────────────────────────────────────────────────────
-- One row, written by the backend sweep (KOT_PRINT_ENGINE=on). The acceptance
-- trigger creates jobs only while last_sweep_at is recent; the sweep repairs
-- missed acceptances only since alive_since (start of the current run without a
-- gap over 10 minutes), so turning the engine on never prints older orders.
CREATE TABLE IF NOT EXISTS public.kot_print_engine_state (
  id             boolean     PRIMARY KEY DEFAULT true CHECK (id),
  last_sweep_at  timestamptz NOT NULL,
  alive_since    timestamptz NOT NULL,
  store_ids      bigint[]
);
-- Stores the engine serves (backend setting KOT_PRINT_STORES, written by every sweep):
-- NULL = every store, an array = only those stores ('{}' = none).
ALTER TABLE public.kot_print_engine_state ADD COLUMN IF NOT EXISTS store_ids bigint[];

-- ─── Job event log (append-only) ────────────────────────────────────────────
-- job_id carries no foreign key so the log outlives the job row.
CREATE TABLE IF NOT EXISTS public.kot_print_job_events (
  id               bigserial PRIMARY KEY,
  job_id           bigint      NOT NULL,
  store_id         bigint      NOT NULL,
  prev_status      text,
  new_status       text        NOT NULL,
  claim_generation integer     NOT NULL,
  actor_type       text        NOT NULL,
  actor_id         text,
  device_pk        bigint,
  reason           text,
  db_user          text        NOT NULL DEFAULT current_user,
  at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kot_print_job_events_job_idx ON public.kot_print_job_events (job_id, id);
CREATE INDEX IF NOT EXISTS kot_print_job_events_store_idx ON public.kot_print_job_events (store_id, at DESC);

CREATE OR REPLACE FUNCTION public.kot_print_job_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'kot_print_job_events is append-only (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END
$$;

DROP TRIGGER IF EXISTS kot_print_job_events_append_only ON public.kot_print_job_events;
CREATE TRIGGER kot_print_job_events_append_only
  BEFORE UPDATE OR DELETE ON public.kot_print_job_events
  FOR EACH ROW EXECUTE FUNCTION public.kot_print_job_events_append_only();
DROP TRIGGER IF EXISTS kot_print_job_events_no_truncate ON public.kot_print_job_events;
CREATE TRIGGER kot_print_job_events_no_truncate
  BEFORE TRUNCATE ON public.kot_print_job_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.kot_print_job_events_append_only();

-- ─── Job guard: state machine, immutable fields, fencing ────────────────────
-- Allowed status transitions. Staying in the same status is always allowed
-- (lease extension, progress within DISPATCHING, routing details).
-- OUTCOME_UNKNOWN may move to TRANSPORT_WRITE_COMPLETED / PRINTER_ACKNOWLEDGED only
-- on late evidence from the device that held the claim (the backend checks the
-- claim generation), so a slow device's report is recorded at the same strength
-- as a timely one.
CREATE OR REPLACE FUNCTION public.kot_print_job_transition_ok(p_from text, p_to text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT p_from = p_to OR CASE p_from
    WHEN 'CREATED' THEN p_to IN ('WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL', 'CLAIMED', 'CANCELLED_BEFORE_DISPATCH')
    WHEN 'WAITING_FOR_PRINTER' THEN p_to IN ('CREATED', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL', 'CANCELLED_BEFORE_DISPATCH')
    WHEN 'WAITING_FOR_DEVICE' THEN p_to IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_APPROVAL', 'CLAIMED', 'CANCELLED_BEFORE_DISPATCH')
    WHEN 'WAITING_FOR_APPROVAL' THEN p_to IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'CANCELLED_BEFORE_DISPATCH')
    WHEN 'CLAIMED' THEN p_to IN ('DISPATCHING', 'CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'FAILED', 'CANCELLED_BEFORE_DISPATCH')
    WHEN 'DISPATCHING' THEN p_to IN ('TRANSPORT_WRITE_COMPLETED', 'PRINTER_ACKNOWLEDGED', 'PARTIALLY_PRINTED', 'FAILED', 'OUTCOME_UNKNOWN')
    WHEN 'TRANSPORT_WRITE_COMPLETED' THEN p_to IN ('PRINTER_ACKNOWLEDGED', 'COMPLETED')
    WHEN 'PRINTER_ACKNOWLEDGED' THEN p_to IN ('COMPLETED')
    WHEN 'PARTIALLY_PRINTED' THEN p_to IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'COMPLETED')
    WHEN 'FAILED' THEN p_to IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'COMPLETED')
    WHEN 'OUTCOME_UNKNOWN' THEN p_to IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'TRANSPORT_WRITE_COMPLETED', 'PRINTER_ACKNOWLEDGED', 'COMPLETED')
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.kot_print_jobs_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Allowed only as a cascade from merchant_stores (trigger depth > 1).
    IF pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'kot_print_jobs %: print jobs are kept as history and cannot be deleted', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.store_id IS DISTINCT FROM OLD.store_id
     OR NEW.orders_core_id IS DISTINCT FROM OLD.orders_core_id
     OR NEW.orders_food_id IS DISTINCT FROM OLD.orders_food_id
     OR NEW.job_kind IS DISTINCT FROM OLD.job_kind
     OR NEW.trigger_source IS DISTINCT FROM OLD.trigger_source
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.reprint_of_job_id IS DISTINCT FROM OLD.reprint_of_job_id
     OR NEW.tickets IS DISTINCT FROM OLD.tickets
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'kot_print_jobs %: identity fields cannot change', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD.snapshot IS NOT NULL AND (
       NEW.snapshot IS DISTINCT FROM OLD.snapshot
       OR NEW.snapshot_version IS DISTINCT FROM OLD.snapshot_version
       OR NEW.snapshot_at IS DISTINCT FROM OLD.snapshot_at) THEN
    RAISE EXCEPTION 'kot_print_jobs %: the ticket snapshot is immutable once written', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.claim_generation < OLD.claim_generation THEN
    RAISE EXCEPTION 'kot_print_jobs %: claim generation cannot go back (% -> %)', OLD.id, OLD.claim_generation, NEW.claim_generation
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NOT (OLD.tickets_done <@ NEW.tickets_done) THEN
    RAISE EXCEPTION 'kot_print_jobs %: a ticket recorded as printed cannot be un-recorded', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NOT public.kot_print_job_transition_ok(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'kot_print_jobs %: status % -> % is not allowed', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- Fencing: the claim generation changes only on a new claim, by exactly one.
  -- Every device report carries the generation it claimed with, so a device
  -- whose claim was released can never move the job again.
  IF (NEW.status = 'CLAIMED' AND OLD.status <> 'CLAIMED')
     <> (NEW.claim_generation <> OLD.claim_generation) THEN
    RAISE EXCEPTION 'kot_print_jobs %: the claim generation changes only on a new claim', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'CLAIMED' AND OLD.status <> 'CLAIMED' THEN
    IF NEW.claim_generation <> OLD.claim_generation + 1 THEN
      RAISE EXCEPTION 'kot_print_jobs %: a claim must advance the claim generation by one', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.snapshot IS NULL THEN
      RAISE EXCEPTION 'kot_print_jobs %: cannot claim a job without its ticket snapshot', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.claimed_by_device_pk IS NULL OR NEW.lease_expires_at IS NULL THEN
      RAISE EXCEPTION 'kot_print_jobs %: a claim needs a device and a lease', OLD.id
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  -- COMPLETED means every ticket of the job is on paper (reported by the device
  -- or confirmed by a person); the backend records that in tickets_done.
  IF NEW.status = 'COMPLETED' AND NOT (NEW.tickets <@ NEW.tickets_done) THEN
    RAISE EXCEPTION 'kot_print_jobs %: COMPLETED needs every ticket recorded as printed', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS kot_print_jobs_guard ON public.kot_print_jobs;
CREATE TRIGGER kot_print_jobs_guard
  BEFORE UPDATE OR DELETE ON public.kot_print_jobs
  FOR EACH ROW EXECUTE FUNCTION public.kot_print_jobs_guard();

-- ─── Job event writer ───────────────────────────────────────────────────────
-- Actor comes from transaction-local settings the backend sets
-- (gm.kot_actor_type, gm.kot_actor_id, gm.kot_device_pk, gm.kot_reason);
-- without them the actor is recorded as SYSTEM (e.g. the acceptance trigger).
CREATE OR REPLACE FUNCTION public.kot_print_jobs_event_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_type text := nullif(btrim(coalesce(current_setting('gm.kot_actor_type', true), '')), '');
  v_actor_id   text := nullif(btrim(coalesce(current_setting('gm.kot_actor_id', true), '')), '');
  v_device     text := nullif(btrim(coalesce(current_setting('gm.kot_device_pk', true), '')), '');
  v_reason     text := nullif(btrim(coalesce(current_setting('gm.kot_reason', true), '')), '');
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.status IS NOT DISTINCT FROM NEW.status
     AND OLD.claim_generation IS NOT DISTINCT FROM NEW.claim_generation THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.kot_print_job_events
    (job_id, store_id, prev_status, new_status, claim_generation, actor_type, actor_id, device_pk, reason)
  VALUES (
    NEW.id, NEW.store_id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
    NEW.status, NEW.claim_generation,
    coalesce(v_actor_type, 'SYSTEM'), v_actor_id,
    CASE WHEN v_device ~ '^[0-9]{1,18}$' THEN v_device::bigint END,
    coalesce(v_reason, NEW.status_reason));
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS kot_print_jobs_event_write ON public.kot_print_jobs;
CREATE TRIGGER kot_print_jobs_event_write
  AFTER INSERT OR UPDATE ON public.kot_print_jobs
  FOR EACH ROW EXECUTE FUNCTION public.kot_print_jobs_event_write();

-- ─── Acceptance trigger ─────────────────────────────────────────────────────
-- Creates the one automatic print job (status CREATED, no snapshot yet) when an
-- orders_food row first becomes ACCEPTED. Routing to a printer and building the
-- immutable ticket snapshot happen in the backend after commit.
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

-- Installs the acceptance triggers when orders_food exists (always in
-- production; the CI schema fixture has it too). Safe to call repeatedly.
CREATE OR REPLACE FUNCTION public.gm_kot_install_order_triggers()
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF to_regclass('public.orders_food') IS NULL THEN
    RAISE NOTICE 'gm_kot_install_order_triggers: orders_food not found; acceptance triggers not installed';
    RETURN false;
  END IF;
  EXECUTE 'DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_upd ON public.orders_food';
  EXECUTE 'CREATE TRIGGER gm_kot_enqueue_on_accept_upd
             AFTER UPDATE OF order_status ON public.orders_food
             FOR EACH ROW
             WHEN (upper(btrim(coalesce(NEW.order_status, ''''))) = ''ACCEPTED''
                   AND upper(btrim(coalesce(OLD.order_status, ''''))) <> ''ACCEPTED'')
             EXECUTE FUNCTION public.gm_kot_enqueue_auto_job()';
  EXECUTE 'DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_ins ON public.orders_food';
  EXECUTE 'CREATE TRIGGER gm_kot_enqueue_on_accept_ins
             AFTER INSERT ON public.orders_food
             FOR EACH ROW
             WHEN (upper(btrim(coalesce(NEW.order_status, ''''))) = ''ACCEPTED'')
             EXECUTE FUNCTION public.gm_kot_enqueue_auto_job()';
  RETURN true;
END
$$;

SELECT public.gm_kot_install_order_triggers();

-- ─── Access ─────────────────────────────────────────────────────────────────
ALTER TABLE public.store_print_devices       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_printers            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_print_settings      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_print_remote_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kot_print_jobs            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kot_print_job_attempts    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kot_print_job_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kot_print_engine_state    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.store_print_devices, public.store_printers, public.store_print_settings,
  public.store_print_remote_grants, public.kot_print_jobs, public.kot_print_job_attempts,
  public.kot_print_job_events, public.kot_print_engine_state FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.store_print_devices_id_seq, public.store_printers_id_seq,
  public.store_print_remote_grants_id_seq, public.kot_print_jobs_id_seq,
  public.kot_print_job_attempts_id_seq, public.kot_print_job_events_id_seq FROM PUBLIC;
REVOKE ALL ON FUNCTION public.kot_print_job_events_append_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.kot_print_jobs_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.kot_print_jobs_event_write() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_kot_enqueue_auto_job() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.gm_kot_install_order_triggers() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.kot_print_job_transition_ok(text, text) FROM PUBLIC;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.store_print_devices, public.store_printers, public.store_print_settings,
        public.store_print_remote_grants, public.kot_print_jobs, public.kot_print_job_attempts,
        public.kot_print_job_events, public.kot_print_engine_state FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE public.store_print_devices_id_seq, public.store_printers_id_seq,
        public.store_print_remote_grants_id_seq, public.kot_print_jobs_id_seq,
        public.kot_print_job_attempts_id_seq, public.kot_print_job_events_id_seq FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.kot_print_job_events_append_only(), public.kot_print_jobs_guard(),
        public.kot_print_jobs_event_write(), public.gm_kot_enqueue_auto_job(),
        public.gm_kot_install_order_triggers(), public.kot_print_job_transition_ok(text, text) FROM %I', r);
    END IF;
  END LOOP;
END
$$;

RESET lock_timeout;
RESET statement_timeout;
