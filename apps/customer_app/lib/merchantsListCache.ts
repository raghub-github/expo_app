/**

 * Cache-first nearby merchants list — MMKV/fastKv + React Query seed.

 * Home paints instantly from last geo-bucket; network refreshes silently.

 */



import type { QueryClient } from "@tanstack/react-query";

import { STORAGE_KEYS } from "@/constants";

import {

  merchantService,

  type MerchantSummary,

} from "@/services/merchant.service";

import { fastGetString, fastSetString, hydrateFastKvFromAsyncStorage } from "@/lib/fastKv";
import { getAdaptiveDiscoveryPolicy } from "@/lib/networkQuality";



export const MERCHANTS_LIST_STALE_MS = 60_000;

export const MERCHANTS_LIST_GC_MS = 30 * 60 * 1000;

const MAX_BUCKETS = 8;



export type MerchantStoreTypeFilter = "FOOD" | "GROCERY" | "ALL";



type CachedMerchantsEntry = {

  items: MerchantSummary[];

  cachedAt: number;

  lat: number;

  lng: number;

  vegOnly: boolean;

  storeType: MerchantStoreTypeFilter;

};



type MerchantsListCacheBlob = Record<string, CachedMerchantsEntry>;



const memoryByKey = new Map<string, CachedMerchantsEntry>();

/**
 * When each list bucket last came back from `/v1/merchants`, and with which limit.
 * Disk/memory seeds never write here, so a seeded list (possibly from a nearby
 * bucket or an older session) is never mistaken for a fresh server answer.
 */
const networkListMeta = new Map<string, { fetchedAt: number; limit: number }>();



function normalizeStoreType(storeType?: string | null): MerchantStoreTypeFilter {

  const st = String(storeType ?? "FOOD").trim().toUpperCase();

  if (st === "GROCERY" || st === "ALL") return st;

  return "FOOD";

}



/** ~110m buckets — stable across tiny GPS jitter. */

export function merchantsGeoBucket(lat: number, lng: number): string {

  return `${lat.toFixed(3)}:${lng.toFixed(3)}`;

}



export function merchantsListCacheKey(

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

): string {

  // `:road` busts stale air-haversine buckets (3.7 km vs checkout 7.2 km).

  return `${merchantsGeoBucket(lat, lng)}:veg=${vegOnly ? 1 : 0}:st=${normalizeStoreType(storeType)}:road:n80`;

}



/** Bucketed query key so GPS jitter does not cancel in-flight listing fetches. */

export function merchantsQueryKey(

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

) {

  return ["merchants", merchantsGeoBucket(lat, lng), vegOnly, normalizeStoreType(storeType)] as const;

}



function parseBlob(raw: string | null | undefined): MerchantsListCacheBlob {

  if (!raw) return {};

  try {

    const parsed = JSON.parse(raw) as MerchantsListCacheBlob;

    return parsed && typeof parsed === "object" ? parsed : {};

  } catch {

    return {};

  }

}



function hydrateMemoryFromFastKvSync(): void {

  const blob = parseBlob(fastGetString(STORAGE_KEYS.MERCHANTS_LIST_CACHE));

  for (const [key, entry] of Object.entries(blob)) {

    if (!entry || !Array.isArray(entry.items) || memoryByKey.has(key)) continue;

    memoryByKey.set(key, entry);

  }

}



hydrateMemoryFromFastKvSync();



export function readSyncMerchantsList(

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

): MerchantSummary[] | undefined {

  const entry = readSyncMerchantsListEntry(lat, lng, vegOnly, storeType);

  return entry?.items;

}



/** Returns cached bucket even when empty — instant no-service vs still-loading. */

export function readSyncMerchantsListEntry(

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

): CachedMerchantsEntry | undefined {

  if (memoryByKey.size === 0) hydrateMemoryFromFastKvSync();

  const exact = memoryByKey.get(merchantsListCacheKey(lat, lng, vegOnly, storeType));
  if (exact) return exact;
  // GPS jitter moves the 110m bucket and would otherwise hide a list we already
  // have until the road-distance request returns.
  return readNearbyMerchantsListEntry(lat, lng, vegOnly, storeType);

}

/** Last list within ~400m, same diet and store type. */
function readNearbyMerchantsListEntry(
  lat: number,
  lng: number,
  vegOnly: boolean,
  storeType: MerchantStoreTypeFilter
): CachedMerchantsEntry | undefined {
  const st = normalizeStoreType(storeType);
  let best: CachedMerchantsEntry | undefined;
  let bestD = 0.004;
  for (const entry of memoryByKey.values()) {
    if (!entry?.items?.length) continue;
    if (entry.vegOnly !== vegOnly) continue;
    if (normalizeStoreType(entry.storeType) !== st) continue;
    const dLat = entry.lat - lat;
    const dLng = entry.lng - lng;
    const d = Math.hypot(dLat, dLng);
    if (d >= bestD) continue;
    bestD = d;
    best = entry;
  }
  return best;
}



async function readPersistedBlob(): Promise<MerchantsListCacheBlob> {

  const fromFast = parseBlob(fastGetString(STORAGE_KEYS.MERCHANTS_LIST_CACHE));

  if (Object.keys(fromFast).length > 0) return fromFast;

  return {};

}



async function writePersistedBlob(blob: MerchantsListCacheBlob): Promise<void> {

  try {

    fastSetString(STORAGE_KEYS.MERCHANTS_LIST_CACHE, JSON.stringify(blob));

  } catch {

    /* non-blocking */

  }

}



