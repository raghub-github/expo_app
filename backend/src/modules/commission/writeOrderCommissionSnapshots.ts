/**
 * Writes one row per order_item into order_item_commission_snapshots, locking
 * the resolved commission %, the merchant's payout, the customer-visible price,
 * and the platform earning for each line.
 *
 * Why this exists:
 *   Future commission rule changes must never retroactively change the
 *   economics of a placed order. The billingSnapshot JSON on orders_core
 *   captures *something*, but a structured per-line snapshot is required by
 *   settlement/reporting queries which JOIN rather than parse JSON.
 *
 * Note on semantics of input `customerVisiblePerUnit`:
 *   By the time finalizeOrder runs, the value in items[i].basePrice is what
 *   the customer saw when they added the item to cart (the commission-included
 *   selling_price returned by the menu API). We treat it as customer_visible
 *   and compute the merchant base by working the formula backwards. This keeps
 *   the snapshot consistent with what the customer was charged even if rules
 *   shift between cart and finalize.
 */

import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { resolveStoreCommission, type ResolvedCommission } from "./commission.resolver.js";
import { orderSnapshotSchema } from "./orderSnapshotSchema.js";

type ItemForSnapshot = {
  /** order_id text (e.g. GM10000001) — used to look up the inserted order's PK */
  orderIdText: string;
  /** the BIGINT PK returned by orders_core_items.insert(...).returning({ id }) */
  orderItemId: number;
  /** Per-unit customer-visible price (this is what items[i].basePrice carries today) */
  customerVisiblePerUnitRupees: number;
  /** quantity for this item line */
  quantity: number;
};

export async function resolveOrdersCorePk(
  tx: PostgresJsDatabase<Record<string, unknown>>,
  orderIdText: string,
): Promise<number | null> {
  const rows = await tx.execute(
    sql`SELECT id FROM orders_core WHERE order_id = ${orderIdText} LIMIT 1`,
  );
  const orderRow = (rows as unknown as Array<{ id: number | string }>)[0];
  if (!orderRow) return null;
  const n = Number(orderRow.id);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function writeOrderItemCommissionSnapshots(
  tx: PostgresJsDatabase<Record<string, unknown>>,
  storeId: number,
  items: ItemForSnapshot[],
  orderIdNumOverride?: number,
  /** Pre-resolved outside db.transaction() to avoid a second pool connection mid-txn. */
  commissionOverride?: ResolvedCommission | null,
): Promise<void> {
  if (items.length === 0) return;
  const commission = commissionOverride ?? (await resolveStoreCommission(storeId, { authoritative: true }));
  const pct = commission.percent;
  // If somehow commission resolved to 100% (invalid) we skip writing and let
  // upstream alert us — better to drop the snapshot than insert nonsense.
  if (!Number.isFinite(pct) || pct < 0 || pct >= 100) {
    console.warn(`[commission] resolver returned invalid percent ${pct} for store ${storeId} — skipping snapshot`);
    return;
  }

  let orderIdNum: number | null =
    orderIdNumOverride != null && orderIdNumOverride > 0 ? orderIdNumOverride : null;
  if (orderIdNum == null) {
    const orderText = items[0]!.orderIdText;
    orderIdNum = await resolveOrdersCorePk(tx, orderText);
  }
  if (orderIdNum == null || orderIdNum <= 0) {
    console.warn(`[commission] orders_core row missing — skipping item snapshot`);
    return;
  }

  // Guarded by orderSnapshotSchema ("itemCommission"). In production the table exists: the
  // inserts run directly (no savepoint, no extra statement) and any error fails the order
  // with its own code. Table known missing (0227 not applied): skipped, the order is placed
  // without snapshots. Probe failed: one savepoint, 42P01 tolerated. Before, a caught 42P01
  // was never matched (drizzle puts the code on err.cause) and, inside finalisation, would
  // have aborted the transaction anyway.
  const r = await orderSnapshotSchema.write(tx, "itemCommission", ["42P01"], async (scope) => {
    for (const it of items) {
      const customer = it.customerVisiblePerUnitRupees;
      if (!Number.isFinite(customer) || customer <= 0) continue;
      // merchant_base = customer * (100 - pct) / 100
      const merchantBaseRupees = (customer * (100 - pct)) / 100;
      const platformEarningRupees = customer - merchantBaseRupees;
      await scope.execute(sql`
        INSERT INTO order_item_commission_snapshots (
          order_id, order_item_id, store_id,
          merchant_base_price, commission_percent,
          customer_visible_price, platform_earning,
          source_rule_kind, source_rule_id, source_plan_id, source_subscription_id
        ) VALUES (
          ${orderIdNum},
          ${it.orderItemId},
          ${storeId},
          ${merchantBaseRupees.toFixed(2)},
          ${pct.toFixed(2)},
          ${customer.toFixed(2)},
          ${platformEarningRupees.toFixed(2)},
          ${commission.sourceKind},
          ${commission.sourceRuleId},
          ${commission.sourcePlanId},
          ${commission.sourceSubscriptionId}
        )
      `);
    }
  });
  if (!r.ok) {
    console.warn(
      "[commission] order_item_commission_snapshots missing — apply 0227. Order placed without snapshot.",
    );
  }
}
