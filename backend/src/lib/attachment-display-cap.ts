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
 * that really need the uploaded bytes pass `original=1`. Merchant uploads, menu
 * photos and documents are not covered: only the CMS catalogue folders below, and
 * only PNG, JPEG and WebP. A WebP may be animated, so the proxy checks the decoded
 * image when it builds the derivative (see `displayCapSourceDecision`): an animated
 * WebP is stored unchanged, so it keeps playing. GIF, SVG, Lottie and video are never
 * capped. One food category key ends in .webp but holds a 1.9 MB PNG; the
 * extension alone cannot tell, so the decision is made on the decoded image.
 */

export type DisplayResize = { width: number; quality: number; fmt: "webp" };

export const DISPLAY_CAP: DisplayResize = { width: 1080, quality: 82, fmt: "webp" };

/** Category tiles (see above). Must stay a rung of the proxy's WIDTH_LADDER. */
export const CATEGORY_DISPLAY_CAP: DisplayResize = { width: 480, quality: 82, fmt: "webp" };

const CATEGORY_PREFIX = "user-app-categories/";

/** CMS catalogue folders (uploaded by the operations team, shown in the apps). */
export const DISPLAY_CAP_PREFIXES = [
  "user-app-categories/",
  "app-static-assets/",
  "cxapp-home/",
  "home-ads/",
] as const;

const DISPLAY_RASTER = /\.(png|jpe?g|webp)$/i;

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
  const k = String(key ?? "").trim().replace(/^\/+/, "").replace(/^docs\//, "");
  if (!k || k.startsWith("_derivatives/")) return null;
  if (!DISPLAY_CAP_PREFIXES.some((p) => k.startsWith(p))) return null;
  // Ignore any query/fragment that slipped into the key before testing the extension.
  const path = k.split(/[?#]/, 1)[0] ?? "";
  if (!DISPLAY_RASTER.test(path)) return null;
  return k.startsWith(CATEGORY_PREFIX) ? CATEGORY_DISPLAY_CAP : DISPLAY_CAP;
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
