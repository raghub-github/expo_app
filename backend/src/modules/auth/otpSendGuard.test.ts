import assert from "node:assert/strict";
import { test, mock, before } from "node:test";

/**
 * Per-phone OTP send guard — the anti-SMS-bomb / anti-billing-runaway limit. Tested against a
 * tiny in-memory Redis fake so the cooldown + window + daily-cap + per-number isolation are pinned.
 * Run needs `--experimental-test-module-mocks` (see package.json "test").
 */

type Entry = { v: string; exp: number };
const store = new Map<string, Entry>();
const now = () => Date.now();

/**
 * In-memory model of @gatimitra/redis checkAndRecordLimits (the Lua script's contract):
 * cooldown SET NX EX, then INCR each window in order (TTL set on the first count, and
 * re-set when a counter has none), blocking on the first window above its cap. The body
 * has no awaits, so it is atomic like the script.
 */
const ttlOf = (key: string): number => {
  const e = store.get(key);
  if (!e || e.exp <= now()) return -2;
  if (e.exp === Number.POSITIVE_INFINITY) return -1;
  return Math.ceil((e.exp - now()) / 1000);
};

type LimitCheck = { cooldownKey: string; cooldownSec: number; windows: Array<{ key: string; ttlSec: number; cap: number }> };

const fakeLimiter = {
  failNext: false,
  async checkAndRecordLimits(check: LimitCheck) {
    if (fakeLimiter.failNext) {
      fakeLimiter.failNext = false;
      throw new Error("redis down");
    }
    const cd = store.get(check.cooldownKey);
    if (cd && cd.exp > now()) return { allowed: false as const, blockedBy: 0, ttlSec: ttlOf(check.cooldownKey) };
    store.set(check.cooldownKey, { v: "1", exp: now() + check.cooldownSec * 1000 });
    for (let i = 0; i < check.windows.length; i++) {
      const w = check.windows[i]!;
      const e = store.get(w.key);
      const alive = e != null && e.exp > now();
      const n = (alive ? Number(e!.v) : 0) + 1;
      const exp = alive && e!.exp !== Number.POSITIVE_INFINITY ? e!.exp : now() + w.ttlSec * 1000;
      store.set(w.key, { v: String(n), exp });
      if (n > w.cap) return { allowed: false as const, blockedBy: i + 1, ttlSec: ttlOf(w.key) };
    }
    return { allowed: true as const };
  },
};

let hmacSecretSet = false;

let checkAndRecordOtpSend: typeof import("./otpSendGuard.js").checkAndRecordOtpSend;

before(async () => {
  mock.module("@gatimitra/redis", {
    namedExports: {
      checkAndRecordLimits: (c: LimitCheck) => fakeLimiter.checkAndRecordLimits(c),
      fullKey: (k: string) => k,
      hashIdentifier: (_d: string, v: string) => (hmacSecretSet ? `h${v.length}x` : null),
      isRedisConfigured: () => true,
    },
  });
  ({ checkAndRecordOtpSend } = await import("./otpSendGuard.js"));
});

test("cooldown blocks a second send within the interval", async () => {
  store.clear();
  const r1 = await checkAndRecordOtpSend("+919113194305", {
    minIntervalSec: 60,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 100,
  });
  assert.equal(r1.allowed, true);
  const r2 = await checkAndRecordOtpSend("+919113194305", {
    minIntervalSec: 60,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 100,
  });
  assert.equal(r2.allowed, false);
  assert.equal(r2.allowed === false && r2.reason, "cooldown");
});

test("15-minute window blocks after N sends", async () => {
  store.clear();
  for (let i = 0; i < 3; i++) {
    const r = await checkAndRecordOtpSend("+919999999999", {
      minIntervalSec: 1,
      window15mCap: 3,
      window1hCap: 100,
      dailyCap: 100,
    });
    assert.equal(r.allowed, true, `send ${i} should pass`);
    store.delete("otp:send:cd:9999999999");
  }
  const over = await checkAndRecordOtpSend("+919999999999", {
    minIntervalSec: 1,
    window15mCap: 3,
    window1hCap: 100,
    dailyCap: 100,
  });
  assert.equal(over.allowed, false);
  assert.equal(over.allowed === false && over.reason, "window_15m");
});

test("hourly window blocks after N sends", async () => {
  store.clear();
  for (let i = 0; i < 5; i++) {
    const r = await checkAndRecordOtpSend("+918888888888", {
      minIntervalSec: 1,
      window15mCap: 100,
      window1hCap: 5,
      dailyCap: 100,
    });
    assert.equal(r.allowed, true, `send ${i} should pass`);
    store.delete("otp:send:cd:8888888888");
  }
  const over = await checkAndRecordOtpSend("+918888888888", {
    minIntervalSec: 1,
    window15mCap: 100,
    window1hCap: 5,
    dailyCap: 100,
  });
  assert.equal(over.allowed, false);
  assert.equal(over.allowed === false && over.reason, "window_1h");
});

