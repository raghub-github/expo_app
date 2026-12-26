/**
 * U-11: the decision rules of the database fallback for the OTP send limit
 * (pure; the SQL runs in otpSendDbLimiter.pg.test.ts on real PostgreSQL).
 *
 *   node --import tsx/esm --test src/modules/auth/otpSendDbLimiter.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
const L = await import("./otpSendDbLimiter.js");

const LIMITS = { minIntervalSec: 60, window15mCap: 3, window1hCap: 5, dailyCap: 15 };
const none = { lastAgeMs: null, w15: 0, w15OldestAgeMs: null, w1h: 0, w1hOldestAgeMs: null, day: 0, dayOldestAgeMs: null };

describe("OTP ledger decisions", () => {
  it("no previous send: allowed", () => {
    assert.deepEqual(L.decideFromLedger(none, LIMITS), { allowed: true });
  });

  it("cooldown first, with the time left", () => {
    const d = L.decideFromLedger({ ...none, lastAgeMs: 20_000, w15: 1, w15OldestAgeMs: 20_000, w1h: 1, w1hOldestAgeMs: 20_000, day: 1, dayOldestAgeMs: 20_000 }, LIMITS);
    assert.deepEqual(d, { allowed: false, reason: "cooldown", retryAfterSec: 40 });
    const edge = L.decideFromLedger({ ...none, lastAgeMs: 60_000, w15: 1, w1h: 1, day: 1 }, LIMITS);
    assert.deepEqual(edge, { allowed: true }, "exactly the interval: allowed");
  });

  it("15 min, 1 h and day caps in that order, retry when the oldest leaves the window", () => {
    const w15 = L.decideFromLedger({ ...none, lastAgeMs: 120_000, w15: 3, w15OldestAgeMs: 14 * 60_000, w1h: 9, w1hOldestAgeMs: 3_000_000, day: 99, dayOldestAgeMs: 1 }, LIMITS);
    assert.deepEqual(w15, { allowed: false, reason: "window_15m", retryAfterSec: 60 });
    const w1h = L.decideFromLedger({ ...none, lastAgeMs: 120_000, w15: 2, w15OldestAgeMs: 1, w1h: 5, w1hOldestAgeMs: 59 * 60_000, day: 5, dayOldestAgeMs: 59 * 60_000 }, LIMITS);
    assert.deepEqual(w1h, { allowed: false, reason: "window_1h", retryAfterSec: 60 });
    const day = L.decideFromLedger({ ...none, lastAgeMs: 2 * 3_600_000, day: 15, dayOldestAgeMs: 23 * 3_600_000 }, LIMITS);
    assert.deepEqual(day, { allowed: false, reason: "daily_cap", retryAfterSec: 3600 });
  });

  it("a send recorded a moment after the check clock (negative age) is still in cooldown", () => {
    const d = L.decideFromLedger({ ...none, lastAgeMs: -5, w15: 1, w1h: 1, day: 1 }, LIMITS);
    assert.equal(!d.allowed && d.reason, "cooldown");
  });

  it("without REDIS_KEY_HMAC_SECRET there is no phone hash and the check refuses (caller fails closed)", async () => {
    assert.equal(L.otpLedgerPhoneHash("9876543210"), null);
    const fakeSql = Object.assign(async () => [], { begin: async () => assert.fail("no database call without a secret") });
    await assert.rejects(() => L.checkAndRecordOtpSendDb("9876543210", LIMITS, fakeSql as never), /REDIS_KEY_HMAC_SECRET/);
  });

  it("with the secret: an HMAC, never the number, one per phone", () => {
    process.env.REDIS_KEY_HMAC_SECRET = "unit-test-hmac-secret-0123456789";
    try {
      const a = L.otpLedgerPhoneHash("9876543210")!;
      assert.match(a, /^[A-Za-z0-9_-]{16,64}$/, "fits the 0671 CHECK constraint");
      assert.ok(!a.includes("9876543210"));
      assert.equal(L.otpLedgerPhoneHash("9876543210"), a);
      assert.notEqual(L.otpLedgerPhoneHash("9876543211"), a);
    } finally {
      delete process.env.REDIS_KEY_HMAC_SECRET;
    }
  });
});
