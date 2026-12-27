/**
 * Shared (cross-customer) parts of GET /v1/offers/featured.
 *
 * What is shared, keyed by the location and the offer configuration version:
 *   - platform banner candidates for (service type, geo refs): active, visible,
 *     customer-audience platform offers bound at the location, currently inside
 *     their start/end window;
 *   - the geo-bound checkout coupons for (service type, geo refs);
 *   - merchant offer banners for an exact set of nearby stores (ids + names);
 *   - RIDE/PARCEL platform banners for (service type, geo refs).
 * What is never shared (computed on every request):
 *   - the nearby store list itself (exact coordinates and open/closed now);
 *   - the customer's first-order free-delivery eligibility;
 *   - whether a usage-limited coupon has just reached its limit;
 *   - the final merge, de-duplication and the `limit` cut.
 *
 * Version: offer_config_versions.changed_at for scope 'featured' (migration
 * 0667), moved by statement triggers on every write to platform offers,
 * coupons, their geo bindings and merchant offers, whoever writes them. Read
 * per request, memoised per instance for FEATURED_OFFERS_VERSION_MEMO_MS
 * (default 2 s). Without the migration there is no version and nothing is
 * shared: every request builds the carousel from the database, as before.
 *
 * Switch: the scope row's `enabled` (default false). While it is false the
 * triggers write nothing (so offer and coupon writers never queue on the row)
 * and this reader returns no version, so nothing is shared either: the same as
 * without the migration. Turning it on or off moves the version (owner question
 * Q3 in docs/redis-integration/WAVE3_DISCOVERY.md §9).
 *
 * Time: an entry never outlives the next start or end of any offer or coupon
 * it was built from or that could enter it (`nextChangeAt`, absolute instants:
 * every boundary here is a timestamptz), nor FEATURED_OFFERS_CACHE_TTL_MS
 * (default 60 s). Merchant banner item photos and names (menu rows) are not
 * versioned: they can be up to the TTL old (display only).
 *
 * In-process L1 per instance (getOrLoad); Redis L2 only with
 * FEATURED_OFFERS_REDIS=true and the global REDIS_CACHE_ENABLED. Kill switch:
 * FEATURED_OFFERS_CACHE=off.
 */
import { createHash } from "node:crypto";
import { getOrLoad } from "@gatimitra/redis";
import { getSql } from "../../db/client.js";

export const FEATURED_CACHE_SCHEMA = 1;

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function featuredOffersCacheEnabled(): boolean {
  const v = (process.env.FEATURED_OFFERS_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

function redisL2Enabled(): boolean {
  return (process.env.FEATURED_OFFERS_REDIS ?? "").trim().toLowerCase() === "true";
}

export function featuredOffersTtlMs(): number {
  return intEnv("FEATURED_OFFERS_CACHE_TTL_MS", 60_000, 1_000, 10 * 60_000);
}

function versionMemoMs(): number {
  return intEnv("FEATURED_OFFERS_VERSION_MEMO_MS", 2_000, 0, 60_000);
}

/** Short stable hash for key parts (no whitespace, bounded length, no raw text). */
export function keyHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex").slice(0, 24);
}

/** No table (0667 not applied) or no `enabled` column (an earlier local copy of 0667). */
function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  const code = e?.code ?? e?.cause?.code;
  return code === "42P01" || code === "42703";
}

const VERSION_TABLE_RECHECK_MS = 60_000;
let versionMissingUntil = 0;
let versionMemo: { version: string | null; expiresAt: number } | null = null;
let versionFlight: Promise<string | null> | null = null;
const stats = { versionReads: 0, loads: 0, bypass: 0 };

/** The 'featured' offer configuration version, or null when unavailable or switched off (no sharing). */
export async function readFeaturedOffersVersion(): Promise<string | null> {
  if (!featuredOffersCacheEnabled()) return null;
  const now = Date.now();
  if (now < versionMissingUntil) return null;
  const memoMs = versionMemoMs();
  if (memoMs > 0) {
    if (versionMemo && now < versionMemo.expiresAt) return versionMemo.version;
    if (versionFlight) return versionFlight;
  }
  const p = (async (): Promise<string | null> => {
    stats.versionReads += 1;
    try {
      const [row] = await getSql()<{ ms: string | null; enabled: boolean | null }[]>`
        SELECT (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms, enabled
        FROM offer_config_versions
        WHERE scope = 'featured'
      `;
      // No row, or the switch off: the triggers are not recording changes, so share nothing.
      const version = row && row.enabled === true && row.ms != null ? String(row.ms) : null;
      if (memoMs > 0) versionMemo = { version, expiresAt: Date.now() + memoMs };
      return version;
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      versionMissingUntil = Date.now() + VERSION_TABLE_RECHECK_MS;
      return null;
    }
  })();
  if (memoMs > 0) {
    versionFlight = p;
    const clear = () => {
      if (versionFlight === p) versionFlight = null;
    };
    void p.then(clear, clear);
  }
  return p;
}

/** A shared value plus the instant (epoch ms) at which it stops being valid, if any. */
export type TimedValue<T> = { value: T; nextChangeAt: number | null };

/**
 * Cache-aside for one shared part. `key` must already contain the version and
 * every input the value depends on. The entry expires at `nextChangeAt` (never
 * served at or after it) or after the TTL, whichever is first.
 */
export async function getSharedFeaturedPart<T>(
  key: string,
  load: () => Promise<TimedValue<T>>,
): Promise<TimedValue<T>> {
  let loadedHere = false;
  const out = await getOrLoad<TimedValue<T>>(
    `featured:${key}`,
    async () => {
      loadedHere = true;
      stats.loads += 1;
      return load();
    },
    {
      ttlSec: Math.max(1, Math.ceil(featuredOffersTtlMs() / 1000)),
      l1TtlMs: featuredOffersTtlMs(),
      family: "featured-offers",
      schema: FEATURED_CACHE_SCHEMA,
      redis: redisL2Enabled(),
      // Returned to every caller: treat as read-only, but never let a caller's change leak.
      clone: true,
      maxAgeMs: (v) => (v.nextChangeAt == null ? null : v.nextChangeAt - Date.now()),
    },
  );
  if (out == null) return load();
  // A value this call did not load itself (another caller's flight, Redis) whose
  // boundary has passed in the meantime describes the state before it: reload.
  if (!loadedHere && out.nextChangeAt != null && out.nextChangeAt <= Date.now()) {
    stats.loads += 1;
    return load();
  }
  return out;
}

/** Earliest instant strictly after `nowMs` among `instants` (null when none). */
export function nextBoundary(nowMs: number, instants: Iterable<number | null | undefined>): number | null {
  let best: number | null = null;
  for (const t of instants) {
    if (t == null || !Number.isFinite(t) || t <= nowMs) continue;
    if (best == null || t < best) best = t;
  }
  return best;
}

export function featuredOffersCacheStats(): typeof stats {
  return { ...stats };
}

export function noteFeaturedBypass(): void {
  stats.bypass += 1;
}

export function __resetFeaturedOffersCacheForTests(): void {
  versionMissingUntil = 0;
  versionMemo = null;
  versionFlight = null;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
}
