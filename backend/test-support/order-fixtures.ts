/**
 * Synthetic order fixtures for the LOCAL development database (D-01 / W10-01 / W11-01).
 *
 * Creates, under one run id:
 *   - two customers (the owner of every order, and a second customer for authorisation tests),
 *   - a merchant parent with a FOOD (restaurant) store and a GROCERY store, a category and menu items,
 *   - a rider (synthetic id >= 900000000: `riders.id` is GENERATED ALWAYS with a >= 1000 trigger,
 *     so the row is inserted with OVERRIDING SYSTEM VALUE), an active vehicle and a live location,
 *   - one order per (kind, lifecycle state) with the rows the customer order detail, tracking and
 *     ETA handlers read: orders_core (+ orders_food / orders_ride / orders_parcel), item lines,
 *     a rider trail point, an ETA snapshot, and a completed refund row for `refunded`.
 *
 * Kinds: food, grocery (a food order from a GROCERY store: the schema has no separate grocery
 * order type), ride (person_ride), parcel. States: placed, accepted, preparing, assigned,
 * picked_up, delivered, cancelled, refunded. Ride and parcel have no merchant, so `accepted` and
 * `preparing` do not apply to them and are not generated (see FIXTURE_STATES_BY_KIND).
 *
 * Money rows are display-only fixtures (no wallet, ledger or payment-gateway rows). Rides and
 * parcels are stored as already paid where the detail handler would otherwise start a gateway
 * reconciliation, so a benchmark never reaches an external service.
 *
 * Every identifier carries the run id (`GMFX…`), so cleanup is exact and idempotent:
 * `cleanupOrderFixtures(sql, runId)` removes one run, `cleanupAllOrderFixtures(sql)` removes every
 * run (leftovers of a crashed process). Refuses any database without `gm_local_dev_marker`.
 */
import type { Sql } from "postgres";

export const FIXTURE_KINDS = ["food", "grocery", "ride", "parcel"] as const;

/** Every table the generator writes or cleans up (for skipping where the schema lacks some). */
export const ORDER_FIXTURE_TABLES = [
  "customers",
  "merchant_parents",
  "merchant_stores",
  "merchant_menu_categories",
  "merchant_menu_items",
  "orders_core",
  "orders_core_items",
  "orders_food",
  "orders_ride",
  "orders_parcel",
  "order_eta_snapshots",
  "order_refunds",
  "order_rider_tracking",
  "riders",
  "rider_vehicles",
  "duty_logs",
  "rider_current_locations",
] as const;
export type FixtureKind = (typeof FIXTURE_KINDS)[number];

export const FIXTURE_STATES = [
  "placed",
  "accepted",
  "preparing",
  "assigned",
  "picked_up",
  "delivered",
  "cancelled",
  "refunded",
] as const;
export type FixtureState = (typeof FIXTURE_STATES)[number];

export const FIXTURE_STATES_BY_KIND: Record<FixtureKind, readonly FixtureState[]> = {
  food: FIXTURE_STATES,
  grocery: FIXTURE_STATES,
  ride: ["placed", "assigned", "picked_up", "delivered", "cancelled", "refunded"],
  parcel: ["placed", "assigned", "picked_up", "delivered", "cancelled", "refunded"],
};

/**
 * The tables that one `createOrderFixtures` call with these kinds and states (and
 * `createFixtureRiders`) writes, so a test that asks for only some kinds or states can run on a
 * schema without the others' tables (the CI baseline, for example). Food and grocery orders use
 * orders_food and orders_core_items, rides orders_ride, parcels orders_parcel; states with a rider
 * add order_rider_tracking, "refunded" adds order_refunds. Every set has a rider location.
 */
