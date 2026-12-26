/**
 * RECONCILER_LEGACY_TICK_ENABLED (U-03): on unless explicitly off. It used
 * z.coerce.boolean(), which reads the string "false" as true.
 *
 *   node --import tsx/esm --test src/config/env.reconciler-flag.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EnvSchema } from "./env.js";

const flag = EnvSchema.shape.RECONCILER_LEGACY_TICK_ENABLED;

test("the payment reconcile tick is on by default and for every truthy spelling", () => {
  for (const v of [undefined, "", "true", "TRUE", "1", "yes", "on", " true "]) {
    assert.equal(flag.parse(v), true, JSON.stringify(v));
  }
});

test("explicit off spellings turn it off (\"false\" no longer reads as true)", () => {
  for (const v of ["false", "FALSE", " false ", "0", "off", "no", false]) {
    assert.equal(flag.parse(v), false, JSON.stringify(v));
  }
});
