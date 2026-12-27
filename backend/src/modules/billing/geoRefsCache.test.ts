/**
 * Geo refs cache and the refs-only resolver. No database: the pincode lookup,
 * the binding lookups and reverse geocoding are mocked. L1 only (no Redis).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fullKey, getRedisStats, invalidateL1Prefix } from "@gatimitra/redis";
import type { DropGeoRefByLevel } from "./types.js";

type Diag = { degraded: boolean } | undefined;

function setup(t: import("node:test").TestContext) {
  const calls = { refs: 0, offers: 0, coupons: 0, geocode: 0 };
  const state = {
    answer: { pincode: "pc-1", district: "d-1", state: "st-1" } as DropGeoRefByLevel | null,
    degrade: false,
    fail: false,
  };
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  // The cache package's L1 is process-wide: start every test empty.
  void invalidateL1Prefix("geo:refs:");
  t.mock.module("./geoRefFromPincode.js", {
    namedExports: {
      resolveDropGeoRefsFromPincode: async (_pc: string | null, _st?: string | null, diag?: Diag) => {
        calls.refs++;
        if (state.fail) throw new Error("db down");
        if (state.degrade && diag) diag.degraded = true;
        return state.answer ? { ...state.answer } : null;
      },
      resolvePlatformOfferGeoBindingEffectiveIds: async () => (calls.offers++, new Set([11])),
      resolveCheckoutCouponGeoBindingEffectiveIds: async () => (calls.coupons++, new Set([22])),
    },
  });
  t.mock.module("../../services/mapbox/geocoding.js", {
    namedExports: { reverseGeocodeCoords: async () => (calls.geocode++, { pincode: "700001", state: "West Bengal", city: "Kolkata" }) },
  });
  return { calls, state };
}

const fresh = async (path: string) => import(`${path}?t=${Math.random()}`);

test("complete answers are cached per (pincode, state); keys ignore case and spacing", async (t) => {
  const { calls } = setup(t);
  delete process.env.GEO_REFS_CACHE;
  const C = await fresh("./geoRefsCache.js");
  const a = await C.resolveDropGeoRefsCached("700001", "West Bengal");
  const b = await C.resolveDropGeoRefsCached(" 700001 ", "west  bengal");
  assert.deepEqual(a, { pincode: "pc-1", district: "d-1", state: "st-1" });
  assert.deepEqual(b, a);
  assert.equal(calls.refs, 1, "second call served from the cache");
  await C.resolveDropGeoRefsCached("700002", "West Bengal");
  assert.equal(calls.refs, 2, "another pincode is another entry");
  assert.equal(C.geoRefsCacheKey(" 700001 ", "West  Bengal"), C.geoRefsCacheKey("700001", "west bengal"));
});

test("keys are valid cache keys and one-to-one with the normalised inputs", async (t) => {
  setup(t);
  const C = await fresh("./geoRefsCache.js");
  const k = C.geoRefsCacheKey("700001", "West Bengal");
  assert.doesNotThrow(() => fullKey(k), "a key with whitespace is refused by the cache package");
  assert.doesNotMatch(k, /\s/);
  assert.notEqual(C.geoRefsCacheKey("700001", "a|b"), C.geoRefsCacheKey("700001|a", "b"));
  assert.notEqual(C.geoRefsCacheKey("700001", "west bengal"), C.geoRefsCacheKey("700001", "west_bengal"));
});

test("odd inputs are answered from the database every time and never stored", async (t) => {
  const { calls } = setup(t);
  const C = await fresh("./geoRefsCache.js");
  for (const [pc, st] of [
    ["70001", null], // not six digits
    ["700001x", null],
    ["700001", "x".repeat(49)], // longer than any state name
    ["700001", "West Bengal; DROP"],
  ] as const) {
    assert.equal(C.geoRefsCacheable(pc, st), false, `${pc} / ${st}`);
    await C.resolveDropGeoRefsCached(pc, st);
    await C.resolveDropGeoRefsCached(pc, st);
  }
  assert.equal(calls.refs, 8);
  assert.equal(C.geoRefsCacheable(null, "Jammu & Kashmir"), true);
  assert.equal(C.geoRefsCacheable("", "Dadra and Nagar Haveli (UT)"), true);
});

test("never touches Redis, even with the shared cache switched on", async (t) => {
  const { calls } = setup(t);
  // A configured but unreachable local Redis: any command attempt is counted.
  Object.assign(process.env, { REDIS_URL: "redis://127.0.0.1:6399/9", REDIS_CACHE_ENABLED: "true", REDIS_OPTIONAL: "true" });
  t.after(() => {
    for (const k of ["REDIS_URL", "REDIS_CACHE_ENABLED", "REDIS_OPTIONAL"]) delete process.env[k];
  });
  const C = await fresh("./geoRefsCache.js");
  const before = getRedisStats().commands;
  await C.resolveDropGeoRefsCached("700001", "West Bengal");
  await C.resolveDropGeoRefsCached("700001", "West Bengal");
  const after = getRedisStats().commands;
  assert.equal(calls.refs, 1, "still cached in process");
  for (const k of Object.keys(after) as (keyof typeof after)[]) {
    assert.equal(after[k] - before[k], 0, `no Redis command (${k})`);
  }
});

test("callers get their own copy: mutating it does not change the cache", async (t) => {
  setup(t);
  const C = await fresh("./geoRefsCache.js");
  const a = await C.resolveDropGeoRefsCached("700001", null);
  (a as Record<string, string>).state = "tampered";
  const b = await C.resolveDropGeoRefsCached("700001", null);
  assert.equal(b?.state, "st-1");
});

test("degraded, state-less and empty answers are returned but never cached", async (t) => {
  const { calls, state } = setup(t);
  const C = await fresh("./geoRefsCache.js");
  state.degrade = true;
  assert.equal((await C.resolveDropGeoRefsCached("700001", null))?.state, "st-1");
  await C.resolveDropGeoRefsCached("700001", null);
  assert.equal(calls.refs, 2, "a lookup that swallowed a database error is not kept");
  state.degrade = false;
  state.answer = { pincode: "pc-9" } as DropGeoRefByLevel;
  await C.resolveDropGeoRefsCached("799999", null);
  await C.resolveDropGeoRefsCached("799999", null);
  assert.equal(calls.refs, 4, "no state: not kept");
  state.answer = null;
  assert.equal(await C.resolveDropGeoRefsCached("000000", null), null);
  assert.equal(await C.resolveDropGeoRefsCached("000000", null), null);
  assert.equal(calls.refs, 6, "unknown: not kept");
});

test("a failed lookup throws and is not cached", async (t) => {
  const { calls, state } = setup(t);
  const C = await fresh("./geoRefsCache.js");
  state.fail = true;
  await assert.rejects(C.resolveDropGeoRefsCached("700001", null), /db down/);
  state.fail = false;
  assert.equal((await C.resolveDropGeoRefsCached("700001", null))?.state, "st-1");
  assert.equal(calls.refs, 2);
});

test("concurrent callers share one lookup", async (t) => {
  const { calls } = setup(t);
  const C = await fresh("./geoRefsCache.js");
  const all = await Promise.all(Array.from({ length: 10 }, () => C.resolveDropGeoRefsCached("700001", "WB")));
  assert.equal(calls.refs, 1);
  assert.ok(all.every((r) => r?.state === "st-1"));
});

test("expires after GEO_REFS_TTL_MS", async (t) => {
  const { calls } = setup(t);
  const C = await fresh("./geoRefsCache.js");
  t.mock.timers.enable({ apis: ["Date"], now: 1_766_300_000_000 });
  await C.resolveDropGeoRefsCached("700001", null);
  t.mock.timers.tick(C.GEO_REFS_TTL_MS - 1_000);
  await C.resolveDropGeoRefsCached("700001", null);
  assert.equal(calls.refs, 1, "inside the TTL");
  t.mock.timers.tick(2_000);
  await C.resolveDropGeoRefsCached("700001", null);
  assert.equal(calls.refs, 2, "after the TTL");
});

test("GEO_REFS_CACHE=off reads every time", async (t) => {
  const { calls } = setup(t);
  process.env.GEO_REFS_CACHE = "off";
  try {
    const C = await fresh("./geoRefsCache.js");
    await C.resolveDropGeoRefsCached("700001", null);
    await C.resolveDropGeoRefsCached("700001", null);
    assert.equal(calls.refs, 2);
  } finally {
    delete process.env.GEO_REFS_CACHE;
  }
});

test("resolveGeoRefs skips the binding lookups; resolveGeoLocation still reads them every call", async (t) => {
  const { calls } = setup(t);
  const R = await fresh("./geoLocationResolver.js");
  const refsOnly = await R.resolveGeoRefs({ livePincode: "700001", liveState: "West Bengal" });
  assert.equal(refsOnly.refs?.state, "st-1");
  assert.equal("geoBoundOfferIds" in refsOnly, false);
  assert.deepEqual([calls.offers, calls.coupons], [0, 0]);

  const full1 = await R.resolveGeoLocation({ livePincode: "700001", liveState: "West Bengal" });
  const full2 = await R.resolveGeoLocation({ livePincode: "700001", liveState: "West Bengal" });
  assert.deepEqual([...full1.geoBoundOfferIds], [11]);
  assert.deepEqual([...full2.geoBoundCouponIds], [22]);
  assert.deepEqual([calls.offers, calls.coupons], [2, 2], "geo-bound offers and coupons are never cached");
  assert.equal(calls.refs, 1, "the three resolves shared one refs lookup");
  assert.equal(full1.source.pincode, "live");
});

test("resolveGeoRefs keeps the cascade: reverse geocode fills a missing pincode and state", async (t) => {
  const { calls } = setup(t);
  const R = await fresh("./geoLocationResolver.js");
  const g = await R.resolveGeoRefs({ latitude: 22.57, longitude: 88.36 });
  assert.equal(calls.geocode, 1);
  assert.equal(g.pincode, "700001");
  assert.equal(g.stateName, "West Bengal");
  assert.deepEqual(g.source, { pincode: "reverse-geocode", state: "reverse-geocode", city: "reverse-geocode" });
  const s = await R.resolveGeoRefs({ livePincode: "—", savedPincode: "700001", liveState: "n/a", savedState: "WB" });
  assert.equal(s.pincode, "700001");
  assert.equal(s.stateName, "WB");
  assert.deepEqual(s.source, { pincode: "saved", state: "saved", city: "none" });
});