test("daily cap blocks after N sends", async () => {
  store.clear();
  for (let i = 0; i < 3; i++) {
    const r = await checkAndRecordOtpSend("+917777777777", {
      minIntervalSec: 1,
      window15mCap: 100,
      window1hCap: 100,
      dailyCap: 3,
    });
    assert.equal(r.allowed, true, `send ${i} should pass`);
    store.delete("otp:send:cd:7777777777");
  }
  const over = await checkAndRecordOtpSend("+917777777777", {
    minIntervalSec: 1,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 3,
  });
  assert.equal(over.allowed, false);
  assert.equal(over.allowed === false && over.reason, "daily_cap");
});

test("different numbers are limited independently", async () => {
  store.clear();
  const a = await checkAndRecordOtpSend("+919111111111", {
    minIntervalSec: 60,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 100,
  });
  const b = await checkAndRecordOtpSend("+919222222222", {
    minIntervalSec: 60,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 100,
  });
  assert.equal(a.allowed, true);
  assert.equal(b.allowed, true);
});

test("+91 / bare variants of the same number share one limit", async () => {
  store.clear();
  const a = await checkAndRecordOtpSend("+919113194305", {
    minIntervalSec: 60,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 100,
  });
  const b = await checkAndRecordOtpSend("9113194305", {
    minIntervalSec: 60,
    window15mCap: 100,
    window1hCap: 100,
    dailyCap: 100,
  });
  assert.equal(a.allowed, true);
  assert.equal(b.allowed, false); // same last-10 digits → same cooldown key
});

test("Redis error falls back to the in-memory limiter (never unlimited)", async () => {
  store.clear();
  const { __resetOtpSendGuardMemoryForTests } = await import("./otpSendGuard.js");
  __resetOtpSendGuardMemoryForTests();
  const opts = { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 };
  fakeLimiter.failNext = true;
  const a = await checkAndRecordOtpSend("+917000000001", opts);
  assert.equal(a.allowed, true);
  fakeLimiter.failNext = true;
  const b = await checkAndRecordOtpSend("+917000000001", opts);
  assert.equal(b.allowed, false);
  assert.equal(b.allowed === false && b.reason, "cooldown");
});

test("legacy key names are unchanged while no HMAC secret is configured", async () => {
  hmacSecretSet = false;
  const { otpLimitKeys } = await import("./otpSendGuard.js");
  const keys = otpLimitKeys("9113194305", new Date("2026-12-20T10:00:00Z"));
  assert.deepEqual(keys, {
    cooldown: "otp:send:cd:9113194305",
    w15: "otp:send:w15:9113194305",
    w1h: "otp:send:w1h:9113194305",
    day: "otp:send:day:9113194305:2026-12-20",
  });
});

test("with an HMAC secret no phone digits appear in any key, all keys share one hash tag", async () => {
  hmacSecretSet = true;
  try {
    const { otpLimitKeys } = await import("./otpSendGuard.js");
    const keys = otpLimitKeys("9113194305", new Date("2026-12-20T10:00:00Z"));
    for (const k of Object.values(keys)) {
      assert.equal(/\d{10}/.test(k), false, k);
      assert.ok(k.startsWith("rl:otp:{"), k);
    }
    const tags = new Set(Object.values(keys).map((k) => k.slice(k.indexOf("{"), k.indexOf("}") + 1)));
    assert.equal(tags.size, 1);
  } finally {
    hmacSecretSet = false;
  }
});

test("a counter stuck without TTL heals instead of blocking forever", async () => {
  store.clear();
  // Simulate the old crash between INCR and EXPIRE: counter over cap, no expiry.
  store.set("otp:send:w15:9555555555", { v: "50", exp: Number.POSITIVE_INFINITY });
  const r = await checkAndRecordOtpSend("+919555555555", {
    minIntervalSec: 1,
    window15mCap: 3,
    window1hCap: 100,
    dailyCap: 100,
  });
  assert.equal(r.allowed, false);
  assert.equal(r.allowed === false && r.reason, "window_15m");
  // The counter now has the window TTL, so it expires on its own.
  const e = store.get("otp:send:w15:9555555555")!;
  assert.ok(Number.isFinite(e.exp) && e.exp - Date.now() <= 15 * 60 * 1000);
});
