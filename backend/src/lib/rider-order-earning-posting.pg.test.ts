/**
 * Rider order earning posting + reconciler selection on REAL PostgreSQL.
 *
 * Regression for two orders on 2026-12-30: two delivered food
 * orders whose rider earning was never posted, with nothing recorded, and which
 * an admin then paid by hand. Checks, on the production-shaped wallet_ledger
 * (hash partitions, the balance trigger, the partial unique index on
 * rider_earn:(delivery|tip)) and wallet_credit_requests:
 *
 *   P1  concurrent posting of one order's lines posts each line once; the wallet
 *       moves by the lines' sum once (ledger == wallet).
 *   P2  a failure on any line posts nothing (all lines roll back, wallet unchanged).
 *   P3  an order with an approved order-linked manual credit is not posted.
 *   P4  a pending order-linked request blocks posting as well.
 *   P5  once the delivery line exists, a later tip still posts (manual credit only
 *       blocks the first automatic posting).
 *   R1  the reconciler finds a delivered food order with no earning line, and not
 *       one that has one, a self-pickup order, a too-recent order, or an order with
 *       a recorded non-retryable outcome inside the quiet window.
 *   R2  a reconciler pass credits a missed order once; a second pass finds nothing.
 *   R3  a reconciler pass never credits an order that has a manual credit.
 *   C1  a ledger row of an OLDER order that used the same internal number is a conflict:
 *       reported, never taken as "already posted" (two deliveries were missed this way).
 *   C2  the reconciler and the rider's order totals ignore such a row.
 *   S1  food, parcel and person ride each post once under concurrency, to their own counter.
 *   M1  a hand-paid order reports expected, each credit, reversals and what is still due;
 *       a credit without an order never settles one.
 *
 * Synthetic data only (fixture riders >= 900000000, GMFX order ids). Runs only
 * against DB_INTEGRATION_URL (local database with gm_local_dev_marker).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import {
  cleanupOrderFixtures,
  createFixtureRiders,
  createOrderFixtures,
  orderFixtureTables,
  type OrderFixtureSet,
} from "../../test-support/order-fixtures.js";
import { pgTestSkip } from "../../test-support/pg-required-tables.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");

const KINDS = ["food"] as const;
const STATES = ["delivered"] as const;
const skip = await pgTestSkip(URL_, [
  ...orderFixtureTables({ kinds: KINDS, states: STATES }),
  "wallet_ledger",
  "rider_wallet",
  "wallet_credit_requests",
  "payment_events",
  "system_users",
]);

let sql: postgres.Sql;
let lockConn: postgres.ReservedSql | null = null;
let set: OrderFixtureSet | null = null;
let riders: number[] = [];
let agentId = 0;
const createdOrders: number[] = [];
let posting: typeof import("./rider-order-earning-posting.js");
let reconciler: typeof import("./rider-earning-reconciler.js");
let resolve: typeof import("./rider-order-earning-resolve.js");
let manualView: typeof import("./rider-order-manual-settlement.js");

before(async () => {
  if (skip) return;
  sql = postgres(URL_, { max: 12, prepare: false, onnotice: () => undefined });
  lockConn = await sql.reserve();
  await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
  posting = await import("./rider-order-earning-posting.js");
  reconciler = await import("./rider-earning-reconciler.js");
  resolve = await import("./rider-order-earning-resolve.js");
  manualView = await import("./rider-order-manual-settlement.js");
  set = await createOrderFixtures(sql, { kinds: KINDS, states: STATES });
  riders = await createFixtureRiders(sql, set.runId, 3);
  const [u] = await sql<{ id: number }[]>`
    INSERT INTO system_users (system_user_id, full_name, email, mobile, primary_role)
    VALUES (${`gmfx-${set.runId}`}, 'Fixture Agent', ${`gmfx-${set.runId.toLowerCase()}@example.invalid`},
            ${`+9100${set.runId.slice(-8).replace(/[^0-9]/g, "7").padStart(8, "7")}`}, 'AGENT')
    RETURNING id`;
  agentId = Number(u!.id);
});

after(async () => {
  if (skip) return;
  try {
    if (set) {
      await sql`DELETE FROM payment_events WHERE source = 'rider_earning' AND payload->>'riderId' = ANY(${riders.map(String)}::text[])`;
      await sql`DELETE FROM wallet_credit_requests WHERE rider_id = ANY(${riders}::int[])`;
      await sql`DELETE FROM wallet_ledger WHERE rider_id = ANY(${riders}::int[])`;
      await sql`DELETE FROM rider_wallet WHERE rider_id = ANY(${riders}::int[])`;
      if (createdOrders.length) {
        await sql`DELETE FROM orders_food WHERE order_id = ANY(${createdOrders}::bigint[])`;
        await sql`DELETE FROM orders_core WHERE id = ANY(${createdOrders}::bigint[])`;
      }
      if (agentId) await sql`DELETE FROM system_users WHERE id = ${agentId}`;
      await cleanupOrderFixtures(sql, set);
    }
  } finally {
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 5 });
  }
});

/** A delivered food order for `riderId` on the fixture's customer and store (own row, own order id). */
async function deliveredFoodOrder(
  riderId: number,
  opts: { deliveredMinutesAgo?: number; deliveryType?: "delivery" | "self_pickup" } = {},
): Promise<number> {
  const minutes = opts.deliveredMinutesAgo ?? 30;
  const orderIdText = `GMFX${set!.runId}E${String(createdOrders.length + 1).padStart(2, "0")}`;
  // The orders_core insert trigger creates the orders_food row and calls pgcrypto,
  // which lives in the `extensions` schema.
  const id = await sql.begin(async (tx) => {
    await tx`SET LOCAL search_path = public, extensions`;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO orders_core (
        order_id, order_type, customer_id, merchant_store_id, merchant_parent_id, rider_id,
        pickup_address_raw, pickup_lat, pickup_lon, drop_address_raw, drop_lat, drop_lon,
        distance_km, status, current_status, grand_total, item_total, placed_at,
        payment_status, payment_method, delivery_address, delivery_type,
        billing_snapshot, checkout_metadata, actual_delivery_time, updated_at
      ) VALUES (
        ${orderIdText}, 'food', ${set!.customer.pk}, ${set!.stores.food.pk}, ${set!.parentPk}, ${riderId},
        'Fixture pickup', 22.5726, 88.3639, 'Fixture drop', 22.5920, 88.3760,
        0.69, 'delivered', 'DELIVERED', 0, 58.82, now() - interval '90 minutes',
        'completed', 'wallet', 'Fixture drop', ${opts.deliveryType ?? "delivery"},
        '{"delivery_fee_gross": 24.72}'::jsonb, '{}'::jsonb,
        now() - make_interval(mins => ${minutes}), now() - make_interval(mins => ${minutes})
      )
      RETURNING id`;
    return Number(row!.id);
  });
  createdOrders.push(id);
  return id;
}

async function walletOf(riderId: number) {
  const [w] = await sql<{ bal: string; food: string }[]>`
    SELECT COALESCE(total_balance, 0)::text AS bal, COALESCE(earnings_food, 0)::text AS food
    FROM rider_wallet WHERE rider_id = ${riderId}`;
  return { bal: Number(w?.bal ?? 0), food: Number(w?.food ?? 0) };
}

async function ledgerRefs(riderId: number, orderId: number) {
  return sql<{ ref: string; amount: string }[]>`
    SELECT ref, amount::text AS amount FROM wallet_ledger
    WHERE rider_id = ${riderId} AND ref LIKE ${`rider_earn:%:${orderId}`} ORDER BY ref`;
}

function lines(orderId: number, delivery = 22, tip = 5, dyn = 3) {
  const base = { ordersCoreId: orderId, source: "pg-test" };
  return [
    { component: "delivery" as const, ref: `rider_earn:delivery:${orderId}`, amount: delivery, description: "d", metadata: base },
    { component: "tip" as const, ref: `rider_earn:tip:${orderId}`, amount: tip, description: "t", metadata: base },
    { component: "dynamic_incentive" as const, ref: `rider_earn:dyn:${orderId}`, amount: dyn, description: "x", metadata: base },
  ].filter((l) => l.amount > 0);
}

let manualSeq = 0;
async function manualRequest(riderId: number, orderId: number, amount: number, status: "pending" | "approved") {
  await sql`
    INSERT INTO wallet_credit_requests (rider_id, order_id, service_type, amount, reason, status,
                                        requested_by_system_user_id, approved_ledger_ref)
    VALUES (${riderId}, ${orderId}, 'food', ${amount}, ${`pg-test ${status} ${orderId}`}, ${status},
            ${agentId}, ${status === "approved" ? `credit_req_pgtest_${orderId}_${++manualSeq}` : null})`;
}

test("P1 concurrent posting posts each line once and moves the wallet once", { skip }, async () => {
  const rider = riders[0]!;
  const orderId = await deliveredFoodOrder(rider);
  const before = await walletOf(rider);
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () =>
      posting.postRiderOrderEarningLines(sql, {
        riderId: rider,
        orderCoreId: orderId,
        serviceType: "food",
        lines: lines(orderId),
        deliveryRef: `rider_earn:delivery:${orderId}`,
      }),
    ),
  );
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(rejected.length, 0, `no caller fails: ${JSON.stringify(rejected.map((r) => String((r as PromiseRejectedResult).reason)))}`);
  const postedCounts = results.map((r) => (r.status === "fulfilled" && r.value.status === "posted" ? r.value.postedRefs.length : -1));
  assert.equal(postedCounts.filter((n) => n === 3).length, 1, `exactly one caller posts the lines: ${postedCounts}`);
  assert.equal(postedCounts.filter((n) => n === 0).length, 7);
  const refs = await ledgerRefs(rider, orderId);
  assert.deepEqual(refs.map((r) => r.ref), [`rider_earn:delivery:${orderId}`, `rider_earn:dyn:${orderId}`, `rider_earn:tip:${orderId}`]);
  const after_ = await walletOf(rider);
  assert.equal(Math.round((after_.bal - before.bal) * 100), 3000, "wallet moved by 22 + 5 + 3 once");
  assert.equal(Math.round((after_.food - before.food) * 100), 3000, "food earnings moved once");
});

test("P2 a failing line posts nothing and leaves the wallet unchanged", { skip }, async () => {
  const rider = riders[1]!;
  const orderId = await deliveredFoodOrder(rider);
  const before = await walletOf(rider);
  // numeric(10,2) overflow on the second line: the whole posting must roll back.
  await assert.rejects(
    posting.postRiderOrderEarningLines(sql, {
      riderId: rider,
      orderCoreId: orderId,
      serviceType: "food",
      lines: [lines(orderId)[0]!, { ...lines(orderId)[1]!, amount: 123456789012 }],
      deliveryRef: `rider_earn:delivery:${orderId}`,
    }),
  );
  assert.equal((await ledgerRefs(rider, orderId)).length, 0, "no line posted");
  assert.deepEqual(await walletOf(rider), before, "wallet unchanged");
});

test("P3 an approved order-linked manual credit blocks automatic posting", { skip }, async () => {
  const rider = riders[1]!;
  const orderId = await deliveredFoodOrder(rider);
  await manualRequest(rider, orderId, 24.72, "approved");
  const before = await walletOf(rider);
  const res = await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: orderId,
    serviceType: "food",
    lines: lines(orderId),
    deliveryRef: `rider_earn:delivery:${orderId}`,
  });
  assert.equal(res.status, "manual_credit_exists");
  if (res.status === "manual_credit_exists") {
    assert.equal(res.manual.approvedCount, 1);
    assert.equal(res.manual.approvedTotal, 24.72);
  }
  assert.equal((await ledgerRefs(rider, orderId)).length, 0);
  assert.deepEqual(await walletOf(rider), before);
});

test("P4 a pending order-linked request blocks automatic posting", { skip }, async () => {
  const rider = riders[1]!;
  const orderId = await deliveredFoodOrder(rider);
  await manualRequest(rider, orderId, 20, "pending");
  const res = await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: orderId,
    serviceType: "food",
    lines: lines(orderId),
    deliveryRef: `rider_earn:delivery:${orderId}`,
  });
  assert.equal(res.status, "manual_credit_exists");
  if (res.status === "manual_credit_exists") assert.equal(res.manual.pendingCount, 1);
  assert.equal((await ledgerRefs(rider, orderId)).length, 0);
});

test("P5 after the delivery line exists, a later tip still posts once", { skip }, async () => {
  const rider = riders[2]!;
  const orderId = await deliveredFoodOrder(rider);
  const first = await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: orderId,
    serviceType: "food",
    lines: lines(orderId, 22, 0, 0),
    deliveryRef: `rider_earn:delivery:${orderId}`,
  });
  assert.equal(first.status, "posted");
  await manualRequest(rider, orderId, 10, "approved");
  const again = await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: orderId,
    serviceType: "food",
    lines: lines(orderId, 22, 7, 0),
    deliveryRef: `rider_earn:delivery:${orderId}`,
  });
  assert.equal(again.status, "posted");
  if (again.status === "posted") {
    assert.deepEqual(again.postedRefs, [`rider_earn:tip:${orderId}`]);
    assert.deepEqual(again.existingRefs, [`rider_earn:delivery:${orderId}`]);
  }
  assert.deepEqual((await ledgerRefs(rider, orderId)).map((r) => [r.ref, r.amount]), [
    [`rider_earn:delivery:${orderId}`, "22.00"],
    [`rider_earn:tip:${orderId}`, "7.00"],
  ]);
});

test("R1 reconciler selection: missed credits only", { skip }, async () => {
  const rider = riders[2]!;
  const missed = await deliveredFoodOrder(rider);
  const credited = await deliveredFoodOrder(rider);
  const selfPickup = await deliveredFoodOrder(rider, { deliveryType: "self_pickup" });
  const tooRecent = await deliveredFoodOrder(rider, { deliveredMinutesAgo: 1 });
  const quiet = await deliveredFoodOrder(rider);
  await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: credited,
    serviceType: "food",
    lines: lines(credited, 20, 0, 0),
    deliveryRef: `rider_earn:delivery:${credited}`,
  });
  await sql`
    INSERT INTO payment_events (event_type, source, order_id, failure_message, payload)
    VALUES ('RIDER_EARNING_NO_PAY_RULE', 'rider_earning', 'pgtest', 'pg-test',
            ${JSON.stringify({ orderCoreId: quiet, riderId: rider })}::text::jsonb)`;
  const found = (await reconciler.findUncreditedDeliveredFoodOrders(sql, { limit: 500 }))
    .filter((c) => createdOrders.includes(c.orderCoreId))
    .map((c) => c.orderCoreId);
  assert.ok(found.includes(missed), "missed credit is found");
  for (const [name, id] of Object.entries({ credited, selfPickup, tooRecent, quiet })) {
    assert.ok(!found.includes(id), `${name} is not selected`);
  }
});

test("R2/R3 a reconciler pass credits a missed order once and never a manually paid one", { skip }, async () => {
  const rider = riders[0]!;
  const missed = await deliveredFoodOrder(rider);
  const manuallyPaid = await deliveredFoodOrder(rider);
  await manualRequest(rider, manuallyPaid, 29.72, "approved");
  const credit: import("./rider-earning-reconciler.js").CreditFn = async (input) => {
    if (!createdOrders.includes(input.ordersCoreId)) return { credited: false, error: "not_this_test" };
    const res = await posting.postRiderOrderEarningLines(sql, {
      riderId: input.riderId,
      orderCoreId: input.ordersCoreId,
      serviceType: "food",
      lines: lines(input.ordersCoreId, 22, 0, 0),
      deliveryRef: `rider_earn:delivery:${input.ordersCoreId}`,
    });
    return res.status === "posted" ? { credited: true } : { credited: false, error: "manual_credit_exists" };
  };
  const before = await walletOf(rider);
  const first = await reconciler.reconcileUncreditedFoodEarningsOnce({ sql, credit, limit: 500 });
  assert.ok(first.credited >= 1);
  assert.equal((await ledgerRefs(rider, missed)).length, 1, "missed order credited");
  assert.equal((await ledgerRefs(rider, manuallyPaid)).length, 0, "manually paid order not credited");
  const mid = await walletOf(rider);
  assert.equal(Math.round((mid.bal - before.bal) * 100), 2200, "wallet moved by the one missed credit");

  const second = await reconciler.reconcileUncreditedFoodEarningsOnce({ sql, credit, limit: 500 });
  const secondOurs = (await reconciler.findUncreditedDeliveredFoodOrders(sql, { limit: 500 }))
    .filter((c) => c.orderCoreId === missed);
  assert.equal(secondOurs.length, 0, "credited order is no longer a candidate");
  assert.equal((await ledgerRefs(rider, missed)).length, 1, "still exactly one line");
  assert.deepEqual(await walletOf(rider), mid, "second pass moved nothing");
  assert.ok(second.checked >= 0);
});

async function orderText(orderId: number): Promise<string> {
  const [r] = await sql<{ order_id: string }[]>`SELECT order_id FROM orders_core WHERE id = ${orderId}`;
  return r!.order_id;
}

/** A row left behind by an earlier order that had the same internal number. */
async function staleLedgerRow(riderId: number, orderId: number, amount = 104) {
  await sql`INSERT INTO rider_wallet (rider_id, total_balance) VALUES (${riderId}, 0) ON CONFLICT (rider_id) DO NOTHING`;
  await sql`
    INSERT INTO wallet_ledger (rider_id, entry_type, amount, balance, service_type, ref, ref_type, description, metadata, performed_by_type)
    VALUES (${riderId}, 'earning', ${amount}, 0, 'food', ${`rider_earn:delivery:${orderId}`}, 'order', 'older order',
            ${JSON.stringify({ ordersCoreId: orderId, orderIdText: `GMFX-OLD-${orderId}` })}::text::jsonb, 'system')`;
}

test("C1 a reused internal number is a conflict, not an already posted earning", { skip }, async () => {
  const rider = riders[1]!;
  const order = await deliveredFoodOrder(rider);
  await staleLedgerRow(rider, order);
  const before = await walletOf(rider);
  const res = await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: order,
    serviceType: "food",
    lines: lines(order, 22, 0, 0),
    deliveryRef: `rider_earn:delivery:${order}`,
    orderIdText: await orderText(order),
  });
  assert.equal(res.status, "ref_conflict");
  assert.ok(res.status === "ref_conflict" && res.otherOrderIdText === `GMFX-OLD-${order}`);
  assert.deepEqual(await walletOf(rider), before, "nothing moved");

  // The same order's own row (same public number) is still an idempotent repeat.
  const own = await deliveredFoodOrder(rider);
  const post = async () =>
    posting.postRiderOrderEarningLines(sql, {
      riderId: rider,
      orderCoreId: own,
      serviceType: "food",
      lines: lines(own, 22, 0, 0).map((l) => ({ ...l, metadata: { ...l.metadata, orderIdText: `${ownText}` } })),
      deliveryRef: `rider_earn:delivery:${own}`,
      orderIdText: ownText,
    });
  const ownText = await orderText(own);
  const first = await post();
  const second = await post();
  assert.deepEqual(
    [first, second].map((r) => (r.status === "posted" ? [r.postedRefs.length, r.existingRefs.length] : r.status)),
    [[1, 0], [0, 1]]
  );
});

test("C2 the reconciler and the order totals ignore another order's row", { skip }, async () => {
  const rider = riders[1]!;
  const missed = await deliveredFoodOrder(rider);
  await staleLedgerRow(rider, missed);
  const paid = await deliveredFoodOrder(rider);
  await posting.postRiderOrderEarningLines(sql, {
    riderId: rider,
    orderCoreId: paid,
    serviceType: "food",
    lines: lines(paid, 22.57, 5, 3),
    deliveryRef: `rider_earn:delivery:${paid}`,
    orderIdText: await orderText(paid),
  });
  const found = (await reconciler.findUncreditedDeliveredFoodOrders(sql, { limit: 500 })).map((c) => c.orderCoreId);
  assert.ok(found.includes(missed), "an order hidden by an older order's row is found");
  assert.ok(!found.includes(paid));
  const totals = await resolve.fetchLedgerEarningsByCoreIds(rider, [missed, paid], sql);
  assert.equal(totals.get(missed), undefined, "the older order's money is not shown for this order");
  assert.equal(totals.get(paid), 30.57, "delivery + tip + dynamic incentive, to the paisa");
});

test("S1 food, parcel and person ride post exactly once under concurrency and retry", { skip }, async () => {
  const counters = { food: "earnings_food", parcel: "earnings_parcel", person_ride: "earnings_person_ride" } as const;
  for (const service of ["food", "parcel", "person_ride"] as const) {
    const rider = riders[2]!;
    const order = await deliveredFoodOrder(rider);
    const read = async () => {
      const [w] = await sql<{ bal: string; c: string }[]>`
        SELECT COALESCE(total_balance, 0)::text AS bal, COALESCE(${sql(counters[service])}, 0)::text AS c
        FROM rider_wallet WHERE rider_id = ${rider}`;
      return { bal: Number(w?.bal ?? 0), counter: Number(w?.c ?? 0) };
    };
    const before = await read();
    const args = {
      riderId: rider,
      orderCoreId: order,
      serviceType: service,
      lines: lines(order, 33.57, 5, 0),
      deliveryRef: `rider_earn:delivery:${order}`,
      orderIdText: await orderText(order),
    };
    await Promise.all(Array.from({ length: 6 }, () => posting.postRiderOrderEarningLines(sql, args)));
    await posting.postRiderOrderEarningLines(sql, args); // retry after success
    assert.equal((await ledgerRefs(rider, order)).length, 2, `${service}: one delivery and one tip line`);
    const after = await read();
    assert.equal(Math.round((after.bal - before.bal) * 100), 3857, `${service}: wallet moved once`);
    assert.ok(after.counter - before.counter > 0, `${service}: its own earnings counter moved`);
  }
});

test("M1 a hand-paid order reports expected, each credit, reversals and the remainder", { skip }, async () => {
  const rider = riders[0]!;
  const partial = await deliveredFoodOrder(rider);
  const over = await deliveredFoodOrder(rider);
  const general = await deliveredFoodOrder(rider);
  for (const id of [partial, over, general]) {
    await sql`
      INSERT INTO payment_events (event_type, source, order_id, failure_message, payload)
      VALUES ('RIDER_EARNING_MANUAL_CREDIT_EXISTS', 'rider_earning', 'pgtest', 'pg-test',
              ${JSON.stringify({ orderCoreId: id, riderId: rider, computedEarning: 22 })}::text::jsonb)`;
  }
  await manualRequest(rider, partial, 20, "approved");
  await manualRequest(rider, over, 24.72, "approved");
  await manualRequest(rider, over, 5, "approved");
  await manualRequest(rider, over, 9, "pending");
  // A general adjustment (no order) must not settle any order.
  await sql`
    INSERT INTO wallet_credit_requests (rider_id, order_id, service_type, amount, reason, status, requested_by_system_user_id)
    VALUES (${rider}, NULL, 'food', 29, 'pg-test general', 'approved', ${agentId})`;

  const map = await manualView.loadRiderOrderManualSettlements(rider, [partial, over, general], sql);
  assert.equal(map.get(general), undefined, "an unrelated adjustment settles nothing");
  const p = map.get(partial)!;
  assert.deepEqual(
    [p.status, p.expectedAmount, p.manualAmount, p.remainingAmount, p.excessAmount],
    ["partially_credited", 22, 20, 2, 0]
  );
  const o = map.get(over)!;
  assert.deepEqual(
    [o.status, o.manualAmount, o.remainingAmount, o.excessAmount, o.manualCredits.map((c) => c.amount)],
    ["manual_settled", 29.72, 0, 7.72, [24.72, 5]]
  );

  // Reversing the ₹5 credit takes it out of what was paid.
  const five = o.manualCredits.find((c) => c.amount === 5)!;
  await sql`
    INSERT INTO wallet_ledger (rider_id, entry_type, amount, balance, service_type, ref, ref_type, description, performed_by_type)
    VALUES (${rider}, 'manual_deduct', 5, 0, 'food', ${`reverse_${five.ref}`}, 'adjustment', 'pg-test reversal', 'agent')`;
  const after = (await manualView.loadRiderOrderManualSettlements(rider, [over], sql)).get(over)!;
  assert.equal(after.manualAmount, 24.72);
  assert.equal(after.excessAmount, 2.72);
});
