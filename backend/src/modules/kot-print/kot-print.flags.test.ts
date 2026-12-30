/**
 * KOT_PRINT_ENGINE and KOT_PRINT_STORES parsing. Unset, empty or invalid store lists mean "no store",
 * so switching the engine on never starts platform-wide automatic printing by accident.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isKotPrintEnabledForStore, isKotPrintEngineEnabled, kotPrintStoreIds } from "./kot-print.flags.js";

const env = (o: Record<string, string | undefined>) => o as NodeJS.ProcessEnv;

test("engine switch: only explicit on values", () => {
  for (const v of ["on", "ON", " true ", "1", "yes"]) assert.equal(isKotPrintEngineEnabled(env({ KOT_PRINT_ENGINE: v })), true, v);
  for (const v of [undefined, "", "off", "0", "false", "enabled"]) assert.equal(isKotPrintEngineEnabled(env({ KOT_PRINT_ENGINE: v })), false, String(v));
});

test("store list: all, ids, and fail-closed for unset / empty / invalid", () => {
  assert.equal(kotPrintStoreIds(env({ KOT_PRINT_STORES: "all" })), null);
  assert.equal(kotPrintStoreIds(env({ KOT_PRINT_STORES: " ALL " })), null);
  assert.deepEqual(kotPrintStoreIds(env({ KOT_PRINT_STORES: "12" })), [12]);
  assert.deepEqual(kotPrintStoreIds(env({ KOT_PRINT_STORES: "12, 34 12\t56" })), [12, 34, 56]);
  for (const v of [undefined, "", "  ", "abc", "12,abc", "0", "-3", "1.5", "12;34", "99999999999999999"]) {
    assert.deepEqual(kotPrintStoreIds(env({ KOT_PRINT_STORES: v })), [], String(v));
  }
});

test("per store: engine on and the store listed", () => {
  assert.equal(isKotPrintEnabledForStore(12, env({ KOT_PRINT_ENGINE: "on", KOT_PRINT_STORES: "12,34" })), true);
  assert.equal(isKotPrintEnabledForStore(13, env({ KOT_PRINT_ENGINE: "on", KOT_PRINT_STORES: "12,34" })), false);
  assert.equal(isKotPrintEnabledForStore(13, env({ KOT_PRINT_ENGINE: "on", KOT_PRINT_STORES: "all" })), true);
  assert.equal(isKotPrintEnabledForStore(12, env({ KOT_PRINT_ENGINE: "on" })), false, "no list: no store");
  assert.equal(isKotPrintEnabledForStore(12, env({ KOT_PRINT_ENGINE: "off", KOT_PRINT_STORES: "all" })), false, "engine off wins");
});
