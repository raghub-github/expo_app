/**
 * Billing configuration for one quote / checkout bill / fare (W7-01).
 *
 * Before: every bill read the ruleset version, the pricing rules twice more
 * (delivery-charge gate, inactive-fee strike-through) and, at least once a
 * minute per store, the whole configuration again (rules, conditions, slabs,
 * rate cards, platform offers, taxes, merchant offers, applicability,
 * overrides): 3 statements on a hit, 13 on a miss. The in-process copy could be
 * up to 60 s old at order placement, and only explicit ruleset-version bumps
 * invalidated it (merchant offer edits did not).
 *
 * Now: version-checked snapshots, like the commission cache (0661 pattern).
 * Migration 0670 adds two counters in `cache_versions`, moved by triggers on
 * every table read below, whichever app writes:
 *   'billing'        global configuration, one snapshot per counter value,
 *                    derived per service type on first use;
 *   'billing_store'  per-store merchant offers + applicability + overrides.
 * Each call reads both counters in ONE indexed statement (which replaces the
 * ruleset-version read) and uses a snapshot only if it was built for those
 * exact values; otherwise it reloads (single-flight per process). Money paths
 * and display paths are the same path: a bill never uses a superseded rule.
 *
 * Never shared, always per request:
 *   - platform offer budget_used (hot counter, not versioned): re-read in the
 *     same statement as the counters, for the budget-limited offers;
 *   - the typed coupon (billing_discounts, used_count is hot): one statement
 *     when a code is typed;
 *   - merchant offer windows (valid_from / valid_till): filtered against the
 *     request clock, so time passing needs no counter;
 *   - per-customer usage, segment, wallet, final amounts: computed by the caller.
 * The snapshot holds configuration only; no personalised bill is ever cached.
 *
 * Fallbacks (exactly the previous behaviour, `source: "legacy"`):
 *   - BILLING_CONFIG_SNAPSHOT=off (kill switch; default on);
 *   - migration 0670 not applied (no table / no counters; re-checked every 60 s);
 *   - `useCache: false` callers (explicit bypass: read everything now).
 * Redis is not used (L1 only, `redis: false`): the snapshot holds Date values
 * that a JSON round trip would turn into strings, and a reload is 8 indexed
 * statements once per counter change per instance. Redis being down changes
 * nothing here.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { getOrLoad, invalidateL1Prefix } from "@gatimitra/redis";
import { getSql } from "../../db/client.js";
import {
  buildEngineRules,
  buildTaxConfigs,
  deliveryChargeEnabledFromRuleRows,
  getRulesetVersion,
  inactiveFeeRulesFromRuleRows,
  isDeliveryFeeChargeEnabled,
  loadActiveDeliverySlabRows,
  loadActivePackagingSlabRows,
  loadActivePlatformOfferRows,
  loadActiveRateCardRows,
  loadBillingDatasetUncached,
  loadCouponByCode,
  loadInactiveFeeRules,
  loadMerchantBillingOverrides,
  loadMerchantOfferApplicabilityIds,
  loadMerchantOfferDbRows,
  loadMerchantOfferUsagesByUser,
  loadRuleConditionRows,
  loadTaxJoinRows,
  mapDeliverySlabRows,
  mapMerchantOfferRow,
  mapPackagingSlabRows,
  mapPlatformOfferRow,
  mapRateCardRows,
  platformOffersForService,
  type InactiveFeeRule,
  type TaxJoinRow,
} from "./billing.repository.js";
import { mapBillingServiceTypeForChargesAndTaxes } from "./billingRuleSelection.js";
import {
  billingDatasetCacheKey,
  getCachedBillingDataset,
  onBillingRuleCacheClear,
  setCachedBillingDataset,
} from "./ruleCache.js";
import { billingPricingRules } from "../../db/schema.js";
import { asc } from "drizzle-orm";
import type {
  BillingDataset,
  DeliveryRateCardRow,
  MerchantOfferRow,
  PackagingSlabRow,
  PlatformOfferRow,
  RuleRow,
  SlabRow,
  TaxConfigRow,
} from "./types.js";

type Db = PostgresJsDatabase<Record<string, unknown>>;

export type BillingQuoteConfig = {
  dataset: BillingDataset;
  /** Delivery-charge gate (isDeliveryFeeChargeEnabled); null unless `feeGates`. */
  deliveryChargeEnabled: boolean | null;
  /** Inactive fee rules for strike-through quotes (loadInactiveFeeRules); null unless `feeGates`. */
  inactiveFeeRules: InactiveFeeRule[] | null;
  source: "snapshot" | "legacy";
};

