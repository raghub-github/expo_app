/**
 * Commission resolver — single source of truth for "what % does this store pay?"
 *
 * Priority chain (first match wins):
 *   1. Active MANUAL_OVERRIDE in merchant_store_commission_rules (highest priority wins on tie)
 *   2. Active subscription with merchant_plans.commission_benefit_active = true
 *      AND merchant_plans.commission_percent_override IS NOT NULL
 *   3. Active PROMOTIONAL rule in merchant_store_commission_rules
 *   4. Global default from store_onboarding_commission_config (singleton)
 *
 * Every caller — menu read, billing pipeline, order placement snapshot — must
 * go through this so the percent and the audit source agree across the system.
 */

import { getSql } from "../../db/client.js";
import { lastKnownCacheVersion, readCacheVersion } from "../../lib/cache-versions.js";
import {
  commissionMaxAgeMs,
  getOrLoadCommissionEntry,
  invalidateStore,
  type CommissionEntry,
} from "./commission.cache.js";

export type CommissionSourceKind =
  | "DEFAULT"
  | "STORE_OVERRIDE"
  | "SUBSCRIPTION"
  | "PROMOTIONAL";

export type ResolvedCommission = {
  percent: number;
  sourceKind: CommissionSourceKind;
  sourceLabel: string;
  sourceRuleId: number | null;
  sourcePlanId: number | null;
  sourceSubscriptionId: number | null;
  validUntil: string | null;
  resolvedAt: string;
};

const DEFAULT_FALLBACK_PERCENT = 15;

type Opts = {
  /** Skip cache (used by admin preview / audit re-resolution). */
  bypassCache?: boolean;
  /**
   * Money paths (order placement, commission snapshots, server-side pricing):
   * the cached value is used only when its commission version equals the
   * current one (one indexed read); otherwise the rule is re-resolved. Without
   * versioning (migration 0661 not applied) this always reads the database.
   */
  authoritative?: boolean;
};

/** An entry this close to its own expiry is re-resolved by money paths (clock skew margin). */
const AUTHORITATIVE_EXPIRY_MARGIN_MS = 1_000;

/**
 * 42P01 = undefined_table, 42703 = undefined_column. Either means migration
 * 0226 / 0227 / 0228 hasn't been applied yet. We treat those errors as "no
 * rule found" so the resolver gracefully falls back to the global default
 * instead of 500-ing every customer menu read.
 */
/**
 * Timestamps arrive as strings, not Dates: drizzle() switches the shared
 * postgres.js client's timestamp parsers to raw strings for every raw query.
 * Accept both.
 */
function toIso(v: Date | string | null | undefined): string | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function isMissingSchema(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === "42P01" || code === "42703";
}

export async function resolveStoreCommission(
  storeId: number,
  opts: Opts = {},
): Promise<ResolvedCommission> {
  if (!storeId || !Number.isFinite(storeId)) {
    throw new Error(`resolveStoreCommission: invalid storeId ${storeId}`);
  }
  if (opts.bypassCache) return resolveStoreCommissionFromDb(storeId);
  if (opts.authoritative) return resolveAuthoritative(storeId);
  return resolveForDisplay(storeId);
}

/** Version first, then the resolution: an entry's `v` never claims more than it saw. */
async function loadEntry(storeId: number): Promise<CommissionEntry> {
  const v = await readCacheVersion("commission");
  const [c, nextChangeAt] = await Promise.all([
    resolveStoreCommissionFromDb(storeId),
    nextScheduledRuleStart(storeId),
  ]);
  return { c, v, nextChangeAt };
}

const refreshes = new Map<number, Promise<CommissionEntry>>();

/** Drop this store's entry everywhere and load it again; concurrent callers share one refresh. */
function refreshStore(storeId: number): Promise<CommissionEntry> {
  const running = refreshes.get(storeId);
  if (running) return running;
  const p = (async () => {
    await invalidateStore(storeId);
    return getOrLoadCommissionEntry(storeId, () => loadEntry(storeId));
  })().finally(() => refreshes.delete(storeId));
  refreshes.set(storeId, p);
  return p;
}

function versionAtLeast(v: string | null, floor: string): boolean {
  if (v == null) return false;
  try {
    return BigInt(v) >= BigInt(floor);
  } catch {
    return false;
  }
}

