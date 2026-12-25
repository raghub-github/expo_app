/**
 * Item options for the customer customisation sheet
 * (GET /v1/merchants/:id/menu/items/:itemId/full-config): the database rows,
 * before any price is applied.
 *
 * What the response reads, per item: the item row (visible = active and
 * APPROVED/PENDING), its customer-visible photo (merchant_menu_item_images),
 * its in-stock variants, its customisation groups and their in-stock add-ons.
 * None of that depends on the customer, so one shared snapshot per store
 * serves everyone. Prices are NOT in it: commission, item offers and flash
 * sales (and the customer's own flash-sale use) are applied per request by the
 * caller.
 *
 * Opening a store warms options for several items at once (a burst of
 * requests for the same store), so a snapshot holds every visible item of the
 * store, loaded with ONE statement; before, each item request ran its own 6–8
 * statements plus 2 REST calls.
 *
 * Key: store + config version = store_menu_config_versions.changed_at
 * (migration 0666), which statement triggers move on every insert, update and
 * delete of the five tables above, whoever writes them (merchant app, partner
 * site, dashboard, review flow, bulk import, SQL console). The version is
 * strictly increasing per store, so a changed store never maps to an old
 * snapshot. Stock (variant/add-on in_stock, item active/approval) is part of
 * those rows, so a stock change moves the version too.
 *
 * Freshness: the version is read per request, memoised per store for
 * MENU_FULL_CONFIG_VERSION_MEMO_MS (default 2 s, the same bound as the store
 * row memo this endpoint already used); 0 reads it every request.
 * Without migration 0666 (table missing) there is no version: every request
 * loads its one item from the database (one statement), as with the cache off.
 *
 * Memory: one snapshot per store (a newer version replaces the older one),
 * bounded by store count and approximate bytes, least recently used first out,
 * and by MENU_FULL_CONFIG_TTL_MS (default 5 min) as a safety net. Concurrent
 * misses for the same store and version share one load (getOrLoad single
 * flight). Redis L2 only with MENU_FULL_CONFIG_REDIS=true (and the global
 * REDIS_CACHE_ENABLED); Redis is never needed for a correct answer.
 *
 * Kill switch: MENU_FULL_CONFIG_CACHE=off loads the requested item from the
 * database on every request.
 */
import { getOrLoad } from "@gatimitra/redis";
import { getSql } from "../../db/client.js";
import { getCustomerVisibleItemImageExpr } from "../../lib/customer-menu-item-visibility.js";

export const MENU_FULL_CONFIG_SCHEMA = 1;
const KEY_PREFIX = "menu:cfg:";

/** Item row as the endpoint used to read it (PostgREST JSON types: numbers for ids and numerics). */
export type FullConfigItemRow = {
  id: number;
  item_id: string;
  item_name: string;
  short_name: string | null;
  item_description: string | null;
  item_image_url: string | null;
  food_type: string | null;
  base_price: number | null;
  selling_price: number;
  packaging_charges: number | null;
  item_size_value: number | null;
  item_size_unit: string | null;
  size_preset: string | null;
  has_customizations: boolean | null;
  has_addons: boolean | null;
  has_variants: boolean | null;
};

export type FullConfigCustomizationRow = {
  id: number;
  customization_id: string | null;
  customization_title: string;
  customization_type: string | null;
  is_required: boolean | null;
  min_selection: number | null;
  max_selection: number | null;
  display_order: number | null;
};

/** Everything the response is built from, before prices. */
export type FullConfigSource = {
  item: FullConfigItemRow;
  visibleImageUrl: string | null;
  /** Same shape as fetchVariantsForFullConfig rows (in stock only, display_order, id). */
  variants: Record<string, unknown>[];
  /** Ordered by display_order, id. */
  customizations: FullConfigCustomizationRow[];
  /** Same shape as fetchAddonsForCustomizationIds rows (in stock only, customization_id, display_order, id). */
  addons: Record<string, unknown>[];
};

type Snapshot = {
  sources: FullConfigSource[];
  bytes: number;
};

type LocalEntry = {
  version: string;
  byItemId: Map<string, FullConfigSource>;
  byPk: Map<number, FullConfigSource>;
  bytes: number;
  expiresAt: number;
};

