/**
 * Where the image proxy may send a client for a resized derivative (WebP/JPEG in R2).
 *
 * A "public base URL" only works if anyone can GET from it without a signature: a custom
 * domain or an `r2.dev` public bucket domain. R2's S3 API endpoint (`*.r2.cloudflarestorage.com`)
 * is private: an unsigned GET answers 400 InvalidArgument ("Authorization"). When the configured
 * base is that endpoint, unusable or missing, the derivative must be served through a signed URL.
 *
 * Cache lifetime follows the URL: a permanent public URL may be cached for a week, but a redirect
 * to a signed URL must not outlive the signature (the proxy refreshes signatures 5 min before
 * expiry, so 5 min is always safe).
 */

export const PUBLIC_DERIVATIVE_CACHE_CONTROL = "public, max-age=604800, immutable";
export const SIGNED_REDIRECT_CACHE_CONTROL = "private, max-age=300";

/** True when `base` is an https URL that serves objects without a signature. */
export function isUsablePublicBucketBase(base: string | null | undefined): boolean {
  if (!base || typeof base !== "string") return false;
  try {
    const u = new URL(base.trim());
    if (u.protocol !== "https:") return false;
    if (/(^|\.)r2\.cloudflarestorage\.com$/i.test(u.hostname)) return false;
    return u.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Permanent URL of `key` under a usable public base (each path segment encoded). */
export function publicObjectUrl(base: string, key: string): string {
  const root = base.trim().replace(/\/+$/, "");
  const encoded = key.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  return `${root}/${encoded}`;
}

export type DerivativeRedirectPlan =
  | { kind: "public"; url: string; cacheControl: string }
  | { kind: "signed"; cacheControl: string };

/** Decide how to redirect to a derivative; the caller signs when `kind` is "signed". */
export function planDerivativeRedirect(base: string | null | undefined, key: string): DerivativeRedirectPlan {
  if (isUsablePublicBucketBase(base)) {
    return { kind: "public", url: publicObjectUrl(base as string, key), cacheControl: PUBLIC_DERIVATIVE_CACHE_CONTROL };
  }
  return { kind: "signed", cacheControl: SIGNED_REDIRECT_CACHE_CONTROL };
}
