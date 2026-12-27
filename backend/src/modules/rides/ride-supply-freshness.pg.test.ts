/**
 * W11-01 — customer-visible ride supply (GET /v1/rides/availability → getNearbyRideSupply) on REAL
 * PostgreSQL: a rider counts as available only while dispatch could offer them a new order, i.e.
 * duty ON and a rider_current_locations fix no older than the dispatch offer window, measured from
 * COALESCE(gps_captured_at, updated_at) exactly like loadRiderGps. Stale fixes, duty-log-only and
 * home-address-only riders, and duty-OFF riders are never counted, with
 * RIDE_SUPPLY_LOCATION_FRESHNESS=on. The switch is off by default (until Q-W11-1): unset or off keeps
 * the current listing. Both modes are covered.
 *
 * Local development database only (gm_local_dev_marker); synthetic riders far from any real data,
 * removed afterwards.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
// getNearbyRideSupply also reads the ride option catalog (empty is fine: these tests check riders).
const skip = await pgTestSkip(URL_, [
  "riders",
  "rider_vehicles",
  "duty_logs",
  "rider_current_locations",
  "customer_ride_service_catalog",
]);

/** Pickup far from any other local data (synthetic). */
const PICKUP = { lat: -45.0312, lng: 168.6626 };
const RIDER_NAME = "Fixture Supply Rider";

type RiderCase = {
  key: string;
  /** Seconds ago for rider_current_locations.updated_at / gps_captured_at; null = no row / NULL. */
  receivedAgo: number | null;
  capturedAgo: number | null;
  /** Latest duty log. */
  duty: "ON" | "OFF";
  dutyLogPoint: boolean;
  homePoint: boolean;
};

const CASES: RiderCase[] = [
  { key: "fresh", receivedAgo: 20, capturedAgo: 30, duty: "ON", dutyLogPoint: false, homePoint: false },
  { key: "insideWindow", receivedAgo: 3600 - 120, capturedAgo: null, duty: "ON", dutyLogPoint: false, homePoint: false },
  { key: "staleFix", receivedAgo: 2 * 3600, capturedAgo: 2 * 3600, duty: "ON", dutyLogPoint: false, homePoint: false },
  { key: "oldFixDeliveredLate", receivedAgo: 5, capturedAgo: 2 * 3600, duty: "ON", dutyLogPoint: false, homePoint: false },
  { key: "dutyLogOnly", receivedAgo: null, capturedAgo: null, duty: "ON", dutyLogPoint: true, homePoint: false },
  { key: "homeOnly", receivedAgo: null, capturedAgo: null, duty: "ON", dutyLogPoint: false, homePoint: true },
  { key: "offline", receivedAgo: 10, capturedAgo: 10, duty: "OFF", dutyLogPoint: false, homePoint: false },
];

