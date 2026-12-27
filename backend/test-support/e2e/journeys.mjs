#!/usr/bin/env node
/**
 * MOCK-BASED customer journeys over HTTP against an isolated backend
 * (backend/test-support/e2e/stack.sh). Every provider is the local mock
 * (mock-external.mjs): OTP/SMS, Razorpay, Mapbox, push. Real Razorpay test mode
 * is out of scope (it needs keys).
 *
 *   node backend/test-support/e2e/journeys.mjs --out <dir> [--base http://127.0.0.1:3000]
 *        [--known-gaps backend/test-support/e2e/known-gaps.json]
 *
 * Each step records method, path, HTTP status, duration and a short note. A step
 * whose prerequisite failed is recorded as "blocked". Steps listed in the
 * known-gaps file (with the reason) are reported as "known gap" and do not fail
 * the run; any other failure exits 1. A listed step that PASSES also exits 1
 * ("known gap now passes"): the entry must be deleted, so the list cannot go
 * stale and hide a later regression. Writes results.json and results.md.
 * Reads the job's test-only secrets from $E2E_DIR/secrets.env; never prints them.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = { out: "e2e-results", base: "http://127.0.0.1:3000", control: "http://127.0.0.1:4011", knownGaps: "" };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") opt.out = args[++i];
  else if (args[i] === "--base") opt.base = args[++i];
  else if (args[i] === "--control") opt.control = args[++i];
  else if (args[i] === "--known-gaps") opt.knownGaps = args[++i];
}
mkdirSync(opt.out, { recursive: true });

const E2E_DIR = process.env.E2E_DIR || (process.env.RUNNER_TEMP ? join(process.env.RUNNER_TEMP, "e2e") : "/tmp/e2e");
const secrets = Object.fromEntries(
  readFileSync(join(E2E_DIR, "secrets.env"), "utf8")
    .split("\n")
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
);
const knownGaps = opt.knownGaps && existsSync(opt.knownGaps) ? JSON.parse(readFileSync(opt.knownGaps, "utf8")) : {};

// Synthetic customer location: inside the seeded store cluster (seed.sql).
const HOME = { lat: 22.573, lng: 88.3645 };
const DROP = { lat: 22.5805, lng: 88.372 };
const haversineKm = (a, b) => {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const RUN = Date.now().toString(36);
const PHONE = `+91700002${String(Date.now()).slice(-4)}`;
const DEVICE = `e2e-device-${RUN}`;

const results = [];
const ctx = {};

async function call(method, path, { token, body, headers = {}, raw } = {}) {
  const started = performance.now();
  const h = { accept: "application/json", ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) {
    payload = raw;
    h["content-type"] = "application/json";
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    h["content-type"] = "application/json";
  }
  const res = await fetch(opt.base + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, ms: Math.round(performance.now() - started) };
}

const brief = (r) => {
  const j = r?.json;
  const msg = j && typeof j === "object" ? j.message ?? j.error ?? j.code ?? "" : "";
  return String(typeof msg === "string" ? msg : JSON.stringify(msg) || r?.text || "").replace(/\s+/g, " ").slice(0, 200);
};

/**
 * step(journey, name, needs[], fn): fn returns { ok, status, method, path, ms, note }.
 * Throws are failures. Missing prerequisites (ctx keys) → blocked.
 */
async function step(journey, name, needs, fn) {
  const key = `${journey} / ${name}`;
  const missing = needs.filter((k) => ctx[k] === undefined || ctx[k] === null);
  let rec;
  if (missing.length) {
    rec = { journey, name, result: "blocked", note: `needs ${missing.join(", ")}` };
  } else {
    try {
      const r = await fn();
      rec = { journey, name, result: r.ok ? "pass" : "fail", status: r.status, method: r.method, path: r.path, ms: r.ms, note: r.note ?? "" };
    } catch (e) {
      rec = { journey, name, result: "fail", note: `exception: ${String(e?.message ?? e).slice(0, 200)}` };
    }
  }
  if (rec.result !== "pass" && knownGaps[key]) {
    rec.knownGap = knownGaps[key];
  } else if (rec.result === "pass" && knownGaps[key]) {
    rec.result = "fail";
    rec.note = `known gap now passes: delete "${key}" from known-gaps.json (${rec.note ?? ""})`;
  }
  results.push(rec);
  const tag = rec.result === "pass" ? "PASS" : rec.knownGap ? `KNOWN-GAP(${rec.result})` : rec.result.toUpperCase();
  console.log(`[${tag}] ${key} ${rec.status ?? ""} ${rec.ms ?? ""}ms ${rec.note ?? ""}`);
  return rec;
}

