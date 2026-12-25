#!/usr/bin/env node
/**
 * Load driver for .github/workflows/load-test.yml (MOCK-BASED isolated stack,
 * backend/test-support/e2e/stack.sh). Runs the same workload against the backend
 * currently listening on --base and records, per endpoint:
 *   latency p50/p95/p99 (ms), throughput (req/s), errors (non-2xx + network),
 *   SQL statements (pg_stat_database xact_commit + xact_rollback delta, read after
 *   the 10 s stats flush), Redis commands (INFO commandstats delta), backend CPU
 *   time (/proc/<pid>/stat) and memory (VmRSS / VmHWM).
 *
 *   node load.mjs --mode B --pid <backend pid> --out <dir> [--duration 20] [--connections 8]
 *        [--warmup 20] [--pg-container <id>] [--redis-container <id>] [--order-file <path>]
 *
 * Numbers from a GitHub runner are NOT production numbers: they compare modes on
 * one machine with one dataset. Writes <out>/load-<mode>.json.
 */
import http from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = {
  mode: "?", pid: 0, out: "load-results", base: "http://127.0.0.1:3000", control: "http://127.0.0.1:4011",
  duration: 20, connections: 8, warmup: 20, pg: "", redis: "", orderFile: "",
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const v = () => args[++i];
  if (a === "--mode") opt.mode = v();
  else if (a === "--pid") opt.pid = Number(v());
  else if (a === "--out") opt.out = v();
  else if (a === "--base") opt.base = v();
  else if (a === "--duration") opt.duration = Number(v());
  else if (a === "--connections") opt.connections = Number(v());
  else if (a === "--warmup") opt.warmup = Number(v());
  else if (a === "--pg-container") opt.pg = v();
  else if (a === "--redis-container") opt.redis = v();
  else if (a === "--order-file") opt.orderFile = v();
}
mkdirSync(opt.out, { recursive: true });
const base = new URL(opt.base);
const agent = new http.Agent({ keepAlive: true, maxSockets: opt.connections * 2 });
const HOME = { lat: 22.573, lng: 88.3645 };
const DROP = { lat: 22.5805, lng: 88.372 };

function request(method, path, { token, body } = {}) {
  return new Promise((resolve) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const headers = { accept: "application/json", "accept-encoding": "identity" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (payload) {
      headers["content-type"] = "application/json";
      headers["content-length"] = String(payload.length);
    }
    const started = process.hrtime.bigint();
    const req = http.request({ host: base.hostname, port: base.port, method, path, headers, agent }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, ms: Number(process.hrtime.bigint() - started) / 1e6, text: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.setTimeout(30_000, () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve({ status: 0, ms: Number(process.hrtime.bigint() - started) / 1e6, text: "" }));
    if (payload) req.write(payload);
    req.end();
  });
}
const json = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};

function sh(cmd, argv) {
  try {
    return execFileSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}
async function pgStatements() {
  if (!opt.pg) return null;
  await new Promise((r) => setTimeout(r, 11_000)); // PG15+ flushes backend counters every 10 s
  const out = sh("docker", ["exec", opt.pg, "psql", "-U", "gatimitra", "-d", "gatimitra", "-Atc",
    "SELECT pg_stat_clear_snapshot(); SELECT xact_commit + xact_rollback FROM pg_stat_database WHERE datname = current_database()"]);
  const n = Number(out.trim().split("\n").pop());
  return Number.isFinite(n) ? n : null;
}
function redisCommands() {
  if (!opt.redis) return null;
  const out = sh("docker", ["exec", opt.redis, "redis-cli", "INFO", "commandstats"]);
  let total = 0;
  const per = {};
  for (const line of out.split("\n")) {
    const m = /^cmdstat_([a-z|_-]+):calls=(\d+)/.exec(line.trim());
    if (m) {
      per[m[1]] = Number(m[2]);
      total += Number(m[2]);
    }
  }
  return { total, per };
}
function proc() {
  if (!opt.pid || !existsSync(`/proc/${opt.pid}/stat`)) return null;
  const stat = readFileSync(`/proc/${opt.pid}/stat`, "utf8");
  const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const status = readFileSync(`/proc/${opt.pid}/status`, "utf8");
  const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(status)?.[1] ?? 0);
  return { cpuTicks: Number(f[11]) + Number(f[12]), rssMb: kb("VmRSS") / 1024, hwmMb: kb("VmHWM") / 1024 };
}
const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};

