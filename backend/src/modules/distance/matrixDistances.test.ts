import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  __resetMatrixPairCache,
  getMatrixDistances,
  getMatrixDistancesDetailed,
} from "./distance.service.js";

type Call = { url: string; dests: number };
const realFetch = globalThis.fetch;
let calls: Call[] = [];
let delayMs = 0;
let failNext = false;
/** Requests in flight right now, and the most seen at once (proves batches overlap). */
let inFlight = 0;
let maxInFlight = 0;

/** Fake Mapbox Matrix: distance = 1000 m × destination position in the request. */
function installFakeMapbox() {
  globalThis.fetch = (async (input: string | URL) => {
    const url = String(input);
    const dests = (new URL(url).searchParams.get("destinations") ?? "").split(";").length;
    calls.push({ url, dests });
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    } finally {
      inFlight -= 1;
    }
    if (failNext) {
      failNext = false;
      return new Response("err", { status: 500 });
    }
    const distances = [Array.from({ length: dests }, (_, i) => (i + 1) * 1000)];
    const durations = [Array.from({ length: dests }, (_, i) => (i + 1) * 60)];
    return new Response(JSON.stringify({ distances, durations }), { status: 200 });
  }) as typeof fetch;
}

const origin = { lat: 29.37512, lng: 76.96234 };
const dests = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ lat: 29.38 + i * 0.001, lng: 76.95 + i * 0.001 }));

describe("getMatrixDistancesDetailed", () => {
  beforeEach(() => {
    calls = [];
    delayMs = 0;
    failNext = false;
    inFlight = 0;
    maxInFlight = 0;
    __resetMatrixPairCache();
    installFakeMapbox();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("splits into batches of 24 and runs them in parallel", async () => {
    delayMs = 60;
    const r = await getMatrixDistancesDetailed({ origin, destinations: dests(50), mapboxToken: "t" });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map((c) => c.dests).sort((a, b) => a - b), [2, 24, 24]);
    // Counted, not timed: a wall-clock bound flaked when the full suite loaded the CPU.
    assert.equal(maxInFlight, 3, "all three batches were in flight together");
    assert.equal(r.results.filter(Boolean).length, 50);
    assert.equal(r.timedOut, false);
  });

  it("answers repeat requests from the pair cache (same ~110 m cell), not Mapbox", async () => {
    const d = dests(5);
    await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.equal(calls.length, 1);
    const nearby = { lat: origin.lat + 0.0002, lng: origin.lng - 0.0002 }; // same 3-dp cell
    const r = await getMatrixDistancesDetailed({
      origin: nearby,
      destinations: d,
      mapboxToken: "t",
      cacheOriginDecimals: 3,
    });
    assert.equal(calls.length, 1);
    assert.equal(r.cacheHits, 5);
    assert.equal(r.results[2]?.distanceMeters, 3000);
  });

  it("only asks Mapbox for destinations it does not know yet", async () => {
    const d = dests(6);
    await getMatrixDistancesDetailed({ origin, destinations: d.slice(0, 4), mapboxToken: "t", cacheOriginDecimals: 3 });
    calls = [];
    const r = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].dests, 2);
    assert.equal(r.cacheHits, 4);
    assert.equal(r.results.filter(Boolean).length, 6);
  });

  it("does not cache when caching is not requested (fares/other callers)", async () => {
    const d = dests(3);
    await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t" });
    await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t" });
    assert.equal(calls.length, 2);
  });

  it("returns at the budget with nulls, then the background call fills the cache", async () => {
    delayMs = 150;
    const d = dests(4);
    const started = Date.now();
    const first = await getMatrixDistancesDetailed({
      origin,
      destinations: d,
      mapboxToken: "t",
      budgetMs: 30,
      cacheOriginDecimals: 3,
    });
    assert.ok(Date.now() - started < 120, "must return at the budget, not wait for Mapbox");
    assert.equal(first.timedOut, true);
    assert.equal(first.results.filter(Boolean).length, 0);
    await new Promise((r) => setTimeout(r, 200)); // background batch completes
    assert.equal(first.results.filter(Boolean).length, 0, "caller's copy is not mutated later");
    delayMs = 0;
    const second = await getMatrixDistancesDetailed({
      origin,
      destinations: d,
      mapboxToken: "t",
      budgetMs: 30,
      cacheOriginDecimals: 3,
    });
    assert.equal(calls.length, 1, "second request served from cache");
    assert.equal(second.timedOut, false);
    assert.equal(second.results.filter(Boolean).length, 4);
  });

  it("never throws: a failed batch leaves nulls and is not cached", async () => {
    failNext = true;
    const d = dests(3);
    const r = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.equal(r.results.filter(Boolean).length, 0);
    const again = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.equal(calls.length, 2);
    assert.equal(again.results.filter(Boolean).length, 3);
  });

  it("getMatrixDistances keeps its old contract (array, waits for all, no cache)", async () => {
    const d = dests(2);
    const r = await getMatrixDistances({ origin, destinations: d, mapboxToken: "t" });
    assert.equal(r.length, 2);
    assert.equal(r[0]?.distanceMeters, 1000);
    assert.equal(r[1]?.durationSeconds, 120);
    await getMatrixDistances({ origin, destinations: d, mapboxToken: "t" });
    assert.equal(calls.length, 2);
  });
});
