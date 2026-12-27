import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createStoreBatchCache } from "./store-batch-cache.js";

function harness(opts: { ttlMs?: number; maxEntries?: number; enabled?: () => boolean } = {}) {
  let clock = 1_000;
  const calls: number[][] = [];
  let fail = false;
  let gate: Promise<void> | null = null;
  const cache = createStoreBatchCache<string>({
    name: "test",
    ttlMs: opts.ttlMs ?? 60_000,
    maxEntries: opts.maxEntries ?? 100,
    enabled: opts.enabled,
    now: () => clock,
    load: async (ids) => {
      calls.push([...ids].sort((a, b) => a - b));
      if (gate) await gate;
      if (fail) throw Object.assign(new Error("boom"), { code: "57014" });
      // stores with an even id have a value; odd ids have none
      return new Map(ids.filter((id) => id % 2 === 0).map((id) => [id, `v${id}@${clock}`]));
    },
  });
  return {
    cache,
    calls,
    tick: (ms: number) => void (clock += ms),
    setFail: (v: boolean) => void (fail = v),
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
  };
}

describe("store batch cache", () => {
  test("one load for all missing stores; hits served without loading", async () => {
    const h = harness();
    const a = await h.cache.get([2, 4, 5]);
    assert.deepEqual(h.calls, [[2, 4, 5]]);
    assert.deepEqual([...a.entries()].sort(), [[2, "v2@1000"], [4, "v4@1000"]]);
    const b = await h.cache.get([2, 4, 5, 6]);
    assert.deepEqual(h.calls, [[2, 4, 5], [6]], "only the new store is loaded; the store with no value is not reloaded");
    assert.equal(b.get(6), "v6@1000");
    assert.equal(b.has(5), false);
    const s = h.cache.stats();
    assert.equal(s.loads, 2);
    assert.equal(s.hits, 3);
  });

  test("entries expire after the TTL", async () => {
    const h = harness({ ttlMs: 1_000 });
    await h.cache.get([2]);
    h.tick(999);
    await h.cache.get([2]);
    assert.equal(h.calls.length, 1);
    h.tick(1);
    const r = await h.cache.get([2]);
    assert.equal(h.calls.length, 2, "reloaded at expiry");
    assert.equal(r.get(2), "v2@2000");
  });

  test("concurrent requests for the same stores share one load", async () => {
    const h = harness();
    const release = h.hold();
    const p1 = h.cache.get([2, 4]);
    const p2 = h.cache.get([4, 6]);
    await new Promise((r) => setImmediate(r));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(h.calls, [[2, 4], [6]], "store 4 was not loaded twice");
    assert.equal(r1.get(4), "v4@1000");
    assert.equal(r2.get(4), "v4@1000");
    assert.equal(r2.get(6), "v6@1000");
  });

  test("a failed load is not cached and reaches the caller", async () => {
    const h = harness();
    h.setFail(true);
    await assert.rejects(h.cache.get([2]), /boom/);
    h.setFail(false);
    const r = await h.cache.get([2]);
    assert.equal(r.get(2), "v2@1000");
    assert.equal(h.calls.length, 2);
  });

  test("bounded: least recently used stores are evicted first", async () => {
    const h = harness({ maxEntries: 2 });
    await h.cache.get([2]);
    await h.cache.get([4]);
    await h.cache.get([2]); // 2 becomes most recent
    await h.cache.get([6]); // evicts 4
    assert.equal(h.cache.stats().entries, 2);
    assert.equal(h.cache.stats().evictions, 1);
    await h.cache.get([2]);
    assert.equal(h.calls.length, 3, "2 still cached");
    await h.cache.get([4]);
    assert.equal(h.calls.length, 4, "4 was evicted");
  });

  test("clear() and forget() win over a load already running", async () => {
    const h = harness();
    let release = h.hold();
    const p = h.cache.get([2, 4]);
    await new Promise((r) => setImmediate(r));
    h.cache.forget(2);
    release();
    await p;
    await h.cache.get([2, 4]);
    assert.deepEqual(h.calls, [[2, 4], [2]], "the running load did not store store 2 after forget; 4 stayed");
    await h.cache.get([2]);
    assert.equal(h.calls.length, 2, "a load after forget() is stored as usual");
    release = h.hold();
    const q = h.cache.get([8]);
    await new Promise((r) => setImmediate(r));
    h.cache.clear();
    release();
    await q;
    await h.cache.get([8]);
    assert.equal(h.calls.at(-1)?.[0], 8);
    assert.equal(h.calls.filter((c) => c[0] === 8).length, 2, "not stored after clear()");
  });

  test("disabled: every call goes to the loader", async () => {
    let on = false;
    const h = harness({ enabled: () => on });
    await h.cache.get([2]);
    await h.cache.get([2]);
    assert.equal(h.calls.length, 2);
    on = true;
    await h.cache.get([2]);
    await h.cache.get([2]);
    assert.equal(h.calls.length, 3);
  });

  test("invalid ids are ignored; an empty request loads nothing", async () => {
    const h = harness();
    const r = await h.cache.get([0, -1, Number.NaN]);
    assert.equal(r.size, 0);
    assert.equal(h.calls.length, 0);
  });
});