const http = (method, path, init, check, note) => async () => {
  const r = await call(method, path, init);
  const verdict = check(r);
  return { ok: verdict === true, status: r.status, method, path: path.split("?")[0], ms: r.ms, note: verdict === true ? note?.(r) ?? "" : `${verdict === false ? "" : verdict + "; "}${brief(r)}` };
};
const is2xx = (r) => r.status >= 200 && r.status < 300;
/** First object (depth-first) in a JSON answer that satisfies pred. */
function findObj(v, pred, depth = 0) {
  if (!v || typeof v !== "object" || depth > 8) return null;
  if (!Array.isArray(v) && pred(v)) return v;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const hit = findObj(x, pred, depth + 1);
    if (hit) return hit;
  }
  return null;
}
const has = (r, s) => r.text.includes(s);

const control = async (path, init) => {
  const res = await fetch(opt.control + path, init);
  return { status: res.status, json: await res.json().catch(() => null) };
};
const hmac = (key, data) => createHmac("sha256", key).update(data).digest("hex");

async function sendWebhook(event, paymentEntity, orderEntity) {
  const bodyObj = {
    entity: "event",
    account_id: "acc_E2E",
    event,
    contains: orderEntity ? ["payment", "order"] : ["payment"],
    payload: { payment: { entity: paymentEntity }, ...(orderEntity ? { order: { entity: orderEntity } } : {}) },
    created_at: Math.floor(Date.now() / 1000),
  };
  const raw = JSON.stringify(bodyObj);
  return call("POST", "/v1/payment/razorpay/webhook", {
    raw,
    headers: {
      "x-razorpay-signature": hmac(secrets.RAZORPAY_WEBHOOK_SECRET, raw),
      "x-razorpay-event-id": `evt_E2E${randomBytes(6).toString("hex")}`,
    },
  });
}

// ---------------------------------------------------------------------------
// J1 sign-in via mocked OTP
// ---------------------------------------------------------------------------
await step("platform", "health", [], http("GET", "/v1/health", {}, is2xx));
await step("auth", "OTP request (SMS to the mock)", [], async () => {
  const r = await call("POST", "/v1/auth/otp/request", { body: { phoneE164: PHONE, appType: "customer" } });
  if (is2xx(r)) ctx.requestId = r.json?.requestId;
  return { ok: is2xx(r) && Boolean(r.json?.requestId), status: r.status, method: "POST", path: "/v1/auth/otp/request", ms: r.ms, note: is2xx(r) ? `smsSent=${r.json?.smsSent}` : brief(r) };
});
await step("auth", "OTP captured by the SMS mock", ["requestId"], async () => {
  const r = await control(`/otp?mobile=${PHONE.slice(-10)}`);
  if (r.status === 200) ctx.otp = r.json.otp;
  return { ok: r.status === 200, status: r.status, method: "GET", path: "mock:/otp", note: r.status === 200 ? "6-digit code captured" : "no OTP reached the mock" };
});
await step("auth", "wrong OTP is rejected", ["requestId"], async () => {
  const r = await call("POST", "/v1/auth/otp/verify", {
    body: { requestId: ctx.requestId, phoneE164: PHONE, otp: ctx.otp === "000000" ? "111111" : "000000", deviceId: DEVICE, appType: "customer" },
  });
  return { ok: r.status >= 400 && r.status < 500, status: r.status, method: "POST", path: "/v1/auth/otp/verify", ms: r.ms, note: brief(r) };
});
await step("auth", "OTP verify issues a customer session", ["requestId", "otp"], async () => {
  const r = await call("POST", "/v1/auth/otp/verify", {
    body: { requestId: ctx.requestId, phoneE164: PHONE, otp: ctx.otp, deviceId: DEVICE, appType: "customer", deviceType: "mobile", deviceName: "e2e" },
  });
  if (is2xx(r)) ctx.token = r.json?.accessToken;
  return { ok: is2xx(r) && Boolean(r.json?.accessToken) && r.json?.role === "customer", status: r.status, method: "POST", path: "/v1/auth/otp/verify", ms: r.ms, note: is2xx(r) ? `role=${r.json?.role}` : brief(r) };
});
await step("auth", "profile with the session", ["token"], http("GET", "/v1/me/profile", { token: ctx.token }, is2xx));

