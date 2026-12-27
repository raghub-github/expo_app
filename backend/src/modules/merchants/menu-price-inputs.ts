/**
 * Customer menu prices: their inputs, and when those inputs last changed.
 *
 * A customer's menu price depends on more than the menu rows: the store's
 * commission, its item offers and the platform flash sales that include it,
 * several of which start and end on a schedule without any row being written.
 * The menu version (ETag, /menu/version, /menu/delta) used to track only the
 * menu and store rows, so a cached menu could keep an old price (F-29 / U-18).
 *
 * getMenuPriceInputs(storePk)
 *   One load of the inputs, shared by the menu version and the menu pricing so
 *   the two always agree: authoritative commission percent, the store's offers,
 *   and its active flash sales (before per-customer filtering). Memoised for
 *   MEMO_MS per process (single-flight), so a burst of menu opens costs one load,
 *   and never past the next moment an offer's recurring window (store local
 *   time, Asia/Kolkata) or a flash sale opens or closes — the fingerprint, and so
 *   the menu version and ETag, change at that moment on every instance.
 *   `fingerprint` hashes exactly what the pricer reads (see
 *   itemPricingOfferSignature / flashSaleMenuSignature): offer usage counters
 *   and flash budgets are not in it, because they change on every order without
 *   changing a displayed price.
 *
 * settleMenuPriceChangedAtMs(storePk, fingerprint, stored)
 *   store_menu_price_versions (migration 0662) keeps, per store, the last
 *   fingerprint and when it changed. Compare-and-set: every instance agrees on
 *   one change time, and a check that finds the same fingerprint writes nothing.
 *
 * customerFlashChangedAtMs(customerPk, storePk)
 *   A flash sale the customer has already used at this store no longer shows its
 *   price to them; the last change to their redemptions there moves their own
 *   menu version.
 *
 * Kill switch: MENU_PRICE_VERSION=off leaves price inputs out of the menu
 * version (the behaviour before F-29 was fixed). Menu prices are still computed
 * from fresh inputs either way.
 */
import { createHash } from "node:crypto";
import { getSql } from "../../db/client.js";
import { resolveStoreCommission } from "../commission/commission.resolver.js";
import { itemPricingOfferSignature } from "../pricing/canonicalItemPricing.js";
import { loadMerchantOffersForPricing } from "../pricing/loadMerchantOffersForPricing.js";
import { flashSaleMenuSignature } from "../billing/flashSale.js";
import { msUntilMerchantOfferScheduleChange } from "../billing/merchantOfferSchedule.js";
import {
  loadActiveFoodFlashSalesForStore,
  usedFoodFlashOfferIdsForCustomerStore,
} from "../billing/flashSaleRedemption.service.js";
import type { MerchantOfferRow, PlatformOfferRow } from "../billing/types.js";

export const MENU_PRICE_INPUTS_MEMO_MS = 2_000;

export function menuPriceVersionEnabled(): boolean {
  const v = (process.env.MENU_PRICE_VERSION ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}
const MEMO_MAX_STORES = 2_000;
/** Bump when the fingerprint's shape changes, so every store records one change. */
const FINGERPRINT_SCHEMA = 1;

export type MenuPriceInputs = {
  commissionPercent: number;
  offers: MerchantOfferRow[];
  /** Active flash sales for the store, before removing those a customer already used. */
  flashShared: PlatformOfferRow[];
  fingerprint: string;
};

const memo = new Map<number, { inputs: MenuPriceInputs; expiresAt: number }>();
const inflight = new Map<number, Promise<MenuPriceInputs>>();

export function __resetMenuPriceInputsForTests(): void {
  memo.clear();
  inflight.clear();
}

export function menuPriceFingerprint(input: {
  commissionPercent: number;
  offers: MerchantOfferRow[];
  flashShared: PlatformOfferRow[];
  now?: Date;
}): string {
  const payload = [
    FINGERPRINT_SCHEMA,
    input.commissionPercent,
    itemPricingOfferSignature(input.offers, input.now ?? new Date()),
    flashSaleMenuSignature(input.flashShared),
  ];
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 32);
}

/**
 * When memoised inputs must be reloaded: MEMO_MS after loading, or sooner if an
 * offer window or a flash sale opens or closes before then.
 */
export function menuPriceInputsExpiresAt(
  inputs: Pick<MenuPriceInputs, "offers" | "flashShared">,
  loadedAtMs: number,
): number {
  let expiresAt = loadedAtMs + MENU_PRICE_INPUTS_MEMO_MS;
  const scheduleMs = msUntilMerchantOfferScheduleChange(inputs.offers, new Date(loadedAtMs));
  if (scheduleMs != null) expiresAt = Math.min(expiresAt, loadedAtMs + scheduleMs);
  for (const f of inputs.flashShared) {
    for (const d of [f.startsAt, f.endsAt]) {
      const t = d instanceof Date ? d.getTime() : NaN;
      if (Number.isFinite(t) && t > loadedAtMs) expiresAt = Math.min(expiresAt, t + 1);
    }
  }
  return expiresAt;
}

