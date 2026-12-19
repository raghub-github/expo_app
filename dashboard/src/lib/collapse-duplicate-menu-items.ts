import type postgres from "postgres";
import { itemNameMatchKey } from "@/lib/menu-xlsx-import";

type SqlLike = postgres.Sql | postgres.TransactionSql;

/**
 * Schema changes belong in migrations (0656), not on the menu request path.
 * Kept as a no-op so existing callers do not issue CREATE/DROP INDEX.
 */
export function ensureMenuItemNameUniquePerCategory(_sql: SqlLike): Promise<void> {
  return Promise.resolve();
}

/**
 * Soft-delete extra live items that share a canonical name in the same category
 * (e.g. "Chowmein Roll" / "Chowmein Rolls"). The same name in another category is kept.
 * Keeps the oldest row (lowest id) in each group.
 */
export async function collapseDuplicateMenuItems(sql: SqlLike, storeId: number): Promise<number> {
  const rows = await sql<{ id: number; item_name: string; category_id: number | null }[]>`
    SELECT id, item_name, category_id
    FROM merchant_menu_items
    WHERE store_id = ${storeId}
      AND COALESCE(is_deleted, FALSE) = FALSE
    ORDER BY id ASC
  `;
  const extras: number[] = [];
  const keepByKey = new Map<string, number>();
  for (const row of rows) {
    const nameKey = itemNameMatchKey(String(row.item_name ?? ""));
    if (!nameKey) continue;
    const key = `${row.category_id ?? 0}::${nameKey}`;
    if (!keepByKey.has(key)) {
      keepByKey.set(key, Number(row.id));
    } else {
      extras.push(Number(row.id));
    }
  }
  if (extras.length === 0) return 0;
  await sql`
    UPDATE merchant_menu_items
    SET is_deleted = TRUE, is_active = FALSE, updated_at = NOW()
    WHERE store_id = ${storeId}
      AND id IN ${sql(extras)}
  `;
  return extras.length;
}
