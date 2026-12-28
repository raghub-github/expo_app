import { test, mock } from "node:test";
import assert from "node:assert/strict";

let store: Record<string, string> = {};
mock.module("@react-native-async-storage/async-storage", {
  defaultExport: {
    getItem: async (k: string) => (k in store ? store[k] : null),
    setItem: async (k: string, v: string) => {
      store[k] = v;
    },
    removeItem: async (k: string) => {
      delete store[k];
    },
  },
});

// customerScope → fastKv imports react-native (Platform); web = in-memory KV in tests.
mock.module("react-native", { namedExports: { Platform: { OS: "web" } } });

async function load() {
  return import("./pendingCheckoutPayment");
}

async function scope() {
  return import("./customerScope");
}

test("parsePendingCheckoutPayment rejects corrupt / expired payloads", async () => {
  const { parsePendingCheckoutPayment, PENDING_CHECKOUT_MAX_AGE_MS } = await load();
  const now = 10_000_000;
  assert.equal(parsePendingCheckoutPayment(null, now), null);
  assert.equal(parsePendingCheckoutPayment({}, now), null);
  assert.equal(parsePendingCheckoutPayment({ pendingId: "  " }, now), null);
  assert.equal(
    parsePendingCheckoutPayment(
      { pendingId: "p1", savedAt: now - PENDING_CHECKOUT_MAX_AGE_MS - 1 },
      now
    ),
    null
  );
});

test("persist + peek round-trips a live pending payment", async () => {
  store = {};
  const { persistPendingCheckoutPayment, peekPendingCheckoutPayment } = await load();
  await persistPendingCheckoutPayment({
    pendingId: "pend_1",
    idempotencyKey: "chk_abc",
    merchantName: "Test Kitchen",
    amount: "149",
    method: "UPI",
  });
  const peeked = await peekPendingCheckoutPayment();
  assert.equal(peeked?.pendingId, "pend_1");
  assert.equal(peeked?.idempotencyKey, "chk_abc");
  assert.equal(peeked?.merchantName, "Test Kitchen");
});

test("clearPendingCheckoutPayment removes the resume token", async () => {
  store = {};
  const {
    persistPendingCheckoutPayment,
    peekPendingCheckoutPayment,
    clearPendingCheckoutPayment,
  } = await load();
  await persistPendingCheckoutPayment({ pendingId: "pend_2" });
  await clearPendingCheckoutPayment();
  assert.equal(await peekPendingCheckoutPayment(), null);
});

test("shouldResumePendingCheckoutConfirming only for in-flight payment states", async () => {
  const { shouldResumePendingCheckoutConfirming } = await load();
  assert.equal(shouldResumePendingCheckoutConfirming("created"), false);
  assert.equal(shouldResumePendingCheckoutConfirming("failed"), false);
  assert.equal(shouldResumePendingCheckoutConfirming("refunded"), false);
  assert.equal(shouldResumePendingCheckoutConfirming("pending_confirmation"), true);
  assert.equal(shouldResumePendingCheckoutConfirming("paid"), true);
  assert.equal(shouldResumePendingCheckoutConfirming("captured_unfinalized"), true);
});

test("canResumeConfirmingAfterColdStart requires attempt for pending_confirmation", async () => {
  const { canResumeConfirmingAfterColdStart } = await load();
  // Scenario A: opened checkout / QR / Razorpay sheet but never paid.
  assert.equal(
    canResumeConfirmingAfterColdStart({ paymentUiOpened: true }, "pending_confirmation"),
    false
  );
  assert.equal(
    canResumeConfirmingAfterColdStart({}, "pending_confirmation"),
    false
  );
  // Scenario B: genuine attempt recorded locally.
  assert.equal(
    canResumeConfirmingAfterColdStart(
      { paymentAttemptInitiated: true },
      "pending_confirmation"
    ),
    true
  );
  // Money already moved — resume even without local attempt flag (QR + kill).
  assert.equal(canResumeConfirmingAfterColdStart({}, "paid"), true);
  assert.equal(canResumeConfirmingAfterColdStart({}, "captured_unfinalized"), true);
  assert.equal(canResumeConfirmingAfterColdStart({}, "created"), false);
  assert.equal(canResumeConfirmingAfterColdStart({ paymentAttemptInitiated: true }, "failed"), false);
});

test("persist + peek round-trips paymentAttemptInitiated", async () => {
  store = {};
  const { persistPendingCheckoutPayment, peekPendingCheckoutPayment } = await load();
  await persistPendingCheckoutPayment({
    pendingId: "pend_attempt",
    paymentAttemptInitiated: true,
  });
  const peeked = await peekPendingCheckoutPayment();
  assert.equal(peeked?.paymentAttemptInitiated, true);
});

