import { test } from "node:test";
import assert from "node:assert/strict";
import { etaRequestInit } from "./etaRequestInit";

test("ETA requests carry the signed-in token", () => {
  assert.deepEqual(etaRequestInit("abc.def.ghi").headers, {
    Accept: "application/json",
    Authorization: "Bearer abc.def.ghi",
  });
  assert.deepEqual(etaRequestInit("  tok  ").headers, { Accept: "application/json", Authorization: "Bearer tok" });
});

test("without a session no Authorization header is sent", () => {
  for (const token of [null, undefined, "", "   "]) {
    assert.deepEqual(etaRequestInit(token).headers, { Accept: "application/json" });
  }
});
