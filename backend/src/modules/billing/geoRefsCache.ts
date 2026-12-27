/**
 * Cached pincode/state → geo hierarchy refs (pincode, post office, division,
 * district, region, state UUIDs).
 *
 * The refs are reference data: the India Post hierarchy seeded in the geo
 * tables, changed only by an administrator re-seeding it. A cold Home open
 * resolved the same pin about 8 times (docs/redis-integration/
 * HOME_DISCOVERY_TRACE.md §7.1); this keeps one lookup per pin per instance per
 * GEO_REFS_TTL_MS.
 *
 * What is NOT cached here: the geo-bound platform offer and coupon ids (admin
 * edits, used at checkout) — those are read from the database on every call.
 *
 * Only complete, error-free answers are kept: a lookup that swallowed a
 * database error (GeoLookupDiag.degraded) or that found no state is answered
 * but not cached, so a transient failure cannot stick for the TTL.
 *
 * In-process only (never Redis, even with REDIS_CACHE_ENABLED=true): a miss
 * costs two indexed statements once per pin per instance per TTL, so a shared
 * copy would save little, and the keys come from client-supplied text. For the
 * same reason only well-formed inputs are cached (a 6-digit pincode or none,
 * and a short state name); anything else is answered from the database
 * without being stored, so odd input cannot crowd the bounded L1.
 *
 * Kill switch: GEO_REFS_CACHE=off.
 */
import { getOrLoad } from "@gatimitra/redis";
import { resolveDropGeoRefsFromPincode, type GeoLookupDiag } from "./geoRefFromPincode.js";
import type { DropGeoRefByLevel } from "./types.js";

export const GEO_REFS_TTL_MS = 10 * 60_000;
const SCHEMA = 1;

export function geoRefsCacheEnabled(): boolean {
  const v = (process.env.GEO_REFS_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

function norm(v: string | null | undefined): string {
  return String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

const CACHEABLE_PINCODE = /^(\d{6})?$/;
const CACHEABLE_STATE = /^[\p{L} .&'()-]{0,48}$/u;

/** True when the inputs are well-formed enough to be worth a cache entry. */
export function geoRefsCacheable(pincode: string | null | undefined, stateName: string | null | undefined): boolean {
  return CACHEABLE_PINCODE.test(norm(pincode)) && CACHEABLE_STATE.test(norm(stateName));
}

/**
 * Cache key: each part normalised (trimmed, single-spaced, lower case) and
 * percent-encoded, so the key is one-to-one with the normalised inputs and
 * holds no whitespace (cache keys may not contain any).
 */
export function geoRefsCacheKey(pincode: string | null | undefined, stateName: string | null | undefined): string {
  return `geo:refs:${encodeURIComponent(norm(pincode))}|${encodeURIComponent(norm(stateName))}`;
}

type Entry = { refs: DropGeoRefByLevel | null; cacheable: boolean };

/** resolveDropGeoRefsFromPincode, cached when the answer is complete. Same result shape. */
export async function resolveDropGeoRefsCached(
  pincode: string | null,
  stateName?: string | null,
): Promise<DropGeoRefByLevel | null> {
  if (!geoRefsCacheEnabled() || !geoRefsCacheable(pincode, stateName)) {
    return resolveDropGeoRefsFromPincode(pincode, stateName);
  }
  const entry = await getOrLoad<Entry>(
    geoRefsCacheKey(pincode, stateName),
    async () => {
      const diag: GeoLookupDiag = { degraded: false };
      const refs = await resolveDropGeoRefsFromPincode(pincode, stateName, diag);
      return { refs, cacheable: !diag.degraded && refs != null && Boolean(refs.state) };
    },
    {
      ttlSec: Math.ceil(GEO_REFS_TTL_MS / 1000),
      l1TtlMs: GEO_REFS_TTL_MS,
      family: "geo-refs",
      schema: SCHEMA,
      redis: false,
      clone: true,
      // 0 = answer this caller (and its concurrent waiters) but never store it.
      maxAgeMs: (e) => (e.cacheable ? null : 0),
    },
  );
  return entry ? entry.refs : resolveDropGeoRefsFromPincode(pincode, stateName);
}
