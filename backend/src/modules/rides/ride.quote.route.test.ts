/**
 * Route-level: public ride and parcel fare quotes price on the server's own road route,
 * stay consistent with booking, fail safely when routing is down, and are rate limited.
 *
 * Nothing real is touched: env is a plain object, routing / pricing / billing are stubbed,
 * and no request reaches a database or Mapbox.
 */
import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { SignJWT } from "jose";
import { createSecretKey } from "node:crypto";
import type { GetRouteOptions } from "../distance/distance.service.js";
import type { RouteResult } from "../distance/distance.types.js";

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
  rideKm: number[];
  parcelKm: number[];
  bookingError: unknown;
} = { routeImpl: async () => route(10), routeCalls: [], rideKm: [], parcelKm: [], bookingError: null };

const TEST_JWT_SECRET = "test-only-jwt-secret-for-quote-route-tests-0123456789";

const okQuote = {
  ok: true as const,
  stateId: null,
  pricingGeoLevel: null,
  pricingGeoRefId: null,
  pricingVehicle: null,
  eligible: true,
  maxDistanceKm: null,
  baseFare: 20,
  distanceFare: 80,
  surgeTotal: 0,
  finalFare: 100,
  appliedSurges: [],
  surgeCustomerShare: 0,
  surgeCompanyShare: 0,
  rateCardSummary: null,
  waitingChargeNote: null,
};

let app: FastifyInstance;

