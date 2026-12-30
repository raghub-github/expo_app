# KOT print engine — rollout runbook

Nothing in this runbook has been done in production. Every step that changes production needs the owner's
approval first. Run the steps in order and do not skip a check. If a check fails, stop and use
[Disable](#disable) or [Rollback and forward recovery](#rollback-and-forward-recovery).

## What changes, and what does not

- Acceptance, payment, refund and settlement code paths are unchanged. The only database hook on orders is an
  `AFTER INSERT / UPDATE OF order_status` trigger on `orders_food`. It is exception-safe: any error in it is
  logged as a warning, and the acceptance commits anyway.
- The engine has two parts. The **API** answers 503 `kot_print_engine_disabled` while the flag is off. The
  **sweep** is a 5-second tick inside the backend process, run under the backend's existing tick lock so only
  one replica runs it at a time. There is no separate worker to deploy.
- **No backlog.** The trigger records a job only if the sweep has run in the last 10 minutes
  (`kot_print_engine_state`). So applying 0678 while the flag is off records nothing, and no jobs pile up to
  print later. Accepted orders that already exist are never backfilled.
- **30-minute window.** An automatic job that has not printed within 30 minutes does not print by itself. It
  waits for "Print now".
- **Pilot stores.** `KOT_PRINT_STORES` says which stores the engine serves: a list of store ids (`12,34`) or
  `all`. Unset, empty or invalid means **no store**, so switching the engine on never starts platform-wide
  printing by accident. Stores outside the list get no automatic jobs (trigger and reconcile) and their KOT API
  answers 503 `kot_print_engine_disabled`, as if the engine were off.

## 0. Preconditions (owner)

- [ ] PR merged with green CI. The `pg-integration` job applies 0678 to a fresh database, rolls it back,
      re-applies it, applies it again and runs the KOT tests.
- [ ] A current database backup or point-in-time-recovery window confirmed.
- [ ] Decisions D9 (30-minute window) and D10 (no KOT for acceptances while the engine is off) confirmed
      ([KOT_ARCHITECTURE.md §7](KOT_ARCHITECTURE.md#7-owner-decisions)).
- [ ] A first trial store chosen, with someone on site who has the printer.
- [ ] Preferably, steps 2–4 rehearsed on an isolated staging database first (see [Staging](#staging)).

## 1. Deploy the code with the flag off

Deploy the backend and the Partner Site as usual. Leave `KOT_PRINT_ENGINE` unset.

Check:

- [ ] Any KOT route (for example the Partner Site page "Printing") reports that printing is not enabled. The
      backend answers 503 `kot_print_engine_disabled`.
- [ ] The backend log has no `kot print sweep tick started` line.
- [ ] Accepting an order works on the app and on the website, and the existing **Print KOT** button still
      prints and records its audit row.

Nothing else changes in this step. The new tables do not exist yet, and the code never reaches them while the
flag is off.

## 2. Read-only pre-checks

Run these against the target database in a read-only transaction:

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';

-- Not applied yet (expect NULL).
SELECT to_regclass('public.kot_print_jobs');

-- Columns the trigger and sweep read (expect 8 rows).
SELECT table_name, column_name FROM information_schema.columns
 WHERE table_schema = 'public'
   AND ((table_name = 'orders_food' AND column_name IN
         ('id','order_id','core_order_id','merchant_store_id','order_status','acceptance_source','accepted_at'))
     OR (table_name = 'orders_core' AND column_name = 'merchant_store_id'));

-- Long transactions holding orders_food (the trigger install needs a brief lock; expect no rows).
SELECT a.pid, now() - a.xact_start AS xact_age, l.mode
  FROM pg_locks l JOIN pg_stat_activity a USING (pid)
 WHERE l.relation = 'public.orders_food'::regclass AND a.xact_start < now() - interval '30 seconds';

ROLLBACK;
```

## 3. Apply 0678

Apply `backend/drizzle/0678_kot_print_engine.sql` with the project's usual procedure for hand-written SQL
migrations: run the whole file in order and stop at the first error (for psql, `-v ON_ERROR_STOP=1 -f`). Then
record it wherever applied migrations are tracked.

- The file is not one transaction. Every statement is idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`,
  `DROP … IF EXISTS`). If the run stops part-way, fix the cause and run the **whole file** again.
- `lock_timeout` is 5 s, so installing the triggers waits at most 5 s for `orders_food` and never queues
  acceptances behind it. If it times out, wait for a quiet moment and re-run.

Check (read-only):

```sql
-- 8 tables present, each with RLS on (expect 8 rows, all true).
SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r'
   AND (c.relname LIKE 'kot\_print\_%' OR c.relname LIKE 'store\_print\_%' OR c.relname = 'store_printers');
-- No grants to anon / authenticated (expect 0 rows).
SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
 WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')
   AND (table_name LIKE 'kot\_print\_%' OR table_name LIKE 'store\_print\_%' OR table_name = 'store_printers');

-- Two acceptance triggers on orders_food.
SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.orders_food'::regclass AND tgname LIKE 'gm_kot_%';

-- Engine off: no state row, no jobs (stays 0 after real acceptances).
SELECT count(*) FROM public.kot_print_engine_state;  -- 0
SELECT count(*) FROM public.kot_print_jobs;          -- 0
```

- [ ] After at least one real acceptance, `kot_print_jobs` is still 0, and that acceptance behaved as usual.

You can stop here safely for any length of time: with the flag off, nothing is recorded.

## 4. Turn the engine on

Set `KOT_PRINT_ENGINE=on` and `KOT_PRINT_STORES=<trial store id>` in the backend's production environment and
redeploy or restart the backend. Only that store is served. Use `all` only after the physical trial is accepted.
The Partner Site needs no new setting. Its server-side proxy uses the internal token and backend URL that other
Partner Site server routes already use. Neither is a `NEXT_PUBLIC_` variable, and neither is sent to the
browser.

Check, within a minute:

- [ ] The backend log shows `kot print sweep tick started`.
- [ ] The state row is fresh and lists only the trial store:
      `SELECT last_sweep_at, alive_since, store_ids, now() FROM public.kot_print_engine_state;`
      (`last_sweep_at` within the last few seconds; `store_ids` = the trial store).
- [ ] The Partner Site "Printing" page loads for the trial store (overview 200).
- [ ] No jobs were created for orders accepted **before** this step (no backfill):
      `SELECT count(*) FROM public.kot_print_jobs;` stays 0 until a new acceptance.

From now on, every food acceptance at a served store records exactly one automatic job. A served store without
a printer keeps its jobs waiting, and the app and website show a "no printer" banner. Those jobs never print by
themselves after 30 minutes. Other stores are untouched.

## 5. First store

Follow [PHYSICAL_PRINTER_TEST_CHECKLIST.md](PHYSICAL_PRINTER_TEST_CHECKLIST.md) and fill one
[HARDWARE_TEST_RECORD_TEMPLATE.md](HARDWARE_TEST_RECORD_TEMPLATE.md) per printer and path:

1. Register the printing phone or browser, add the printer, make it the default and send a test print.
2. If orders are accepted on the website or by auto-accept, turn on "Always allow" for the printer's device.
   The banner offers it.
3. Accept a real order and check the Manager and Kitchen KOTs, then check that no second copy prints.

## Monitoring

```sql
-- Jobs by status in the last 24 h.
SELECT status, status_reason, count(*) FROM public.kot_print_jobs
 WHERE created_at > now() - interval '24 hours' GROUP BY 1, 2 ORDER BY 3 DESC;

-- Duplicates (must always be 0; a unique index enforces it).
SELECT orders_core_id, count(*) FROM public.kot_print_jobs
 WHERE job_kind = 'AUTO_ACCEPT' GROUP BY 1 HAVING count(*) > 1;

-- Needs a person: uncertain or partly printed outcomes.
SELECT id, store_id, status, updated_at FROM public.kot_print_jobs
 WHERE status IN ('OUTCOME_UNKNOWN','PARTIALLY_PRINTED') ORDER BY updated_at DESC LIMIT 50;

-- Engine heartbeat age (more than 10 minutes means acceptances are not getting KOTs).
SELECT now() - last_sweep_at AS heartbeat_age FROM public.kot_print_engine_state;
```

## Disable

- **Whole platform:** set `KOT_PRINT_ENGINE` to anything other than `on` and redeploy. The API answers 503 and
  the sweep stops. Within 10 minutes the trigger stops recording jobs. Acceptances keep working throughout.
  Jobs recorded just before the switch-off do not print later by themselves (30-minute window).
- **Immediately, at the database:** drop the two acceptance triggers:

  ```sql
  DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_upd ON public.orders_food;
  DROP TRIGGER IF EXISTS gm_kot_enqueue_on_accept_ins ON public.orders_food;
  ```

  Re-install them later with `SELECT public.gm_kot_install_order_triggers();`.
- **One store:** remove it from `KOT_PRINT_STORES` and redeploy, or switch off automatic printing in that
  store's printing settings. The trigger then records no
  job for it, and manual reprints still work.

If the engine is turned on again, jobs less than 30 minutes old can still print. Older ones wait for
"Print now".

## Rollback and forward recovery

- **Before any job exists:** `backend/drizzle/0678_kot_print_engine_rollback.sql` drops the triggers,
  functions and tables. It refuses to run once any job or event exists, so print history is never dropped by
  accident.
- **After jobs exist:** do not roll back the tables. Disable instead (flag off, and drop the two triggers if
  needed). The tables are inert without the triggers and the sweep.
- **Migration stopped part-way:** fix the cause (usually a lock timeout) and re-run the whole file. Re-running
  is tested in CI (apply → rollback → re-apply → apply again).
- **Backend bug in the engine:** turn the flag off. The manual Print KOT button does not depend on the engine.
- **Trigger error:** acceptances are not affected. The warning `gm_kot_enqueue_auto_job: …` appears in the
  database log, and the sweep re-creates a missed job for an order accepted in the last 30 minutes.

## Staging

Rehearsed so far, locally on a disposable database built from the CI baseline schema (not production data):

- The migration applies, rolls back, re-applies and applies again cleanly.
- With the engine off, acceptances record no jobs. After the first sweep, only new acceptances do, with no
  backfill (`kot-print-db.pg.test.ts`, `kot-print-service.pg.test.ts`).
- Order-state cancellation, the 30-minute window, claims, leases, reprints and store isolation are covered by
  the same suites.

Not yet done: a rehearsal on an isolated staging environment (a separate database plus a backend and Partner
Site pointed at it). It is recommended before production. A local database is single-connection, so it does
not exercise real concurrency; only CI PostgreSQL does.
