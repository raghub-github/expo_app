/**
 * Razorpay Checkout — Native SDK primary, in-app WebView fallback.
 *
 * ────────────────────────────────────────────────────────────────────────
 * WHY THIS COMPONENT EXISTS
 * ────────────────────────────────────────────────────────────────────────
 * The customer app calls this from checkout/index.tsx after the backend
 * has minted a Razorpay Order id (via POST /v1/payment/create-order).
 * This component collects the user's payment (UPI / card / wallet / netbanking)
 * and returns the tokens the backend needs to verify + finalize:
 *
 *     razorpay_order_id
 *     razorpay_payment_id
 *     razorpay_signature
 *
 * All three are HMAC-verified server-side in finalizeOrder(). This component
 * itself does NOT trust anything from the payment gateway — it just passes
 * the tokens up to the parent for backend verification.
 *
 * ────────────────────────────────────────────────────────────────────────
 * ALGORITHM: DEFENSE-IN-DEPTH TWO-TIER
 * ────────────────────────────────────────────────────────────────────────
 * Tier 1 — Native SDK (Android: GmRazorpayCheckout, the crash-safe bridge
 *          injected by plugins/withGmNativeCore.js; react-native-razorpay's
 *          RNRazorpayCheckout only on older binaries. iOS: react-native-razorpay)
 *   • Native bottom-sheet UX (same look as Zomato / Swiggy / any other RN app)
 *   • Handles UPI Intent → GPay/PhonePe/Paytm launch directly, no extra taps
 *   • Handles 3DS card auth in the native web view
 *   • ALWAYS used when the native module exists — on every payment page.
 *
 * Outcome handling (lib/razorpayNativeOutcome.ts):
 *   success → onSuccess · cancel → onCancel · gateway failure → onFailure
 *   ("Payment failed" + retry) · method lock rejected → reopen the native sheet
 *   with all methods · sheet not launchable → one retry, then onFailure ·
 *   payment id without signature → onUpiAppOpened (confirm via backend).
 *
 * Tier 2 — In-app WebView (react-native-webview + inline HTML shell)
 *   • Runs Razorpay's checkout.js from CDN inside a full-screen react-native-webview
 *   • ONLY in Expo Go (development). A gateway error is never a reason to switch
 *     to the web checkout (8d442d39 did that, which is why customers saw the web
 *     payment page instead of the Android sheet). An installed Android build
 *     without the native module shows "update the app" instead
 *     (lib/razorpayCheckoutPolicy.ts), so the WebView can never become the
 *     normal Android payment path.
 *   • Abnormal outcomes (module missing, sheet not launchable, gateway failure,
 *     WebView opened) are recorded as short diagnostics in the app health queue,
 *     with no payment tokens, ids, amounts or contact details.
 *
 * ────────────────────────────────────────────────────────────────────────
 * WHY LAZY DYNAMIC IMPORT
 * ────────────────────────────────────────────────────────────────────────
 * react-native-razorpay is an old-bridge module. Importing it at app startup
 * would run its native init on every app launch, even for users who never
 * open checkout. If that init crashes under Reanimated 4.x's New Architecture,
 * the entire app crashes on splash.
 *
 * By importing inside the effect (only when checkout is actually visible),
 * we defer the crash surface to the moment the user has already committed to
 * paying — and even then, we catch the error and fall through to Tier 2 so
 * the user completes payment without ever seeing a crash.
 *
 * ────────────────────────────────────────────────────────────────────────
 * WHAT THIS FILE DOES NOT DO
 * ────────────────────────────────────────────────────────────────────────
 *   • Does not open expo-web-browser / Chrome Custom Tab (previous behavior).
 *     The `expo-web-browser` dep can be removed from this file entirely.
 *   • Does not accept the "dummy_" key path — that's dead code once
 *     PAYMENT_DUMMY_MODE is off. Parent (checkout/index.tsx) already routes
 *     dummy_key to the simulated sheet component, not to this modal.
 */

import { useEffect, useRef, useState, useMemo } from "react";
import { AppText } from "@/components/AppText";

import {
  Modal,
  View,
  ActivityIndicator,
  Pressable,
  StatusBar,
  Platform,
  StyleSheet,
  BackHandler,
  InteractionManager,
  NativeModules,
  DeviceEventEmitter,
} from "react-native";
import { WebView } from "react-native-webview";
import type { WebViewMessageEvent, WebViewNavigation } from "react-native-webview";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import Constants from "expo-constants";
import { openUpiApp, upiAppDisplayName } from "@/lib/openUpiApp";
import { classifyNativeCheckoutResult, type NativeCheckoutOutcome } from "@/lib/razorpayNativeOutcome";
import {
  CHECKOUT_DIAGNOSTIC_SOURCE,
  checkoutDiagnosticMessage,
  missingBridgePolicy,
  UNSUPPORTED_BUILD_MESSAGE,
  type CheckoutBridgeKind,
  type CheckoutDiagnostic,
} from "@/lib/razorpayCheckoutPolicy";
import { jsErrorQueue } from "@/lib/jsErrorQueueStore";

/* -------------------------------------------------------------------- */
/* Public types (same shape as before — checkout/index.tsx unchanged)   */
/* -------------------------------------------------------------------- */

export type RazorpayPaymentResult = {
  razorpayPaymentId: string;
  razorpayOrderId: string;
  razorpaySignature: string;
};

export type RazorpayOrderParams = {
  orderId: string;
  keyId: string;
  amount: number; // paise (from create-order response)
  pendingId?: string;
};

export type RazorpayPrefill = {
  /** 10-digit Indian mobile — required for UPI Collect to render */
  contact?: string | null;
  email?: string | null;
  name?: string | null;
};

/** Restrict Standard Checkout to the method the user picked in Pay using. */
export type RazorpayCheckoutMethod = {
  method: "upi" | "card" | "wallet" | "netbanking";
  upiApp?: string;
  wallet?: string;
  /** Razorpay UPI flow. `qr` and `collect` are used only when the account enables them. */
  upiFlow?: "intent" | "qr" | "collect";
};

