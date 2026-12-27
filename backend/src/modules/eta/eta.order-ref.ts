/**
 * Resolve ETA order refs to orders_core rows / canonical orders_core.order_id (GM…).
 * Accepts GM… (order_id), GMF… (formatted_order_id, also case-insensitively) or numeric orders_core.id.
 *
 * A ref names the rows where
 *   order_id = ref OR formatted_order_id = ref OR id::text = ref        (exact step)
 * and, only when the exact step finds nothing,
 *   UPPER(TRIM(COALESCE(formatted_order_id, ''))) = UPPER(ref)          (fallback)
 * The exact step uses the unique indexes on order_id and formatted_order_id and the primary key
 * (`id::text = ref` is written `id = ref::bigint`, only for refs that are a bigint's text form).
 */
import type { Sql } from "postgres";
import { getSql } from "../../db/client.js";

export type EtaOrderRefRow = { id: string | number; order_id: string | null };

/** $1 ref, $2 limit. */
export const ETA_ORDER_REF_EXACT_SQL =
  "SELECT id, order_id FROM orders_core WHERE order_id = $1 OR formatted_order_id = $1 LIMIT $2";
/** $1 ref, $2 the ref as a bigint (its canonical text form), $3 limit. */
export const ETA_ORDER_REF_EXACT_WITH_ID_SQL =
  "SELECT id, order_id FROM orders_core WHERE order_id = $1 OR formatted_order_id = $1 OR id = $2::bigint LIMIT $3";
/** $1 ref, $2 limit. No index: runs only when the exact step found nothing. */
export const ETA_ORDER_REF_FALLBACK_SQL =
  "SELECT id, order_id FROM orders_core WHERE UPPER(TRIM(COALESCE(formatted_order_id, ''))) = UPPER($1) LIMIT $2";

/** The ref as the ETA routes read it: a leading '#' dropped, then trimmed; null when empty. */
export function normalizeEtaOrderRef(orderRef: string): string | null {
  const trimmed = String(orderRef ?? "")
    .replace(/^#/, "")
    .trim();
  return trimmed || null;
}

const BIGINT_MAX = 9223372036854775807n;
const BIGINT_MIN = -9223372036854775808n;

/**
 * The ref when it is exactly the text form of a bigint (`id::text` can equal it), else null.
 * "0123", "+5", "1e3" or out-of-range numbers can never equal `id::text`.
 */
export function bigintTextRef(ref: string): string | null {
  if (!/^(0|-?[1-9][0-9]{0,18})$/.test(ref)) return null;
  const n = BigInt(ref);
  return n >= BIGINT_MIN && n <= BIGINT_MAX ? ref : null;
}

/** orders_core rows an ETA order ref names (see the module comment), at most `limit`. */
export async function findEtaOrderRows(sql: Sql, orderRef: string, limit: number): Promise<EtaOrderRefRow[]> {
  const ref = normalizeEtaOrderRef(orderRef);
  if (!ref) return [];
  const asId = bigintTextRef(ref);
  const exact = asId
    ? await sql.unsafe<EtaOrderRefRow[]>(ETA_ORDER_REF_EXACT_WITH_ID_SQL, [ref, asId, limit])
    : await sql.unsafe<EtaOrderRefRow[]>(ETA_ORDER_REF_EXACT_SQL, [ref, limit]);
  if (exact.length > 0) return [...exact];
  return [...(await sql.unsafe<EtaOrderRefRow[]>(ETA_ORDER_REF_FALLBACK_SQL, [ref, limit]))];
}

export async function resolveCanonicalOrderIdText(
  orderRef: string
): Promise<string | null> {
  const rows = await findEtaOrderRows(getSql(), orderRef, 1);
  const id = rows[0]?.order_id?.trim();
  return id || null;
}