before(async () => {
  const baseEnv: Record<string, unknown> = {
    NODE_ENV: "test",
    // Test-only signing key (never a real secret) — the auth plugin needs one at boot.
    SUPABASE_JWT_SECRET: TEST_JWT_SECRET,
    MAPBOX_ACCESS_TOKEN: "test-token-not-real-0000",
  };
  const env = new Proxy(baseEnv, { get: (o, k) => (o as Record<string | symbol, unknown>)[k] });
  const realEnv = await import("../../config/env.js");
  mock.module("../../config/env.js", { namedExports: { ...realEnv, getEnv: () => env } });
  const realDb = await import("../../db/client.js");
  // Only the auth plugin's customer-session lookup reaches this stub.
  mock.module("../../db/client.js", {
    namedExports: {
      ...realDb,
      getDb: () => ({
        select: () => ({
          from: () => ({ where: () => ({ limit: async () => [{ id: 1, sessionsInvalidBefore: null }] }) }),
        }),
      }),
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
  const realRideQuote = await import("../ride-state-config/rideQuote.service.js");
  mock.module("../ride-state-config/rideQuote.service.js", {
    namedExports: {
      ...realRideQuote,
      quoteCustomerRideFare: async (args: { tripKm: number }) => {
        state.rideKm.push(args.tripKm);
        return okQuote;
      },
      quoteCustomerRideFareBatch: async (args: { tripKm: number; catalogCodes: string[] }) => {
        state.rideKm.push(args.tripKm);
        return {
          ctx: { timings: { geoMs: 0, configMs: 0, slabsMs: 0, pricingMs: 0 }, catalogFareOffsets: {} },
          quotes: Object.fromEntries(args.catalogCodes.map((c) => [c, okQuote])),
          totalMs: 0,
        };
      },
    },
  });
  const realRideBilling = await import("../billing/rideBilling.service.js");
  mock.module("../billing/rideBilling.service.js", {
    namedExports: {
      ...realRideBilling,
      computeBillForRide: async () => ({ ok: false, code: "TEST", message: "no billing in test" }),
      resolveRideBillingGeo: async () => undefined,
    },
  });
  const realParcelQuote = await import("../parcel/parcelQuote.service.js");
  mock.module("../parcel/parcelQuote.service.js", {
    namedExports: {
      ...realParcelQuote,
      quoteParcelVehicleFareBatch: async (args: { tripKm: number }) => {
        state.parcelKm.push(args.tripKm);
        return { quotes: {} };
      },
    },
  });

  // Placement is stubbed last so its real import links against the stubs above.
  const realRidePlacement = await import("./ride.placement.service.js");
  mock.module("./ride.placement.service.js", {
    namedExports: {
      ...realRidePlacement,
      resolveCustomerPkFromSub: async () => 1,
      placeRideOrder: async () => {
        throw state.bookingError;
      },
    },
  });
  const realParcelPlacement = await import("../parcel/parcelPlacement.service.js");
  mock.module("../parcel/parcelPlacement.service.js", {
    namedExports: {
      ...realParcelPlacement,
      placeParcelOrder: async () => {
        throw state.bookingError;
      },
    },
  });
  const { rideRoutes } = await import("./ride.routes.js");
  const { parcelRoutes } = await import("../parcel/parcel.routes.js");
  app = Fastify({ logger: false });
  // Same compilers src/index.ts installs (never import src/index.ts: it loads backend/.env).
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(rateLimit, { max: 100_000, timeWindow: "1 minute" });
  await app.register(rideRoutes, { prefix: "/v1/rides" });
  await app.register(parcelRoutes, { prefix: "/v1/parcel" });
  await app.ready();
});

after(async () => {
  await app?.close();
});

beforeEach(() => {
  state.routeImpl = async () => route(10);
  state.routeCalls = [];
  state.rideKm = [];
  state.parcelKm = [];
});

const trip = { pickupLat: 22.5726, pickupLng: 88.3639, dropLat: 22.6, dropLng: 88.4 };

// Each test uses its own client address so the per-IP quote limit never bleeds across tests.
let ipSeq = 1;
function nextIp(): string {
  ipSeq += 1;
  return `10.0.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

async function post(url: string, payload: unknown, ip = nextIp()) {
  return app.inject({ method: "POST", url, payload: payload as object, remoteAddress: ip });
}

describe("POST /v1/rides/quote-batch", () => {
  test("a smaller app distance is not used: the quote prices the server route", async () => {
    const res = await post("/v1/rides/quote-batch", { ...trip, tripKm: 2, stops: [], catalogCodes: ["bike"] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.rideKm, [10]);
  });

  test("stop-aware quote uses the same cap as booking (shown = charged)", async () => {
    const res = await post("/v1/rides/quote-batch", { ...trip, tripKm: 99, stops: [], catalogCodes: ["bike"] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.rideKm, [14]);
  });

  test("stops are sent to the router in order", async () => {
    const stops = [
      { lat: 22.58, lng: 88.37 },
      { lat: 22.59, lng: 88.38 },
    ];
    await post("/v1/rides/quote-batch", { ...trip, tripKm: 12, stops, catalogCodes: ["bike"] });
    assert.deepEqual(state.routeCalls[0]!.waypoints, stops);
  });

  test("installed apps (no stops field) still get a quote", async () => {
    const res = await post("/v1/rides/quote-batch", { ...trip, tripKm: 30, catalogCodes: ["bike"] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.rideKm, [30]);
  });

  test("routing down + no app km: 503, nothing priced", async () => {
    state.routeImpl = async () => route(4, "haversine");
    const res = await post("/v1/rides/quote-batch", { ...trip, stops: [], catalogCodes: ["bike"] });
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().code, "ROUTE_UNAVAILABLE");
    assert.deepEqual(state.rideKm, []);
  });

  test("routing down + app km: display-only quote on the app km", async () => {
    state.routeImpl = async () => {
      throw new Error("network");
    };
    const res = await post("/v1/rides/quote-batch", { ...trip, tripKm: 8, stops: [], catalogCodes: ["bike"] });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.rideKm, [8]);
  });

  test("invalid coordinates are rejected", async () => {
    const res = await post("/v1/rides/quote-batch", {
      ...trip,
      pickupLat: 0,
      pickupLng: 0,
      tripKm: 5,
      catalogCodes: ["bike"],
    });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(state.rideKm, []);
  });

  test("more than the stop limit is rejected by the schema", async () => {
    const stops = Array.from({ length: 6 }, (_, i) => ({ lat: 22.58 + i / 1000, lng: 88.37 }));
    const res = await post("/v1/rides/quote-batch", { ...trip, tripKm: 5, stops, catalogCodes: ["bike"] });
    assert.equal(res.statusCode, 400);
  });

  test("per-client rate limit applies to the public quote", async () => {
    const ip = nextIp();
    let last = 0;
    for (let i = 0; i < 241; i++) {
      const res = await post("/v1/rides/quote-batch", { ...trip, tripKm: 10, stops: [], catalogCodes: ["bike"] }, ip);
      last = res.statusCode;
      if (i < 240) assert.equal(res.statusCode, 200, `request ${i + 1} should pass`);
    }
    assert.equal(last, 429);
    // A different client is unaffected.
    const other = await post("/v1/rides/quote-batch", { ...trip, tripKm: 10, stops: [], catalogCodes: ["bike"] });
    assert.equal(other.statusCode, 200);
  });
});

describe("POST /v1/rides/quote", () => {
  test("prices the server route", async () => {
    const res = await post("/v1/rides/quote", { ...trip, tripKm: 1, stops: [], catalogCode: "bike" });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.rideKm, [10]);
  });
});

describe("POST /v1/parcel/quote-batch", () => {
  test("with drop: prices the server route, not the app km", async () => {
    const res = await post("/v1/parcel/quote-batch", {
      pickupLat: trip.pickupLat,
      pickupLng: trip.pickupLng,
      dropLat: trip.dropLat,
      dropLng: trip.dropLng,
      tripKm: 2,
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.parcelKm, [10]);
  });

  test("installed apps (pickup + km only) keep working", async () => {
    const res = await post("/v1/parcel/quote-batch", {
      pickupLat: trip.pickupLat,
      pickupLng: trip.pickupLng,
      tripKm: 7,
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(state.parcelKm, [7]);
  });

  test("neither drop nor km: 400", async () => {
    const res = await post("/v1/parcel/quote-batch", { pickupLat: trip.pickupLat, pickupLng: trip.pickupLng });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(state.parcelKm, []);
  });

  test("routing down + no app km: 503", async () => {
    state.routeImpl = async () => route(3, "haversine");
    const res = await post("/v1/parcel/quote-batch", {
      pickupLat: trip.pickupLat,
      pickupLng: trip.pickupLng,
      dropLat: trip.dropLat,
      dropLng: trip.dropLng,
    });
    assert.equal(res.statusCode, 503);
    assert.deepEqual(state.parcelKm, []);
  });
});

async function customerToken(): Promise<string> {
  return new SignJWT({ role: "customer" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("00000000-0000-4000-8000-000000000001")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(createSecretKey(Buffer.from(TEST_JWT_SECRET, "utf-8")));
}

const rideBooking = {
  pickupAddress: "Pickup street",
  pickupLat: trip.pickupLat,
  pickupLng: trip.pickupLng,
  dropAddress: "Drop street",
  dropLat: trip.dropLat,
  dropLng: trip.dropLng,
  rideType: "bike",
  estimatedFare: 100,
  tripKm: 10,
};

const parcelBooking = {
  pickupAddress: "Pickup street",
  pickupLat: trip.pickupLat,
  pickupLng: trip.pickupLng,
  dropAddress: "Drop street",
  dropLat: trip.dropLat,
  dropLng: trip.dropLng,
  vehicleCategory: "2_wheeler",
  estimatedFare: 100,
  receiverName: "Receiver",
  receiverMobile: "9000000000",
};

async function book(url: string, payload: object) {
  return app.inject({
    method: "POST",
    url,
    payload,
    headers: { authorization: `Bearer ${await customerToken()}` },
    remoteAddress: nextIp(),
  });
}

describe("booking error responses", () => {
  test("ride: routing outage → 503 with a readable message and the code", async () => {
    state.bookingError = Object.assign(new Error("We couldn't calculate the route right now."), {
      statusCode: 503,
      code: "ROUTE_UNAVAILABLE",
    });
    const res = await book("/v1/rides", rideBooking);
    assert.equal(res.statusCode, 503);
    const body = res.json();
    assert.equal(body.code, "ROUTE_UNAVAILABLE");
    assert.equal(body.error, "We couldn't calculate the route right now.");
  });

  test("ride: 400 keeps the code (schema no longer strips it) and shows the message", async () => {
    state.bookingError = Object.assign(new Error("Fare has changed."), {
      statusCode: 400,
      code: "FARE_MISMATCH",
    });
    const res = await book("/v1/rides", rideBooking);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.json(), { error: "Fare has changed.", message: "Fare has changed.", code: "FARE_MISMATCH" });
  });

  test("ride: 403 location block keeps its code for the app's special message", async () => {
    state.bookingError = Object.assign(new Error("Blocked here"), {
      statusCode: 403,
      code: "SERVICE_BLOCKED_IN_LOCATION",
    });
    const res = await book("/v1/rides", rideBooking);
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().code, "SERVICE_BLOCKED_IN_LOCATION");
  });

  test("ride: unexpected failure → 500 without internal details", async () => {
    state.bookingError = Object.assign(new Error('relation "orders_core" violates check "x"'), { code: "23514" });
    const res = await book("/v1/rides", rideBooking);
    assert.equal(res.statusCode, 500);
    assert.doesNotMatch(res.body, /orders_core|23514|relation/);
  });

  test("parcel: unexpected failure → 500 without internal details", async () => {
    state.bookingError = Object.assign(new Error("db exploded"), {
      cause: { code: "23514", detail: "Failing row contains (secret values)", message: "check violation" },
    });
    const res = await book("/v1/parcel", parcelBooking);
    assert.equal(res.statusCode, 500);
    assert.doesNotMatch(res.body, /secret values|check violation|db exploded|23514/);
  });

  test("parcel: intentional rejection keeps its message and code", async () => {
    state.bookingError = Object.assign(new Error("Fare has changed."), {
      statusCode: 400,
      code: "FARE_MISMATCH",
    });
    const res = await book("/v1/parcel", parcelBooking);
    assert.equal(res.statusCode, 400);
    const body = res.json();
    assert.equal(body.code, "FARE_MISMATCH");
    assert.equal(body.message, "Fare has changed.");
  });

  test("parcel: duplicate order id stays a retryable 409", async () => {
    state.bookingError = Object.assign(new Error("duplicate key value violates unique constraint"), {
      cause: { code: "23505" },
    });
    const res = await book("/v1/parcel", parcelBooking);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().code, "ORDER_ID_CONFLICT");
  });
});
