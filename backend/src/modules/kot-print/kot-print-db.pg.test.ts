/**
 * KOT print engine database layer (migration 0678) on REAL PostgreSQL.
 *
 * Proves, with synthetic stores and orders only:
 *   - an order acceptance creates exactly one automatic print job, whichever writer accepts it
 *     (status update, insert already ACCEPTED, repeated or concurrent updates);
 *   - rejected / cancelled / never-accepted orders get no job; a job survives a later cancel;
 *   - store print settings (automatic printing off, one ticket only) are honoured;
 *   - a failure inside the print trigger never blocks or fails the acceptance;
 *   - the job state machine, claim fencing, immutable snapshot and print history are enforced
 *     by the database, and every status change lands in the append-only event log;
 *   - client roles (anon / authenticated) cannot read or write any print table.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/kot-print/kot-print-db.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";
/** PGlite (local harness) serves one connection; CI's PostgreSQL gets real concurrency. */
const POOL = Math.max(1, Number(process.env.KOT_PG_POOL ?? 6) || 6);

const RUN = `KP${Date.now().toString(36).toUpperCase()}`;

type Job = {
  id: string;
  store_id: string;
  orders_core_id: string | null;
  orders_food_id: string | null;
  job_kind: string;
  trigger_source: string;
  idempotency_key: string;
  tickets: string[];
  pending_tickets: string[];
  tickets_done: string[];
  status: string;
  claim_generation: number;
};

