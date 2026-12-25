/**
 * Centralized distance engine:
 * - Mapbox Directions (primary)
 * - OSRM (secondary fallback)
 * - Haversine (last-resort approximate fallback)
 */

import type { LatLng, RouteResult, RoutingProfile } from "./distance.types.js";
import crypto from "crypto";
import { and, eq, gt } from "drizzle-orm";
import { getDb } from "../../db/client.js";
import { routeDistanceCache } from "../../db/schema.js";
import { cacheGet, cacheSet, isRedisCacheEnabled } from "@gatimitra/redis";

const EARTH_RADIUS_METERS = 6_371_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_TTL_SEC = 10 * 60;
const DB_CACHE_TTL_MS = 30 * 60 * 1000;
/**
 * Straight-line fallbacks (provider timeout or outage) are reused briefly in this
 * process only — never written to Redis or the database — so one slow provider
 * call cannot price a pair on straight-line distance for the full TTL (F-33).
 */
const APPROX_CACHE_TTL_MS = 60 * 1000;

export type GetRouteOptions = {
  origin: LatLng;
  destination: LatLng;
  waypoints?: LatLng[];
  profile?: RoutingProfile;
  mapboxToken?: string;
  osrmBaseUrl?: string;
  skipCache?: boolean;
  /** When set, one road lookup is capped to this budget, then straight-line distance. */
  routingBudgetMs?: number;
};

/**
 * Canonical restaurant → customer pair for listing, store-quote, checkout, and billing.
 * Do not reverse these points — Mapbox driving is not symmetric.
 */
export function canonicalStoreToCustomerRouteArgs(
  store: LatLng,
  drop: LatLng,
  extras?: Omit<GetRouteOptions, "origin" | "destination">
): GetRouteOptions {
  return {
    origin: store,
    destination: drop,
    profile: extras?.profile ?? "driving",
    ...extras,
  };
}

/**
 * Two-layer cache: in-process Map for sub-ms hits within a single request
 * burst, plus Redis for cross-replica consistency. Behind a load balancer,
 * a Mapbox quote computed by replica A becomes immediately reusable by
 * replica B (no second Mapbox round-trip). All cache misses fall through to
 * the same fetch path, so Redis being down only degrades latency.
 */
const memoryCache = new Map<string, { value: RouteResult; expiresAt: number }>();
const MEMORY_CACHE_MAX = 2000;

