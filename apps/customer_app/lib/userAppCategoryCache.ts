import AsyncStorage from "@react-native-async-storage/async-storage";
import { Image } from "expo-image";
import type { QueryClient } from "@tanstack/react-query";
import { STORAGE_KEYS } from "@/constants";
import {
  fetchUserAppCategories,
  type UserAppCategoryItem,
  type UserAppCategoriesResponse,
} from "@/services/userAppCategory.service";
import { categoryImageDisplayUrl } from "@/lib/categoryImageUrl";
import { markHeroMediaSessionReady } from "@/lib/prefetchGridFirstHeroMedia";
import { rememberCategoryImageLastGood } from "@/lib/categoryImageLastGood";
import { warmLocalCategoryImages } from "@/lib/categoryImageFileCache";
import { fastGetString, fastSetString, hydrateFastKvFromAsyncStorage } from "@/lib/fastKv";

export const USER_APP_CATEGORIES_QUERY_ROOT = "userAppCategories";

/** Categories are fixed — keep API + image cache warm for a long time. */
export const USER_APP_CATEGORIES_STALE_MS = 24 * 60 * 60 * 1000;
export const USER_APP_CATEGORIES_GC_MS = 7 * 24 * 60 * 60 * 1000;

export const USER_APP_CATEGORIES_QUERY_OPTIONS = {
  staleTime: USER_APP_CATEGORIES_STALE_MS,
  gcTime: USER_APP_CATEGORIES_GC_MS,
  retry: 1,
} as const;

type CachedUserAppCategoriesEntry = {
  response: UserAppCategoriesResponse;
  cachedAt: number;
};

type UserAppCategoriesCacheBlob = Record<string, CachedUserAppCategoriesEntry>;

const memoryByStoreType = new Map<string, CachedUserAppCategoriesEntry>();
/** URIs that successfully landed in expo-image memory/disk cache. */
const prefetchedImageUris = new Set<string>();
/** In-flight prefetch promises so callers can await without double-fetch. */
const prefetchInFlight = new Map<string, Promise<boolean>>();

const PREFETCH_CONCURRENCY = 16;
/** Warm every visible chip (All + under-price + full rail) before paint when possible. */
export const VISIBLE_CATEGORY_IMAGE_PREFETCH_COUNT = 24;

async function prefetchOneUri(uri: string): Promise<boolean> {
  if (prefetchedImageUris.has(uri)) return true;
  const existing = prefetchInFlight.get(uri);
  if (existing) return existing;

  const task = Image.prefetch(uri, { cachePolicy: "memory-disk" })
    .then(() => {
      prefetchedImageUris.add(uri);
      markHeroMediaSessionReady(uri);
      prefetchInFlight.delete(uri);
      return true;
    })
    .catch(() => {
      prefetchInFlight.delete(uri);
      return false;
    });
  prefetchInFlight.set(uri, task);
  return task;
}

function collectCategoryImageUris(
  categories: UserAppCategoryItem[],
  allTabImageUrl?: string | null,
  limit?: number
): string[] {
  const uris: string[] = [];
  const push = (raw: string | null | undefined) => {
    // The same display-sized URL the rails paint, so the prefetch is a cache hit.
    const uri = categoryImageDisplayUrl(raw);
    if (!uri || uris.includes(uri)) return;
    uris.push(uri);
  };
  push(allTabImageUrl);
  for (const cat of categories) {
    push(cat.imageUrl);
    if (limit != null && uris.length >= limit) break;
  }
  return uris;
}

async function prefetchUrisWithConcurrency(uris: string[]): Promise<void> {
  const pending = uris.filter((u) => !prefetchedImageUris.has(u));
  if (pending.length === 0) return;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(PREFETCH_CONCURRENCY, pending.length) }, async () => {
    while (cursor < pending.length) {
      const i = cursor++;
      await prefetchOneUri(pending[i]!);
    }
  });
  await Promise.all(workers);
}

export function userAppCategoriesQueryKey(storeType: string) {
  return [USER_APP_CATEGORIES_QUERY_ROOT, storeType] as const;
}

export function readSyncUserAppCategories(storeType: string): UserAppCategoriesResponse | undefined {
  const response = memoryByStoreType.get(storeType)?.response;
  return response?.items?.length ? response : response?.allTab?.imageUrl ? response : undefined;
}

export function getUserAppCategoriesCachedAt(storeType: string): number | undefined {
  return memoryByStoreType.get(storeType)?.cachedAt;
}

/** Normalize FOOD / GROCERY so rails never share last-good / file cache slots. */
export function normalizeUserAppStoreType(storeType?: string | null): "FOOD" | "GROCERY" {
  return String(storeType ?? "FOOD").trim().toUpperCase() === "GROCERY" ? "GROCERY" : "FOOD";
}

