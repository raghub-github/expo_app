# GatiMitra — Android Razorpay Verification

Date: 2026-12-28. Scope: the customer app's Razorpay checkout on Android. No real-money payment was made.

## Question
On Android, does the customer pay through the native Razorpay SDK, or through the in-app WebView fallback?

## How the app chooses (before PR #391)
`components/RazorpayCheckoutModal.tsx` tries the GatiMitra native bridge (`GmRazorpayCheckout`, Java `GmRazorpayModule`, injected by `plugins/withGmNativeCore.js` with `com.razorpay:standard-core`). Then it tries the legacy bridges. When no bridge was found, it opened a **WebView** checkout. Native payments carry `notes.source = gatimitra_customer_native`; WebView payments carry `gatimitra_customer_webview`.

## Evidence

| Check | Result | Status |
|---|---|---|
| Preview APK `d276a292` (built from main `45c3d2d3`, 2026-12-27): dex scan | `GmRazorpayModule`, `GmNativePackage`, module name `GmRazorpayCheckout`, Razorpay `Checkout` and `CheckoutActivity` present; manifest declares `CheckoutActivity`. APK deleted afterwards | VERIFIED |
| Production payment webhooks, distinct paid payments by `notes.source` (read-only) | 23 payments stamped `gatimitra_customer_webview` (July–December), **all paid with Razorpay's test UPI handle** (test mode, development builds). Apart from 4 test payments in July, every customer-app payment is native-stamped | VERIFIED (read-only) |
| What a customer sees | Razorpay's Android Standard Checkout draws its UI inside a WebView *within* `CheckoutActivity`. A native payment can therefore look like a web page; that is the SDK, not our fallback | explanation; device check pending |

Conclusion: release builds already contain the native SDK, and real customer payments go through it. The WebView path served only test payments.

## Change (PR #391)
- Android release builds no longer fall back to the WebView when the native bridge is missing. They show: "This version of GatiMitra can't open the payment screen. Please update the app from the Play Store and try again. You have not been charged." Nothing is charged. Expo Go, iOS and web keep the WebView tier.
- Safe diagnostics through the app-health queue (`source: payment_checkout`). Stages: `bridge_missing`, `unsupported_build`, `webview_opened`, `native_unavailable`, `native_no_method`, `native_failed` (with a sanitised reason, e.g. `activity_unavailable`, `open_failed`, `no_callback`), and `native_confirm_with_server`. No amounts, ids, names, phone numbers or keys are recorded.
- Tests: customer `tsc` 0 errors; `npm test` 498/498 on that branch; sabotage of the Android rule caught; `expo export --platform android` exit 0.

| Item | Status |
|---|---|
| Native-only policy + diagnostics | IMPLEMENTED, TESTED |
| Merged to main | **MERGED** (#391 → `0b2bd299`, 2026-12-28 16:57 UTC; `ci` on main passed) |
| New EAS build from final main | preview build `9065bfe2` from `68b0364b`, FINISHED 18:01 UTC. APK dex scan: native bridge and Razorpay `CheckoutActivity` present; manifest declares `CheckoutActivity`; bundle contains #391's unsupported-build message and diagnostics. APK deleted afterwards. **VERIFIED (static scan)** |
| Physical-device run | **NOT VERIFIED**: no device attached (`adb devices` empty, 2026-12-28) |

## Device checklist (needs a build from main after #391 and #392)
1. Open checkout and choose UPI: the Razorpay native sheet opens (Android `CheckoutActivity`, not our modal WebView). **The preview build `9065bfe2` talks to the production backend**, so a completed payment would be real money, which is **not authorised**. On that build, open the sheet and back out only. A completed test-mode payment needs a build pointed at a test backend.
2. Card and netbanking: same sheet.
3. Back out of the sheet: "payment cancelled", no charge, the cart is kept.
4. Kill the app during payment, reopen: "Confirming payment" resumes only after a genuine attempt (unchanged).
5. Force a failure (decline in test mode): a `payment_checkout` report with `native_failed` reaches `app_health_reports` on the next launch.
6. Second account on the same phone: no resume of the first account's pending payment (PR #392, D-3).