// ---------------------------------------------------------------------------
// J2 Home / discovery
// ---------------------------------------------------------------------------
const q = `lat=${HOME.lat}&lng=${HOME.lng}`;
await step("home", "app categories", [], http("GET", "/v1/user-app/categories", {}, is2xx));
await step("home", "featured offers", [], http("GET", `/v1/offers/featured?${q}`, { token: ctx.token }, is2xx));
await step("home", "items under price", [], http("GET", `/v1/food-home/items-under-price?${q}`, { token: ctx.token }, is2xx));
await step("home", "search suggest", [], http("GET", `/v1/search/suggest?q=E2E&${q}`, { token: ctx.token }, is2xx));
await step("home", "search", [], http("GET", `/v1/search?q=biryani&${q}`, { token: ctx.token }, is2xx));

// ---------------------------------------------------------------------------
// J3 Store list
// ---------------------------------------------------------------------------
await step("stores", "store list near the customer", [], async () => {
  const r = await call("GET", `/v1/merchants?${q}&distanceMode=air&limit=80`, { token: ctx.token });
  const store = findObj(r.json, (o) => Object.values(o).includes("E2E Biryani House"));
  if (store) ctx.storeKey = String(store.storeId ?? store.store_id ?? store.publicId ?? store.id);
  const verdict = !is2xx(r) ? brief(r) : !store ? "seeded store missing" : has(r, "E2E Far Away Cafe") ? "out-of-radius store listed" : "";
  return { ok: !verdict, status: r.status, method: "GET", path: "/v1/merchants", ms: r.ms, note: verdict || `in-range stores listed, far store excluded; store key ${ctx.storeKey}` };
});
await step("stores", "nearby stores", [], http("GET", `/v1/stores/nearby?${q}`, { token: ctx.token }, is2xx));

// ---------------------------------------------------------------------------
// J4 Menu and item options (ids taken from the API's own answers, as the app does)
// ---------------------------------------------------------------------------
await step("menu", "store menu", ["storeKey"], async () => {
  const r = await call("GET", `/v1/merchants/${encodeURIComponent(ctx.storeKey)}/menu?${q}`, { token: ctx.token });
  const item = findObj(r.json, (o) => Object.values(o).includes("E2E item 1-1-1"));
  if (item) {
    // As the app: the public item id names the item in menu URLs; the numeric
    // menuItemId goes into the cart (orderNormalizer rejects anything else).
    ctx.itemKey = String(item.id ?? item.itemId ?? item.item_id);
    if (Number(item.menuItemId) > 0) ctx.itemPk = Number(item.menuItemId);
    ctx.itemPrice = Number(item.sellingPrice ?? item.selling_price ?? item.price ?? item.basePrice ?? item.base_price ?? 105);
  }
  return { ok: is2xx(r) && Boolean(item) && Boolean(ctx.itemPk), status: r.status, method: "GET", path: "/v1/merchants/:id/menu", ms: r.ms, note: is2xx(r) ? (item ? `item id ${ctx.itemKey} (menuItemId ${ctx.itemPk ?? "missing"}), price ${ctx.itemPrice}` : "seeded item missing") : brief(r) };
});
await step("menu", "menu version", ["storeKey"], http("GET", `/v1/merchants/${encodeURIComponent(ctx.storeKey ?? "")}/menu/version`, { token: ctx.token }, is2xx));
await step("menu", "live status", ["storeKey"], http("GET", `/v1/merchants/${encodeURIComponent(ctx.storeKey ?? "")}/live-status`, { token: ctx.token }, is2xx));
await step("menu", "item options (full config)", ["storeKey", "itemKey"], http("GET", `/v1/merchants/${encodeURIComponent(ctx.storeKey ?? "")}/menu/items/${encodeURIComponent(ctx.itemKey ?? "")}/full-config`, { token: ctx.token }, is2xx));
await step("offers", "store offers", ["storeKey"], http("GET", `/v1/offers/store/${encodeURIComponent(ctx.storeKey ?? "")}`, { token: ctx.token }, is2xx));

