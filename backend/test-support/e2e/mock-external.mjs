#!/usr/bin/env node
/**
 * MOCK external services for the isolated end-to-end and load-test stacks
 * (.github/workflows/e2e-isolated.yml, load-test.yml). Mock-based only: no real
 * provider is ever contacted and no real key exists.
 *
 * The runner maps the provider host names to 127.0.0.1 (/etc/hosts) and the
 * backend trusts a CA generated in the job (NODE_EXTRA_CA_CERTS), so every HTTP
 * client in the backend (fetch, the Razorpay SDK's axios, ...) reaches this
 * server unchanged. Requests are routed by Host header:
 *   - control.msg91.com / api.msg91.com: OTP/SMS send; the OTP is captured;
 *   - api.razorpay.com: orders, payments, refunds, methods, QR codes;
 *   - api.mapbox.com: fixed routes (straight line x 1.3, 8 m/s), matrix, geocoding;
 *   - exp.host, fcm.googleapis.com, oauth2.googleapis.com: push accepted;
 *   - the Supabase host named by E2E_SUPABASE_HOST: /rest/v1/* is proxied to a real
 *     PostgREST (Supabase's REST server) on 127.0.0.1:E2E_REST_PORT (default 3001)
 *     that serves the e2e database, so supabase-js reads and writes the same rows
 *     the backend's SQL does; /auth/v1/* answers "no users"; anything else {};
 *   - anything else: 502 and recorded as "unmocked".
 *
 * Control API (plain HTTP, 127.0.0.1:E2E_MOCK_CONTROL_PORT, default 4011):
 *   GET  /otp?mobile=<digits>       last OTP sent to that number
 *   POST /razorpay/pay {order_id, method?}  capture a payment for a mock order
 *   GET  /razorpay/payment?id=<pay_…>  a mock payment (amount, amount_refunded) and its refunds
 *   GET  /calls                     counts per host + path pattern, unmocked hosts
 *   GET  /health
 *
 *   node mock-external.mjs --cert server.pem --key server.key [--port 443] [--log calls.jsonl]
 *
 * It logs method, host, path and status only (no bodies, no headers).
 */
import https from "node:https";
import http from "node:http";
import { readFileSync, appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const args = process.argv.slice(2);
const opt = { port: 443, cert: "", key: "", log: "", control: Number(process.env.E2E_MOCK_CONTROL_PORT || 4011) };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") opt.port = Number(args[++i]);
  else if (args[i] === "--cert") opt.cert = args[++i];
  else if (args[i] === "--key") opt.key = args[++i];
  else if (args[i] === "--log") opt.log = args[++i];
  else if (args[i] === "--control-port") opt.control = Number(args[++i]);
}
const SUPABASE_HOST = (process.env.E2E_SUPABASE_HOST || "supabase.e2e.test").toLowerCase();
const REST_PORT = Number(process.env.E2E_REST_PORT || 3001);
const REST_HEADERS = ["accept", "accept-profile", "authorization", "apikey", "content-profile", "content-type", "prefer", "range", "range-unit", "x-client-info"];

// supabase-js -> PostgREST: same path below /rest/v1, same query, method, body and
// the PostgREST-relevant headers; the answer is passed back unchanged.
async function proxyRest(req, res, url) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const headers = {};
  for (const h of REST_HEADERS) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
  if (body.length) headers["content-length"] = String(body.length);
  return await new Promise((resolve) => {
    const up = http.request(
      { host: "127.0.0.1", port: REST_PORT, method: req.method, path: url.pathname.slice("/rest/v1".length) + url.search, headers },
      (ur) => {
        const out = {};
        for (const h of ["content-type", "content-range", "preference-applied", "location"]) if (ur.headers[h] !== undefined) out[h] = ur.headers[h];
        res.writeHead(ur.statusCode ?? 502, out);
        ur.pipe(res);
        ur.on("end", () => resolve(ur.statusCode ?? 502));
      },
    );
    up.on("error", (e) => resolve(send(res, 502, { message: `e2e: PostgREST unreachable: ${String(e?.message ?? e).slice(0, 120)}` })));
    up.end(body);
  });
}

const otps = new Map(); // last 10 digits -> otp
const orders = new Map(); // order id -> order
const payments = new Map(); // payment id -> payment
const refunds = new Map(); // payment id -> refund[]
const counts = new Map();
const unmocked = new Map();
let seq = 0;
const now = () => Math.floor(Date.now() / 1000);
const id = (p) => `${p}_E2E${(++seq).toString(36).padStart(6, "0")}${randomBytes(3).toString("hex")}`;
const last10 = (s) => String(s ?? "").replace(/\D/g, "").slice(-10);

