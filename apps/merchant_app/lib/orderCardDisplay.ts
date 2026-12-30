/** Max line items shown on outer order cards before "+N more". */
export const ORDER_CARD_MAX_VISIBLE_ITEMS = 3;

export function sliceOrderLineItems<T>(
  items: readonly T[] | null | undefined
): { visible: T[]; moreCount: number } {
  const list = Array.isArray(items) ? items : [];
  const visible = list.slice(0, ORDER_CARD_MAX_VISIBLE_ITEMS);
  return {
    visible,
    moreCount: Math.max(0, list.length - ORDER_CARD_MAX_VISIBLE_ITEMS),
  };
}
