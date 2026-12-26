/**
 * Concurrent rate-limit race: only one of many parallel sends for the same phone may pass cooldown.
 * Run: node --experimental-test-module-mocks --import tsx --test src/modules/auth/otpSendGuard.concurrent.test.ts
 */
import assert from "node:assert/strict";
import { test, mock, before } from "node:test";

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
      runCommand: async () => {
        throw new Error("not used: no HMAC secret in this test");
      },
    },
  });
  ({ checkAndRecordOtpSend } = await import("./otpSendGuard.js"));
});

test("concurrent requests for one phone: at most one allowed under cooldown", async () => {
  store.clear();
  const phone = "+919700000001";
  const results = await Promise.all(
    Array.from({ length: 20 }, () =>
      checkAndRecordOtpSend(phone, {
        minIntervalSec: 60,
        window15mCap: 100,
        window1hCap: 100,
        dailyCap: 100,
      }),
    ),
  );
  const allowed = results.filter((r) => r.allowed).length;
  assert.equal(allowed, 1, `expected exactly 1 allowed, got ${allowed}`);
});