test("D-3: persist stamps the signed-in customer; peek hides another account's pointer but keeps it", async () => {
  store = {};
  const { persistPendingCheckoutPayment, peekPendingCheckoutPayment } = await load();
  const { setActiveCustomerScopeId } = await scope();
  setActiveCustomerScopeId("cust-A");
  await persistPendingCheckoutPayment({ pendingId: "pend_A", paymentAttemptInitiated: true });
  const saved = JSON.parse(store["@gatimitra/pending_checkout_payment_v1"]);
  assert.equal(saved.ownerId, "cust-A");
  assert.equal((await peekPendingCheckoutPayment())?.pendingId, "pend_A");

  setActiveCustomerScopeId("cust-B");
  assert.equal(await peekPendingCheckoutPayment(), null);
  // Not deleted: customer A may sign back in while their payment is still settling.
  assert.ok(store["@gatimitra/pending_checkout_payment_v1"]);

  setActiveCustomerScopeId(null);
  assert.equal(await peekPendingCheckoutPayment(), null);
  assert.ok(store["@gatimitra/pending_checkout_payment_v1"]);

  setActiveCustomerScopeId("cust-A");
  assert.equal((await peekPendingCheckoutPayment())?.pendingId, "pend_A");
  setActiveCustomerScopeId(null);
});

test("D-3: a pointer written before stamping (no ownerId) is still honoured", async () => {
  store = {};
  const { peekPendingCheckoutPayment } = await load();
  const { setActiveCustomerScopeId } = await scope();
  setActiveCustomerScopeId("cust-A");
  store["@gatimitra/pending_checkout_payment_v1"] = JSON.stringify({
    pendingId: "pend_legacy",
    paymentAttemptInitiated: true,
    savedAt: Date.now(),
  });
  assert.equal((await peekPendingCheckoutPayment())?.pendingId, "pend_legacy");
  setActiveCustomerScopeId(null);
});

test("D-3: owner decision table", async () => {
  const { pendingPointerOwnerDecision } = await load();
  assert.equal(pendingPointerOwnerDecision("cust-A", "cust-A"), "use");
  assert.equal(pendingPointerOwnerDecision("cust-A", "cust-B"), "ignore");
  assert.equal(pendingPointerOwnerDecision("cust-A", null), "ignore");
  assert.equal(pendingPointerOwnerDecision("cust-A", ""), "ignore");
  assert.equal(pendingPointerOwnerDecision(undefined, "cust-A"), "use");
  assert.equal(pendingPointerOwnerDecision("  ", null), "use");
});

test("D-1: only 403/404 are definitive; network, 401, 408, 429 and 5xx keep polling", async () => {
  const { isDefinitivePendingStatusError, shouldRetryPendingStatus, pendingStatusRetryDelayMs } = await load();
  const err = (status?: number) => Object.assign(new Error("x"), { status });
  assert.equal(isDefinitivePendingStatusError(err(404)), true);
  assert.equal(isDefinitivePendingStatusError(err(403)), true);
  assert.equal(isDefinitivePendingStatusError({ response: { status: 404 } }), true);
  for (const status of [undefined, 401, 408, 429, 500, 502, 503, 504]) {
    assert.equal(isDefinitivePendingStatusError(err(status)), false, `status ${status}`);
    assert.equal(shouldRetryPendingStatus(50, err(status)), true, `retry ${status}`);
  }
  assert.equal(isDefinitivePendingStatusError(null), false);
  assert.equal(isDefinitivePendingStatusError("boom"), false);
  assert.equal(shouldRetryPendingStatus(0, err(404)), false);
  assert.equal(shouldRetryPendingStatus(0, err(403)), false);
  assert.equal(pendingStatusRetryDelayMs(0), 1_500);
  assert.equal(pendingStatusRetryDelayMs(1), 3_000);
  assert.equal(pendingStatusRetryDelayMs(2), 6_000);
  assert.equal(pendingStatusRetryDelayMs(3), 10_000);
  assert.equal(pendingStatusRetryDelayMs(40), 10_000);
  assert.equal(pendingStatusRetryDelayMs(Number.NaN), 1_500);
});

test("D-1: a definitive not-found clears only that pending order's pointer", async () => {
  store = {};
  const { persistPendingCheckoutPayment, clearPendingCheckoutPaymentIfMatches } = await load();
  await persistPendingCheckoutPayment({ pendingId: "pend_new", paymentAttemptInitiated: true });
  await clearPendingCheckoutPaymentIfMatches("pend_old");
  assert.ok(store["@gatimitra/pending_checkout_payment_v1"], "a newer pointer must survive");
  await clearPendingCheckoutPaymentIfMatches("  ");
  assert.ok(store["@gatimitra/pending_checkout_payment_v1"]);
  await clearPendingCheckoutPaymentIfMatches("pend_new");
  assert.equal(store["@gatimitra/pending_checkout_payment_v1"], undefined);
  // Nothing stored / corrupt row: no throw.
  await clearPendingCheckoutPaymentIfMatches("pend_new");
  store["@gatimitra/pending_checkout_payment_v1"] = "{not json";
  await clearPendingCheckoutPaymentIfMatches("pend_new");
  assert.equal(store["@gatimitra/pending_checkout_payment_v1"], "{not json");
});
