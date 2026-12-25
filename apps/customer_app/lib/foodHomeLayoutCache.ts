/**
 * Cache-first food-home layout (classic / grid_first / discovery).
 * fastKv (MMKV) for sync frame-0 paint; AsyncStorage migrate for Expo Go.
 */

import type { QueryClient } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { STORAGE_KEYS } from "@/constants";
import type { FoodHomeLayoutKey } from "@/lib/foodHomeLayout";
import {
  DEFAULT_GRID_FIRST_SUBSCRIPTION_ROW,
  DEFAULT_GRID_FIRST_UNDER_250,
  parseDiscoveryCtaConfig,
  parseGridFirstSubscriptionRowBgColor,
  parseGridFirstSubscriptionRowEnabled,
  parseGridFirstUnder250Enabled,
  parseGridFirstUnder250ImageUrl,
  parseGridFirstUnder250MaxPrice,
  parseGridFirstUnder250Title,
} from "@/lib/foodHomeLayout";
import { extractCustomerGeoHints, geoLayoutKeyCoords } from "@/lib/customer-geo-hints";
import { layoutHintsForCurrentPin } from "@/lib/layoutHintsForCurrentPin";
import {
  getFoodHomeLayout,
  type FoodHomeLayoutResult,
} from "@/services/foodHomeLayout.service";
import { prefetchGridFirstHeroMedia } from "@/lib/prefetchGridFirstHeroMedia";
import { prefetchMealsUnder250HeroMedia } from "@/lib/prefetchMealsUnder250HeroMedia";
import { fastGetString, fastSetString, hydrateFastKvFromAsyncStorage } from "@/lib/fastKv";
import type { ReverseGeocodeResult } from "@/services/location.service";

/** Admin layout tiles change rarely — avoid refetching on every home tab focus. */
export const FOOD_HOME_LAYOUT_STALE_MS = 10 * 60 * 1000;
export const FOOD_HOME_LAYOUT_GC_MS = 30 * 60 * 1000;

type GeoHints = ReturnType<typeof extractCustomerGeoHints>;

type CachedFoodHomeLayoutEntry = FoodHomeLayoutResult & { cachedAt: number };

type FoodHomeLayoutCacheBlob = Record<string, CachedFoodHomeLayoutEntry>;

const prefetchInFlight = new Map<string, Promise<void>>();

const memoryByKey = new Map<string, CachedFoodHomeLayoutEntry>();

function normalizeStateKey(state: string): string {
  return state.trim().toLowerCase();
}

function coordsCacheKey(hints: GeoHints): string | null {
  if (hints.lat == null || hints.lng == null) return null;
  if (!Number.isFinite(hints.lat) || !Number.isFinite(hints.lng)) return null;
  // ~1 km bucket so the layout can paint from cache before the address arrives.
  return `coords:${hints.lat.toFixed(2)},${hints.lng.toFixed(2)}`;
}

function cacheKeysForHints(hints: GeoHints, result?: FoodHomeLayoutResult): string[] {
  const keys: string[] = [];
  const state = hints.state?.trim() || result?.stateName?.trim();
  if (state) keys.push(`state:${normalizeStateKey(state)}`);
  if (hints.pincode) keys.push(`pincode:${hints.pincode.trim()}`);
  if (result?.stateId) keys.push(`stateId:${result.stateId}`);
  const coordsKey = coordsCacheKey(hints);
  if (coordsKey) keys.push(coordsKey);
  return keys;
}

function parseBlob(raw: string | null | undefined): FoodHomeLayoutCacheBlob {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as FoodHomeLayoutCacheBlob;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function hydrateMemoryFromFastKvSync(): void {
  const blob = parseBlob(fastGetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE));
  for (const [key, entry] of Object.entries(blob)) {
    if (!entry?.layoutKey || memoryByKey.has(key)) continue;
    memoryByKey.set(key, entry);
  }
}

hydrateMemoryFromFastKvSync();

function readMemoryEntry(hints: GeoHints): CachedFoodHomeLayoutEntry | undefined {
  if (memoryByKey.size === 0) hydrateMemoryFromFastKvSync();
  // Prefer the place keys. Coords bucket is the instant fallback before geocode.
  const keys = cacheKeysForHints(hints);
  const placeKeys = keys.filter((key) => !key.startsWith("coords:"));
  const coordsKeys = keys.filter((key) => key.startsWith("coords:"));
  for (const key of [...placeKeys, ...coordsKeys]) {
    const hit = memoryByKey.get(key);
    if (hit) return hit;
  }
  return undefined;
}