// ---------------------------------------------------------------------------
// J5 Bill quote (server-authoritative)
// ---------------------------------------------------------------------------
// As the app's cart: menuItemId is the numeric id, sent as a string (orders/pending's
// schema types it z.string(); orderNormalizer then requires a positive integer).
const cartItems = [{ menuItemId: ctx.itemPk == null ? undefined : String(ctx.itemPk), itemName: "E2E item 1-1-1", quantity: 2, basePrice: ctx.itemPrice, addons: [] }];
const merchantKey = String(ctx.storeKey ?? "GME2E-S1");
// A delivery order needs a saved address (orders/fulfillment-address.ts); the app
// saves one (POST /v1/me/addresses) and checks out with its id. Synthetic address,
// saved without a pincode (the app's shape when reverse geocoding finds none): the
// geo hierarchy a pincode resolves through (states … pincodes) has no CREATE TABLE
// anywhere in the repository, so it is not in this database, and the delivery fee
// comes from the platform fallback slabs (0366/0392). Geo-slab pricing is therefore
// not covered here (WAVE3_TEST_INFRA.md, known limitations).
await step("address", "save a delivery address", ["token"], async () => {
  const r = await call("POST", "/v1/me/addresses", {
    token: ctx.token,
    body: { label: "E2E", fullAddress: "9 Synthetic Road, E2E Block", city: "Kolkata", state: "West Bengal", country: "IN", latitude: DROP.lat, longitude: DROP.lng, isDefault: true },
  });
  if (is2xx(r) && Number.isInteger(r.json?.id)) ctx.addressId = r.json.id;
  return { ok: is2xx(r) && ctx.addressId != null, status: r.status, method: "POST", path: "/v1/me/addresses", ms: r.ms, note: is2xx(r) ? `addressId=${ctx.addressId ?? "missing"}` : brief(r) };
});
await step("bill", "bill quote", ["token", "itemPk", "addressId"], async () => {
  const r = await call("POST", "/v1/billing/calculate", {
    token: ctx.token,
    body: { merchantId: merchantKey, items: cartItems, addressId: ctx.addressId, serviceType: "FOOD", deliveryType: "delivery" },
  });
  // billing.routes.ts answers finalAmount (payable) and itemTotal (the cart lines).
  const total = Number(r.json?.finalAmount);
  const items = Number(r.json?.itemTotal);
  const priced = is2xx(r) && r.json?.serviceable === true && total > 0 && items > 0;
  if (priced) ctx.billTotal = total;
  return { ok: priced, status: r.status, method: "POST", path: "/v1/billing/calculate", ms: r.ms, note: is2xx(r) ? `serviceable=${r.json?.serviceable} itemTotal=${r.json?.itemTotal} deliveryFee=${r.json?.deliveryFee} finalAmount=${r.json?.finalAmount}` : brief(r) };
});

