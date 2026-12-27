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


/** Minimal model of runCommand + pipeline (TTL / GET) over the same store, for the legacy-key reads. */
const fakeRunCommand = {
  fail: false,
  reads: 0,
  async run(_op: string, _family: string, fn: (r: unknown) => Promise<unknown>) {
    if (fakeRunCommand.fail) throw new Error("redis down");
    fakeRunCommand.reads++;
    const ops: Array<() => unknown> = [];
    const p = {
      ttl(k: string) { ops.push(() => ttlOf(k)); return p; },
      get(k: string) { ops.push(() => { const e = store.get(k); return e && e.exp > now() ? e.v : null; }); return p; },
      async exec() { return ops.map((o) => [null, o()]); },
    };
    return fn({ pipeline: () => p });
  },
};

/**
 * Stand-in for the database ledger (otpSendDbLimiter.ts; its SQL is tested on
 * real PostgreSQL in otpSendDbLimiter.pg.test.ts): cooldown only, per phone key.
 */
const fakeLedger = {
  fail: false,
  calls: 0,
  last: new Map<string, number>(),
  async check(key: string, limits: { minIntervalSec: number }) {
    fakeLedger.calls++;
    if (fakeLedger.fail) throw new Error("database down");
    const at = fakeLedger.last.get(key);
    if (at != null && now() - at < limits.minIntervalSec * 1000) {
      return { allowed: false as const, reason: "cooldown" as const, retryAfterSec: limits.minIntervalSec };
    }
    fakeLedger.last.set(key, now());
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
      runCommand: (op: string, family: string, fn: (r: unknown) => Promise<unknown>) => fakeRunCommand.run(op, family, fn),
    },
  });
  mock.module("./otpSendDbLimiter.js", {
    namedExports: {
      checkAndRecordOtpSendDb: (key: string, limits: { minIntervalSec: number }) => fakeLedger.check(key, limits),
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

async function withLedgerFlag<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.OTP_GUARD_DB_LEDGER;
  if (value === undefined) delete process.env.OTP_GUARD_DB_LEDGER;
  else process.env.OTP_GUARD_DB_LEDGER = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.OTP_GUARD_DB_LEDGER;
    else process.env.OTP_GUARD_DB_LEDGER = prev;
  }
}

test("OTP_GUARD_DB_LEDGER parsing: default off; only on/true/1 turn it on", async () => {
  const { otpDbLedgerEnabled } = await import("./otpSendGuard.js");
  assert.equal(otpDbLedgerEnabled({}), false);
  for (const v of ["", "off", "false", "0", "yes", "flase"]) assert.equal(otpDbLedgerEnabled({ OTP_GUARD_DB_LEDGER: v }), false, v);
  for (const v of ["on", "ON", "true", "1", " on "]) assert.equal(otpDbLedgerEnabled({ OTP_GUARD_DB_LEDGER: v }), true, v);
});

test("Redis error, ledger flag unset (default): in-process limiter, the ledger is never called (current production behaviour)", async () => {
  await withLedgerFlag(undefined, async () => {
    store.clear();
    const { __resetOtpSendGuardMemoryForTests } = await import("./otpSendGuard.js");
    __resetOtpSendGuardMemoryForTests();
    const callsBefore = fakeLedger.calls;
    const opts = { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 };
    fakeLimiter.failNext = true;
    assert.equal((await checkAndRecordOtpSend("+917000000011", opts)).allowed, true);
    fakeLimiter.failNext = true;
    const b = await checkAndRecordOtpSend("+917000000011", opts);
    assert.equal(b.allowed === false && b.reason, "cooldown", "the second send is limited, not unlimited");
    fakeLimiter.failNext = true;
    assert.equal((await checkAndRecordOtpSend("+917000000012", opts)).allowed, true, "another number is not refused");
    assert.equal(fakeLedger.calls, callsBefore, "the ledger is not used while the flag is off");
  });
});

test("Redis error, ledger flag on: the database ledger decides (shared across replicas)", async () => {
  await withLedgerFlag("on", async () => {
    store.clear();
    const { __resetOtpSendGuardMemoryForTests } = await import("./otpSendGuard.js");
    __resetOtpSendGuardMemoryForTests();
    fakeLedger.last.clear();
    const callsBefore = fakeLedger.calls;
    const opts = { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 };
    fakeLimiter.failNext = true;
    const a = await checkAndRecordOtpSend("+917000000001", opts);
    assert.equal(a.allowed, true);
    // A different replica: no in-process state, the ledger still blocks.
    __resetOtpSendGuardMemoryForTests();
    fakeLimiter.failNext = true;
    const b = await checkAndRecordOtpSend("+917000000001", opts);
    assert.equal(b.allowed, false);
    assert.equal(b.allowed === false && b.reason, "cooldown");
    assert.equal(fakeLedger.calls - callsBefore, 2, "both decisions came from the ledger");
  });
});

for (const flag of [undefined, "on"] as const) {
  test(`Redis down AND the ledger failing (0671 absent), flag ${flag ?? "unset"}: limited, never unlimited, never refuse-all`, async () => {
    await withLedgerFlag(flag, async () => {
      store.clear();
      const { __resetOtpSendGuardMemoryForTests } = await import("./otpSendGuard.js");
      __resetOtpSendGuardMemoryForTests();
      const opts = { minIntervalSec: 60, window15mCap: 3, window1hCap: 5, dailyCap: 15 };
      fakeLedger.fail = true;
      try {
        // One number hammered 10 times: exactly one SMS (cooldown), not ten.
        let allowed = 0;
        for (let i = 0; i < 10; i++) {
          fakeLimiter.failNext = true;
          if ((await checkAndRecordOtpSend("+917000000002", opts)).allowed) allowed++;
        }
        assert.equal(allowed, 1, "never unlimited");
        // Fresh numbers each get their first SMS.
        for (const phone of ["+917000000003", "+917000000004", "+917000000005"]) {
          fakeLimiter.failNext = true;
          assert.equal((await checkAndRecordOtpSend(phone, opts)).allowed, true, "never refuse every send");
        }
      } finally {
        fakeLedger.fail = false;
      }
      // Redis back: normal limiting again.
      assert.equal((await checkAndRecordOtpSend("+917000000006", opts)).allowed, true);
    });
  });
}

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

// ── U-11 cut-over: with the HMAC secret set, sends recorded under the legacy names still count ──

test("cut-over: a legacy cooldown blocks the first hashed send and records nothing", async () => {
  store.clear();
  hmacSecretSet = true;
  try {
    store.set("otp:send:cd:9333333333", { v: "1", exp: now() + 40_000 });
    const r = await checkAndRecordOtpSend("+919333333333", { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 });
    assert.equal(r.allowed, false);
    assert.equal(r.allowed === false && r.reason, "cooldown");
    assert.ok(r.allowed === false && r.retryAfterSec > 0 && r.retryAfterSec <= 40);
    assert.equal([...store.keys()].some((k) => k.startsWith("rl:otp:")), false, "blocked send not recorded under the new keys");
  } finally {
    hmacSecretSet = false;
  }
});

test("cut-over: legacy window and daily counts reduce the caps of the hashed counters", async () => {
  store.clear();
  hmacSecretSet = true;
  try {
    const opts = { minIntervalSec: 1, window15mCap: 3, window1hCap: 100, dailyCap: 100 };
    store.set("otp:send:w15:9444444444", { v: "2", exp: now() + 600_000 });
    assert.equal((await checkAndRecordOtpSend("+919444444444", opts)).allowed, true, "2 legacy + 1 = cap");
    for (const k of [...store.keys()]) if (k.endsWith(":cd")) store.delete(k);
    const over = await checkAndRecordOtpSend("+919444444444", opts);
    assert.equal(over.allowed === false && over.reason, "window_15m");

    store.clear();
    const date = new Date().toISOString().slice(0, 10);
    store.set(`otp:send:day:9444444444:${date}`, { v: "3", exp: now() + 3_600_000 });
    const day = await checkAndRecordOtpSend("+919444444444", { minIntervalSec: 1, window15mCap: 100, window1hCap: 100, dailyCap: 3 });
    assert.equal(day.allowed === false && day.reason, "daily_cap");
  } finally {
    hmacSecretSet = false;
  }
});

test("cut-over: OTP_GUARD_LEGACY_KEYS=off stops the legacy reads; a legacy read error never unblocks", async () => {
  store.clear();
  hmacSecretSet = true;
  try {
    store.set("otp:send:cd:9666666666", { v: "1", exp: now() + 40_000 });
    process.env.OTP_GUARD_LEGACY_KEYS = "off";
    const before = fakeRunCommand.reads;
    const r = await checkAndRecordOtpSend("+919666666666", { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 });
    assert.equal(r.allowed, true);
    assert.equal(fakeRunCommand.reads, before, "no legacy read once switched off");
    delete process.env.OTP_GUARD_LEGACY_KEYS;

    fakeRunCommand.fail = true;
    const again = await checkAndRecordOtpSend("+919666666666", { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 });
    assert.equal(again.allowed === false && again.reason, "cooldown", "the hashed limit still applies");
  } finally {
    fakeRunCommand.fail = false;
    delete process.env.OTP_GUARD_LEGACY_KEYS;
    hmacSecretSet = false;
  }
});

test("without the HMAC secret there is no second read (legacy keys are the keys)", async () => {
  store.clear();
  hmacSecretSet = false;
  const before = fakeRunCommand.reads;
  assert.equal((await checkAndRecordOtpSend("+919777777001", { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 })).allowed, true);
  assert.equal(fakeRunCommand.reads, before);
});
