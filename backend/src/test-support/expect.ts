/**
 * The few `expect` matchers some older tests use, on top of node:test. The backend suite runs
 * under `node --test`; vitest is not installed, so files importing it never ran.
 */
import assert from "node:assert/strict";

export { describe, it } from "node:test";

export function expect<T>(actual: T) {
  return {
    toBe: (expected: T) => assert.ok(Object.is(actual, expected), `expected ${String(expected)}, got ${String(actual)}`),
    toBeNull: () => assert.equal(actual, null),
    toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
  };
}
