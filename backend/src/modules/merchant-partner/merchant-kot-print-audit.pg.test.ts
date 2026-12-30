/**
 * Manual KOT print audit on REAL PostgreSQL: an order that belongs to another store is never
 * counted or audited, whatever store id the caller sends. Local development database only.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { pgTestSkip, missingTables } from "../../../test-support/pg-required-tables.js";
import {
  cleanupOrderFixtures,
  createOrderFixtures,
  orderFixtureTables,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";
import { orderBelongsToStore, recordMerchantKotPrintAudit } from "./merchant-kot-print-audit.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const FIXTURE = { kinds: ["food", "grocery"], states: ["accepted"] } as const;
const skip = await pgTestSkip(URL_, [...orderFixtureTables(FIXTURE), "order_pickup_tokens"]);
/** order_kot_print_events (0439) is not in the CI baseline; the "recorded" case needs it. */
const eventsSkip =
  skip || ((await missingTables(URL_, ["order_kot_print_events"])).length ? "needs order_kot_print_events" : false);

describe("manual KOT print audit: the order must belong to the store", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let set: OrderFixtureSet | null = null;
  let foodStore = 0;
  let otherStore = 0;
  let orderPk = 0;
  let tokenKot: string | null = null;

  const printCount = async () => {
    const [r] = await sql<{ n: number }[]>`SELECT kot_print_count AS n FROM order_pickup_tokens WHERE order_id = ${orderPk}`;
    return Number(r?.n ?? -1);
  };
  const eventCount = async () => {
    if ((await missingTables(URL_, ["order_kot_print_events"])).length) return 0;
    const [r] = await sql<{ n: string }[]>`SELECT count(*)::text AS n FROM order_kot_print_events WHERE order_id = ${orderPk}`;
    return Number(r?.n ?? 0);
  };

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    set = await createOrderFixtures(sql, FIXTURE);
    foodStore = set.stores.food.pk;
    otherStore = set.stores.grocery.pk;
    const food = set.orders.find((o) => o.kind === "food");
    assert.ok(food, "fixture food order");
    orderPk = food.corePk;
    await sql`
      INSERT INTO order_pickup_tokens (order_id, store_id, token, kot_number)
      VALUES (${orderPk}, ${foodStore}, ${`GMFX-KOT-${set.runId}`}, ${`K-${set.runId}`})
      ON CONFLICT (order_id) DO NOTHING`;
    const [t] = await sql<{ kot_number: string | null }[]>`SELECT kot_number FROM order_pickup_tokens WHERE order_id = ${orderPk}`;
    tokenKot = t?.kot_number ?? null;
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

  test("orderBelongsToStore is true only for the order's own store", async () => {
    assert.equal(await orderBelongsToStore(sql, foodStore, orderPk), true);
    assert.equal(await orderBelongsToStore(sql, otherStore, orderPk), false);
    assert.equal(await orderBelongsToStore(sql, foodStore, 2_000_000_000), false);
  });

  test("another store's order: 404, counter and audit trail untouched", async () => {
    const countBefore = await printCount();
    const eventsBefore = await eventCount();
    assert.ok(countBefore >= 0, "token row exists");
    const r = await recordMerchantKotPrintAudit(sql, { storeId: otherStore, orderCoreId: orderPk, kotNumber: "FORGED" });
    assert.deepEqual(r, { ok: false, status: 404, error: "order_not_found" });
    assert.equal(await printCount(), countBefore);
    assert.equal(await eventCount(), eventsBefore);
  });

  test("an order id that does not exist: 404, nothing written", async () => {
    const r = await recordMerchantKotPrintAudit(sql, { storeId: foodStore, orderCoreId: 2_000_000_000 });
    assert.deepEqual(r, { ok: false, status: 404, error: "order_not_found" });
  });

  test("own order: counter +1 and one audit row for this store", { skip: eventsSkip }, async () => {
    const countBefore = await printCount();
    const eventsBefore = await eventCount();
    const r = await recordMerchantKotPrintAudit(sql, { storeId: foodStore, orderCoreId: orderPk, printedBy: "merchant_app" });
    assert.deepEqual(r, { ok: true, recorded: true });
    assert.equal(await printCount(), countBefore + 1);
    assert.equal(await eventCount(), eventsBefore + 1);
    const [ev] = await sql<{ store_id: string; kot_number: string | null; printed_by: string }[]>`
      SELECT store_id::text, kot_number, printed_by FROM order_kot_print_events
      WHERE order_id = ${orderPk} ORDER BY id DESC LIMIT 1`;
    assert.equal(Number(ev?.store_id), foodStore);
    assert.equal(ev?.kot_number, tokenKot);
    assert.equal(ev?.printed_by, "merchant_app");
  });
});
