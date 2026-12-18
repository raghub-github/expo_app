import { before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { GetRouteOptions } from "../distance/distance.service.js";
import type { RouteResult } from "../distance/distance.types.js";

/**
 * placeRideOrder prices on the server's own road route. Everything before the fare quote is
 * stubbed; the quote stub records the km it was asked to price and stops the booking there
 * (nothing is written).
 */
function route(km: number, source: RouteResult["source"] = "mapbox"): RouteResult {
  return {
    distanceMeters: km * 1000,
    durationSeconds: km * 120,
    distanceKm: km,
    etaMinutes: km * 2,
    source,
    cached: false,
    approximate: source === "haversine",
    fromRoutingEngine: source !== "haversine",
  };
}

const state: {
  routeImpl: (o: GetRouteOptions) => Promise<RouteResult>;
  routeCalls: GetRouteOptions[];
  pricedKm: number[];
} = { routeImpl: async () => route(10), routeCalls: [], pricedKm: [] };

let placeRideOrder: (input: unknown) => Promise<unknown>;

before(async () => {
  const realDb = await import("../../db/client.js");
  mock.module("../../db/client.js", { namedExports: { ...realDb, getDb: () => ({}) } });
  const realEnv = await import("../../config/env.js");
  mock.module("../../config/env.js", {
    namedExports: {
      ...realEnv,
      getEnv: () => ({ MAPBOX_ACCESS_TOKEN: "test-token-not-real-0000", BILLING_RULES_ENABLED: false }),
    },
  });
  const realDistance = await import("../distance/distance.service.js");
  mock.module("../distance/distance.service.js", {
    namedExports: {
      ...realDistance,
      getRoute: async (o: GetRouteOptions) => {
        state.routeCalls.push(o);
        return state.routeImpl(o);
      },
    },
  });
  mock.module("../../lib/customer-service-blocks.js", {
    namedExports: {
      assertCustomerServiceNotBlocked: async () => ({ blocked: false }),
      CUSTOMER_SERVICE_BLOCKED_CODE: "CUSTOMER_SERVICE_BLOCKED",
    },
  });
  mock.module("../prevent-services/preventServices.engine.js", {
    namedExports: { assertServiceNotPreventedAtAnyPoint: async () => ({ ok: true }) },
  });
  mock.module("../../lib/ride-fare-gate.js", {
    namedExports: { findCustomerOutstandingRideFare: async () => null },
  });
  mock.module("../ride-state-config/rideQuote.service.js", {
    namedExports: {
      quoteCustomerRideFare: async (args: { tripKm: number }) => {
        state.pricedKm.push(args.tripKm);
        return { ok: false, code: "TEST_STOP", message: "stopped by test" };
      },
    },
  });
  ({ placeRideOrder } = await import("./ride.placement.service.js"));
});

beforeEach(() => {
  state.routeImpl = async () => route(10);
  state.routeCalls = [];
  state.pricedKm = [];
});

const baseInput = {
  customerPk: 1,
  pickupAddress: "Pickup street",
  pickupLat: 22.5726,
  pickupLng: 88.3639,
  dropAddress: "Drop street",
  dropLat: 22.6,
  dropLng: 88.4,
  rideType: "bike",
  estimatedFare: 100,
  customerTipAmount: 0,
};

async function rejection(p: Promise<unknown>): Promise<{ statusCode?: number; code?: string }> {
  try {
    await p;
  } catch (e) {
    return e as { statusCode?: number; code?: string };
  }
  assert.fail("expected the booking to stop");
}

test("a smaller app distance cannot lower the fare: booking prices the server route", async () => {
  const err = await rejection(placeRideOrder({ ...baseInput, tripKm: 2 }));
  assert.equal(err.code, "TEST_STOP");
  assert.deepEqual(state.pricedKm, [10]);
});

test("an inflated app distance is capped at server x1.3 + 1 km", async () => {
  await rejection(placeRideOrder({ ...baseInput, tripKm: 80 }));
  assert.deepEqual(state.pricedKm, [14]);
});

test("installed apps that send no km still book (server route)", async () => {
  state.routeImpl = async () => route(6.5);
  const err = await rejection(placeRideOrder({ ...baseInput }));
  assert.equal(err.code, "TEST_STOP");
  assert.deepEqual(state.pricedKm, [6.5]);
});

test("stops are routed in order (pickup -> stops -> drop)", async () => {
  state.routeImpl = async () => route(12);
  await rejection(
    placeRideOrder({
      ...baseInput,
      tripKm: 12,
      intermediateStops: [
        { sequence: 1, address: "Stop A", latitude: 22.58, longitude: 88.37 },
        { sequence: 2, address: "Stop B", latitude: 22.59, longitude: 88.38 },
      ],
    })
  );
  assert.deepEqual(state.routeCalls[0]!.waypoints, [
    { lat: 22.58, lng: 88.37 },
    { lat: 22.59, lng: 88.38 },
  ]);
  assert.equal(state.routeCalls[0]!.profile, "driving");
  assert.deepEqual(state.pricedKm, [12]);
});

test("routing outage: booking fails safely with 503 and is never priced on a straight line", async () => {
  state.routeImpl = async () => route(4, "haversine");
  const err = await rejection(placeRideOrder({ ...baseInput, tripKm: 3 }));
  assert.equal(err.statusCode, 503);
  assert.equal(err.code, "ROUTE_UNAVAILABLE");
  assert.deepEqual(state.pricedKm, []);
});

test("routing engine throwing: 503, nothing priced", async () => {
  state.routeImpl = async () => {
    throw new Error("network");
  };
  const err = await rejection(placeRideOrder({ ...baseInput, tripKm: 3 }));
  assert.equal(err.statusCode, 503);
  assert.deepEqual(state.pricedKm, []);
});

test("a stop without coordinates is rejected before routing", async () => {
  const err = await rejection(
    placeRideOrder({
      ...baseInput,
      intermediateStops: [{ sequence: 1, address: "Stop A", latitude: null, longitude: null }],
    })
  );
  assert.equal(err.statusCode, 400);
  assert.equal(state.routeCalls.length, 0);
  assert.deepEqual(state.pricedKm, []);
});
