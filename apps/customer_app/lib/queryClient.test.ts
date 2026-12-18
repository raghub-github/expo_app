import { test } from "node:test";
import assert from "node:assert/strict";
import { queryClient } from "./queryClient";

/**
 * Writes must never be retried automatically: a dropped request may already have
 * succeeded (second order / double payment / duplicate ticket). Idempotent writes
 * retry themselves with an idempotency key instead.
 */
test("mutations are never auto-retried", () => {
  assert.equal(queryClient.getDefaultOptions().mutations?.retry, false);
});

test("queries keep one retry for non-network failures only", () => {
  const retry = queryClient.getDefaultOptions().queries?.retry as (n: number, e: unknown) => boolean;
  assert.equal(typeof retry, "function");
  assert.equal(retry(0, { status: 500 }), true);
  assert.equal(retry(1, { status: 500 }), false);
  assert.equal(retry(0, { status: 503 }), false);
});
