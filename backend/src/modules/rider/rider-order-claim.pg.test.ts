/**
 * W11-01 — the atomic rider claim UPDATEs (rider-order-claim.ts, used by acceptFoodOrderForRider and
 * acceptParcelOrderForRider) on REAL PostgreSQL, with synthetic order fixtures. Needs only tables
 * the CI baseline has: orders_core, orders_food and the fixture tables. The parcel claim filters
 * orders_core only (id, rider_id, current_status), so it is checked on an orders_core row of type
 * parcel without an orders_parcel row.
 *
 *   food:   claimed when unassigned and in a dispatchable order_status; not claimed once
 *           orders_food.cancelled_at is set, outside the dispatchable list, or when a rider is
 *           already set; of two concurrent claims exactly one wins.
 *   parcel: the same for orders_core.current_status.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql as dsql } from "drizzle-orm";
import {
  cleanupOrderFixtures,
  createFixtureRiders,
  createOrderFixtures,
  orderFixtureTables,
  type FixtureKind,
  type FixtureState,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";
import type { ClaimDb } from "./rider-order-claim.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const KINDS: FixtureKind[] = ["food"];
// placed: order_status CREATED; accepted: ACCEPTED (used as the parcel row); preparing: PREPARING.
const STATES: FixtureState[] = ["placed", "accepted", "preparing"];
const skip = await pgTestSkip(URL_, orderFixtureTables({ kinds: KINDS, states: STATES }));

let sql: postgres.Sql;
let claimClient: postgres.Sql;
let db: ClaimDb;
let lockConn: postgres.ReservedSql | null = null;
let set: OrderFixtureSet | null = null;
let r1 = 0;
let r2 = 0;
let foodPk = 0; // preparing
let placedPk = 0; // placed (order_status CREATED)
let parcelPk = 0; // accepted fixture, turned into a parcel orders_core row
let claim: typeof import("./rider-order-claim.js");
let beforeMerchantAccept: readonly string[] = [];
let afterMerchantAccept: readonly string[] = [];

before(async () => {
  if (skip) return;
  sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
  lockConn = await sql.reserve();
  await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  });
  claim = await import("./rider-order-claim.js");
  const engine = await import("../../lib/order-assignment-engine.js");
  const flow = await import("../../lib/food-rider-accept-flow.js");
  beforeMerchantAccept = engine.FOOD_DISPATCHABLE_ORDER_STATUSES;
  afterMerchantAccept = flow.FOOD_DISPATCHABLE_AFTER_MERCHANT_ACCEPT_STATUSES;

  set = await createOrderFixtures(sql, { kinds: KINDS, states: STATES });
  [r1, r2] = await createFixtureRiders(sql, set.runId, 2);
  const pk = (state: FixtureState) => set!.orders.find((o) => o.state === state)!.corePk;
  foodPk = pk("preparing");
  placedPk = pk("placed");
  parcelPk = pk("accepted");
  claimClient = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
  db = drizzle(claimClient) as unknown as ClaimDb;
});

after(async () => {
  if (skip) return;
  try {
    if (claimClient) await claimClient.end({ timeout: 5 });
    const { resetDbPoolAsync } = await import("../../db/client.js");
    await resetDbPoolAsync().catch(() => undefined);
    if (set) await cleanupOrderFixtures(sql, set);
  } finally {
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 5 });
  }
});

type CoreRow = { rider_id: number | null; status: string; current_status: string | null; actual_pickup_time: unknown };

async function core(pk: number): Promise<CoreRow> {
  const [row] = await sql<CoreRow[]>`
    SELECT rider_id, status::text AS status, current_status, actual_pickup_time FROM orders_core WHERE id = ${pk}`;
  return row!;
}

/** The food row back to unassigned, PREPARING, not cancelled. */
async function resetFood(pk: number): Promise<void> {
  await sql`UPDATE orders_core SET rider_id = NULL, status = 'accepted', current_status = 'PREPARING' WHERE id = ${pk}`;
  await sql`UPDATE orders_food SET cancelled_at = NULL WHERE order_id = ${pk}`;
  const [f] = await sql<{ order_status: string; cancelled_at: unknown }[]>`
    SELECT order_status, cancelled_at FROM orders_food WHERE order_id = ${pk}`;
  assert.equal(f!.order_status, "PREPARING");
  assert.equal(f!.cancelled_at, null);
}

