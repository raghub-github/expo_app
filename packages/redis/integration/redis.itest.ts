/**
 * Real Redis 8 integration — non-destructive behaviour, single and multiple
 * processes. Runs against REDIS_INTEGRATION_URL (a local server; use a
 * dedicated logical DB, e.g. redis://127.0.0.1:6380/9). Skipped when unset.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  adminClient,
  cleanupRunKeys,
  integrationUrl,
  packageEnv,
  percentile,
  PREFIX,
  sleep,
  startChildren,
  usePackageEnv,
  waitFor,
  type Child,
} from "./harness.js";

const URL = integrationUrl();
const skip = URL ? false : "REDIS_INTEGRATION_URL not set";

describe("real Redis: commands, codec, TTL, L1/L2 modes (in-process)", { skip }, () => {
  let admin: ReturnType<typeof adminClient>;
  let R: typeof import("../src/index.js");
  let l1: typeof import("../src/l1.js");

  before(async () => {
    usePackageEnv(URL);
    R = await import("../src/index.js");
    l1 = await import("../src/l1.js");
    admin = adminClient(URL);
  });
  after(async () => {
    await cleanupRunKeys(admin);
    await R.closeRedis();
    admin.disconnect();
  });

  test("GET / SET / MGET / pipeline / TTL / PX expiry through runCommand", async () => {
    const k = (s: string) => `${PREFIX}basic:${s}`;
    await R.runCommand("set", "it", (r) => r.set(k("a"), "1", "EX", 60));
    await R.runCommand("set", "it", (r) => r.set(k("b"), "2", "EX", 60));
    assert.deepEqual(await R.runCommand("mget", "it", (r) => r.mget(k("a"), k("b"), k("none"))), ["1", "2", null]);
    const piped = await R.runCommand("pipe", "it", (r) =>
      r.pipeline().incr(k("n")).incr(k("n")).expire(k("n"), 30).ttl(k("n")).exec(),
    );
    assert.equal(piped?.[1]?.[1], 2);
    const ttl = Number(piped?.[3]?.[1]);
    assert.ok(ttl > 0 && ttl <= 30, `ttl ${ttl}`);
    await R.runCommand("set", "it", (r) => r.set(k("px"), "x", "PX", 150));
    assert.equal(await admin.get(k("px")), "x");
    await sleep(300);
    assert.equal(await admin.get(k("px")), null, "PX expiry");
  });

  test("codec: small values stored as JSON (0x4a), >2 KB as brotli (0x42); both round-trip from L2", async () => {
    const small = { name: "small" };
    const big = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `item-${i}`, price: i * 3 })) };
    assert.equal(await R.getOrLoad("codec:small", async () => small, { ttlSec: 60, family: "it" }), small);
    assert.equal(await R.getOrLoad("codec:big", async () => big, { ttlSec: 60, family: "it" }), big);
    await R.flushCacheWrites();
    const rawSmall = await admin.getBuffer(`${PREFIX}codec:small`);
    const rawBig = await admin.getBuffer(`${PREFIX}codec:big`);
    assert.equal(rawSmall?.[0], 0x4a);
    assert.equal(rawBig?.[0], 0x42);
    assert.ok((rawBig?.length ?? 0) < JSON.stringify(big).length / 3, `brotli shrank ${JSON.stringify(big).length} → ${rawBig?.length}`);
    l1.__resetL1ForTests();
    let loads = 0;
    const back = await R.getOrLoad("codec:big", async () => {
      loads++;
      return null;
    }, { ttlSec: 60, family: "it" });
    assert.deepEqual(back, big);
    assert.equal(loads, 0, "served from L2 after L1 reset");
  });

  test("L2 TTL is jittered within ±10 %, and maxAgeMs caps it", async () => {
    await R.getOrLoad("ttl:plain", async () => ({ x: 1 }), { ttlSec: 100, family: "it" });
    await R.getOrLoad("ttl:capped", async () => ({ x: 2 }), { ttlSec: 100, family: "it", maxAgeMs: () => 5_000 });
    await R.flushCacheWrites();
    const plain = await admin.ttl(`${PREFIX}ttl:plain`);
    const capped = await admin.ttl(`${PREFIX}ttl:capped`);
    assert.ok(plain >= 89 && plain <= 110, `plain ttl ${plain}`);
    assert.ok(capped >= 1 && capped <= 5, `capped ttl ${capped}`);
  });

  test("REDIS_CACHE_ENABLED=false: L1 + loader only, nothing written to Redis", async () => {
    process.env.REDIS_CACHE_ENABLED = "false";
    try {
      await R.getOrLoad("disabled:k", async () => ({ x: 1 }), { ttlSec: 60, family: "it" });
      await R.flushCacheWrites();
      assert.equal(await admin.exists(`${PREFIX}disabled:k`), 0);
    } finally {
      process.env.REDIS_CACHE_ENABLED = "true";
    }
  });

  test("L1 is bounded by REDIS_L1_MAX_ENTRIES", async () => {
    process.env.REDIS_L1_MAX_ENTRIES = "50";
    try {
      l1.__resetL1ForTests();
      for (let i = 0; i < 200; i++) await R.getOrLoad(`l1bound:${i}`, async () => ({ i }), { ttlSec: 5, family: "it", redis: false });
      assert.ok(l1.l1Size() <= 50, `l1 size ${l1.l1Size()}`);
    } finally {
      delete process.env.REDIS_L1_MAX_ENTRIES;
    }
  });

  test("500 callers at cold start share one connection wait (no listener pile-up)", async () => {
    await R.closeRedis();
    l1.__resetL1ForTests();
    const warnings: string[] = [];
    const onWarn = (w: Error) => warnings.push(w.name);
    process.on("warning", onWarn);
    try {
      const out = await Promise.all(
        Array.from({ length: 500 }, (_, i) => R.getOrLoad(`cold:${i % 50}`, async () => ({ i }), { ttlSec: 30, family: "it" })),
      );
      assert.equal(out.length, 500);
      await sleep(50);
      assert.ok(!warnings.includes("MaxListenersExceededWarning"), warnings.join(","));
    } finally {
      process.off("warning", onWarn);
    }
  });

  test("200 concurrent misses in one process → one load (single-flight)", async () => {
    let loads = 0;
    const out = await Promise.all(
      Array.from({ length: 200 }, () =>
        R.getOrLoad("sf:k", async () => {
          loads++;
          await sleep(50);
          return { v: "ok" };
        }, { ttlSec: 60, family: "it" }),
      ),
    );
    assert.equal(loads, 1);
    assert.ok(out.every((o) => o?.v === "ok"));
  });

  test("negative caching stores the sentinel and answers null without reloading", async () => {
    let loads = 0;
    const loader = async () => {
      loads++;
      return null;
    };
    assert.equal(await R.getOrLoad("neg:k", loader, { ttlSec: 60, negativeTtlSec: 30, family: "it" }), null);
    await R.flushCacheWrites();
    l1.__resetL1ForTests();
    assert.equal(await R.getOrLoad("neg:k", loader, { ttlSec: 60, negativeTtlSec: 30, family: "it" }), null);
    assert.equal(loads, 1);
    const ttl = await admin.ttl(`${PREFIX}neg:k`);
    assert.ok(ttl > 0 && ttl <= 30, `negative ttl ${ttl}`);
  });

  test("latency on a local server: warm L1 vs warm L2 vs loader (measured, not asserted against prod)", async () => {
    const samples = { l1: [] as number[], l2: [] as number[] };
    await R.getOrLoad("lat:k", async () => ({ v: "x".repeat(500) }), { ttlSec: 60, family: "it" });
    await R.flushCacheWrites();
    for (let i = 0; i < 200; i++) {
      let t = performance.now();
      await R.getOrLoad("lat:k", async () => null, { ttlSec: 60, family: "it" });
      samples.l1.push(performance.now() - t);
      l1.l1Delete("lat:k");
      t = performance.now();
      await R.getOrLoad("lat:k", async () => null, { ttlSec: 60, family: "it" });
      samples.l2.push(performance.now() - t);
    }
    const fmt = (a: number[]) => `p50=${percentile(a, 50).toFixed(3)} p95=${percentile(a, 95).toFixed(3)} p99=${percentile(a, 99).toFixed(3)} ms`;
    console.log(`[measure] warm L1 ${fmt(samples.l1)} | warm L2 ${fmt(samples.l2)}`);
    assert.ok(percentile(samples.l1, 50) < percentile(samples.l2, 50));
  });
});

describe("real Redis: multiple processes (4 children = 4 backend instances)", { skip }, () => {
  let admin: ReturnType<typeof adminClient>;
  let kids: Child[] = [];

  before(async () => {
    admin = adminClient(URL);
    kids = await startChildren(4, packageEnv(URL));
  });
  after(async () => {
    await Promise.all(kids.map((k) => k.stop()));
    await cleanupRunKeys(admin);
    admin.disconnect();
  });

  const src = (s: string) => `${PREFIX}src:${s}`;
  type GL = { values: Array<string | null>; loads: number; ms: number };

  test("shared L2: after one instance loads, the other three hit Redis (one DB load in total)", async () => {
    await admin.set(src("a"), "v1");
    const first = await kids[0].call<GL>("getOrLoad", { key: "mp:a", srcKey: src("a"), n: 50 });
    assert.equal(first.loads, 1);
    const rest = await Promise.all(kids.slice(1).map((k) => k.call<GL>("getOrLoad", { key: "mp:a", srcKey: src("a"), n: 50 })));
    assert.deepEqual(rest.map((r) => r.loads), [0, 0, 0]);
    assert.ok(rest.every((r) => r.values.every((v) => v === "v1")));
    assert.equal(Number(await admin.get(`${src("a")}:loads`)), 1);
  });

  test("simultaneous cold miss on 4 instances × 50 callers → at most one load per instance", async () => {
    await admin.set(src("b"), "v1");
    const res = await Promise.all(kids.map((k) => k.call<GL>("getOrLoad", { key: "mp:b", srcKey: src("b"), n: 50, delayMs: 100 })));
    const total = Number(await admin.get(`${src("b")}:loads`));
    assert.ok(res.every((r) => r.loads <= 1), `per-instance loads ${res.map((r) => r.loads)}`);
    assert.ok(total >= 1 && total <= 4, `total loads ${total}`);
    assert.ok(res.every((r) => r.values.every((v) => v === "v1")));
    console.log(`[measure] cold miss, 200 callers on 4 instances → ${total} DB loads`);
  });

  test("invalidation reaches every instance's L1 through Pub/Sub; next read sees the new value", async () => {
    await Promise.all(kids.map((k) => k.call("startListener")));
    const channel = `${PREFIX}inv`;
    await waitFor(async () => Number((await admin.pubsub("NUMSUB", channel))[1]) >= 4, 5_000, 25);
    await admin.set(src("c"), "v1");
    for (const k of kids) await k.call("getOrLoad", { key: "mp:c", srcKey: src("c") });
    for (const k of kids) assert.deepEqual(await k.call("l1", { key: "mp:c" }), { hit: true, value: "v1" });

    const times: number[] = [];
    for (let round = 0; round < 10; round++) {
      await admin.set(src("c"), `v${round + 2}`);
      for (const k of kids) await k.call("getOrLoad", { key: "mp:c", srcKey: src("c") });
      const t0 = Date.now();
      await kids[0].call("invalidate", { keys: ["mp:c"] });
      await waitFor(async () => {
        const hits = await Promise.all(kids.slice(1).map((k) => k.call<{ hit: boolean }>("l1", { key: "mp:c" })));
        return hits.every((h) => !h.hit);
      }, 3_000, 2);
      times.push(Date.now() - t0);
      const after = await Promise.all(kids.map((k) => k.call<GL>("getOrLoad", { key: "mp:c", srcKey: src("c") })));
      assert.ok(after.every((r) => r.values[0] === `v${round + 2}`), `round ${round}: ${after.map((r) => r.values[0])}`);
    }
    console.log(`[measure] cross-instance invalidation (incl. IPC polling) p50=${percentile(times, 50)} ms max=${Math.max(...times)} ms`);
  });

  test("a load that started before an invalidation never leaves the old value in Redis", async () => {
    // Instance 1 starts a slow load (reads v-old, then takes 400 ms); instance 2
    // changes the source and invalidates while that load is in flight.
    await Promise.all(kids.map((k) => k.call("startListener")));
    let stale = 0;
    for (let round = 0; round < 10; round++) {
      const key = `mp:race:${round}`;
      await admin.set(src(`r${round}`), "v-old");
      const slow = kids[0].call<GL>("getOrLoad", { key, srcKey: src(`r${round}`), delayMs: 400 });
      await sleep(120);
      await admin.set(src(`r${round}`), "v-new");
      await kids[1].call("invalidate", { keys: [key] });
      await slow;
      await sleep(300); // let any late write and the listener's repair settle
      const raw = await admin.getBuffer(`${PREFIX}${key}`);
      if (raw && raw.toString("utf8").includes("v-old")) stale++;
      const later = await kids[2].call<GL>("getOrLoad", { key, srcKey: src(`r${round}`) });
      assert.equal(later.values[0], "v-new", `round ${round}`);
    }
    assert.equal(stale, 0, `${stale}/10 rounds left v-old in Redis`);
  });

  test("distributed lock: 4 instances × 25 attempts never overlap", async () => {
    const res = await Promise.all(
      kids.map((k) =>
        k.call<{ ran: number; held: number; unavailable: number; overlaps: number }>("lockLoop", {
          lockKey: "it-lock:mutex",
          insideKey: `${PREFIX}inside`,
          iterations: 25,
          holdMs: 8,
          ttlMs: 5_000,
        }),
      ),
    );
    const sum = (f: (r: (typeof res)[number]) => number) => res.reduce((a, r) => a + f(r), 0);
    assert.equal(sum((r) => r.overlaps), 0);
    assert.equal(sum((r) => r.unavailable), 0);
    assert.equal(sum((r) => r.ran) + sum((r) => r.held), 100);
    assert.ok(sum((r) => r.ran) >= 4, `ran ${sum((r) => r.ran)}`);
    console.log(`[measure] lock contention: ran=${sum((r) => r.ran)} held=${sum((r) => r.held)} overlaps=0`);
  });

  test("lock TTL expiry: a slow holder cannot release the next owner's lock", async () => {
    const lockKey = "it-lock:expiry";
    const full = `${PREFIX}lock:${lockKey}`;
    const a = kids[0].call<{ ran: boolean }>("holdLock", { lockKey, ttlMs: 300, holdMs: 900 });
    await sleep(450); // A's Redis lock has expired; A is still working
    const b = kids[1].call<{ ran: boolean }>("holdLock", { lockKey, ttlMs: 5_000, holdMs: 1_000 });
    await sleep(150);
    const bToken = await admin.get(full);
    assert.ok(bToken, "B holds the lock");
    assert.equal((await a).ran, true); // A finishes and releases by ITS token
    assert.equal(await admin.get(full), bToken, "A's release did not delete B's lock");
    assert.equal((await b).ran, true);
    assert.equal(await admin.exists(full), 0, "B released its own lock");
  });

  test("OTP limiter is atomic across instances: shared window cap 10 → exactly 10 allowed of 200", async () => {
    const window = { key: `${PREFIX}rl:ip:203.0.113.7`, ttlSec: 600, cap: 10 };
    const res = await Promise.all(
      kids.map((k, ki) =>
        k.call<string[]>("limiter", {
          attempts: Array.from({ length: 50 }, (_, i) => ({
            cooldownKey: `${PREFIX}rl:cd:phone-${ki}-${i}`,
            cooldownSec: 30,
            windows: [window],
          })),
        }),
      ),
    );
    const flat = res.flat();
    assert.equal(flat.filter((r) => r === "allowed").length, 10);
    assert.equal(flat.filter((r) => r.startsWith("error")).length, 0);
    assert.equal(flat.filter((r) => r === "blocked:1").length, 190);
  });

  test("OTP limiter cooldown: 100 concurrent sends for one phone from 4 instances → exactly 1 allowed", async () => {
    const res = await Promise.all(
      kids.map((k) =>
        k.call<string[]>("limiter", {
          attempts: Array.from({ length: 25 }, () => ({
            cooldownKey: `${PREFIX}rl:cd:same-phone`,
            cooldownSec: 30,
            windows: [{ key: `${PREFIX}rl:phone:same`, ttlSec: 3_600, cap: 5 }],
          })),
        }),
      ),
    );
    const flat = res.flat();
    assert.equal(flat.filter((r) => r === "allowed").length, 1);
    assert.equal(flat.filter((r) => r === "blocked:0").length, 99);
    assert.equal(Number(await admin.get(`${PREFIX}rl:phone:same`)), 1, "blocked attempts are not counted");
  });
});