export type LoadBillingQuoteConfigOptions = {
  merchantStoreId: number;
  couponCode: string | null;
  serviceType: string;
  /** false = explicit bypass: legacy uncached read (unchanged). Default true. */
  useCache?: boolean;
  /** When the snapshot is unavailable, may the legacy path use its 60 s dataset cache? Default true. */
  legacyCache?: boolean;
  /** Per-user merchant offer usage (ride/parcel callers pass it to the legacy loader too). */
  userId?: number;
  /** Also return the delivery-charge gate and inactive fee rules. */
  feeGates?: boolean;
};

const KEY_PREFIX = "billing:cfg:";
const SNAPSHOT_TTL_SEC = 600;
const SNAPSHOT_L1_TTL_MS = 600_000;
const UNAVAILABLE_RECHECK_MS = 60_000;

/** Kill switch: BILLING_CONFIG_SNAPSHOT=off|false|0 → previous behaviour. Default on. */
export function billingConfigSnapshotEnabled(): boolean {
  const raw = String(process.env.BILLING_CONFIG_SNAPSHOT ?? "").trim().toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0" || raw === "no");
}

/* ─── Global snapshot ──────────────────────────────────────────────────────── */

type Derived = {
  rules: RuleRow[];
  deliveryRateCards: DeliveryRateCardRow[];
  platformOffers: PlatformOfferRow[];
  taxConfigs: TaxConfigRow[];
  deliveryChargeEnabled: boolean;
  inactiveFeeRules: InactiveFeeRule[];
};

type GlobalSnapshot = {
  version: string;
  rulesetVersion: number;
  allRuleRows: Array<typeof billingPricingRules.$inferSelect>;
  engineRuleRows: Array<typeof billingPricingRules.$inferSelect>;
  conditionRows: Awaited<ReturnType<typeof loadRuleConditionRows>>;
  deliverySlabs: SlabRow[];
  packagingSlabs: PackagingSlabRow[];
  rateCardRows: Awaited<ReturnType<typeof loadActiveRateCardRows>>;
  platformOffers: PlatformOfferRow[];
  taxRows: TaxJoinRow[];
  /** Active platform offers with a budget: their budget_used is re-read per request. */
  budgetOfferIds: number[];
  derived: Map<string, Derived>;
};

async function loadGlobalSnapshot(db: Db, version: string): Promise<GlobalSnapshot> {
  // Independent reads in parallel (conditions follow the active rule ids).
  const rulesThenConditions = (async () => {
    const allRuleRows = await db
      .select()
      .from(billingPricingRules)
      .orderBy(asc(billingPricingRules.chargeOrderKey), asc(billingPricingRules.id));
    /** TAX rows are slabs linked to billing_tax_configs; applied in tax phase, not as generic rules. */
    const engineRuleRows = allRuleRows.filter((r) => r.isActive === true && r.type !== "TAX");
    const conditionRows = await loadRuleConditionRows(db, engineRuleRows.map((r) => r.id));
    return { allRuleRows, engineRuleRows, conditionRows };
  })();
  const [rulesetVersion, rc, slabRows, packRows, rateCardRows, offerRows, taxRows] = await Promise.all([
    getRulesetVersion(db),
    rulesThenConditions,
    loadActiveDeliverySlabRows(db),
    loadActivePackagingSlabRows(db),
    loadActiveRateCardRows(db),
    loadActivePlatformOfferRows(db),
    loadTaxJoinRows(),
  ]);
  const platformOffers = offerRows.map(mapPlatformOfferRow);
  return {
    version,
    rulesetVersion,
    allRuleRows: rc.allRuleRows,
    engineRuleRows: rc.engineRuleRows,
    conditionRows: rc.conditionRows,
    deliverySlabs: mapDeliverySlabRows(slabRows),
    packagingSlabs: mapPackagingSlabRows(packRows),
    rateCardRows,
    platformOffers,
    taxRows,
    budgetOfferIds: platformOffers.filter((o) => o.budgetTotal != null && o.budgetTotal > 0).map((o) => o.id),
    derived: new Map(),
  };
}