/** The parcel row: orders_core only, type parcel, unassigned, in `currentStatus`. */
async function resetParcel(pk: number, currentStatus = "SEARCHING_RIDER", status = "created"): Promise<void> {
  await sql`
    UPDATE orders_core
    SET order_type = 'parcel', rider_id = NULL, status = ${status}::order_status_type, current_status = ${currentStatus}
    WHERE id = ${pk}`;
}

const foodInput = (pk: number, riderId: number, statuses: readonly string[]) => ({
  orderCoreId: pk,
  riderId,
  dispatchableStatuses: statuses,
  currentStatus: "RIDER_ASSIGNED",
  now: new Date(),
});

test("food claim SQL: IN ( with one parameter per dispatchable status", { skip }, () => {
  for (const statuses of [beforeMerchantAccept, afterMerchantAccept]) {
    const q = claim.foodClaimStatement(db, foodInput(foodPk, r1, statuses)).toSQL();
    const m = /claim_f\.order_status IN \(([^)]*)\)/.exec(q.sql);
    assert.ok(m, `rendered SQL has "IN (": ${q.sql}`);
    const placeholders = m[1]!.split(",").map((s) => s.trim());
    assert.equal(placeholders.length, statuses.length);
    const values = placeholders.map((p) => {
      assert.match(p, /^\$\d+$/);
      return q.params[Number(p.slice(1)) - 1];
    });
    assert.deepEqual(values, [...statuses]);
  }
});

test("food: an unassigned order in a dispatchable order_status is claimed", { skip }, async () => {
  await resetFood(foodPk);
  const got = await claim.claimFoodOrderForRider(db, foodInput(foodPk, r1, afterMerchantAccept));
  assert.ok(got, "claimed");
  assert.equal(got.id, foodPk);
  const row = await core(foodPk);
  assert.equal(row.rider_id, r1);
  assert.equal(row.status, "accepted");
  assert.equal(row.current_status, "RIDER_ASSIGNED");
  assert.equal(row.actual_pickup_time, null);
});

test("food: not claimed once orders_food.cancelled_at is set (order_status still dispatchable)", { skip }, async () => {
  await resetFood(foodPk);
  await sql`UPDATE orders_food SET cancelled_at = now() WHERE order_id = ${foodPk}`;
  const [f] = await sql<{ order_status: string }[]>`SELECT order_status FROM orders_food WHERE order_id = ${foodPk}`;
  assert.ok(afterMerchantAccept.includes(f!.order_status), "order_status is still dispatchable");
  const got = await claim.claimFoodOrderForRider(db, foodInput(foodPk, r1, afterMerchantAccept));
  assert.equal(got, null);
  assert.equal((await core(foodPk)).rider_id, null);
});

test("food: not claimed when order_status is outside the dispatchable list", { skip }, async () => {
  const [f] = await sql<{ order_status: string }[]>`SELECT order_status FROM orders_food WHERE order_id = ${placedPk}`;
  assert.equal(f!.order_status, "CREATED");
  assert.ok(!afterMerchantAccept.includes("CREATED"));
  // after_merchant_accept flow: CREATED is not dispatchable.
  assert.equal(await claim.claimFoodOrderForRider(db, foodInput(placedPk, r1, afterMerchantAccept)), null);
  assert.equal((await core(placedPk)).rider_id, null);
  // before_merchant_accept flow: CREATED is dispatchable, so the same order is claimed.
  assert.ok(beforeMerchantAccept.includes("CREATED"));
  const got = await claim.claimFoodOrderForRider(db, foodInput(placedPk, r1, beforeMerchantAccept));
  assert.equal(got?.id, placedPk);
  assert.equal((await core(placedPk)).rider_id, r1);
});

