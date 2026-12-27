/**
 * ETA order-ref lookup without a database (the SQL and its plans run in eta.order-ref.pg.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "postgres";
import {
  ETA_ORDER_REF_EXACT_SQL,
  ETA_ORDER_REF_EXACT_WITH_ID_SQL,
  ETA_ORDER_REF_FALLBACK_SQL,
  bigintTextRef,
  findEtaOrderRows,
  normalizeEtaOrderRef,
} from "./eta.order-ref.js";

type Call = { text: string; params: unknown[] };
function fakeSql(answer: (text: string) => unknown[]): Sql & { calls: Call[] } {
  const calls: Call[] = [];
  const unsafe = (text: string, params: unknown[] = []) => {
    calls.push({ text, params });
    return Promise.resolve(answer(text));
  };
  const fn = () => Promise.reject(new Error("tagged-template query not expected"));
  return Object.assign(fn, { calls, unsafe }) as unknown as Sql & { calls: Call[] };
}

test("refs are read as the routes read them", () => {
  assert.equal(normalizeEtaOrderRef("#GM1 "), "GM1");
  assert.equal(normalizeEtaOrderRef("  GM1"), "GM1");
  assert.equal(normalizeEtaOrderRef(" #GM1"), "#GM1", "only a leading '#' before trimming is dropped (as before)");
  assert.equal(normalizeEtaOrderRef("   "), null);
  assert.equal(normalizeEtaOrderRef("#"), null);
});

test("only a bigint's exact text form is looked up by id", () => {
  for (const ref of ["1", "42", "0", "-7", "9223372036854775807", "-9223372036854775808"]) {
    assert.equal(bigintTextRef(ref), ref, ref);
  }
  for (const ref of ["0123", "+5", "1e3", "1.0", " 5", "9223372036854775808", "-9223372036854775809", "GM1", "-0", ""]) {
    assert.equal(bigintTextRef(ref), null, ref);
  }
});

test("an exact match ends the lookup; the case-insensitive match is not run", async () => {
  const sql = fakeSql((text) => (text === ETA_ORDER_REF_EXACT_SQL ? [{ id: 7, order_id: "GMA1" }] : []));
  assert.deepEqual(await findEtaOrderRows(sql, "#GMA1", 5), [{ id: 7, order_id: "GMA1" }]);
  assert.deepEqual(sql.calls, [{ text: ETA_ORDER_REF_EXACT_SQL, params: ["GMA1", 5] }]);
});

test("a numeric ref also matches the primary key, in the exact step", async () => {
  const sql = fakeSql((text) => (text === ETA_ORDER_REF_EXACT_WITH_ID_SQL ? [{ id: 4321, order_id: "GMB2" }] : []));
  assert.deepEqual(await findEtaOrderRows(sql, "4321", 1), [{ id: 4321, order_id: "GMB2" }]);
  assert.deepEqual(sql.calls, [{ text: ETA_ORDER_REF_EXACT_WITH_ID_SQL, params: ["4321", "4321", 1] }]);
});

test("nothing exact: the case-insensitive formatted-id match runs as the fallback", async () => {
  const sql = fakeSql((text) => (text === ETA_ORDER_REF_FALLBACK_SQL ? [{ id: 9, order_id: "GMC3" }] : []));
  assert.deepEqual(await findEtaOrderRows(sql, "gmf000123", 5), [{ id: 9, order_id: "GMC3" }]);
  assert.deepEqual(
    sql.calls.map((c) => c.text),
    [ETA_ORDER_REF_EXACT_SQL, ETA_ORDER_REF_FALLBACK_SQL],
  );
  assert.deepEqual(sql.calls[1]!.params, ["gmf000123", 5]);
});

test("an empty ref runs no query", async () => {
  const sql = fakeSql(() => []);
  for (const ref of ["", "   ", "#", "# "]) assert.deepEqual(await findEtaOrderRows(sql, ref, 5), [], JSON.stringify(ref));
  assert.equal(sql.calls.length, 0);
});

test("the exact queries name no function of a column (index-friendly)", () => {
  for (const q of [ETA_ORDER_REF_EXACT_SQL, ETA_ORDER_REF_EXACT_WITH_ID_SQL]) {
    assert.ok(!/UPPER|TRIM|COALESCE|::text/i.test(q), q);
  }
});
