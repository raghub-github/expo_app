/**
 * Which Razorpay checkout a payment may use, and what is worth reporting about it.
 *
 * Android rule: a real (installed) build pays through the native Razorpay SDK
 * (GmRazorpayCheckout). Our in-app WebView running checkout.js is a development
 * aid for Expo Go only. A release build that lacks the native module must not
 * fall back to the WebView silently; it tells the customer to update the app.
 *
 * Diagnostics are short, fixed-format strings with no payment tokens, order
 * ids, amounts, contact details or gateway descriptions, so they can go into
 * the app health queue (lib/jsErrorQueue.ts) and from there to
 * app_health_reports. Only abnormal outcomes are recorded: the queue holds ten
 * entries and must keep room for real crashes.
 */

export type CheckoutBridgeKind = "gm" | "legacy" | "package" | "none";

/** What to do when no native checkout module exists in this binary. */
export type MissingBridgePolicy = "webview" | "unsupported_build";

export function missingBridgePolicy(input: { platform: string; isExpoGo: boolean }): MissingBridgePolicy {
  if (input.platform === "android" && !input.isExpoGo) return "unsupported_build";
  return "webview";
}

export const UNSUPPORTED_BUILD_MESSAGE =
  "This version of GatiMitra can't open the payment screen. Please update the app from the Play Store and try again. You have not been charged.";

/** Diagnostic stages. */
export type CheckoutDiagnosticStage =
  | "bridge_missing"
  | "unsupported_build"
  | "webview_opened"
  | "native_unavailable"
  | "native_no_method"
  | "native_failed"
  | "native_confirm_with_server";

export type CheckoutDiagnostic = {
  stage: CheckoutDiagnosticStage;
  platform: string;
  isExpoGo: boolean;
  bridge: CheckoutBridgeKind;
  /** upi | card | wallet | netbanking, or none when no method was locked. */
  method?: string | null;
  /** Razorpay SDK result code, when the SDK returned one. */
  code?: number | null;
  /** Bridge or gateway reason code (for example activity_unavailable, BAD_REQUEST_ERROR). */
  reason?: string | null;
  /** Native open attempts made for this payment so far. */
  attempts?: number;
};

export const CHECKOUT_DIAGNOSTIC_SOURCE = "payment_checkout";

/** Keep reason codes to a short token: letters, digits, `_`, `-`, `.`. */
export function sanitizeReason(raw: unknown): string {
  const s = typeof raw === "string" ? raw : raw == null ? "" : String(raw);
  const token = s.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
  return token.slice(0, 60) || "-";
}

const KNOWN_METHODS = new Set(["upi", "card", "wallet", "netbanking"]);

export function checkoutDiagnosticMessage(d: CheckoutDiagnostic): string {
  const method = d.method && KNOWN_METHODS.has(d.method) ? d.method : "none";
  const parts = [
    `stage=${d.stage}`,
    `platform=${d.platform === "android" || d.platform === "ios" ? d.platform : "other"}`,
    `expo_go=${d.isExpoGo ? 1 : 0}`,
    `bridge=${d.bridge}`,
    `method=${method}`,
  ];
  if (typeof d.code === "number" && Number.isFinite(d.code)) parts.push(`code=${Math.trunc(d.code)}`);
  if (d.reason != null && d.reason !== "") parts.push(`reason=${sanitizeReason(d.reason)}`);
  if (typeof d.attempts === "number" && d.attempts > 0) parts.push(`attempts=${Math.trunc(d.attempts)}`);
  return parts.join(" ");
}