test("food: not claimed when a rider is already set", { skip }, async () => {
  await resetFood(foodPk);
  await sql`UPDATE orders_core SET rider_id = ${r1} WHERE id = ${foodPk}`;
  assert.equal(await claim.claimFoodOrderForRider(db, foodInput(foodPk, r2, afterMerchantAccept)), null);
  assert.equal((await core(foodPk)).rider_id, r1);
});

/**
 * Two claims (riders r1 and r2) in two transactions started at once. Each transaction holds its
 * row lock for `holdMs` after its claim, so with a hold the second UPDATE waits on the first and
 * re-checks the row after it commits.
 */
async function concurrentClaims<T>(
  claimIn: (tx: ClaimDb, riderId: number) => Promise<T | null>,
  holdMs: number,
): Promise<Array<T | null>> {
  const tdb = db as unknown as { transaction: <R>(fn: (tx: ClaimDb) => Promise<R>) => Promise<R> };
  return Promise.all(
    [r1, r2].map((riderId) =>
      tdb.transaction(async (tx) => {
        const got = await claimIn(tx, riderId);
        if (holdMs > 0) await tx.execute(dsql`SELECT pg_sleep(${holdMs / 1000})`);
        return got;
      }),
    ),
  );
}

test("food: of two concurrent claims exactly one wins", { skip }, async () => {
  for (const holdMs of [0, 0, 0, 250, 250]) {
    await resetFood(foodPk);
    const results = await concurrentClaims(
      (tx, riderId) => claim.claimFoodOrderForRider(tx, foodInput(foodPk, riderId, afterMerchantAccept)),
      holdMs,
    );
    const winners = results.filter((r) => r !== null);
    assert.equal(winners.length, 1, `exactly one claim wins (hold ${holdMs} ms)`);
    const winner = results[0] ? r1 : r2;
    assert.equal((await core(foodPk)).rider_id, winner);
  }
});

test("parcel: each claimable current_status is claimed (orders_core only)", { skip }, async () => {
  for (const status of claim.PARCEL_CLAIMABLE_CURRENT_STATUSES) {
    await resetParcel(parcelPk, status);
    const got = await claim.claimParcelOrderForRider(db, { orderCoreId: parcelPk, riderId: r1, now: new Date() });
    assert.equal(got?.id, parcelPk, `claimed from ${status}`);
    const row = await core(parcelPk);
    assert.equal(row.rider_id, r1);
    assert.equal(row.status, "accepted");
    assert.equal(row.current_status, "RIDER_ASSIGNED");
  }
});

test("parcel: not claimed when CANCELLED", { skip }, async () => {
  await resetParcel(parcelPk, "CANCELLED", "cancelled");
  assert.equal(await claim.claimParcelOrderForRider(db, { orderCoreId: parcelPk, riderId: r1, now: new Date() }), null);
  const row = await core(parcelPk);
  assert.equal(row.rider_id, null);
  assert.equal(row.current_status, "CANCELLED");
});

test("parcel: not claimed when a rider is already set", { skip }, async () => {
  await resetParcel(parcelPk);
  await sql`UPDATE orders_core SET rider_id = ${r1} WHERE id = ${parcelPk}`;
  assert.equal(await claim.claimParcelOrderForRider(db, { orderCoreId: parcelPk, riderId: r2, now: new Date() }), null);
  assert.equal((await core(parcelPk)).rider_id, r1);
});

test("parcel: of two concurrent claims exactly one wins", { skip }, async () => {
  for (const holdMs of [0, 0, 0, 250, 250]) {
    await resetParcel(parcelPk);
    const results = await concurrentClaims(
      (tx, riderId) => claim.claimParcelOrderForRider(tx, { orderCoreId: parcelPk, riderId, now: new Date() }),
      holdMs,
    );
    assert.equal(results.filter((r) => r !== null).length, 1, `exactly one claim wins (hold ${holdMs} ms)`);
    const winner = results[0] ? r1 : r2;
    assert.equal((await core(parcelPk)).rider_id, winner);
  }
});
