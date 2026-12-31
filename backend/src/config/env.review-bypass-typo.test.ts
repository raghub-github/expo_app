/**
 * Review-login bypass flags fail closed on a typo ("flase" = off) and say so in the log, once per
 * process for each value. getEnv() runs on many request paths; production logged the same three
 * lines ~9,500 times a day each.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { warnReviewBypassFlagTypos } from "./env.js";

test("a typo warns once per flag value, not on every getEnv()", () => {
  const seen: string[] = [];
  const env = { GOOGLE_REVIEW_MODE: "flase-once-test", REVIEW_LOGIN_BYPASS_ENABLED: "flase-once-test" };
  for (let i = 0; i < 5; i++) warnReviewBypassFlagTypos(env, (m) => seen.push(m));
  assert.equal(seen.length, 2);
  assert.ok(seen.every((m) => m.includes("treated as FALSE")));
});

test("a different typo value warns again; valid booleans and unset flags never warn", () => {
  const seen: string[] = [];
  warnReviewBypassFlagTypos({ RIDER_REVIEW_LOGIN_BYPASS_ENABLED: "ture-a" }, (m) => seen.push(m));
  warnReviewBypassFlagTypos({ RIDER_REVIEW_LOGIN_BYPASS_ENABLED: "ture-b" }, (m) => seen.push(m));
  assert.equal(seen.length, 2);
  for (const v of ["true", "false", "1", "0", " FALSE ", "", undefined]) {
    warnReviewBypassFlagTypos({ GOOGLE_REVIEW_MODE: v }, (m) => seen.push(m));
  }
  assert.equal(seen.length, 2);
});