function trimBlob(blob: MerchantsListCacheBlob): MerchantsListCacheBlob {

  const entries = Object.entries(blob).sort((a, b) => b[1].cachedAt - a[1].cachedAt);

  if (entries.length <= MAX_BUCKETS) return blob;

  return Object.fromEntries(entries.slice(0, MAX_BUCKETS));

}



export async function writeCachedMerchantsList(

  lat: number,

  lng: number,

  vegOnly: boolean,

  items: MerchantSummary[],

  storeType: MerchantStoreTypeFilter = "FOOD"

): Promise<void> {

  const st = normalizeStoreType(storeType);

  const key = merchantsListCacheKey(lat, lng, vegOnly, st);

  const entry: CachedMerchantsEntry = {

    items,

    cachedAt: Date.now(),

    lat,

    lng,

    vegOnly,

    storeType: st,

  };

  memoryByKey.set(key, entry);

  const blob = await readPersistedBlob();

  blob[key] = entry;

  await writePersistedBlob(trimBlob(blob));

}



export async function hydrateMerchantsListMemoryFromStorage(): Promise<void> {

  await hydrateFastKvFromAsyncStorage([STORAGE_KEYS.MERCHANTS_LIST_CACHE]);

  hydrateMemoryFromFastKvSync();

}



void hydrateMerchantsListMemoryFromStorage();



/** Seed React Query from disk/memory so home never waits on first paint. */

export function seedMerchantsListQueryIfCached(

  queryClient: QueryClient,

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

): boolean {

  const st = normalizeStoreType(storeType);

  const queryKey = merchantsQueryKey(lat, lng, vegOnly, st);

  const existing = queryClient.getQueryData<MerchantSummary[]>(queryKey);

  if (existing != null && existing.length > 0) return true;



  // Never seed an empty bucket — that falsely paints "We're not serving here yet".

  const cached = readSyncMerchantsList(lat, lng, vegOnly, st);

  if (cached == null || cached.length === 0) return false;



  // Mark seed stale so Food/Grocery home always background-refetch — a "fresh"

  // partial MMKV list was locking the UI on 1 store while the API had more.

  queryClient.setQueryData(queryKey, cached, {

    updatedAt: Date.now() - MERCHANTS_LIST_STALE_MS,

  });

  return true;

}



export async function fetchAndCacheMerchantsList(

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

): Promise<MerchantSummary[]> {

  const st = normalizeStoreType(storeType);

  // Canonical road km via the same `getRoute` engine as store-quote / checkout.

  const limit = getAdaptiveDiscoveryPolicy().merchantsLimit;

  const items = await merchantService.getMerchants({

    limit,

    lat,

    lng,

    vegOnly,

    storeType: st,

  });

  networkListMeta.set(merchantsListCacheKey(lat, lng, vegOnly, st), {
    fetchedAt: Date.now(),
    limit: Math.min(50, limit),
  });

  void writeCachedMerchantsList(lat, lng, vegOnly, items, st);

  return items;

}

/**
 * The cached nearby list for this pin when it can answer a smaller `/v1/merchants`
 * request (same coordinates bucket, diet and store type) without a network call.
 *
 * The server returns `min(limit, eligible stores)` rows, ordered over that page. A list
 * shorter than the limit it was fetched with is the whole eligible pool, so when it also
 * has at most `maxItems` rows, a request with `limit: maxItems` returns the same stores
 * in the same order. A longer list is never reused: without the ranking engine the
 * server cuts the pool by distance before sorting, so its first rows are not what a
 * smaller request would return.
 *
 * Only a successful, non-invalidated entry that a network fetch wrote within
 * `maxAgeMs` qualifies; otherwise the caller fetches as before.
 */
export function readCompleteCachedMerchantsList(
  queryClient: QueryClient,
  lat: number,
  lng: number,
  vegOnly: boolean,
  storeType: MerchantStoreTypeFilter,
  maxItems: number,
  maxAgeMs: number,
  now: number = Date.now()
): MerchantSummary[] | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const st = normalizeStoreType(storeType);
  const meta = networkListMeta.get(merchantsListCacheKey(lat, lng, vegOnly, st));
  if (!meta || now - meta.fetchedAt > maxAgeMs) return null;
  const state = queryClient.getQueryState<MerchantSummary[]>(
    merchantsQueryKey(lat, lng, vegOnly, st)
  );
  if (!state || state.status !== "success" || state.isInvalidated) return null;
  const items = state.data;
  if (!Array.isArray(items)) return null;
  if (items.length > maxItems || items.length >= meta.limit) return null;
  return items.slice();
}



export async function prefetchMerchantsList(

  queryClient: QueryClient,

  lat: number,

  lng: number,

  vegOnly: boolean,

  storeType: MerchantStoreTypeFilter = "FOOD"

): Promise<void> {

  const st = normalizeStoreType(storeType);

  seedMerchantsListQueryIfCached(queryClient, lat, lng, vegOnly, st);

  await queryClient.prefetchQuery({

    queryKey: merchantsQueryKey(lat, lng, vegOnly, st),

    queryFn: () => fetchAndCacheMerchantsList(lat, lng, vegOnly, st),

    staleTime: MERCHANTS_LIST_STALE_MS,

    gcTime: MERCHANTS_LIST_GC_MS,

  });

}


