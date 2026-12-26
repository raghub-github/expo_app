import { test } from "node:test";
import assert from "node:assert/strict";
import { isUniqueViolation, RENEWAL_REF_PATTERN, renewalPeriodRef } from "./rider-subscription-renewal-ref.js";

test("the same subscription and due time always give the same reference", () => {
  const a = renewalPeriodRef(42, "1767225600000");
  assert.equal(a, "rider_sub_renew:42:due:1767225600000");
  assert.equal(renewalPeriodRef(42, "1767225600000"), a);
  assert.notEqual(renewalPeriodRef(42, "1769904000000"), a, "next period differs");
  assert.notEqual(renewalPeriodRef(43, "1767225600000"), a, "other subscription differs");
  assert.ok(RENEWAL_REF_PATTERN.test(a!));
});

test("invalid inputs give no reference (the row is skipped, never charged with a random one)", () => {
  for (const [id, due] of [
    [0, "1"], [-1, "1"], [1.5, "1"], [Number.NaN, "1"],
    [1, ""], [1, "abc"], [1, "-5"], [1, "1.5"], [1, "12345678901234567"],
  ] as const) {
    assert.equal(renewalPeriodRef(id, due), null, `${id} ${due}`);
  }
});

test("legacy time-based references do not match the 0663 pattern", () => {
  assert.equal(RENEWAL_REF_PATTERN.test("rider_sub_renew:42:1767225600000"), false);
});

test("unique violations are recognised directly and when wrapped by drizzle", () => {
  assert.equal(isUniqueViolation({ code: "23505" }), true);
  assert.equal(isUniqueViolation({ message: "x", cause: { code: "23505" } }), true);
  assert.equal(isUniqueViolation({ code: "23503" }), false);
  assert.equal(isUniqueViolation(null), false);
  assert.equal(isUniqueViolation(undefined), false);
});