/**
 * Stable chip cache key — always store-type scoped so grocery All / cakes never
 * collide with food rail artwork (shared keys left grocery chips blank).
 */
export function categoryTabImageCacheKey(
  storeType: string | null | undefined,
  id: "all" | "under-price" | string | number
): string {
  const st = normalizeUserAppStoreType(storeType);
  if (id === "all") return `tab-category-all:${st}`;
  if (id === "under-price") return `tab-category-under-price:${st}`;
  return `tab-category-${id}:${st}`;
}

/** Every rail that paints the same CMS artwork must share these cache keys. */
function categoryImageAliasKeys(storeType: string, itemId: number | string): string[] {
  const st = normalizeUserAppStoreType(storeType);
  const id = String(itemId);
  return [
    categoryTabImageCacheKey(st, id),
    `category-${id}:${st}`,
    `classic-category-${id}:${st}`,
    `grid-category-${id}:${st}`,
    `discovery-cat-${id}:${st}`,
  ];
}

function rememberCategoryImagesFromResponse(
  storeType: string,
  response: UserAppCategoriesResponse
): void {
  const st = normalizeUserAppStoreType(storeType);
  const fileEntries: Array<{ cacheKey: string; imageUrl: string | null | undefined }> = [];
  const allTabUrl = categoryImageDisplayUrl(response.allTab?.imageUrl);
  if (allTabUrl) {
    const allKeys = [
      categoryTabImageCacheKey(st, "all"),
      `classic-category-all:${st}`,
      `browse-category-all:${st}`,
    ];
    for (const cacheKey of allKeys) {
      rememberCategoryImageLastGood(cacheKey, allTabUrl);
      fileEntries.push({ cacheKey, imageUrl: allTabUrl });
    }
  }
  for (const item of response.items ?? []) {
    const itemUrl = categoryImageDisplayUrl(item.imageUrl);
    if (itemUrl) {
      for (const cacheKey of categoryImageAliasKeys(st, item.id)) {
        rememberCategoryImageLastGood(cacheKey, itemUrl);
        fileEntries.push({ cacheKey, imageUrl: itemUrl });
      }
    }
  }
  warmLocalCategoryImages(fileEntries);
}

function applyCachedEntry(storeType: string, entry: CachedUserAppCategoriesEntry): void {
  memoryByStoreType.set(storeType, entry);
  rememberCategoryImagesFromResponse(storeType, entry.response);
  // Fire-and-forget decode into expo-image disk/memory — do not await on first paint.
  void prefetchUserAppCategoryImagesAwait(
    entry.response.items,
    entry.response.allTab?.imageUrl,
    { visibleFirst: VISIBLE_CATEGORY_IMAGE_PREFETCH_COUNT }
  );
}

function parseCategoriesBlob(raw: string | null | undefined): UserAppCategoriesCacheBlob {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as UserAppCategoriesCacheBlob;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Sync seed from MMKV so home can paint chips before AsyncStorage resolves. */
function seedCategoriesFromFastKv(): void {
  const blob = parseCategoriesBlob(fastGetString(STORAGE_KEYS.USER_APP_CATEGORIES_CACHE));
  for (const [storeType, entry] of Object.entries(blob)) {
    if (entry?.response?.items?.length || entry?.response?.allTab) {
      applyCachedEntry(storeType, entry);
    }
  }
}

seedCategoriesFromFastKv();

async function readPersistedBlob(): Promise<UserAppCategoriesCacheBlob> {
  const fromFast = parseCategoriesBlob(fastGetString(STORAGE_KEYS.USER_APP_CATEGORIES_CACHE));
  if (Object.keys(fromFast).length > 0) return fromFast;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.USER_APP_CATEGORIES_CACHE);
    if (!raw) return {};
    const parsed = parseCategoriesBlob(raw);
    if (Object.keys(parsed).length > 0) {
      try {
        fastSetString(STORAGE_KEYS.USER_APP_CATEGORIES_CACHE, raw);
      } catch {
        /* ignore */
      }
    }
    return parsed;
  } catch {
    return {};
  }
}

async function writePersistedBlob(blob: UserAppCategoriesCacheBlob): Promise<void> {
  const raw = JSON.stringify(blob);
  try {
    fastSetString(STORAGE_KEYS.USER_APP_CATEGORIES_CACHE, raw);
  } catch {
    try {
      await AsyncStorage.setItem(STORAGE_KEYS.USER_APP_CATEGORIES_CACHE, raw);
    } catch {
      // Non-blocking — in-memory + React Query still work.
    }
  }
}

