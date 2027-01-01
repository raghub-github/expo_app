/**
 * Auto Print KOT (Merchant App): the rules that decide whether a device may print an order's
 * kitchen ticket by itself, and the order of the checks before the atomic claim. The claim
 * itself (one winner per order) runs on real PostgreSQL in merchant-kot-auto-print.pg.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "postgres";
import {
  KOT_AUTO_PRINT_WINDOW_MS,
  KOT_ENGINE_HEARTBEAT_MS,
  autoPrintOrderRefusal,
  claimMerchantKotAutoPrint,
  kotEngineServesStore,
} from "./merchant-kot-auto-print.js";

const NOW = Date.parse("2027-01-01T10:00:00Z");
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

test("engine off (no state row, stale sweep) never blocks Auto Print KOT", () => {
  assert.equal(kotEngineServesStore(null, 7, NOW), false);
  assert.equal(
    kotEngineServesStore({ last_sweep_at: new Date(NOW - KOT_ENGINE_HEARTBEAT_MS - 1), store_ids: null }, 7, NOW),
    false
  );
});

test("a live engine blocks only the stores it serves", () => {
  const fresh = minsAgo(1);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: null }, 7, NOW), true);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: ["7"] }, 7, NOW), true);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: [3] }, 7, NOW), false);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: [] }, 7, NOW), false);
});

test("only kitchen orders inside the 30-minute window may auto-print", () => {
  assert.equal(autoPrintOrderRefusal({ order_status: "ACCEPTED", accepted_at: minsAgo(2) }, NOW), null);
  assert.equal(autoPrintOrderRefusal({ order_status: "preparing", accepted_at: minsAgo(29) }, NOW), null);
  assert.equal(
    autoPrintOrderRefusal({ order_status: "ACCEPTED", accepted_at: new Date(NOW - KOT_AUTO_PRINT_WINDOW_MS - 1) }, NOW),
    "order_too_old"
  );
  for (const order_status of ["PLACED", "READY_FOR_PICKUP", "DELIVERED", "CANCELLED", null]) {
    assert.equal(autoPrintOrderRefusal({ order_status, accepted_at: minsAgo(1) }, NOW), "order_not_in_kitchen");
  }
  assert.equal(
    autoPrintOrderRefusal({ order_status: "ACCEPTED", accepted_at: minsAgo(1), cancelled_at: minsAgo(0) }, NOW),
    "order_not_in_kitchen"
  );
});

/** Minimal tagged-template stand-in: answers by the table a query reads, records every query. */
function fakeSql(answers: {
  setting?: boolean | null;
  engine?: { last_sweep_at: string; store_ids: number[] | null } | "missing" | null;
  food?: Record<string, unknown> | null;
}) {
  const seen: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim();
    seen.push(text);
    if (text.includes("FROM merchant_store_settings")) {
      return Promise.resolve(answers.setting == null ? [] : [{ kot_auto_print: answers.setting }]);
    }
    if (text.includes("FROM kot_print_engine_state")) {
      if (answers.engine === "missing") return Promise.reject(Object.assign(new Error("no table"), { code: "42P01" }));
      return Promise.resolve(answers.engine ? [answers.engine] : []);
    }
    if (text.includes("FROM orders_food")) return Promise.resolve(answers.food ? [answers.food] : []);
    // Anything past the checks (ownership, token UPDATE) must not be reached in these tests.
    return Promise.reject(new Error(`unexpected query: ${text}`));
  }) as unknown as Sql;
  return { sql, seen };
}

test("setting off: refused before any order or token is touched", async () => {
  const { sql, seen } = fakeSql({ setting: false });
  assert.deepEqual(await claimMerchantKotAutoPrint(sql, { storeId: 7, orderCoreId: 9, nowMs: NOW }), {
    claimed: false,
    reason: "auto_print_off",
  });
  assert.equal(seen.length, 1);
  const none = fakeSql({ setting: null });
  assert.equal((await claimMerchantKotAutoPrint(none.sql, { storeId: 7, orderCoreId: 9, nowMs: NOW })).claimed, false);
});

test("engine serving the store: refused, the engine prints that order", async () => {
  const { sql, seen } = fakeSql({ setting: true, engine: { last_sweep_at: minsAgo(1), store_ids: [7] } });
  assert.deepEqual(await claimMerchantKotAutoPrint(sql, { storeId: 7, orderCoreId: 9, nowMs: NOW }), {
    claimed: false,
    reason: "engine_active",
  });
  assert.ok(!seen.some((q) => q.includes("order_pickup_tokens")));
});

test("old or finished orders are refused before the claim", async () => {
  const old = fakeSql({ setting: true, engine: null, food: { order_status: "ACCEPTED", accepted_at: minsAgo(45) } });
  assert.deepEqual(await claimMerchantKotAutoPrint(old.sql, { storeId: 7, orderCoreId: 9, nowMs: NOW }), {
    claimed: false,
    reason: "order_too_old",
  });
  const missing = fakeSql({ setting: true, engine: "missing", food: null });
  assert.deepEqual(await claimMerchantKotAutoPrint(missing.sql, { storeId: 7, orderCoreId: 9, nowMs: NOW }), {
    claimed: false,
    reason: "order_not_found",
  });
});

test("an engine-state read error fails the claim instead of printing", async () => {
  const sql = ((strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes("merchant_store_settings")) return Promise.resolve([{ kot_auto_print: true }]);
    return Promise.reject(Object.assign(new Error("timeout"), { code: "57014" }));
  }) as unknown as Sql;
  await assert.rejects(claimMerchantKotAutoPrint(sql, { storeId: 7, orderCoreId: 9, nowMs: NOW }), /timeout/);
});
