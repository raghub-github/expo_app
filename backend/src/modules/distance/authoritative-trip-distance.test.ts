import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BOOKING_CLIENT_KM_FACTOR,
  BOOKING_CLIENT_KM_SLACK,
  MAX_TRIP_KM,
  MAX_TRIP_STOPS,
  chooseFareKm,
  isUsableCoordinate,
  resolveAuthoritativeTripKm,
  resolveQuoteTripKm,
} from "./authoritative-trip-distance.js";
import type { GetRouteOptions } from "./distance.service.js";
import type { RouteResult } from "./distance.types.js";

const PICKUP = { lat: 22.5726, lng: 88.3639 };
const DROP = { lat: 22.6, lng: 88.4 };

function route(km: number, over: Partial<RouteResult> = {}): RouteResult {
  return {
    distanceMeters: km * 1000,
    durationSeconds: km * 120,
    distanceKm: km,
    etaMinutes: km * 2,
    source: "mapbox",
    cached: false,
    approximate: false,
    fromRoutingEngine: true,
    ...over,
  };
}

function recorder(results: Array<RouteResult | Error>) {
  const calls: GetRouteOptions[] = [];
  const fn = async (opts: GetRouteOptions): Promise<RouteResult> => {
    calls.push(opts);
    const next = results[Math.min(calls.length - 1, results.length - 1)];
    if (next instanceof Error) throw next;
    return next!;
  };
  return { fn, calls };
}

describe("chooseFareKm", () => {
  it("uses the server route when the app sends a shorter distance (cannot lower the fare)", () => {
    assert.deepEqual(chooseFareKm(10, 5, "booking"), { km: 10, source: "server_route" });
    assert.deepEqual(chooseFareKm(10, 0.1, "quote"), { km: 10, source: "server_route" });
  });

  it("uses the server route when the app sends nothing or garbage", () => {
    assert.equal(chooseFareKm(10, null, "booking").km, 10);
    assert.equal(chooseFareKm(10, undefined, "booking").km, 10);
    assert.equal(chooseFareKm(10, Number.NaN, "booking").km, 10);
    assert.equal(chooseFareKm(10, Number.POSITIVE_INFINITY, "booking").km, 10);
    assert.equal(chooseFareKm(10, -4, "booking").km, 10);
  });

  it("honours a slightly longer app distance (rounding / alternative drift)", () => {
    assert.deepEqual(chooseFareKm(10, 10.4, "booking"), { km: 10.4, source: "client_within_cap" });
  });

  it("caps an inflated app distance at server x1.3 + 1 km for booking and stop-aware quotes", () => {
    const cap = 10 * BOOKING_CLIENT_KM_FACTOR + BOOKING_CLIENT_KM_SLACK; // 14
    assert.deepEqual(chooseFareKm(10, 50, "booking"), { km: cap, source: "client_within_cap" });
    assert.deepEqual(chooseFareKm(10, 50, "quote"), { km: cap, source: "client_within_cap" });
  });

  it("legacy quotes (no stops sent) show the app's longer km, bounded by the trip maximum", () => {
    assert.equal(chooseFareKm(10, 50, "legacy_quote").km, 50);
    assert.equal(chooseFareKm(10, 5000, "legacy_quote").km, MAX_TRIP_KM);
  });

  it("rounds to 2 dp and never goes negative", () => {
    assert.equal(chooseFareKm(10.123456, null, "booking").km, 10.12);
    assert.equal(chooseFareKm(-3, null, "booking").km, 0);
  });
});

describe("isUsableCoordinate", () => {
  it("rejects non-finite, out-of-range and null-island points", () => {
    assert.equal(isUsableCoordinate(PICKUP), true);
    assert.equal(isUsableCoordinate({ lat: Number.NaN, lng: 88 }), false);
    assert.equal(isUsableCoordinate({ lat: 91, lng: 88 }), false);
    assert.equal(isUsableCoordinate({ lat: 22, lng: 181 }), false);
    assert.equal(isUsableCoordinate({ lat: 0, lng: 0 }), false);
    assert.equal(isUsableCoordinate(null), false);
  });
});