function r(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function cacheKey(options: GetRouteOptions): string {
  const profile = options.profile ?? "driving";
  const points = [options.origin, ...(options.waypoints ?? []), options.destination]
    .map((p) => `${r(p.lat)},${r(p.lng)}`)
    .join("|");
  return `distance:${profile}:${points}`;
}

async function getCached(key: string): Promise<RouteResult | null> {
  // 1. Process-local Map first (no network).
  const entry = memoryCache.get(key);
  if (entry) {
    if (Date.now() <= entry.expiresAt) return { ...entry.value, cached: true };
    memoryCache.delete(key);
  }
  // 2. Redis — shared across replicas, only when the Redis cache tier is
  //    enabled (REDIS_CACHE_ENABLED=true). Otherwise memory → DB table → upstream.
  //    cacheGet is itself bounded by the cache deadline (REDIS_CACHE_TIMEOUT_MS).
  if (!isRedisCacheEnabled()) return null;
  try {
    const remote = await cacheGet<RouteResult>(key);
    if (remote && !remote.approximate) {
      // Re-populate the local map so subsequent same-replica calls skip Redis.
      memoryCacheSet(key, remote);
      return { ...remote, cached: true };
    }
  } catch {
    /* Redis down — degrade to upstream lookup. */
  }
  return null;
}

function memoryCacheSet(key: string, value: RouteResult): void {
  if (memoryCache.size >= MEMORY_CACHE_MAX) {
    const oldest = memoryCache.keys().next().value;
    if (oldest !== undefined) memoryCache.delete(oldest);
  }
  memoryCache.set(key, {
    value: { ...value, cached: false },
    expiresAt: Date.now() + (value.approximate ? APPROX_CACHE_TTL_MS : CACHE_TTL_MS),
  });
}

function setCached(key: string, value: RouteResult): void {
  memoryCacheSet(key, value);
  if (value.approximate || !isRedisCacheEnabled()) return;
  void cacheSet(key, value, CACHE_TTL_SEC).catch(() => {
    /* tolerated — local cache still good for this replica. */
  });
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const a2 = sinHalfLat * sinHalfLat + Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon;
  const c = 2 * Math.atan2(Math.sqrt(a2), Math.sqrt(1 - a2));
  return EARTH_RADIUS_METERS * c;
}

function haversineEtaSeconds(meters: number, profile: RoutingProfile): number {
  const speedKmh = profile === "bike" ? 15 : 25;
  const speedMps = (speedKmh * 1000) / 3600;
  return Math.round(meters / speedMps);
}

function normalizeResult(data: {
  distanceMeters: number;
  durationSeconds: number;
  geometry?: string;
  source: "mapbox" | "osrm" | "haversine";
  approximate: boolean;
}): RouteResult {
  const distanceMeters = Math.max(0, Math.round(data.distanceMeters));
  const durationSeconds = Math.max(0, Math.round(data.durationSeconds));
  return {
    distanceMeters,
    durationSeconds,
    distanceKm: Math.round((distanceMeters / 1000) * 100) / 100,
    etaMinutes: Math.round(durationSeconds / 60),
    geometry: data.geometry,
    polyline: data.geometry,
    source: data.source,
    cached: false,
    approximate: data.approximate,
    fromRoutingEngine: data.source !== "haversine",
  };
}

/** Exported for unit tests — picks the shortest-distance alternative for any profile. */
export function pickBestRoute(
  routes: Array<{ distance?: number; duration?: number; geometry?: string }>,
  profile: RoutingProfile
): { distance: number; duration: number; geometry?: string } | null {
  const valid = routes.filter(
    (route) =>
      typeof route.distance === "number" &&
      typeof route.duration === "number" &&
      route.geometry?.trim()
  );
  if (!valid.length) return null;
  const bikeScale = profile === "bike" ? 0.74 : 1;
  // Prefer the SHORTEST-distance alternative for ALL profiles (previously only bike;
  // driving picked the fastest). Mapbox's default optimises for duration, so the chosen
  // route can be noticeably longer than the shortest valid alternative — the "Mapbox
  // gives a longer distance than Google" reports. We already request `alternatives=true`,
  // so we pick the shortest among the returned sensible routes and report ITS
  // distance/duration/geometry (one real route → distance, ETA and the drawn line stay
  // consistent). Ties break toward the (scaled) faster route.
  valid.sort((a, b) => {
    const dist = (a.distance ?? 0) - (b.distance ?? 0);
    if (dist !== 0) return dist;
    return (a.duration ?? 0) * bikeScale - (b.duration ?? 0) * bikeScale;
  });
  const best = valid[0];
  if (!best || typeof best.distance !== "number" || typeof best.duration !== "number") return null;
  const durationSeconds =
    profile === "bike"
      ? Math.max(60, Math.round(best.duration * bikeScale))
      : best.duration;
  return { distance: best.distance, duration: durationSeconds, geometry: best.geometry };
}

function mapboxProfilesForRide(profile: RoutingProfile): string[] {
  return profile === "bike" ? ["driving"] : ["driving-traffic", "driving"];
}

async function fetchMapboxRoute(
  points: LatLng[],
  profile: RoutingProfile,
  mapboxToken: string,
  limits?: { timeoutMs?: number; maxProfiles?: number }
): Promise<RouteResult | null> {
  const coords = points.map((p) => `${p.lng},${p.lat}`).join(";");
  let best: { distance: number; duration: number; geometry?: string } | null = null;
  const timeoutMs = limits?.timeoutMs ?? 7000;
  const profiles = mapboxProfilesForRide(profile).slice(0, limits?.maxProfiles ?? 99);

  // Profiles are fetched in parallel (one round-trip of latency instead of one per profile);
  // results are compared in profile order, so the choice is identical to a sequential loop.
  const perProfile = await Promise.all(
    profiles.map(async (mapboxProfile) => {
      const url = new URL(`https://api.mapbox.com/directions/v5/mapbox/${mapboxProfile}/${coords}`);
      url.searchParams.set("access_token", mapboxToken);
      url.searchParams.set("alternatives", "true");
      url.searchParams.set("overview", "full");
      url.searchParams.set("geometries", "polyline");
      url.searchParams.set("steps", "false");
      try {
        const res = await fetch(url.toString(), { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          routes?: Array<{ distance?: number; duration?: number; geometry?: string }>;
        };
        return pickBestRoute(data.routes ?? [], profile);
      } catch {
        return null; // the other profile may still answer
      }
    })
  );
  for (const route of perProfile) {
    if (!route) continue;
    // Across profiles (driving-traffic / driving) keep the shortest-distance result;
    // tie-break by the faster duration. Same shortest-route policy as pickBestRoute.
    if (
      !best ||
      route.distance < best.distance ||
      (route.distance === best.distance && route.duration < best.duration)
    ) {
      best = route;
    }
  }

  if (!best) return null;
  return normalizeResult({
    distanceMeters: best.distance,
    durationSeconds: best.duration,
    geometry: best.geometry,
    source: "mapbox",
    approximate: false,
  });
}

async function fetchOSRMRoute(
  points: LatLng[],
  profile: RoutingProfile,
  osrmBaseUrl: string
): Promise<RouteResult | null> {
  void profile;
  const coords = points.map((p) => `${p.lng},${p.lat}`).join(";");
  const base = osrmBaseUrl.replace(/\/$/, "");
  const url = `${base}/route/v1/driving/${coords}?overview=full&geometries=polyline&alternatives=true`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{ distance?: number; duration?: number; geometry?: string }>;
    };
    if (data.code !== "Ok") return null;
    const route = pickBestRoute(data.routes ?? [], profile);
    if (!route) return null;
    return normalizeResult({
      distanceMeters: route.distance,
      durationSeconds: route.duration,
      geometry: route.geometry,
      source: "osrm",
      approximate: false,
    });
  } catch {
    return null;
  }
}