type Props = {
  visible: boolean;
  orderParams: RazorpayOrderParams | null;
  prefill?: RazorpayPrefill;
  themeColor?: string;
  checkoutMethod?: RazorpayCheckoutMethod | null;
  onSuccess: (result: RazorpayPaymentResult) => void;
  onCancel: () => void;
  /** Gateway / checkout failed — parent shows Payment Failed, not Razorpay's empty-method dialog. */
  onFailure?: () => void;
  /** UPI app was opened — parent should wait for webhook (payment-confirming). */
  onUpiAppOpened?: () => void;
  /**
   * Locked PhonePe / GPay / etc. — mint a server UPI intent and open the native
   * Android app. Used instead of WebView when Expo Go / native SDK is unavailable.
   * Return true if the UPI app was opened.
   */
  launchLockedUpiIntent?: () => Promise<boolean>;
  /** Native Razorpay sheet is about to present — parent can dismiss Magicpin status sheet. */
  onNativeSheetOpening?: () => void;
  /**
   * Wallet top-up: open the native Android sheet only.
   * No "Opening secure payment" cover and no in-app WebView.
   */
  nativeOnly?: boolean;
  /** Shown on the native sheet. Checkout keeps the food-order line. */
  description?: string;
  /**
   * Optional fast-confirm: poll the backend for this checkout while the native
   * SDK is still resolving a UPI collect (which can take tens of seconds). If the
   * server confirms first (webhook/reconciler), we finish immediately via
   * onServerConfirmed instead of waiting for the SDK.
   */
  checkServerStatus?: () => Promise<{ finalized: boolean; orderId?: string | null; failed?: boolean }>;
  onServerConfirmed?: (orderId: string) => void;
};

/* -------------------------------------------------------------------- */
/* Constants                                                            */
/* -------------------------------------------------------------------- */

const DEFAULT_THEME = "#16a34a";
const COMPANY_NAME = "GatiMitra";
const COMPANY_DESCRIPTION = "Complete your food order";

/** Map our checkout `upiApp` ids to Razorpay `config.display` apps keys. */
function razorpayUpiAppKeys(upiApp: string): string[] {
  switch (upiApp) {
    case "google_pay":
      return ["google_pay", "gpay"];
    case "phonepe":
      return ["phonepe"];
    case "paytm":
      return ["paytm"];
    case "bhim":
      return ["bhim"];
    case "amazon_pay":
      return ["amazon_pay"];
    case "cred":
      return ["cred"];
    case "whatsapp":
      return ["whatsapp"];
    default:
      return [upiApp];
  }
}

/** Lock Standard Checkout to the instrument already chosen on Pay using. */
function buildDisplayConfig(method: RazorpayCheckoutMethod): Record<string, unknown> | null {
  // Never lock exclusive `flows:["qr"]` — Razorpay mobile SDK returns
  // "No appropriate payment method found" under ~485px width. QR is in-app only.
  if (method.method === "upi" && method.upiFlow === "qr") {
    return null;
  }
  // Collect-only also fails on many accounts (NPCI Collect deprecation). Prefer
  // Collect when available, keep Intent so Checkout always has a valid instrument.
  if (method.method === "upi" && method.upiFlow === "collect") {
    return {
      display: {
        blocks: {
          preferred: {
            name: "Pay via UPI ID",
            instruments: [
              { method: "upi", flows: ["collect"] },
              { method: "upi", flows: ["intent"] },
            ],
          },
        },
        sequence: ["block.preferred", "upi"],
        preferences: { show_default_blocks: true },
      },
    };
  }
  // Generic Intent — pay in any UPI app without typing a VPA ("Pay Without UPI ID").
  if (method.method === "upi" && method.upiFlow === "intent" && !method.upiApp) {
    return {
      display: {
        blocks: {
          preferred: {
            name: "Pay Without UPI ID",
            instruments: [{ method: "upi", flows: ["intent"] }],
          },
        },
        sequence: ["block.preferred"],
        preferences: { show_default_blocks: false },
      },
    };
  }
  if (method.method === "upi" && method.upiApp) {
    const apps = razorpayUpiAppKeys(method.upiApp);
    const label = upiAppDisplayName(method.upiApp);
    return {
      display: {
        blocks: {
          preferred: {
            name: `Pay using ${label}`,
            instruments: [
              {
                method: "upi",
                flows: ["intent"],
                apps,
              },
            ],
          },
        },
        sequence: ["block.preferred"],
        preferences: { show_default_blocks: false },
      },
    };
  }
  if (method.method === "wallet" && method.wallet) {
    return {
      display: {
        blocks: {
          preferred: {
            name: "Pay using Wallet",
            instruments: [{ method: "wallet", wallets: [method.wallet] }],
          },
        },
        sequence: ["block.preferred"],
        preferences: { show_default_blocks: false },
      },
    };
  }
  if (method.method === "card" || method.method === "netbanking") {
    return {
      display: {
        blocks: {
          preferred: {
            name: method.method === "card" ? "Pay using Card" : "Netbanking",
            instruments: [{ method: method.method }],
          },
        },
        sequence: ["block.preferred"],
        preferences: { show_default_blocks: false },
      },
    };
  }
  return null;
}

function applyCheckoutMethod(
  options: Record<string, unknown>,
  method: RazorpayCheckoutMethod | null | undefined
): void {
  if (!method?.method) return;
  // Top-level method + prefill.method, and when the user already picked a
  // specific UPI app / wallet on checkout, lock the sheet via config.display
  // so Razorpay does not re-open the full UPI app picker.
  options.method = method.method;
  options.prefill = {
    ...((options.prefill as Record<string, unknown> | undefined) ?? {}),
    method: method.method,
  };
  if (method.method === "wallet" && method.wallet) {
    options.wallet = method.wallet;
  }
  const config = buildDisplayConfig(method);
  if (config) {
    options.config = config;
  }
}

/**
 * Default / open checkout: UPI Intent first, then Razorpay's enabled blocks
 * (UPI apps, cards, wallets, netbanking). Do NOT pin exclusive QR here — it
 * triggers "No appropriate payment method" on phones; Scan QR is in-app only.
 */