describe("resolveAuthoritativeTripKm", () => {
  it("prices on the server route and ignores a lower app distance", async () => {
    const r = recorder([route(10)]);
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      clientKm: 2,
      purpose: "booking",
      routeFn: r.fn,
    });
    assert.deepEqual(out, {
      ok: true,
      km: 10,
      serverKm: 10,
      source: "server_route",
      routeProvider: "mapbox",
    });
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0]!.profile, "driving");
    assert.deepEqual(r.calls[0]!.origin, PICKUP);
    assert.deepEqual(r.calls[0]!.destination, DROP);
    assert.equal(r.calls[0]!.waypoints, undefined);
  });

  it("caps an inflated app distance at booking", async () => {
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      clientKm: 99,
      purpose: "booking",
      routeFn: recorder([route(10)]).fn,
    });
    assert.ok(out.ok);
    assert.equal(out.km, 14);
    assert.equal(out.serverKm, 10);
  });

  it("accepts OSRM as a routing engine", async () => {
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      purpose: "booking",
      routeFn: recorder([route(7, { source: "osrm" })]).fn,
    });
    assert.ok(out.ok);
    assert.equal(out.routeProvider, "osrm");
    assert.equal(out.km, 7);
  });

  it("rejects invalid pickup/drop without routing", async () => {
    for (const bad of [
      { pickup: { lat: Number.NaN, lng: 88 }, drop: DROP },
      { pickup: PICKUP, drop: { lat: 0, lng: 0 } },
      { pickup: { lat: 95, lng: 88 }, drop: DROP },
    ]) {
      const r = recorder([route(10)]);
      const out = await resolveAuthoritativeTripKm({ ...bad, purpose: "booking", routeFn: r.fn });
      assert.equal(out.ok, false);
      assert.equal(!out.ok && out.code, "INVALID_COORDINATES");
      assert.equal(r.calls.length, 0);
    }
  });

  it("fails safely when the routing engines throw (no straight-line pricing)", async () => {
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      clientKm: 6,
      purpose: "booking",
      routeFn: recorder([new Error("network")]).fn,
    });
    assert.equal(out.ok, false);
    assert.ok(!out.ok);
    assert.equal(out.code, "ROUTE_UNAVAILABLE");
    assert.ok(out.straightLineKm != null && out.straightLineKm > 0);
  });

  it("fails safely when only a straight-line estimate is available", async () => {
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      purpose: "booking",
      routeFn: recorder([route(4, { source: "haversine", approximate: true })]).fn,
    });
    assert.equal(!out.ok && out.code, "ROUTE_UNAVAILABLE");
  });

  it("retries a cached straight-line estimate once, bypassing the cache", async () => {
    const r = recorder([route(4, { source: "haversine", cached: true }), route(9)]);
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      purpose: "booking",
      routeFn: r.fn,
    });
    assert.ok(out.ok);
    assert.equal(out.km, 9);
    assert.equal(r.calls.length, 2);
    assert.equal(r.calls[1]!.skipCache, true);
  });

  it("fails safely when the uncached retry is still a straight line", async () => {
    const r = recorder([
      route(4, { source: "haversine", cached: true }),
      route(4, { source: "haversine" }),
    ]);
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      purpose: "booking",
      routeFn: r.fn,
    });
    assert.equal(!out.ok && out.code, "ROUTE_UNAVAILABLE");
    assert.equal(r.calls.length, 2);
  });

  it("fails safely on a zero-length route", async () => {
    const out = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      purpose: "booking",
      routeFn: recorder([route(0)]).fn,
    });
    assert.equal(!out.ok && out.code, "ROUTE_UNAVAILABLE");
  });

  it("routes through valid stops in order, drops invalid ones and caps the count", async () => {
    const stops = [
      { lat: 22.58, lng: 88.37 },
      { lat: Number.NaN, lng: 88.38 },
      { lat: 22.59, lng: 88.39 },
      ...Array.from({ length: 6 }, (_, i) => ({ lat: 22.59 + i / 1000, lng: 88.39 })),
    ];
    const r = recorder([route(12)]);
    await resolveAuthoritativeTripKm({ pickup: PICKUP, drop: DROP, stops, purpose: "booking", routeFn: r.fn });
    const wp = r.calls[0]!.waypoints!;
    assert.equal(wp.length, MAX_TRIP_STOPS);
    assert.deepEqual(wp[0], stops[0]);
    assert.deepEqual(wp[1], stops[2]);
  });

  it("is deterministic for concurrent identical bookings", async () => {
    const r = recorder([route(10)]);
    const [a, b] = await Promise.all([
      resolveAuthoritativeTripKm({ pickup: PICKUP, drop: DROP, clientKm: 10.3, purpose: "booking", routeFn: r.fn }),
      resolveAuthoritativeTripKm({ pickup: PICKUP, drop: DROP, clientKm: 10.3, purpose: "booking", routeFn: r.fn }),
    ]);
    assert.deepEqual(a, b);
  });
});