async function resolveAuthoritative(storeId: number): Promise<ResolvedCommission> {
  const current = await readCacheVersion("commission");
  if (current == null) return resolveStoreCommissionFromDb(storeId);
  const entry = await getOrLoadCommissionEntry(storeId, () => loadEntry(storeId));
  const age = commissionMaxAgeMs(entry);
  const timely = age === null || age > AUTHORITATIVE_EXPIRY_MARGIN_MS;
  if (entry.v === current && timely) return entry.c;
  const fresh = await refreshStore(storeId);
  const freshAge = commissionMaxAgeMs(fresh);
  if (versionAtLeast(fresh.v, current) && (freshAge === null || freshAge > AUTHORITATIVE_EXPIRY_MARGIN_MS)) {
    return fresh.c;
  }
  // A refresh that started before our version read, or a rule ending right now: read directly.
  return resolveStoreCommissionFromDb(storeId);
}

async function resolveForDisplay(storeId: number): Promise<ResolvedCommission> {
  const entry = await getOrLoadCommissionEntry(storeId, () => loadEntry(storeId));
  const known = lastKnownCacheVersion("commission");
  // The poller has seen a newer counter than this entry (e.g. a Redis copy written before the change).
  if (known != null && entry.v != null && entry.v !== known) return (await refreshStore(storeId)).c;
  return entry.c;
}

/**
 * Start of the store's next scheduled override/promotion, if any. A rule that
 * starts later changes the answer without any write, so cached entries must
 * expire then.
 */
async function nextScheduledRuleStart(storeId: number): Promise<string | null> {
  try {
    const rows = await getSql()<Array<{ next: Date | string | null }>>`
      SELECT MIN(effective_from) AS next
      FROM merchant_store_commission_rules
      WHERE store_id = ${storeId}
        AND is_active = TRUE
        AND source_kind IN ('MANUAL_OVERRIDE', 'PROMOTIONAL')
        AND commission_type = 'PERCENTAGE'
        AND effective_from > NOW()
    `;
    return toIso(rows[0]?.next);
  } catch (err) {
    if (isMissingSchema(err)) return null;
    throw err;
  }
}