const OPEN_CHECKOUT_CONFIG = {
  display: {
    blocks: {
      upi_preferred: {
        name: "UPI",
        instruments: [
          { method: "upi", flows: ["intent"] },
          { method: "upi", flows: ["collect"] },
        ],
      },
    },
    sequence: ["block.upi_preferred", "upi", "card", "wallet", "netbanking"],
    preferences: { show_default_blocks: true },
  },
};

function ensureQrAndUpiId(options: Record<string, unknown>): void {
  if (options.config) return;
  // Never pre-lock top-level `method` on open checkout — that hides cards/wallets.
  delete options.method;
  if (options.prefill && typeof options.prefill === "object") {
    const prefill = { ...(options.prefill as Record<string, unknown>) };
    delete prefill.method;
    options.prefill = prefill;
  }
  options.config = OPEN_CHECKOUT_CONFIG;
}

/* -------------------------------------------------------------------- */
/* Tier 1 — Native SDK invocation                                       */
/* -------------------------------------------------------------------- */

/**
 * Build Standard Checkout options for the native sheet. `checkoutMethod: null`
 * = open checkout (UPI Intent first, then every enabled method).
 */
function buildNativeCheckoutOptions(args: {
  orderParams: RazorpayOrderParams;
  prefill: RazorpayPrefill | undefined;
  themeColor: string;
  checkoutMethod?: RazorpayCheckoutMethod | null;
  description?: string;
}): Record<string, unknown> {
  const options: Record<string, unknown> = {
    key: args.orderParams.keyId,
    order_id: args.orderParams.orderId,
    amount: args.orderParams.amount,
    currency: "INR",
    name: COMPANY_NAME,
    description: args.description?.trim() || COMPANY_DESCRIPTION,
    theme: { color: args.themeColor },
    prefill: {
      contact: normalizeContact(args.prefill?.contact),
      email: normalizePrefillEmail(args.prefill?.email, normalizeContact(args.prefill?.contact)),
      name: args.prefill?.name ?? "",
    },
    notes: {
      source: "gatimitra_customer_native",
    },
    retry: { enabled: true, max_count: 2 },
  };
  if (args.checkoutMethod?.method === "upi" && args.checkoutMethod.upiFlow === "qr") {
    throw Object.assign(new Error("UPI QR is handled in-app, not by Razorpay Standard Checkout"), {
      code: "ERR_UPI_QR_IN_APP_ONLY",
    });
  }
  applyCheckoutMethod(options, args.checkoutMethod);
  ensureQrAndUpiId(options);
  if (__DEV__) {
    // eslint-disable-next-line no-console
    console.log("[payment] razorpay_checkout_open", {
      method: args.checkoutMethod?.method ?? "open",
      upiApp: args.checkoutMethod?.upiApp ?? null,
      wallet: args.checkoutMethod?.wallet ?? null,
      upiFlow: args.checkoutMethod?.upiFlow ?? null,
      razorpayOrderId: args.orderParams.orderId,
    });
  }
  return options;
}

/** Thrown only when the native module is genuinely absent from this binary. */
type BridgeMissingError = Error & { fallback: true };

function bridgeMissing(message: string): BridgeMissingError {
  return Object.assign(new Error(message), { fallback: true as const });
}

type NativeCheckoutBridge = {
  kind: "gm" | "legacy" | "package";
  /** Resolves with the raw gateway result (success OR error). Throws BridgeMissingError only. */
  open: (options: Record<string, unknown>) => Promise<unknown>;
};

/**
 * Android: GmRazorpayCheckout (crash-safe bridge from plugins/withGmNativeCore.js)
 * first; react-native-razorpay's RNRazorpayCheckout only on binaries built
 * before that plugin. iOS: the packaged module.
 */
function resolveNativeCheckoutBridge(): NativeCheckoutBridge | null {
  if (Platform.OS === "android") {
    const gm = NativeModules.GmRazorpayCheckout as
      | { open?: (opts: Record<string, unknown>) => Promise<unknown> }
      | undefined;
    if (gm && typeof gm.open === "function") {
      return { kind: "gm", open: (opts) => gm.open!(opts) };
    }
    const legacy = NativeModules.RNRazorpayCheckout as { open?: unknown } | undefined;
    if (legacy && typeof legacy.open === "function") {
      return { kind: "legacy", open: openAndroidRazorpayLegacy };
    }
    return null;
  }
  return { kind: "package", open: openPackagedRazorpay };
}

/**
 * Legacy Android path (react-native-razorpay 2.3.1). Its JS entry constructs
 * NativeEventEmitter(NativeModules.RazorpayEventEmitter), an iOS-only module, so
 * call the native module directly and listen on the device event emitter.
 * Resolves with the success OR error payload; classification happens upstream.
 */
function openAndroidRazorpayLegacy(options: Record<string, unknown>): Promise<unknown> {
  const native = NativeModules.RNRazorpayCheckout as { open?: (opts: Record<string, unknown>) => void } | undefined;
  if (!native || typeof native.open !== "function") {
    return Promise.reject(bridgeMissing("razorpay_module_missing"));
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      successSub.remove();
      errorSub.remove();
      resolve(value);
    };
    const successSub = DeviceEventEmitter.addListener("Razorpay::PAYMENT_SUCCESS", (payload: unknown) => {
      finish(payload);
    });
    const errorSub = DeviceEventEmitter.addListener("Razorpay::PAYMENT_ERROR", (payload: unknown) => {
      finish(payload);
    });
    try {
      native.open!(options);
    } catch (openErr) {
      finish({
        status: "error",
        code: -1,
        reason: "open_failed",
        description: String((openErr as Error)?.message ?? openErr ?? ""),
      });
    }
  });
}

