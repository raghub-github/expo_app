/**
 * The synthetic order fixture generator on REAL PostgreSQL: it creates every (kind, state)
 * order with the rows the customer order handlers read, and its cleanup removes all of them,
 * twice in a row without error (idempotent). Local development database only.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { pgTestSkip } from "./pg-required-tables.js";
import {
  FIXTURE_KINDS,
  FIXTURE_STATES_BY_KIND,
  cleanupOrderFixtures,
  countFixtureRows,
  createOrderFixtures,
  ORDER_FIXTURE_TABLES,
  type OrderFixtureSet,
} from "./order-fixtures.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = await pgTestSkip(URL_, ORDER_FIXTURE_TABLES);

describe("order fixture generator on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let set: OrderFixtureSet | null = null;

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
  });

  after(async () => {
    try {
      if (set) await cleanupOrderFixtures(sql, set);
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  test("creates one order per kind and applicable state, with the rows the handlers read", async () => {
    set = await createOrderFixtures(sql);
    const expected = FIXTURE_KINDS.reduce((n, k) => n + FIXTURE_STATES_BY_KIND[k].length, 0);
    assert.equal(set.orders.length, expected);
    const ids = set.orders.map((o) => o.corePk);
    const rows = await sql<{ order_type: string; n_food: string; n_ride: string; n_parcel: string; n_items: string }[]>`
      SELECT oc.order_type::text,
             (SELECT count(*) FROM orders_food f WHERE f.order_id = oc.id) AS n_food,
             (SELECT count(*) FROM orders_ride r WHERE r.order_id = oc.id) AS n_ride,
             (SELECT count(*) FROM orders_parcel p WHERE p.order_id = oc.id) AS n_parcel,
             (SELECT count(*) FROM orders_core_items i WHERE i.order_id = oc.order_id) AS n_items
      FROM orders_core oc WHERE oc.id = ANY(${ids}::bigint[])`;
    assert.equal(rows.length, expected);
    for (const r of rows) {
      if (r.order_type === "food") {
        assert.equal(Number(r.n_food), 1);
        assert.equal(Number(r.n_items), 2);
      }
      if (r.order_type === "person_ride") assert.equal(Number(r.n_ride), 1);
      if (r.order_type === "parcel") assert.equal(Number(r.n_parcel), 1);
    }
    const all = new Set(set.orders.map((o) => `${o.kind}:${o.state}`));
    assert.ok(all.has("food:preparing") && all.has("grocery:refunded") && all.has("ride:picked_up"));
    assert.ok(!all.has("ride:preparing"), "rides have no merchant preparation state");
    for (const o of set.orders) assert.match(o.orderIdText, /^[A-Z0-9-]{4,32}$/);
    const [refund] = await sql`SELECT count(*)::int AS n FROM order_refunds WHERE order_id = ANY(${ids}::bigint[])`;
    assert.equal(refund!.n, FIXTURE_KINDS.length, "one completed refund per kind");
  });

  test("cleanup removes every row and is idempotent", async () => {
    assert.ok(set);
    await cleanupOrderFixtures(sql, set);
    await cleanupOrderFixtures(sql, set);
    const counts = await countFixtureRows(sql, set.runId);
    assert.deepEqual(Object.values(counts).filter((n) => n !== 0), [], JSON.stringify(counts));
    set = null;
  });
});