// ---------------------------------------------------------------------------
// J6 Checkout with mocked payment + webhook finalisation
// ---------------------------------------------------------------------------
await step("checkout", "pending order", ["token", "itemPk", "addressId"], async () => {
  const r = await call("POST", "/v1/orders/pending", {
    token: ctx.token,
    body: { merchantId: merchantKey, items: cartItems, addressId: String(ctx.addressId), paymentMethod: "online", deliveryType: "delivery", idempotencyKey: `e2e-${RUN}-1` },
  });
  if (is2xx(r)) {
    ctx.pendingId = r.json?.pendingId;
    ctx.pendingAmount = r.json?.amount;
  }
  // Same cart, same address: the order is charged what the bill quoted (when it quoted).
  // The pending order's amount is in paise (order.placement.service.ts), the bill in rupees.
  const amountPaise = Number(r.json?.amount);
  const matchesQuote = ctx.billTotal == null || amountPaise === Math.round(ctx.billTotal * 100);
  return {
    ok: is2xx(r) && Boolean(r.json?.pendingId) && Number.isInteger(amountPaise) && matchesQuote, status: r.status, method: "POST", path: "/v1/orders/pending", ms: r.ms,
    note: is2xx(r) ? `amount=${r.json?.amount} paise (bill quote ₹${ctx.billTotal ?? "n/a"}${matchesQuote ? "" : ", MISMATCH"})` : brief(r),
  };
});
await step("checkout", "payment order at the (mock) gateway", ["token", "pendingId"], async () => {
  const r = await call("POST", "/v1/payment/create-order", {
    token: ctx.token,
    // As the app: the pending order's amount (paise) is passed through unchanged.
    body: { amount: Number(ctx.pendingAmount), currency: "INR", pendingId: ctx.pendingId },
  });
  if (is2xx(r)) ctx.rzpOrderId = r.json?.orderId;
  return { ok: is2xx(r) && String(r.json?.orderId ?? "").startsWith("order_"), status: r.status, method: "POST", path: "/v1/payment/create-order", ms: r.ms, note: brief(r) };
});
await step("checkout", "customer pays (mock capture)", ["rzpOrderId"], async () => {
  const r = await control("/razorpay/pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order_id: ctx.rzpOrderId }) });
  if (r.status === 200) ctx.payment = r.json;
  return { ok: r.status === 200, status: r.status, method: "POST", path: "mock:/razorpay/pay" };
});
await step("checkout", "unsigned webhook is refused", ["payment"], async () => {
  const r = await call("POST", "/v1/payment/razorpay/webhook", {
    body: { event: "payment.captured", payload: { payment: { entity: ctx.payment } } },
    headers: { "x-razorpay-signature": "0".repeat(64) },
  });
  return { ok: r.status === 400, status: r.status, method: "POST", path: "/v1/payment/razorpay/webhook", ms: r.ms, note: brief(r) };
});
await step("checkout", "signed payment.captured webhook", ["payment"], async () => {
  const order = (await control(`/razorpay/order?id=${ctx.rzpOrderId}`)).json;
  const r = await sendWebhook("payment.captured", ctx.payment, order);
  return { ok: is2xx(r), status: r.status, method: "POST", path: "/v1/payment/razorpay/webhook", ms: r.ms, note: brief(r) };
});
await step("checkout", "order finalised (pending → order)", ["token", "pendingId"], async () => {
  let r;
  for (let i = 0; i < 20; i++) {
    r = await call("GET", `/v1/orders/pending/${encodeURIComponent(ctx.pendingId)}`, { token: ctx.token });
    const oid = r.json?.orderId ?? r.json?.order_id ?? r.json?.finalizedOrderId;
    if (is2xx(r) && oid) {
      ctx.orderId = String(oid);
      break;
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  if (!ctx.orderId && ctx.payment) {
    // The app's own path after checkout: finalize with the checkout signature.
    const f = await call("POST", "/v1/orders/finalize", {
      token: ctx.token,
      body: {
        pendingId: ctx.pendingId,
        razorpayOrderId: ctx.rzpOrderId,
        razorpayPaymentId: ctx.payment.id,
        razorpaySignature: hmac(secrets.RAZORPAY_KEY_SECRET, `${ctx.rzpOrderId}|${ctx.payment.id}`),
      },
    });
    if (is2xx(f) && f.json?.orderId) ctx.orderId = String(f.json.orderId);
    return { ok: Boolean(ctx.orderId), status: f.status, method: "POST", path: "/v1/orders/finalize", ms: f.ms, note: ctx.orderId ? "finalised by the app path (webhook had not)" : brief(f) };
  }
  return { ok: Boolean(ctx.orderId), status: r?.status, method: "GET", path: "/v1/orders/pending/:id", ms: r?.ms, note: ctx.orderId ? "finalised by the webhook" : brief(r) };
});

// Hand the order (and its customer) to the load test, which reads order detail.
if (ctx.orderId) {
  try {
    writeFileSync(join(E2E_DIR, "order-id.txt"), ctx.orderId);
    writeFileSync(join(E2E_DIR, "e2e-customer-phone.txt"), PHONE);
  } catch {
    /* the load test then skips order detail */
  }
}

// ---------------------------------------------------------------------------
// J7 Order status
// ---------------------------------------------------------------------------
await step("order", "order detail", ["token", "orderId"], http("GET", `/v1/orders/${encodeURIComponent(ctx.orderId ?? "")}`, { token: ctx.token }, is2xx, (r) => `status=${r.json?.status ?? r.json?.order?.status ?? "?"}`));
await step("order", "order list", ["token"], http("GET", "/v1/orders", { token: ctx.token }, is2xx));
await step("order", "order events", ["token", "orderId"], http("GET", `/v1/orders/${encodeURIComponent(ctx.orderId ?? "")}/events`, { token: ctx.token }, is2xx));

// ---------------------------------------------------------------------------
// J8 Cancellation and refund
// ---------------------------------------------------------------------------
await step("cancel", "customer cancels the paid order", ["token", "orderId"], async () => {
  const r = await call("POST", `/v1/orders/${encodeURIComponent(ctx.orderId)}/cancel`, {
    token: ctx.token,
    body: { reasonCode: "changed_mind", reasonText: "e2e journey cancel" },
  });
  if (is2xx(r)) ctx.cancelled = true;
  return { ok: is2xx(r), status: r.status, method: "POST", path: "/v1/orders/:id/cancel", ms: r.ms, note: is2xx(r) ? `status=${r.json?.status}` : brief(r) };
});
// A customer cancel before the merchant accepts promises a full refund of what was paid:
// one gateway refund of exactly the captured amount (paise), nothing more or less.
await step("cancel", "refund reached the (mock) gateway", ["cancelled", "payment"], async () => {
  let refunds = 0;
  for (let i = 0; i < 20 && refunds === 0; i++) {
    refunds = (await control("/calls")).json?.razorpay?.refunds ?? 0;
    if (!refunds) await new Promise((res) => setTimeout(res, 500));
  }
  const pay = refunds ? (await control(`/razorpay/payment?id=${encodeURIComponent(ctx.payment.id)}`)).json : null;
  const items = Array.isArray(pay?.refunds) ? pay.refunds : [];
  const refunded = items.reduce((n, r) => n + Number(r.amount ?? 0), 0);
  const ok = refunds === 1 && items.length === 1 && refunded === Number(pay?.amount) && Number(pay?.amount) > 0;
  return {
    ok,
    status: 200,
    method: "GET",
    path: "mock:/razorpay/payment",
    note: `refunds=${refunds} refunded=${refunded} of ${pay?.amount ?? "?"} paise`,
  };
});

// ---------------------------------------------------------------------------
// J9 Wallet top-up (credit) and balance
// ---------------------------------------------------------------------------
await step("wallet", "wallet balance", ["token"], async () => {
  const r = await call("GET", "/v1/me/wallet", { token: ctx.token });
  if (is2xx(r)) ctx.walletBefore = Number(r.json?.balance ?? r.json?.wallet?.balance ?? r.json?.availableBalance ?? 0);
  return { ok: is2xx(r), status: r.status, method: "GET", path: "/v1/me/wallet", ms: r.ms, note: is2xx(r) ? `balance=${ctx.walletBefore}` : brief(r) };
});
await step("wallet", "top-up intent", ["token"], async () => {
  const r = await call("POST", "/v1/me/wallet/topup/intent", { token: ctx.token, body: { amount: 200 } });
  if (is2xx(r)) ctx.topup = r.json;
  return { ok: is2xx(r) && Boolean(r.json?.razorpay_order_id), status: r.status, method: "POST", path: "/v1/me/wallet/topup/intent", ms: r.ms, note: brief(r) };
});
await step("wallet", "top-up paid and confirmed", ["token", "topup"], async () => {
  const pay = await control("/razorpay/pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order_id: ctx.topup.razorpay_order_id }) });
  if (pay.status !== 200) return { ok: false, status: pay.status, method: "POST", path: "mock:/razorpay/pay", note: "mock could not capture" };
  const r = await call("POST", "/v1/me/wallet/topup/confirm", {
    token: ctx.token,
    body: {
      intent_id: ctx.topup.intent_id,
      razorpay_order_id: ctx.topup.razorpay_order_id,
      razorpay_payment_id: pay.json.id,
      razorpay_signature: hmac(secrets.RAZORPAY_KEY_SECRET, `${ctx.topup.razorpay_order_id}|${pay.json.id}`),
    },
  });
  if (is2xx(r)) ctx.toppedUp = true;
  return { ok: is2xx(r), status: r.status, method: "POST", path: "/v1/me/wallet/topup/confirm", ms: r.ms, note: brief(r) };
});
await step("wallet", "balance shows the credit", ["token", "toppedUp"], async () => {
  const r = await call("GET", "/v1/me/wallet", { token: ctx.token });
  const after = Number(r.json?.balance ?? r.json?.wallet?.balance ?? r.json?.availableBalance ?? NaN);
  return { ok: is2xx(r) && after === (ctx.walletBefore ?? 0) + 200, status: r.status, method: "GET", path: "/v1/me/wallet", ms: r.ms, note: `before=${ctx.walletBefore} after=${after}` };
});
await step("wallet", "transactions list the top-up", ["token", "toppedUp"], async () => {
  const r = await call("GET", "/v1/me/wallet/transactions", { token: ctx.token });
  const credit = findObj(r.json, (o) => [o.amount, o.amount_inr, o.amountInr].some((a) => Number(a) === 200));
  return { ok: is2xx(r) && Boolean(credit), status: r.status, method: "GET", path: "/v1/me/wallet/transactions", ms: r.ms, note: is2xx(r) ? (credit ? "₹200 credit listed" : "no ₹200 credit in the list") : brief(r) };
});

// ---------------------------------------------------------------------------
// J10 Ride and parcel: quote and booking
// ---------------------------------------------------------------------------
const trip = { pickupLat: HOME.lat, pickupLng: HOME.lng, dropLat: DROP.lat, dropLng: DROP.lng };
// Request shapes as the customer app sends them (services/rideAvailability.service.ts,
// rideQuote.service.ts, parcelQuote.service.ts, ride-searching.tsx, parcel-searching.tsx).
const firstEligible = (quotes) => {
  for (const [code, q] of Object.entries(quotes ?? {})) {
    if (q && q.ok !== false && q.eligible && Number(q.finalFare) > 0) return { code, fare: Number(q.finalFare) };
  }
  return null;
};
await step("ride", "availability", ["token"], async () => {
  const r = await call("GET", `/v1/rides/availability?pickupLat=${HOME.lat}&pickupLng=${HOME.lng}&serviceType=person_ride`, { token: ctx.token });
  if (is2xx(r) && Array.isArray(r.json?.catalogCodes) && r.json.catalogCodes.length > 0) ctx.rideCatalog = r.json.catalogCodes;
  return { ok: is2xx(r) && !!ctx.rideCatalog, status: r.status, method: "GET", path: "/v1/rides/availability", ms: r.ms, note: is2xx(r) ? `catalogCodes=${(ctx.rideCatalog ?? []).length} nearbyRiders=${r.json?.nearbyRiderCount}` : brief(r) };
});
await step("ride", "quote (batch)", ["token", "rideCatalog"], async () => {
  const r = await call("POST", "/v1/rides/quote-batch", { token: ctx.token, body: { ...trip, stops: [], catalogCodes: ctx.rideCatalog.slice(0, 20) } });
  const pick = is2xx(r) ? firstEligible(r.json?.quotes) : null;
  if (pick) {
    ctx.rideCode = pick.code;
    ctx.rideFare = pick.fare;
  }
  const n = Object.keys(r.json?.quotes ?? {}).length;
  return { ok: is2xx(r) && !!pick, status: r.status, method: "POST", path: "/v1/rides/quote-batch", ms: r.ms, note: is2xx(r) ? (pick ? `quotes=${n}, ${pick.code} fare ${pick.fare}` : `quotes=${n}, none eligible`) : brief(r) };
});
await step("ride", "book a ride (cash)", ["token", "rideCode"], async () => {
  const r = await call("POST", "/v1/rides", {
    token: ctx.token,
    body: { ...trip, pickupAddress: "1 Synthetic Lane", dropAddress: "9 Synthetic Road", rideType: ctx.rideCode, estimatedFare: ctx.rideFare, paymentMethod: "cash", bookedForSelf: true },
  });
  if (is2xx(r)) ctx.rideOrderId = r.json?.orderId ?? r.json?.id ?? r.json?.ride?.id;
  return { ok: is2xx(r), status: r.status, method: "POST", path: "/v1/rides", ms: r.ms, note: is2xx(r) ? `status=${r.json?.status}` : brief(r) };
});
await step("ride", "ride status", ["token", "rideOrderId"], http("GET", `/v1/rides/${encodeURIComponent(ctx.rideOrderId ?? "")}`, { token: ctx.token }, is2xx, (r) => `status=${r.json?.status}`));
await step("parcel", "quote (batch)", ["token"], async () => {
  const r = await call("POST", "/v1/parcel/quote-batch", {
    token: ctx.token,
    body: { ...trip, tripKm: Math.round(haversineKm(HOME, DROP) * 1.3 * 100) / 100, vehicleTypes: ["2_wheeler", "3_wheeler", "4_wheeler_non_ac"], paymentMode: "cash" },
  });
  const pick = is2xx(r) ? firstEligible(r.json?.quotes) : null;
  if (pick) {
    ctx.parcelVehicle = pick.code;
    ctx.parcelFare = pick.fare;
  }
  const n = Object.keys(r.json?.quotes ?? {}).length;
  return { ok: is2xx(r) && !!pick, status: r.status, method: "POST", path: "/v1/parcel/quote-batch", ms: r.ms, note: is2xx(r) ? (pick ? `quotes=${n}, ${pick.code} fare ${pick.fare}` : `quotes=${n}, none eligible`) : brief(r) };
});
await step("parcel", "book a parcel (cash)", ["token", "parcelVehicle"], async () => {
  const r = await call("POST", "/v1/parcel/", {
    token: ctx.token,
    body: { ...trip, pickupAddress: "1 Synthetic Lane", dropAddress: "9 Synthetic Road", vehicleCategory: ctx.parcelVehicle, estimatedFare: ctx.parcelFare, strictFareCheck: true, payAt: "pickup", receiverName: "E2E Receiver", receiverMobile: "+917000030001", paymentMethod: "cash" },
  });
  return { ok: is2xx(r), status: r.status, method: "POST", path: "/v1/parcel/", ms: r.ms, note: is2xx(r) ? `status=${r.json?.status}` : brief(r) };
});

// ---------------------------------------------------------------------------
// J11 Logout
// ---------------------------------------------------------------------------
await step("auth", "logout", ["token"], http("POST", "/v1/me/logout", { token: ctx.token, body: {} }, is2xx));

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const calls = (await control("/calls").catch(() => ({ json: null }))).json;
const counts = { pass: 0, fail: 0, blocked: 0, knownGap: 0 };
for (const r of results) {
  if (r.result === "pass") counts.pass++;
  else if (r.knownGap) counts.knownGap++;
  else counts[r.result]++;
}
const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 220);
const md = [
  "### End-to-end journeys (MOCK-BASED: OTP/SMS, Razorpay, Mapbox and push are local mocks)",
  "",
  `steps ${results.length}: pass ${counts.pass}, fail ${counts.fail}, blocked ${counts.blocked}, known gaps ${counts.knownGap}`,
  "",
  "| journey | step | result | HTTP | ms | note |",
  "|---|---|---|---:|---:|---|",
  ...results.map((r) => `| ${r.journey} | ${cell(r.name)} | ${r.result === "pass" ? "pass" : r.knownGap ? `known gap (${r.result})` : `**${r.result}**`} | ${r.status ?? ""} | ${r.ms ?? ""} | ${cell(r.knownGap ? `${r.knownGap} — ${r.note}` : r.note)} |`),
  "",
  "Mock provider calls (host method path status → count):",
  "",
  "```",
  ...Object.entries(calls?.calls ?? {}).map(([k, v]) => `${k} → ${v}`),
  `unmocked hosts: ${JSON.stringify(calls?.unmocked ?? {})}`,
  "```",
  "",
];
writeFileSync(join(opt.out, "results.json"), JSON.stringify({ counts, results, calls }, null, 2));
writeFileSync(join(opt.out, "results.md"), md.join("\n"));
console.log(md.join("\n"));
process.exit(counts.fail + counts.blocked > 0 ? 1 : 0);
