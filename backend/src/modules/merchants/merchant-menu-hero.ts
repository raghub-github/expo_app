/**
 * Menu photo used as a store card's hero image on the customer store list.
 */
import { getSql } from "../../db/client.js";
import { toAbsoluteClientMediaUrl } from "../../utils/publicAttachmentUrl.js";

export function isBrandOrPlaceholderHeroUrl(url: string | null | undefined): boolean {
  const u = String(url ?? "").trim().toLowerCase();
  if (!u) return false;
  return (
    u.includes("partner-control") ||
    u.includes("partner_control") ||
    u.includes("mxappicon") ||
    u.includes("store_logo") ||
    u.includes("store-logo") ||
    u.includes("parent_logo") ||
    u.includes("merchant_logo") ||
    u.includes("/logo.") ||
    u.includes("default-banner") ||
    u.includes("default_banner") ||
    u.includes("placeholder")
  );
}

/**
 * One menu photo per store (absolute URL), skipping logos and placeholders. A failed
 * query throws, so a cache in front of it never stores a failure as "no photo".
 */
export async function loadStoreMenuHeroPhotos(storeInternalIds: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (storeInternalIds.length === 0) return out;
  const rows = (await getSql()`
    SELECT DISTINCT ON (m.store_id)
      m.store_id,
      COALESCE(
        NULLIF(TRIM(m.item_image_url), ''),
        (
          SELECT img.image_url FROM merchant_menu_item_images img
          WHERE img.menu_item_id = m.id AND img.is_primary = true
          ORDER BY img.id ASC LIMIT 1
        ),
        (
          SELECT img.image_url FROM merchant_menu_item_images img
          WHERE img.menu_item_id = m.id
          ORDER BY img.display_order ASC NULLS LAST, img.id ASC LIMIT 1
        )
      ) AS item_image_url
    FROM merchant_menu_items m
    WHERE m.store_id = ANY(${storeInternalIds}::int[])
      AND (m.is_deleted IS NULL OR m.is_deleted = false)
      AND COALESCE(m.is_active, true) = true
    ORDER BY
      m.store_id,
      (
        COALESCE(
          NULLIF(TRIM(m.item_image_url), ''),
          (SELECT img.image_url FROM merchant_menu_item_images img WHERE img.menu_item_id = m.id LIMIT 1)
        ) IS NOT NULL
      ) DESC,
      m.is_popular DESC NULLS LAST,
      m.is_recommended DESC NULLS LAST,
      m.id ASC
  `) as Array<{ store_id: number; item_image_url: string | null }>;
  for (const r of rows) {
    const url = typeof r.item_image_url === "string" ? r.item_image_url.trim() : "";
    if (!url || isBrandOrPlaceholderHeroUrl(url)) continue;
    const abs = toAbsoluteClientMediaUrl(url);
    if (abs) out.set(Number(r.store_id), abs);
  }
  return out;
}
