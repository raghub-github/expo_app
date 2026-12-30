import type { Sql } from "postgres";

/**
 * Manual KOT print audit (Merchant App "Print KOT" button).
 *
 * The caller has already checked that the merchant may act on `storeId`. This function adds
 * the order half of that check: the order must belong to the same store, otherwise nothing
 * is written. Without it a merchant could bump another store's print counter and write an
 * audit row that pairs their store with someone else's order.
 */
export type KotPrintAuditInput = {
  storeId: number;
  /** orders_core.id — the id the Merchant App sends as `order_id`. */
  orderCoreId: number;
  kotNumber?: string | null;
  printedBy?: string | null;
  printChannel?: string | null;
};

export type KotPrintAuditResult =
  | { ok: true; recorded: boolean }
  | { ok: false; status: 404; error: "order_not_found" };

/** True when orders_core row `orderCoreId` belongs to merchant store `storeId`. */
export async function orderBelongsToStore(sql: Sql, storeId: number, orderCoreId: number): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM orders_core
    WHERE id = ${orderCoreId} AND merchant_store_id = ${storeId}
    LIMIT 1
  `;
  return rows.length > 0;
}

export async function recordMerchantKotPrintAudit(sql: Sql, input: KotPrintAuditInput): Promise<KotPrintAuditResult> {
  const { storeId, orderCoreId } = input;
  if (!(await orderBelongsToStore(sql, storeId, orderCoreId))) {
    return { ok: false, status: 404, error: "order_not_found" };
  }
  const tokRows = await sql`
    SELECT id, kot_number, kot_version
    FROM order_pickup_tokens
    WHERE order_id = ${orderCoreId}
    LIMIT 1
  `;
  const tok = tokRows[0] as { id: number; kot_number: string | null; kot_version: number | null } | undefined;
  if (!tok?.id) return { ok: true, recorded: false };
  await sql`
    UPDATE order_pickup_tokens
    SET last_kot_printed_at = now(),
        kot_print_count = COALESCE(kot_print_count, 0) + 1,
        updated_at = now()
    WHERE id = ${tok.id}
  `;
  await sql`
    INSERT INTO order_kot_print_events (
      order_id, store_id, token_id, kot_number, printed_by, print_channel, kot_version
    )
    VALUES (
      ${orderCoreId},
      ${storeId},
      ${tok.id},
      ${input.kotNumber ?? tok.kot_number ?? null},
      ${(input.printedBy ?? "merchant_app").slice(0, 64)},
      ${(input.printChannel ?? "expo_print").slice(0, 64)},
      ${Number(tok.kot_version ?? 1) || 1}
    )
  `;
  return { ok: true, recorded: true };
}
