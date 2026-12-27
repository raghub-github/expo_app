/**
 * W11-01 — rider assignment is protected by durable PostgreSQL concurrency control, verified on
 * REAL PostgreSQL through the real accept path (`acceptOrderForRider`), for food, parcel and ride.
 *
 * Deterministic interleavings: every accept takes `pg_advisory_xact_lock(riderId)` (§43 capacity
 * guard) at the start of its claim transaction, i.e. after its pre-check saw the order available.
 * The test holds those advisory keys from its own session, waits until every accept is parked on
 * them (pg_locks shows the waiters), changes the world, then releases:
 *
 *  1. several riders accept the same order at once → exactly one rider owns it, every other accept
 *     gets 409, and the service rows (orders_food.rider_id / orders_ride.assigned_rider_id) agree;
 *  2. the order is cancelled after the accept's pre-check but before its claim → the claim must
 *     not assign a rider to the cancelled order or move it out of `cancelled`.
 *
 * Gates that are not about concurrency are switched off by their own env flags
 * (RIDER_ELIGIBILITY_MODE=off, RIDER_ACCEPT_REVALIDATE_MODE=off). Local development database only
 * (gm_local_dev_marker); synthetic rows removed afterwards. Config rows the accept path reads
 * (assignment limits, assignment settings, food rider-accept flow) are inserted only when missing
 * and removed again.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";
import {
  cleanupOrderFixtures,
  createFixtureRiders,
  createOrderFixtures,
  orderFixtureTables,
  type FixtureKind,
  type FixtureState,
  type OrderFixture,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const FIXTURE_KINDS_USED: FixtureKind[] = ["food", "parcel", "ride"];
const FIXTURE_STATES_USED: FixtureState[] = ["placed", "preparing"];
const skip = await pgTestSkip(URL_, [
  ...orderFixtureTables({ kinds: FIXTURE_KINDS_USED, states: FIXTURE_STATES_USED }),
  // Config the accept path reads (the test inserts missing rows and removes them again).
  "platform_dispatch_assignment_settings",
  "platform_service_assignment_limits",
  "platform_service_rider_accept_flow",
  // Written or read on the awaited accept path (pre-check and claim transaction); the
  // post-accept side effects are fail-open and only log.
  "order_rider_dispatch_exclusions",
  "order_rider_assignment_events",
  "order_rider_assignments_current",
  "delivery_assignments",
]);

const RACERS = 3;
type Kind = "food" | "parcel" | "ride";

describe("W11-01 rider assignment under concurrency (real PostgreSQL)", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  const sets: OrderFixtureSet[] = [];
  let raceRiders: number[] = [];
  let cancelRiders: number[] = [];
  const insertedLimitIds: number[] = [];
  let insertedSettings = false;
  let insertedFoodFlow = false;
  let accept: typeof import("./rider.orders.service.js").acceptOrderForRider;

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      DATABASE_POOL_MAX: "10",
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
      REDIS_REALTIME_ENABLED: "false",
      RIDER_ELIGIBILITY_MODE: "off",
      RIDER_ACCEPT_REVALIDATE_MODE: "off",
    });

    // §43 capacity config (read by the claim transaction). Local schema-only DB has none.
    const [settings] = await sql<{ id: number }[]>`
      INSERT INTO platform_dispatch_assignment_settings (id, allow_cross_service_assignments, person_ride_exclusive_mode, is_active)
      VALUES (1, FALSE, TRUE, TRUE) ON CONFLICT (id) DO NOTHING RETURNING id`;
    insertedSettings = Boolean(settings);
    // Food rider-accept flow (read at accept time). Either mode admits PREPARING.
    const [flow] = await sql`SELECT 1 FROM platform_service_rider_accept_flow WHERE service_type = 'food'`;
    if (!flow) {
      await sql`INSERT INTO platform_service_rider_accept_flow (service_type, rider_accept_flow)
                VALUES ('food', 'after_merchant_accept')`;
      insertedFoodFlow = true;
    }
    for (const st of ["food", "parcel", "person_ride"]) {
      const [have] = await sql`SELECT 1 FROM platform_service_assignment_limits WHERE service_type = ${st} AND is_active`;
      if (have) continue;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO platform_service_assignment_limits (service_type, max_active_assignments, exclusive_mode, is_active)
        VALUES (${st}, 1, FALSE, TRUE) RETURNING id`;
      insertedLimitIds.push(Number(row!.id));
    }

    // Food: PREPARING (dispatchable in both food accept flows). Parcel / ride: SEARCHING_RIDER.
    for (let i = 0; i < 2; i++) {
      sets.push(await createOrderFixtures(sql, { kinds: FIXTURE_KINDS_USED, states: FIXTURE_STATES_USED }));
    }
    raceRiders = await createFixtureRiders(sql, sets[0]!.runId, RACERS);
    cancelRiders = await createFixtureRiders(sql, sets[1]!.runId, 3);
    // Ride dispatch offers a ride while orders_core.status = 'assigned' (the ride claim requires it).
    for (const set of sets) {
      const ride = pick(set, "ride");
      await sql`UPDATE orders_core SET status = 'assigned' WHERE id = ${ride.corePk}`;
    }
    accept = (await import("./rider.orders.service.js")).acceptOrderForRider;
  });

  after(async () => {
    try {
      // Post-accept side effects are fire-and-forget; let them finish before removing rows.
      await new Promise((r) => setTimeout(r, 1_500));
      const { resetDbPoolAsync } = await import("../../db/client.js");
      await resetDbPoolAsync().catch(() => undefined);
      for (const set of sets) await cleanupOrderFixtures(sql, set);
      if (insertedLimitIds.length > 0) {
        await sql`DELETE FROM platform_service_assignment_limits WHERE id = ANY(${insertedLimitIds}::bigint[])`;
      }
      if (insertedSettings) await sql`DELETE FROM platform_dispatch_assignment_settings WHERE id = 1`;
      if (insertedFoodFlow) await sql`DELETE FROM platform_service_rider_accept_flow WHERE service_type = 'food'`;
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  function pick(set: OrderFixtureSet, kind: Kind): OrderFixture {
    const want = kind === "food" ? "preparing" : "placed";
    const o = set.orders.find((x) => x.kind === kind && x.state === want);
    assert.ok(o, `fixture ${kind}/${want}`);
    return o;
  }

  /** Hold the riders' claim keys, run `start`, wait until every accept is parked on its key. */
  async function withParkedAccepts<T>(
    riderIds: number[],
    start: () => Promise<T>[],
    whileParked: () => Promise<void>,
  ): Promise<PromiseSettledResult<T>[]> {
    const holder = await sql.reserve();
    try {
      for (const id of riderIds) await holder`SELECT pg_advisory_lock(${id}::bigint)`;
      // Settle-tracking wrappers: an accept that fails before reaching its claim is reported at
      // once (never as an unhandled rejection after the test).
      let settledEarly = 0;
      const running = start().map((p) =>
        p.then(
          (value): PromiseSettledResult<T> => ((settledEarly += 1), { status: "fulfilled", value }),
          (reason): PromiseSettledResult<T> => ((settledEarly += 1), { status: "rejected", reason }),
        ),
      );
      const deadline = Date.now() + 12_000; // inside the pool's 15 s statement_timeout
      for (;;) {
        const [w] = await sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND classid = 0 AND objid = ANY(${riderIds}::oid[])`;
        if ((w?.n ?? 0) >= riderIds.length) break;
        if (settledEarly > 0 || Date.now() > deadline) {
          await holder`SELECT pg_advisory_unlock_all()`;
          const early = await Promise.all(running);
          throw new Error(
            `only ${w?.n ?? 0}/${riderIds.length} accepts reached the claim: ` +
              early.map((r) => (r.status === "rejected" ? String((r.reason as Error)?.message) : "ok")).join(" | "),
          );
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      await whileParked();
      await holder`SELECT pg_advisory_unlock_all()`;
      return await Promise.all(running);
    } finally {
      await holder`SELECT pg_advisory_unlock_all()`.catch(() => undefined);
      holder.release();
    }
  }

  const statusOf = (r: PromiseSettledResult<unknown>) =>
    r.status === "fulfilled" ? 200 : Number((r.reason as { statusCode?: number })?.statusCode ?? 500);

  for (const kind of ["food", "parcel", "ride"] as const) {
    test(`${kind}: ${RACERS} riders accepting at once → exactly one owner, the rest 409`, async () => {
      const order = pick(sets[0]!, kind);
      // Each racer uses its own claim key, so all of them pass the pre-check and then race on the
      // order row itself.
      const settled = await withParkedAccepts(
        raceRiders,
        () => raceRiders.map((rid) => accept(rid, order.orderIdText)),
        async () => undefined,
      );
      const [core] = await sql<{ rider_id: number | null; status: string }[]>`
        SELECT rider_id, status FROM orders_core WHERE id = ${order.corePk}`;
      const owner = core?.rider_id == null ? null : Number(core.rider_id);
      assert.ok(owner != null && raceRiders.includes(owner), `one racer owns the order (got ${owner})`);
      settled.forEach((r, i) => {
        if (raceRiders[i] === owner) return; // the winner may still fail a post-claim step locally
        const message = r.status === "rejected" ? String((r.reason as Error)?.message) : "ok";
        assert.equal(statusOf(r), 409, `rider ${i} lost with 409 (${message})`);
        assert.match(message, /Order already assigned|Order not available/, `rider ${i} lost to the owner`);
      });
      if (kind === "food") {
        const [f] = await sql<{ rider_id: number | null }[]>`SELECT rider_id FROM orders_food WHERE order_id = ${order.corePk}`;
        assert.equal(f?.rider_id == null ? null : Number(f.rider_id), owner);
      }
      if (kind === "ride") {
        const [r] = await sql<{ assigned_rider_id: number | null }[]>`
          SELECT assigned_rider_id FROM orders_ride WHERE order_id = ${order.corePk}`;
        assert.equal(r?.assigned_rider_id == null ? null : Number(r.assigned_rider_id), owner);
      }
      // Release the winner for the next kind (capacity is one active order per service).
      await sql`UPDATE orders_core SET status = 'cancelled', current_status = 'CANCELLED' WHERE id = ${order.corePk}`;
      if (kind === "food") await sql`UPDATE orders_food SET order_status = 'CANCELLED', cancelled_at = now() WHERE order_id = ${order.corePk}`;
    });
  }

  for (const kind of ["food", "parcel", "ride"] as const) {
    test(`${kind}: a cancellation committed between pre-check and claim is never overwritten`, async () => {
      const order = pick(sets[1]!, kind);
      const rider = cancelRiders[["food", "parcel", "ride"].indexOf(kind)]!;
      const settled = await withParkedAccepts(
        [rider],
        () => [accept(rider, order.orderIdText)],
        async () => {
          // The customer's cancellation commits while the accept is between its check and its claim.
          await sql`UPDATE orders_core SET status = 'cancelled', current_status = 'CANCELLED', updated_at = now()
                    WHERE id = ${order.corePk}`;
          if (kind === "food") {
            await sql`UPDATE orders_food SET order_status = 'CANCELLED', cancelled_at = now() WHERE order_id = ${order.corePk}`;
          }
        },
      );
      const [core] = await sql<{ rider_id: number | null; status: string; current_status: string }[]>`
        SELECT rider_id, status, current_status FROM orders_core WHERE id = ${order.corePk}`;
      assert.equal(core?.status, "cancelled", "order stays cancelled");
      assert.equal(core?.current_status, "CANCELLED");
      assert.equal(core?.rider_id, null, "no rider attached to a cancelled order");
      if (kind === "food") {
        const [f] = await sql<{ order_status: string; rider_id: number | null }[]>`
          SELECT order_status, rider_id FROM orders_food WHERE order_id = ${order.corePk}`;
        assert.equal(f?.order_status, "CANCELLED");
        assert.equal(f?.rider_id, null);
      }
      assert.equal(statusOf(settled[0]!), 409, "the late accept is refused");
    });
  }
});
