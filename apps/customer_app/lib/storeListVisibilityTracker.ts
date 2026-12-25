/**
 * Decides when a realtime `merchant_stores` UPDATE changes whether a store can appear in
 * customer store lists, so the listener only refetches lists on a real change.
 *
 * Why: every UPDATE of a store row reaches every customer device (the subscription has no
 * filter), and the row is rewritten far more often than its visibility changes: the schedule
 * engine sets `live_status_updated_at = NOW()` on each per-store tick (the 30 s engine for due
 * stores, and the merchant app's status polls, at most once per store per 20 s). The listener
 * used to invalidate every `["merchants"]` / `["search"]` / `["food-home"]` query on each such
 * event whenever `has_customer_visible_menu` was true, i.e. on almost every event for a normal
 * store, so every open list refetched once per event.
 *
 * Rules (per public store id, last observed values kept in memory for the app session):
 *   - becomes hidden (delisted / inactive), or first seen hidden  → refetch lists, drop detail
 *   - stops being hidden                                         → refetch lists
 *   - menu becomes empty (`false`), or first seen empty          → refetch lists, drop detail
 *   - menu becomes non-empty after being empty                   → refetch lists
 *   - menu non-empty, first time seen, store in no cached list   → refetch lists (it may be new)
 *   - anything else (same values again, or first seen and already listed) → nothing
 * The in-place cache patches for open/closed and hours are separate and unchanged.
 */
export type StoreListVisibilityEvent = {
  /** Delisted / inactive: the store must leave customer lists. */
  hidden: boolean;
  /** `has_customer_visible_menu` from the row; null when the payload does not carry it. */
  hasVisibleMenu: boolean | null | undefined;
};

export type StoreListVisibilityActions = {
  invalidateLists: boolean;
  dropDetail: boolean;
};

type Observed = { hidden: boolean; hasVisibleMenu: boolean | null };

export type StoreListVisibilityTracker = {
  decide(
    storeId: string,
    event: StoreListVisibilityEvent,
    isInCachedLists: () => boolean
  ): StoreListVisibilityActions;
  clear(): void;
  readonly size: number;
};

export function createStoreListVisibilityTracker(): StoreListVisibilityTracker {
  const observed = new Map<string, Observed>();
  return {
    decide(storeId, event, isInCachedLists) {
      const prev = observed.get(storeId);
      const menu = typeof event.hasVisibleMenu === "boolean" ? event.hasVisibleMenu : null;
      let invalidateLists = false;
      let dropDetail = false;

      if (event.hidden) {
        if (prev?.hidden !== true) {
          invalidateLists = true;
          dropDetail = true;
        }
      } else if (prev?.hidden === true) {
        invalidateLists = true;
      }

      const prevMenu = prev?.hasVisibleMenu ?? null;
      if (menu === false) {
        if (prevMenu !== false) {
          invalidateLists = true;
          dropDetail = true;
        }
      } else if (menu === true) {
        if (prevMenu === false) {
          invalidateLists = true;
        } else if (prevMenu === null && !invalidateLists && !isInCachedLists()) {
          invalidateLists = true;
        }
      }

      observed.set(storeId, { hidden: event.hidden, hasVisibleMenu: menu ?? prevMenu });
      return { invalidateLists, dropDetail };
    },
    clear() {
      observed.clear();
    },
    get size() {
      return observed.size;
    },
  };
}

/** True when any cached list (array of `{ id }`) under the given entries contains the store. */
export function listsContainStore(
  entries: ReadonlyArray<readonly [unknown, unknown]>,
  publicStoreId: string
): boolean {
  for (const [, data] of entries) {
    if (!Array.isArray(data)) continue;
    for (const row of data) {
      if (row != null && typeof row === "object" && String((row as { id?: unknown }).id) === publicStoreId) {
        return true;
      }
    }
  }
  return false;
}