function record(host, method, path, status) {
  const pattern = path
    .split("?")[0]
    .replace(/\/(order|pay|rfnd|qr)_[A-Za-z0-9]+/g, "/:$1")
    .replace(/\/-?\d+(\.\d+)?,-?\d+(\.\d+)?(;-?\d+(\.\d+)?,-?\d+(\.\d+)?)*/g, "/:coords")
    .replace(/\/[0-9a-f-]{16,}/gi, "/:id");
  const k = `${host} ${method} ${pattern} ${status}`;
  counts.set(k, (counts.get(k) ?? 0) + 1);
  if (opt.log) {
    try {
      appendFileSync(opt.log, JSON.stringify({ t: Date.now(), host, method, path: path.split("?")[0], status }) + "\n");
    } catch {
      /* best effort */
    }
  }
}

function send(res, status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain" : "application/json", ...headers });
  res.end(text);
  return status;
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return Object.fromEntries(new URLSearchParams(raw));
  }
}

function capturePayment(orderId, method = "upi") {
  const order = orders.get(orderId);
  if (!order) return null;
  const pay = {
    id: id("pay"),
    entity: "payment",
    amount: order.amount,
    currency: order.currency,
    status: "captured",
    order_id: orderId,
    method,
    captured: true,
    amount_refunded: 0,
    refund_status: null,
    description: "e2e mock payment",
    email: "e2e@example.test",
    contact: "+910000000000",
    notes: order.notes ?? {},
    fee: 0,
    tax: 0,
    created_at: now(),
  };
  payments.set(pay.id, pay);
  order.status = "paid";
  order.amount_paid = order.amount;
  order.amount_due = 0;
  order.attempts = (order.attempts ?? 0) + 1;
  return pay;
}

function haversineM(a, b) {
  const R = 6371000;
  const toR = (d) => (d * Math.PI) / 180;
  const dLat = toR(b[1] - a[1]);
  const dLon = toR(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a[1])) * Math.cos(toR(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function parseCoords(seg) {
  return decodeURIComponent(seg)
    .split(";")
    .map((p) => p.split(",").map(Number))
    .filter((p) => p.length === 2 && p.every(Number.isFinite));
}

async function razorpay(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  if (m === "POST" && p === "/v1/orders") {
    const b = await readBody(req);
    const o = {
      id: id("order"),
      entity: "order",
      amount: Number(b.amount) || 0,
      amount_paid: 0,
      amount_due: Number(b.amount) || 0,
      currency: b.currency || "INR",
      receipt: b.receipt ?? null,
      offer_id: null,
      status: "created",
      attempts: 0,
      notes: b.notes ?? {},
      created_at: now(),
    };
    orders.set(o.id, o);
    return send(res, 200, o);
  }
  let mm;
  if ((mm = /^\/v1\/orders\/([^/]+)$/.exec(p)) && m === "GET") {
    const o = orders.get(mm[1]);
    return o ? send(res, 200, o) : send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
  }
  if ((mm = /^\/v1\/orders\/([^/]+)\/payments$/.exec(p)) && m === "GET") {
    const items = [...payments.values()].filter((x) => x.order_id === mm[1]);
    return send(res, 200, { entity: "collection", count: items.length, items });
  }
  if ((mm = /^\/v1\/payments\/([^/]+)$/.exec(p)) && m === "GET") {
    const x = payments.get(mm[1]);
    return x ? send(res, 200, x) : send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
  }
  if ((mm = /^\/v1\/payments\/([^/]+)\/capture$/.exec(p)) && m === "POST") {
    const x = payments.get(mm[1]);
    if (!x) return send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
    x.status = "captured";
    x.captured = true;
    return send(res, 200, x);
  }
  if ((mm = /^\/v1\/payments\/([^/]+)\/refunds?$/.exec(p))) {
    const x = payments.get(mm[1]);
    if (!x) return send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
    if (m === "GET") {
      const items = refunds.get(x.id) ?? [];
      return send(res, 200, { entity: "collection", count: items.length, items });
    }
    const b = await readBody(req);
    const amount = Number(b.amount) || x.amount - x.amount_refunded;
    if (amount <= 0 || x.amount_refunded + amount > x.amount) {
      return send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: "The amount is invalid" } });
    }
    const r = {
      id: id("rfnd"),
      entity: "refund",
      amount,
      currency: x.currency,
      payment_id: x.id,
      notes: b.notes ?? {},
      receipt: b.receipt ?? null,
      status: "processed",
      speed_processed: "normal",
      created_at: now(),
    };
    x.amount_refunded += amount;
    x.refund_status = x.amount_refunded >= x.amount ? "full" : "partial";
    if (x.amount_refunded >= x.amount) x.status = "refunded";
    refunds.set(x.id, [...(refunds.get(x.id) ?? []), r]);
    return send(res, 200, r);
  }
  if (p === "/v1/methods") return send(res, 200, { entity: "methods", card: true, upi: true, netbanking: { HDFC: "HDFC Bank" }, wallet: {} });
  if (p === "/v1/payments/qr_codes" && m === "POST") {
    const b = await readBody(req);
    return send(res, 200, {
      id: id("qr"),
      entity: "qr_code",
      status: "active",
      usage: b.usage ?? "single_use",
      type: "upi_qr",
      payment_amount: b.payment_amount ?? null,
      image_url: "https://example.test/qr.png",
      close_by: b.close_by ?? null,
      notes: b.notes ?? {},
      created_at: now(),
    });
  }
  if (/^\/v1\/payments\/qr_codes\/[^/]+\/payments/.test(p)) return send(res, 200, { entity: "collection", count: 0, items: [] });
  if (/^\/v1\/payments\/qr_codes\/[^/]+\/close/.test(p)) return send(res, 200, { status: "closed" });
  return send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: `mock: ${m} ${p} not implemented` } });
}