/** The authoritative resolution (no cache). */
async function resolveStoreCommissionFromDb(storeId: number): Promise<ResolvedCommission> {
  const sql = getSql();
  const now = new Date();
  // postgres.js Bind path on this stack rejects raw Date instances when the
  // prepared-statement metadata is inferred. Using NOW() server-side avoids
  // round-tripping the timestamp and keeps the comparison authoritative
  // against the DB clock anyway.

  // 1. MANUAL_OVERRIDE — admin-set, beats everything else.
  let manualRows: Array<{ id: number; commission_value: string; effective_to: Date | string | null }> = [];
  try {
    manualRows = await sql<
      Array<{ id: number; commission_value: string; effective_to: Date | string | null }>
    >`
      SELECT id, commission_value, effective_to
      FROM merchant_store_commission_rules
      WHERE store_id = ${storeId}
        AND is_active = TRUE
        AND source_kind = 'MANUAL_OVERRIDE'
        AND commission_type = 'PERCENTAGE'
        AND effective_from <= NOW()
        AND (effective_to IS NULL OR effective_to > NOW())
      ORDER BY priority DESC, effective_from DESC
      LIMIT 1
    `;
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
    // Migration 0226 not applied — log once, skip to next priority.
    console.warn(
      "[commission] merchant_store_commission_rules missing source_kind/priority — apply 0226_commission_engine_core.sql",
    );
  }
  if (manualRows.length > 0) {
    const r = manualRows[0]!;
    const result: ResolvedCommission = {
      percent: Number(r.commission_value),
      sourceKind: "STORE_OVERRIDE",
      sourceLabel: "Store-specific override",
      sourceRuleId: Number(r.id),
      sourcePlanId: null,
      sourceSubscriptionId: null,
      validUntil: toIso(r.effective_to),
      resolvedAt: now.toISOString(),
    };
    return result;
  }

  // 2. SUBSCRIPTION benefit — find the store's active subscription whose plan
  //    carries a commission benefit.
  let subRows: Array<{
    sub_id: number;
    plan_id: number;
    plan_name: string;
    commission_percent_override: string;
    expiry_date: Date | string | null;
  }> = [];
  try {
    subRows = await sql<
      Array<{
        sub_id: number;
        plan_id: number;
        plan_name: string;
        commission_percent_override: string;
        expiry_date: Date | string | null;
      }>
    >`
      SELECT
        ms.id   AS sub_id,
        mp.id   AS plan_id,
        mp.plan_name,
        mp.commission_percent_override,
        ms.expiry_date
      FROM merchant_subscriptions ms
      JOIN merchant_plans mp ON mp.id = ms.plan_id
      WHERE ms.store_id = ${storeId}
        AND ms.is_active = TRUE
        AND ms.subscription_status = 'ACTIVE'
        AND (ms.expiry_date IS NULL OR ms.expiry_date > NOW())
        AND mp.commission_benefit_active = TRUE
        AND mp.commission_percent_override IS NOT NULL
      ORDER BY ms.start_date DESC
      LIMIT 1
    `;
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
    console.warn(
      "[commission] merchant_plans missing commission_percent_override/commission_benefit_active — apply 0226_commission_engine_core.sql",
    );
  }
  if (subRows.length > 0) {
    const r = subRows[0]!;
    const result: ResolvedCommission = {
      percent: Number(r.commission_percent_override),
      sourceKind: "SUBSCRIPTION",
      sourceLabel: `${r.plan_name} subscription`,
      sourceRuleId: null,
      sourcePlanId: Number(r.plan_id),
      sourceSubscriptionId: Number(r.sub_id),
      validUntil: toIso(r.expiry_date),
      resolvedAt: now.toISOString(),
    };
    return result;
  }

  // 3. PROMOTIONAL rule — admin-applied for marketing campaigns.
  let promoRows: Array<{ id: number; commission_value: string; effective_to: Date | string | null }> = [];
  try {
    promoRows = await sql<
      Array<{ id: number; commission_value: string; effective_to: Date | string | null }>
    >`
      SELECT id, commission_value, effective_to
      FROM merchant_store_commission_rules
      WHERE store_id = ${storeId}
        AND is_active = TRUE
        AND source_kind = 'PROMOTIONAL'
        AND commission_type = 'PERCENTAGE'
        AND effective_from <= NOW()
        AND (effective_to IS NULL OR effective_to > NOW())
      ORDER BY priority DESC, effective_from DESC
      LIMIT 1
    `;
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
    // Already logged above; silent here.
  }
  if (promoRows.length > 0) {
    const r = promoRows[0]!;
    const result: ResolvedCommission = {
      percent: Number(r.commission_value),
      sourceKind: "PROMOTIONAL",
      sourceLabel: "Promotional rate",
      sourceRuleId: Number(r.id),
      sourcePlanId: null,
      sourceSubscriptionId: null,
      validUntil: toIso(r.effective_to),
      resolvedAt: now.toISOString(),
    };
    return result;
  }

  // 4. Global default — singleton row.
  const defaultPercent = await getGlobalDefaultPercent();
  const result: ResolvedCommission = {
    percent: defaultPercent,
    sourceKind: "DEFAULT",
    sourceLabel: "Platform default",
    sourceRuleId: null,
    sourcePlanId: null,
    sourceSubscriptionId: null,
    validUntil: null,
    resolvedAt: now.toISOString(),
  };
  return result;
}

/**
 * Reads the singleton; falls back to a hard-coded constant if the row is
 * missing OR the table itself doesn't exist yet (dashboard migration 0189
 * not applied — the system should still boot and respond, just with the
 * compile-time default).
 */
export async function getGlobalDefaultPercent(): Promise<number> {
  const sql = getSql();
  try {
    const rows = await sql<Array<{ pct: string | null }>>`
      SELECT base_service_fee_percent::text AS pct
      FROM store_onboarding_commission_config
      WHERE id = 1
      LIMIT 1
    `;
    const pct = rows[0]?.pct;
    if (pct == null) return DEFAULT_FALLBACK_PERCENT;
    const n = Number(pct);
    if (!Number.isFinite(n) || n < 0 || n >= 100) return DEFAULT_FALLBACK_PERCENT;
    return n;
  } catch (err: unknown) {
    // 42P01 = undefined_table. Anything else gets surfaced.
    if ((err as { code?: string })?.code === "42P01") return DEFAULT_FALLBACK_PERCENT;
    throw err;
  }
}

/** Wrapper so cache eviction goes through a single named export. */
export function invalidateStoreCommission(storeId: number): void {
  void invalidateStore(storeId);
}
