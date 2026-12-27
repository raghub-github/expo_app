/**
 * D-01 / W10-01 benchmark: server cost of one open live-order screen, before and after
 * order-state push.
 *
 * 1. Per request: the real customer handlers (order detail, tracking, ETA, ride status, my-orders
 *    list, partner-chat unread) run in process against the LOCAL database with the synthetic order
 *    fixtures (every kind and lifecycle state). Statements are counted EXACTLY for this process by
 *    a wire-protocol proxy (test-support/pg-wire-counter.ts), so other workstreams sharing the
 *    database do not distort them; background work a request starts (fire-and-forget) is counted
 *    by waiting for the connection to go quiet. Latency is local and indicative only.
 * 2. Per minute: a virtual-time simulation of the app's loops on one open order screen (app in
 *    front, screen focused) for 10 minutes, averaged over 40 phase offsets between the app-wide
 *    loop and the screen's loop. "before" encodes the loops of commit c720af45 (file references
 *    below); "after" uses the shipped cadence policy (apps/customer_app/lib/orderLiveCadence.ts).
 * 3. Statements, requests and bytes per minute = rates x measured per-request cost of that state.
 *
 *   DB_INTEGRATION_URL=postgres://gatimitra:dev@127.0.0.1:5433/gatimitra \
 *   node --import tsx/esm test-support/order-poll-bench.ts [requestsPerEndpoint=5]
 */
import { LIVE_CADENCE, ROOT_SKIP_IF_FRESHER_THAN_MS } from "../../apps/customer_app/lib/orderLiveCadence.ts";
import { startPgWireCounter, type WireCounts } from "./pg-wire-counter.js";
import {
  cleanupAllOrderFixtures,
  cleanupOrderFixtures,
  createOrderFixtures,
  type FixtureKind,
  type FixtureState,
  type OrderFixture,
} from "./order-fixtures.js";

const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL_PG = /^postgres(ql)?:\/\/([^:@]+):([^@]*)@(localhost|127\.0\.0\.1):(\d+)\/([^?]+)/;
const m = LOCAL_PG.exec(DB);
if (!m) throw new Error("DB_INTEGRATION_URL must be a local database");
const [, , user, pass, host, port, dbName] = m;
const N = Math.max(3, Number(process.argv[2] ?? 5));
const JWT_SECRET = "dev-jwt-secret-for-local-tests-only-0123456789";

const counter = await startPgWireCounter(host!, Number(port));
for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: `postgres://${user}:${pass}@127.0.0.1:${counter.port}/${dbName}`,
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: JWT_SECRET,
  // No Redis in this process: realtime publishes are no-ops (they are not part of polling cost).
  REDIS_REALTIME_ENABLED: "false",
});

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
// Rows an interrupted earlier bench run left behind (GMFX fixture prefix only).
await cleanupAllOrderFixtures(admin);
const set = await createOrderFixtures(admin);

const Fastify = (await import("fastify")).default;
const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
const { SignJWT } = await import("jose");
const { orderRoutes } = await import("../src/modules/orders/order.routes.js");
const { etaRoutes } = await import("../src/modules/eta/eta.routes.js");
const { rideRoutes } = await import("../src/modules/rides/ride.routes.js");
const app = Fastify({ logger: false });
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);
await app.register(orderRoutes, { prefix: "/v1/orders" });
await app.register(etaRoutes, { prefix: "/v1/eta" });
await app.register(rideRoutes, { prefix: "/v1/rides" });
await app.ready();
const token = await new SignJWT({ role: "customer" })
  .setProtectedHeader({ alg: "HS256" })
  .setSubject(set.customer.authSub)
  .setIssuedAt()
  .setExpirationTime("2h")
  .sign(new TextEncoder().encode(JWT_SECRET));

type Endpoint = "detail" | "tracking" | "eta" | "rideStatus" | "list" | "chatUnread";
const url = (e: Endpoint, id: string) =>
  ({
    detail: `/v1/orders/${id}`,
    tracking: `/v1/orders/${id}/tracking`,
    eta: `/v1/eta/orders/${id}`,
    rideStatus: `/v1/rides/${id}`,
    list: `/v1/orders?limit=50`,
    chatUnread: `/v1/orders/${id}/partner-chat/unread`,
  })[e];

type Cost = { statements: number; bytesOut: number; bytesDb: number; ms: number; status: number };
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ?? 0;
};

async function measure(e: Endpoint, o: OrderFixture): Promise<Cost & { minSt: number; maxSt: number; p95: number }> {
  const run = async (): Promise<Cost> => {
    await counter.quiet(40, 1_000);
    const before: WireCounts = counter.snapshot();
    const t0 = performance.now();
    const res = await app.inject({ method: "GET", url: url(e, o.orderIdText), headers: { authorization: `Bearer ${token}` } });
    const ms = performance.now() - t0;
    await counter.quiet(80, 3_000);
    const d = counter.since(before);
    return { statements: d.statements, bytesOut: res.rawPayload.length, bytesDb: d.bytesToServer + d.bytesFromServer, ms, status: res.statusCode };
  };
  await run();
  await run();
  const xs: Cost[] = [];
  for (let i = 0; i < N; i++) xs.push(await run());
  const avg = (f: (c: Cost) => number) => xs.reduce((a, c) => a + f(c), 0) / xs.length;
  return {
    statements: avg((c) => c.statements),
    bytesOut: avg((c) => c.bytesOut),
    bytesDb: avg((c) => c.bytesDb),
    ms: pct(xs.map((c) => c.ms), 50),
    p95: pct(xs.map((c) => c.ms), 95),
    status: xs[xs.length - 1]!.status,
    minSt: Math.min(...xs.map((c) => c.statements)),
    maxSt: Math.max(...xs.map((c) => c.statements)),
  };
}