// Google/Mapbox encoded polyline of [lng, lat] points (lat first in the encoding).
function encodePolyline(points, precision) {
  const f = 10 ** precision;
  let out = "";
  let pLat = 0;
  let pLng = 0;
  const enc = (v) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    let s = "";
    while (x >= 0x20) {
      s += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    return s + String.fromCharCode(x + 63);
  };
  for (const [lng, lat] of points) {
    const la = Math.round(lat * f);
    const ln = Math.round(lng * f);
    out += enc(la - pLat) + enc(ln - pLng);
    pLat = la;
    pLng = ln;
  }
  return out;
}

// The geometry format the caller asked for (Mapbox default: polyline, precision 5).
function routeGeometry(points, url) {
  const g = url.searchParams.get("geometries") ?? "polyline";
  if (g === "geojson") return { type: "LineString", coordinates: points };
  return encodePolyline(points, g === "polyline6" ? 6 : 5);
}

async function mapbox(req, res, url) {
  const p = url.pathname;
  let mm;
  if ((mm = /^\/directions\/v5\/mapbox\/[^/]+\/([^/]+?)(\.json)?$/.exec(p))) {
    const c = parseCoords(mm[1]);
    if (c.length < 2) return send(res, 422, { code: "InvalidInput", message: "need two coordinates" });
    let distance = 0;
    for (let i = 1; i < c.length; i++) distance += haversineM(c[i - 1], c[i]) * 1.3;
    const duration = distance / 8;
    return send(res, 200, {
      code: "Ok",
      routes: [
        {
          distance,
          duration,
          weight: duration,
          weight_name: "routability",
          geometry: routeGeometry(c, url),
          legs: c.slice(1).map((_, i) => ({ distance: haversineM(c[i], c[i + 1]) * 1.3, duration: (haversineM(c[i], c[i + 1]) * 1.3) / 8, steps: [], summary: "" })),
        },
      ],
      waypoints: c.map((x) => ({ location: x, name: "" })),
      uuid: "e2e-mock",
    });
  }
  if ((mm = /^\/directions-matrix\/v1\/mapbox\/[^/]+\/([^/]+?)(\.json)?$/.exec(p))) {
    const c = parseCoords(mm[1]);
    const distances = c.map((a) => c.map((b) => haversineM(a, b) * 1.3));
    return send(res, 200, { code: "Ok", distances, durations: distances.map((r) => r.map((d) => d / 8)), sources: c.map((x) => ({ location: x })), destinations: c.map((x) => ({ location: x })) });
  }
  if (p.startsWith("/geocoding/") || p.startsWith("/search/")) {
    return send(res, 200, { type: "FeatureCollection", query: [], features: [], suggestions: [], attribution: "e2e mock" });
  }
  return send(res, 404, { message: "mock: not implemented" });
}

