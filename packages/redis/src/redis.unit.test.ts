/**
 * Unit tests that need no Redis server. Network failure modes (refused, stall,
 * recovery) are covered by the fake-RESP harness described in
 * docs/redis-integration/REDIS_TEST_PLAN.md.
 *
 * Run: npm test --workspace=@gatimitra/redis
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { __resetBreakerForTests, breakerAllows, breakerState, recordFailure, recordSuccess } from "./breaker.js";
import { decodeValue, encodeValue, NEGATIVE } from "./codec.js";
import { __resetL1ForTests, l1Delete, l1DeletePrefix, l1Get, l1Set, l1Size } from "./l1.js";
import { fullKey, hashIdentifier, joinKey } from "./keys.js";
import net from "node:net";
import { flushCacheWrites, getOrLoad } from "./cache.js";
import { RedisUnavailableError } from "./breaker.js";
import { assertRedisIsolation, closeRedis } from "./client.js";
import { cacheTimeoutMs, commandTimeoutMs } from "./config.js";
import { invalidateCached, invalidateL1Prefix } from "./invalidate.js";
import { __resetLocalLocksForTests, acquireLock, withLock, withLockOutcome } from "./lock.js";

const ENV_KEYS = [
  "REDIS_URL",
  "NODE_ENV",
  "REDIS_OPTIONAL",
  "REDIS_LOCK_FALLBACK",
  "REDIS_KEY_PREFIX",
  "REDIS_KEY_HMAC_SECRET",
  "REDIS_BREAKER_FAILURES",
  "REDIS_BREAKER_WINDOW_MS",
  "REDIS_BREAKER_OPEN_MS",
  "REDIS_L1_MAX_ENTRIES",
  "REDIS_CACHE_ENABLED",
  "REDIS_ALLOW_REMOTE_IN_DEV",
  "REDIS_CACHE_TIMEOUT_MS",
  "REDIS_COMMAND_TIMEOUT_MS",
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
  __resetBreakerForTests();
  __resetL1ForTests();
  __resetLocalLocksForTests();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("breaker", () => {
  test("opens after N failures inside the window, fails fast, half-opens one probe", async () => {
    process.env.REDIS_BREAKER_FAILURES = "3";
    process.env.REDIS_BREAKER_OPEN_MS = "100";
    for (let i = 0; i < 3; i++) {
      assert.equal(breakerAllows(), true);
      recordFailure();
    }
    assert.equal(breakerState(), "open");
    assert.equal(breakerAllows(), false);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(breakerAllows(), true, "first call after openMs is the probe");
    assert.equal(breakerAllows(), false, "only one probe at a time");
    recordSuccess();
    assert.equal(breakerState(), "closed");
    assert.equal(breakerAllows(), true);
  });

  test("a failed probe re-opens the breaker", async () => {
    process.env.REDIS_BREAKER_FAILURES = "1";
    process.env.REDIS_BREAKER_OPEN_MS = "100"; // the configured minimum
    recordFailure();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(breakerAllows(), true);
    recordFailure();
    assert.equal(breakerState(), "open");
    assert.equal(breakerAllows(), false);
  });

  test("failures outside the window do not accumulate", async () => {
    process.env.REDIS_BREAKER_FAILURES = "2";
    process.env.REDIS_BREAKER_WINDOW_MS = "100";
    recordFailure();
    await new Promise((r) => setTimeout(r, 130));
    recordFailure();
    assert.equal(breakerState(), "closed");
  });
});

describe("codec", () => {
  test("small values round-trip as JSON, large values are brotli-compressed", async () => {
    const small = await encodeValue({ a: 1 }, 3);
    assert.equal(small[0], 0x4a);
    assert.deepEqual(await decodeValue(small, 3), { ok: true, negative: false, value: { a: 1 } });
    const bigValue = { items: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `Item number ${i}`, price: 100 + i })) };
    const big = await encodeValue(bigValue, 3);
    assert.equal(big[0], 0x42);
    assert.ok(big.length < Buffer.byteLength(JSON.stringify(bigValue)) / 3, `compressed ${big.length}`);
    assert.deepEqual(await decodeValue(big, 3), { ok: true, negative: false, value: bigValue });
  });

  test("schema mismatch, corrupt bytes and foreign values decode as a miss", async () => {
    const v = await encodeValue({ a: 1 }, 1);
    assert.deepEqual(await decodeValue(v, 2), { ok: false });
    assert.deepEqual(await decodeValue(Buffer.from([0x42, 1, 2, 3, 4]), 1), { ok: false });
    assert.deepEqual(await decodeValue(Buffer.from('{"a":1}'), 1), { ok: false });
    assert.deepEqual(await decodeValue(null, 1), { ok: false });
  });

  test("negative sentinel round-trips", async () => {
    const n = await encodeValue(NEGATIVE, 1);
    assert.deepEqual(await decodeValue(n, 1), { ok: true, negative: true });
  });
});

describe("l1", () => {
  test("bounded LRU evicts the least recently used entry", () => {
    process.env.REDIS_L1_MAX_ENTRIES = "2";
    l1Set("a", 1, false, 10_000);
    l1Set("b", 2, false, 10_000);
    assert.equal(l1Get("a").hit, true); // a is now most recent
    l1Set("c", 3, false, 10_000);
    assert.equal(l1Get("b").hit, false);
    assert.equal(l1Get("a").hit, true);
    assert.equal(l1Get("c").hit, true);
    assert.equal(l1Size(), 2);
  });

  test("entries expire and can be deleted by key or prefix", () => {
    const now = Date.now();
    l1Set("menu:1:a", 1, false, 1_000, now);
    l1Set("menu:1:b", 1, false, 1_000, now);
    l1Set("menu:2:a", 1, false, 1_000, now);
    assert.equal(l1Get("menu:1:a", now + 1_001).hit, false);
    assert.equal(l1DeletePrefix("menu:1:"), 1);
    assert.equal(l1Delete("menu:2:a"), true);
    assert.equal(l1Size(), 0);
  });
});

describe("keys", () => {
  test("prefix is applied, invalid keys are refused", () => {
    assert.equal(fullKey("menu:1"), "menu:1");
    process.env.REDIS_KEY_PREFIX = "gatimitra:prod:v1";
    assert.equal(fullKey("menu:1"), "gatimitra:prod:v1:menu:1");
    assert.throws(() => fullKey("bad key"));
    assert.throws(() => fullKey(""));
    assert.throws(() => joinKey("a", ""));
    assert.equal(joinKey("menu", 12, "item"), "menu:12:item");
    process.env.REDIS_KEY_PREFIX = "bad prefix!";
    assert.throws(() => fullKey("x"));
  });

  test("identifiers are hashed only with a secret; hash is keyed and domain-separated", () => {
    assert.equal(hashIdentifier("otp", "9113194305"), null);
    process.env.REDIS_KEY_HMAC_SECRET = "0123456789abcdef-test-secret";
    const a = hashIdentifier("otp", "9113194305")!;
    const b = hashIdentifier("ip", "9113194305")!;
    assert.equal(a.length, 22);
    assert.notEqual(a, b);
    assert.equal(/\d{10}/.test(a), false);
    process.env.REDIS_KEY_HMAC_SECRET = "another-secret-value-123";
    assert.notEqual(hashIdentifier("otp", "9113194305"), a);
  });
});

describe("getOrLoad without Redis", () => {
  test("concurrent misses share one loader call; then L1 serves", async () => {
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { v: calls };
    };
    const all = await Promise.all(Array.from({ length: 50 }, () => getOrLoad("cfg:a", loader, { ttlSec: 60 })));
    assert.equal(calls, 1);
    assert.ok(all.every((x) => x?.v === 1));
    assert.deepEqual(await getOrLoad("cfg:a", loader, { ttlSec: 60 }), { v: 1 });
    assert.equal(calls, 1);
  });

  test("loader errors are thrown and never cached", async () => {
    let calls = 0;
    await assert.rejects(getOrLoad("cfg:err", async () => { calls++; throw new Error("db down"); }, { ttlSec: 60 }));
    assert.deepEqual(await getOrLoad("cfg:err", async () => { calls++; return { ok: true }; }, { ttlSec: 60 }), { ok: true });
    assert.equal(calls, 2);
  });

  test("null results are cached only with negativeTtlSec", async () => {
    let calls = 0;
    const loader = async () => { calls++; return null; };
    await getOrLoad("cfg:none", loader, { ttlSec: 60 });
    await getOrLoad("cfg:none", loader, { ttlSec: 60 });
    assert.equal(calls, 2);
    await getOrLoad("cfg:neg", loader, { ttlSec: 60, negativeTtlSec: 30 });
    await getOrLoad("cfg:neg", loader, { ttlSec: 60, negativeTtlSec: 30 });
    assert.equal(calls, 3);
  });

  test("clone: true protects the cached value from caller mutation", async () => {
    const first = await getOrLoad("cfg:clone", async () => ({ list: [1] }), { ttlSec: 60, clone: true });
    first!.list.push(2);
    const second = await getOrLoad("cfg:clone", async () => ({ list: [9] }), { ttlSec: 60, clone: true });
    assert.deepEqual(second, { list: [1] });
  });
});

describe("locks without Redis", () => {
  test("production without opt-in: unavailable → work skipped (unchanged behaviour)", async () => {
    process.env.NODE_ENV = "production";
    let ran = 0;
    const r = await withLock("tick:money", 1_000, async () => { ran++; return 1; });
    assert.equal(r, null);
    assert.equal(ran, 0);
    const o = await withLockOutcome("tick:money", 1_000, async () => 1);
    assert.deepEqual(o, { ran: false, outcome: "unavailable" });
  });

  test("production with fallback local: runs, exclusive per key, TTL frees a hung holder", async () => {
    process.env.NODE_ENV = "production";
    const a = await acquireLock("tick:store", 80, { fallback: "local" });
    assert.equal(a.outcome, "acquired_local");
    const b = await acquireLock("tick:store", 80, { fallback: "local" });
    assert.equal(b.outcome, "held");
    await new Promise((r) => setTimeout(r, 100)); // holder never released (hung run)
    const c = await acquireLock("tick:store", 80, { fallback: "local" });
    assert.equal(c.outcome, "acquired_local");
    await a.handle?.release(); // stale token must not free c's slot
    const d = await acquireLock("tick:store", 80, { fallback: "local" });
    assert.equal(d.outcome, "held");
    await c.handle?.release();
  });

  test("REDIS_LOCK_FALLBACK=none turns the opt-in off", async () => {
    process.env.NODE_ENV = "production";
    process.env.REDIS_LOCK_FALLBACK = "none";
    const a = await acquireLock("tick:store", 1_000, { fallback: "local" });
    assert.equal(a.outcome, "unavailable");
  });

  test("development (optional mode) still runs every lock locally", async () => {
    process.env.NODE_ENV = "development";
    const r = await withLock("tick:any", 1_000, async () => "ran");
    assert.equal(r, "ran");
  });

  test("the lock is released when the work throws", async () => {
    process.env.NODE_ENV = "development";
    await assert.rejects(withLock("tick:boom", 1_000, async () => { throw new Error("x"); }));
    assert.equal(await withLock("tick:boom", 1_000, async () => "again"), "again");
  });
});

describe("stale in-flight loads", () => {
  function gated() {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let calls = 0;
    const loader = async () => {
      calls += 1;
      const n = calls;
      if (n === 1) await gate;
      return { n };
    };
    return { loader, open: () => open(), calls: () => calls };
  }

  test("invalidation mid-load: waiters get the result, later callers reload, stale value is not cached", async () => {
    const g = gated();
    const first = getOrLoad("cfg:stale", g.loader, { ttlSec: 60 });
    await new Promise((r) => setImmediate(r));
    await invalidateCached("cfg:stale");
    const second = await getOrLoad("cfg:stale", g.loader, { ttlSec: 60 }); // must not wait for the gate
    assert.deepEqual(second, { n: 2 });
    g.open();
    assert.deepEqual(await first, { n: 1 });
    assert.deepEqual(await getOrLoad("cfg:stale", g.loader, { ttlSec: 60 }), { n: 2 }); // L1 = fresh value
    assert.equal(g.calls(), 2);
  });

  test("prefix invalidation marks matching loads stale and leaves others alone", async () => {
    const g = gated();
    const first = getOrLoad("menu:s1:a", g.loader, { ttlSec: 60 });
    let otherCalls = 0;
    const other = getOrLoad("cfg:other", async () => { otherCalls++; await new Promise((r) => setTimeout(r, 10)); return { o: 1 }; }, { ttlSec: 60 });
    await new Promise((r) => setImmediate(r));
    await invalidateL1Prefix("menu:s1:");
    g.open();
    await Promise.all([first, other]);
    await getOrLoad("menu:s1:a", g.loader, { ttlSec: 60 });
    assert.equal(g.calls(), 2, "stale menu load was not cached");
    await getOrLoad("cfg:other", async () => { otherCalls++; return { o: 2 }; }, { ttlSec: 60 });
    assert.equal(otherCalls, 1, "unrelated load was cached normally");
  });
});

describe("deadlines", () => {
  test("defaults follow the measured latency budget (cache 250 ms, command ceiling 500 ms)", () => {
    assert.equal(cacheTimeoutMs(), 250);
    assert.equal(commandTimeoutMs(), 500);
    process.env.REDIS_CACHE_TIMEOUT_MS = "5";
    assert.equal(cacheTimeoutMs(), 20, "clamped to the minimum");
    process.env.REDIS_COMMAND_TIMEOUT_MS = "800";
    assert.equal(commandTimeoutMs(), 800);
  });

  async function withSilentServer(fn: () => Promise<void>): Promise<void> {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((sock) => {
      sockets.add(sock);
      sock.on("error", () => undefined);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as net.AddressInfo).port;
    process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
    try {
      await fn();
    } finally {
      await closeRedis();
      for (const sock of sockets) sock.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  test("with L2 enabled, a server that accepts but never replies costs one cache deadline", async () => {
    process.env.REDIS_CACHE_ENABLED = "true";
    process.env.REDIS_CACHE_TIMEOUT_MS = "150";
    await withSilentServer(async () => {
      const t0 = Date.now();
      const v = await getOrLoad("cfg:silent", async () => ({ ok: 1 }), { ttlSec: 60 });
      const ms = Date.now() - t0;
      assert.deepEqual(v, { ok: 1 });
      assert.ok(ms >= 130 && ms < 1_000, `took ${ms} ms`);
      await flushCacheWrites();
    });
  });

  test("L2 is opt-in: by default getOrLoad never waits on Redis", async () => {
    await withSilentServer(async () => {
      const t0 = Date.now();
      const v = await getOrLoad("cfg:l1only", async () => ({ ok: 2 }), { ttlSec: 60 });
      const ms = Date.now() - t0;
      assert.deepEqual(v, { ok: 2 });
      assert.ok(ms < 100, `took ${ms} ms`);
    });
  });
});

describe("environment isolation", () => {
  const REMOTE = "redis://default:not-a-secret@redis-00000.cloud.example.com:6379";

  test("outside production a remote REDIS_URL is refused", () => {
    process.env.NODE_ENV = "development";
    assert.throws(() => assertRedisIsolation(REMOTE), RedisUnavailableError);
    delete process.env.NODE_ENV; // unset counts as non-production
    assert.throws(() => assertRedisIsolation(REMOTE), RedisUnavailableError);
  });

  test("local hosts are always allowed", () => {
    process.env.NODE_ENV = "development";
    for (const u of [
      "redis://127.0.0.1:6379",
      "redis://localhost:6379",
      "redis://[::1]:6379",
      "redis://redis:6379",
      "redis://host.docker.internal:6379",
      "redis://cache.localhost:6379",
    ]) {
      assert.doesNotThrow(() => assertRedisIsolation(u), u);
    }
  });

  test("explicit opt-in and production are allowed", () => {
    process.env.NODE_ENV = "development";
    process.env.REDIS_ALLOW_REMOTE_IN_DEV = "true";
    assert.doesNotThrow(() => assertRedisIsolation(REMOTE));
    delete process.env.REDIS_ALLOW_REMOTE_IN_DEV;
    process.env.NODE_ENV = "production";
    assert.doesNotThrow(() => assertRedisIsolation(REMOTE));
  });

  test("the refusal message never contains the URL or its password", () => {
    process.env.NODE_ENV = "development";
    assert.throws(
      () => assertRedisIsolation(REMOTE),
      (err: unknown) =>
        err instanceof RedisUnavailableError &&
        !err.message.includes("not-a-secret") &&
        !err.message.includes("cloud.example.com"),
    );
  });
});

describe("getOrLoad maxAgeMs (value-derived lifetime)", () => {
  test("an entry never outlives its own validity, even with a longer L1 TTL", async () => {
    let calls = 0;
    const loader = async () => ({ n: ++calls, validUntil: Date.now() + 60 });
    const opts = { ttlSec: 300, l1TtlMs: 30_000, maxAgeMs: (v: { validUntil: number }) => v.validUntil - Date.now() };
    await getOrLoad("cfg:cap", loader, opts);
    await getOrLoad("cfg:cap", loader, opts);
    assert.equal(calls, 1, "served from L1 while valid");
    await new Promise((r) => setTimeout(r, 90));
    const third = await getOrLoad("cfg:cap", loader, opts);
    assert.equal(calls, 2, "reloaded once its validity passed");
    assert.equal(third?.n, 2);
  });

  test("an already-invalid value is returned but never cached", async () => {
    let calls = 0;
    const opts = { ttlSec: 300, maxAgeMs: () => 0 };
    await getOrLoad("cfg:cap0", async () => ({ n: ++calls }), opts);
    await getOrLoad("cfg:cap0", async () => ({ n: ++calls }), opts);
    assert.equal(calls, 2);
  });

  test("null/undefined cap means the normal TTL applies", async () => {
    let calls = 0;
    const opts = { ttlSec: 300, maxAgeMs: () => null };
    await getOrLoad("cfg:capnull", async () => ({ n: ++calls }), opts);
    await getOrLoad("cfg:capnull", async () => ({ n: ++calls }), opts);
    assert.equal(calls, 1);
  });
});
