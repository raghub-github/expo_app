/**
 * W11-01 benchmark: database statements, outbound provider calls and local latency per step of the
 * customer ride / parcel booking flow that can run against the LOCAL schema-only database:
 *
 *   - supply lookup (GET /v1/rides/availability) for person_ride and parcel, with the fixture riders
 *     (16 fresh dispatch-ready riders in the box; production has 24 riders in total);
 *   - fare quote and quote batch (POST /v1/rides/quote, /quote-batch): server-side routing and the
 *     fare engine (the local database has no fare configuration, so the answer is a refusal, but the
 *     routing and lookups up to that point are real);
 *   - rider accept (acceptOrderForRider) of a searching ride and parcel order.
 *
 * Tracking, status, ETA and history polling per lifecycle state are measured by order-poll-bench.
 * Statements are exact for this process (pg-wire-counter); outbound HTTP is counted per host by
 * wrapping fetch (no request is allowed to leave the machine: every external host is answered
 * with a refusal, so a "provider call" here is an attempt the step makes).
 *
 *   DB_INTEGRATION_URL=postgres://gatimitra:dev@127.0.0.1:5433/gatimitra \
 *   node --import tsx/esm test-support/ride-flow-bench.ts
 */
import { startPgWireCounter, type WireCounts } from "./pg-wire-counter.js";
import {
  cleanupAllOrderFixtures,
  cleanupOrderFixtures,
  createFixtureRiders,
  createOrderFixtures,
} from "./order-fixtures.js";

const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const m = /^postgres(ql)?:\/\/([^:@]+):([^@]*)@(localhost|127\.0\.0\.1):(\d+)\/([^?]+)/.exec(DB);
if (!m) throw new Error("DB_INTEGRATION_URL must be a local database");
const [, , user, pass, host, port, dbName] = m;

const counter = await startPgWireCounter(host!, Number(port));
for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
for (const k of ["MAPBOX_ACCESS_TOKEN", "MAPBOX_TOKEN", "OSRM_URL", "OSRM_BASE_URL", "GOOGLE_MAPS_API_KEY"]) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: `postgres://${user}:${pass}@127.0.0.1:${counter.port}/${dbName}`,
  DATABASE_POOL_MAX: "10",
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  REDIS_REALTIME_ENABLED: "false",
  RIDER_ELIGIBILITY_MODE: "off",
  RIDER_ACCEPT_REVALIDATE_MODE: "off",
});

// Outbound HTTP: count per host, never let it leave the machine.
const outbound = new Map<string, number>();
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") {
    outbound.set(u.hostname, (outbound.get(u.hostname) ?? 0) + 1);
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
await cleanupAllOrderFixtures(admin);
const set = await createOrderFixtures(admin, { kinds: ["ride", "parcel"], states: ["placed"] });
const riders = await createFixtureRiders(admin, set.runId, 16);
const ride = set.orders.find((o) => o.kind === "ride")!;
const parcel = set.orders.find((o) => o.kind === "parcel")!;
await admin`UPDATE orders_core SET status = 'assigned' WHERE id = ${ride.corePk}`;
// §43 capacity config, only when missing (removed afterwards).
const [settings] = await admin<{ id: number }[]>`
  INSERT INTO platform_dispatch_assignment_settings (id, allow_cross_service_assignments, person_ride_exclusive_mode, is_active)
  VALUES (1, FALSE, TRUE, TRUE) ON CONFLICT (id) DO NOTHING RETURNING id`;
const limitIds: number[] = [];
for (const st of ["food", "parcel", "person_ride"]) {
  const [have] = await admin`SELECT 1 FROM platform_service_assignment_limits WHERE service_type = ${st} AND is_active`;
  if (have) continue;
  const [row] = await admin<{ id: string }[]>`
    INSERT INTO platform_service_assignment_limits (service_type, max_active_assignments, exclusive_mode, is_active)
    VALUES (${st}, 1, FALSE, TRUE) RETURNING id`;
  limitIds.push(Number(row!.id));
}

const Fastify = (await import("fastify")).default;
const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
const { rideRoutes } = await import("../src/modules/rides/ride.routes.js");
const { acceptOrderForRider } = await import("../src/modules/rider/rider.orders.service.js");
const app = Fastify({ logger: false });
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);
await app.register(rideRoutes, { prefix: "/v1/rides" });
await app.ready();

