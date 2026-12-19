/**
 * Server-authoritative trip distance for Person Ride and Parcel fares (and the rider
 * payout that is derived from the same trip km).
 *
 * The server routes pickup → stops → drop itself (same policy as the app's canonical
 * fare route: Mapbox `driving`, shortest alternative — see distance.service pickBestRoute),
 * through the shared route cache. A distance sent by the app can never LOWER the fare:
 *
 *   fare km = max(server km, min(client km, cap))
 *
 * The client value is honoured only when it is slightly longer (rounding / alternative
 * drift), so quote and booking stay consistent for honest apps, and installed app
 * versions that quote without sending their stops still see the fare they will pay.
 *
 * When no routing engine answers (only a straight-line estimate is available), booking
 * fails safely with ROUTE_UNAVAILABLE instead of pricing on a guess.
 *
 * Quotes are display-only (the booking recomputes everything), but they use the same
 * rule so the fare a customer sees is the fare they are charged:
 *   - "quote"        — the app sent its stops: identical cap to booking.
 *   - "legacy_quote" — installed app versions that do not send stops: the app's longer km
 *                      is shown as-is (the trip may have stops the server cannot see);
 *                      the booking, which does carry the stops, is still verified.
 */
import { getEnv } from "../../config/env.js";
import { getRoute, haversineDistanceKm } from "./distance.service.js";
import type { GetRouteOptions } from "./distance.service.js";
import type { LatLng, RouteResult } from "./distance.types.js";

export type TripDistancePurpose = "booking" | "quote" | "legacy_quote";

/** Booking (and quotes that carry stops): client km may exceed the server route by at most 30 % + 1 km. */
export const BOOKING_CLIENT_KM_FACTOR = 1.3;
export const BOOKING_CLIENT_KM_SLACK = 1;
export const MAX_TRIP_STOPS = 5;
/** Quote routing budget; on timeout the route keeps resolving in the background and warms the cache. */
export const QUOTE_ROUTE_BUDGET_MS = 3000;
/** Upper bound for any single trip (sanity; matches route schema caps). */
export const MAX_TRIP_KM = 1000;

export type TripDistanceSource = "server_route" | "client_within_cap";
/** Quote-only: shown on the app's own km because no routing engine answered in time. */
export type QuoteTripDistanceSource = TripDistanceSource | "client_unverified";

export type AuthoritativeTripKm =
  | {
      ok: true;
      /** Distance to price with (2 dp). */
      km: number;
      /** What the server routed (2 dp). */
      serverKm: number;
      source: TripDistanceSource;
      routeProvider: RouteResult["source"];
    }
  | {
      ok: false;
      code: "INVALID_COORDINATES" | "ROUTE_UNAVAILABLE";
      message: string;
      /** Straight-line km, for callers that may show a non-binding estimate. */
      straightLineKm: number | null;
    };

