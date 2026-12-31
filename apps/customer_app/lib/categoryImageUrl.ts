/**
 * One display URL for every category rail image.
 *
 * Category art is uploaded as 1–3 MB PNGs (measured 2026-12-31: the 71 food
 * categories are 146 MB as originals, 0.44 MB as 128 px WebP) and the rails paint
 * them at 40–72 pt. Every rail, the prefetcher and the on-disk file cache must ask
 * for the SAME URL, otherwise each one downloads its own copy, so the size is one
 * canonical width rather than each rail's own: 100 pt (200 px at the 2× cap),
 * quality 72.
 */
import { sizedImageUrl } from "@/lib/imageSizing";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";

export const CATEGORY_IMAGE_WIDTH_PT = 100;
export const CATEGORY_IMAGE_QUALITY = 72 as const;

/** Display-sized category image URL (idempotent: sizing a sized URL gives the same URL). */
export function categoryImageDisplayUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  // Local files and inline images are already on the device.
  if (/^(file|data|content|asset):/i.test(trimmed)) return trimmed;
  const absolute = toAbsoluteImageUrl(trimmed) ?? trimmed;
  return sizedImageUrl(absolute, CATEGORY_IMAGE_WIDTH_PT, { q: CATEGORY_IMAGE_QUALITY });
}
