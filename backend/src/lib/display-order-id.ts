/**
 * Public id shown to customers.
 * First candidates are orders_core.formatted_order_id, then other formatted copies.
 * Never prefer the raw orders_core.order_id (GM…) when a formatted id exists.
 */
export function pickFormattedOrderId(
  rawOrderId: string | null | undefined,
  ...formatted: Array<string | null | undefined>
): string {
  const raw = (rawOrderId ?? "").trim();
  const vals = formatted
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter((v) => v.length > 0);
  const fromCore = vals.find((v) => v.toUpperCase() !== raw.toUpperCase());
  if (fromCore) return fromCore;
  return vals[0] || raw;
}