describe("resolveQuoteTripKm", () => {
  it("uses the booking cap when the app sends its stops (shown fare = charged fare)", async () => {
    const out = await resolveQuoteTripKm({
      pickup: PICKUP,
      drop: DROP,
      stops: [],
      clientKm: 99,
      routeFn: recorder([route(10)]).fn,
    });
    assert.deepEqual(out, { ok: true, km: 14, source: "client_within_cap", serverKm: 10 });
  });

  it("matches booking exactly for the same inputs", async () => {
    const fn = recorder([route(10)]).fn;
    const quote = await resolveQuoteTripKm({ pickup: PICKUP, drop: DROP, stops: [], clientKm: 10.4, routeFn: fn });
    const booking = await resolveAuthoritativeTripKm({
      pickup: PICKUP,
      drop: DROP,
      clientKm: 10.4,
      purpose: "booking",
      routeFn: fn,
    });
    assert.ok(quote.ok && booking.ok);
    assert.equal(quote.km, booking.km);
  });

  it("legacy quotes (no stops field) show the app's longer km", async () => {
    const out = await resolveQuoteTripKm({
      pickup: PICKUP,
      drop: DROP,
      clientKm: 30,
      routeFn: recorder([route(10)]).fn,
    });
    assert.ok(out.ok);
    assert.equal(out.km, 30);
  });

  it("shows the app's km (unverified, display only) when routing times out", async () => {
    const never = () => new Promise<RouteResult>(() => {});
    const out = await resolveQuoteTripKm({
      pickup: PICKUP,
      drop: DROP,
      stops: [],
      clientKm: 8,
      budgetMs: 20,
      routeFn: never,
    });
    assert.deepEqual(out, { ok: true, km: 8, source: "client_unverified", serverKm: null });
  });

  it("is unavailable (503) when routing fails and the app sent no km", async () => {
    const out = await resolveQuoteTripKm({
      pickup: PICKUP,
      drop: DROP,
      stops: [],
      routeFn: recorder([new Error("down")]).fn,
    });
    assert.equal(out.ok, false);
    assert.ok(!out.ok);
    assert.equal(out.statusCode, 503);
    assert.equal(out.code, "ROUTE_UNAVAILABLE");
  });

  it("rejects invalid coordinates with 400", async () => {
    const out = await resolveQuoteTripKm({
      pickup: { lat: 0, lng: 0 },
      drop: DROP,
      stops: [],
      clientKm: 5,
      routeFn: recorder([route(10)]).fn,
    });
    assert.ok(!out.ok);
    assert.equal(out.statusCode, 400);
    assert.equal(out.code, "INVALID_COORDINATES");
  });
});
