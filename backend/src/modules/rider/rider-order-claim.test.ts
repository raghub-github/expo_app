/**
 * W11-01 — the rider claim statements as SQL (no database): the food claim's EXISTS clause names
 * every dispatchable status as its own parameter, and the parcel claim filters orders_core only.
 * The real-PostgreSQL behaviour is in rider-order-claim.pg.test.ts.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  claimFoodOrderForRider,
  foodClaimStatement,
  parcelClaimStatement,
  PARCEL_CLAIMABLE_CURRENT_STATUSES,
  type ClaimDb,
} from "./rider-order-claim.js";

// Never connects: postgres.js opens a connection only when a query runs, and toSQL() runs none.
const client = postgres("postgres://unit:unit@127.0.0.1:9/unit", { max: 1, prepare: false });
const db = drizzle(client) as unknown as ClaimDb;
const now = new Date("2026-12-27T00:00:00Z");

function inList(sqlText: string, re: RegExp, params: unknown[]): unknown[] {
  const m = re.exec(sqlText);
  assert.ok(m, `pattern ${re} in ${sqlText}`);
  return m[1]!.split(",").map((p) => {
    const ph = p.trim();
    assert.match(ph, /^\$\d+$/);
    return params[Number(ph.slice(1)) - 1];
  });
}

test("food claim: one parameter per dispatchable status inside EXISTS, plus the unassigned and type checks", () => {
  for (const statuses of [["ACCEPTED", "PREPARING", "READY_FOR_PICKUP"], ["CREATED", "ACCEPTED", "PREPARING", "READY_FOR_PICKUP"], ["PREPARING"]]) {
    const q = foodClaimStatement(db, { orderCoreId: 42, riderId: 7, dispatchableStatuses: statuses, currentStatus: "RIDER_ASSIGNED", now }).toSQL();
    assert.match(q.sql, /^update "orders_core" set /);
    assert.deepEqual(inList(q.sql, /claim_f\.order_status IN \(([^)]*)\)/, q.params), statuses);
    assert.match(q.sql, /claim_f\.cancelled_at IS NULL/);
    assert.match(q.sql, /claim_f\.order_id = orders_core\.id/);
    assert.match(q.sql, /"orders_core"\."rider_id" is null/);
    assert.match(q.sql, /"orders_core"\."order_type" = \$\d+/);
    assert.ok(q.params.includes("food"));
    assert.ok(q.params.includes(42));
    assert.match(q.sql, /returning "id", "order_id"$/);
  }
});

test("food claim: an empty status list claims nothing and runs no statement", async () => {
  const noDb = {
    update() {
      throw new Error("no statement expected");
    },
  } as unknown as ClaimDb;
  const got = await claimFoodOrderForRider(noDb, { orderCoreId: 1, riderId: 1, dispatchableStatuses: [], currentStatus: "RIDER_ASSIGNED", now });
  assert.equal(got, null);
});

test("parcel claim: orders_core only, unassigned and in the claimable statuses", () => {
  const q = parcelClaimStatement(db, { orderCoreId: 42, riderId: 7, now }).toSQL();
  assert.doesNotMatch(q.sql, /orders_parcel|orders_food/);
  assert.match(q.sql, /"orders_core"\."rider_id" is null/);
  assert.deepEqual(inList(q.sql, /"orders_core"\."current_status" in \(([^)]*)\)/, q.params), [...PARCEL_CLAIMABLE_CURRENT_STATUSES]);
  assert.match(q.sql, /returning "id"$/);
});

after(() => client.end({ timeout: 1 }));