// --- session for the authenticated endpoints (mocked OTP, as in journeys.mjs) ---
async function signIn() {
  // The customer the e2e journeys created (it owns the order read by "order detail").
  const phoneFile = opt.orderFile ? join(opt.orderFile, "..", "e2e-customer-phone.txt") : "";
  const phone = phoneFile && existsSync(phoneFile) ? readFileSync(phoneFile, "utf8").trim() : "+917000040001";
  const r1 = await request("POST", "/v1/auth/otp/request", { body: { phoneE164: phone, appType: "customer" } });
  const requestId = json(r1.text)?.requestId;
  if (!requestId) return { token: null, note: `otp request ${r1.status}` };
  const otpRes = await fetch(`${opt.control}/otp?mobile=${phone.slice(-10)}`).then((r) => r.json()).catch(() => null);
  const r2 = await request("POST", "/v1/auth/otp/verify", {
    body: { requestId, phoneE164: phone, otp: otpRes?.otp ?? "", deviceId: "e2e-load-device-1", appType: "customer" },
  });
  const token = json(r2.text)?.accessToken ?? null;
  return { token, note: token ? "signed in" : `otp verify ${r2.status}` };
}

function findObj(v, pred, depth = 0) {
  if (!v || typeof v !== "object" || depth > 8) return null;
  if (!Array.isArray(v) && pred(v)) return v;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const hit = findObj(x, pred, depth + 1);
    if (hit) return hit;
  }
  return null;
}

const session = await signIn();
// Ids as the API exposes them (the app takes them from the list and the menu).
const ids = { store: "GME2E-S1", item: 9900111, price: 105 };
{
  const list = json((await request("GET", `/v1/merchants?lat=${HOME.lat}&lng=${HOME.lng}&distanceMode=air&limit=80`)).text);
  const st = findObj(list, (o) => Object.values(o).includes("E2E Biryani House"));
  if (st) ids.store = String(st.storeId ?? st.store_id ?? st.publicId ?? st.id);
  const menu = json((await request("GET", `/v1/merchants/${encodeURIComponent(ids.store)}/menu?lat=${HOME.lat}&lng=${HOME.lng}`)).text);
  const it = findObj(menu, (o) => Object.values(o).includes("E2E item 1-1-1"));
  if (it) {
    // The cart carries the numeric menuItemId (the public item id is for menu URLs).
    if (Number(it.menuItemId) > 0) ids.item = Number(it.menuItemId);
    ids.price = Number(it.sellingPrice ?? it.selling_price ?? it.price ?? it.basePrice ?? it.base_price ?? 105);
  }
}
const orderId = opt.orderFile && existsSync(opt.orderFile) ? readFileSync(opt.orderFile, "utf8").trim() : "";
const q = `lat=${HOME.lat}&lng=${HOME.lng}`;
const endpoints = [
  { name: "merchants list", method: "GET", path: `/v1/merchants?${q}&distanceMode=air&limit=80` },
  { name: "menu", method: "GET", path: `/v1/merchants/${encodeURIComponent(ids.store)}/menu?${q}` },
  { name: "featured offers", method: "GET", path: `/v1/offers/featured?${q}` },
  {
    name: "bill quote", method: "POST", path: "/v1/billing/calculate", auth: true,
    body: { merchantId: ids.store, items: [{ menuItemId: String(ids.item), itemName: "E2E item 1-1-1", quantity: 2, basePrice: ids.price, addons: [] }], dropLat: DROP.lat, dropLon: DROP.lng, serviceType: "FOOD", deliveryType: "delivery" },
  },
  { name: "order detail", method: "GET", path: orderId ? `/v1/orders/${encodeURIComponent(orderId)}` : "", auth: true },
];

