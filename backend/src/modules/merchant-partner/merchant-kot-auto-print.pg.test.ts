/**
 * Auto Print KOT claim on REAL PostgreSQL: one winner per order, even when two devices ask
 * at the same moment; an earlier manual print wins; another store's order is never touched.
 * Local development database only.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";
import {
  cleanupOrderFixtures,
  createOrderFixtures,
  orderFixtureTables,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";
import { claimKotPrintToken } from "./merchant-kot-auto-print.js";
import { recordMerchantKotPrintAudit } from "./merchant-kot-print-audit.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const FIXTURE = { kinds: ["food", "grocery"], states: ["accepted"] } as const;
const skip = await pgTestSkip(URL_, [...orderFixtureTables(FIXTURE), "order_pickup_tokens", "order_kot_print_events"]);

describe("Auto Print KOT claim: exactly one device prints each order", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let set: OrderFixtureSet | null = null;
  let foodStore = 0;
  let otherStore = 0;
  let orderPk = 0;

  const state = async () => {
    const [t] = await sql<{ n: number }[]>`SELECT kot_print_count AS n FROM order_pickup_tokens WHERE order_id = ${orderPk}`;
    const [e] = await sql<{ n: string }[]>`
      SELECT count(*)::text AS n FROM order_kot_print_events WHERE order_id = ${orderPk} AND print_channel = 'auto_app'`;
    return { count: Number(t?.n ?? -1), autoEvents: Number(e?.n ?? 0) };
  };
  const resetToken = () => sql`UPDATE order_pickup_tokens SET kot_print_count = 0 WHERE order_id = ${orderPk}`;
  const claim = (storeId: number) =>
    claimKotPrintToken(sql, { storeId, orderCoreId: orderPk, printedBy: "merchant_app_auto", printChannel: "auto_app" });

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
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
      VALUES (${orderPk}, ${foodStore}, ${`GMFX-AUTO-${set.runId}`}, ${`KA-${set.runId}`})
      ON CONFLICT (order_id) DO NOTHING`;
  });

  after(async () => {
    try {
      if (set) {
        await sql`DELETE FROM order_kot_print_events WHERE order_id = ${orderPk}`.catch(() => undefined);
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

  test("first claim wins and is recorded once; the next one is refused", async () => {
    await resetToken();
    const before = await state();
    const first = await claim(foodStore);
    assert.equal(first.claimed, true);
    const second = await claim(foodStore);
    assert.deepEqual(second, { claimed: false, reason: "already_printed" });
    const afterBoth = await state();
    assert.equal(afterBoth.count, 1);
    assert.equal(afterBoth.autoEvents, before.autoEvents + 1);
  });

  test("three devices at the same moment: exactly one prints", async () => {
    await resetToken();
    const before = await state();
    const results = await Promise.all([claim(foodStore), claim(foodStore), claim(foodStore)]);
    assert.equal(results.filter((r) => r.claimed).length, 1, JSON.stringify(results));
    const after = await state();
    assert.equal(after.count, 1);
    assert.equal(after.autoEvents, before.autoEvents + 1);
  });

  test("a manual print first: the automatic print is skipped", async () => {
    await resetToken();
    const manual = await recordMerchantKotPrintAudit(sql, { storeId: foodStore, orderCoreId: orderPk });
    assert.deepEqual(manual, { ok: true, recorded: true });
    const before = await state();
    assert.deepEqual(await claim(foodStore), { claimed: false, reason: "already_printed" });
    assert.deepEqual(await state(), before);
  });

  test("another store's order: refused, counter and audit trail untouched", async () => {
    await resetToken();
    const before = await state();
    assert.deepEqual(await claim(otherStore), { claimed: false, reason: "order_not_found" });
    assert.deepEqual(await state(), before);
  });
});
