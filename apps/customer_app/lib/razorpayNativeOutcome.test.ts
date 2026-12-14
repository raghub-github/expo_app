import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  classifyNativeCheckoutResult,
  extractRazorpayErrorText,
  isNoPaymentMethodText,
} from "./razorpayNativeOutcome";

/** What Razorpay's SDK puts in onPaymentError's `response` string. */
function rzpErrorJson(description: string, reason = "", code = "BAD_REQUEST_ERROR", metadata?: object) {
  return JSON.stringify({
    error: { code, description, source: "customer", step: "payment_authentication", reason, metadata },
  });
}

describe("classifyNativeCheckoutResult — GmRazorpayCheckout shapes", () => {
  it("success with all three tokens", () => {
    const out = classifyNativeCheckoutResult({
      status: "success",
      razorpay_payment_id: "pay_1",
      razorpay_order_id: "order_1",
      razorpay_signature: "sig",
    });
    assert.deepEqual(out, { kind: "success", paymentId: "pay_1", orderId: "order_1", signature: "sig" });
  });

  it("success with only a payment id → confirm with the server, never fail", () => {
    const out = classifyNativeCheckoutResult({ status: "success", razorpay_payment_id: "pay_1" });
    assert.deepEqual(out, { kind: "confirm_with_server", paymentId: "pay_1" });
  });

  it("success without any payment id → failed (nothing to confirm)", () => {
    const out = classifyNativeCheckoutResult({ status: "success" });
    assert.equal(out.kind, "failed");
  });

  it("user cancel (code 0) → cancelled", () => {
    const out = classifyNativeCheckoutResult({
      status: "error",
      code: 0,
      description: rzpErrorJson("Payment processing cancelled by user", "payment_cancelled"),
      errorDescription: "Payment processing cancelled by user",
      errorReason: "payment_cancelled",
    });
    assert.equal(out.kind, "cancelled");
  });

  it("gateway failure that carries a payment id is still a failure, not a success", () => {
    const out = classifyNativeCheckoutResult({
      status: "error",
      code: 2,
      description: rzpErrorJson("Payment failed", "payment_failed", "BAD_REQUEST_ERROR", {
        payment_id: "pay_9",
        order_id: "order_9",
      }),
      errorDescription: "Payment failed",
      errorReason: "payment_failed",
      razorpay_payment_id: "pay_9",
      razorpay_order_id: "order_9",
    });
    assert.equal(out.kind, "failed");
    if (out.kind === "failed") {
      assert.equal(out.code, 2);
      assert.equal(out.reason, "payment_failed");
      assert.equal(out.description, "Payment failed");
    }
  });

  it("'No appropriate payment method found' → no_method (reopen with all methods)", () => {
    const out = classifyNativeCheckoutResult({
      status: "error",
      code: 3,
      errorDescription: "No appropriate payment method found",
    });
    assert.equal(out.kind, "no_method");
  });

  it("sheet could not launch → unavailable (one quiet retry)", () => {
    assert.deepEqual(classifyNativeCheckoutResult({ status: "error", code: -1, reason: "activity_unavailable" }), {
      kind: "unavailable",
      reason: "activity_unavailable",
    });
    assert.deepEqual(classifyNativeCheckoutResult({ status: "error", code: -2, reason: "open_failed" }), {
      kind: "unavailable",
      reason: "open_failed",
    });
  });

  it("superseded by a newer open() → superseded (newer attempt owns the UI)", () => {
    assert.deepEqual(classifyNativeCheckoutResult({ status: "error", code: -3, reason: "superseded" }), {
      kind: "superseded",
    });
  });

  it("SDK returned but no listener fired → server decides when a payment id exists", () => {
    assert.deepEqual(
      classifyNativeCheckoutResult({ status: "error", code: -4, reason: "no_callback", razorpay_payment_id: "pay_2" }),
      { kind: "confirm_with_server", paymentId: "pay_2" }
    );
    assert.equal(classifyNativeCheckoutResult({ status: "error", code: -4, reason: "no_callback" }).kind, "failed");
    assert.equal(
      classifyNativeCheckoutResult({ status: "error", code: -5, reason: "result_handling_failed" }).kind,
      "failed"
    );
  });

  it("network error → failed with a reason", () => {
    const out = classifyNativeCheckoutResult({
      status: "error",
      code: 2,
      description: rzpErrorJson("Network error", "network_error"),
    });
    assert.equal(out.kind, "failed");
    if (out.kind === "failed") assert.equal(out.reason, "network_error");
  });

  it("external wallet is not supported → failed", () => {
    assert.equal(classifyNativeCheckoutResult({ status: "external_wallet" }).kind, "failed");
  });

  it("empty / garbage results → failed", () => {
    assert.equal(classifyNativeCheckoutResult(null).kind, "failed");
    assert.equal(classifyNativeCheckoutResult(undefined).kind, "failed");
    assert.equal(classifyNativeCheckoutResult("boom").kind, "failed");
  });
});

describe("classifyNativeCheckoutResult — legacy react-native-razorpay shapes", () => {
  it("success payload has no status and no code", () => {
    const out = classifyNativeCheckoutResult({
      razorpay_payment_id: "pay_3",
      razorpay_order_id: "order_3",
      razorpay_signature: "sig3",
    });
    assert.equal(out.kind, "success");
  });

  it("error: code + JSON-string description", () => {
    const out = classifyNativeCheckoutResult({
      code: 0,
      description: rzpErrorJson("Payment cancelled by user", "payment_cancelled"),
    });
    assert.equal(out.kind, "cancelled");
  });

  it("code as a numeric string is understood", () => {
    assert.equal(classifyNativeCheckoutResult({ code: "0", description: "{}" }).kind, "cancelled");
  });

  it("thrown Error with a 'User closed' message → cancelled", () => {
    const out = classifyNativeCheckoutResult({ code: 2, description: "User closed the payment page" });
    assert.equal(out.kind, "cancelled");
  });

  it("nested error object (iOS shape)", () => {
    const out = classifyNativeCheckoutResult({
      code: 2,
      error: { description: "No appropriate payment method found", reason: "" },
    });
    assert.equal(out.kind, "no_method");
  });
});

describe("extractRazorpayErrorText", () => {
  it("prefers errorDescription, then nested error, then JSON description, then plain text", () => {
    assert.equal(extractRazorpayErrorText({ errorDescription: "A", description: rzpErrorJson("B") }).description, "A");
    assert.equal(extractRazorpayErrorText({ error: { description: "C" } }).description, "C");
    assert.equal(extractRazorpayErrorText({ description: rzpErrorJson("D", "r") }).description, "D");
    assert.equal(extractRazorpayErrorText({ description: rzpErrorJson("D", "r") }).reason, "r");
    assert.equal(extractRazorpayErrorText({ description: "plain" }).description, "plain");
    assert.equal(extractRazorpayErrorText({ description: "{not json" }).description, "{not json");
    assert.deepEqual(extractRazorpayErrorText(null), { description: "", reason: "" });
  });

  it("isNoPaymentMethodText", () => {
    assert.equal(isNoPaymentMethodText("No appropriate payment method found"), true);
    assert.equal(isNoPaymentMethodText("Payment failed"), false);
  });
});