const results = [];
// Idle window first: what the backend does on its own (timers that stay on with
// DISABLE_BACKGROUND_JOBS=true) over the same duration, so per-endpoint counts can
// be read net of it.
{
  const sql0 = await pgStatements();
  const redis0 = redisCommands();
  const p0 = proc();
  await new Promise((r) => setTimeout(r, opt.duration * 1000));
  const p1 = proc();
  const redis1 = redisCommands();
  const sql1 = await pgStatements();
  results.push({
    endpoint: "(idle, no requests)",
    requests: 0,
    sqlStatements: sql0 != null && sql1 != null ? sql1 - sql0 - 1 : null,
    redisCommands: redis0 && redis1 ? redis1.total - redis0.total - 1 : null,
    cpuMs: p0 && p1 ? (p1.cpuTicks - p0.cpuTicks) * 10 : null,
    rssMb: p1?.rssMb ?? null,
    peakRssMb: p1?.hwmMb ?? null,
  });
}
for (const ep of endpoints) {
  if (!ep.path) {
    results.push({ endpoint: ep.name, skipped: "no order exists in this stack (see the e2e checkout journey)" });
    continue;
  }
  if (ep.auth && !session.token) {
    results.push({ endpoint: ep.name, skipped: `no session: ${session.note}` });
    continue;
  }
  const init = { token: ep.auth ? session.token : undefined, body: ep.body };
  let firstStatus = 0;
  let sample = "";
  for (let i = 0; i < opt.warmup; i++) {
    const r = await request(ep.method, ep.path, init);
    if (i === 0) {
      firstStatus = r.status;
      sample = r.status >= 400 ? r.text.slice(0, 160) : "";
    }
  }
  const sql0 = await pgStatements();
  const redis0 = redisCommands();
  const p0 = proc();
  const lat = [];
  let errors = 0;
  const statuses = {};
  const deadline = Date.now() + opt.duration * 1000;
  const t0 = process.hrtime.bigint();
  await Promise.all(
    Array.from({ length: opt.connections }, async () => {
      while (Date.now() < deadline) {
        const r = await request(ep.method, ep.path, init);
        lat.push(r.ms);
        statuses[r.status] = (statuses[r.status] ?? 0) + 1;
        if (r.status < 200 || r.status >= 300) errors++;
      }
    }),
  );
  const elapsedS = Number(process.hrtime.bigint() - t0) / 1e9;
  const p1 = proc();
  const redis1 = redisCommands();
  const sql1 = await pgStatements();
  const n = lat.length;
  const redisDelta = redis0 && redis1 ? redis1.total - redis0.total - 1 /* the INFO call itself */ : null;
  const perCmd = {};
  if (redis0 && redis1) for (const [k, v] of Object.entries(redis1.per)) if (k !== "info" && v - (redis0.per[k] ?? 0) > 0) perCmd[k] = v - (redis0.per[k] ?? 0);
  results.push({
    endpoint: ep.name,
    requests: n,
    rps: Math.round((n / elapsedS) * 10) / 10,
    p50: pct(lat, 50),
    p95: pct(lat, 95),
    p99: pct(lat, 99),
    errors,
    statuses,
    warmupFirstStatus: firstStatus,
    warmupSample: sample,
    sqlStatements: sql0 != null && sql1 != null ? sql1 - sql0 - 1 /* the reading query */ : null,
    redisCommands: redisDelta,
    redisPerCommand: perCmd,
    cpuMs: p0 && p1 ? (p1.cpuTicks - p0.cpuTicks) * 10 : null,
    rssMb: p1?.rssMb ?? null,
    peakRssMb: p1?.hwmMb ?? null,
  });
  const x = results.at(-1);
  console.log(
    `[${opt.mode}] ${ep.name}: n=${n} rps=${x.rps} p50=${x.p50?.toFixed(1)} p95=${x.p95?.toFixed(1)} p99=${x.p99?.toFixed(1)} ` +
      `errors=${errors} sql=${x.sqlStatements} redis=${x.redisCommands} cpuMs=${x.cpuMs} rss=${x.rssMb?.toFixed(0)}MB statuses=${JSON.stringify(statuses)}`,
  );
}
writeFileSync(
  join(opt.out, `load-${opt.mode}.json`),
  JSON.stringify({ mode: opt.mode, session: session.note, duration: opt.duration, connections: opt.connections, warmup: opt.warmup, results }, null, 2),
);
agent.destroy();