function haversinePathDistanceMeters(points: LatLng[]): number {
  if (points.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    sum += haversineMeters(a, b);
  }
  return sum;
}

function dbCacheKey(options: GetRouteOptions): string | null {
  // DB cache only supports simple origin->destination (no waypoints) to keep schema lean.
  if ((options.waypoints?.length ?? 0) > 0) return null;
  const profile = options.profile ?? "driving";
  const o = options.origin;
  const d = options.destination;
  const round6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;
  const raw = `${profile}:${round6(o.lat)},${round6(o.lng)}:${round6(d.lat)},${round6(d.lng)}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

async function getDbCached(options: GetRouteOptions): Promise<RouteResult | null> {
  if (process.env.NODE_ENV === "test") return null;
  const key = dbCacheKey(options);
  if (!key) return null;
  const now = new Date();
  try {
    const db = getDb();
    const [row] = await db
      .select()
      .from(routeDistanceCache)
      .where(and(eq(routeDistanceCache.cacheKey, key), gt(routeDistanceCache.expiresAt, now)))
      .limit(1);
    // Rows written before F-33 may hold a straight-line fallback: ask the provider again.
    if (!row || row.approximate) return null;
    return {
      distanceMeters: Number(row.distanceMeters),
      durationSeconds: Number(row.durationSeconds),
      distanceKm: Math.round((Number(row.distanceMeters) / 1000) * 100) / 100,
      etaMinutes: Math.round(Number(row.durationSeconds) / 60),
      geometry: row.geometry ?? undefined,
      polyline: row.geometry ?? undefined,
      source: (row.provider as any) ?? "mapbox",
      cached: true,
      approximate: row.approximate ?? false,
      fromRoutingEngine: String(row.provider) !== "haversine",
    };
  } catch {
    return null;
  }
}

async function setDbCached(options: GetRouteOptions, result: RouteResult): Promise<void> {
  if (process.env.NODE_ENV === "test") return;
  if (result.approximate) return;
  const key = dbCacheKey(options);
  if (!key) return;
  try {
    const db = getDb();
    const profile = options.profile ?? "driving";
    const expiresAt = new Date(Date.now() + DB_CACHE_TTL_MS);
    await db
      .insert(routeDistanceCache)
      .values({
        cacheKey: key,
        originLat: String(options.origin.lat),
        originLng: String(options.origin.lng),
        destLat: String(options.destination.lat),
        destLng: String(options.destination.lng),
        profile,
        distanceMeters: Math.round(result.distanceMeters),
        durationSeconds: Math.round(result.durationSeconds),
        geometry: result.geometry ?? result.polyline ?? null,
        provider: result.source ?? "mapbox",
        approximate: result.approximate ?? false,
        expiresAt,
        updatedAt: new Date(),
      } as any)
      .onConflictDoUpdate({
        target: routeDistanceCache.cacheKey,
        set: {
          distanceMeters: Math.round(result.distanceMeters),
          durationSeconds: Math.round(result.durationSeconds),
          geometry: result.geometry ?? result.polyline ?? null,
          provider: result.source ?? "mapbox",
          approximate: result.approximate ?? false,
          expiresAt,
          updatedAt: new Date(),
        },
      });
  } catch {
    // ignore cache write failures
  }
}

/**
 * Provider lookups in flight, keyed by the route plus everything that changes how
 * it is fetched. Callers asking for the same route at the same moment (bill, quote
 * and ETA for one checkout) share one Mapbox/OSRM call instead of each paying for it.
 */
const routeLookupsInFlight = new Map<string, Promise<RouteResult>>();

export async function getRoute(options: GetRouteOptions): Promise<RouteResult> {
  const key = cacheKey(options);

  if (!options.skipCache) {
    const cached = await getCached(key);
    if (cached) return cached;
    const dbCached = await Promise.race([
      getDbCached(options),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 600)),
    ]);
    if (dbCached) {
      setCached(key, dbCached);
      return dbCached;
    }
  }

  const flightKey = [
    key,
    options.routingBudgetMs != null ? "budget" : "full",
    options.mapboxToken?.trim() ? "mapbox" : "-",
    options.routingBudgetMs == null && options.osrmBaseUrl?.trim() ? "osrm" : "-",
    options.skipCache ? "nocache" : "cache",
  ].join("|");
  const inFlight = routeLookupsInFlight.get(flightKey);
  if (inFlight) return { ...(await inFlight) };
  const lookup = fetchRouteFromProviders(options, key).finally(() => {
    routeLookupsInFlight.delete(flightKey);
  });
  routeLookupsInFlight.set(flightKey, lookup);
  return { ...(await lookup) };
}

async function fetchRouteFromProviders(options: GetRouteOptions, key: string): Promise<RouteResult> {
  const profile = options.profile ?? "driving";
  const waypoints = options.waypoints ?? [];
  const points = [options.origin, ...waypoints, options.destination];

  const mapboxToken = options.mapboxToken?.trim();
  const budget = options.routingBudgetMs;
  if (mapboxToken) {
    const mb = await fetchMapboxRoute(points, profile, mapboxToken, {
      timeoutMs: budget != null ? Math.min(3500, Math.max(1000, budget)) : 7000,
      maxProfiles: budget != null ? 1 : undefined,
    });
    if (mb) {
      setCached(key, mb);
      if (!options.skipCache) void setDbCached(options, mb);
      return mb;
    }
  }

  const osrmBaseUrl = budget != null ? "" : options.osrmBaseUrl?.trim();
  if (osrmBaseUrl) {
    const osrm = await fetchOSRMRoute(points, profile, osrmBaseUrl);
    if (osrm) {
      setCached(key, osrm);
      if (!options.skipCache) void setDbCached(options, osrm);
      return osrm;
    }
  }

  const distanceMeters = Math.round(haversinePathDistanceMeters(points));
  const result = normalizeResult({
    distanceMeters,
    durationSeconds: haversineEtaSeconds(distanceMeters, profile),
    source: "haversine",
    approximate: true,
  });
  setCached(key, result);
  if (!options.skipCache) void setDbCached(options, result);
  return result;
}

export function haversineDistanceKm(a: LatLng, b: LatLng): number {
  return haversineMeters(a, b) / 1000;
}

/**
 * One-to-many road distances via Mapbox Directions Matrix API.
 *
 * Mapbox accepts up to 25 coordinates per matrix request (1 source + 24
 * destinations). For more, we split into batches and merge.
 *
 * Returns parallel arrays aligned to `destinations`. Entries are `null`
 * when Mapbox couldn't route to that destination (water, restricted
 * area, malformed coord). The caller decides whether to fall back to
 * haversine for those.
 *
 * Why Matrix instead of N Directions calls:
 *   - 1 HTTP request instead of N (~3-4× faster for typical N=15)
 *   - Single rate-limit charge instead of N
 *   - Same accuracy — Matrix uses the same routing engine as Directions
 *
 * Failure handling: if the whole HTTP call fails (network, 5xx, quota,
 * timeout), we return all-nulls. The caller must be prepared to fall
 * back. We never throw — this is a best-effort enrichment.
 */
export type MatrixDistance = {
  /** Road distance in metres. */
  distanceMeters: number;
  /** Driving duration in seconds — null when Mapbox didn't return one. */
  durationSeconds: number | null;
};

export type MatrixDistancesDetailedArgs = {
  origin: LatLng;
  destinations: LatLng[];
  mapboxToken: string;
  profile?: RoutingProfile;
  /** Per-batch HTTP timeout in ms. Default 8000. */
  timeoutMs?: number;
  /**
   * Return within this many ms with whatever is known (cached pairs + finished batches).
   * Batches still in flight keep running in the background and fill the pair cache, so the
   * next request gets them instantly. Omit to wait for every batch (up to timeoutMs).
   */
  budgetMs?: number;
  /**
   * Cache results per (origin cell, destination). The origin is rounded to this many decimals
   * (3 ≈ 110 m) — use only for DISPLAY/ranking distances (store lists), never for fares.
   * Omit to disable the cache.
   */
  cacheOriginDecimals?: number;
};

export type MatrixDistancesDetailedResult = {
  results: Array<MatrixDistance | null>;
  /** True when budgetMs elapsed before every batch finished. */
  timedOut: boolean;
  /** Destinations answered from the pair cache (no Mapbox call). */
  cacheHits: number;
};

/** Mapbox Matrix accepts up to 25 coords total: 1 source + up to 24 destinations. */
const MATRIX_MAX_DESTS_PER_REQUEST = 24;
const MATRIX_PAIR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MATRIX_PAIR_CACHE_MAX = 20_000;
/** Insertion-ordered map used as an LRU: refreshed on hit, oldest evicted first. */
const matrixPairCache = new Map<string, { value: MatrixDistance; expiresAt: number }>();

function matrixPairKey(
  profile: string,
  origin: LatLng,
  dest: LatLng,
  originDecimals: number
): string {
  return `${profile}|${origin.lat.toFixed(originDecimals)},${origin.lng.toFixed(originDecimals)}|${dest.lat.toFixed(5)},${dest.lng.toFixed(5)}`;
}

function matrixPairCacheGet(key: string): MatrixDistance | null {
  const hit = matrixPairCache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expiresAt) {
    matrixPairCache.delete(key);
    return null;
  }
  matrixPairCache.delete(key);
  matrixPairCache.set(key, hit);
  return hit.value;
}

function matrixPairCacheSet(key: string, value: MatrixDistance): void {
  matrixPairCache.delete(key);
  matrixPairCache.set(key, { value, expiresAt: Date.now() + MATRIX_PAIR_CACHE_TTL_MS });
  while (matrixPairCache.size > MATRIX_PAIR_CACHE_MAX) {
    const oldest = matrixPairCache.keys().next().value;
    if (oldest === undefined) break;
    matrixPairCache.delete(oldest);
  }
}

/** Pair answers being fetched right now (pair key → answer), so concurrent lists from one cell ask once. */
const matrixPairFlights = new Map<string, Promise<MatrixDistance | null>>();
const MATRIX_DEFAULT_MAX_CONCURRENCY = 4;
const matrixCounters = { requests: 0, elements: 0, deduped: 0, joinedInFlight: 0, cacheHits: 0 };

/** Batches of one call in flight at once (MAPBOX_MATRIX_MAX_CONCURRENCY, 1–16, default 4). */
function matrixMaxConcurrency(): number {
  const n = Number((process.env.MAPBOX_MATRIX_MAX_CONCURRENCY ?? "").trim() || NaN);
  return Number.isFinite(n) ? Math.min(16, Math.max(1, Math.floor(n))) : MATRIX_DEFAULT_MAX_CONCURRENCY;
}

/** Matrix use since start (or the last reset): HTTP requests, elements asked, duplicates folded, joined flights, pair-cache hits. */
export function matrixStats(): typeof matrixCounters {
  return { ...matrixCounters };
}

/** Test helper. */
export function __resetMatrixPairCache(): void {
  matrixPairCache.clear();
  matrixPairFlights.clear();
  for (const k of Object.keys(matrixCounters) as (keyof typeof matrixCounters)[]) matrixCounters[k] = 0;
}

/**
 * Road distance/time from one origin to many destinations (Mapbox Matrix), with an optional
 * per-pair cache and time budget. Never throws: a failed or slow batch leaves nulls for its
 * destinations (callers keep their own fallback; a null is never replaced by a straight line
 * here).
 *
 * Elements asked are kept to the minimum: destinations equal to 5 decimals (~1 m; exactly
 * equal without the cache) are asked once; with the cache, a pair another list from the same
 * ~110 m cell is already asking for is awaited instead of asked again. Batches of 24 run at
 * most MAPBOX_MATRIX_MAX_CONCURRENCY at a time.
 */
export async function getMatrixDistancesDetailed(
  args: MatrixDistancesDetailedArgs
): Promise<MatrixDistancesDetailedResult> {
  const { origin, destinations, mapboxToken } = args;
  const out: Array<MatrixDistance | null> = new Array(destinations.length).fill(null);
  if (destinations.length === 0) return { results: out, timedOut: false, cacheHits: 0 };
  const profile = args.profile ?? "driving";
  const timeoutMs = args.timeoutMs ?? 8000;
  const mapboxProfile = "driving";
  const originDecimals = args.cacheOriginDecimals;
  const useCache = typeof originDecimals === "number" && originDecimals >= 0;

  // Distinct destinations, in first-seen order, with every position each one answers.
  const keyOf = (d: LatLng) =>
    useCache ? matrixPairKey(mapboxProfile, origin, d, originDecimals) : `${d.lat},${d.lng}`;
  const positions = new Map<string, number[]>();
  const firstIndex = new Map<string, number>();
  for (let i = 0; i < destinations.length; i++) {
    const k = keyOf(destinations[i]);
    const list = positions.get(k);
    if (list) list.push(i);
    else {
      positions.set(k, [i]);
      firstIndex.set(k, i);
    }
  }
  matrixCounters.deduped += destinations.length - positions.size;
  const assign = (k: string, v: MatrixDistance) => {
    for (const i of positions.get(k) ?? []) out[i] = v;
  };

  let cacheHits = 0;
  const joined: Promise<void>[] = [];
  const missing: string[] = [];
  for (const k of positions.keys()) {
    if (useCache) {
      const hit = matrixPairCacheGet(k);
      if (hit) {
        assign(k, hit);
        cacheHits += positions.get(k)!.length;
        continue;
      }
      const flight = matrixPairFlights.get(k);
      if (flight) {
        matrixCounters.joinedInFlight += 1;
        joined.push(
          flight.then((v) => {
            if (v) assign(k, v);
          })
        );
        continue;
      }
    }
    missing.push(k);
  }
  matrixCounters.cacheHits += cacheHits;
  if (missing.length === 0 && joined.length === 0) return { results: out, timedOut: false, cacheHits };

  // Register this call's pairs as in flight (cache users only): every one is settled below.
  const settle = new Map<string, (v: MatrixDistance | null) => void>();
  if (useCache) {
    for (const k of missing) {
      let resolve!: (v: MatrixDistance | null) => void;
      const p = new Promise<MatrixDistance | null>((r) => {
        resolve = r;
      });
      matrixPairFlights.set(k, p);
      settle.set(k, (v) => {
        if (matrixPairFlights.get(k) === p) matrixPairFlights.delete(k);
        resolve(v);
      });
    }
  }

  const batches: string[][] = [];
  for (let offset = 0; offset < missing.length; offset += MATRIX_MAX_DESTS_PER_REQUEST) {
    batches.push(missing.slice(offset, offset + MATRIX_MAX_DESTS_PER_REQUEST));
  }

  const runBatch = async (keys: string[]): Promise<void> => {
    const answered = new Map<string, MatrixDistance>();
    try {
      const slice = keys.map((k) => destinations[firstIndex.get(k)!]);
      const coords = [origin, ...slice].map((p) => `${p.lng},${p.lat}`).join(";");
      const destinationIndices = Array.from({ length: slice.length }, (_, i) => i + 1).join(";");
      const url = new URL(
        `https://api.mapbox.com/directions-matrix/v1/mapbox/${mapboxProfile}/${coords}`
      );
      url.searchParams.set("access_token", mapboxToken);
      url.searchParams.set("annotations", "distance,duration");
      url.searchParams.set("sources", "0");
      url.searchParams.set("destinations", destinationIndices);
      matrixCounters.requests += 1;
      matrixCounters.elements += keys.length;
      const res = await fetch(url.toString(), { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return;
      const data = (await res.json()) as {
        distances?: number[][];
        durations?: number[][];
      };
      const distRow = data.distances?.[0] ?? [];
      const durRow = data.durations?.[0] ?? [];
      for (let j = 0; j < keys.length; j++) {
        const meters = distRow[j];
        const seconds = durRow[j];
        if (typeof meters !== "number" || !Number.isFinite(meters)) continue;
        const value: MatrixDistance = {
          distanceMeters: meters,
          durationSeconds: typeof seconds === "number" && Number.isFinite(seconds) ? seconds : null,
        };
        answered.set(keys[j], value);
        assign(keys[j], value);
        if (useCache) matrixPairCacheSet(keys[j], value);
      }
    } catch {
      // best-effort: leave nulls for this batch
    } finally {
      for (const k of keys) settle.get(k)?.(answered.get(k) ?? null);
    }
  };

  let nextBatch = 0;
  const worker = async (): Promise<void> => {
    while (nextBatch < batches.length) {
      const b = batches[nextBatch++];
      await runBatch(b);
    }
  };
  const workers = Array.from({ length: Math.min(matrixMaxConcurrency(), batches.length) }, () => worker());
  const all = Promise.all([...workers, ...joined]).then(() => "done" as const);
  void profile;
  if (args.budgetMs == null || !(args.budgetMs > 0)) {
    await all;
    return { results: out, timedOut: false, cacheHits };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<"budget">((resolve) => {
    timer = setTimeout(() => resolve("budget"), args.budgetMs);
  });
  const winner = await Promise.race([all, budget]);
  if (timer) clearTimeout(timer);
  // Copy so late batches (still filling the cache) cannot change what the caller already read.
  return { results: out.slice(), timedOut: winner === "budget", cacheHits };
}

export async function getMatrixDistances(args: {
  origin: LatLng;
  destinations: LatLng[];
  mapboxToken: string;
  profile?: RoutingProfile;
  /** Per-batch HTTP timeout in ms. Default 8000. */
  timeoutMs?: number;
}): Promise<Array<MatrixDistance | null>> {
  const { results } = await getMatrixDistancesDetailed(args);
  return results;
}
