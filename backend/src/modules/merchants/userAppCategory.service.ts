import { getSql } from "../../db/client.js";
import { toAbsoluteClientMediaUrl } from "../../utils/publicAttachmentUrl.js";
import { getUserAppCategoryAllTab } from "../../lib/user-app-category-meta.js";
import { cachedPublicConfig, PUBLIC_CONFIG_TTL_MS, publicConfigKeys } from "../../lib/public-config-cache.js";

const ALLOWED_STORE_TYPES = new Set([
  "GENERAL",
  "FOOD",
  "GROCERY",
  "RESTAURANT",
  "CLOUD_KITCHEN",
  "WAREHOUSE",
  "STORE",
  "GARAGE",
  "PHARMA",
  "STATIONERY",
  "CAFE",
  "BAKERY",
  "OTHERS",
  "FASHION",
]);

export type UserAppCategoryDto = {
  id: number;
  name: string;
  imageUrl: string | null;
  displayOrder: number;
  storeType: string;
  status: string;
};

type UserAppCategoriesResult = {
  items: UserAppCategoryDto[];
  allTab: { label: string; imageUrl: string | null };
};

/**
 * Category tiles for one store type. Public and the same for every customer, so
 * it is cached for 60 s (`public-config-cache.ts`); the backend's All-tab writer
 * invalidates it, dashboard edits show within the TTL.
 */
export async function listUserAppCategories(params: { storeType: string }): Promise<UserAppCategoriesResult> {
  const st = params.storeType.trim().toUpperCase();
  if (!ALLOWED_STORE_TYPES.has(st)) {
    return { items: [], allTab: { label: "All", imageUrl: null } };
  }
  return cachedPublicConfig(publicConfigKeys.userAppCategories(st), PUBLIC_CONFIG_TTL_MS.userAppCategories, () =>
    loadUserAppCategories(st),
  );
}

async function loadUserAppCategories(st: string): Promise<UserAppCategoriesResult> {
  const sql = getSql();
  const rows = await sql`
    SELECT id, name, image_url, display_order, store_type, status
    FROM public.user_app_category
    WHERE store_type = ${st}::store_type
      AND status = 'active'
    ORDER BY display_order ASC, id ASC
  `;
  const items = (rows as any[]).map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    imageUrl: toAbsoluteClientMediaUrl(r.image_url),
    displayOrder: Number(r.display_order ?? 0),
    storeType: String(r.store_type),
    status: String(r.status),
  }));
  const allTab = await getUserAppCategoryAllTab(st);
  return { items, allTab };
}
