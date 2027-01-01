/**
 * Has the backend already paid this rider for this order automatically?
 *
 * The backend posts a delivered order's rider earning as wallet_ledger rows
 * with these references (credit-rider-order-on-delivered.ts / the post-paid
 * settlement engine). A manual credit request linked to an order that already
 * has one would pay the rider twice, so the dashboard refuses to create or
 * approve it; a general adjustment (no order) remains possible.
 *
 * Keep in step with automaticEarningRefs() in
 * backend/src/lib/credit-rider-order-on-delivered.ts.
 */
import { sql as dsql } from "drizzle-orm";
import { ledgerRowBelongsToOrderSql } from "./ledger-order-match";

export function automaticEarningRefsForOrder(orderCoreId: number): string[] {
  return [
    `rider_earn:delivery:${orderCoreId}`,
    `rider_earn:tip:${orderCoreId}`,
    `rider_earn:dyn:${orderCoreId}`,
    `parcel_cash_settle:${orderCoreId}`,
    `ride_cash_settle:${orderCoreId}`,
  ];
}

export type AutomaticEarning = { refs: string[]; creditTotal: number };

type Executor = {
  execute: (query: ReturnType<typeof dsql>) => Promise<unknown>;
};

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
}

/** Automatic earning rows for (rider, order); null when there are none. */
export async function findAutomaticEarningForOrder(
  db: Executor,
  riderId: number,
  orderCoreId: number
): Promise<AutomaticEarning | null> {
  const refs = automaticEarningRefsForOrder(orderCoreId);
  const result = await db.execute(dsql`
    SELECT ref, entry_type::text AS entry_type, amount::text AS amount
    FROM wallet_ledger
    WHERE rider_id = ${riderId}
      AND ref IN (${dsql.join(refs.map((r) => dsql`${r}`), dsql`, `)})
      AND ${ledgerRowBelongsToOrderSql(orderCoreId)}
  `);
  const rows = rowsOf(result);
  if (rows.length === 0) return null;
  let creditTotal = 0;
  for (const r of rows) {
    if (String(r.entry_type) === "earning") creditTotal += Number(r.amount) || 0;
  }
  return {
    refs: rows.map((r) => String(r.ref)),
    creditTotal: Math.round(creditTotal * 100) / 100,
  };
}

export function automaticEarningConflictMessage(found: AutomaticEarning): string {
  return (
    "This order's rider earning was already credited automatically" +
    (found.creditTotal > 0 ? ` (₹${found.creditTotal.toFixed(2)})` : "") +
    ". Linking a manual credit to it would pay the rider twice. " +
    "If an extra amount is intended, create the request without an order (general adjustment)."
  );
}