/* ─── 1. per-request cost ─────────────────────────────────────────── */

type Row = { kind: FixtureKind; state: FixtureState; endpoint: Endpoint } & Awaited<ReturnType<typeof measure>>;
const rows: Row[] = [];
const endpointsFor = (o: OrderFixture): Endpoint[] =>
  o.orderType === "person_ride" ? ["detail", "tracking", "eta", "rideStatus"] : ["detail", "tracking", "eta", "chatUnread"];
try {
  for (const o of set.orders) {
    for (const e of endpointsFor(o)) rows.push({ kind: o.kind, state: o.state, endpoint: e, ...(await measure(e, o)) });
  }
  rows.push({ kind: "food", state: "placed", endpoint: "list", ...(await measure("list", set.orders[0]!)) });
} finally {
  await app.close().catch(() => undefined);
  const { resetDbPoolAsync } = await import("../src/db/client.js");
  await resetDbPoolAsync().catch(() => undefined);
  await cleanupOrderFixtures(admin, set).catch((err) => console.error("cleanup failed", err));
  await admin.end({ timeout: 5 });
  await counter.close();
}

/* ─── 2. virtual-time simulation of the app's loops ───────────────── */

type Scenario = { name: string; kind: "food" | "ride" | "parcel"; socket: boolean; push: boolean; after: boolean };
type Rates = Record<Endpoint, number> & { wsHints: number };

/** Requests per minute for one open order screen over `minutes`, averaged over phase offsets. */
function simulate(s: Scenario, minutes = 10, transitions = 0): Rates {
  const T = minutes * 60_000;
  const total: Rates = { detail: 0, tracking: 0, eta: 0, rideStatus: 0, list: 0, chatUnread: 0, wsHints: 0 };
  const PHASES = 40;
  for (let ph = 0; ph < PHASES; ph++) {
    const phase = Math.round((ph / PHASES) * 4_000);
    const events: Array<{ t: number; what: string }> = [];
    const loop = (what: string, every: number | false, offset: number) => {
      if (!every) return;
      for (let t = offset; t < T; t += every) events.push({ t, what });
    };
    if (!s.after) {
      // c720af45 — app/orders/[id].tsx:229-252 detail 4 s food / 5 s ride,parcel; :416 ETA 30 s;
      // :433 tracking 5 s while the location socket is down.
      loop("screenDetail", s.kind === "food" ? 4_000 : 5_000, 0);
      loop("screenEta", 30_000, 0);
      loop("screenTracking", s.socket ? false : 5_000, 0);
      // components/orders/FoodLiveTrackingScreen.tsx:244-257 invalidates the detail every 8 s.
      if (s.kind === "food") loop("screenDetail", 8_000, 0);
      // hooks/useOrderRealtime.ts:60-62,471-480 root status poll 4 s (detail + ETA unless socket up);
      // :63,482-489 location fallback 20 s while the socket is down.
      loop("rootStatus", 4_000, phase);
      loop("rootLocation", s.socket ? false : 20_000, phase);
      // hooks/useActiveOrdersHydration.ts:113 list every 8 s while live orders exist.
      loop("list", 8_000, phase);
    } else {
      const vis = { appActive: true, screenFocused: true };
      loop("screenDetail", s.push ? LIVE_CADENCE.pushFallbackMs : s.kind === "food" ? LIVE_CADENCE.foodDetailMs : LIVE_CADENCE.rideParcelDetailMs, 0);
      loop("screenEta", s.push ? LIVE_CADENCE.screenEtaPushHealthyMs : LIVE_CADENCE.screenEtaMs, 0);
      loop("screenTracking", s.socket ? false : LIVE_CADENCE.trackingSocketDownMs, 0);
      if (s.kind === "food" && !s.push) loop("screenDetail", LIVE_CADENCE.foodScreenRefreshTickMs, 0);
      loop("rootStatus", s.push ? LIVE_CADENCE.pushFallbackMs : LIVE_CADENCE.rootStatusMs, phase);
      loop("rootLocation", s.socket ? false : 20_000, phase);
      loop("list", s.push ? LIVE_CADENCE.pushFallbackMs : 8_000, phase);
      void vis;
    }
    // Ride / parcel tracking screens' own 15 s status query (RideAcceptedTrackingScreen.tsx:190,
    // ParcelLiveTrackingScreen.tsx:171): unchanged by W10-01.
    if (s.kind === "ride") loop("rideStatus", 15_000, 0);
    if (s.kind === "parcel") loop("screenDetailParcel", 15_000, 0);
    loop("chatUnread", 30_000, 0);
    // W10-01: each state change = one hint frame + one forced detail refetch.
    if (s.after && s.push && transitions > 0) {
      for (let i = 1; i <= transitions; i++) events.push({ t: Math.round((i * T) / (transitions + 1)), what: "hint" });
    }
    events.sort((a, b) => a.t - b.t);
    let lastDetailAt = -Infinity;
    for (const ev of events) {
      switch (ev.what) {
        case "screenDetail":
        case "screenDetailParcel":
          total.detail += 1;
          lastDetailAt = ev.t;
          break;
        case "screenEta":
          total.eta += 1;
          break;
        case "screenTracking":
        case "rootLocation":
          total.tracking += 1;
          break;
        case "rootStatus":
          if (!(s.after && ev.t - lastDetailAt < ROOT_SKIP_IF_FRESHER_THAN_MS)) {
            total.detail += 1;
            lastDetailAt = ev.t;
          }
          if (!s.socket) total.eta += 1;
          break;
        case "list":
          total.list += 1;
          break;
        case "rideStatus":
          total.rideStatus += 1;
          break;
        case "chatUnread":
          total.chatUnread += 1;
          break;
        case "hint":
          total.wsHints += 1;
          total.detail += 1;
          lastDetailAt = ev.t;
          break;
      }
    }
  }
  const out = {} as Rates;
  for (const k of Object.keys(total) as Array<keyof Rates>) out[k] = total[k] / PHASES / minutes;
  return out;
}

