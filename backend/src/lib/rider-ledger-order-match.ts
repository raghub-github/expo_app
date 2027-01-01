/**
 * Does a wallet_ledger row really belong to this order?
 *
 * Automatic earning rows are found by reference (rider_earn:delivery:<orders_core.id>).
 * orders_core ids were reused once (test data was cleared and the sequence restarted), so
 * an old row can carry the internal number of a newer order. The "already posted" checks
 * then treated two later deliveries as paid and posted nothing for them. Each automatic
 * row also records the order's public number (metadata.orderIdText, e.g. "GM90000002"),
 * which is never reused: when both are known and differ, the row is another order's.
 *
 * Keep in step with dashboard/src/lib/riders/ledger-order-match.ts.
 */
export function ledgerRowBelongsToOrder(
  rowOrderIdText: string | null | undefined,
  orderIdText: string | null | undefined,
): boolean {
  const row = (rowOrderIdText ?? "").trim();
  const order = (orderIdText ?? "").trim();
  return !row || !order || row === order;
}

export function ledgerRefConflictMessage(ref: string, rowOrderIdText: string | null): string {
  return (
    `ledger reference ${ref} already belongs to another order` +
    `${rowOrderIdText ? ` (${rowOrderIdText})` : ""}; nothing was posted for this order`
  );
}