async function openPackagedRazorpay(options: Record<string, unknown>): Promise<unknown> {
  let RazorpayCheckoutModule: {
    open: (opts: Record<string, unknown>) => Promise<unknown>;
  };
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    RazorpayCheckoutModule = require("react-native-razorpay").default ?? require("react-native-razorpay");
  } catch {
    throw bridgeMissing("razorpay_module_missing");
  }
  if (!RazorpayCheckoutModule || typeof RazorpayCheckoutModule.open !== "function") {
    throw bridgeMissing("razorpay_module_invalid");
  }
  try {
    return await RazorpayCheckoutModule.open(options);
  } catch (rzpErr) {
    const errAny = rzpErr as {
      code?: number | string;
      description?: string;
      error?: { code?: number | string; description?: string };
    };
    const desc = String(errAny?.description ?? errAny?.error?.description ?? rzpErr ?? "").toLowerCase();
    const codeRaw = errAny?.code ?? errAny?.error?.code;
    const looksLikeLinkerError =
      codeRaw == null &&
      (desc.includes("unregistered") ||
        desc.includes("undefined method") ||
        desc.includes("null is not an object") ||
        desc.includes("cannot read property") ||
        desc.includes("native module") ||
        desc.includes("not linked"));
    if (looksLikeLinkerError) throw bridgeMissing("razorpay_module_runtime");
    // A real gateway result (cancel / failure) — classified by the caller.
    return rzpErr;
  }
}

/* -------------------------------------------------------------------- */
/* Tier 2 — In-app WebView shell                                        */
/* -------------------------------------------------------------------- */

/**
 * Escape any value so it's safe to interpolate inside a JS single-quoted
 * string (used when building the checkout HTML — user-controlled fields
 * like name / prefill would otherwise be script-injection surfaces).
 */
function escapeForJs(value: string | null | undefined): string {
  if (value == null) return "";
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/</g, "\\u003c");
}

