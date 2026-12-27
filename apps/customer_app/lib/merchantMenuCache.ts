import AsyncStorage from "@react-native-async-storage/async-storage";
import type { QueryClient } from "@tanstack/react-query";
import { STORAGE_KEYS } from "@/constants";
import {
  merchantService,
  type MerchantDetail,
} from "@/services/merchant.service";
import { prefetchMenuItemImagesForMenu } from "@/lib/prefetchMenuItemImages";
import { fastGetString, fastRemove, fastSetString, hydrateFastKvFromAsyncStorage } from "@/lib/fastKv";
import { getActiveCustomerScopeId } from "@/lib/customerScope";

/** Version-based SWR — no time-based expiry. */
export const MERCHANT_DETAIL_STALE_MS = Number.POSITIVE_INFINITY;
export const MERCHANT_DETAIL_GC_MS = 7 * 24 * 60 * 60 * 1000;

export const MERCHANT_DETAIL_QUERY_KEY = (merchantId: string) =>
  ["merchant", merchantId] as const;

type CachedMerchantMenuEntry = {
  detail: MerchantDetail;
  cachedAt: number;
  /**
   * Customer the menu was fetched for ("" = signed out). A signed-in menu
   * carries that customer's own prices (flash sales they already used) and
   * ratings, so it is only handed back to the same owner.
   */
  owner?: string;
};

type MerchantMenuCacheBlob = Record<string, CachedMerchantMenuEntry>;

const MAX_CACHED_STORES = 15;
const memoryByStoreId = new Map<string, CachedMerchantMenuEntry>();

function currentOwner(): string {
  return getActiveCustomerScopeId() ?? "";
}

/**
 * Owner to capture before a menu request and pass to writeCachedMerchantMenu:
 * a response that arrives after logout or an account switch is not cached.
 */
export function menuCacheOwner(): string {
  return currentOwner();
}

/** Entries without an owner come from builds before stamping: not attributable, not used. */
function usable(entry: CachedMerchantMenuEntry | undefined): entry is CachedMerchantMenuEntry {
  return !!entry?.detail && typeof entry.owner === "string" && entry.owner === currentOwner();
}

function parseBlob(raw: string | null | undefined): MerchantMenuCacheBlob {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as MerchantMenuCacheBlob;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Sync hydrate from MMKV (or memory) so first store open has zero wait. */
function hydrateMemoryFromFastKvSync(): void {
  const blob = parseBlob(fastGetString(STORAGE_KEYS.MERCHANT_MENU_CACHE));
  for (const [storeId, entry] of Object.entries(blob)) {
    if (!usable(entry) || usable(memoryByStoreId.get(storeId))) continue;
    memoryByStoreId.set(storeId, entry);
  }
}

hydrateMemoryFromFastKvSync();

/** The in-memory entry, only when it belongs to the current customer (or signed-out session). */
function ownedMemory(merchantId: string): CachedMerchantMenuEntry | undefined {
  const entry = memoryByStoreId.get(merchantId);
  return usable(entry) ? entry : undefined;
}

export function hasMemoryMerchantMenu(merchantId: string): boolean {
  return (ownedMemory(merchantId)?.detail?.menu?.length ?? 0) > 0;
}

export function readSyncMerchantMenu(merchantId: string): MerchantDetail | undefined {
  if (!ownedMemory(merchantId)) {
    hydrateMemoryFromFastKvSync();
  }
  return ownedMemory(merchantId)?.detail;
}

export function getMerchantMenuCachedAt(merchantId: string): number | undefined {
  return ownedMemory(merchantId)?.cachedAt;
}

async function readPersistedBlob(): Promise<MerchantMenuCacheBlob> {
  const fromFast = parseBlob(fastGetString(STORAGE_KEYS.MERCHANT_MENU_CACHE));
  if (Object.keys(fromFast).length > 0) return fromFast;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEYS.MERCHANT_MENU_CACHE);
    return parseBlob(raw);
  } catch {
    return {};
  }
}

async function writePersistedBlob(blob: MerchantMenuCacheBlob): Promise<void> {
  const raw = JSON.stringify(blob);
  try {
    fastSetString(STORAGE_KEYS.MERCHANT_MENU_CACHE, raw);
  } catch {
    try {
      await AsyncStorage.setItem(STORAGE_KEYS.MERCHANT_MENU_CACHE, raw);
    } catch {
      // Non-blocking — in-memory + React Query still work.
    }
  }
}

function trimBlobToMaxStores(blob: MerchantMenuCacheBlob): MerchantMenuCacheBlob {
  const entries = Object.entries(blob).sort((a, b) => b[1].cachedAt - a[1].cachedAt);
  if (entries.length <= MAX_CACHED_STORES) return blob;
  return Object.fromEntries(entries.slice(0, MAX_CACHED_STORES));
}