export function orderFixtureTables(
  opts: { kinds?: readonly FixtureKind[]; states?: readonly FixtureState[] } = {},
): string[] {
  const kinds = opts.kinds ?? FIXTURE_KINDS;
  const wantStates = new Set<FixtureState>(opts.states ?? FIXTURE_STATES);
  const used = new Set<string>([
    "customers",
    "merchant_parents",
    "merchant_stores",
    "merchant_menu_categories",
    "merchant_menu_items",
    "orders_core",
    "order_eta_snapshots",
    "riders",
    "rider_vehicles",
    "duty_logs",
    "rider_current_locations",
  ]);
  for (const kind of kinds) {
    for (const state of FIXTURE_STATES_BY_KIND[kind]) {
      if (!wantStates.has(state)) continue;
      if (kind === "ride") used.add("orders_ride");
      else if (kind === "parcel") used.add("orders_parcel");
      else {
        used.add("orders_food");
        used.add("orders_core_items");
      }
      if (coreStateFields(kind, state).rider) used.add("order_rider_tracking");
      if (state === "refunded") used.add("order_refunds");
    }
  }
  return ORDER_FIXTURE_TABLES.filter((t) => used.has(t));
}

export type OrderFixture = {
  kind: FixtureKind;
  state: FixtureState;
  corePk: number;
  orderIdText: string;
  formattedOrderId: string | null;
  orderType: "food" | "parcel" | "person_ride";
};

export type FixtureCustomer = { pk: number; authSub: string; mobile: string };

export type OrderFixtureSet = {
  runId: string;
  customer: FixtureCustomer;
  otherCustomer: FixtureCustomer;
  parentPk: number;
  stores: { food: { pk: number; publicId: string }; grocery: { pk: number; publicId: string } };
  menuItemPks: number[];
  rider: { id: number; mobile: string; vehicleId: number };
  orders: OrderFixture[];
};

const FIXTURE_PREFIX = "GMFX";
/** Kolkata-ish coordinates; pickup and drop ~2.4 km apart. */
const PICKUP = { lat: 22.5726, lng: 88.3639 };
const DROP = { lat: 22.5920, lng: 88.3760 };
const RIDER_AT = { lat: 22.5790, lng: 88.3680 };

export async function assertLocalDatabase(sql: Sql): Promise<void> {
  const [row] = await sql<{ m: string | null }[]>`SELECT to_regclass('public.gm_local_dev_marker')::text AS m`;
  if (!row?.m) throw new Error("refusing: not the local development database (gm_local_dev_marker missing)");
}

