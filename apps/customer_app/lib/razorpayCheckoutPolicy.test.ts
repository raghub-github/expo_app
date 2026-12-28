import { test } from "node:test";
import assert from "node:assert/strict";

import {
  checkoutDiagnosticMessage,
  missingBridgePolicy,
  sanitizeReason,
  UNSUPPORTED_BUILD_MESSAGE,
} from "./razorpayCheckoutPolicy";

test("a real Android build without the native module never falls back to the WebView", () => {
  assert.equal(missingBridgePolicy({ platform: "android", isExpoGo: false }), "unsupported_build");
});

test("Expo Go and other platforms keep the development WebView", () => {
  assert.equal(missingBridgePolicy({ platform: "android", isExpoGo: true }), "webview");
  assert.equal(missingBridgePolicy({ platform: "ios", isExpoGo: false }), "webview");
  assert.equal(missingBridgePolicy({ platform: "web", isExpoGo: false }), "webview");
});

test("the unsupported-build message tells the customer to update and that nothing was charged", () => {
  assert.match(UNSUPPORTED_BUILD_MESSAGE, /update/i);
  assert.match(UNSUPPORTED_BUILD_MESSAGE, /not been charged/i);
});

test("diagnostic message has a fixed shape", () => {
  assert.equal(
    checkoutDiagnosticMessage({
      stage: "native_failed",
      platform: "android",
      isExpoGo: false,
      bridge: "gm",
      method: "upi",
      code: 2,
      reason: "network_error",
      attempts: 1,
    }),
    "stage=native_failed platform=android expo_go=0 bridge=gm method=upi code=2 reason=network_error attempts=1"
  );
  assert.equal(
    checkoutDiagnosticMessage({ stage: "unsupported_build", platform: "android", isExpoGo: false, bridge: "none" }),
    "stage=unsupported_build platform=android expo_go=0 bridge=none method=none"
  );
});

test("diagnostics never carry free text: reasons are reduced to a short token", () => {
  const msg = checkoutDiagnosticMessage({
    stage: "native_failed",
    platform: "android",
    isExpoGo: false,
    bridge: "gm",
    method: "someone@okhdfc",
    reason: "Payment failed for someone@okhdfc, contact 9876543210 order_ABC",
  });
  assert.doesNotMatch(msg, /@/);
  assert.doesNotMatch(msg, / contact /);
  assert.match(msg, /method=none/);
  assert.equal(sanitizeReason("BAD_REQUEST_ERROR"), "BAD_REQUEST_ERROR");
  assert.equal(sanitizeReason(""), "-");
  assert.equal(sanitizeReason(null), "-");
  assert.ok(sanitizeReason("x".repeat(500)).length <= 60);
});

test("unknown platforms are reported as other", () => {
  assert.match(
    checkoutDiagnosticMessage({ stage: "webview_opened", platform: "windows", isExpoGo: false, bridge: "none" }),
    /platform=other/
  );
});