type Step = { step: string; status: string; statements: number; ms: number; outbound: string };
const steps: Step[] = [];
async function measure(step: string, run: () => Promise<string>, repeat = 3): Promise<void> {
  await run().catch(() => undefined); // warm module imports and caches
  for (let i = 0; i < repeat; i++) {
    await counter.quiet(40, 1_000);
    outbound.clear();
    const before: WireCounts = counter.snapshot();
    const t0 = performance.now();
    let status: string;
    try {
      status = await run();
    } catch (err) {
      status = `throws ${(err as { statusCode?: number })?.statusCode ?? ""} ${String((err as Error)?.message).slice(0, 60)}`;
    }
    const ms = performance.now() - t0;
    await counter.quiet(80, 3_000);
    const d = counter.since(before);
    steps.push({
      step,
      status,
      statements: d.statements,
      ms,
      outbound: [...outbound].map(([h, n]) => `${h}×${n}`).join(", ") || "none",
    });
  }
}

const at = { lat: 22.579, lng: 88.368 };
const trip = { pickupLat: at.lat, pickupLng: at.lng, dropLat: 22.5958, dropLng: 88.4136 };
const inject = async (method: "GET" | "POST", url: string, payload?: unknown) => {
  const r = await app.inject({ method, url, payload: payload as object | undefined });
  const body = r.json() as { nearbyRiderCount?: number; code?: string; error?: string };
  const extra =
    body.nearbyRiderCount != null ? ` riders=${body.nearbyRiderCount}` : body.code ? ` ${body.code}` : "";
  return `${r.statusCode}${extra}`;
};

try {
  await measure("availability person_ride (16 fresh riders in box)", () =>
    inject("GET", `/v1/rides/availability?pickupLat=${at.lat}&pickupLng=${at.lng}`),
  );
  await measure("availability parcel (16 fresh riders in box)", () =>
    inject("GET", `/v1/rides/availability?pickupLat=${at.lat}&pickupLng=${at.lng}&serviceType=parcel`),
  );
  await measure("availability person_ride with tripKm (state lookup)", () =>
    inject("GET", `/v1/rides/availability?pickupLat=${at.lat}&pickupLng=${at.lng}&tripKm=5.2`),
  );
  await measure("quote (bike-lite)", () => inject("POST", "/v1/rides/quote", { ...trip, catalogCode: "bike-lite" }));
  await measure("quote-batch (3 codes)", () =>
    inject("POST", "/v1/rides/quote-batch", { ...trip, catalogCodes: ["bike-lite", "auto", "cab-economy"] }),
  );
  let r = 0;
  await measure(
    "rider accept: ride",
    async () => {
      const rid = riders[r++ % riders.length]!;
      await admin`UPDATE orders_core SET rider_id = NULL, status = 'assigned', current_status = 'SEARCHING_RIDER' WHERE id = ${ride.corePk}`;
      await admin`UPDATE orders_ride SET assigned_rider_id = NULL WHERE order_id = ${ride.corePk}`;
      await counter.quiet(40, 1_000);
      const s = await acceptOrderForRider(rid, ride.orderIdText);
      return `ok ${s.status}`;
    },
    2,
  );
  await measure(
    "rider accept: parcel",
    async () => {
      const rid = riders[r++ % riders.length]!;
      await admin`UPDATE orders_core SET rider_id = NULL, status = 'created', current_status = 'SEARCHING_RIDER' WHERE id = ${parcel.corePk}`;
      await admin`UPDATE orders_parcel SET assigned_rider_id = NULL WHERE order_id = ${parcel.corePk}`.catch(() => undefined);
      await counter.quiet(40, 1_000);
      const s = await acceptOrderForRider(rid, parcel.orderIdText);
      return `ok ${s.status}`;
    },
    2,
  );
} finally {
  await new Promise((res) => setTimeout(res, 1_500)); // fire-and-forget accept side effects
  await app.close().catch(() => undefined);
  const { resetDbPoolAsync } = await import("../src/db/client.js");
  await resetDbPoolAsync().catch(() => undefined);
  await cleanupOrderFixtures(admin, set).catch((err) => console.error("cleanup failed", err));
  if (limitIds.length > 0) await admin`DELETE FROM platform_service_assignment_limits WHERE id = ANY(${limitIds}::bigint[])`;
  if (settings) await admin`DELETE FROM platform_dispatch_assignment_settings WHERE id = 1`;
  await admin.end({ timeout: 5 });
  await counter.close();
}

console.log("\n| step | result | statements | local ms | outbound provider attempts |");
console.log("|---|---|---|---|---|");
for (const s of steps) {
  console.log(`| ${s.step} | ${s.status} | ${s.statements} | ${s.ms.toFixed(1)} | ${s.outbound} |`);
}
console.log(`\nrun ${set.runId}`);
process.exit(0);
