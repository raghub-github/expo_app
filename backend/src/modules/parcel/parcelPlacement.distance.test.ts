import { before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { GetRouteOptions } from "../distance/distance.service.js";
import type { RouteResult } from "../distance/distance.types.js";

/**
 * placeParcelOrder prices on the server's own road route and never charges more than the
 * fare a strict-checking app showed. Stubs stop the booking before any write.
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
  routeImpl: () => Promise<RouteResult>;
  pricedKm: number[];
  billedKm: number[];
  billTotal: number | Error;
} = { routeImpl: async () => route(10), pricedKm: [], billedKm: [], billTotal: 120 };

let placeParcelOrder: (input: unknown) => Promise<unknown>;
let parcelChargeExceedsShownFare: (a: { grandTotal: number; shownFare: number }) => boolean;

before(async () => {
  const realDb = await import("../../db/client.js");
  // Any DB use after pricing throws — that is where these tests stop for the "allowed" cases.
  mock.module("../../db/client.js", {
    namedExports: {
      ...realDb,
      getDb: () => ({
        select: () => {
          throw Object.assign(new Error("db reached"), { code: "TEST_DB_REACHED" });
        },
      }),
    },
  });
  const realEnv = await import("../../config/env.js");
  mock.module("../../config/env.js", {
    namedExports: {
      ...realEnv,
      getEnv: () => ({ MAPBOX_ACCESS_TOKEN: "test-token-not-real-0000", BILLING_RULES_ENABLED: true }),
    },
  });
  const realDistance = await import("../distance/distance.service.js");
  mock.module("../distance/distance.service.js", {
    namedExports: { ...realDistance, getRoute: async (_o: GetRouteOptions) => state.routeImpl() },
  });
  mock.module("../../lib/customer-service-blocks.js", {
    namedExports: {
      assertCustomerServiceNotBlocked: async () => ({ blocked: false }),
      CUSTOMER_SERVICE_BLOCKED_CODE: "CUSTOMER_SERVICE_BLOCKED",
    },
  });
  const realQuote = await import("./parcelQuote.service.js");
  mock.module("./parcelQuote.service.js", {
    namedExports: {
      ...realQuote,
      quoteParcelVehicleFare: async (args: { tripKm: number }) => {
        state.pricedKm.push(args.tripKm);
        return {
          ok: true,
          eligible: true,
          finalFare: 100,
          baseFare: 40,
          distanceFare: 60,
          pricingGeoLevel: "state",
          pricingGeoRefId: "test",
        };
      },
    },
  });
  const realBilling = await import("../billing/parcelBilling.service.js");
  mock.module("../billing/parcelBilling.service.js", {
    namedExports: {
      ...realBilling,
      computeBillForParcel: async (_db: unknown, args: { distanceKm: number }) => {
        state.billedKm.push(args.distanceKm);
        if (state.billTotal instanceof Error) throw state.billTotal;
        return {
          ok: true,
          billing: { final_amount: state.billTotal, discount_total: 0 },
          snapshot: {},
        };
      },
    },
  });
  ({ placeParcelOrder, parcelChargeExceedsShownFare } = await import("./parcelPlacement.service.js"));
});

beforeEach(() => {
  state.routeImpl = async () => route(10);
  state.pricedKm = [];
  state.billedKm = [];
  state.billTotal = 120;
});

const baseInput = {
  customerPk: 1,
  pickupAddress: "Pickup street",
  pickupLat: 22.5726,
  pickupLng: 88.3639,
  dropAddress: "Drop street",
  dropLat: 22.6,
  dropLng: 88.4,
  vehicleCategory: "2_wheeler",
  estimatedFare: 120,
  receiverName: "Receiver",
  receiverMobile: "9000000000",
};

async function rejection(p: Promise<unknown>): Promise<{ statusCode?: number; code?: string }> {
  try {
    await p;
  } catch (e) {
    return e as { statusCode?: number; code?: string };
  }
  assert.fail("expected the booking to stop");
}

describe("parcelChargeExceedsShownFare", () => {
  test("allows equal, lower and within-₹2 rounding; rejects more", () => {
    assert.equal(parcelChargeExceedsShownFare({ grandTotal: 120, shownFare: 120 }), false);
    assert.equal(parcelChargeExceedsShownFare({ grandTotal: 90, shownFare: 120 }), false);
    assert.equal(parcelChargeExceedsShownFare({ grandTotal: 122.4, shownFare: 120 }), false);
    assert.equal(parcelChargeExceedsShownFare({ grandTotal: 122.6, shownFare: 120 }), true);
    assert.equal(parcelChargeExceedsShownFare({ grandTotal: 200, shownFare: Number.NaN }), true);
  });
});

describe("placeParcelOrder distance + fare guard", () => {
  test("a smaller app distance cannot lower the fare: slab and bill use the server route", async () => {
    const err = await rejection(placeParcelOrder({ ...baseInput, tripKm: 2 }));
    assert.equal(err.code, "TEST_DB_REACHED");
    assert.deepEqual(state.pricedKm, [10]);
    assert.deepEqual(state.billedKm, [10]);
  });

  test("routing outage: 503, nothing priced", async () => {
    state.routeImpl = async () => route(3, "haversine");
    const err = await rejection(placeParcelOrder({ ...baseInput, tripKm: 3 }));
    assert.equal(err.statusCode, 503);
    assert.equal(err.code, "ROUTE_UNAVAILABLE");
    assert.deepEqual(state.pricedKm, []);
  });

  test("strict app: a charge above the shown fare is refused (rules or route changed)", async () => {
    state.billTotal = 150;
    const err = await rejection(placeParcelOrder({ ...baseInput, strictFareCheck: true }));
    assert.equal(err.statusCode, 400);
    assert.equal(err.code, "FARE_MISMATCH");
  });

  test("strict app: a charge at or below the shown fare proceeds", async () => {
    state.billTotal = 110;
    const err = await rejection(placeParcelOrder({ ...baseInput, strictFareCheck: true }));
    assert.equal(err.code, "TEST_DB_REACHED");
  });

  test("installed app without the flag keeps today's flow (server-priced, no refresh loop)", async () => {
    state.billTotal = 150;
    const err = await rejection(placeParcelOrder({ ...baseInput }));
    assert.equal(err.code, "TEST_DB_REACHED");
  });

  test("billing failure falls back to the slab fare and is still guarded", async () => {
    state.billTotal = new Error("billing down");
    const err = await rejection(
      placeParcelOrder({ ...baseInput, estimatedFare: 80, strictFareCheck: true })
    );
    assert.equal(err.code, "FARE_MISMATCH"); // slab 100 > shown 80
  });
});