export function isUsableCoordinate(p: { lat: number; lng: number } | null | undefined): boolean {
  if (!p) return false;
  const { lat, lng } = p;
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Pure rule: which km to price with, given the server route and the app's km.
 * Exported for unit tests.
 */
export function chooseFareKm(
  serverKm: number,
  clientKm: number | null | undefined,
  purpose: TripDistancePurpose
): { km: number; source: TripDistanceSource } {
  const server = round2(Math.max(0, serverKm));
  if (clientKm == null || !Number.isFinite(clientKm) || !(clientKm > server)) {
    return { km: server, source: "server_route" };
  }
  const cap =
    purpose === "legacy_quote"
      ? MAX_TRIP_KM
      : server * BOOKING_CLIENT_KM_FACTOR + BOOKING_CLIENT_KM_SLACK;
  const km = round2(Math.min(clientKm, cap, MAX_TRIP_KM));
  if (!(km > server)) return { km: server, source: "server_route" };
  return { km, source: "client_within_cap" };
}

type RouteFn = (options: GetRouteOptions) => Promise<RouteResult>;

/**
 * Resolve the km to price a ride/parcel trip with. `routeFn` is injectable for tests.
 */
export async function resolveAuthoritativeTripKm(args: {
  pickup: LatLng;
  drop: LatLng;
  stops?: LatLng[] | null;
  clientKm?: number | null;
  purpose: TripDistancePurpose;
  routeFn?: RouteFn;
}): Promise<AuthoritativeTripKm> {
  const stops = (args.stops ?? []).filter((s) => isUsableCoordinate(s)).slice(0, MAX_TRIP_STOPS);
  if (!isUsableCoordinate(args.pickup) || !isUsableCoordinate(args.drop)) {
    return {
      ok: false,
      code: "INVALID_COORDINATES",
      message: "Pickup or drop location is invalid. Please reselect it and try again.",
      straightLineKm: null,
    };
  }

  const points = [args.pickup, ...stops, args.drop];
  let straight = 0;
  for (let i = 1; i < points.length; i++) straight += haversineDistanceKm(points[i - 1]!, points[i]!);
  const straightLineKm = round2(straight);

  const routeFn: RouteFn = args.routeFn ?? getRoute;
  let env: ReturnType<typeof getEnv> | null = null;
  if (!args.routeFn) {
    try {
      env = getEnv();
    } catch {
      env = null;
    }
  }
  const base: GetRouteOptions = {
    origin: args.pickup,
    destination: args.drop,
    ...(stops.length > 0 ? { waypoints: stops } : {}),
    profile: "driving",
    mapboxToken: env?.MAPBOX_ACCESS_TOKEN || undefined,
    osrmBaseUrl: env?.OSRM_BASE_URL || undefined,
  };

  let route: RouteResult | null = null;
  try {
    route = await routeFn(base);
    // A straight-line estimate cached during an earlier outage must not price a trip:
    // ask the routing engines once more, bypassing the cache.
    if (route.source === "haversine" && route.cached) {
      route = await routeFn({ ...base, skipCache: true });
    }
  } catch {
    route = null;
  }

  if (!route || route.source === "haversine" || !(route.distanceKm > 0)) {
    return {
      ok: false,
      code: "ROUTE_UNAVAILABLE",
      message: "We couldn't calculate the route right now. Please try again in a moment.",
      straightLineKm,
    };
  }

  const chosen = chooseFareKm(route.distanceKm, args.clientKm ?? null, args.purpose);
  return {
    ok: true,
    km: chosen.km,
    serverKm: round2(route.distanceKm),
    source: chosen.source,
    routeProvider: route.source,
  };
}

export type QuoteTripKm =
  | { ok: true; km: number; source: QuoteTripDistanceSource; serverKm: number | null }
  | { ok: false; statusCode: 400 | 503; code: "INVALID_COORDINATES" | "ROUTE_UNAVAILABLE"; message: string };

/**
 * Km for a display-only fare quote. Same rule as booking when the server can route; when no
 * routing engine answers within the budget the app's own km is shown (nothing is charged —
 * booking re-routes and fails safely). With no app km either, the quote is unavailable.
 */
export async function resolveQuoteTripKm(args: {
  pickup: LatLng;
  drop: LatLng;
  /** `undefined` = installed app that does not send stops (legacy). */
  stops?: LatLng[];
  clientKm?: number | null;
  budgetMs?: number;
  routeFn?: RouteFn;
}): Promise<QuoteTripKm> {
  const purpose: TripDistancePurpose = args.stops === undefined ? "legacy_quote" : "quote";
  const budgetMs = args.budgetMs ?? QUOTE_ROUTE_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  const resolved = await Promise.race([
    resolveAuthoritativeTripKm({
      pickup: args.pickup,
      drop: args.drop,
      stops: args.stops ?? [],
      clientKm: args.clientKm ?? null,
      purpose,
      ...(args.routeFn ? { routeFn: args.routeFn } : {}),
    }),
    timeout,
  ]);
  if (timer) clearTimeout(timer);

  if (resolved?.ok) {
    return { ok: true, km: resolved.km, source: resolved.source, serverKm: resolved.serverKm };
  }
  if (resolved && resolved.code === "INVALID_COORDINATES") {
    return { ok: false, statusCode: 400, code: resolved.code, message: resolved.message };
  }
  const clientKm = args.clientKm;
  if (clientKm != null && Number.isFinite(clientKm) && clientKm > 0) {
    return {
      ok: true,
      km: round2(Math.min(clientKm, MAX_TRIP_KM)),
      source: "client_unverified",
      serverKm: null,
    };
  }
  return {
    ok: false,
    statusCode: 503,
    code: "ROUTE_UNAVAILABLE",
    message: "We couldn't calculate the route right now. Please try again in a moment.",
  };
}
