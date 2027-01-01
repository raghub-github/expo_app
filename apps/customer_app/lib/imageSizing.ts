/**
 * Request a small, display-sized WebP derivative from the backend image proxy.
 *
 * Store/menu images are served through `/v1/attachments/proxy?key=...`, which now
 * generates and caches a resized WebP when given `w`/`q`/`f` params (see
 * backend/src/routes/attachments.routes.ts). Cards should ask for the width they
 * actually paint — a 96pt thumbnail fetches ~10 KB instead of a 1–4 MB original.
 *
 * SINGLE SWAP POINT: to move resizing to a CDN edge (e.g. Cloudflare
 * `/cdn-cgi/image/...`) later, change only `sizedImageUrl` — call sites stay put.
 *
 * Widths are given in layout POINTS; we multiply by device pixel ratio (capped)
 * and snap to the backend's width ladder so the derivative cache can't explode.
 */
import { PixelRatio } from "react-native";
import { getAdaptiveImagePolicy } from "@/lib/networkQuality";

// Mirror of the backend WIDTH_LADDER (attachments.routes.ts). Requests snap up.
const WIDTH_LADDER = [64, 96, 128, 160, 200, 240, 320, 400, 480, 640, 800, 1080];
const MAX_DPR_CAP = 2; // hard ceiling; adaptive policy may lower further on 2G/3G

/**
 * Shared slot widths (layout points). Screens that show the same photo at nearly the
 * same size must ask for the same file, otherwise the phone downloads it once per screen.
 */
export const IMAGE_SLOT_PT = {
  /** Store logos, avatars and order thumbnails up to 64 pt. */
  thumb: 64,
  /** Dish photos up to about 140 pt: the file the menu rows already downloaded. */
  menuItem: 128,
  /** Two-column grid tiles and rail cards. */
  card: 200,
} as const;

function snapWidth(px: number): number {
  const n = Math.round(px);
  for (const w of WIDTH_LADDER) if (n <= w) return w;
  return WIDTH_LADDER[WIDTH_LADDER.length - 1];
}

/** True when this URL is a resizable backend attachments-proxy URL. */
function isResizableProxyUrl(u: string): boolean {
  return u.includes("/attachments/proxy") && /[?&]key=/.test(u);
}

type IssuedVariant = { width: number; quality: number; sized: string };

/**
 * Best variant already handed out per photo and slot. A phone that drops from 4G to 3G
 * (or reports an unknown link for a moment) keeps the URL it has already cached instead
 * of downloading the same photo again at another quality.
 */
const issuedVariants = new Map<string, IssuedVariant>();
const MAX_ISSUED_VARIANTS = 800;

function rememberVariant(slot: string, variant: IssuedVariant): void {
  issuedVariants.delete(slot);
  issuedVariants.set(slot, variant);
  if (issuedVariants.size <= MAX_ISSUED_VARIANTS) return;
  const oldest = issuedVariants.keys().next().value;
  if (oldest != null) issuedVariants.delete(oldest);
}

/**
 * @param url   Absolute (or relative) image URL already resolved for display.
 * @param wPts  Target width in layout points (the slot width, not pixels).
 * @param opts  Optional quality (60|72|82) and format (webp default).
 */
export function sizedImageUrl(
  url: string | null | undefined,
  wPts: number,
  opts?: { q?: 60 | 72 | 82; format?: "webp" | "jpeg" }
): string | null {
  if (!url) return null;
  const u = url.trim();
  if (!u) return null;
  // Only our proxy URLs can be resized. Leave signed/absolute/data URLs untouched.
  if (!isResizableProxyUrl(u)) return u;

  const policy = getAdaptiveImagePolicy();
  const dpr = Math.min(PixelRatio.get() || 1, Math.min(MAX_DPR_CAP, policy.maxDpr));
  const width = snapWidth(wPts * dpr);
  const quality = opts?.q ?? policy.quality;
  const format = opts?.format ?? "webp";

  const slot = `${u}|${wPts}|${opts?.q ?? ""}|${format}`;
  const issued = issuedVariants.get(slot);
  if (issued && issued.width >= width && issued.quality >= quality) return issued.sized;

  try {
    const isAbsolute = /^https?:\/\//i.test(u);
    const parsed = new URL(isAbsolute ? u : `https://local.invalid${u.startsWith("/") ? "" : "/"}${u}`);
    parsed.searchParams.set("w", String(width));
    parsed.searchParams.set("q", String(quality));
    parsed.searchParams.set("f", format);
    const sized = isAbsolute ? parsed.toString() : `${parsed.pathname}${parsed.search}`;
    rememberVariant(slot, { width, quality, sized });
    return sized;
  } catch {
    return u;
  }
}

/** `sizedImageUrl` for an `<Image source>`: never null, other URLs pass through unchanged. */
export function displayImageUri(url: string | null | undefined, wPts: number): string | undefined {
  return sizedImageUrl(url, wPts) ?? undefined;
}
