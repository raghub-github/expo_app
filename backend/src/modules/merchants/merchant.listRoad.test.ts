import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { __resetMatrixPairCache } from "../distance/distance.service.js";
import {
  __test__enrichNearbyWithRoadDistance,
  listRowServiceabilityKm,
} from "./merchant.service.js";

const realFetch = globalThis.fetch;
let delayMs = 0;
let dropIndex: number | null = null;
let calls = 0;
let failStatus: number | null = null;

/** Fake Mapbox Matrix: road km = 2 × (position + 1) km; optionally one destination unroutable. */
function installFakeMapbox() {
  globalThis.fetch = (async (input: string | URL) => {
    calls++;
    if (failStatus != null) return new Response(JSON.stringify({ message: "fail" }), { status: failStatus });
    const dests = (new URL(String(input)).searchParams.get("destinations") ?? "").split(";").length;
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    const distances = [
      Array.from({ length: dests }, (_, i) => (i === dropIndex ? null : (i + 1) * 2000)),
    ];
    const durations = [Array.from({ length: dests }, (_, i) => (i + 1) * 120)];
    return new Response(JSON.stringify({ distances, durations }), { status: 200 });
  }) as typeof fetch;
}

const row = (id: number, airKm: number, lat: number, lng: number) =>
  ({
    id,
    store_id: `S${id}`,
    latitude: lat,
    longitude: lng,
    distance_km: airKm,
    air_distance_km: airKm,
  }) as any;

// Air order: S1 (0.5 km), S2 (0.9 km), S3 (1.4 km)
const items = () => [row(1, 0.5, 29.371, 76.961), row(2, 0.9, 29.374, 76.955), row(3, 1.4, 29.38, 76.95)];
const user = { userLat: 29.375, userLng: 76.962, mapboxToken: "t" };

describe("list road-distance enrichment (display/ETA/sort only)", () => {
  beforeEach(() => {
    delayMs = 0;
    dropIndex = null;
    calls = 0;
    failStatus = null;
    __resetMatrixPairCache();
    installFakeMapbox();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("uses road km for every row when Mapbox answers in time, sorted by road km", async () => {
    const out = await __test__enrichNearbyWithRoadDistance({ ...user, items: items() });
    assert.deepEqual(out.map((r: any) => r.distance_km), [2, 4, 6]);
    // air distance is kept for the visibility gate
    assert.deepEqual(out.map((r: any) => r.air_distance_km), [0.5, 0.9, 1.4]);
  });

  it("slow Mapbox: returns air km for ALL rows at the budget (no mixed sort), then caches road", async () => {
    delayMs = 120;
    const started = Date.now();
    const out = await __test__enrichNearbyWithRoadDistance({ ...user, items: items(), budgetMs: 20 });
    assert.ok(Date.now() - started < 100, "list must not wait for Mapbox");
    assert.deepEqual(out.map((r: any) => r.distance_km), [0.5, 0.9, 1.4]);
    await new Promise((r) => setTimeout(r, 160));
    delayMs = 0;
    const again = await __test__enrichNearbyWithRoadDistance({ ...user, items: items(), budgetMs: 20 });
    assert.deepEqual(again.map((r: any) => r.distance_km), [2, 4, 6]);
    assert.equal(calls, 1, "second list served from the road-distance cache");
  });

  for (const status of [401, 429, 503]) {
    it(`Mapbox ${status}: air km for every row, and no per-store route request`, async () => {
      failStatus = status;
      const out = await __test__enrichNearbyWithRoadDistance({ ...user, items: items() });
      assert.deepEqual(out.map((r: any) => r.distance_km), [0.5, 0.9, 1.4]);
      assert.equal(calls, 1, "one Matrix request, no Directions request per store");
    });
  }

  it("partial Mapbox answer: one distance type for the list (air), not road+air mixed", async () => {
    dropIndex = 1;
    const out = await __test__enrichNearbyWithRoadDistance({ ...user, items: items() });
    assert.deepEqual(out.map((r: any) => r.distance_km), [0.5, 0.9, 1.4]);
  });
});

describe("listRowServiceabilityKm — store visibility uses the AIR distance", () => {
  it("a store inside its air radius stays visible even when the road detour is longer", () => {
    // store radius 3 km; air 2.5 km (inside); road 4.2 km (outside) → visibility uses 2.5
    const km = listRowServiceabilityKm({ air_distance_km: 2.5, distance_km: 4.2 });
    assert.equal(km, 2.5);
    assert.ok(km! <= 3);
  });

  it("falls back to distance_km only when no air distance exists", () => {
    assert.equal(listRowServiceabilityKm({ distance_km: 1.2 }), 1.2);
    assert.equal(listRowServiceabilityKm({ air_distance_km: null, distance_km: 1.2 }), 1.2);
    assert.equal(listRowServiceabilityKm({}), null);
    assert.equal(listRowServiceabilityKm({ air_distance_km: Number.NaN, distance_km: Number.NaN }), null);
  });
});
