/**
 * U-11 on a real (local) Redis: the atomic per-phone limiter, the switch to
 * HMAC-keyed identifiers, and the 24 h cut-over in which sends recorded under
 * the legacy key names — by the backend (prefixed) or by a web app's own guard
 * (unprefixed) — still count against the same caps. Also expiry and a
 * concurrent burst across the switch.
 *
 *   REDIS_INTEGRATION_URL=redis://127.0.0.1:6380/9 \
 *     node --import tsx/esm --test src/modules/auth/otpSendGuard.cutover.redis.test.ts
 *
 * Skips without REDIS_INTEGRATION_URL; refuses anything but a local Redis.
 * Every key is under a per-run prefix or uses a synthetic per-run number, and
 * is deleted afterwards.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

const INTEGRATION_URL = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
if (INTEGRATION_URL && !/^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/.test(INTEGRATION_URL)) {
  throw new Error("REDIS_INTEGRATION_URL must be a local Redis");
}
const skip = INTEGRATION_URL ? false : "REDIS_INTEGRATION_URL not set";

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_") && k !== "REDIS_INTEGRATION_URL") delete process.env[k];
delete process.env.OTP_GUARD_LEGACY_KEYS;
const PREFIX = `it-otp-${process.pid}-${Date.now()}`;
if (INTEGRATION_URL) {
  process.env.REDIS_URL = INTEGRATION_URL;
  process.env.REDIS_KEY_PREFIX = PREFIX;
  process.env.REDIS_OPTIONAL = "false";
}

const G = await import("./otpSendGuard.js");
const R = await import("@gatimitra/redis");

const HMAC_SECRET = "it-otp-cutover-hmac-secret-0123456789";
const BIG = { window15mCap: 100, window1hCap: 100, dailyCap: 100 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Synthetic numbers unique to this run (the unprefixed web-app keys share db 9 with nothing else of ours).
const runDigits = String(Date.now() % 1_000_000).padStart(6, "0");
let seq = 0;
const unprefixedKeys = new Set<string>();
function newPhone(): { phone: string; key: string } {
  const key = `90${runDigits}${String(++seq).padStart(2, "0")}`;
  return { phone: `+91${key}`, key };
}

function secretOn(on: boolean): void {
  if (on) process.env.REDIS_KEY_HMAC_SECRET = HMAC_SECRET;
  else delete process.env.REDIS_KEY_HMAC_SECRET;
}

describe("OTP send guard on real Redis (U-11 cut-over)", { skip }, () => {
  let redis: ReturnType<typeof R.getRedis>;

  before(async () => {
    redis = R.getRedis();
    await R.ensureRedisConnected(redis);
  });

  beforeEach(() => {
    secretOn(false);
    delete process.env.OTP_GUARD_LEGACY_KEYS;
    G.__resetOtpSendGuardMemoryForTests();
  });

  after(async () => {
    try {
      if (!redis) return;
      let cursor = "0";
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", `${PREFIX}:*`, "COUNT", 500);
        cursor = next;
        if (keys.length) await redis.del(...keys);
      } while (cursor !== "0");
      if (unprefixedKeys.size) await redis.del(...unprefixedKeys);
    } finally {
      secretOn(false);
      await R.closeRedis().catch(() => undefined);
    }
  });

  it("without the HMAC secret: one atomic call writes the four legacy keys, prefixed, all with a TTL", async () => {
    const { phone, key } = newPhone();
    assert.deepEqual(await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG }), { allowed: true });
    const k = G.otpLimitKeys(key);
    assert.ok(k.cooldown.startsWith(`${PREFIX}:otp:send:cd:`), "legacy name under the environment prefix");
    for (const name of [k.cooldown, k.w15, k.w1h, k.day]) {
      const ttl = await redis.ttl(name);
      assert.ok(ttl > 0, `${name} has a TTL (${ttl})`);
    }
    assert.equal(await redis.get(k.w15), "1");
    const again = await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG });
    assert.equal(again.allowed, false);
    assert.equal(!again.allowed && again.reason, "cooldown");
  });

  it("with the secret: no phone digits in any key that was written", async () => {
    secretOn(true);
    const { phone, key } = newPhone();
    assert.deepEqual(await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG }), { allowed: true });
    const k = G.otpLimitKeys(key);
    for (const name of Object.values(k)) {
      assert.equal(name.includes(key), false, name);
      assert.ok((await redis.ttl(name)) > 0, `${name} written with a TTL`);
    }
    for (const legacy of G.legacyOtpLimitKeys(key)) {
      assert.equal(await redis.exists(legacy.cooldown, legacy.w15), 0, "nothing new under the legacy names");
    }
  });

  it("switching the secret on: a cooldown recorded under the legacy keys still holds, and records nothing new", async () => {
    const { phone, key } = newPhone();
    assert.deepEqual(await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG }), { allowed: true });
    secretOn(true);
    const r = await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG });
    assert.equal(r.allowed, false);
    assert.equal(!r.allowed && r.reason, "cooldown");
    assert.ok(!r.allowed && r.retryAfterSec > 0 && r.retryAfterSec <= 60);
    const hashed = G.otpLimitKeys(key);
    assert.equal(await redis.exists(hashed.cooldown, hashed.w15), 0, "a blocked send is not recorded under the new keys");
  });

  it("legacy counts reduce the caps across the switch; cooldowns expire on their own", async () => {
    const { phone, key } = newPhone();
    const opts = { minIntervalSec: 1, window15mCap: 3, window1hCap: 100, dailyCap: 100 };
    assert.equal((await G.checkAndRecordOtpSend(phone, opts)).allowed, true);
    await sleep(1_150);
    assert.equal((await G.checkAndRecordOtpSend(phone, opts)).allowed, true, "the 1 s cooldown expired");
    assert.equal(await redis.get(G.legacyOtpLimitKeys(key)[0]!.w15), "2");
    await sleep(1_150);
    secretOn(true);
    assert.equal((await G.checkAndRecordOtpSend(phone, opts)).allowed, true, "2 legacy + 1 new = cap 3");
    await sleep(1_150);
    const over = await G.checkAndRecordOtpSend(phone, opts);
    assert.equal(over.allowed, false);
    assert.equal(!over.allowed && over.reason, "window_15m", "the 4th send in 15 minutes is refused");
    assert.ok(!over.allowed && over.retryAfterSec > 0 && over.retryAfterSec <= 15 * 60);
  });

  it("a web app's own (unprefixed) legacy keys count too: cooldown and the hourly cap", async () => {
    secretOn(true);
    const a = newPhone();
    const webCd = `otp:send:cd:${a.key}`;
    unprefixedKeys.add(webCd);
    await redis.set(webCd, "1", "EX", 45);
    const r1 = await G.checkAndRecordOtpSend(a.phone, { minIntervalSec: 60, ...BIG });
    assert.equal(!r1.allowed && r1.reason, "cooldown");
    assert.ok(!r1.allowed && r1.retryAfterSec > 0 && r1.retryAfterSec <= 45, "retry after the web app's own cooldown");

    const b = newPhone();
    const webHour = `otp:send:w1h:${b.key}`;
    unprefixedKeys.add(webHour);
    await redis.set(webHour, "5", "EX", 3_000);
    const r2 = await G.checkAndRecordOtpSend(b.phone, { minIntervalSec: 1, window15mCap: 100, window1hCap: 5, dailyCap: 100 });
    assert.equal(r2.allowed, false);
    assert.equal(!r2.allowed && r2.reason, "window_1h");
  });

  it("OTP_GUARD_LEGACY_KEYS=off (after the 24 h cut-over): legacy keys are no longer read", async () => {
    secretOn(true);
    process.env.OTP_GUARD_LEGACY_KEYS = "off";
    const { phone, key } = newPhone();
    const webCd = `otp:send:cd:${key}`;
    unprefixedKeys.add(webCd);
    await redis.set(webCd, "1", "EX", 45);
    assert.deepEqual(await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG }), { allowed: true });
    const again = await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG });
    assert.equal(!again.allowed && again.reason, "cooldown", "the new keys still limit");
  });

  it("a concurrent burst for one phone right after the switch: exactly one send allowed", async () => {
    const { phone } = newPhone();
    secretOn(true);
    const rs = await Promise.all(Array.from({ length: 12 }, () => G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG })));
    assert.equal(rs.filter((r) => r.allowed).length, 1);
    assert.ok(rs.filter((r) => !r.allowed).every((r) => !r.allowed && r.reason === "cooldown"));
  });

  it("a burst with a legacy send already recorded: none allowed", async () => {
    const { phone } = newPhone();
    assert.equal((await G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG })).allowed, true);
    secretOn(true);
    const rs = await Promise.all(Array.from({ length: 12 }, () => G.checkAndRecordOtpSend(phone, { minIntervalSec: 60, ...BIG })));
    assert.equal(rs.filter((r) => r.allowed).length, 0);
  });
});
