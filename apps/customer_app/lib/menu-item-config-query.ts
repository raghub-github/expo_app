import { merchantService } from "@/services/merchant.service";
import type { QueryClient } from "@tanstack/react-query";
import type { MenuItem, MenuItemFullConfig } from "@/services/merchant.service";
import {
  getCachedMenuItemFullConfig,
  setCachedMenuItemFullConfig,
  clearCachedMenuItemFullConfig,
  menuItemConfigCacheOwner,
  MENU_ITEM_CONFIG_CACHE_TTL_MS,
} from "@/lib/menu-item-config-cache";
import { normalizeMenuItemFullConfig } from "@/lib/normalize-menu-item-full-config";
import {
  buildMenuItemFullConfigFallback,
  menuItemNeedsServerOptions,
  resolveFullConfigItemId,
} from "@/lib/menuItemFullConfigFallback";

export {
  getCachedMenuItemFullConfig,
  setCachedMenuItemFullConfig,
  clearCachedMenuItemFullConfig,
  buildMenuItemFullConfigFallback,
  menuItemNeedsServerOptions,
  resolveFullConfigItemId,
};

export function menuItemConfigQueryKey(storeId: string, itemId: string) {
  return ["menu-item-full-config", storeId, itemId] as const;
}

/** True when a fetched full-config belongs to the sheet's requested item key. */
export function fullConfigMatchesItemKey(
  config: MenuItemFullConfig,
  configItemKey: string
): boolean {
  const key = String(configItemKey ?? "").trim();
  if (!key) return false;
  if (resolveFullConfigItemId(config.item) === key) return true;
  if (String(config.item.id ?? "").trim() === key) return true;
  if (config.item.menuItemId != null && String(config.item.menuItemId) === key) return true;
  return false;
}

/** Flags on the menu row, or a warmed full-config cache entry with real options. */
export function menuItemNeedsCustomization(
  item: MenuItem,
  storeId?: string | null
): boolean {
  if (menuItemNeedsServerOptions(item)) return true;
  if (!storeId) return false;
  const configItemId = resolveFullConfigItemId(item);
  const cached = getCachedMenuItemFullConfig(storeId, configItemId);
  if (!cached) return false;
  try {
    const normalized = normalizeMenuItemFullConfig(cached);
    return (normalized.variants?.length ?? 0) > 0 || (normalized.customizations?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Push a memory-cache hit into React Query so the sheet can paint without waiting. */
export function seedMenuItemFullConfigQuery(
  queryClient: QueryClient,
  storeId: string,
  itemId: string
): MenuItemFullConfig | undefined {
  if (!storeId || !itemId) return undefined;
  const queryKey = menuItemConfigQueryKey(storeId, itemId);
  const existing = queryClient.getQueryData<MenuItemFullConfig>(queryKey);
  if (existing) return existing;
  const cached = getCachedMenuItemFullConfig(storeId, itemId);
  if (cached) {
    queryClient.setQueryData(queryKey, cached);
    return cached;
  }
  return undefined;
}

export async function prefetchMenuItemFullConfig(
  queryClient: QueryClient,
  storeId: string,
  itemId: string
): Promise<void> {
  if (!storeId || !itemId) return;
  const queryKey = menuItemConfigQueryKey(storeId, itemId);
  if (seedMenuItemFullConfigQuery(queryClient, storeId, itemId)) return;
  const existingState = queryClient.getQueryState(queryKey);
  if (existingState?.status === "pending" && existingState.fetchStatus === "fetching") return;
  await queryClient.prefetchQuery({
    queryKey,
    queryFn: async () => {
      const fetchedFor = menuItemConfigCacheOwner();
      const data = await merchantService.getMenuItemFullConfig(storeId, itemId);
      if (!data) throw new Error("Item config unavailable");
      setCachedMenuItemFullConfig(storeId, itemId, data, fetchedFor);
      return data;
    },
    staleTime: MENU_ITEM_CONFIG_CACHE_TTL_MS,
    retry: 0,
  });
}

/**
 * Parallel options warm-ups across the whole app. Four keeps the first options sheet
 * instant for the rows a customer sees first without competing with the menu
 * photos for a phone's bandwidth or flooding the server with one store's burst.
 */
export const MENU_CONFIG_PREFETCH_CONCURRENCY = 4;

/**
 * Customizable rows warmed as soon as a menu paints. Rows further down are warmed when
 * they scroll into view, so a cold menu open no longer costs one request per
 * customizable item in the whole catalogue.
 */
export const MENU_CONFIG_EAGER_PREFETCH_ROWS = 8;

/** Waiting warm-ups kept; the oldest (rows scrolled past) are dropped first. */
export const MENU_CONFIG_PREFETCH_QUEUE_MAX = 24;

export type MenuItemConfigWarmTarget = Pick<
  MenuItem,
  "id" | "menuItemId" | "hasVariants" | "hasAddons" | "hasCustomizations"
>;

type ConfigWarmJob = {
  queryClient: QueryClient;
  storeId: string;
  itemId: string;
  key: string;
};

const warmQueue: ConfigWarmJob[] = [];
let warmActive = 0;

function pumpWarmQueue(): void {
  while (warmActive < MENU_CONFIG_PREFETCH_CONCURRENCY && warmQueue.length > 0) {
    const job = warmQueue.shift()!;
    warmActive += 1;
    void prefetchMenuItemFullConfig(job.queryClient, job.storeId, job.itemId)
      .catch(() => {})
      .finally(() => {
        warmActive -= 1;
        pumpWarmQueue();
      });
  }
}

/**
 * Warm options for these rows through one shared queue: at most
 * MENU_CONFIG_PREFETCH_CONCURRENCY requests at a time across every caller. Rows without
 * options, and rows already warm (memory cache or React Query), are skipped. `front`
 * puts the rows ahead of anything still waiting (rows on screen now beat rows queued
 * earlier); a row already waiting moves instead of being queued twice.
 */
export function queueMenuItemFullConfigPrefetch(
  queryClient: QueryClient,
  storeId: string,
  items: readonly MenuItemConfigWarmTarget[],
  options?: { front?: boolean }
): void {
  if (!storeId || items.length === 0) return;
  const jobs: ConfigWarmJob[] = [];
  const keys = new Set<string>();
  for (const item of items) {
    if (!item || !menuItemNeedsServerOptions(item)) continue;
    const itemId = resolveFullConfigItemId(item);
    if (!itemId) continue;
    const key = `${storeId}\u0000${itemId}`;
    if (keys.has(key)) continue;
    keys.add(key);
    if (seedMenuItemFullConfigQuery(queryClient, storeId, itemId)) continue;
    jobs.push({ queryClient, storeId, itemId, key });
  }
  if (jobs.length === 0) return;
  for (let i = warmQueue.length - 1; i >= 0; i--) {
    if (keys.has(warmQueue[i]!.key)) warmQueue.splice(i, 1);
  }
  if (options?.front) warmQueue.unshift(...jobs);
  else warmQueue.push(...jobs);
  if (warmQueue.length > MENU_CONFIG_PREFETCH_QUEUE_MAX) {
    warmQueue.length = MENU_CONFIG_PREFETCH_QUEUE_MAX;
  }
  pumpWarmQueue();
}

/** Logout / account switch: drop warm-ups still waiting (requests already sent finish). */
export function clearMenuItemConfigWarmQueue(): void {
  warmQueue.length = 0;
}
