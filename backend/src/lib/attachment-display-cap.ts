/**
 * Default display size for CMS catalogue images requested without a width.
 *
 * The category rail and the app's static CMS art are uploaded as 1–3 MB PNGs and
 * were downloaded at that size by every phone: a 64 pt chip fetched a 2 MB file.
 * Measured on production (2026-12-31): the 71 food category images are 146 MB as
 * originals and 0.44 MB as 128 px WebP; the 70 customer app assets are 101 MB.
 *
 * When such a key is requested with no `w`, the attachments proxy serves a WebP
 * no wider than the cap for its folder instead of the original (never enlarged):
 * CATEGORY_DISPLAY_CAP (480 px) for category images, DISPLAY_CAP (1080 px) for the
 * rest. Category images are only ever drawn as small tiles: the widest is the
 * 3-column search grid, about 117 pt on a phone (about 350 px at 3x) and about
 * 250 pt on a tablet. Measured on production (2026-12-31), the 74 category images
 * are 20.8 MB at 1080 px and 4.8 MB at 480 px (originals: 148 MB). Callers
 * that really need the uploaded bytes pass `original=1`.
 *
 * Store-front photos (banner, gallery, logo, dish photos) are covered too, at
 * STOREFRONT_DISPLAY_CAP. Installed customer apps ask for many of them without a
 * width; measured on production (2027-01-01) banners average 693 KB and dish photos
 * 411 KB (up to 2.9 MB) as uploaded, against 166 KB for an 800 px banner. The size
 * and quality are the ones the app's own list cards ask for, so both share one file.
 *
 * Merchant documents, menu-card scans and everything else are not covered: only the
 * folders below, and only PNG, JPEG and WebP. A WebP may be animated, so the proxy checks the decoded
 * image when it builds the derivative (see `displayCapSourceDecision`): an animated
 * WebP is stored unchanged, so it keeps playing. GIF, SVG, Lottie and video are never
 * capped. One food category key ends in .webp but holds a 1.9 MB PNG; the
 * extension alone cannot tell, so the decision is made on the decoded image.
 */

export type DisplayResize = { width: number; quality: number; fmt: "webp" };

export const DISPLAY_CAP: DisplayResize = { width: 1080, quality: 82, fmt: "webp" };

/** Category tiles (see above). Must stay a rung of the proxy's WIDTH_LADDER. */
export const CATEGORY_DISPLAY_CAP: DisplayResize = { width: 480, quality: 82, fmt: "webp" };

/** Store-front photos: full card width at 2x. Must stay a rung of the proxy's WIDTH_LADDER. */
export const STOREFRONT_DISPLAY_CAP: DisplayResize = { width: 800, quality: 72, fmt: "webp" };

const CATEGORY_PREFIX = "user-app-categories/";

/** CMS catalogue folders (uploaded by the operations team, shown in the apps). */
export const DISPLAY_CAP_PREFIXES = [
  "user-app-categories/",
  "app-static-assets/",
  "cxapp-home/",
  "home-ads/",
] as const;

const DISPLAY_RASTER = /\.(png|jpe?g|webp)$/i;

/**
 * Customer app art that is only ever drawn as an icon or a small tile (88 pt service
 * tiles, vehicle icons, search and shop tiles). Banners, heroes and sheets are not here.
 */
const SMALL_APP_ART =
  /^app-static-assets\/customer\/customer_(?:home_service|search|shop_product|ride_(?:auto|bike|cab|cab_premium|travel|map_[a-z]+))(?:_[a-z0-9_]+)?\//;

/** Dish photos (see services/r2/merchantMenuR2Paths.ts). Not menu-card scans. */
const MENU_ITEM_PHOTO = /^merchant-menu\/stores\/[^/]+\/items\/[^/]+\/images\/[^/]+$/;
/** Published banner, gallery and logo images, after the leading `docs/` is removed. */
const STORE_MEDIA_PHOTO =
  /^merchants\/[^/]+\/(?:draft\/onboarding|stores\/[^/]+(?:\/onboarding)?)\/assets\/(?:banners?|gallery|logo)\/[^/]+$/;
const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i;

function isOriginalRequested(value: unknown): boolean {
  const v = String(value ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

/**
 * The resize to apply to a request that carries no `w`, or null to serve the original.
 * `key` is the decoded R2 key from `?key=`.
 */
export function defaultDisplayResize(
  key: string,
  query: { original?: unknown } = {},
): DisplayResize | null {
  if (isOriginalRequested(query.original)) return null;
  const k = String(key ?? "").trim().replace(/^\/+/, "").replace(/^(?:docs\/){1,2}/, "");
  if (!k || k.startsWith("_derivatives/")) return null;
  // Ignore any query/fragment that slipped into the key before testing the extension.
  const path = k.split(/[?#]/, 1)[0] ?? "";
  if (MENU_ITEM_PHOTO.test(path)) return DISPLAY_RASTER.test(path) ? STOREFRONT_DISPLAY_CAP : null;
  if (STORE_MEDIA_PHOTO.test(path)) {
    // Some onboarding banners were stored without an extension; the decoder decides.
    return DISPLAY_RASTER.test(path) || !HAS_EXTENSION.test(path) ? STOREFRONT_DISPLAY_CAP : null;
  }
  if (!DISPLAY_CAP_PREFIXES.some((p) => k.startsWith(p))) return null;
  if (!DISPLAY_RASTER.test(path)) return null;
  return k.startsWith(CATEGORY_PREFIX) || SMALL_APP_ART.test(path) ? CATEGORY_DISPLAY_CAP : DISPLAY_CAP;
}

/** What sharp reports about the decoded original (`sharp(buf).metadata()`). */
export type DecodedImageInfo = { format?: string | null; pages?: number | null } | null | undefined;

/**
 * How to build a display-capped derivative from the decoded original.
 * - "resize": a still image (one frame): resize to WebP as usual.
 * - "copy-original": an animated WebP: store the uploaded bytes unchanged under the
 *   derivative key (same format, so image/webp stays true). The animation keeps
 *   playing, the decision is made once and then cached, and the client never gets
 *   more bytes than before.
 * - "serve-original": any other animated input (for example a GIF uploaded with a
 *   .png name): do not build a derivative and keep serving the upload.
 * Unknown or missing metadata counts as one frame: sharp decodes such files as a
 * still image anyway.
 */
export function displayCapSourceDecision(info: DecodedImageInfo): "resize" | "copy-original" | "serve-original" {
  const pages = Number(info?.pages ?? 1);
  if (!Number.isFinite(pages) || pages <= 1) return "resize";
  return String(info?.format ?? "").toLowerCase() === "webp" ? "copy-original" : "serve-original";
}