export function newFixtureRunId(): string {
  // Upper-case alphanumerics only: order ids must pass the ws-ticket channel pattern ^[A-Z0-9-]{4,32}$.
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36).padStart(3, "0")}`.toUpperCase();
}

/** Deterministic synthetic rider id >= 900000000 (int4-safe) derived from the run id. */
export function fixtureRiderId(runId: string, offset = 0): number {
  let h = 0;
  for (const ch of runId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 900_000_000 + ((h % 90_000_000) + offset * 7919) % 90_000_000;
}

function phoneFor(runId: string, n: number): string {
  let h = 7;
  for (const ch of runId) h = (h * 131 + ch.charCodeAt(0)) % 100_000_000;
  return `+9188${String((h + n * 104_729) % 100_000_000).padStart(8, "0")}`;
}

function coreStateFields(kind: FixtureKind, state: FixtureState) {
  const ride = kind === "ride";
  const parcel = kind === "parcel";
  const searching = ride || parcel ? "SEARCHING_RIDER" : "CREATED";
  switch (state) {
    case "placed":
      return { status: "created", current: searching, food: "CREATED", rider: false };
    case "accepted":
      return { status: "accepted", current: "ACCEPTED", food: "ACCEPTED", rider: false };
    case "preparing":
      return { status: "accepted", current: "PREPARING", food: "PREPARING", rider: false };
    case "assigned":
      return { status: "accepted", current: "RIDER_ASSIGNED", food: "PREPARING", rider: true };
    case "picked_up":
      return {
        status: "picked_up",
        current: ride ? "RIDE_IN_PROGRESS" : "OUT_FOR_DELIVERY",
        food: "OUT_FOR_DELIVERY",
        rider: true,
      };
    case "delivered":
      return { status: "delivered", current: "DELIVERED", food: "DELIVERED", rider: true };
    case "cancelled":
    case "refunded":
      return { status: "cancelled", current: "CANCELLED", food: "CANCELLED", rider: false };
  }
}

export async function createOrderFixtures(
  root: Sql,
  opts: { runId?: string; kinds?: readonly FixtureKind[]; states?: readonly FixtureState[] } = {},
): Promise<OrderFixtureSet> {
  await assertLocalDatabase(root);
  // One transaction: a failure leaves nothing behind. The insert triggers call pgcrypto, which
  // lives in the `extensions` schema (Supabase's default search_path includes it; the local
  // role's does not).
  return (await root.begin(async (tx) => {
    await tx`SET LOCAL search_path = public, extensions`;
    return createInTransaction(tx as unknown as Sql, opts);
  })) as OrderFixtureSet;
}

async function createInTransaction(
  sql: Sql,
  opts: { runId?: string; kinds?: readonly FixtureKind[]; states?: readonly FixtureState[] },
): Promise<OrderFixtureSet> {
  const runId = (opts.runId ?? newFixtureRunId()).toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(runId)) throw new Error("runId must be 4-16 upper-case alphanumerics");
  const kinds = opts.kinds ?? FIXTURE_KINDS;
  const wantStates = new Set(opts.states ?? FIXTURE_STATES);
  const tag = `${FIXTURE_PREFIX}${runId}`;
  const lower = tag.toLowerCase();

  const mkCustomer = async (n: number): Promise<FixtureCustomer> => {
    const authSub = `${lower}-cust-${n}`;
    const mobile = phoneFor(runId, n);
    const [c] = await sql<{ id: string }[]>`
      INSERT INTO customers (customer_id, full_name, primary_mobile, customer_uuid)
      VALUES (${authSub}, ${`Fixture Customer ${n}`}, ${mobile}, gen_random_uuid())
      RETURNING id`;
    return { pk: Number(c!.id), authSub, mobile };
  };
  const customer = await mkCustomer(1);
  const otherCustomer = await mkCustomer(2);

  const [parent] = await sql<{ id: string }[]>`
    INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
    VALUES (${`${tag}-P`}, 'Fixture Parent', 'Fixture Owner', ${phoneFor(runId, 3)})
    RETURNING id`;
  const parentPk = Number(parent!.id);

  const mkStore = async (suffix: string, storeType: "RESTAURANT" | "GROCERY") => {
    const publicId = `${tag}-${suffix}`;
    const [s] = await sql<{ id: string }[]>`
      INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
                                   store_type, latitude, longitude)
      VALUES (${publicId}, ${parentPk}, ${`Fixture ${storeType.toLowerCase()} store`}, 'Synthetic address',
              'Kolkata', 'West Bengal', '700001', ${storeType}, ${PICKUP.lat}, ${PICKUP.lng})
      RETURNING id`;
    return { pk: Number(s!.id), publicId };
  };
  const stores = { food: await mkStore("SF", "RESTAURANT"), grocery: await mkStore("SG", "GROCERY") };

  const menuItemPks: number[] = [];
  for (const store of [stores.food, stores.grocery]) {
    const [cat] = await sql<{ id: string }[]>`
      INSERT INTO merchant_menu_categories (store_id, category_name, display_order, is_active)
      VALUES (${store.pk}, 'Fixture category', 0, TRUE) RETURNING id`;
    for (let i = 0; i < 2; i++) {
      const [it] = await sql<{ id: string }[]>`
        INSERT INTO merchant_menu_items (store_id, category_id, item_id, item_name, base_price, selling_price,
                                         approval_status, is_active)
        VALUES (${store.pk}, ${cat!.id}, ${`${tag}-${store.pk}-${i}`}, ${`Fixture item ${i}`}, ${120 + i * 30},
                ${110 + i * 30}, 'APPROVED', TRUE)
        RETURNING id`;
      menuItemPks.push(Number(it!.id));
    }
  }

  const riderId = fixtureRiderId(runId);
  const riderMobile = phoneFor(runId, 4);
  await sql`
    INSERT INTO riders (id, mobile, name, status, availability_status, lat, lon)
    OVERRIDING SYSTEM VALUE
    VALUES (${riderId}, ${riderMobile}, 'Fixture Rider', 'ACTIVE', 'ONLINE', ${RIDER_AT.lat}, ${RIDER_AT.lng})`;
  const [veh] = await sql<{ id: string }[]>`
    INSERT INTO rider_vehicles (rider_id, vehicle_type, registration_number, make, model, is_active)
    VALUES (${riderId}, 'bike', ${`WB00FX${runId.slice(-4)}`}, 'Fixture', 'Bike', TRUE)
    RETURNING id`;
  await sql`
    INSERT INTO rider_current_locations (user_id, rider_id, lat, lng, heading_deg, accuracy_m, speed_mps, updated_at)
    VALUES (${`${lower}-rider`}, ${riderId}, ${RIDER_AT.lat}, ${RIDER_AT.lng}, 45, 8, 4.2, now())
    ON CONFLICT DO NOTHING`;

  const orders: OrderFixture[] = [];
  let seq = 0;
  for (const kind of kinds) {
    for (const state of FIXTURE_STATES_BY_KIND[kind]) {
      if (!wantStates.has(state)) continue;
      seq += 1;
      const orderIdText = `${tag}${String(seq).padStart(2, "0")}`;
      const orderType = kind === "ride" ? "person_ride" : kind === "parcel" ? "parcel" : "food";
      const store = kind === "grocery" ? stores.grocery : kind === "food" ? stores.food : null;
      const f = coreStateFields(kind, state);
      const withRider = f.rider;
      const paid = state === "delivered" || kind === "food" || kind === "grocery";
      const paymentStatus = state === "refunded" ? "refunded" : paid || kind !== "parcel" ? "completed" : "pending";
      const billing =
        orderType === "person_ride" && state === "delivered"
          ? { ride_fare_paid_at: new Date().toISOString(), tip_amount: 0 }
          : { tip_amount: 0 };
      const [core] = await sql<{ id: string; formatted_order_id: string | null }[]>`
        INSERT INTO orders_core (
          order_id, order_type, customer_id, merchant_store_id, merchant_parent_id, rider_id,
          pickup_address_raw, pickup_lat, pickup_lon, drop_address_raw, drop_lat, drop_lon,
          distance_km, status, current_status, grand_total, item_total, placed_at,
          payment_status, payment_method, delivery_address, delivery_otp, pickup_otp,
          billing_snapshot, checkout_metadata,
          rider_picked_up_at, actual_pickup_time, actual_delivery_time, cancelled_at, cancelled_by
        ) VALUES (
          ${orderIdText}, ${orderType}, ${customer.pk}, ${store?.pk ?? null}, ${store ? parentPk : null},
          ${withRider ? riderId : null},
          'Fixture pickup', ${PICKUP.lat}, ${PICKUP.lng}, 'Fixture drop', ${DROP.lat}, ${DROP.lng},
          2.4, ${f.status}, ${f.current}, 250, 230, now() - interval '20 minutes',
          ${paymentStatus}, ${kind === "parcel" ? "cash" : "online"}, 'Fixture drop', '4321', '8765',
          ${JSON.stringify(billing)}::text::jsonb, '{}'::jsonb,
          ${state === "picked_up" || state === "delivered" ? sql`now() - interval '8 minutes'` : null},
          ${state === "picked_up" || state === "delivered" ? sql`now() - interval '8 minutes'` : null},
          ${state === "delivered" ? sql`now() - interval '1 minute'` : null},
          ${state === "cancelled" || state === "refunded" ? sql`now() - interval '2 minutes'` : null},
          ${state === "cancelled" || state === "refunded" ? "customer" : null}
        )
        RETURNING id, formatted_order_id`;
      const corePk = Number(core!.id);

      if (orderType === "food") {
        // The orders_core insert trigger creates the orders_food row; align its lifecycle columns.
        await sql`
          UPDATE orders_food SET
            order_status = ${f.food},
            accepted_at = CASE WHEN ${state} NOT IN ('placed') THEN now() - interval '18 minutes' END,
            preparing_at = CASE WHEN ${state} IN ('preparing','assigned','picked_up','delivered') THEN now() - interval '16 minutes' END,
            rider_picked_up_at = CASE WHEN ${state} IN ('picked_up','delivered') THEN now() - interval '8 minutes' END,
            delivered_at = CASE WHEN ${state} = 'delivered' THEN now() - interval '1 minute' END,
            cancelled_at = CASE WHEN ${state} IN ('cancelled','refunded') THEN now() - interval '2 minutes' END
          WHERE order_id = ${corePk}`;
        for (let i = 0; i < 2; i++) {
          const menuItemPk = menuItemPks[(kind === "grocery" ? 2 : 0) + i]!;
          await sql`
            INSERT INTO orders_core_items (order_id, menu_item_id, item_name, quantity, base_price, total_price, veg_nonveg)
            VALUES (${orderIdText}, ${menuItemPk}, ${`Fixture item ${i}`}, 1, ${110 + i * 30}, ${110 + i * 30}, 'veg')`;
        }
      } else if (orderType === "person_ride") {
        await sql`
          INSERT INTO orders_ride (order_id, ride_type, assigned_rider_id, pickup_otp_verified_at, rider_reached_pickup_at)
          VALUES (${corePk}, 'bike', ${withRider ? riderId : null},
                  ${state === "picked_up" || state === "delivered" ? sql`now() - interval '8 minutes'` : null},
                  ${withRider ? sql`now() - interval '10 minutes'` : null})`;
      } else {
        await sql`
          INSERT INTO orders_parcel (order_id, vehicle_category, assigned_rider_id, pickup_otp_verified_at,
                                     receiver_name, receiver_mobile, pay_at, payment_method)
          VALUES (${corePk}, '2_wheeler', ${withRider ? riderId : null},
                  ${state === "picked_up" || state === "delivered" ? sql`now() - interval '8 minutes'` : null},
                  'Fixture Receiver', ${phoneFor(runId, 5)}, 'pickup', 'cash')`;
      }

      if (withRider) {
        await sql`
          INSERT INTO order_rider_tracking (order_id, rider_id, latitude, longitude, heading_degrees, accuracy_meters, created_at)
          VALUES (${orderIdText}, ${riderId}, ${RIDER_AT.lat}, ${RIDER_AT.lng}, 45, 8, now() - interval '5 seconds')`;
      }
      await sql`INSERT INTO order_eta_snapshots (order_id, eta_seconds) VALUES (${orderIdText}, 1200)`;

      if (state === "refunded") {
        await sql`
          INSERT INTO order_refunds (order_id, refund_type, refund_reason, refund_amount, refund_status,
                                     initiated_at, processed_at, completed_at, refund_id)
          VALUES (${corePk}, 'full', 'Fixture cancellation refund', 250, 'completed',
                  now() - interval '2 minutes', now() - interval '1 minute', now() - interval '1 minute',
                  ${`${tag}-RF${seq}`})`;
      }
      orders.push({ kind, state, corePk, orderIdText, formattedOrderId: core!.formatted_order_id, orderType });
    }
  }

  return {
    runId,
    customer,
    otherCustomer,
    parentPk,
    stores,
    menuItemPks,
    rider: { id: riderId, mobile: riderMobile, vehicleId: Number(veh!.id) },
    orders,
  };
}

type FkRef = { tbl: string; col: string };

async function restrictingRefs(sql: Sql, target: string): Promise<FkRef[]> {
  // Single-column foreign keys INTO `target` that do not cascade or null out: their rows must go first.
  const rows = await sql<{ tbl: string; col: string }[]>`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = ${`public.${target}`}::regclass
      AND array_length(c.conkey, 1) = 1 AND c.confdeltype IN ('a', 'r') AND c.conrelid <> c.confrelid`;
  return rows;
}

/** Tables keyed by the order id TEXT with no foreign key (event logs, trails, ETA history). */
async function textOrderIdTables(sql: Sql): Promise<FkRef[]> {
  return sql<{ tbl: string; col: string }[]>`
    SELECT c.table_name AS tbl, c.column_name AS col
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.column_name IN ('order_id', 'order_id_text', 'order_ref', 'formatted_order_id')
      AND c.data_type = 'text'`;
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Removes one run (or every run when runId is "*"). Safe to call repeatedly. */
export async function cleanupOrderFixtures(sql: Sql, runIdOrSet: string | OrderFixtureSet): Promise<void> {
  await assertLocalDatabase(sql);
  const runId = typeof runIdOrSet === "string" ? runIdOrSet : runIdOrSet.runId;
  const like = runId === "*" ? `${FIXTURE_PREFIX}%` : `${FIXTURE_PREFIX}${runId.toUpperCase()}%`;
  const likeLower = like.toLowerCase();

  const orders = await sql<{ id: string; order_id: string; formatted_order_id: string | null }[]>`
    SELECT id, order_id, formatted_order_id FROM orders_core WHERE order_id LIKE ${like}`;
  const corePks = orders.map((o) => Number(o.id));
  const textIds = orders.flatMap((o) => [o.order_id, o.formatted_order_id].filter((v): v is string => !!v));

  if (textIds.length > 0) {
    for (const { tbl, col } of await textOrderIdTables(sql)) {
      if (tbl === "orders_core") continue;
      await sql.unsafe(`DELETE FROM ${ident(tbl)} WHERE ${ident(col)} = ANY($1::text[])`, [textIds]);
    }
  }
  if (corePks.length > 0) {
    for (const { tbl, col } of await restrictingRefs(sql, "orders_core")) {
      await sql.unsafe(`DELETE FROM ${tbl} WHERE ${ident(col)} = ANY($1::bigint[])`, [corePks]);
    }
    await sql`DELETE FROM orders_core WHERE id = ANY(${corePks}::bigint[])`;
  }

  const runRiderIds = Array.from({ length: MAX_EXTRA_FIXTURE_RIDERS + 1 }, (_, k) =>
    fixtureRiderId(runId.toUpperCase(), k),
  );
  const riders = await sql<{ id: number }[]>`
    SELECT id FROM riders WHERE id >= 900000000 AND name = 'Fixture Rider'
      ${runId === "*" ? sql`` : sql`AND id = ANY(${runRiderIds}::int[])`}`;
  const riderIds = riders.map((r) => Number(r.id));
  if (riderIds.length > 0) {
    for (const { tbl, col } of await restrictingRefs(sql, "riders")) {
      await sql.unsafe(`DELETE FROM ${tbl} WHERE ${ident(col)} = ANY($1::int[])`, [riderIds]);
    }
    await sql`DELETE FROM duty_logs WHERE rider_id = ANY(${riderIds}::int[])`;
    await sql`DELETE FROM rider_current_locations WHERE rider_id = ANY(${riderIds}::int[])`;
    await sql`UPDATE riders SET active_vehicle_id = NULL WHERE id = ANY(${riderIds}::int[])`;
    await sql`DELETE FROM riders WHERE id = ANY(${riderIds}::int[])`;
  }

  const stores = await sql<{ id: string }[]>`SELECT id FROM merchant_stores WHERE store_id LIKE ${like}`;
  const storePks = stores.map((s) => Number(s.id));
  if (storePks.length > 0) {
    for (const { tbl, col } of await restrictingRefs(sql, "merchant_stores")) {
      await sql.unsafe(`DELETE FROM ${tbl} WHERE ${ident(col)} = ANY($1::bigint[])`, [storePks]);
    }
    await sql`DELETE FROM merchant_stores WHERE id = ANY(${storePks}::bigint[])`;
  }
  const parents = await sql<{ id: string }[]>`SELECT id FROM merchant_parents WHERE parent_merchant_id LIKE ${like}`;
  const parentPks = parents.map((p) => Number(p.id));
  if (parentPks.length > 0) {
    for (const { tbl, col } of await restrictingRefs(sql, "merchant_parents")) {
      await sql.unsafe(`DELETE FROM ${tbl} WHERE ${ident(col)} = ANY($1::bigint[])`, [parentPks]);
    }
    await sql`DELETE FROM merchant_parents WHERE id = ANY(${parentPks}::bigint[])`;
  }
  const customers = await sql<{ id: string }[]>`SELECT id FROM customers WHERE customer_id LIKE ${likeLower}`;
  const customerPks = customers.map((c) => Number(c.id));
  if (customerPks.length > 0) {
    for (const { tbl, col } of await restrictingRefs(sql, "customers")) {
      await sql.unsafe(`DELETE FROM ${tbl} WHERE ${ident(col)} = ANY($1::bigint[])`, [customerPks]);
    }
    await sql`DELETE FROM customers WHERE id = ANY(${customerPks}::bigint[])`;
  }
}

/** Upper bound on `createFixtureRiders(count)`, so per-run cleanup knows every id a run can own. */
export const MAX_EXTRA_FIXTURE_RIDERS = 16;

/**
 * Extra dispatch-ready riders for a fixture run (W11-01 assignment races): onboarding complete,
 * a verified active bike that serves food, parcel and person_ride, duty ON for all three, and a
 * fresh live location at the fixture rider point. Ids are `fixtureRiderId(runId, 1..count)`;
 * `cleanupOrderFixtures(sql, runId)` removes them with the run.
 */
export async function createFixtureRiders(sql: Sql, runId: string, count: number): Promise<number[]> {
  await assertLocalDatabase(sql);
  if (!Number.isInteger(count) || count < 1 || count > MAX_EXTRA_FIXTURE_RIDERS) {
    throw new Error(`count must be 1..${MAX_EXTRA_FIXTURE_RIDERS}`);
  }
  const run = runId.toUpperCase();
  const ids: number[] = [];
  for (let k = 1; k <= count; k++) {
    const id = fixtureRiderId(run, k);
    await sql`
      INSERT INTO riders (id, mobile, name, status, kyc_status, onboarding_stage, availability_status, lat, lon)
      OVERRIDING SYSTEM VALUE
      VALUES (${id}, ${phoneFor(run, 10 + k)}, 'Fixture Rider', 'ACTIVE', 'APPROVED', 'ACTIVE', 'ONLINE',
              ${RIDER_AT.lat}, ${RIDER_AT.lng})`;
    await sql`
      INSERT INTO rider_vehicles (rider_id, vehicle_type, registration_number, make, model, verified, is_active,
                                  service_types)
      VALUES (${id}, 'bike', ${`WB00FX${run.slice(-3)}${String(k).padStart(2, "0")}`}, 'Fixture', 'Bike', TRUE, TRUE,
              '["food","parcel","person_ride"]'::jsonb)`;
    await sql`
      INSERT INTO duty_logs (rider_id, status, service_types, lat, lon)
      VALUES (${id}, 'ON', '["food","parcel","person_ride"]'::jsonb, ${RIDER_AT.lat}, ${RIDER_AT.lng})`;
    await sql`
      INSERT INTO rider_current_locations (user_id, rider_id, lat, lng, accuracy_m, updated_at, gps_captured_at)
      VALUES (${`${FIXTURE_PREFIX.toLowerCase()}${run.toLowerCase()}-rider-${k}`}, ${id}, ${RIDER_AT.lat},
              ${RIDER_AT.lng}, 8, now(), now())`;
    ids.push(id);
  }
  return ids;
}

export async function cleanupAllOrderFixtures(sql: Sql): Promise<void> {
  await cleanupOrderFixtures(sql, "*");
}

/** Row counts still present for a run (0 everywhere after cleanup). */
export async function countFixtureRows(sql: Sql, runId: string): Promise<Record<string, number>> {
  const like = `${FIXTURE_PREFIX}${runId.toUpperCase()}%`;
  const [r] = await sql<Record<string, string>[]>`
    SELECT
      (SELECT count(*) FROM orders_core WHERE order_id LIKE ${like}) AS orders,
      (SELECT count(*) FROM customers WHERE customer_id LIKE ${like.toLowerCase()}) AS customers,
      (SELECT count(*) FROM merchant_stores WHERE store_id LIKE ${like}) AS stores,
      (SELECT count(*) FROM merchant_parents WHERE parent_merchant_id LIKE ${like}) AS parents,
      (SELECT count(*) FROM riders WHERE id = ${fixtureRiderId(runId.toUpperCase())}) AS riders,
      (SELECT count(*) FROM order_eta_snapshots WHERE order_id LIKE ${like}) AS eta_snapshots,
      (SELECT count(*) FROM order_rider_tracking WHERE order_id LIKE ${like}) AS tracking`;
  return Object.fromEntries(Object.entries(r!).map(([k, v]) => [k, Number(v)]));
}