describe("W11-01 stale or offline riders never count as available supply", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  const idByKey = new Map<string, number>();
  const keyById = new Map<number, string>();
  let supply: typeof import("./ride.availability.service.js");

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    const [marker] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS t`;
    assert.ok(marker?.t, "local development marker table missing; refusing to run");
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    delete process.env.RIDE_SUPPLY_LOCATION_FRESHNESS;
    delete process.env.RIDER_DISPATCH_LOCATION_MAX_AGE_SECONDS;
    delete process.env.RIDER_DISPATCH_LOCATION_STALE_MAX_AGE_SECONDS;

    const run = createHash("sha1").update(`${process.pid}-${Date.now()}`).digest();
    const base = 900_000_000 + (run.readUInt32BE(0) % 90_000_000);
    await removeSupplyRiders();
    for (const [i, c] of CASES.entries()) {
      const id = base + i;
      idByKey.set(c.key, id);
      keyById.set(id, c.key);
      // ~150 m apart, all well inside the 8 km default radius.
      const lat = PICKUP.lat + 0.0013 * (i + 1);
      const lng = PICKUP.lng + 0.0009 * (i + 1);
      await sql`
        INSERT INTO riders (id, mobile, name, status, kyc_status, onboarding_stage, availability_status, lat, lon)
        OVERRIDING SYSTEM VALUE
        VALUES (${id}, ${`+9177${String(id).slice(-8)}`}, ${RIDER_NAME}, 'ACTIVE', 'APPROVED', 'ACTIVE', 'ONLINE',
                ${c.homePoint ? lat : null}, ${c.homePoint ? lng : null})`;
      await sql`
        INSERT INTO rider_vehicles (rider_id, vehicle_type, registration_number, make, model, verified, is_active,
                                    service_types)
        VALUES (${id}, 'bike', ${`WB00FS${String(id).slice(-4)}`}, 'Fixture', 'Bike', TRUE, TRUE,
                '["person_ride"]'::jsonb)`;
      await sql`
        INSERT INTO duty_logs (rider_id, status, timestamp, service_types, lat, lon)
        VALUES (${id}, ${c.duty}, now() - interval '10 minutes', '["person_ride"]'::jsonb,
                ${c.dutyLogPoint ? lat : null}, ${c.dutyLogPoint ? lng : null})`;
      if (c.receivedAgo != null) {
        await sql`
          INSERT INTO rider_current_locations (user_id, rider_id, lat, lng, accuracy_m, last_seen_at, updated_at,
                                               gps_captured_at)
          VALUES (${`fixture-supply-${id}`}, ${id}, ${lat}, ${lng}, 8,
                  now() - make_interval(secs => ${c.receivedAgo}::int),
                  now() - make_interval(secs => ${c.receivedAgo}::int),
                  ${c.capturedAgo == null ? null : sql`now() - make_interval(secs => ${c.capturedAgo}::int)`})`;
      }
    }
    supply = await import("./ride.availability.service.js");
  });

  async function removeSupplyRiders(): Promise<void> {
    const rows = await sql<{ id: number }[]>`SELECT id FROM riders WHERE id >= 900000000 AND name = ${RIDER_NAME}`;
    const ids = rows.map((r) => Number(r.id));
    if (ids.length === 0) return;
    await sql`DELETE FROM duty_logs WHERE rider_id = ANY(${ids}::int[])`;
    await sql`DELETE FROM rider_current_locations WHERE rider_id = ANY(${ids}::int[])`;
    await sql`UPDATE riders SET active_vehicle_id = NULL WHERE id = ANY(${ids}::int[])`;
    await sql`DELETE FROM rider_vehicles WHERE rider_id = ANY(${ids}::int[])`;
    await sql`DELETE FROM riders WHERE id = ANY(${ids}::int[])`;
  }

  after(async () => {
    try {
      const { resetDbPoolAsync } = await import("../../db/client.js");
      await resetDbPoolAsync().catch(() => undefined);
      await removeSupplyRiders();
      const [left] = await sql`SELECT count(*)::int AS n FROM riders WHERE name = ${RIDER_NAME}`;
      assert.equal(left?.n, 0, "synthetic riders removed");
    } finally {
      delete process.env.RIDE_SUPPLY_LOCATION_FRESHNESS;
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  const listed = async (): Promise<{ keys: string[]; count: number }> => {
    const r = await supply.getNearbyRideSupply({ pickupLat: PICKUP.lat, pickupLng: PICKUP.lng });
    const keys = r.riders.map((x) => keyById.get(x.riderId)).filter((k): k is string => !!k).sort();
    return { keys, count: r.nearbyRiderCount };
  };

  /** Runs `fn` with RIDE_SUPPLY_LOCATION_FRESHNESS set to `value` (undefined: unset, the default). */
  const withFreshness = async (value: string | undefined, fn: () => Promise<void>) => {
    if (value === undefined) delete process.env.RIDE_SUPPLY_LOCATION_FRESHNESS;
    else process.env.RIDE_SUPPLY_LOCATION_FRESHNESS = value;
    try {
      await fn();
    } finally {
      delete process.env.RIDE_SUPPLY_LOCATION_FRESHNESS;
    }
  };
  const CURRENT_LISTING = ["dutyLogOnly", "fresh", "homeOnly", "insideWindow", "oldFixDeliveredLate", "staleFix"];

  test("switch on: the supply window is the dispatch offer window; unset or off: no window", async () => {
    const { riderDispatchLocationStaleMaxAgeSeconds } = await import("../../lib/order-assignment-engine.js");
    await withFreshness("on", async () => {
      assert.equal(supply.rideSupplyLocationMaxAgeSeconds(), riderDispatchLocationStaleMaxAgeSeconds());
      assert.equal(supply.rideSupplyLocationMaxAgeSeconds(), 3600);
    });
    for (const value of [undefined, "off", ""]) {
      await withFreshness(value, async () => assert.equal(supply.rideSupplyLocationMaxAgeSeconds(), null, String(value)));
    }
  });

  test("switch on: only riders with a fix inside the window and duty ON are available", async () => {
    await withFreshness("on", async () => {
      const { keys, count } = await listed();
      assert.deepEqual(keys, ["fresh", "insideWindow"]);
      assert.equal(count, 2);
    });
  });

  test("switch on: a fix older than the window is stale even when the server received it just now", async () => {
    await withFreshness("on", async () => {
      const { keys } = await listed();
      assert.ok(!keys.includes("staleFix"));
      assert.ok(!keys.includes("oldFixDeliveredLate"), "capture time decides, as in loadRiderGps");
      assert.ok(!keys.includes("dutyLogOnly"), "no live fix: dispatch cannot offer");
      assert.ok(!keys.includes("homeOnly"), "home address is not a live position");
      assert.ok(!keys.includes("offline"), "duty OFF is never available");
    });
  });

  test("default (unset) keeps the current listing; duty OFF still excluded", async () => {
    await withFreshness(undefined, async () => {
      const { keys, count } = await listed();
      assert.deepEqual(keys, CURRENT_LISTING);
      assert.equal(count, 6);
    });
  });

  test("switch off keeps the current listing", async () => {
    await withFreshness("off", async () => {
      const { keys, count } = await listed();
      assert.deepEqual(keys, CURRENT_LISTING);
      assert.equal(count, 6);
    });
  });
});
