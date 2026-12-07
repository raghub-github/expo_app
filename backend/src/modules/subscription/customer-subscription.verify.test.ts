import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";

/**
 * verifyCustomerSubscriptionPayment money rules:
 *  - a client verify is bound to what the Razorpay order was created for
 *    (customer, plan, cycle), so a cheaper order's signature can't buy a bigger plan;
 *  - one payment buys one period: a replayed verify / webhook never re-activates
 *    or re-extends the row it already created.
 */
type Anchor = { amount_paise: number | null; payload: unknown };

function setup(
  t: TestContext,
  opts: {
    anchorRows?: Anchor[];
    existingRows?: Array<{ id: number }>;
    razorpayOrder?: { amount: number; notes: Record<string, string> } | "throw";
  }
) {
  const queries: string[] = [];
  const inserts: unknown[][] = [];
  let fetchCalls = 0;

  const sqlFn = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join("?");
    queries.push(q);
    if (q.includes("PAYMENT_ATTEMPT_INITIATED")) return Promise.resolve(opts.anchorRows ?? []);
    if (q.includes("subscription_plan_prices")) {
      return Promise.resolve([{ id: 9, billing_cycle: "monthly", amount: 19, gst_percent: 18, name: "GMitra Plus" }]);
    }
    if (q.includes("SELECT id") && q.includes("razorpay_payment_id =")) {
      return Promise.resolve(opts.existingRows ?? []);
    }
    if (q.includes("INSERT INTO customer_subscriptions")) {
      inserts.push(values);
      return Promise.resolve([{ id: 101 }]);
    }
    return Promise.resolve([]);
  }) as unknown as Record<string, unknown> & ((...a: unknown[]) => Promise<unknown>);
  (sqlFn as unknown as { begin: unknown }).begin = async (fn: (tx: unknown) => Promise<unknown>) => fn(sqlFn);

  t.mock.module("../../db/client.js", {
    namedExports: {
      getSql: () => sqlFn,
      getDb: () => ({ update: () => ({ set: () => ({ where: async () => undefined }) }) }),
    },
  });
  t.mock.module("../../config/env.js", { namedExports: { getEnv: () => ({}) } });
  t.mock.module("../../services/payment/razorpayService.js", {
    namedExports: {
      createRazorpayOrder: async () => ({ id: "order_x" }),
      verifyRazorpaySignature: () => true,
      fetchRazorpayOrder: async () => {
        fetchCalls += 1;
        if (opts.razorpayOrder === "throw" || !opts.razorpayOrder) throw new Error("gateway down");
        return { id: "order_1", status: "paid", ...opts.razorpayOrder };
      },
    },
  });
  t.mock.module("../rider/rider-subscription.service.js", {
    namedExports: {
      priceWithGst: (subtotal: number, gstPercent: number) => {
        const gstAmount = Math.round(((subtotal * gstPercent) / 100) * 100) / 100;
        const total = Math.round((subtotal + gstAmount) * 100) / 100;
        return { subtotal, gstPercent, gstAmount, total, totalPaise: Math.round(total * 100) };
      },
    },
  });
  t.mock.module("./customer-subscription-refund.service.js", {
    namedExports: { reconcileActiveSubscriptionsForRefundedOrders: async () => undefined },
  });

  return {
    queries,
    inserts,
    fetchCalls: () => fetchCalls,
    load: () => import(`./customer-subscription.service.js?v=${Math.random()}`),
  };
}

const membershipAnchor: Anchor = {
  amount_paise: 2242,
  payload: { flow: "customer_subscription", customer_id: "25", plan_id: "2", billing_cycle: "monthly" },
};

const baseArgs = {
  customerId: 25,
  planId: 2,
  billingCycle: "monthly" as const,
  razorpayOrderId: "order_1",
  razorpayPaymentId: "pay_1",
  razorpaySignature: "sig",
};

test("client verify matching the order's anchor activates, amount from the anchor", async (t) => {
  const h = setup(t, { anchorRows: [membershipAnchor] });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment(baseArgs);
  assert.equal(r.ok, true);
  assert.equal(h.inserts.length, 1);
  assert.ok(h.inserts[0]!.includes(22.42), "amount_paid is the order's amount");
  assert.equal(h.fetchCalls(), 0);
});

test("client verify for a different cycle than the order was created for is refused", async (t) => {
  const h = setup(t, { anchorRows: [membershipAnchor] });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment({ ...baseArgs, billingCycle: "yearly" });
  assert.equal(r.ok, false);
  assert.equal((r as { status: number }).status, 400);
  assert.equal(h.inserts.length, 0);
});

test("a signature from a non-membership order (wallet top-up) is refused", async (t) => {
  const h = setup(t, {
    anchorRows: [{ amount_paise: 100, payload: { flow: "customer_wallet_topup", customer_id: "25" } }],
  });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment(baseArgs);
  assert.equal(r.ok, false);
  assert.equal((r as { status: number }).status, 400);
  assert.equal(h.inserts.length, 0);
});

test("someone else's membership order is refused", async (t) => {
  const h = setup(t, { anchorRows: [membershipAnchor] });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment({ ...baseArgs, customerId: 26 });
  assert.equal(r.ok, false);
  assert.equal(h.inserts.length, 0);
});

test("no anchor: falls back to the Razorpay order's own notes", async (t) => {
  const h = setup(t, {
    razorpayOrder: {
      amount: 2242,
      notes: { type: "customer_subscription", customer_id: "25", plan_id: "2", billing_cycle: "monthly" },
    },
  });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment(baseArgs);
  assert.equal(r.ok, true);
  assert.equal(h.fetchCalls(), 1);
  assert.equal(h.inserts.length, 1);
});

test("no anchor and Razorpay unreachable: 503, nothing written (webhook/reconciler settle it)", async (t) => {
  const h = setup(t, { razorpayOrder: "throw" });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment(baseArgs);
  assert.equal(r.ok, false);
  assert.equal((r as { status: number }).status, 503);
  assert.equal(h.inserts.length, 0);
});

test("replayed verify for an already-recorded payment changes nothing", async (t) => {
  const h = setup(t, { anchorRows: [membershipAnchor], existingRows: [{ id: 77 }] });
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment(baseArgs);
  assert.equal(r.ok, true);
  assert.equal((r as { subscriptionId: number }).subscriptionId, 77);
  assert.equal(h.inserts.length, 0);
  assert.ok(
    !h.queries.some((q) => q.includes("UPDATE customer_subscriptions")),
    "no re-activation / re-extension / expiry of other rows"
  );
  assert.ok(h.queries.some((q) => q.includes("pg_advisory_xact_lock")), "payment-scoped lock taken");
});

test("webhook / reconciler (trusted order notes) skip the client binding lookup", async (t) => {
  const h = setup(t, {});
  const { verifyCustomerSubscriptionPayment } = await h.load();
  const r = await verifyCustomerSubscriptionPayment({ ...baseArgs, trustedOrderNotes: true });
  assert.equal(r.ok, true);
  assert.equal(h.fetchCalls(), 0);
  assert.ok(!h.queries.some((q) => q.includes("PAYMENT_ATTEMPT_INITIATED")));
  assert.equal(h.inserts.length, 1);
});