function deriveForService(g: GlobalSnapshot, serviceType: string): Derived {
  const hit = g.derived.get(serviceType);
  if (hit) return hit;
  const d: Derived = {
    rules: buildEngineRules(g.engineRuleRows, g.conditionRows, serviceType),
    deliveryRateCards: mapRateCardRows(g.rateCardRows, mapBillingServiceTypeForChargesAndTaxes(serviceType)),
    platformOffers: platformOffersForService(g.platformOffers, serviceType),
    taxConfigs: buildTaxConfigs(g.taxRows, serviceType),
    deliveryChargeEnabled: deliveryChargeEnabledFromRuleRows(g.allRuleRows, serviceType),
    inactiveFeeRules: inactiveFeeRulesFromRuleRows(g.allRuleRows, serviceType),
  };
  g.derived.set(serviceType, d);
  return d;
}

/* ─── Store snapshot ───────────────────────────────────────────────────────── */

type StoreSnapshot = {
  /** Offers not ended when loaded, with their window (ms), in display order. */
  offers: Array<{ row: MerchantOfferRow; from: number; till: number }>;
  overrides: Record<string, unknown> | null;
};

/** Throws on a failed read so a failure is never cached (the caller soft-fails like before). */
async function loadStoreSnapshot(db: Db, storeId: number, withOffers: boolean): Promise<StoreSnapshot> {
  const [offers, ov] = await Promise.all([
    withOffers
      ? (async () => {
          const mo = await loadMerchantOfferDbRows(db, storeId, { notEndedBefore: new Date() });
          const offerPks = mo.map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
          const idsByOfferPk = await loadMerchantOfferApplicabilityIds(offerPks, { throwOnError: true });
          return mo.map((r) => ({
            row: mapMerchantOfferRow(r, idsByOfferPk),
            from: new Date(r.validFrom as unknown as string).getTime(),
            till: new Date(r.validTill as unknown as string).getTime(),
          }));
        })()
      : Promise.resolve([]),
    loadMerchantBillingOverrides(db, storeId),
  ]);
  if (ov.failed) throw new Error("merchant_billing_overrides read failed");
  return { offers, overrides: (ov.row?.overrides as Record<string, unknown> | null) ?? null };
}

/* ─── Counters (+ hot budgets) in one statement ────────────────────────────── */

let unavailableUntil = 0;
/** Latest global snapshot this process used: tells the counter read which budgets to fetch. */
let latestGlobal: GlobalSnapshot | null = null;

type Counters = { billing: string; store: string; budgets: Map<number, number | null> };

function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

function num(v: string | null): number | null {
  if (v == null) return null;
  const x = parseFloat(v);
  return Number.isFinite(x) ? x : null;
}

/** null = versioning unavailable (table or counters missing). Throws on other DB errors. */
async function readCounters(budgetIds: number[]): Promise<Counters | null> {
  if (Date.now() < unavailableUntil) return null;
  const sql = getSql();
  let rows: Array<{ k: string; v: string | null }>;
  try {
    rows =
      budgetIds.length === 0
        ? await sql<Array<{ k: string; v: string | null }>>`
            SELECT scope AS k, version::text AS v FROM cache_versions WHERE scope IN ('billing', 'billing_store')
          `
        : await sql<Array<{ k: string; v: string | null }>>`
            SELECT scope AS k, version::text AS v FROM cache_versions WHERE scope IN ('billing', 'billing_store')
            UNION ALL
            SELECT 'budget:' || id::text, budget_used::text FROM billing_platform_offers WHERE id = ANY(${budgetIds})
          `;
  } catch (err) {
    if (isMissingTable(err)) {
      unavailableUntil = Date.now() + UNAVAILABLE_RECHECK_MS;
      return null;
    }
    throw err;
  }
  let billing: string | null = null;
  let store: string | null = null;
  const budgets = new Map<number, number | null>();
  for (const r of rows) {
    if (r.k === "billing") billing = r.v;
    else if (r.k === "billing_store") store = r.v;
    else if (r.k.startsWith("budget:")) budgets.set(Number(r.k.slice(7)), num(r.v));
  }
  if (billing == null || store == null) {
    unavailableUntil = Date.now() + UNAVAILABLE_RECHECK_MS;
    return null;
  }
  return { billing, store, budgets };
}