function normalizeCachedFoodHomeLayout(entry: CachedFoodHomeLayoutEntry): FoodHomeLayoutResult {
  return {
    layoutKey: entry.layoutKey,
    stateId: entry.stateId,
    stateName: entry.stateName,
    gridFirstHeroMedia: entry.gridFirstHeroMedia ?? [],
    gridFirstSubscriptionRowEnabled: parseGridFirstSubscriptionRowEnabled(
      entry.gridFirstSubscriptionRowEnabled
    ),
    gridFirstSubscriptionRowText:
      entry.gridFirstSubscriptionRowText ?? DEFAULT_GRID_FIRST_SUBSCRIPTION_ROW.text,
    gridFirstSubscriptionRowBgColor: parseGridFirstSubscriptionRowBgColor(
      entry.gridFirstSubscriptionRowBgColor
    ),
    gridFirstUnder250Enabled: parseGridFirstUnder250Enabled(entry.gridFirstUnder250Enabled),
    gridFirstUnder250MaxPrice: parseGridFirstUnder250MaxPrice(entry.gridFirstUnder250MaxPrice),
    gridFirstUnder250Title: parseGridFirstUnder250Title(
      entry.gridFirstUnder250Title,
      DEFAULT_GRID_FIRST_UNDER_250.title
    ),
    gridFirstUnder250FilterLabel: parseGridFirstUnder250Title(
      entry.gridFirstUnder250FilterLabel,
      DEFAULT_GRID_FIRST_UNDER_250.filterLabel
    ),
    gridFirstUnder250TabImageUrl: parseGridFirstUnder250ImageUrl(entry.gridFirstUnder250TabImageUrl),
    gridFirstUnder250HeroImageUrl: parseGridFirstUnder250ImageUrl(entry.gridFirstUnder250HeroImageUrl),
    classicUnder250Enabled: parseGridFirstUnder250Enabled(
      entry.classicUnder250Enabled ?? entry.gridFirstUnder250Enabled
    ),
    classicUnder250MaxPrice: parseGridFirstUnder250MaxPrice(
      entry.classicUnder250MaxPrice ?? entry.gridFirstUnder250MaxPrice
    ),
    classicUnder250Title: parseGridFirstUnder250Title(
      entry.classicUnder250Title ?? entry.gridFirstUnder250Title,
      DEFAULT_GRID_FIRST_UNDER_250.title
    ),
    classicUnder250FilterLabel: parseGridFirstUnder250Title(
      entry.classicUnder250FilterLabel ?? entry.gridFirstUnder250FilterLabel,
      DEFAULT_GRID_FIRST_UNDER_250.filterLabel
    ),
    classicUnder250TabImageUrl: parseGridFirstUnder250ImageUrl(
      entry.classicUnder250TabImageUrl ?? entry.gridFirstUnder250TabImageUrl
    ),
    classicUnder250HeroImageUrl: parseGridFirstUnder250ImageUrl(
      entry.classicUnder250HeroImageUrl ?? entry.gridFirstUnder250HeroImageUrl
    ),
    discoveryDealsAtMaxPrice: parseDiscoveryCtaConfig(entry).dealsAtMaxPrice,
    discoveryDealsAtImageUrl: parseDiscoveryCtaConfig(entry).dealsAtImageUrl,
    discoveryDealsAtHeroImageUrl: parseDiscoveryCtaConfig(entry).dealsAtHeroImageUrl,
    discoveryCrazyDealsImageUrl: parseDiscoveryCtaConfig(entry).crazyDealsImageUrl,
    discoveryFreePackagingImageUrl: parseDiscoveryCtaConfig(entry).freePackagingImageUrl,
    discoveryDealsAtLabel: parseDiscoveryCtaConfig(entry).dealsAtLabel,
    discoveryCrazyDealsLabel: parseDiscoveryCtaConfig(entry).crazyDealsLabel,
    discoveryFreePackagingLabel: parseDiscoveryCtaConfig(entry).freePackagingLabel,
    discoveryCtaTiles: parseDiscoveryCtaConfig(entry).tiles,
  };
}

/** Sync frame-0 layout — MMKV/memory, no await. */
export function readSyncFoodHomeLayout(hints: GeoHints): FoodHomeLayoutResult | undefined {
  const hit = readMemoryEntry(hints);
  if (!hit?.layoutKey) return undefined;
  return normalizeCachedFoodHomeLayout(hit);
}

export function buildFoodHomeLayoutQueryKey(hints: GeoHints) {
  const { lat, lng } = geoLayoutKeyCoords(hints);
  return ["food-home-layout", hints.pincode, hints.state, lat, lng] as const;
}

export async function readCachedFoodHomeLayout(
  hints: GeoHints
): Promise<FoodHomeLayoutResult | undefined> {
  const sync = readSyncFoodHomeLayout(hints);
  if (sync) return sync;

  await hydrateFastKvFromAsyncStorage([STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE]);
  if (!fastGetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE)) {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE);
      if (raw) fastSetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE, raw);
    } catch {
      /* ignore */
    }
  }
  hydrateMemoryFromFastKvSync();
  return readSyncFoodHomeLayout(hints);
}

