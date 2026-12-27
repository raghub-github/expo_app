import type { MenuItemFullConfig } from "@/services/merchant.service";
import { getActiveCustomerScopeId } from "@/lib/customerScope";

const CACHE_TTL_MS = 15 * 60 * 1000;
/**
 * `owner` is the customer the config was fetched for ("" = signed out): full-config
 * carries that customer's own prices (flash sales already used), so an entry is only
 * handed back to the same owner (same rule as merchantMenuCache).
 */
const memoryCache = new Map<string, { data: MenuItemFullConfig; at: number; owner: string }>();

function currentOwner(): string {
  return getActiveCustomerScopeId() ?? "";
}

/**
 * Owner to capture before a full-config request and pass to setCachedMenuItemFullConfig:
 * a response that arrives after logout or an account switch is not cached.
 */
export function menuItemConfigCacheOwner(): string {
  return currentOwner();
}

export function getCachedMenuItemFullConfig(
  storeId: string,
  itemId: string
): MenuItemFullConfig | undefined {
  const entry = memoryCache.get(`${storeId}:${itemId}`);
  if (!entry || Date.now() - entry.at > CACHE_TTL_MS) return undefined;
  if (entry.owner !== currentOwner()) return undefined;
  return entry.data;
}

export function setCachedMenuItemFullConfig(
  storeId: string,
  itemId: string,
  data: MenuItemFullConfig | null | undefined,
  fetchedFor?: string
): void {
  if (!data) return;
  const owner = currentOwner();
  if (fetchedFor !== undefined && fetchedFor !== owner) return;
  memoryCache.set(`${storeId}:${itemId}`, { data, at: Date.now(), owner });
}

/** Logout / account switch (clearCustomerScopedState). */
export function clearAllCachedMenuItemFullConfigs(): void {
  memoryCache.clear();
}

export function clearCachedMenuItemFullConfig(storeId: string, itemId: string): void {
  memoryCache.delete(`${storeId}:${itemId}`);
}

export const MENU_ITEM_CONFIG_CACHE_TTL_MS = CACHE_TTL_MS;
