/**
 * Customer menu snapshot cache (GET /v1/merchants/:id/menu without ?q=).
 *
 * A snapshot is a store's customer-visible menu rows BEFORE pricing: item and
 * category fields, the customer-visible image, effective stock and the
 * popularity count. It is the same for every customer, so it never contains
 * per-customer data; commission, offers and flash sales are applied to a copy
 * on every request (they have their own caches and freshness rules).
 *
 * Key: store + catalog version (getMenuVersion's fingerprint WITHOUT the store
 * row's updated_at, which changes many times a day for reasons unrelated to
 * the menu). The version is read BEFORE the rows are loaded, so a snapshot is
 * never older than its key; a menu change moves the version and the next
 * request loads a new snapshot. Expired timed out-of-stock moves the version
 * too (see getMenuVersion), and so do hard deletes once migration 0662 is in.
 *
 * Freshness bound without a version change: MENU_SNAPSHOT_TTL_MS (default 60 s)
 * — this only affects the popularity order (order counts) and writers that
 * skip updated_at on databases without migration 0662.
 *
 * Memory: one snapshot per store (a new version replaces the old one), bounded
 * by entry count and by approximate size, least recently used first out.
 * Redis L2 is OFF for this family unless MENU_SNAPSHOT_REDIS=true — snapshots
 * are large, and the production Redis plan has no room for them yet.
 *
 * Kill switch: MENU_SNAPSHOT_CACHE=off loads from the database every time.
 */
import { getOrLoad } from "@gatimitra/redis";

export const MENU_SNAPSHOT_SCHEMA = 1;
const KEY_PREFIX = "menu:snap:";

export type MenuSnapshot<Row> = {
  rows: Row[];
  /** Approximate size in bytes (UTF-16 JSON length), for the memory bound. */
  bytes: number;
};

type LocalEntry = {
  version: string;
  snapshot: MenuSnapshot<unknown>;
  expiresAt: number;
};

const local = new Map<number, LocalEntry>();
let localBytes = 0;

const stats = { hits: 0, misses: 0, loads: 0, evictions: 0, bypass: 0 };

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function menuSnapshotEnabled(): boolean {
  const v = (process.env.MENU_SNAPSHOT_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

function redisL2Enabled(): boolean {
  return (process.env.MENU_SNAPSHOT_REDIS ?? "").trim().toLowerCase() === "true";
}

export function menuSnapshotTtlMs(): number {
  return intEnv("MENU_SNAPSHOT_TTL_MS", 60_000, 1_000, 10 * 60_000);
}

function maxEntries(): number {
  return intEnv("MENU_SNAPSHOT_MAX_STORES", 500, 0, 100_000);
}

function maxBytes(): number {
  return intEnv("MENU_SNAPSHOT_MAX_BYTES", 32 * 1024 * 1024, 0, 1024 * 1024 * 1024);
}

export function menuSnapshotKey(storePk: number, version: string): string {
  return `${KEY_PREFIX}${storePk}:${version}`;
}

function dropLocal(storePk: number): void {
  const e = local.get(storePk);
  if (!e) return;
  local.delete(storePk);
  localBytes -= e.snapshot.bytes;
}

function putLocal(storePk: number, version: string, snapshot: MenuSnapshot<unknown>, now: number): void {
  dropLocal(storePk);
  const entries = maxEntries();
  const budget = maxBytes();
  if (entries <= 0 || snapshot.bytes > budget) return;
  local.set(storePk, { version, snapshot, expiresAt: now + menuSnapshotTtlMs() });
  localBytes += snapshot.bytes;
  while (local.size > entries || localBytes > budget) {
    const oldest = local.keys().next();
    if (oldest.done) break;
    dropLocal(oldest.value);
    stats.evictions += 1;
  }
}

export function measureRows(rows: unknown[]): number {
  try {
    return JSON.stringify(rows).length * 2;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * Snapshot rows for `storePk` at catalog `version`, loading them with `load`
 * on a miss (single-flight per process; Redis L2 only when enabled). The
 * returned rows are shallow copies: callers may set fields on them (pricing
 * does) without touching the cached snapshot.
 */
export async function getMenuSnapshotRows<Row extends object>(
  storePk: number,
  version: string,
  load: () => Promise<Row[]>,
): Promise<Row[]> {
  if (!menuSnapshotEnabled()) {
    stats.bypass += 1;
    return load();
  }
  const now = Date.now();
  const hit = local.get(storePk);
  if (hit && hit.version === version && hit.expiresAt > now) {
    // Refresh recency.
    local.delete(storePk);
    local.set(storePk, hit);
    stats.hits += 1;
    return copyRows(hit.snapshot.rows as Row[]);
  }
  stats.misses += 1;

  const snapshot = await getOrLoad<MenuSnapshot<Row>>(
    menuSnapshotKey(storePk, version),
    async () => {
      stats.loads += 1;
      const rows = await load();
      return { rows, bytes: measureRows(rows) };
    },
    {
      ttlSec: Math.max(1, Math.ceil(menuSnapshotTtlMs() / 1000)),
      // The store-keyed map above is this family's L1 (one version per store).
      l1TtlMs: 0,
      family: "menu-snapshot",
      schema: MENU_SNAPSHOT_SCHEMA,
      redis: redisL2Enabled(),
    },
  );
  if (!snapshot) return load();

  // Keep the newest version only: a slower load of an older version must not
  // replace a newer snapshot that is already cached.
  const current = local.get(storePk);
  if (!current || current.version === version || current.expiresAt <= Date.now() || !isNewer(current.version, version)) {
    putLocal(storePk, version, snapshot as MenuSnapshot<unknown>, Date.now());
  }
  return copyRows(snapshot.rows);
}

/** Version strings are non-negative integers (epoch ms); compare numerically. */
function isNewer(a: string, b: string): boolean {
  try {
    return BigInt(a) > BigInt(b);
  } catch {
    return false;
  }
}

function copyRows<Row extends object>(rows: Row[]): Row[] {
  return rows.map((r) => ({ ...r }));
}

export function invalidateMenuSnapshot(storePk: number): void {
  dropLocal(storePk);
}

export function menuSnapshotStats(): typeof stats & { stores: number; bytes: number } {
  return { ...stats, stores: local.size, bytes: localBytes };
}

export function __resetMenuSnapshotsForTests(): void {
  local.clear();
  localBytes = 0;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
}
