/**
 * Per-store cache for the display-only values on customer store-list cards
 * (GET /v1/merchants): rating, completed-order count, menu prep average, kitchen
 * prep buffer and menu hero photo. None of them depends on the customer's location,
 * so one entry per store serves every customer.
 *
 * Deliberately NOT cached here: offer headlines (an ended offer must disappear at
 * once) and schedule times (open/closed is decided at request time).
 *
 * In-process only (no Redis): each backend instance may show a value up to
 * STORE_LIST_ENRICHMENT_TTL_MS old (default 60 s). Kill switch:
 * STORE_LIST_ENRICHMENT_CACHE=off sends every request straight to the database.
 */
import { createStoreBatchCache, type StoreBatchCacheStats } from "../../lib/store-batch-cache.js";
import { getStoreRatingsForStores, type StoreRatingSummary } from "./merchant-store-ratings.js";
import { getCompletedOrderCountsForStores } from "./merchant-store-order-stats.js";
import {
  loadAverageMenuPrepMinutesForStores,
  loadPreparationBufferMinutesForStores,
} from "./merchant-menu-prep.js";
import { loadStoreMenuHeroPhotos } from "./merchant-menu-hero.js";

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function storeListEnrichmentCacheEnabled(): boolean {
  const v = (process.env.STORE_LIST_ENRICHMENT_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

/** Read once at start-up. */
const TTL_MS = intEnv("STORE_LIST_ENRICHMENT_TTL_MS", 60_000, 1_000, 10 * 60_000);
const MAX_STORES = intEnv("STORE_LIST_ENRICHMENT_MAX_STORES", 5_000, 1, 100_000);

function cache<V>(name: string, load: (ids: number[]) => Promise<Map<number, V>>) {
  return createStoreBatchCache<V>({
    name,
    ttlMs: TTL_MS,
    maxEntries: MAX_STORES,
    load,
    enabled: storeListEnrichmentCacheEnabled,
  });
}

export const storeListEnrichments = {
  ratings: cache<StoreRatingSummary>("store-ratings", getStoreRatingsForStores),
  orderCounts: cache<number>("store-order-counts", getCompletedOrderCountsForStores),
  menuPrepAverages: cache<number>("store-menu-prep-averages", loadAverageMenuPrepMinutesForStores),
  prepBuffers: cache<number>("store-prep-buffers", loadPreparationBufferMinutesForStores),
  menuHeroPhotos: cache<string>("store-menu-hero-photos", loadStoreMenuHeroPhotos),
};

export function storeListEnrichmentStats(): StoreBatchCacheStats[] {
  return Object.values(storeListEnrichments).map((c) => c.stats());
}

/** Tests only. */
export function clearStoreListEnrichmentCaches(): void {
  for (const c of Object.values(storeListEnrichments)) c.clear();
}