async function readBudgets(ids: number[]): Promise<Map<number, number | null>> {
  const out = new Map<number, number | null>();
  if (ids.length === 0) return out;
  const rows = await getSql()<Array<{ id: string; u: string | null }>>`
    SELECT id::text AS id, budget_used::text AS u FROM billing_platform_offers WHERE id = ANY(${ids})
  `;
  for (const r of rows) out.set(Number(r.id), num(r.u));
  return out;
}

function withFreshBudgets(
  offers: PlatformOfferRow[],
  budgets: ReadonlyMap<number, number | null>
): PlatformOfferRow[] {
  let changed = false;
  const out = offers.map((o) => {
    if (!budgets.has(o.id)) return o;
    const used = budgets.get(o.id) ?? null;
    if (used === o.budgetUsed) return o;
    changed = true;
    return { ...o, budgetUsed: used };
  });
  return changed ? out : offers;
}

/* ─── Entry point ──────────────────────────────────────────────────────────── */

async function legacy(db: Db, opts: LoadBillingQuoteConfigOptions, serviceType: string): Promise<BillingQuoteConfig> {
  const useCache = opts.useCache !== false && opts.legacyCache !== false;
  const datasetP = (async () => {
    const version = await getRulesetVersion(db);
    const key = billingDatasetCacheKey(version, opts.merchantStoreId, opts.couponCode, serviceType);
    let ds = useCache ? getCachedBillingDataset(key) : null;
    if (!ds) {
      ds = await loadBillingDatasetUncached(db, {
        merchantStoreId: opts.merchantStoreId,
        couponCode: opts.couponCode,
        serviceType,
        ...(opts.userId != null && opts.userId > 0 ? { userId: opts.userId } : {}),
      } as Parameters<typeof loadBillingDatasetUncached>[1] & { userId?: number });
      if (useCache) setCachedBillingDataset(key, ds);
    }
    return ds;
  })();
  const [dataset, deliveryChargeEnabled, inactiveFeeRules] = await Promise.all([
    datasetP,
    opts.feeGates ? isDeliveryFeeChargeEnabled(db, serviceType) : Promise.resolve(null),
    opts.feeGates ? loadInactiveFeeRules(db, serviceType) : Promise.resolve(null),
  ]);
  return { dataset, deliveryChargeEnabled, inactiveFeeRules, source: "legacy" };
}

const cacheOpts = { ttlSec: SNAPSHOT_TTL_SEC, l1TtlMs: SNAPSHOT_L1_TTL_MS, redis: false, family: "billing" } as const;

/**
 * The billing dataset (and optionally the fee gates) for one bill. Same shape
 * and values as loadBillingDatasetUncached for the same database state.
 */