/* ─── 3. per-minute totals per state ──────────────────────────────── */

const cost = (kind: FixtureKind, state: FixtureState, e: Endpoint) =>
  rows.find((r) => r.kind === kind && r.state === state && r.endpoint === e) ??
  (e === "list" ? rows.find((r) => r.endpoint === "list") : undefined);

const TRANSITIONS: Record<"food" | "ride" | "parcel", number> = { food: 8, ride: 5, parcel: 6 };
const report: Array<Record<string, string | number>> = [];
for (const kind of ["food", "grocery", "ride", "parcel"] as const) {
  const simKind = kind === "grocery" ? "food" : kind;
  const live = (["placed", "accepted", "preparing", "assigned", "picked_up"] as const).filter((st) => rows.some((r) => r.kind === kind && r.state === st));
  for (const state of live) {
    for (const sc of [
      { name: "before, socket down", socket: false, push: false, after: false },
      { name: "before, socket up", socket: true, push: false, after: false },
      { name: "after, push down", socket: false, push: false, after: true },
      { name: "after, push healthy", socket: true, push: true, after: true },
    ]) {
      const rates = simulate({ ...sc, kind: simKind }, 10, sc.push ? TRANSITIONS[simKind] : 0);
      let reqs = 0;
      let st = 0;
      let bytes = 0;
      for (const e of ["detail", "tracking", "eta", "rideStatus", "list", "chatUnread"] as Endpoint[]) {
        const r = rates[e];
        if (!r) continue;
        const c = cost(kind, state, e);
        if (!c) continue;
        reqs += r;
        st += r * c.statements;
        bytes += r * c.bytesOut;
      }
      report.push({
        kind,
        state,
        scenario: sc.name,
        requestsPerMin: +reqs.toFixed(1),
        statementsPerMin: +st.toFixed(0),
        responseKBPerMin: +(bytes / 1024).toFixed(1),
        wsHintsPerMin: +rates.wsHints.toFixed(2),
        detailPerMin: +rates.detail.toFixed(2),
        trackingPerMin: +rates.tracking.toFixed(2),
        etaPerMin: +rates.eta.toFixed(2),
        listPerMin: +rates.list.toFixed(2),
      });
    }
  }
}

console.log("\n## Per request (statements exact for this process; latency local, indicative)\n");
console.log("| kind | state | endpoint | HTTP | statements (min–max) | response bytes | DB wire bytes | p50 ms | p95 ms |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const r of rows) {
  console.log(
    `| ${r.kind} | ${r.state} | ${r.endpoint} | ${r.status} | ${r.statements.toFixed(1)} (${r.minSt}–${r.maxSt}) | ${Math.round(r.bytesOut)} | ${Math.round(r.bytesDb)} | ${r.ms.toFixed(1)} | ${r.p95.toFixed(1)} |`,
  );
}
console.log("\n## Per minute, one open live-order screen (10-minute simulation, 40 phase offsets)\n");
console.log("| kind | state | scenario | requests/min | statements/min | response KB/min | WS hints/min | detail | tracking | eta | list |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of report) {
  console.log(
    `| ${r.kind} | ${r.state} | ${r.scenario} | ${r.requestsPerMin} | ${r.statementsPerMin} | ${r.responseKBPerMin} | ${r.wsHintsPerMin} | ${r.detailPerMin} | ${r.trackingPerMin} | ${r.etaPerMin} | ${r.listPerMin} |`,
  );
}
console.log(`\nrun ${set.runId}; ${N} measured requests per endpoint per order after 2 warm-ups`);
process.exit(0);