/** Warm in-memory cache from disk as early as possible (before first home paint). */
export async function hydrateUserAppCategoriesMemoryFromStorage(): Promise<void> {
  await hydrateFastKvFromAsyncStorage([STORAGE_KEYS.USER_APP_CATEGORIES_CACHE]);
  seedCategoriesFromFastKv();
  if (memoryByStoreType.size > 0) return;

  const blob = await readPersistedBlob();
  for (const [storeType, entry] of Object.entries(blob)) {
    if (entry?.response?.items?.length || entry?.response?.allTab) {
      applyCachedEntry(storeType, entry);
    }
  }
}

void hydrateUserAppCategoriesMemoryFromStorage();

export async function writeCachedUserAppCategories(
  storeType: string,
  response: UserAppCategoriesResponse
): Promise<void> {
  // Preserve All-tab artwork when a refresh briefly omits imageUrl.
  const prev = memoryByStoreType.get(storeType)?.response;
  const mergedAllTab = {
    label: response.allTab?.label?.trim() || prev?.allTab?.label || "All",
    imageUrl:
      response.allTab?.imageUrl?.trim() ||
      prev?.allTab?.imageUrl?.trim() ||
      null,
  };
  const mergedItems = response.items.map((item) => {
    const prior = prev?.items?.find((p) => p.id === item.id);
    return {
      ...item,
      imageUrl: item.imageUrl?.trim() || prior?.imageUrl?.trim() || null,
    };
  });
  const merged: UserAppCategoriesResponse = {
    ...response,
    allTab: mergedAllTab,
    items: mergedItems,
  };

  rememberCategoryImagesFromResponse(storeType, merged);

  const entry: CachedUserAppCategoriesEntry = { response: merged, cachedAt: Date.now() };
  memoryByStoreType.set(storeType, entry);
  // Do not persist an empty rail — Super Admin may add GROCERY/FOOD tiles next,
  // and a 24h disk cache of [] would hide them.
  if (!merged.items.length) return;
  const blob = await readPersistedBlob();
  blob[storeType] = entry;
  await writePersistedBlob(blob);
}

export function seedUserAppCategoriesQueryIfCached(
  queryClient: QueryClient,
  storeType: string
): boolean {
  const queryKey = userAppCategoriesQueryKey(storeType);
  if (queryClient.getQueryData<UserAppCategoriesResponse>(queryKey)?.items?.length) return true;

  const cached = readSyncUserAppCategories(storeType);
  if (!cached) return false;

  queryClient.setQueryData(queryKey, cached);
  void prefetchUserAppCategoryImagesAwait(cached.items, cached.allTab?.imageUrl);
  return true;
}

export async function hydrateUserAppCategoriesQuery(
  queryClient: QueryClient,
  storeType: string
): Promise<UserAppCategoriesResponse | undefined> {
  if (seedUserAppCategoriesQueryIfCached(queryClient, storeType)) {
    return queryClient.getQueryData<UserAppCategoriesResponse>(userAppCategoriesQueryKey(storeType));
  }

  await hydrateUserAppCategoriesMemoryFromStorage();
  if (seedUserAppCategoriesQueryIfCached(queryClient, storeType)) {
    return queryClient.getQueryData<UserAppCategoriesResponse>(userAppCategoriesQueryKey(storeType));
  }

  const blob = await readPersistedBlob();
  const entry = blob[storeType];
  if (!entry?.response) return undefined;

  applyCachedEntry(storeType, entry);
  queryClient.setQueryData(userAppCategoriesQueryKey(storeType), entry.response);
  return entry.response;
}

export async function fetchUserAppCategoriesWithCache(
  storeType: string
): Promise<UserAppCategoriesResponse> {
  const response = await fetchUserAppCategories({ storeType });
  await writeCachedUserAppCategories(storeType, response);
  await prefetchUserAppCategoryImagesAwait(response.items, response.allTab?.imageUrl, {
    visibleFirst: VISIBLE_CATEGORY_IMAGE_PREFETCH_COUNT,
  });
  return response;
}

export async function prefetchUserAppCategories(
  queryClient: QueryClient,
  storeType: string
): Promise<void> {
  await hydrateUserAppCategoriesQuery(queryClient, storeType);
  await queryClient.prefetchQuery({
    queryKey: userAppCategoriesQueryKey(storeType),
    queryFn: () => fetchUserAppCategoriesWithCache(storeType),
    ...USER_APP_CATEGORIES_QUERY_OPTIONS,
  });
}

export function prefetchUserAppCategoryImages(
  categories: UserAppCategoryItem[],
  allTabImageUrl?: string | null
) {
  const uris = collectCategoryImageUris(categories, allTabImageUrl);
  void prefetchUrisWithConcurrency(uris);
}

/** Warm every chip image at once — do not wait for the first row before the rest. */
export async function prefetchUserAppCategoryImagesAwait(
  categories: UserAppCategoryItem[],
  allTabImageUrl?: string | null,
  _options?: { visibleFirst?: number }
): Promise<void> {
  await prefetchUrisWithConcurrency(collectCategoryImageUris(categories, allTabImageUrl));
}