async function handle(req, res) {
  const host = String(req.headers.host ?? "").split(":")[0].toLowerCase();
  const url = new URL(req.url ?? "/", `https://${host || "unknown"}`);
  let status;
  try {
    if (host === "control.msg91.com" || host === "api.msg91.com") {
      const b = req.method === "POST" ? await readBody(req) : {};
      // Every send channel the backend may pick (v5 OTP, Flow, legacy sendotp.php, v2
      // sendsms): the number and the code arrive in the query string or the body.
      if (!url.pathname.includes("verify")) {
        const sp = url.searchParams;
        const mobile = sp.get("mobile") ?? sp.get("mobiles") ?? b.mobile ?? b.mobiles;
        const otp = sp.get("otp") ?? sp.get("OTP") ?? b.otp ?? b.OTP;
        if (mobile && otp) otps.set(last10(mobile), String(otp));
        for (const r of b.recipients ?? []) {
          const code = r.OTP ?? r.otp ?? r.Code ?? r.VAR1;
          if (r.mobiles && code) otps.set(last10(r.mobiles), String(code));
        }
        for (const m of b.sms ?? []) {
          const code = /\b(\d{4,8})\b/.exec(String(m.message ?? ""))?.[1];
          for (const to of m.to ?? []) if (code) otps.set(last10(to), code);
        }
      }
      status = send(res, 200, { type: "success", message: "e2e mock", request_id: randomBytes(12).toString("hex") });
    } else if (host === "api.razorpay.com") {
      status = await razorpay(req, res, url);
    } else if (host === "api.mapbox.com") {
      status = await mapbox(req, res, url);
    } else if (host === "events.mapbox.com") {
      status = send(res, 204, "");
    } else if (host === "exp.host") {
      const b = await readBody(req);
      const list = Array.isArray(b) ? b : [b];
      status = send(res, 200, { data: list.map(() => ({ status: "ok", id: randomBytes(8).toString("hex") })) });
    } else if (host === "oauth2.googleapis.com") {
      status = send(res, 200, { access_token: "e2e-mock-token", expires_in: 3600, token_type: "Bearer" });
    } else if (host === "fcm.googleapis.com") {
      status = send(res, 200, { name: `projects/e2e/messages/${randomBytes(6).toString("hex")}` });
    } else if (host === SUPABASE_HOST) {
      if (url.pathname.startsWith("/rest/v1/")) status = await proxyRest(req, res, url);
      else if (url.pathname.startsWith("/auth/v1/")) status = send(res, 404, { code: 404, msg: "e2e mock: no auth users" });
      else status = send(res, 200, {});
    } else if (host === "api.open-meteo.com" || host === "geocoding-api.open-meteo.com") {
      status = send(res, 200, { current: { temperature_2m: 28, weather_code: 0, precipitation: 0, rain: 0 }, results: [] });
    } else {
      unmocked.set(host, (unmocked.get(host) ?? 0) + 1);
      status = send(res, 502, { error: "e2e mock: unmocked host" });
    }
  } catch (e) {
    status = send(res, 500, { error: `e2e mock failure: ${String(e?.message ?? e).slice(0, 200)}` });
  }
  record(host, req.method, url.pathname + url.search, status);
}

const tls = { cert: readFileSync(opt.cert), key: readFileSync(opt.key) };
https.createServer(tls, (req, res) => void handle(req, res)).listen(opt.port, "127.0.0.1", () => {
  console.log(`[mock-external] https on 127.0.0.1:${opt.port}`);
});

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") return send(res, 200, { ok: true });
    if (url.pathname === "/otp") {
      const otp = otps.get(last10(url.searchParams.get("mobile")));
      return otp ? send(res, 200, { otp }) : send(res, 404, { error: "no otp for that number" });
    }
    if (url.pathname === "/razorpay/pay" && req.method === "POST") {
      const b = await readBody(req);
      const pay = capturePayment(String(b.order_id ?? ""), b.method);
      return pay ? send(res, 200, pay) : send(res, 404, { error: "unknown mock order" });
    }
    if (url.pathname === "/razorpay/order") {
      const o = orders.get(String(url.searchParams.get("id") ?? ""));
      return o ? send(res, 200, o) : send(res, 404, { error: "unknown mock order" });
    }
    if (url.pathname === "/razorpay/payment") {
      const x = payments.get(String(url.searchParams.get("id") ?? ""));
      return x ? send(res, 200, { ...x, refunds: refunds.get(x.id) ?? [] }) : send(res, 404, { error: "unknown mock payment" });
    }
    if (url.pathname === "/calls") {
      return send(res, 200, {
        calls: Object.fromEntries([...counts.entries()].sort()),
        unmocked: Object.fromEntries(unmocked),
        razorpay: { orders: orders.size, payments: payments.size, refunds: [...refunds.values()].reduce((n, r) => n + r.length, 0) },
      });
    }
    return send(res, 404, { error: "not found" });
  })
  .listen(opt.control, "127.0.0.1", () => console.log(`[mock-external] control on 127.0.0.1:${opt.control}`));
