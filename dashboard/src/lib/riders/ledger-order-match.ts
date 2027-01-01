/**
 * Does a wallet_ledger row really belong to this order?
 *
 * Automatic earning rows are found by reference (rider_earn:delivery:<orders_core.id>).
 * orders_core ids were reused once (test data was cleared and the sequence restarted), so
 * an old row can carry the internal number of a newer order. Each automatic row also
 * records the order's public number (metadata.orderIdText, e.g. "GM90000002"), which is
 * never reused: when both are known and differ, the row belongs to another order.
 *
 * Keep in step with backend/src/lib/rider-ledger-order-match.ts.
 */
import { sql as dsql, type SQL } from "drizzle-orm";

export function ledgerRowBelongsToOrder(
  ledgerMetadata: unknown,
  orderIdText: string | null | undefined
): boolean {
  const meta =
    ledgerMetadata != null && typeof ledgerMetadata === "object" && !Array.isArray(ledgerMetadata)
      ? (ledgerMetadata as Record<string, unknown>)
      : null;
  const rowText = typeof meta?.orderIdText === "string" ? meta.orderIdText.trim() : "";
  const orderText = (orderIdText ?? "").trim();
  return !rowText || !orderText || rowText === orderText;
}

/** SQL form of ledgerRowBelongsToOrder for wallet_ledger rows, given orders_core.id. */
export function ledgerRowBelongsToOrderSql(orderCoreId: number): SQL {
  return dsql`(
    metadata->>'orderIdText' IS NULL
    OR metadata->>'orderIdText' = COALESCE(
      (SELECT NULLIF(btrim(c.order_id), '') FROM orders_core c WHERE c.id = ${orderCoreId}),
      metadata->>'orderIdText'
    )
  )`;
}
