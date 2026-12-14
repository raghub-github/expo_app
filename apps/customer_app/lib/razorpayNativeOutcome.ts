/**
 * Pure decision logic for the native Razorpay Standard Checkout result.
 *
 * Product rule (restored): on Android every payment page uses the NATIVE
 * Razorpay sheet. The in-app WebView is only for builds where the native module
 * genuinely does not exist (Expo Go). A gateway failure is a payment failure —
 * show "Payment failed" with retry — never a silent switch to the web checkout
 * (commit 8d442d39 made every native error fall through to the WebView, which is
 * why customers started seeing the web payment page).
 *
 * Accepts both result shapes:
 *  - GmRazorpayCheckout (plugins/android-src/gmnative): { status, code, reason,
 *    description, errorDescription, errorReason, razorpay_* }
 *  - legacy react-native-razorpay events: success = { razorpay_* },
 *    error = { code, description(JSON string), error? }
 */

export type NativeCheckoutOutcome =
  | { kind: "success"; paymentId: string; orderId: string; signature: string }
  /** Money may have moved but the tokens are incomplete — confirm via backend/webhook. */
  | { kind: "confirm_with_server"; paymentId: string }
  | { kind: "cancelled"; description: string }
  /** Checkout rejected the method lock ("No appropriate payment method found"). */
  | { kind: "no_method"; description: string }
  /** Sheet could not be launched (activity not ready / startActivity failed). Retry once. */
  | { kind: "unavailable"; reason: string }
  /** A newer open() replaced this one — the newer attempt owns the UI. */
  | { kind: "superseded" }
  | { kind: "failed"; code: number | null; reason: string; description: string };

/** Razorpay Android SDK result codes (com.razorpay.Checkout). */
export const RZP_PAYMENT_CANCELED = 0;
export const RZP_NETWORK_ERROR = 2;
export const RZP_INVALID_OPTIONS = 3;
export const RZP_TLS_ERROR = 6;
export const RZP_INCOMPATIBLE_PLUGIN = 7;

type Loose = Record<string, unknown>;

function str(v: unknown): string {
  if (v == null) return "";
  return typeof v === "string" ? v : String(v);
}

function toCode(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function parseJsonObject(raw: string): Loose | null {
  const t = raw.trim();
  if (!t.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(t) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Loose) : null;
  } catch {
    return null;
  }
}

/** Human-readable Razorpay error text from any result shape. */
export function extractRazorpayErrorText(raw: unknown): { description: string; reason: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Loose;
  const nested = (r.error && typeof r.error === "object" ? r.error : null) as Loose | null;
  let description = str(r.errorDescription) || str(nested?.description);
  let reason = str(r.errorReason) || str(nested?.reason) || str(r.reason);
  const rawDescription = str(r.description);
  if (!description && rawDescription) {
    const parsed = parseJsonObject(rawDescription);
    const parsedError = (parsed?.error && typeof parsed.error === "object" ? parsed.error : null) as Loose | null;
    if (parsedError) {
      description = str(parsedError.description);
      reason = reason || str(parsedError.reason);
    } else if (!parsed) {
      description = rawDescription;
    }
  }
  return { description, reason };
}

export function isNoPaymentMethodText(text: string): boolean {
  const t = text.toLowerCase();
  return t.includes("no appropriate payment method") || t.includes("no payment method");
}

function looksLikeUserCancel(text: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes("user closed") ||
    t.includes("user cancelled") ||
    t.includes("payment cancelled by user") ||
    t.includes("payment processing cancelled by user") ||
    t.includes("backpressed")
  );
}

export function classifyNativeCheckoutResult(raw: unknown): NativeCheckoutOutcome {
  if (!raw || typeof raw !== "object") {
    return { kind: "failed", code: null, reason: "empty_result", description: "" };
  }
  const r = raw as Loose;
  const status = str(r.status).toLowerCase();
  const code = toCode(r.code ?? (r.error as Loose | undefined)?.code);
  const paymentId = str(r.razorpay_payment_id);
  const orderId = str(r.razorpay_order_id);
  const signature = str(r.razorpay_signature);

  // Legacy success payload has no status and no code.
  const isSuccess = status === "success" || (!status && code == null && paymentId.length > 0);
  if (isSuccess) {
    if (paymentId && orderId && signature) {
      return { kind: "success", paymentId, orderId, signature };
    }
    if (paymentId) return { kind: "confirm_with_server", paymentId };
    return { kind: "failed", code, reason: "incomplete_success", description: "" };
  }

  if (status === "external_wallet") {
    return { kind: "failed", code, reason: "external_wallet_unsupported", description: "" };
  }

  const bridgeReason = str(r.reason).toLowerCase();
  if (bridgeReason === "superseded") return { kind: "superseded" };
  if (bridgeReason === "activity_unavailable" || bridgeReason === "open_failed") {
    return { kind: "unavailable", reason: bridgeReason };
  }
  if (bridgeReason === "no_callback" || bridgeReason === "result_handling_failed") {
    // The SDK returned but we could not read the result. Money may have moved —
    // let the backend (webhook / reconciler) decide instead of guessing.
    return paymentId
      ? { kind: "confirm_with_server", paymentId }
      : { kind: "failed", code, reason: bridgeReason, description: "" };
  }

  const { description, reason } = extractRazorpayErrorText(r);
  if (isNoPaymentMethodText(description)) return { kind: "no_method", description };
  if (code === RZP_PAYMENT_CANCELED || looksLikeUserCancel(description)) {
    return { kind: "cancelled", description };
  }
  return {
    kind: "failed",
    code,
    reason: reason || bridgeReason || (code != null ? `code_${code}` : "unknown"),
    description,
  };
}
