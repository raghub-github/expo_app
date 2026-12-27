/**
 * Mapbox Matrix use for store lists (B-04), with a fake provider (global fetch):
 * duplicate destinations are asked once, concurrent lists from the same ~110 m
 * cell share in-flight pairs, batches run at most MAPBOX_MATRIX_MAX_CONCURRENCY
 * at a time, and timeouts / partial answers / errors leave nulls (never a
 * straight-line number), are not cached, and do not leave a pair stuck in flight.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { __resetMatrixPairCache, getMatrixDistancesDetailed, matrixStats } from "./distance.service.js";

const realFetch = globalThis.fetch;
type Mode = "ok" | "partial" | "error" | "hang";
let mode: Mode = "ok";
let delayMs = 0;
let requests: string[][] = [];
let inFlight = 0;
let maxInFlight = 0;

/** Fake Matrix: distance = a deterministic function of the destination point itself. */
const metersFor = (lng: string, lat: string) => Math.round(Number(lat) * 1000 + Number(lng) * 10);

function install() {
  globalThis.fetch = (async (input: string | URL, init?: { signal?: AbortSignal }) => {
    const url = new URL(String(input));
    const coords = decodeURIComponent(url.pathname.split("/").pop() ?? "").split(";");
    const dests = coords.slice(1);
    requests.push(dests);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (mode === "hang") {
        // A real hanging request holds an open socket, which keeps the process
        // alive until the abort. AbortSignal.timeout's own timer does not (Node
        // unrefs it), so without this handle the test process can run out of
        // work before the timeout fires.
        const socketLike = setInterval(() => undefined, 1000);
        await new Promise((_, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearInterval(socketLike);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      }
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    } finally {
      inFlight -= 1;
    }
    if (mode === "error") return new Response("rate limited", { status: 429 });
    const distances = [
      dests.map((c, i) => {
        if (mode === "partial" && i % 2 === 1) return null;
        const [lng, lat] = c.split(",");
        return metersFor(lng!, lat!);
      }),
    ];
    return new Response(JSON.stringify({ distances, durations: [dests.map(() => 60)] }), { status: 200 });
  }) as typeof fetch;
}

const origin = { lat: 21.40012, lng: 61.40034 };
const point = (i: number) => ({ lat: 21.41 + i * 0.001, lng: 61.39 + i * 0.001 });

describe("Matrix batching for store lists", () => {
  beforeEach(() => {
    mode = "ok";
    delayMs = 0;
    requests = [];
    inFlight = 0;
    maxInFlight = 0;
    delete process.env.MAPBOX_MATRIX_MAX_CONCURRENCY;
    __resetMatrixPairCache();
    install();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.MAPBOX_MATRIX_MAX_CONCURRENCY;
  });

  it("asks once per distinct destination and maps answers back to every position", async () => {
    const a = point(1);
    const b = point(2);
    const bSame = { lat: b.lat + 0.000001, lng: b.lng - 0.000001 }; // same to 5 decimals (~1 m)
    const r = await getMatrixDistancesDetailed({
      origin,
      destinations: [a, a, b, bSame, point(3)],
      mapboxToken: "t",
      cacheOriginDecimals: 3,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.length, 3, "three distinct destinations");
    assert.equal(r.results.length, 5);
    assert.ok(r.results.every(Boolean));
    assert.equal(r.results[0]!.distanceMeters, r.results[1]!.distanceMeters);
    assert.equal(r.results[2]!.distanceMeters, r.results[3]!.distanceMeters);
    assert.equal(matrixStats().elements, 3);
  });

  it("dedupes exact duplicates even without the pair cache", async () => {
    const a = point(1);
    const r = await getMatrixDistancesDetailed({ origin, destinations: [a, a, point(2)], mapboxToken: "t" });
    assert.equal(requests[0]!.length, 2);
    assert.equal(r.results[0]!.distanceMeters, r.results[1]!.distanceMeters);
  });

  it("concurrent lists from one cell share pairs already in flight", async () => {
    delayMs = 40;
    const [r1, r2] = await Promise.all([
      getMatrixDistancesDetailed({ origin, destinations: [point(1), point(2)], mapboxToken: "t", cacheOriginDecimals: 3 }),
      getMatrixDistancesDetailed({
        origin: { lat: origin.lat + 0.0001, lng: origin.lng },
        destinations: [point(2), point(3)],
        mapboxToken: "t",
        cacheOriginDecimals: 3,
      }),
    ]);
    assert.equal(matrixStats().elements, 3, "point 2 asked once");
    assert.equal(matrixStats().joinedInFlight, 1);
    assert.ok(r1.results.every(Boolean) && r2.results.every(Boolean));
    assert.equal(r1.results[1]!.distanceMeters, r2.results[0]!.distanceMeters);
  });

  it("runs at most MAPBOX_MATRIX_MAX_CONCURRENCY batches at once (default 4)", async () => {
    delayMs = 30;
    const many = Array.from({ length: 130 }, (_, i) => point(i));
    const r = await getMatrixDistancesDetailed({ origin, destinations: many, mapboxToken: "t" });
    assert.equal(requests.length, 6);
    assert.equal(maxInFlight, 4);
    assert.equal(r.results.filter(Boolean).length, 130);
    requests = [];
    maxInFlight = 0;
    process.env.MAPBOX_MATRIX_MAX_CONCURRENCY = "1";
    await getMatrixDistancesDetailed({ origin, destinations: many.slice(0, 60), mapboxToken: "t" });
    assert.equal(requests.length, 3);
    assert.equal(maxInFlight, 1);
  });

  it("provider timeout: nulls (no straight-line), nothing cached, the pair is asked again next time", async () => {
    mode = "hang";
    const d = [point(1), point(2)];
    const r = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3, timeoutMs: 50 });
    assert.deepEqual(r.results, [null, null]);
    mode = "ok";
    const again = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.equal(requests.length, 2, "asked again: the failed flight was released");
    assert.ok(again.results.every(Boolean));
  });

  it("budget: returns at the budget; a concurrent caller joining the slow flight also gets its answer later from the cache", async () => {
    delayMs = 120;
    const d = [point(4), point(5)];
    const first = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3, budgetMs: 20 });
    assert.equal(first.timedOut, true);
    const joined = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3, budgetMs: 20 });
    assert.equal(requests.length, 1, "second list joined the flight instead of asking again");
    assert.equal(joined.timedOut, true);
    await new Promise((r) => setTimeout(r, 200));
    const later = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3, budgetMs: 20 });
    assert.equal(requests.length, 1);
    assert.equal(later.cacheHits, 2);
  });

  it("partial answer: known pairs used and cached, missing ones null and asked again", async () => {
    mode = "partial";
    const d = [point(1), point(2), point(3), point(4)];
    const r = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.deepEqual(r.results.map((x) => x != null), [true, false, true, false]);
    mode = "ok";
    const again = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.equal(requests[1]!.length, 2, "only the two missing pairs");
    assert.equal(again.cacheHits, 2);
    assert.ok(again.results.every(Boolean));
  });

  it("provider error (429): nulls, not cached, flights released", async () => {
    mode = "error";
    const d = [point(1)];
    const r = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.deepEqual(r.results, [null]);
    mode = "ok";
    const again = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    assert.ok(again.results[0]);
    assert.equal(requests.length, 2);
  });

  it("results are the provider's numbers for each destination", async () => {
    const d = [point(7), point(8)];
    const r = await getMatrixDistancesDetailed({ origin, destinations: d, mapboxToken: "t", cacheOriginDecimals: 3 });
    for (let i = 0; i < d.length; i++) {
      const [lng, lat] = requests[0]![i]!.split(",");
      assert.equal(r.results[i]!.distanceMeters, metersFor(lng!, lat!));
    }
  });
});