export async function loadBillingQuoteConfig(db: Db, opts: LoadBillingQuoteConfigOptions): Promise<BillingQuoteConfig> {
  const serviceType = (opts.serviceType ?? "FOOD").trim().toUpperCase();
  if (opts.useCache === false || !billingConfigSnapshotEnabled()) return legacy(db, opts, serviceType);

  const askedBudgets = latestGlobal?.budgetOfferIds ?? [];
  const counters = await readCounters(askedBudgets);
  if (!counters) return legacy(db, opts, serviceType);

  // Counters first, then the snapshot: a snapshot never claims a newer counter than it saw.
  let loadedHere = false;
  const global = await getOrLoad(
    `${KEY_PREFIX}g:${counters.billing}`,
    async () => {
      loadedHere = true;
      return loadGlobalSnapshot(db, counters.billing);
    },
    cacheOpts
  );
  if (!global) return legacy(db, opts, serviceType);
  latestGlobal = global;

  const storeId = opts.merchantStoreId;
  const withOffers = serviceType === "FOOD";
  const couponP = loadCouponByCode(db, opts.couponCode, serviceType);
  const storeP: Promise<StoreSnapshot | null> =
    storeId > 0
      ? getOrLoad(
          `${KEY_PREFIX}s:${counters.store}:${storeId}:${withOffers ? 1 : 0}`,
          () => loadStoreSnapshot(db, storeId, withOffers),
          cacheOpts
        ).catch(() => null)
      : Promise.resolve({ offers: [], overrides: null });
  // Budgets of offers the counter read did not cover (first use of a new snapshot loaded elsewhere).
  const missing = loadedHere ? [] : global.budgetOfferIds.filter((id) => !counters.budgets.has(id));
  const [coupon, storeSnap, extraBudgets] = await Promise.all([couponP, storeP, readBudgets(missing)]);

  const d = deriveForService(global, serviceType);
  let platformOffers = d.platformOffers;
  if (!loadedHere) {
    const budgets = extraBudgets.size === 0 ? counters.budgets : new Map([...counters.budgets, ...extraBudgets]);
    platformOffers = withFreshBudgets(platformOffers, budgets);
  }

  let merchantOffers: MerchantOfferRow[] = [];
  let merchantOverrides: Record<string, unknown> | null = null;
  if (storeSnap) {
    const now = Date.now();
    merchantOffers = storeSnap.offers.filter((o) => o.from <= now && o.till >= now).map((o) => o.row);
    merchantOverrides = storeSnap.overrides;
  } else if (storeId > 0) {
    // A store read failed (not cached): the previous soft-fail behaviour for this request.
    const ov = await loadMerchantBillingOverrides(db, storeId);
    merchantOverrides = (ov.row?.overrides as Record<string, unknown> | null) ?? null;
    if (withOffers) {
      try {
        const mo = await loadMerchantOfferDbRows(db, storeId, { validAt: new Date() });
        const ids = await loadMerchantOfferApplicabilityIds(mo.map((r) => Number(r.id)).filter((id) => id > 0));
        merchantOffers = mo.map((r) => mapMerchantOfferRow(r, ids));
      } catch {
        merchantOffers = [];
      }
    }
  }

  let merchantOfferUsagesByUser: Map<number, number> | undefined;
  if (opts.userId != null && opts.userId > 0 && merchantOffers.length > 0) {
    merchantOfferUsagesByUser = await loadMerchantOfferUsagesByUser(
      db,
      opts.userId,
      merchantOffers.map((o) => o.id)
    );
  }

  const dataset: BillingDataset = {
    rulesetVersion: global.rulesetVersion,
    rules: d.rules,
    deliverySlabs: global.deliverySlabs,
    packagingSlabs: global.packagingSlabs,
    deliveryRateCards: d.deliveryRateCards,
    platformOffers,
    merchantOffers,
    taxConfigs: d.taxConfigs,
    merchantOverrides,
    coupon,
    merchantOfferUsagesByUser,
  };
  return {
    dataset,
    deliveryChargeEnabled: opts.feeGates ? d.deliveryChargeEnabled : null,
    inactiveFeeRules: opts.feeGates ? d.inactiveFeeRules : null,
    source: "snapshot",
  };
}

/** Drop this process's snapshots (also run by clearBillingRuleCache). */
export async function clearBillingQuoteConfigSnapshots(): Promise<void> {
  latestGlobal = null;
  await invalidateL1Prefix(KEY_PREFIX).catch(() => undefined);
}

onBillingRuleCacheClear(() => {
  void clearBillingQuoteConfigSnapshots();
});

/** Test helper: snapshots, availability memo and the legacy cache. */
export function __resetBillingQuoteConfigForTests(): void {
  latestGlobal = null;
  unavailableUntil = 0;
  void invalidateL1Prefix(KEY_PREFIX).catch(() => undefined);
}