function normalizeContact(raw: string | null | undefined): string {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function normalizePrefillEmail(raw: string | null | undefined, contact: string): string {
  const email = String(raw ?? "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
  // Razorpay method preselection requires email + contact. Never send empty.
  const digits = contact.replace(/\D/g, "").slice(-10);
  if (digits.length === 10) return `cx${digits}@customers.gatimitra.com`;
  return "checkout@gatimitra.com";
}

/**
 * Build the HTML shell that loads Razorpay's checkout.js and opens the sheet
 * immediately. Communicates back to RN via window.ReactNativeWebView.postMessage.
 * Message contract:
 *   { type: "success", payload: {razorpay_payment_id, ...} }
 *   { type: "dismiss" }
 *   { type: "error",   error: { code?, description? } }
 *   { type: "log",     msg: "…" }   // debug traces, discarded in prod
 */
function buildCheckoutHtml(args: {
  orderParams: RazorpayOrderParams;
  prefill: RazorpayPrefill | undefined;
  themeColor: string;
  checkoutMethod?: RazorpayCheckoutMethod | null;
}): string {
  const key = escapeForJs(args.orderParams.keyId);
  const orderId = escapeForJs(args.orderParams.orderId);
  const amount = Math.trunc(args.orderParams.amount);
  const themeColor = escapeForJs(args.themeColor);
  const prefillName = escapeForJs(args.prefill?.name ?? "");
  const prefillContact = escapeForJs(normalizeContact(args.prefill?.contact));
  const prefillEmail = escapeForJs(
    normalizePrefillEmail(args.prefill?.email, normalizeContact(args.prefill?.contact))
  );
  const name = escapeForJs(COMPANY_NAME);
  const desc = escapeForJs(COMPANY_DESCRIPTION);
  const methodJson = JSON.stringify({
    method: args.checkoutMethod?.method ?? null,
    upiApp: args.checkoutMethod?.upiApp ?? null,
    wallet: args.checkoutMethod?.wallet ?? null,
    upiFlow: args.checkoutMethod?.upiFlow ?? null,
  }).replace(/</g, "\\u003c");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <title>Complete payment</title>
  <style>
    html,body { margin:0; padding:0; height:100%; background:#ffffff; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
    .center { display:none; }
    .spinner { width:36px; height:36px; border:3px solid #d1fae5; border-top-color:${themeColor}; border-radius:50%; animation:spin 0.9s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .hint { font-size:14px; }
    .err { color:#dc2626; font-size:14px; display:none; padding:24px; text-align:center; }
  </style>
</head>
<body>
  <div class="center">
    <div class="spinner" id="spin"></div>
    <div class="hint" id="hint">Opening secure payment…</div>
    <div class="err" id="err"></div>
  </div>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <script>
    (function() {
      function post(payload) {
        try {
          if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
            window.ReactNativeWebView.postMessage(JSON.stringify(payload));
          }
        } catch (e) {}
      }
      function showErr(msg) {
        var e = document.getElementById('err');
        var s = document.getElementById('spin');
        var h = document.getElementById('hint');
        if (e) { e.textContent = msg; e.style.display = 'block'; }
        if (s) { s.style.display = 'none'; }
        if (h) { h.style.display = 'none'; }
      }
      function boot() {
        if (typeof Razorpay === 'undefined') {
          showErr('Payment gateway did not load. Check your internet and try again.');
          post({ type: 'error', error: { code: 'CHECKOUT_JS_FAILED', description: 'Razorpay checkout.js failed to load.' } });
          return;
        }
        var opts = {
          key: '${key}',
          order_id: '${orderId}',
          amount: ${amount},
          currency: 'INR',
          name: '${name}',
          description: '${desc}',
          theme: { color: '${themeColor}' },
          prefill: {
            name: '${prefillName}',
            email: '${prefillEmail}',
            contact: '${prefillContact}'
          },
          notes: { source: 'gatimitra_customer_webview' },
          retry: { enabled: true, max_count: 2 },
          handler: function (response) {
            post({ type: 'success', payload: response });
          },
          modal: {
            ondismiss: function () {
              post({ type: 'dismiss' });
            },
            escape: false,
            backdropclose: false
          }
        };
        var methodPick = ${methodJson};
        if (methodPick && methodPick.method) {
          opts.method = methodPick.method;
          opts.prefill.method = methodPick.method;
          if (methodPick.method === 'wallet' && methodPick.wallet) {
            opts.wallet = methodPick.wallet;
          }
          if (methodPick.method === 'upi' && methodPick.upiFlow === 'qr') {
            showErr('Scan QR Code opens in the app, not this sheet. Go back and pick Scan QR Code again.');
            post({ type: 'error', error: { code: 'ERR_UPI_QR_IN_APP_ONLY', description: 'No appropriate payment method found.' } });
            return;
          } else if (methodPick.method === 'upi' && methodPick.upiFlow === 'collect') {
            opts.config = {
              display: {
                blocks: {
                  preferred: {
                    name: 'Pay via UPI ID',
                    instruments: [
                      { method: 'upi', flows: ['collect'] },
                      { method: 'upi', flows: ['intent'] }
                    ]
                  }
                },
                sequence: ['block.preferred', 'upi'],
                preferences: { show_default_blocks: true }
              }
            };
          } else if (methodPick.method === 'upi' && methodPick.upiFlow === 'intent' && !methodPick.upiApp) {
            opts.config = {
              display: {
                blocks: {
                  preferred: {
                    name: 'Pay Without UPI ID',
                    instruments: [{ method: 'upi', flows: ['intent'] }]
                  }
                },
                sequence: ['block.preferred'],
                preferences: { show_default_blocks: false }
              }
            };
          } else if (methodPick.method === 'upi' && methodPick.upiApp) {
            var upiApps = methodPick.upiApp === 'google_pay'
              ? ['google_pay', 'gpay']
              : [methodPick.upiApp];
            var upiLabel = methodPick.upiApp === 'google_pay' ? 'Google Pay'
              : methodPick.upiApp === 'phonepe' ? 'PhonePe'
              : methodPick.upiApp === 'paytm' ? 'Paytm'
              : methodPick.upiApp === 'bhim' ? 'BHIM'
              : 'UPI';
            opts.config = {
              display: {
                blocks: {
                  preferred: {
                    name: 'Pay using ' + upiLabel,
                    instruments: [{ method: 'upi', flows: ['intent'], apps: upiApps }]
                  }
                },
                sequence: ['block.preferred'],
                preferences: { show_default_blocks: false }
              }
            };
          } else if (methodPick.method === 'wallet' && methodPick.wallet) {
            opts.config = {
              display: {
                blocks: {
                  preferred: {
                    name: 'Pay using Wallet',
                    instruments: [{ method: 'wallet', wallets: [methodPick.wallet] }]
                  }
                },
                sequence: ['block.preferred'],
                preferences: { show_default_blocks: false }
              }
            };
          } else if (methodPick.method === 'card' || methodPick.method === 'netbanking') {
            opts.config = {
              display: {
                blocks: {
                  preferred: {
                    name: methodPick.method === 'card' ? 'Pay using Card' : 'Netbanking',
                    instruments: [{ method: methodPick.method }]
                  }
                },
                sequence: ['block.preferred'],
                preferences: { show_default_blocks: false }
              }
            };
          }
          post({ type: 'log', msg: 'razorpay_checkout_open method=' + methodPick.method + ' upiApp=' + (methodPick.upiApp || '') });
        } else {
          opts.config = {
            display: {
              blocks: {
                upi_no_vpa: {
                  name: 'Pay Without UPI ID',
                  instruments: [{ method: 'upi', flows: ['intent'] }]
                }
              },
              sequence: ['block.upi_no_vpa', 'upi', 'card', 'wallet', 'netbanking'],
              preferences: { show_default_blocks: true }
            }
          };
        }
        try {
          var rzp = new Razorpay(opts);
          rzp.on('payment.failed', function (resp) {
            var e = (resp && resp.error) || {};
            try { rzp.close(); } catch (closeErr) {}
            post({ type: 'error', error: { code: e.code, description: e.description, reason: e.reason, source: e.source, step: e.step } });
          });
          rzp.open();
        } catch (openErr) {
          showErr('Payment could not start. Please retry.');
          post({ type: 'error', error: { code: 'RAZORPAY_OPEN_FAILED', description: String(openErr && openErr.message || openErr) } });
        }
      }
      if (document.readyState === 'complete') boot();
      else window.addEventListener('load', boot);
    })();
  </script>
</body>
</html>`;
}

function isUpiLaunchUrl(url: string): boolean {
  return (
    url.startsWith("upi://") ||
    url.startsWith("intent://") ||
    url.startsWith("phonepe://") ||
    url.startsWith("tez://") ||
    url.startsWith("gpay://") ||
    url.startsWith("paytmmp://") ||
    url.startsWith("bhim://") ||
    url.startsWith("cred://") ||
    url.startsWith("whatsapp://") ||
    url.startsWith("amazonpay://") ||
    url.startsWith("ppe://")
  );
}

const UPI_INTERCEPT_JS = `
(function() {
  function report(url) {
    if (!url) return;
    try {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'launch_url', url: String(url) }));
    } catch (e) {}
  }
  var wo = window.open;
  window.open = function(url) { report(url); return null; };
  document.addEventListener('click', function(e) {
    var a = e.target && e.target.closest ? e.target.closest('a') : null;
    if (a && a.href) report(a.href);
  }, true);
})();
true;
`;

/* -------------------------------------------------------------------- */
/* Component                                                            */
/* -------------------------------------------------------------------- */

type Tier = "native" | "webview";

export function RazorpayCheckoutModal({
  visible,
  orderParams,
  prefill,
  themeColor,
  checkoutMethod,
  onSuccess,
  onCancel,
  onFailure,
  onUpiAppOpened,
  launchLockedUpiIntent,
  onNativeSheetOpening,
  checkServerStatus,
  onServerConfirmed,
  nativeOnly = false,
  description,
}: Props): React.ReactElement | null {
  const theme = themeColor ?? DEFAULT_THEME;
  const [tier, setTier] = useState<Tier | null>(null);
  const [webviewError, setWebviewError] = useState<string | null>(null);
  const [waitingUpiLaunch, setWaitingUpiLaunch] = useState(false);
  /**
   * Method lock for the WebView sheet. Starts as the user's pick; if Razorpay
   * rejects a hard PhonePe/wallet lock we loosen to open UPI / full checkout.
   */
  const [webviewMethod, setWebviewMethod] = useState<RazorpayCheckoutMethod | null | undefined>(
    undefined
  );
  const [, setNativeSheetOpen] = useState(false);
  const inFlightRef = useRef(false);
  const completedRef = useRef(false);
  const upiOpenedRef = useRef(false);
  /** One automatic reopen with a looser method after "no payment method" errors. */
  const webviewRetryRef = useRef(false);

  const schedulePaymentFailure = (handler: () => void) => {
    InteractionManager.runAfterInteractions(() => {
      requestAnimationFrame(handler);
    });
  };

  const failOrCancel = () => {
    schedulePaymentFailure(() => {
      if (onFailure) onFailure();
      else onCancel();
    });
  };

  const markUpiOpened = () => {
    if (completedRef.current || upiOpenedRef.current) return;
    upiOpenedRef.current = true;
    completedRef.current = true;
    if (onUpiAppOpened) onUpiAppOpened();
  };

  /** Best-effort: never throws, never blocks the payment. */
  const recordDiagnostic = (d: Omit<CheckoutDiagnostic, "platform" | "isExpoGo" | "method"> & { isExpoGo: boolean }) => {
    try {
      const message = checkoutDiagnosticMessage({
        ...d,
        platform: Platform.OS,
        method: checkoutMethod?.method ?? null,
      });
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn("[payment] " + message);
      }
      void jsErrorQueue.enqueue({ timestamp: Date.now(), source: CHECKOUT_DIAGNOSTIC_SOURCE, message });
    } catch {
      // diagnostics must never affect checkout
    }
  };

  const orderKey = orderParams?.orderId ?? null;
  const checkoutMethodKey = `${checkoutMethod?.method ?? ""}:${checkoutMethod?.upiApp ?? ""}:${checkoutMethod?.wallet ?? ""}:${checkoutMethod?.upiFlow ?? ""}`;
  const launchGenRef = useRef(0);
  useEffect(() => {
    if (!visible) {
      inFlightRef.current = false;
      completedRef.current = false;
      upiOpenedRef.current = false;
      webviewRetryRef.current = false;
      setTier(null);
      setWebviewError(null);
      setWaitingUpiLaunch(false);
      setWebviewMethod(undefined);
      setNativeSheetOpen(false);
      return;
    }
    if (!orderParams) return;

    const launchGen = ++launchGenRef.current;
    let cancelled = false;
    inFlightRef.current = true;
    completedRef.current = false;
    upiOpenedRef.current = false;
    webviewRetryRef.current = false;
    setTier(null);
    setWebviewError(null);
    setWebviewMethod(undefined);
    setNativeSheetOpen(false);

    const isExpoGo = Constants.appOwnership === "expo";
    let bridgeKindRef: CheckoutBridgeKind = "none";
    let nativeAttempts = 0;

    (async () => {
      await new Promise((r) => setTimeout(r, 60));
      if (cancelled || launchGen !== launchGenRef.current) return;

      /**
       * Always open Razorpay Standard Checkout so every Pay-using option is payable.
       * Never pre-launch PhonePe/GPay intent (that path skipped the pay UI and
       * jumped straight to Payment failed when the app could not open).
       */
      const goWebview = async (method: RazorpayCheckoutMethod | null) => {
        if (nativeOnly) {
          completedRef.current = true;
          inFlightRef.current = false;
          failOrCancel();
          return;
        }
        recordDiagnostic({ stage: "webview_opened", isExpoGo, bridge: bridgeKindRef });
        setWebviewMethod(method);
        inFlightRef.current = false;
        setWaitingUpiLaunch(false);
        setTier("webview");
        // Parent Magicpin status sheet can dismiss — payment UI is on screen.
        onNativeSheetOpening?.();
      };

      /**
       * No native checkout in this binary. Expo Go keeps the development WebView;
       * an installed Android build asks the customer to update instead of paying
       * through a web page (nothing has been charged at this point).
       */
      const onBridgeMissing = async () => {
        if (missingBridgePolicy({ platform: Platform.OS, isExpoGo }) === "webview") {
          await goWebview(checkoutMethod ?? null);
          return;
        }
        recordDiagnostic({ stage: "unsupported_build", isExpoGo, bridge: bridgeKindRef });
        inFlightRef.current = false;
        setWaitingUpiLaunch(false);
        if (nativeOnly) {
          completedRef.current = true;
          failOrCancel();
          return;
        }
        setWebviewError(UNSUPPORTED_BUILD_MESSAGE);
        setTier("webview");
        onNativeSheetOpening?.();
      };

      if (isExpoGo) {
        // Expo Go: no native Razorpay module — open Standard Checkout WebView.
        await goWebview(checkoutMethod ?? null);
        return;
      }

      // Fast-confirm race: while the native SDK resolves a UPI collect (can take
      // tens of seconds), poll the backend. Our webhook/reconciler usually confirm
      // first, so we finish immediately instead of waiting for the SDK.
      const startServerConfirmPoll = () => {
        if (!checkServerStatus || !onServerConfirmed) return;
        void (async () => {
          // Give the gateway a moment before the first check.
          await new Promise((r) => setTimeout(r, 3000));
          while (!cancelled && !completedRef.current && launchGen === launchGenRef.current) {
            try {
              const s = await checkServerStatus();
              if (cancelled || completedRef.current) return;
              if (s.finalized && s.orderId) {
                completedRef.current = true;
                onServerConfirmed(String(s.orderId));
                return;
              }
              // A gateway-confirmed failure is handled by the SDK's own reject; keep polling otherwise.
            } catch {
              /* transient — keep polling */
            }
            await new Promise((r) => setTimeout(r, 2500));
          }
        })();
      };

      const isStale = () => cancelled || launchGen !== launchGenRef.current;

      const bridge = resolveNativeCheckoutBridge();
      if (!bridge) {
        // The native Razorpay module is genuinely not in this binary.
        recordDiagnostic({ stage: "bridge_missing", isExpoGo, bridge: "none" });
        await onBridgeMissing();
        return;
      }
      bridgeKindRef = bridge.kind;

      let primaryOptions: Record<string, unknown>;
      try {
        primaryOptions = buildNativeCheckoutOptions({
          orderParams,
          prefill,
          themeColor: theme,
          checkoutMethod,
          description,
        });
      } catch {
        // Scan-QR is in-app only; the parent never routes it here.
        completedRef.current = true;
        inFlightRef.current = false;
        failOrCancel();
        return;
      }

      let sheetAnnounced = false;
      const runNative = async (
        options: Record<string, unknown>
      ): Promise<NativeCheckoutOutcome | "bridge_missing"> => {
        if (!sheetAnnounced) {
          sheetAnnounced = true;
          if (!nativeOnly) setNativeSheetOpen(true);
          onNativeSheetOpening?.();
          startServerConfirmPoll();
        }
        nativeAttempts += 1;
        try {
          return classifyNativeCheckoutResult(await bridge.open(options));
        } catch (e) {
          if ((e as { fallback?: boolean })?.fallback === true) return "bridge_missing";
          return classifyNativeCheckoutResult(e);
        }
      };

      let outcome = await runNative(primaryOptions);
      if (isStale()) return;

      // Sheet could not be launched (activity not resumed yet) — one quiet retry.
      if (outcome !== "bridge_missing" && outcome.kind === "unavailable") {
        await new Promise((r) => setTimeout(r, 500));
        if (isStale()) return;
        outcome = await runNative(primaryOptions);
        if (isStale()) return;
      }

      // Checkout rejected the PhonePe / wallet / collect lock on this account or
      // device: reopen the SAME native sheet with every enabled method.
      if (outcome !== "bridge_missing" && outcome.kind === "no_method" && checkoutMethod?.method) {
        outcome = await runNative(
          buildNativeCheckoutOptions({
            orderParams,
            prefill,
            themeColor: theme,
            checkoutMethod: null,
            description,
          })
        );
        if (isStale()) return;
      }

      if (outcome === "bridge_missing") {
        recordDiagnostic({ stage: "bridge_missing", isExpoGo, bridge: bridgeKindRef, attempts: nativeAttempts });
        await onBridgeMissing();
        return;
      }
      if (outcome.kind === "unavailable") {
        recordDiagnostic({
          stage: "native_unavailable",
          isExpoGo,
          bridge: bridgeKindRef,
          reason: outcome.reason,
          attempts: nativeAttempts,
        });
      } else if (outcome.kind === "no_method") {
        recordDiagnostic({ stage: "native_no_method", isExpoGo, bridge: bridgeKindRef, attempts: nativeAttempts });
      } else if (outcome.kind === "failed") {
        recordDiagnostic({
          stage: "native_failed",
          isExpoGo,
          bridge: bridgeKindRef,
          code: outcome.code,
          reason: outcome.reason,
          attempts: nativeAttempts,
        });
      } else if (outcome.kind === "confirm_with_server") {
        recordDiagnostic({
          stage: "native_confirm_with_server",
          isExpoGo,
          bridge: bridgeKindRef,
          attempts: nativeAttempts,
        });
      }
      inFlightRef.current = false;
      // The fast-confirm poll may already have finished this attempt.
      if (completedRef.current) return;

      switch (outcome.kind) {
        case "success":
          completedRef.current = true;
          onSuccess({
            razorpayPaymentId: outcome.paymentId,
            razorpayOrderId: outcome.orderId,
            razorpaySignature: outcome.signature,
          });
          return;
        case "confirm_with_server":
          // Payment id but no signature: money may have moved. Let the backend
          // (webhook / reconciler) confirm instead of failing or charging again.
          if (onUpiAppOpened) {
            markUpiOpened();
          } else {
            completedRef.current = true;
            failOrCancel();
          }
          return;
        case "cancelled":
          completedRef.current = true;
          schedulePaymentFailure(onCancel);
          return;
        case "superseded":
          return;
        default:
          // Gateway / network / invalid-options failure: "Payment failed" with
          // retry — never a silent switch to the web checkout.
          if (__DEV__) {
            // eslint-disable-next-line no-console
            console.warn("[payment] native checkout failed", outcome);
          }
          completedRef.current = true;
          failOrCancel();
      }
    })();

    return () => {
      cancelled = true;
      inFlightRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, orderKey, checkoutMethodKey]);

  // ── Tier 2 — WebView modal render                                   ──
  const effectiveWebviewMethod =
    webviewMethod === undefined ? checkoutMethod : webviewMethod;
  const html = useMemo(() => {
    if (tier !== "webview" || !orderParams) return "";
    return buildCheckoutHtml({
      orderParams,
      prefill,
      themeColor: theme,
      checkoutMethod: effectiveWebviewMethod,
    });
  }, [tier, orderParams, prefill, theme, effectiveWebviewMethod]);

  // Android back while payment overlay is open = same as dismiss
  useEffect(() => {
    if (!visible || Platform.OS !== "android") return;
    if (!waitingUpiLaunch && tier !== "webview") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!completedRef.current) {
        completedRef.current = true;
        onCancel();
      }
      return true;
    });
    return () => sub.remove();
  }, [visible, tier, waitingUpiLaunch, onCancel]);

  useEffect(() => {
    if (!visible || (tier !== "webview" && !waitingUpiLaunch)) return;
    StatusBar.setHidden(false, "none");
  }, [visible, tier, waitingUpiLaunch]);

  if (!visible || !orderParams) return null;
  if (nativeOnly) return null;

  const showOpeningOverlay = tier == null && !waitingUpiLaunch;

  const handleLaunchUrl = (url: string) => {
    if (!isUpiLaunchUrl(url) || completedRef.current) return;
    void (async () => {
      const ok = await openUpiApp(url, checkoutMethod?.upiApp);
      if (ok) markUpiOpened();
    })();
  };

  const webView = webviewError ? (
    <View style={styles.errorWrap}>
      <Ionicons name="alert-circle-outline" size={40} color="#dc2626" />
      <AppText style={styles.errorTitle}>Payment could not start</AppText>
      <AppText style={styles.errorBody}>{webviewError}</AppText>
      <Pressable
        onPress={() => {
          if (!completedRef.current) {
            completedRef.current = true;
            onCancel();
          }
        }}
        style={[styles.retryBtn, { backgroundColor: theme }]}
      >
        <AppText style={styles.retryTxt}>Close</AppText>
      </Pressable>
    </View>
  ) : html.length > 0 ? (
    <WebView
      originWhitelist={["*"]}
      source={{ html, baseUrl: "https://checkout.razorpay.com" }}
      javaScriptEnabled
      domStorageEnabled
      thirdPartyCookiesEnabled
      mixedContentMode="always"
      setSupportMultipleWindows={Platform.OS === "android" ? false : true}
      allowsBackForwardNavigationGestures={false}
      keyboardDisplayRequiresUserAction={false}
      injectedJavaScript={UPI_INTERCEPT_JS}
      style={styles.webview}
      startInLoadingState
      androidHardwareAccelerationDisabled={false}
      renderLoading={() => (
        <View style={styles.spinnerWrap}>
          <ActivityIndicator size="large" color={theme} />
        </View>
      )}
      onShouldStartLoadWithRequest={(req: WebViewNavigation) => {
        const url = String(req.url || "");
        if (isUpiLaunchUrl(url)) {
          handleLaunchUrl(url);
          return false;
        }
        return true;
      }}
      onOpenWindow={(e) => {
        const url = String(e.nativeEvent.targetUrl || "");
        if (isUpiLaunchUrl(url)) handleLaunchUrl(url);
      }}
      onMessage={(evt: WebViewMessageEvent) => {
        let parsed: {
          type?: string;
          payload?: Record<string, unknown>;
          error?: Record<string, unknown>;
          url?: string;
        } = {};
        try {
          parsed = JSON.parse(String(evt.nativeEvent.data));
        } catch {
          return;
        }
        if (parsed.type === "launch_url" && parsed.url) {
          handleLaunchUrl(String(parsed.url));
          return;
        }
        if (completedRef.current) return;
        if (parsed.type === "success" && parsed.payload) {
          const p = parsed.payload as {
            razorpay_payment_id?: string;
            razorpay_order_id?: string;
            razorpay_signature?: string;
          };
          if (p.razorpay_payment_id && p.razorpay_order_id && p.razorpay_signature) {
            completedRef.current = true;
            onSuccess({
              razorpayPaymentId: String(p.razorpay_payment_id),
              razorpayOrderId: String(p.razorpay_order_id),
              razorpaySignature: String(p.razorpay_signature),
            });
          }
          return;
        }
        if (parsed.type === "dismiss") {
          completedRef.current = true;
          onCancel();
          return;
        }
        if (parsed.type === "error") {
          const errDesc = String(
            (parsed.error as { description?: string } | undefined)?.description ?? ""
          ).toLowerCase();
          const noMethod =
            errDesc.includes("no appropriate payment method") ||
            errDesc.includes("no payment method");
          // Retry once with open UPI / full checkout instead of jumping to Payment failed.
          if (!webviewRetryRef.current && (noMethod || checkoutMethod?.upiApp || checkoutMethod?.wallet)) {
            webviewRetryRef.current = true;
            completedRef.current = false;
            setWebviewError(null);
            setWebviewMethod(null);
            setTier("webview");
            return;
          }
          completedRef.current = true;
          failOrCancel();
        }
      }}
      onError={() => {
        if (completedRef.current) return;
        if (!webviewRetryRef.current) {
          webviewRetryRef.current = true;
          setWebviewError(null);
          setWebviewMethod(null);
          setTier("webview");
          return;
        }
        completedRef.current = true;
        failOrCancel();
      }}
    />
  ) : (
    <View style={styles.spinnerWrap}>
      <ActivityIndicator size="large" color={theme} />
      <AppText style={styles.openingHint}>Loading secure payment…</AppText>
    </View>
  );

  // While native/WebView is still spinning up, render nothing — parent keeps the
  // Magicpin status sheet until onNativeSheetOpening fires.
  if (showOpeningOverlay || waitingUpiLaunch || tier !== "webview") {
    return null;
  }

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      statusBarTranslucent={false}
      onRequestClose={() => {
        if (!completedRef.current) {
          completedRef.current = true;
          onCancel();
        }
      }}
    >
      <StatusBar hidden={false} barStyle="dark-content" backgroundColor="#ffffff" />
      <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
        {webView}
      </SafeAreaView>
    </Modal>
  );
}

/* -------------------------------------------------------------------- */
/* Styles                                                               */
/* -------------------------------------------------------------------- */

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#ffffff" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#e2e8f0",
  },
  closeBtn: { padding: 6 },
  headerTitle: { flex: 1, fontSize: 16, fontWeight: "600", color: "#0f172a", textAlign: "center" },
  headerSpacer: { width: 36 },
  webview: { flex: 1, backgroundColor: "#ffffff" },
  webviewBehind: {
    flex: 1,
    backgroundColor: "transparent",
  },
  upiLaunchRoot: {
    flex: 1,
  },
  upiWebviewHost: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 0,
  },
  upiLaunchDim: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  upiLaunchCard: {
    backgroundColor: "#1E1E1E",
    borderRadius: 16,
    paddingHorizontal: 28,
    paddingVertical: 22,
    alignItems: "center",
    minWidth: 220,
  },
  upiLaunchText: {
    fontSize: 15,
    fontWeight: "600",
    color: "#FFFFFF",
    marginTop: 12,
    textAlign: "center",
  },
  upiLaunchSub: {
    fontSize: 12,
    color: "#CBD5E1",
    marginTop: 6,
    textAlign: "center",
  },
  upiLaunchCancelHit: {
    marginTop: 14,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  upiLaunchCancel: {
    fontSize: 14,
    fontWeight: "600",
    color: "#2DD4BF",
    textAlign: "center",
  },
  spinnerWrap: {
    position: "absolute",
    top: 0, left: 0, right: 0, bottom: 0,
    alignItems: "center", justifyContent: "center",
    backgroundColor: "#ffffff",
  },
  openingHint: {
    marginTop: 12,
    fontSize: 14,
    color: "#475569",
    textAlign: "center",
  },
  errorWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  errorTitle: { fontSize: 17, fontWeight: "600", color: "#0f172a", marginTop: 8 },
  errorBody: { fontSize: 14, color: "#475569", textAlign: "center", lineHeight: 20 },
  retryBtn: { marginTop: 16, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 10 },
  retryTxt: { color: "#ffffff", fontWeight: "700", fontSize: 15 },
});