/** Warm layout + hero media from disk before first home paint. */
export async function hydrateFoodHomeLayoutMemoryFromStorage(): Promise<void> {
  await hydrateFastKvFromAsyncStorage([STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE]);
  if (!fastGetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE)) {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE);
      if (raw) fastSetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE, raw);
    } catch {
      /* ignore */
    }
  }
  hydrateMemoryFromFastKvSync();
  for (const entry of memoryByKey.values()) {
    if (!entry?.layoutKey) continue;
    prefetchGridFirstHeroMedia(entry.gridFirstHeroMedia);
    prefetchMealsUnder250HeroMedia(entry);
  }
}

void hydrateFoodHomeLayoutMemoryFromStorage();

export async function writeCachedFoodHomeLayout(
  hints: GeoHints,
  result: FoodHomeLayoutResult
): Promise<void> {
  const entry: CachedFoodHomeLayoutEntry = { ...result, cachedAt: Date.now() };
  const keys = cacheKeysForHints(hints, result);
  for (const key of keys) {
    memoryByKey.set(key, entry);
  }

  const blob = parseBlob(fastGetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE));
  for (const key of keys) {
    blob[key] = entry;
  }
  try {
    fastSetString(STORAGE_KEYS.FOOD_HOME_LAYOUT_CACHE, JSON.stringify(blob));
  } catch {
    // Non-blocking — in-memory + React Query still work.
  }
}

export async function fetchFoodHomeLayoutWithCache(
  hints: GeoHints
): Promise<FoodHomeLayoutResult> {
  const result = await getFoodHomeLayout({
    ...(hints.pincode ? { pincode: hints.pincode } : {}),
    ...(hints.state ? { state: hints.state } : {}),
    ...(hints.lat != null && hints.lng != null ? { lat: hints.lat, lng: hints.lng } : {}),
  });
  prefetchGridFirstHeroMedia(result.gridFirstHeroMedia);
  prefetchMealsUnder250HeroMedia(result);
  await writeCachedFoodHomeLayout(hints, result);
  return result;
}

export async function hydrateFoodHomeLayoutForHints(
  queryClient: QueryClient,
  hints: GeoHints
): Promise<FoodHomeLayoutResult | undefined> {
  const queryKey = buildFoodHomeLayoutQueryKey(hints);
  const existing = queryClient.getQueryData<FoodHomeLayoutResult>(queryKey);
  if (existing?.layoutKey) return existing;

  const cached = readSyncFoodHomeLayout(hints) ?? (await readCachedFoodHomeLayout(hints));
  if (cached?.layoutKey) {
    prefetchGridFirstHeroMedia(cached.gridFirstHeroMedia);
    prefetchMealsUnder250HeroMedia(cached);
    queryClient.setQueryData(queryKey, cached);
  }
  return cached;
}

export async function prefetchFoodHomeLayout(
  queryClient: QueryClient,
  address: ReverseGeocodeResult | null | undefined,
  coords?: { latitude: number; longitude: number } | null
): Promise<void> {
  const hints = layoutHintsForCurrentPin(address, coords);
  const canQuery = !!(hints.pincode || hints.state || (hints.lat != null && hints.lng != null));
  if (!canQuery) return;

  const queryKey = buildFoodHomeLayoutQueryKey(hints);
  const key = JSON.stringify(queryKey);
  const existing = queryClient.getQueryData<FoodHomeLayoutResult>(queryKey);
  const queryState = queryClient.getQueryState(queryKey);
  const isFresh =
    existing?.layoutKey &&
    queryState?.dataUpdatedAt != null &&
    Date.now() - queryState.dataUpdatedAt < FOOD_HOME_LAYOUT_STALE_MS;
  if (isFresh) return;

  const inflight = prefetchInFlight.get(key);
  if (inflight) {
    await inflight;
    return;
  }

  const run = (async () => {
    await hydrateFoodHomeLayoutForHints(queryClient, hints);
    await queryClient.prefetchQuery({
      queryKey,
      queryFn: () => fetchFoodHomeLayoutWithCache(hints),
      staleTime: FOOD_HOME_LAYOUT_STALE_MS,
      gcTime: FOOD_HOME_LAYOUT_GC_MS,
      retry: 1,
    });
  })();

  prefetchInFlight.set(key, run);
  try {
    await run;
  } finally {
    prefetchInFlight.delete(key);
  }
}

export function peekCachedFoodHomeLayoutKey(): FoodHomeLayoutKey | null {
  if (memoryByKey.size === 0) hydrateMemoryFromFastKvSync();
  let best: CachedFoodHomeLayoutEntry | undefined;
  for (const entry of memoryByKey.values()) {
    if (!entry?.layoutKey) continue;
    if (!best || (entry.cachedAt ?? 0) > (best.cachedAt ?? 0)) best = entry;
  }
  return best?.layoutKey ?? null;
}

export function getSyncFoodHomeLayoutFromQueryClient(
  queryClient: QueryClient,
  hints: GeoHints
): FoodHomeLayoutResult | undefined {
  const fromQuery = queryClient.getQueryData<FoodHomeLayoutResult>(buildFoodHomeLayoutQueryKey(hints));
  if (fromQuery?.layoutKey) return fromQuery;
  return readSyncFoodHomeLayout(hints);
}

export type { FoodHomeLayoutKey };