const local = new Map<number, LocalEntry>();
let localBytes = 0;
const stats = { hits: 0, misses: 0, loads: 0, evictions: 0, bypass: 0, versionReads: 0, itemLoads: 0 };

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function menuFullConfigCacheEnabled(): boolean {
  const v = (process.env.MENU_FULL_CONFIG_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

function redisL2Enabled(): boolean {
  return (process.env.MENU_FULL_CONFIG_REDIS ?? "").trim().toLowerCase() === "true";
}

function ttlMs(): number {
  return intEnv("MENU_FULL_CONFIG_TTL_MS", 300_000, 1_000, 60 * 60_000);
}

function versionMemoMs(): number {
  return intEnv("MENU_FULL_CONFIG_VERSION_MEMO_MS", 2_000, 0, 60_000);
}

function maxStores(): number {
  return intEnv("MENU_FULL_CONFIG_MAX_STORES", 500, 0, 100_000);
}

function maxBytes(): number {
  return intEnv("MENU_FULL_CONFIG_MAX_BYTES", 16 * 1024 * 1024, 0, 1024 * 1024 * 1024);
}

export function menuFullConfigKey(storePk: number, version: string): string {
  return `${KEY_PREFIX}${storePk}:${version}`;
}

function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

function parseJson<T>(v: unknown): T {
  return (typeof v === "string" ? JSON.parse(v) : v) as T;
}

/**
 * One statement: the visible items of a store (or one item: by item_id, or by
 * numeric id) with their photo, in-stock variants, customisation groups and
 * in-stock add-ons. JSON is built by PostgreSQL, so numbers and text come out
 * exactly as the previous REST reads returned them; numeric option prices and
 * sizes stay text as the previous SQL reads returned them.
 */
export async function loadFullConfigSources(
  storePk: number,
  only?: { itemId: string; pk: number | null },
): Promise<FullConfigSource[]> {
  const pg = getSql();
  const image = getCustomerVisibleItemImageExpr(pg, "m");
  const filter = only
    ? only.pk != null
      ? pg`AND (m.item_id = ${only.itemId} OR m.id = ${only.pk})`
      : pg`AND m.item_id = ${only.itemId}`
    : pg``;
  const rows = await pg<{ cfg: unknown }[]>`
    SELECT json_build_object(
      'item', json_build_object(
        'id', m.id,
        'item_id', m.item_id,
        'item_name', m.item_name,
        'short_name', m.short_name,
        'item_description', m.item_description,
        'item_image_url', m.item_image_url,
        'food_type', m.food_type,
        'base_price', m.base_price,
        'selling_price', m.selling_price,
        'packaging_charges', m.packaging_charges,
        'item_size_value', m.item_size_value,
        'item_size_unit', m.item_size_unit,
        'size_preset', m.size_preset,
        'has_customizations', m.has_customizations,
        'has_addons', m.has_addons,
        'has_variants', m.has_variants
      ),
      'visibleImageUrl', ${image},
      'variants', COALESCE((
        SELECT json_agg(json_build_object(
          'id', v.id,
          'variant_id', v.variant_id,
          'variant_name', v.variant_name,
          'variant_type', v.variant_type,
          'variant_price', v.variant_price::text,
          'variant_size_value', v.variant_size_value::text,
          'variant_size_unit', v.variant_size_unit,
          'size_preset', v.size_preset,
          'is_default', v.is_default,
          'display_order', v.display_order,
          'in_stock', v.in_stock
        ) ORDER BY v.display_order ASC, v.id ASC)
        FROM merchant_menu_item_variants v
        WHERE v.menu_item_id = m.id AND v.in_stock IS NOT FALSE
      ), '[]'::json),
      'customizations', COALESCE((
        SELECT json_agg(json_build_object(
          'id', c.id,
          'customization_id', c.customization_id,
          'customization_title', c.customization_title,
          'customization_type', c.customization_type,
          'is_required', c.is_required,
          'min_selection', c.min_selection,
          'max_selection', c.max_selection,
          'display_order', c.display_order
        ) ORDER BY c.display_order ASC, c.id ASC)
        FROM merchant_menu_item_customizations c
        WHERE c.menu_item_id = m.id
      ), '[]'::json),
      'addons', COALESCE((
        SELECT json_agg(json_build_object(
          'id', a.id,
          'customization_id', a.customization_id,
          'addon_id', a.addon_id,
          'addon_name', a.addon_name,
          'addon_price', a.addon_price::text,
          'addon_image_url', a.addon_image_url,
          'addon_size_value', a.addon_size_value::text,
          'addon_size_unit', a.addon_size_unit,
          'size_preset', a.size_preset,
          'display_order', a.display_order,
          'in_stock', a.in_stock
        ) ORDER BY a.customization_id ASC, a.display_order ASC, a.id ASC)
        FROM merchant_menu_item_addons a
        JOIN merchant_menu_item_customizations c ON c.id = a.customization_id
        WHERE c.menu_item_id = m.id AND a.in_stock IS NOT FALSE
      ), '[]'::json)
    ) AS cfg
    FROM merchant_menu_items m
    WHERE m.store_id = ${storePk}
      AND m.is_active = TRUE
      AND m.approval_status::text IN ('APPROVED', 'PENDING')
      ${filter}
  `;
  return rows.map((r) => parseJson<FullConfigSource>(r.cfg));
}

/** The item the request names: by item_id first, then by numeric id (as before). */
export function pickFullConfigSource(
  sources: Iterable<FullConfigSource>,
  itemId: string,
): FullConfigSource | null {
  let byPk: FullConfigSource | null = null;
  const pk = /^\d+$/.test(itemId) ? Number(itemId) : NaN;
  for (const s of sources) {
    if (s.item.item_id === itemId) return s;
    if (byPk == null && Number.isFinite(pk) && pk > 0 && Number(s.item.id) === pk) byPk = s;
  }
  return byPk;
}

// ---- version ---------------------------------------------------------------

const VERSION_TABLE_RECHECK_MS = 60_000;
let versionTableMissingUntil = 0;
const versionMemo = new Map<number, { version: string; expiresAt: number }>();
const versionFlights = new Map<number, Promise<string | null>>();
const VERSION_MEMO_MAX = 5_000;

/**
 * The store's item-options version (epoch ms of its last change, "0" when none
 * was recorded since migration 0666), or null when the table is missing.
 */
export async function readMenuFullConfigVersion(storePk: number): Promise<string | null> {
  const now = Date.now();
  if (now < versionTableMissingUntil) return null;
  const memoMs = versionMemoMs();
  if (memoMs > 0) {
    const hit = versionMemo.get(storePk);
    if (hit && now < hit.expiresAt) return hit.version;
    const running = versionFlights.get(storePk);
    if (running) return running;
  }
  const p = (async (): Promise<string | null> => {
    stats.versionReads += 1;
    try {
      const [row] = await getSql()<{ ms: string | null }[]>`
        SELECT (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms
        FROM store_menu_config_versions
        WHERE store_id = ${storePk}
      `;
      const version = String(row?.ms ?? "0");
      if (memoMs > 0) {
        versionMemo.delete(storePk);
        versionMemo.set(storePk, { version, expiresAt: Date.now() + memoMs });
        if (versionMemo.size > VERSION_MEMO_MAX) {
          const oldest = versionMemo.keys().next();
          if (!oldest.done) versionMemo.delete(oldest.value);
        }
      }
      return version;
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      versionTableMissingUntil = Date.now() + VERSION_TABLE_RECHECK_MS;
      return null;
    }
  })();
  if (memoMs > 0) {
    versionFlights.set(storePk, p);
    void p.then(
      () => versionFlights.delete(storePk),
      () => versionFlights.delete(storePk),
    );
  }
  return p;
}

// ---- snapshot --------------------------------------------------------------

function measure(sources: FullConfigSource[]): number {
  try {
    return JSON.stringify(sources).length * 2;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function dropLocal(storePk: number): void {
  const e = local.get(storePk);
  if (!e) return;
  local.delete(storePk);
  localBytes -= e.bytes;
}

function putLocal(storePk: number, version: string, snap: Snapshot): LocalEntry {
  const byItemId = new Map<string, FullConfigSource>();
  const byPk = new Map<number, FullConfigSource>();
  for (const s of snap.sources) {
    if (s.item.item_id != null && !byItemId.has(s.item.item_id)) byItemId.set(s.item.item_id, s);
    const pk = Number(s.item.id);
    if (Number.isFinite(pk) && !byPk.has(pk)) byPk.set(pk, s);
  }
  const entry: LocalEntry = { version, byItemId, byPk, bytes: snap.bytes, expiresAt: Date.now() + ttlMs() };
  const current = local.get(storePk);
  // Keep the newest version: a slow load of an older version must not replace a newer snapshot.
  if (current && current.version !== version && current.expiresAt > Date.now() && isNewer(current.version, version)) {
    return entry;
  }
  dropLocal(storePk);
  if (maxStores() <= 0 || snap.bytes > maxBytes()) return entry;
  local.set(storePk, entry);
  localBytes += entry.bytes;
  while (local.size > maxStores() || localBytes > maxBytes()) {
    const oldest = local.keys().next();
    if (oldest.done) break;
    dropLocal(oldest.value);
    stats.evictions += 1;
  }
  return entry;
}

function isNewer(a: string, b: string): boolean {
  try {
    return BigInt(a) > BigInt(b);
  } catch {
    return false;
  }
}

function pickFromEntry(entry: LocalEntry, itemId: string): FullConfigSource | null {
  const byId = entry.byItemId.get(itemId);
  if (byId) return byId;
  if (/^\d+$/.test(itemId)) {
    const pk = Number(itemId);
    if (Number.isFinite(pk) && pk > 0) return entry.byPk.get(pk) ?? null;
  }
  return null;
}

/** Deep copy so a caller can never change the shared snapshot. */
function copySource(s: FullConfigSource): FullConfigSource {
  return structuredClone(s);
}

async function loadOneItem(storePk: number, itemId: string): Promise<FullConfigSource | null> {
  stats.itemLoads += 1;
  const pk = /^\d+$/.test(itemId) && Number(itemId) > 0 ? Number(itemId) : null;
  const sources = await loadFullConfigSources(storePk, { itemId, pk: pk != null && Number.isSafeInteger(pk) ? pk : null });
  return pickFullConfigSource(sources, itemId);
}

/**
 * The rows for one item of a store, from the store's shared snapshot when the
 * cache is on and a version is available, else straight from the database.
 * Null when the item is not visible (or does not exist).
 */
export async function getFullConfigSource(storePk: number, itemId: string): Promise<FullConfigSource | null> {
  if (!menuFullConfigCacheEnabled()) {
    stats.bypass += 1;
    return loadOneItem(storePk, itemId);
  }
  const version = await readMenuFullConfigVersion(storePk);
  if (version == null) {
    stats.bypass += 1;
    return loadOneItem(storePk, itemId);
  }

  const hit = local.get(storePk);
  if (hit && hit.version === version && hit.expiresAt > Date.now()) {
    local.delete(storePk);
    local.set(storePk, hit);
    stats.hits += 1;
    const s = pickFromEntry(hit, itemId);
    return s ? copySource(s) : null;
  }
  stats.misses += 1;

  const snap = await getOrLoad<Snapshot>(
    menuFullConfigKey(storePk, version),
    async () => {
      stats.loads += 1;
      const sources = await loadFullConfigSources(storePk);
      return { sources, bytes: measure(sources) };
    },
    {
      ttlSec: Math.max(1, Math.ceil(ttlMs() / 1000)),
      // The store-keyed map above is this family's L1 (one version per store).
      l1TtlMs: 0,
      family: "menu-full-config",
      schema: MENU_FULL_CONFIG_SCHEMA,
      redis: redisL2Enabled(),
    },
  );
  if (!snap) return loadOneItem(storePk, itemId);
  const entry = putLocal(storePk, version, snap);
  const s = pickFromEntry(entry, itemId);
  return s ? copySource(s) : null;
}

export function menuFullConfigStats(): typeof stats & { stores: number; bytes: number } {
  return { ...stats, stores: local.size, bytes: localBytes };
}

/** Drop this instance's copy of a store's snapshot and version (tests, admin tools). */
export function invalidateMenuFullConfig(storePk: number): void {
  dropLocal(storePk);
  versionMemo.delete(storePk);
}

export function __resetMenuFullConfigForTests(): void {
  local.clear();
  localBytes = 0;
  versionMemo.clear();
  versionFlights.clear();
  versionTableMissingUntil = 0;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
}