describe("KOT print engine database layer (0678) on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let parentPk = 0;
  let storePk = 0;
  let otherStorePk = 0;
  let devicePk = 0;
  let seq = 0;
  const corePks: number[] = [];

  const pgCode = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return String(err.code ?? err.message);
    }
  };

  /** A food order as checkout creates it: orders_core insert; its trigger creates orders_food (CREATED). */
  const newOrder = async (store = storePk) => {
    seq += 1;
    const orderIdText = `${RUN}${String(seq).padStart(3, "0")}`;
    const core = await sql.begin(async (tx) => {
      await tx`SET LOCAL search_path = public, extensions`;
      const [c] = await tx`
        INSERT INTO orders_core (order_id, order_type, merchant_store_id, merchant_parent_id,
          pickup_address_raw, pickup_lat, pickup_lon, drop_address_raw, drop_lat, drop_lon,
          current_status, grand_total, item_total, placed_at, checkout_metadata)
        VALUES (${orderIdText}, 'food', ${store}, ${parentPk},
          'Synthetic pickup', 22.5726, 88.3639, 'Synthetic drop', 22.58, 88.37,
          'CREATED', 250, 230, now(), '{}'::jsonb)
        RETURNING id`;
      return Number(c!.id);
    });
    corePks.push(core);
    const [f] = await sql`SELECT id, order_status FROM orders_food WHERE order_id = ${core}`;
    assert.ok(f, "orders_core insert trigger must create the orders_food row");
    return { core, food: Number(f.id), orderIdText };
  };

  const accept = (foodId: number, source = "merchant_app") =>
    sql`UPDATE orders_food SET order_status = 'ACCEPTED', accepted_at = now(), acceptance_source = ${source}
        WHERE id = ${foodId}`;

  const jobsFor = (core: number) =>
    sql<Job[]>`SELECT id, store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key,
                      tickets, pending_tickets, tickets_done, status, claim_generation
               FROM kot_print_jobs WHERE orders_core_id = ${core} ORDER BY id`;

  const snapshot = { v: 1, synthetic: true, store: { name: "Synthetic" }, items: [] };

  /** Moves a job through the guard the way the backend does (one statement per step). */
  const setStatus = (jobId: string, status: string, extra: Record<string, unknown> = {}) =>
    sql`UPDATE kot_print_jobs SET ${sql({ status, ...extra })} WHERE id = ${jobId}`;
  const claim = (jobId: string, gen: number) =>
    sql`UPDATE kot_print_jobs SET status = 'CLAIMED', claim_generation = ${gen},
          claimed_by_device_pk = ${devicePk}, lease_expires_at = now() + interval '30 seconds', claimed_at = now()
        WHERE id = ${jobId}`;
  const withSnapshot = (jobId: string) =>
    sql`UPDATE kot_print_jobs SET snapshot = ${sql.json(snapshot)}, snapshot_version = 1, snapshot_at = now()
        WHERE id = ${jobId} AND snapshot IS NULL`;

  before(async () => {
    sql = postgres(URL_, { max: POOL, prepare: false, onnotice: () => undefined });
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.kot_print_jobs') AS j`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(m?.j, "migration 0678 is not applied (kot_print_jobs missing)");
    // The acceptance trigger records jobs only while the engine sweep is alive (0678 liveness gate).
    await sql`INSERT INTO kot_print_engine_state (id, last_sweep_at, alive_since) VALUES (true, now(), now())
              ON CONFLICT (id) DO UPDATE SET last_sweep_at = now(), store_ids = NULL`;

    const [p] = await sql`
      INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`${RUN}-P`}, 'Synthetic Parent', 'Synthetic Owner', ${`9${String(Date.now()).slice(-9)}`})
      RETURNING id`;
    parentPk = Number(p!.id);
    const mkStore = async (suffix: string) => {
      const [s] = await sql`
        INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
                                     store_type, latitude, longitude)
        VALUES (${`${RUN}-${suffix}`}, ${parentPk}, 'Synthetic store', 'Synthetic address', 'Kolkata',
                'West Bengal', '700001', 'RESTAURANT', 22.5726, 88.3639)
        RETURNING id`;
      return Number(s!.id);
    };
    storePk = await mkStore("S1");
    otherStorePk = await mkStore("S2");
    const [d] = await sql`
      INSERT INTO store_print_devices (store_id, device_id, platform, device_name)
      VALUES (${storePk}, ${`${RUN}-device-a`}, 'simulator', 'Synthetic device A')
      RETURNING id`;
    devicePk = Number(d!.id);
  });

  after(async () => {
    if (!sql) return;
    try {
      for (const core of corePks) {
        await sql`DELETE FROM orders_food WHERE order_id = ${core}`;
        await sql`DELETE FROM orders_core WHERE id = ${core}`;
      }
      // Deleting the stores cascades to their print rows (the job guard allows a cascade).
      await sql`DELETE FROM merchant_stores WHERE parent_id = ${parentPk}`;
      await sql`DELETE FROM merchant_parents WHERE id = ${parentPk}`;
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  test("accepting an order creates exactly one automatic job with both tickets", async () => {
    const o = await newOrder();
    assert.equal((await jobsFor(o.core)).length, 0, "a placed (CREATED) order has no job");
    await accept(o.food, "merchant_app");
    const jobs = await jobsFor(o.core);
    assert.equal(jobs.length, 1);
    const j = jobs[0]!;
    assert.equal(j.job_kind, "AUTO_ACCEPT");
    assert.equal(j.status, "CREATED");
    assert.equal(j.idempotency_key, `auto:${o.core}`);
    assert.equal(Number(j.store_id), storePk);
    assert.equal(Number(j.orders_food_id), o.food);
    assert.equal(j.trigger_source, "merchant_app");
    assert.deepEqual(j.tickets, ["MANAGER", "KITCHEN"]);
    assert.deepEqual(j.pending_tickets, ["MANAGER", "KITCHEN"]);
    assert.deepEqual(j.tickets_done, []);
    assert.equal(j.claim_generation, 0);
    const ev = await sql`SELECT prev_status, new_status, actor_type FROM kot_print_job_events WHERE job_id = ${j.id}`;
    assert.deepEqual(ev.map((e) => [e.prev_status, e.new_status, e.actor_type]), [[null, "CREATED", "SYSTEM"]]);
  });

  test("repeated, later and unrelated updates never add a second automatic job", async () => {
    const o = await newOrder();
    await accept(o.food);
    await accept(o.food); // the same acceptance again (retry / second device / non-CAS writer)
    await sql`UPDATE orders_food SET customer_name = 'Synthetic rename', updated_at = now() WHERE id = ${o.food}`;
    await sql`UPDATE orders_food SET order_status = 'PREPARING', preparing_at = now() WHERE id = ${o.food}`;
    await sql`UPDATE orders_food SET order_status = 'READY_FOR_PICKUP' WHERE id = ${o.food}`;
    assert.equal((await jobsFor(o.core)).length, 1);
    // The database refuses a second automatic job for the same order outright.
    const dup = sql`INSERT INTO kot_print_jobs (store_id, orders_core_id, job_kind, trigger_source, idempotency_key,
                      tickets, pending_tickets)
                    VALUES (${storePk}, ${o.core}, 'AUTO_ACCEPT', 'test', ${`auto2:${o.core}`},
                      ARRAY['MANAGER'], ARRAY['MANAGER'])`;
    assert.equal(await pgCode(dup), "23505");
  });

  test("concurrent acceptances of one order create one job", async () => {
    const o = await newOrder();
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => accept(o.food, `writer_${i}`)),
    );
    assert.ok(results.every((r) => r.status === "fulfilled"), "no acceptance may fail because of printing");
    const jobs = await jobsFor(o.core);
    assert.equal(jobs.length, 1);
    assert.match(jobs[0]!.trigger_source, /^writer_\d$/);
  });

  test("concurrent acceptances of many orders create one job each", async () => {
    const orders = [];
    for (let i = 0; i < 6; i++) orders.push(await newOrder());
    await Promise.all(orders.flatMap((o) => [accept(o.food, "a"), accept(o.food, "b"), accept(o.food, "c")]));
    for (const o of orders) assert.equal((await jobsFor(o.core)).length, 1, `order ${o.core}`);
  });

  test("rejected, cancelled and never-accepted orders get no job", async () => {
    const rejected = await newOrder();
    await sql`UPDATE orders_food SET order_status = 'CANCELLED', rejected_reason = 'Synthetic reject',
                cancelled_at = now() WHERE id = ${rejected.food}`;
    const untouched = await newOrder();
    await sql`UPDATE orders_food SET customer_name = 'Still waiting' WHERE id = ${untouched.food}`;
    assert.equal((await jobsFor(rejected.core)).length, 0);
    assert.equal((await jobsFor(untouched.core)).length, 0);
  });

  test("an order cancelled after acceptance keeps its job as history", async () => {
    const o = await newOrder();
    await accept(o.food);
    await sql`UPDATE orders_food SET order_status = 'CANCELLED', cancelled_at = now() WHERE id = ${o.food}`;
    const jobs = await jobsFor(o.core);
    assert.equal(jobs.length, 1, "the database keeps the job; the backend cancels it before dispatch");
  });

  test("an order inserted already ACCEPTED (external source) gets one job", async () => {
    const o = await newOrder();
    // Simulates an importer that writes the food row in its accepted state: remove the CREATED row the
    // orders_core trigger made and insert an ACCEPTED one for the same core order.
    await sql`DELETE FROM orders_food WHERE id = ${o.food}`;
    const [f] = await sql`
      INSERT INTO orders_food (order_id, core_order_id, merchant_store_id, merchant_parent_id, order_status,
                               accepted_at, acceptance_source)
      VALUES (${o.core}, ${o.orderIdText}, ${storePk}, ${parentPk}, 'ACCEPTED', now(), 'external_pos_mock')
      RETURNING id`;
    const jobs = await jobsFor(o.core);
    assert.equal(jobs.length, 1);
    assert.equal(Number(jobs[0]!.orders_food_id), Number(f!.id));
    assert.equal(jobs[0]!.trigger_source, "external_pos_mock");
  });

  test("store settings: automatic printing off creates no job; one ticket only is honoured", async () => {
    try {
      await sql`INSERT INTO store_print_settings (store_id, auto_print_enabled) VALUES (${otherStorePk}, false)`;
      const off = await newOrder(otherStorePk);
      await accept(off.food);
      assert.equal((await jobsFor(off.core)).length, 0);

      await sql`UPDATE store_print_settings SET auto_print_enabled = true, manager_ticket_enabled = false
                WHERE store_id = ${otherStorePk}`;
      const kitchenOnly = await newOrder(otherStorePk);
      await accept(kitchenOnly.food);
      const jobs = await jobsFor(kitchenOnly.core);
      assert.equal(jobs.length, 1);
      assert.deepEqual(jobs[0]!.tickets, ["KITCHEN"]);

      const neither = sql`UPDATE store_print_settings SET kitchen_ticket_enabled = false WHERE store_id = ${otherStorePk}`;
      assert.equal(await pgCode(neither), "23514", "at least one ticket must stay enabled");
    } finally {
      await sql`DELETE FROM store_print_settings WHERE store_id = ${otherStorePk}`;
    }
  });

  test("a failure inside the print trigger never blocks the acceptance", async () => {
    const o = await newOrder();
    // Sabotage: make every print-job insert fail for this run's stores.
    await sql.unsafe(`
      CREATE OR REPLACE FUNCTION public.kot_test_sabotage_${RUN.toLowerCase()}() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic print failure'; END $$;
      CREATE TRIGGER kot_test_sabotage_${RUN.toLowerCase()} BEFORE INSERT ON public.kot_print_jobs
        FOR EACH ROW WHEN (NEW.store_id = ${storePk})
        EXECUTE FUNCTION public.kot_test_sabotage_${RUN.toLowerCase()}();`);
    try {
      await accept(o.food);
      const [row] = await sql`SELECT order_status FROM orders_food WHERE id = ${o.food}`;
      assert.equal(row!.order_status, "ACCEPTED", "the acceptance committed");
      assert.equal((await jobsFor(o.core)).length, 0, "no job, and no error surfaced to the accepting writer");
    } finally {
      await sql.unsafe(`
        DROP TRIGGER IF EXISTS kot_test_sabotage_${RUN.toLowerCase()} ON public.kot_print_jobs;
        DROP FUNCTION IF EXISTS public.kot_test_sabotage_${RUN.toLowerCase()}();`);
    }
  });

  test("engine off (no sweep for 10 minutes): acceptances record no job; back on: one job again", async () => {
    try {
      await sql`UPDATE kot_print_engine_state SET last_sweep_at = now() - interval '10 minutes 1 second'`;
      const off = await newOrder();
      await accept(off.food);
      const [row] = await sql`SELECT order_status FROM orders_food WHERE id = ${off.food}`;
      assert.equal(row!.order_status, "ACCEPTED", "the acceptance itself is unaffected");
      assert.equal((await jobsFor(off.core)).length, 0, "nothing recorded that could print later");
      await sql`DELETE FROM kot_print_engine_state`;
      const none = await newOrder();
      await accept(none.food);
      assert.equal((await jobsFor(none.core)).length, 0, "never started (no state row): no job");
    } finally {
      await sql`INSERT INTO kot_print_engine_state (id, last_sweep_at, alive_since) VALUES (true, now(), now())
                ON CONFLICT (id) DO UPDATE SET last_sweep_at = now()`;
    }
    const on = await newOrder();
    await accept(on.food);
    assert.equal((await jobsFor(on.core)).length, 1);
    assert.equal(await pgCode(sql`INSERT INTO kot_print_engine_state (id, last_sweep_at, alive_since) VALUES (false, now(), now())`), "23514",
      "a single row only");
  });

  test("pilot stores: the trigger records jobs only for stores in kot_print_engine_state.store_ids (NULL = all)", async () => {
    try {
      await sql`UPDATE kot_print_engine_state SET last_sweep_at = now(), store_ids = ARRAY[${storePk + 1000000}]::bigint[]`;
      const other = await newOrder();
      await accept(other.food);
      assert.equal((await jobsFor(other.core)).length, 0, "store not listed: no job");
      await sql`UPDATE kot_print_engine_state SET store_ids = '{}'::bigint[]`;
      const empty = await newOrder();
      await accept(empty.food);
      assert.equal((await jobsFor(empty.core)).length, 0, "empty list: no store");
      await sql`UPDATE kot_print_engine_state SET store_ids = ARRAY[${storePk}]::bigint[]`;
      const listed = await newOrder();
      await accept(listed.food);
      assert.equal((await jobsFor(listed.core)).length, 1, "listed store: one job");
    } finally {
      await sql`UPDATE kot_print_engine_state SET last_sweep_at = now(), store_ids = NULL`;
    }
  });

  test("state machine: only allowed transitions; claims need a snapshot and advance the fencing token", async () => {
    const o = await newOrder();
    await accept(o.food);
    const job = (await jobsFor(o.core))[0]!;

    assert.equal(await pgCode(setStatus(job.id, "COMPLETED")), "23001", "CREATED -> COMPLETED refused");
    assert.equal(await pgCode(setStatus(job.id, "DISPATCHING")), "23001", "CREATED -> DISPATCHING refused");
    // The guard trigger (23001) or the status CHECK (23514) refuses an unknown status.
    assert.match(await pgCode(setStatus(job.id, "PRINTED")), /^(23001|23514)$/, "unknown status refused");
    assert.equal(await pgCode(claim(job.id, 1)), "23001", "no claim without a snapshot");

    await withSnapshot(job.id);
    assert.equal(await pgCode(claim(job.id, 2)), "23001", "a claim must advance the generation by exactly one");
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET status = 'CLAIMED', claim_generation = 1 WHERE id = ${job.id}`),
      "23001",
      "a claim needs a device and a lease",
    );
    assert.equal(await pgCode(claim(job.id, 1)), "ok");
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET claim_generation = 2 WHERE id = ${job.id}`),
      "23001",
      "the generation only changes on a new claim",
    );
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET snapshot = '{"v":1,"tampered":true}'::jsonb WHERE id = ${job.id}`),
      "23001",
      "snapshot is immutable",
    );
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET tickets = ARRAY['KITCHEN'] WHERE id = ${job.id}`),
      "23001",
      "identity fields are immutable",
    );

    assert.equal(await pgCode(setStatus(job.id, "DISPATCHING", { dispatch_started_at: new Date().toISOString() })), "ok");
    // The manager ticket went out, then the printer failed: a partial print, recorded exactly.
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET status = 'PARTIALLY_PRINTED', tickets_done = ARRAY['MANAGER'],
                         pending_tickets = ARRAY['KITCHEN'] WHERE id = ${job.id}`),
      "ok",
    );
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET tickets_done = '{}' WHERE id = ${job.id}`),
      "23001",
      "a printed ticket cannot be un-recorded",
    );
    assert.equal(await pgCode(setStatus(job.id, "COMPLETED")), "23001", "COMPLETED needs every ticket printed");
    // Manual retry of the remaining ticket: back to CREATED, claimed again with generation 2.
    assert.equal(await pgCode(setStatus(job.id, "CREATED", { lease_expires_at: null })), "ok");
    assert.equal(await pgCode(claim(job.id, 2)), "ok");
    assert.equal(await pgCode(setStatus(job.id, "DISPATCHING")), "ok");
    assert.equal(
      await pgCode(sql`UPDATE kot_print_jobs SET status = 'TRANSPORT_WRITE_COMPLETED',
                         tickets_done = ARRAY['MANAGER','KITCHEN'], pending_tickets = '{}' WHERE id = ${job.id}`),
      "ok",
    );
    assert.equal(await pgCode(setStatus(job.id, "COMPLETED", { finished_at: new Date().toISOString() })), "ok");
    assert.equal(await pgCode(setStatus(job.id, "CREATED")), "23001", "COMPLETED is terminal");

    const ev = await sql`SELECT prev_status, new_status, claim_generation FROM kot_print_job_events
                         WHERE job_id = ${job.id} ORDER BY id`;
    assert.deepEqual(
      ev.map((e) => `${e.prev_status ?? "-"}>${e.new_status}@${e.claim_generation}`),
      [
        "->CREATED@0",
        "CREATED>CLAIMED@1",
        "CLAIMED>DISPATCHING@1",
        "DISPATCHING>PARTIALLY_PRINTED@1",
        "PARTIALLY_PRINTED>CREATED@1",
        "CREATED>CLAIMED@2",
        "CLAIMED>DISPATCHING@2",
        "DISPATCHING>TRANSPORT_WRITE_COMPLETED@2",
        "TRANSPORT_WRITE_COMPLETED>COMPLETED@2",
      ],
    );
  });

  test("an ambiguous dispatch cannot be re-dispatched or cancelled; only a person can resolve it", async () => {
    const o = await newOrder();
    await accept(o.food);
    const job = (await jobsFor(o.core))[0]!;
    await withSnapshot(job.id);
    await claim(job.id, 1);
    await setStatus(job.id, "DISPATCHING");
    assert.equal(await pgCode(setStatus(job.id, "OUTCOME_UNKNOWN")), "ok");
    assert.equal(await pgCode(setStatus(job.id, "CLAIMED")), "23001", "no direct re-claim from OUTCOME_UNKNOWN");
    assert.equal(await pgCode(setStatus(job.id, "DISPATCHING")), "23001", "no blind re-dispatch");
    assert.equal(await pgCode(setStatus(job.id, "CANCELLED_BEFORE_DISPATCH")), "23001", "it may have printed");
    assert.equal(await pgCode(setStatus(job.id, "TRANSPORT_WRITE_COMPLETED")), "ok", "late evidence from the claim holder");
    assert.equal(await pgCode(setStatus(job.id, "OUTCOME_UNKNOWN")), "23001", "evidence is never taken back");
  });

  test("cancelling before dispatch is terminal", async () => {
    const o = await newOrder();
    await accept(o.food);
    const job = (await jobsFor(o.core))[0]!;
    assert.equal(await pgCode(setStatus(job.id, "WAITING_FOR_PRINTER")), "ok");
    assert.equal(await pgCode(setStatus(job.id, "CANCELLED_BEFORE_DISPATCH", { status_reason: "ORDER_CANCELLED" })), "ok");
    assert.equal(await pgCode(setStatus(job.id, "CREATED")), "23001");
  });

  test("the actor recorded in the event log comes from the transaction settings", async () => {
    const o = await newOrder();
    await accept(o.food);
    const job = (await jobsFor(o.core))[0]!;
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('gm.kot_actor_type', 'USER', true), set_config('gm.kot_actor_id', 'synthetic-user', true),
                      set_config('gm.kot_device_pk', ${String(devicePk)}, true), set_config('gm.kot_reason', 'manager approved', true)`;
      await tx`UPDATE kot_print_jobs SET status = 'WAITING_FOR_APPROVAL' WHERE id = ${job.id}`;
    });
    const [ev] = await sql`SELECT actor_type, actor_id, device_pk, reason FROM kot_print_job_events
                           WHERE job_id = ${job.id} AND new_status = 'WAITING_FOR_APPROVAL'`;
    assert.equal(ev!.actor_type, "USER");
    assert.equal(ev!.actor_id, "synthetic-user");
    assert.equal(Number(ev!.device_pk), devicePk);
    assert.equal(ev!.reason, "manager approved");
  });

  test("print history cannot be deleted or rewritten", async () => {
    const o = await newOrder();
    await accept(o.food);
    const job = (await jobsFor(o.core))[0]!;
    assert.equal(await pgCode(sql`DELETE FROM kot_print_jobs WHERE id = ${job.id}`), "23001");
    assert.equal(await pgCode(sql`UPDATE kot_print_job_events SET reason = 'x' WHERE job_id = ${job.id}`), "23001");
    assert.equal(await pgCode(sql`DELETE FROM kot_print_job_events WHERE job_id = ${job.id}`), "23001");
  });

  test("one active printer per device key; one active remote grant per device", async () => {
    const add = (key: string) =>
      sql`INSERT INTO store_printers (store_id, host_device_pk, local_key, display_name, connection_type, paper_width_mm)
          VALUES (${storePk}, ${devicePk}, ${key}, 'Synthetic printer', 'SIMULATED', 58) RETURNING id`;
    const [p1] = await add(`${RUN}-key-1`);
    assert.equal(await pgCode(add(`${RUN}-key-1`)), "23505");
    await sql`UPDATE store_printers SET removed_at = now() WHERE id = ${p1!.id}`;
    assert.equal(await pgCode(add(`${RUN}-key-1`)), "ok", "a removed printer can be paired again");
    assert.equal(
      await pgCode(sql`INSERT INTO store_printers (store_id, host_device_pk, local_key, display_name, connection_type, paper_width_mm)
                       VALUES (${storePk}, ${devicePk}, ${`${RUN}-key-2`}, 'Wide', 'SIMULATED', 76)`),
      "23514",
      "paper width is 58 or 80 mm",
    );
    const grant = () =>
      sql`INSERT INTO store_print_remote_grants (store_id, device_pk, granted_by_user, granted_by_role)
          VALUES (${storePk}, ${devicePk}, 'synthetic-owner', 'OWNER')`;
    assert.equal(await pgCode(grant()), "ok");
    assert.equal(await pgCode(grant()), "23505");
    await sql`UPDATE store_print_remote_grants SET revoked_at = now(), revoked_by = 'synthetic-owner'
              WHERE device_pk = ${devicePk} AND revoked_at IS NULL`;
    assert.equal(await pgCode(grant()), "ok", "a revoked grant can be granted again");
    assert.equal(
      await pgCode(sql`INSERT INTO store_print_remote_grants (store_id, device_pk, granted_by_user, granted_by_role)
                       VALUES (${storePk}, ${devicePk}, 'synthetic-staff', 'STAFF')`),
      "23514",
      "only an owner or manager can grant",
    );
  });

  test("client roles have no access to any print table", async () => {
    const tables = [
      "store_print_devices",
      "store_printers",
      "store_print_settings",
      "store_print_remote_grants",
      "kot_print_jobs",
      "kot_print_job_attempts",
      "kot_print_job_events",
      "kot_print_engine_state",
    ];
    const rows = await sql`
      SELECT r, t, p FROM unnest(${["anon", "authenticated"]}::text[]) r, unnest(${tables}::text[]) t,
        unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
      WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
        AND has_table_privilege(r, 'public.' || t, p)`;
    assert.deepEqual([...rows], []);
    const rls = await sql`SELECT relname FROM pg_class WHERE relname = ANY(${tables}) AND NOT relrowsecurity`;
    assert.deepEqual([...rls], [], "row level security is on for every print table");
    const [n] = await sql`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY(${tables}) AND relkind = 'r'`;
    assert.equal(n!.n, tables.length);
  });
});
