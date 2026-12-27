/**
 * Schema probe for the snapshot writes inside order placement (finalisation).
 *
 * The writers below run inside the placement transaction and must not fail the order when
 * the backend is deployed ahead of a migration. Production has every table and column, so
 * the probe (one catalog read per process per 60 s) says "present" and each write runs
 * directly: no savepoint, no extra statement. A known-missing object is skipped; when the
 * probe itself fails, the write runs in a savepoint (lib/pg-soft-write.ts).
 *
 *   ctmRows          merchant_ctm_pricing_snapshot          (0411)     writeMerchantCtmPricingSnapshots
 *   precision        orders_core.merchant_precision_discount (0412)
 *   breakdown        order_settlement_breakdown + columns    (0380, 0381, 0559)
 *   totalCtm         orders_core.total_ctm
 *   itemCommission   order_item_commission_snapshots        (0227)     writeOrderItemCommissionSnapshots
 *   addonCommission  order_item_addon_commission_snapshots  (0236)     writeOrderAddonCommissionSnapshots
 */
import { createSchemaProbe } from "../../lib/pg-soft-write.js";

/** Every column upsertSettlementBreakdownFromCtm writes or reads. */
export const SETTLEMENT_BREAKDOWN_COLUMNS = [
  "order_id",
  "item_total",
  "packaging_charge",
  "merchant_gross",
  "commission_percentage",
  "coupon_offer_discount",
  "percentage_flat_offer_discount",
  "combo_offer_discount",
  "free_delivery_offer_discount",
  "promo_discount",
  "other_restaurant_discount",
  "fulfillment_status",
  "calculation_version",
  "company_funded_discount",
  "platform_merchant_share",
  "platform_company_share",
  "platform_discount_total",
  "settled",
  "updated_at",
] as const;

export const orderSnapshotSchema = createSchemaProbe("order-snapshots", {
  ctmRows: { table: "merchant_ctm_pricing_snapshot" },
  precision: { table: "orders_core", columns: ["merchant_precision_discount"] },
  breakdown: { table: "order_settlement_breakdown", columns: SETTLEMENT_BREAKDOWN_COLUMNS },
  totalCtm: { table: "orders_core", columns: ["total_ctm"] },
  itemCommission: { table: "order_item_commission_snapshots" },
  addonCommission: { table: "order_item_addon_commission_snapshots" },
});
