/**
 * Real Redis 8 failure modes against a DISPOSABLE container this suite starts
 * and removes itself (never the shared development server): stalls, refusal,
 * restart, killed connections, memory pressure, eviction, OOM, reconnect storms.
 *
 * Needs REDIS_IT_DOCKER (docker binary) and REDIS_INTEGRATION_URL (the loaders'
 * "database", which stays up while the disposable Redis fails). Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  adminClient,
  dockerBin,
  integrationUrl,
  packageEnv,
  PREFIX,
  sleep,
  startChildren,
  startDisposableRedis,
  usePackageEnv,
  waitFor,
  type Child,
  type Disposable,
} from "./harness.js";

const DB_URL = integrationUrl();
const skip = DB_URL && dockerBin() ? false : "REDIS_IT_DOCKER and REDIS_INTEGRATION_URL required";
const FAST_BREAKER = { REDIS_BREAKER_OPEN_MS: "1000", REDIS_CONNECT_TIMEOUT_MS: "1000" };

describe("real Redis failure modes (disposable container)", { skip }, () => {
  let box: Disposable;
  let admin: ReturnType<typeof adminClient>;
  let R: typeof import("../src/index.js");
  let breaker: typeof import("../src/breaker.js");
  let l1: typeof import("../src/l1.js");

  const reset = async () => {
    await R.closeRedis();
    breaker.__resetBreakerForTests();
    l1.__resetL1ForTests();
  };
  const ensureUp = async () => {
    try {
      box.docker("start", box.name);
    } catch {
      /* running */
    }
    await waitFor(async () => {
      try {
        return (await admin.ping()) === "PONG";
      } catch {
        return false;
      }
    }, 30_000, 100);
  };

  before(async () => {
    box = await startDisposableRedis();
    admin = adminClient(box.url);
    usePackageEnv(box.url, FAST_BREAKER);
    R = await import("../src/index.js");
    breaker = await import("../src/breaker.js");
    l1 = await import("../src/l1.js");
  });
  after(async () => {
    await R.closeRedis().catch(() => undefined);
    admin.disconnect();
    box.remove();
  });

  test("stall (CLIENT PAUSE 1500 ms): cache read bounded to ~250 ms, lock → unavailable within ~500 ms, late lock SET cleared", async () => {
    await reset();
    assert.equal(await R.pingRedis() !== null, true);
    const pauser = adminClient(box.url);
    await pauser.call("CLIENT", "PAUSE", "1500", "ALL");
    const t0 = performance.now();
    const v = await R.getOrLoad("stall:k", async () => ({ v: "db" }), { ttlSec: 60, family: "it" });
    const cacheMs = performance.now() - t0;
    assert.deepEqual(v, { v: "db" });
    const t1 = performance.now();
    const lock = await R.acquireLock("stall-lock", 10_000);
    const lockMs = performance.now() - t1;
    assert.equal(lock.outcome, "unavailable");
    console.log(`[measure] stalled server: cache read answered in ${cacheMs.toFixed(0)} ms (deadline 250), lock in ${lockMs.toFixed(0)} ms (deadline 500)`);
    assert.ok(cacheMs < 450, `cache ${cacheMs}`);
    assert.ok(lockMs < 800, `lock ${lockMs}`);
    await sleep(1_900); // pause over: queued commands execute now
    assert.equal(await admin.exists(`${PREFIX}lock:stall-lock`), 0, "the late SET NX was cleared by the queued token release");
    pauser.disconnect();
  });

  test("stall: a mutation sent before the deadline still executes afterwards (why mutations are never re-sent)", async () => {
    await reset();
    await R.pingRedis();
    const pauser = adminClient(box.url);
    await pauser.call("CLIENT", "PAUSE", "1000", "WRITE");
    await assert.rejects(
      R.runCommand("incr", "it", (r) => r.incr(`${PREFIX}late:counter`), { deadlineMs: 100 }),
      /deadline|timed out/,
    );
    assert.equal(await admin.get(`${PREFIX}late:counter`), null, "not yet executed");
    await sleep(1_300);
    assert.equal(await admin.get(`${PREFIX}late:counter`), "1", "executed once after the stall; a retry would have made it 2");
    pauser.disconnect();
  });

  test("refused (container stopped): fail fast, breaker opens, open breaker costs <5 ms, single-flight protects the DB", async () => {
    await reset();
    await R.pingRedis();
    box.docker("stop", "-t", "0", box.name);
    const perCall: number[] = [];
    for (let i = 0; i < 8; i++) {
      const t = performance.now();
      const v = await R.getOrLoad(`down:${i}`, async () => ({ v: `db-${i}` }), { ttlSec: 60, family: "it" });
      perCall.push(performance.now() - t);
      assert.deepEqual(v, { v: `db-${i}` });
    }
    assert.equal(breaker.breakerState(), "open");
    let loads = 0;
    const t = performance.now();
    const many = await Promise.all(
      Array.from({ length: 100 }, () =>
        R.getOrLoad("down:shared", async () => {
          loads++;
          await sleep(20);
          return { v: "db" };
        }, { ttlSec: 60, family: "it" }),
      ),
    );
    const sharedMs = performance.now() - t;
    assert.equal(loads, 1, "100 concurrent callers during the outage → one DB load");
    assert.ok(many.every((m) => m?.v === "db"));
    console.log(`[measure] refused: first calls ${perCall.map((x) => x.toFixed(0)).join("/")} ms; breaker open; 100 callers in ${sharedMs.toFixed(0)} ms with 1 load`);
    const t2 = performance.now();
    await assert.rejects(R.runCommand("get", "it", (r) => r.get("x")), /circuit open/);
    assert.ok(performance.now() - t2 < 5);

    await ensureUp();
    const recoverStart = Date.now();
    await waitFor(async () => (await R.pingRedis()) !== null, 15_000, 100);
    console.log(`[measure] recovery after restart: ${Date.now() - recoverStart} ms until the first successful command`);
    await R.getOrLoad("up:again", async () => ({ v: "fresh" }), { ttlSec: 60, family: "it" });
    await R.flushCacheWrites();
    assert.equal(await admin.exists(`${PREFIX}up:again`), 1, "L2 writes resume after recovery");
    assert.equal(breaker.breakerState(), "closed");
  });

  test("offline queue off: a command while reconnecting fails immediately instead of queueing", async () => {
    await reset();
    await R.pingRedis();
    box.docker("stop", "-t", "0", box.name);
    await waitFor(() => R.redisHealth().connections.client === "reconnecting" || R.redisHealth().connections.client === "connecting", 5_000, 20).catch(() => 0);
    await sleep(50);
    const t = performance.now();
    await assert.rejects(R.runCommand("get", "it", (r) => r.get("x")));
    const ms = performance.now() - t;
    console.log(`[measure] command during reconnect rejected in ${ms.toFixed(1)} ms (status ${R.redisHealth().connections.client})`);
    assert.ok(ms < 1_200, `${ms}`);
    await ensureUp();
  });

  test("eviction (allkeys-lru, maxmemory 3 MB): evicted entries reload; every answer stays correct", async () => {
    await reset();
    await admin.config("SET", "maxmemory", "3mb");
    await admin.config("SET", "maxmemory-policy", "allkeys-lru");
    try {
      const N = 3_000;
      const value = (i: number) => ({ id: i, pad: `${i}-`.repeat(300) });
      for (let i = 0; i < N; i += 100) {
        await Promise.all(Array.from({ length: 100 }, (_, j) => R.getOrLoad(`ev:${i + j}`, async () => value(i + j), { ttlSec: 600, family: "it", l1TtlMs: 0 })));
      }
      await R.flushCacheWrites();
      const info = await admin.info("stats");
      const evicted = Number(/evicted_keys:(\d+)/.exec(info)?.[1] ?? 0);
      assert.ok(evicted > 0, "memory pressure evicted keys");
      let reloads = 0;
      for (let i = 0; i < N; i += 100) {
        const got = await Promise.all(
          Array.from({ length: 100 }, (_, j) =>
            R.getOrLoad(`ev:${i + j}`, async () => {
              reloads++;
              return value(i + j);
            }, { ttlSec: 600, family: "it", l1TtlMs: 0 }),
          ),
        );
        got.forEach((g, j) => assert.equal(g?.id, i + j));
      }
      console.log(`[measure] eviction: ${evicted} keys evicted; ${reloads}/${N} reads reloaded from the loader; all ${N} answers correct`);
      assert.ok(reloads > 0);
    } finally {
      await admin.config("SET", "maxmemory", "0");
      await admin.config("SET", "maxmemory-policy", "noeviction");
    }
  });

  test("full memory with noeviction (OOM): cache degrades silently, limiter never says 'allowed', lock unavailable, breaker stays closed", async () => {
    await reset();
    await R.pingRedis();
    await admin.config("SET", "maxmemory", "1"); // below current usage → every write is refused
    try {
      const v = await R.getOrLoad("oom:k", async () => ({ v: "db" }), { ttlSec: 60, family: "it" });
      assert.deepEqual(v, { v: "db" });
      await R.flushCacheWrites();
      assert.equal(await admin.exists(`${PREFIX}oom:k`), 0);
      await assert.rejects(
        R.checkAndRecordLimits({ cooldownKey: `${PREFIX}rl:cd:x`, cooldownSec: 30, windows: [{ key: `${PREFIX}rl:w:x`, ttlSec: 60, cap: 3 }] }),
        /OOM/,
      );
      assert.equal((await R.acquireLock("oom-lock", 5_000)).outcome, "unavailable");
      assert.equal(breaker.breakerState(), "closed", "OOM is a reply: the transport is healthy");
    } finally {
      await admin.config("SET", "maxmemory", "0");
    }
  });

  test("lock { fallback: 'skip' } never runs without Redis, even in optional mode", async () => {
    await reset();
    process.env.REDIS_OPTIONAL = "true";
    box.docker("stop", "-t", "0", box.name);
    try {
      let ran = 0;
      const skipped = await R.withLockOutcome("money-tick", 5_000, async () => ran++, { fallback: "skip" });
      const devDefault = await R.withLockOutcome("dev-tick", 5_000, async () => ran++);
      assert.equal(skipped.ran, false);
      assert.equal(skipped.outcome, "unavailable");
      assert.equal(devDefault.ran, true, "optional mode still falls back for ordinary locks");
      assert.equal(ran, 1);
    } finally {
      process.env.REDIS_OPTIONAL = "false";
      await ensureUp();
    }
  });

  describe("multi-instance outages", () => {
    let kids: Child[] = [];
    before(async () => {
      await ensureUp();
      kids = await startChildren(4, packageEnv(box.url, FAST_BREAKER));
      await Promise.all(kids.map((k) => k.call("setSource", { url: DB_URL })));
    });
    after(async () => {
      await Promise.all(kids.map((k) => k.stop()));
    });

    const src = `${PREFIX}src:outage`;

    test("Pub/Sub subscriber killed → re-subscribes by itself; next invalidation is delivered", async () => {
      const db = adminClient(DB_URL);
      await db.set(src, "v1");
      await Promise.all(kids.map((k) => k.call("startListener")));
      const channel = `${PREFIX}inv`;
      await waitFor(async () => Number((await admin.pubsub("NUMSUB", channel))[1]) >= 4, 10_000, 25);
      await admin.client("KILL", "TYPE", "pubsub");
      const t0 = Date.now();
      await waitFor(async () => Number((await admin.pubsub("NUMSUB", channel))[1]) >= 4, 15_000, 25);
      const resubMs = Date.now() - t0;
      for (const k of kids) await k.call("getOrLoad", { key: "ps:k", srcKey: src });
      await db.set(src, "v2");
      await kids[0].call("invalidate", { keys: ["ps:k"] });
      await waitFor(async () => {
        const hits = await Promise.all(kids.slice(1).map((k) => k.call<{ hit: boolean }>("l1", { key: "ps:k" })));
        return hits.every((h) => !h.hit);
      }, 3_000, 5);
      console.log(`[measure] pub/sub: all 4 subscribers back ${resubMs} ms after CLIENT KILL; invalidation delivered after re-subscribe`);
      db.disconnect();
    });

    test("restart while 4 instances serve: callers keep getting DB answers; network attempts bounded by the breaker", async () => {
      const db = adminClient(DB_URL);
      await db.set(src, "steady");
      box.docker("stop", "-t", "0", box.name);
      const waves = 4;
      const perWave: number[][] = [];
      for (let w = 0; w < waves; w++) {
        const res = await Promise.all(
          kids.map((k) => k.call<{ values: string[]; loads: number }>("getOrLoad", { key: `storm:${w}`, srcKey: src, n: 100, flush: false })),
        );
        assert.ok(res.every((r) => r.values.every((v) => v === "steady")), `wave ${w}: ${JSON.stringify(res.map((r) => r.values[0]))}`);
        perWave.push(res.map((r) => r.loads));
      }
      const stats = await Promise.all(kids.map((k) => k.call<{ stats: { commands: Record<string, number> }; breaker: string }>("stats")));
      const network = stats.map((s) => (s.stats.commands.unavailable ?? 0) + (s.stats.commands.timeout ?? 0));
      const shortCircuited = stats.map((s) => s.stats.commands.breaker_open ?? 0);
      console.log(`[measure] storm: 4 instances × ${waves} waves × 100 callers; loads per instance per wave ${JSON.stringify(perWave)}; network attempts ${network}; breaker short-circuits ${shortCircuited}`);
      assert.ok(perWave.every((w) => w.every((n) => n === 1)), "one DB load per key per instance");
      assert.ok(network.every((n) => n <= 12), `network attempts ${network}`);
      await ensureUp();
      await waitFor(async () => {
        const r = await kids[0].call<{ values: string[] }>("getOrLoad", { key: `after:${Date.now()}`, srcKey: src });
        await kids[0].call("flush");
        return r.values[0] === "steady" && (await kids[0].call<{ breaker: string }>("stats")).breaker === "closed";
      }, 20_000, 200);
      db.disconnect();
    });
  });
});
