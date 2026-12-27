/**
 * Route cache behaviour (Wave 6, F-33): simultaneous identical lookups share one
 * provider call, and a straight-line fallback is reused only briefly. Mapbox is
 * replaced by a local fetch stub; no network, database or Redis is used.
 */
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test"; // database route cache off
for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];

const realFetch = globalThis.fetch;
let mapboxCalls = 0;
let mapboxUp = true;

describe("route cache", () => {
  let D: typeof import("./distance.service.js");

  before(async () => {
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (!url.startsWith("https://api.mapbox.com/directions/")) throw new Error(`unexpected fetch ${url}`);
      mapboxCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      if (!mapboxUp) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify({ routes: [{ distance: 5400, duration: 720, geometry: "stub_polyline" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    D = await import("./distance.service.js");
  });

  after(() => {
    globalThis.fetch = realFetch;
    mock.restoreAll();
  });

  it("simultaneous identical lookups share one provider call", async () => {
    mapboxUp = true;
    mapboxCalls = 0;
    const args = {
      origin: { lat: 22.5726, lng: 88.3639 },
      destination: { lat: 22.5958, lng: 88.2636 },
      profile: "driving" as const,
      mapboxToken: "stub-token",
    };
    const results = await Promise.all(Array.from({ length: 6 }, () => D.getRoute(args)));
    // One lookup asks Mapbox for both driving profiles in parallel: 2 calls, not 12.
    assert.equal(mapboxCalls, 2);
    for (const r of results) {
      assert.equal(r.source, "mapbox");
      assert.equal(r.distanceMeters, 5400);
    }
    results[0].distanceMeters = 1; // callers get their own object
    assert.equal(results[1].distanceMeters, 5400);
  });

  it("a straight-line fallback is reused for at most a minute; a provider route for longer", async () => {
    const args = {
      origin: { lat: 19.076, lng: 72.8777 },
      destination: { lat: 19.1136, lng: 72.8697 },
      profile: "driving" as const,
      mapboxToken: "stub-token",
    };
    const t0 = Date.now();
    const clock = mock.method(Date, "now", () => t0);

    mapboxUp = false;
    const first = await D.getRoute(args);
    assert.equal(first.source, "haversine");
    assert.equal(first.approximate, true);

    mapboxUp = true;
    mapboxCalls = 0;
    const soon = await D.getRoute(args);
    assert.equal(soon.source, "haversine", "reused within the minute (no provider storm during an outage)");
    assert.equal(mapboxCalls, 0);

    clock.mock.mockImplementation(() => t0 + 61_000);
    const later = await D.getRoute(args);
    assert.equal(later.source, "mapbox", "after a minute the provider is asked again");
    assert.equal(mapboxCalls, 2);

    clock.mock.mockImplementation(() => t0 + 61_000 + 5 * 60_000);
    const cached = await D.getRoute(args);
    assert.equal(cached.source, "mapbox");
    assert.equal(cached.cached, true);
    assert.equal(mapboxCalls, 2, "a provider route stays cached");
    clock.mock.restore();
  });
});
