/**
 * When the Google Play in-app update flow may interrupt the customer.
 *
 * Installing a Play update restarts the app. Done at the wrong moment it reads
 * as "the app closed by itself" — the old bootstrap restarted the app the
 * instant a flexible update finished downloading (often mid-checkout or right
 * after returning from a UPI app) and could throw the user out to the Play
 * Store listing. Google's guidance for flexible updates: ask before restarting.
 *
 * Pure functions only (runs under node:test).
 */

/** Screens where a restart, a Play sheet or a dialog would break a money/booking flow. */
export function isUpdateSensitiveRoute(segments: readonly string[]): boolean {
  const s = segments.filter((x) => typeof x === "string" && x.length > 0 && !x.startsWith("("));
  const [a = "", b = "", c = ""] = s;
  if (a === "checkout") return true;
  if (a === "orders" && b.startsWith("payment-")) return true;
  if (a === "home" && b === "service") {
    return (
      c.startsWith("ride-") ||
      c.startsWith("parcel-") ||
      c === "ride" ||
      c === "parcels"
    );
  }
  return false;
}

/** Re-check Play on foreground only after a real break — never after a quick UPI-app round trip. */
export const UPDATE_RECHECK_AFTER_BACKGROUND_MS = 30 * 60 * 1000;

export function shouldRecheckOnForeground(backgroundedAtMs: number | null, nowMs: number): boolean {
  if (backgroundedAtMs == null || !Number.isFinite(backgroundedAtMs)) return false;
  return nowMs - backgroundedAtMs >= UPDATE_RECHECK_AFTER_BACKGROUND_MS;
}

export const PLAY_UPDATE_DOWNLOADED_KEY = "gm.playUpdate.downloadedVersion.v1";

/**
 * Version to remember once a flexible update has downloaded. Play always ships
 * a higher versionCode, so fall back to current+1 when the target is unknown.
 */
export function downloadedVersionToRemember(targetVersionCode: number, currentVersionCode: number): number {
  const cur = Number.isFinite(currentVersionCode) ? Math.trunc(currentVersionCode) : 0;
  const target = Number.isFinite(targetVersionCode) ? Math.trunc(targetVersionCode) : 0;
  return Math.max(target, cur + 1);
}

/** A remembered download is still pending only while this build is older than it. */
export function isRememberedDownloadPending(rememberedRaw: string | null, currentVersionCode: number): boolean {
  if (!rememberedRaw) return false;
  const remembered = Number.parseInt(rememberedRaw, 10);
  if (!Number.isFinite(remembered) || !Number.isFinite(currentVersionCode)) return false;
  return remembered > currentVersionCode;
}

/** The restart dialog may show only when every condition holds. */
export function canOfferRestart(state: {
  restartReady: boolean;
  alreadyAskedThisSession: boolean;
  appActive: boolean;
  sensitiveRoute: boolean;
}): boolean {
  return state.restartReady && !state.alreadyAskedThisSession && state.appActive && !state.sensitiveRoute;
}