async function loadInputs(storePk: number): Promise<MenuPriceInputs> {
  // One after another on purpose: keeps this path to one database connection
  // at a time (DB-01 in docs/customer-app-optimization).
  const commission = await resolveStoreCommission(storePk, { authoritative: true });
  const offers = await loadMerchantOffersForPricing(storePk);
  const flashShared = await loadActiveFoodFlashSalesForStore(storePk, null);
  const commissionPercent = Number(commission.percent);
  return {
    commissionPercent,
    offers,
    flashShared,
    fingerprint: menuPriceFingerprint({ commissionPercent, offers, flashShared }),
  };
}

/** The store's price inputs: at most MENU_PRICE_INPUTS_MEMO_MS old, never across a schedule change. */
export async function getMenuPriceInputs(storePk: number): Promise<MenuPriceInputs> {
  const hit = memo.get(storePk);
  if (hit && Date.now() < hit.expiresAt) return hit.inputs;
  const running = inflight.get(storePk);
  if (running) return running;
  const p = loadInputs(storePk)
    .then((inputs) => {
      memo.delete(storePk);
      memo.set(storePk, { inputs, expiresAt: menuPriceInputsExpiresAt(inputs, Date.now()) });
      if (memo.size > MEMO_MAX_STORES) {
        const oldest = memo.keys().next();
        if (!oldest.done) memo.delete(oldest.value);
      }
      return inputs;
    })
    .finally(() => inflight.delete(storePk));
  inflight.set(storePk, p);
  return p;
}

/** Flash sales priced for `customerId`: the shared list minus offers they already used here. */
export async function flashOffersForCustomer(
  inputs: MenuPriceInputs,
  storePk: number,
  customerId: number | null | undefined,
): Promise<PlatformOfferRow[]> {
  if (customerId == null || !(customerId > 0) || inputs.flashShared.length === 0) return inputs.flashShared;
  const used = await usedFoodFlashOfferIdsForCustomerStore(
    customerId,
    storePk,
    inputs.flashShared.map((o) => o.id),
  );
  return used.size === 0 ? inputs.flashShared : inputs.flashShared.filter((o) => !used.has(o.id));
}

function isUndefinedTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

/**
 * When the store's price fingerprint last changed (epoch ms). Records a new
 * fingerprint with a strictly increasing time; returns the stored time when
 * the fingerprint is unchanged or another instance recorded it first.
 */
export async function settleMenuPriceChangedAtMs(
  storePk: number,
  fingerprint: string,
  stored: { fingerprint: string | null; changedAtMs: number },
): Promise<number> {
  if (stored.fingerprint === fingerprint) return stored.changedAtMs;
  const pg = getSql();
  const rows = await pg<{ ms: string }[]>`
    INSERT INTO store_menu_price_versions AS v (store_id, fingerprint, changed_at)
    VALUES (${storePk}, ${fingerprint}, clock_timestamp())
    ON CONFLICT (store_id) DO UPDATE
      SET fingerprint = EXCLUDED.fingerprint,
          changed_at = GREATEST(clock_timestamp(), v.changed_at + interval '1 millisecond')
      WHERE v.fingerprint IS DISTINCT FROM EXCLUDED.fingerprint
    RETURNING (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms
  `;
  if (rows[0]) return Number(rows[0].ms);
  // Same fingerprint already stored by another instance: use its time.
  const [row] = await pg<{ ms: string }[]>`
    SELECT (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms
    FROM store_menu_price_versions WHERE store_id = ${storePk}
  `;
  return Number(row?.ms ?? 0) || 0;
}

/** Last change to the customer's flash-sale redemptions at the store (epoch ms; 0 when none). */
export async function customerFlashChangedAtMs(customerPk: number, storePk: number): Promise<number> {
  if (!(customerPk > 0) || !(storePk > 0)) return 0;
  try {
    const [row] = await getSql()<{ ms: string | null }[]>`
      SELECT (EXTRACT(EPOCH FROM MAX(GREATEST(created_at, updated_at, applied_at, consumed_at, cancelled_at, refunded_at))) * 1000)::bigint::text AS ms
      FROM flash_sale_redemptions
      WHERE customer_id = ${customerPk} AND store_id = ${storePk}
    `;
    return Number(row?.ms ?? 0) || 0;
  } catch (err) {
    if (isUndefinedTable(err)) return 0;
    throw err;
  }
}

/**
 * Menu ETag. Signed-in customers get their own tag (a short hash of their id),
 * so a menu cached for one account or for a signed-out session never
 * revalidates as another account's: the body carries personal fields.
 */
export function menuEtag(storeId: string, menuVersion: number, customerPk: number | null | undefined): string {
  if (customerPk == null || !(customerPk > 0)) return `"gm-menu-${storeId}-${menuVersion}"`;
  const tag = createHash("sha256").update(`gm-menu-etag:${customerPk}`).digest("hex").slice(0, 10);
  return `"gm-menu-${storeId}-${menuVersion}-u${tag}"`;
}
