/**
 * Which menu items the merchant page should warm item options for: the first rows in
 * display order when the menu paints, then the rows that scroll into view.
 */
import type { MenuItem } from "@/services/merchant.service";
import { menuItemNeedsServerOptions } from "@/lib/menuItemFullConfigFallback";
import type { MerchantFlashListItem } from "../types";

/** Menu items a list row shows with an add button (out-of-stock rows excluded). */
export function menuItemsInRow(row: MerchantFlashListItem | null | undefined): MenuItem[] {
  if (!row) return [];
  switch (row.type) {
    case "menu_item":
      return [row.item];
    case "menu_masonry":
    case "featured_imaged_rail":
      return row.items;
    case "pairing_strip":
      return row.companions;
    case "past_orders":
      return row.items.map((p) => p.menuItem);
    case "combo_section":
      return row.combos.flatMap((c) => [c.item1, c.item2]);
    default:
      return [];
  }
}

/** The first `limit` items with options, in the order the rows are displayed. */
export function firstMenuItemsWithOptions(
  rows: readonly MerchantFlashListItem[],
  limit: number
): MenuItem[] {
  const out: MenuItem[] = [];
  if (limit <= 0) return out;
  for (const row of rows) {
    for (const item of menuItemsInRow(row)) {
      if (!item || !menuItemNeedsServerOptions(item)) continue;
      out.push(item);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Items with options in the given rows, in order. */
export function menuItemsWithOptionsInRows(
  rows: Iterable<MerchantFlashListItem | null | undefined>
): MenuItem[] {
  const out: MenuItem[] = [];
  for (const row of rows) {
    for (const item of menuItemsInRow(row)) {
      if (item && menuItemNeedsServerOptions(item)) out.push(item);
    }
  }
  return out;
}