function rememberInMemory(merchantId: string, detail: MerchantDetail): void {
  memoryByStoreId.set(merchantId, { detail, cachedAt: Date.now(), owner: currentOwner() });
}

/** Warm in-memory store menus from disk at app launch (disk only when memory empty). */
export async function hydrateMerchantMenuMemoryFromStorage(): Promise<void> {
  await hydrateFastKvFromAsyncStorage([STORAGE_KEYS.MERCHANT_MENU_CACHE]);
  hydrateMemoryFromFastKvSync();
  const blob = await readPersistedBlob();
  for (const [storeId, entry] of Object.entries(blob)) {
    if (!usable(entry) || usable(memoryByStoreId.get(storeId))) continue;
    memoryByStoreId.set(storeId, entry);
    if (entry.detail.menu?.length) {
      void prefetchMenuItemImagesForMenu(entry.detail.menu);
    }
  }
}

void hydrateMerchantMenuMemoryFromStorage();

export async function writeCachedMerchantMenu(
  merchantId: string,
  detail: MerchantDetail,
  fetchedFor?: string
): Promise<void> {
  const owner = currentOwner();
  if (fetchedFor !== undefined && fetchedFor !== owner) return;
  rememberInMemory(merchantId, detail);

  const blob = await readPersistedBlob();
  // Another customer's menus are not kept next to this one's.
  for (const [storeId, entry] of Object.entries(blob)) {
    if (entry?.owner !== owner) delete blob[storeId];
  }
  blob[merchantId] = { detail, cachedAt: Date.now(), owner };
  await writePersistedBlob(trimBlobToMaxStores(blob));
}

/** Logout / account switch (clearCustomerScopedState): drop every cached menu. */
export async function clearCachedMerchantMenus(): Promise<void> {
  memoryByStoreId.clear();
  try {
    fastRemove(STORAGE_KEYS.MERCHANT_MENU_CACHE);
  } catch {
    /* non-blocking */
  }
  try {
    await AsyncStorage.removeItem(STORAGE_KEYS.MERCHANT_MENU_CACHE);
  } catch {
    /* non-blocking */
  }
}

export async function updateCachedMerchantMenu(
  merchantId: string,
  detail: MerchantDetail,
  fetchedFor?: string
): Promise<void> {
  await writeCachedMerchantMenu(merchantId, detail, fetchedFor);
}

export function seedMerchantMenuQueryIfCached(
  queryClient: QueryClient,
  merchantId: string
): boolean {
  const queryKey = MERCHANT_DETAIL_QUERY_KEY(merchantId);
  const existing = queryClient.getQueryData<MerchantDetail>(queryKey);
  if (existing?.menu?.length) return true;

  const cached = readSyncMerchantMenu(merchantId);
  if (!cached?.menu?.length) return false;

  queryClient.setQueryData(queryKey, cached);
  void prefetchMenuItemImagesForMenu(cached.menu);
  return true;
}

/** Disk fallback — only when memory miss. */
export async function hydrateMerchantMenuQuery(
  queryClient: QueryClient,
  merchantId: string
): Promise<MerchantDetail | undefined> {
  if (seedMerchantMenuQueryIfCached(queryClient, merchantId)) {
    return queryClient.getQueryData<MerchantDetail>(MERCHANT_DETAIL_QUERY_KEY(merchantId));
  }

  if (ownedMemory(merchantId)) {
    return readSyncMerchantMenu(merchantId);
  }

  await hydrateMerchantMenuMemoryFromStorage();
  if (seedMerchantMenuQueryIfCached(queryClient, merchantId)) {
    return queryClient.getQueryData<MerchantDetail>(MERCHANT_DETAIL_QUERY_KEY(merchantId));
  }

  const blob = await readPersistedBlob();
  const entry = blob[merchantId];
  if (!usable(entry)) return undefined;

  memoryByStoreId.set(merchantId, entry);
  queryClient.setQueryData(MERCHANT_DETAIL_QUERY_KEY(merchantId), entry.detail);
  if (entry.detail.menu?.length) {
    void prefetchMenuItemImagesForMenu(entry.detail.menu);
  }
  return entry.detail;
}

export async function fetchMerchantByIdWithCache(
  merchantId: string,
  searchInMenu?: string
): Promise<MerchantDetail> {
  const fetchedFor = currentOwner();
  const detail = await merchantService.getMerchantById(merchantId, searchInMenu);
  if (!detail) {
    const cached = readSyncMerchantMenu(merchantId);
    if (cached) return cached;
    throw new Error("Merchant menu unavailable");
  }
  if (!searchInMenu?.trim() && fetchedFor === currentOwner()) {
    // Memory + React Query must resolve immediately — never await disk I/O before
    // returning (that kept menu_loading skeletons up after the network already answered).
    rememberInMemory(merchantId, detail);
    void writeCachedMerchantMenu(merchantId, detail, fetchedFor);
    void prefetchMenuItemImagesForMenu(detail.menu ?? []);
  }
  return detail;
}
