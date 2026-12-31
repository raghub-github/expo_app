/**
 * Store schedule tick writes on REAL PostgreSQL (W14-01 finding 2.1).
 *
 * Production (read-only, 60 days): the schedule heartbeat made ~126,706 updates on
 * merchant_store_availability and ~126,411 on merchant_stores (467 HOT), most of the row
 * changes Supabase Realtime decodes. This harness runs `runStoreScheduleTickForStore` over and
 * over on synthetic stores and checks that:
 *   - a tick that changes nothing creates no new row version (xmin unchanged) on either table
 *     and reports zero written rows on the wire;
 *   - a real change (schedule edit, schedule boundary, vacation start) still writes, and the
 *     open/closed outcome and the stored reasons are what the engine produced before.
 * Those cases run with STORE_SCHEDULE_CONDITIONAL_WRITES=on. The switch is off by default (until
 * Q-SS-2); the last two cases check that unset and off keep the per-tick rewrites.
 * The rows written per tick are counted from PostgreSQL's CommandComplete replies by a wire
 * proxy in front of the engine's pool, and printed as a table at the end (before/after evidence).
 *
 * Runs only against DB_INTEGRATION_URL — a local database with `gm_local_dev_marker` — and
 * deletes the synthetic rows it creates. On the CI baseline schema the store schedule tables
 * are created for the run and dropped afterwards (test-support/store-schedule-tables.ts).
 * Schedules are read in IST from the real clock; the suite skips within 20 minutes of IST
 * midnight, when a schedule window would cross the day boundary.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startPgWireCounter, type PgWireCounter, type WriteCounts } from "../../../test-support/pg-wire-counter.js";
import { ensureStoreScheduleTables, type StoreScheduleTables } from "../../../test-support/store-schedule-tables.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");

const IST = "Asia/Kolkata";
const DAY_KEYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

function istNow(): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const short = new Intl.DateTimeFormat("en-US", { timeZone: IST, weekday: "short" }).format(new Date()).toLowerCase();
  const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(short.slice(0, 3));
  return { day, minutes: hour * 60 + minute };
}

/** IST calendar date (YYYY-MM-DD) `offsetDays` from today. */
function istDate(offsetDays = 0): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (!offsetDays) return today;
  const d = new Date(new Date(`${today}T12:00:00+05:30`).getTime() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const istIso = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`).toISOString();

const NOW_IST = istNow();
const M = NOW_IST.minutes;
const NEAR_MIDNIGHT = M >= 23 * 60 + 40 || M < 5;
/** A slot around now (store should be open) and one that excludes now (store should be closed). */
const WITHIN = { start: hhmm(Math.max(0, M - 120)), end: hhmm(Math.min(23 * 60 + 59, M + 120)) };
const OUTSIDE_LATER_TODAY = M < 20 * 60;
const OUTSIDE = OUTSIDE_LATER_TODAY
  ? { start: hhmm(M + 120), end: hhmm(M + 180) }
  : { start: hhmm(M - 240), end: hhmm(M - 180) };

const skip = !URL_
  ? "DB_INTEGRATION_URL not set"
  : NEAR_MIDNIGHT
    ? "within 20 minutes of IST midnight: a schedule window would cross the day boundary"
    : false;

const RUN = `ss${Date.now().toString(36)}`;
const STEADY_TICKS = 5;

type HoursKind = "within" | "outside" | "offDay" | "allDay";
type StoreFlags = { active: boolean; accepting: boolean; available: boolean; status: "OPEN" | "CLOSED"; phase?: string };

type State = {
  ms_xmin: string;
  a_xmin: string;
  is_active: boolean;
  is_accepting_orders: boolean;
  is_available: boolean;
  operational_status: string;
  live_schedule_phase: string | null;
  next_open_at: string | null;
  next_close_at: string | null;
  manual_override_active: boolean;
  a_available: boolean | null;
  a_accepting: boolean | null;
  unavailable_reason: string | null;
  close_reason: string | null;
  restriction_type: string | null;
  last_toggle_type: string | null;
  manual_close_until: string | null;
  status_reason_code: string | null;
  next_schedule_transition_at: string | null;
};

const iso = (v: unknown): string | null => (v == null ? null : new Date(v as string | Date).toISOString());
const isOpen = (s: State) =>
  s.is_accepting_orders && s.is_available && s.operational_status === "OPEN" && s.a_available === true && s.a_accepting === true;
/** Everything a client can see, minus row versions and the timestamps the old code moved on every tick. */
const visible = (s: State) => {
  const { ms_xmin: _m, a_xmin: _a, next_schedule_transition_at: _n, ...rest } = s;
  return rest;
};

type ReportRow = { name: string; firstTick: WriteCounts; steadyPerTick: string; steadyXminChanges: number };
const fmt = (w: WriteCounts) =>
  Object.keys(w).length === 0 ? "none" : Object.entries(w).sort().map(([k, v]) => `${k} ${v}`).join(", ");
const sumWrites = (list: WriteCounts[]): WriteCounts => {
  const out: WriteCounts = {};
  for (const w of list) for (const [k, v] of Object.entries(w)) out[k] = (out[k] ?? 0) + v;
  return out;
};

describe("store schedule tick writes on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let counter: PgWireCounter;
  let tables: StoreScheduleTables | null = null;
  let Engine: typeof import("./store-schedule-engine.js");
  let parentPk = 0;
  const storeIds: number[] = [];
  const report: ReportRow[] = [];
  const errors: string[] = [];
  const log = {
    info: () => undefined,
    error: (o: object, msg?: string) => {
      const err = (o as { err?: unknown }).err;
      errors.push(`${msg ?? "error"}: ${err instanceof Error ? err.message : String(err ?? "")}`);
    },
  };

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const m = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m[0]?.m, "refusing: not the local development database (marker table missing)");
    tables = await ensureStoreScheduleTables(sql);

    // The engine's pool goes through the wire counter so every written row is counted.
    const target = new URL(URL_);
    counter = await startPgWireCounter(target.hostname, Number(target.port || 5432));
    const proxied = new URL(URL_);
    proxied.hostname = "127.0.0.1";
    proxied.port = String(counter.port);

    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    // The conditional mode under test; the default (off) is covered by the last two cases.
    process.env.STORE_SCHEDULE_CONDITIONAL_WRITES = "on";
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: proxied.toString(),
      DATABASE_POOL_MAX: "4",
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    Engine = await import("./store-schedule-engine.js");

    const [p] = await sql<{ id: string }[]>`
      INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMSS-${RUN}`}, 'Fixture Parent', 'Fixture Owner',
              ${`+9177${String(Date.now() % 100_000_000).padStart(8, "0")}`})
      RETURNING id`;
    parentPk = Number(p!.id);
  });

  after(async () => {
    if (!sql) return;
    try {
      if (report.length) {
        const lines = [
          "",
          `store schedule writes per tick (${RUN}; IST ${hhmm(M)}; conditional writes ${process.env.STORE_SCHEDULE_CONDITIONAL_WRITES ?? "default"})`,
          "| case | first tick (rows written) | steady tick, rows written per tick | steady ticks with a new row version |",
          "|---|---|---|---|",
          ...report.map((r) => `| ${r.name} | ${fmt(r.firstTick)} | ${r.steadyPerTick} | ${r.steadyXminChanges}/${STEADY_TICKS} |`),
          "",
        ];
        console.log(lines.join("\n"));
      }
      const ids = storeIds.length ? storeIds : [0];
      for (const t of [
        "merchant_store_status_change",
        "merchant_store_notifications",
        "merchant_store_settings",
        "merchant_store_status_log",
        "merchant_store_status_history",
        "merchant_store_scheduled_closures",
        "merchant_store_rush_windows",
        "merchant_store_operating_hours",
        "merchant_store_availability",
      ]) {
        const [r] = await sql<{ t: string | null }[]>`SELECT to_regclass(${`public.${t}`})::text AS t`;
        if (r?.t) await sql`DELETE FROM ${sql(t)} WHERE store_id IN ${sql(ids)}`.catch(() => undefined);
      }
      await sql`DELETE FROM merchant_stores WHERE id IN ${sql(ids)}`.catch(() => undefined);
      if (parentPk) await sql`DELETE FROM merchant_parents WHERE id = ${parentPk}`.catch(() => undefined);
      const { getSql } = await import("../../db/client.js");
      await getSql().end({ timeout: 2 }).catch(() => undefined);
      await counter?.close().catch(() => undefined);
      await tables?.drop().catch(() => undefined);
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 2 });
    }
  });

  async function createStore(
    name: string,
    flags: StoreFlags,
    hours: HoursKind,
    availability: Record<string, unknown>,
  ): Promise<number> {
    const [s] = await sql<{ id: string }[]>`
      INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
                                   store_type, latitude, longitude, approval_status, onboarding_completed,
                                   is_active, is_accepting_orders, is_available, operational_status,
                                   live_schedule_phase, live_status_updated_at)
      VALUES (${`GMSS-${RUN}-${storeIds.length + 1}`}, ${parentPk}, ${`Fixture schedule store ${name}`},
              'Synthetic address', 'Kolkata', 'West Bengal', '700001', 'RESTAURANT', 22.5726, 88.3639,
              'APPROVED', TRUE, ${flags.active}, ${flags.accepting}, ${flags.available},
              ${flags.status}::store_operational_status, ${flags.phase ?? null}::text,
              CASE WHEN ${flags.phase ?? null}::text IS NULL THEN NULL ELSE NOW() END)
      RETURNING id`;
    const id = Number(s!.id);
    storeIds.push(id);

    const today = DAY_KEYS[NOW_IST.day];
    const win = hours === "outside" ? OUTSIDE : WITHIN;
    const h: Record<string, unknown> = {
      store_id: id,
      same_for_all_days: true,
      is_24_hours: hours === "allDay",
      monday_slot1_start: win.start,
      monday_slot1_end: win.end,
    };
    for (const d of DAY_KEYS) h[`${d}_open`] = !(hours === "offDay" && d === today);
    await sql`INSERT INTO merchant_store_operating_hours ${sql(h)}`;
    await sql`INSERT INTO merchant_store_availability ${sql({ store_id: id, ...availability })}`;
    return id;
  }

  async function state(id: number): Promise<State> {
    const [r] = await sql<Record<string, unknown>[]>`
      SELECT ms.xmin::text AS ms_xmin, a.xmin::text AS a_xmin,
             ms.is_active, ms.is_accepting_orders, ms.is_available, ms.operational_status::text AS operational_status,
             ms.live_schedule_phase, ms.next_open_at, ms.next_close_at, ms.manual_override_active,
             a.is_available AS a_available, a.is_accepting_orders AS a_accepting, a.unavailable_reason,
             a.close_reason, a.restriction_type, a.last_toggle_type, a.manual_close_until,
             a.status_reason_code, a.next_schedule_transition_at
      FROM merchant_stores ms
      JOIN merchant_store_availability a ON a.store_id = ms.id
      WHERE ms.id = ${id}`;
    assert.ok(r, `store ${id} missing`);
    return {
      ...(r as unknown as State),
      next_open_at: iso(r.next_open_at),
      next_close_at: iso(r.next_close_at),
      manual_close_until: iso(r.manual_close_until),
      next_schedule_transition_at: iso(r.next_schedule_transition_at),
    };
  }

  async function tick(id: number): Promise<WriteCounts> {
    errors.length = 0;
    const before = counter.writes();
    await Engine.runStoreScheduleTickForStore(id, log);
    await counter.quiet(20, 1_000);
    assert.deepEqual(errors, [], "the tick logged an error (a failing statement would look like 'no write')");
    return counter.writesSince(before);
  }

  /** Two settling ticks (the first one may change things), then STEADY_TICKS that must not. */
  async function settleThenSteady(name: string, id: number, opts: { expectFirstTickWrites?: boolean } = {}) {
    const first = await tick(id);
    if (opts.expectFirstTickWrites) assert.ok(Object.keys(first).length > 0, `${name}: the first tick must write`);
    await tick(id);
    const settled = await state(id);
    const perTick: WriteCounts[] = [];
    let xminChanges = 0;
    let prev = settled;
    for (let i = 0; i < STEADY_TICKS; i++) {
      perTick.push(await tick(id));
      const now = await state(id);
      if (now.ms_xmin !== prev.ms_xmin || now.a_xmin !== prev.a_xmin) xminChanges += 1;
      prev = now;
    }
    const total = sumWrites(perTick);
    const perTickAvg: WriteCounts = {};
    for (const [k, v] of Object.entries(total)) perTickAvg[k] = Math.round((v / STEADY_TICKS) * 100) / 100;
    report.push({ name, firstTick: first, steadyPerTick: fmt(perTickAvg), steadyXminChanges: xminChanges });
    return { first, settled, final: prev, steadyWrites: total, xminChanges };
  }

  function assertQuiet(r: { settled: State; final: State; steadyWrites: WriteCounts; xminChanges: number }, name: string) {
    assert.deepEqual(visible(r.final), visible(r.settled), `${name}: steady ticks changed what clients see`);
    assert.equal(r.final.ms_xmin, r.settled.ms_xmin, `${name}: merchant_stores got a new row version on a tick that changed nothing`);
    assert.equal(r.final.a_xmin, r.settled.a_xmin, `${name}: merchant_store_availability got a new row version on a tick that changed nothing`);
    assert.deepEqual(r.steadyWrites, {}, `${name}: rows written on ticks that changed nothing`);
  }

  const OPEN: StoreFlags = { active: true, accepting: true, available: true, status: "OPEN" };
  const CLOSED: StoreFlags = { active: false, accepting: false, available: false, status: "CLOSED" };
  const AVAIL_OPEN = { is_available: true, is_accepting_orders: true };
  const AVAIL_CLOSED = { is_available: false, is_accepting_orders: false };

  test("within a slot, open: no writes while nothing changes; a schedule edit still closes the store", async () => {
    const id = await createStore("within-open", OPEN, "within", AVAIL_OPEN);
    const r = await settleThenSteady("within slot, open", id);
    assert.ok(isOpen(r.final), "store stays open inside its slot");
    assert.equal(r.final.status_reason_code, "within_hours_open");
    assert.equal(r.final.live_schedule_phase, "WITHIN_SLOT");
    assert.equal(r.final.next_close_at, istIso(istDate(), WITHIN.end));
    assert.equal(r.final.next_open_at, null);
    assert.equal(r.final.manual_override_active, false);
    assert.equal(r.final.next_schedule_transition_at, istIso(istDate(), WITHIN.end));
    assertQuiet(r, "within slot, open");

    // Then with a change: the merchant moves today's slot away from now.
    await sql`UPDATE merchant_store_operating_hours
              SET monday_slot1_start = ${OUTSIDE.start}, monday_slot1_end = ${OUTSIDE.end}
              WHERE store_id = ${id}`;
    const before = await state(id);
    const w = await tick(id);
    const after = await state(id);
    report.push({ name: "within slot, open -> schedule edited (change)", firstTick: w, steadyPerTick: "-", steadyXminChanges: 0 });
    assert.ok((w["UPDATE merchant_stores"] ?? 0) >= 1 && (w["UPDATE merchant_store_availability"] ?? 0) >= 1, "the closing tick writes both rows");
    assert.notEqual(after.ms_xmin, before.ms_xmin);
    assert.notEqual(after.a_xmin, before.a_xmin);
    assert.equal(isOpen(after), false, "the store closes outside its edited slot");
    assert.equal(after.operational_status, "CLOSED");
    assert.equal(after.unavailable_reason, "schedule_closed");
    assert.equal(after.status_reason_code, "outside_hours_closed");
    assert.equal(after.live_schedule_phase, "OUTSIDE_HOURS");
  });

  test("outside hours, closed: no writes while nothing changes", async () => {
    const id = await createStore("outside-closed", CLOSED, "outside", AVAIL_CLOSED);
    const r = await settleThenSteady("outside hours, closed", id);
    assert.equal(isOpen(r.final), false);
    assert.equal(r.final.status_reason_code, "schedule_closed_cleanup");
    assert.equal(r.final.live_schedule_phase, "OUTSIDE_HOURS");
    const nextOpen = istIso(istDate(OUTSIDE_LATER_TODAY ? 0 : 1), OUTSIDE.start);
    assert.equal(r.final.next_open_at, nextOpen);
    assert.equal(r.final.next_schedule_transition_at, nextOpen);
    assertQuiet(r, "outside hours, closed");
  });

  test("off day, closed: no writes while nothing changes", async () => {
    const id = await createStore("off-day", CLOSED, "offDay", AVAIL_CLOSED);
    const r = await settleThenSteady("off day, closed", id);
    assert.equal(isOpen(r.final), false);
    assert.equal(r.final.status_reason_code, "schedule_closed_cleanup");
    assert.equal(r.final.live_schedule_phase, "OFF_DAY");
    assert.equal(r.final.next_open_at, istIso(istDate(1), WITHIN.start));
    assertQuiet(r, "off day, closed");
  });

  test("stuck: schedule closed but merchant_stores.is_active still TRUE (re-selected every tick in production)", async () => {
    const id = await createStore("stuck", { ...CLOSED, active: true, phase: "OUTSIDE_HOURS" }, "outside", AVAIL_CLOSED);
    const r = await settleThenSteady("stuck: closed, is_active TRUE", id);
    assert.equal(isOpen(r.final), false);
    // Current behaviour, unchanged: is_active alone is not treated as online, so the engine never clears it.
    assert.equal(r.final.is_active, true);
    assert.equal(r.final.status_reason_code, "schedule_closed_cleanup");
    assert.equal(r.final.live_schedule_phase, "OUTSIDE_HOURS");
    assertQuiet(r, "stuck: closed, is_active TRUE");
  });

  test("manual close with an end time: stays closed, no writes while it lasts", async () => {
    const until = new Date(Math.floor(Date.now() / 1000) * 1000 + 2 * 3_600_000).toISOString();
    const id = await createStore("manual-close", CLOSED, "within", {
      ...AVAIL_CLOSED,
      unavailable_reason: "manual_close",
      close_reason: "Closed by merchant",
      manual_close_until: until,
      last_toggle_type: "MANUAL_CLOSE",
    });
    const r = await settleThenSteady("manual close until a time", id);
    assert.equal(isOpen(r.final), false, "a manual close wins over the open slot");
    assert.equal(r.final.unavailable_reason, "manual_close");
    assert.equal(r.final.manual_close_until, until);
    assert.equal(r.final.status_reason_code, "manual_close_active");
    assert.equal(r.final.next_schedule_transition_at, until);
    assert.equal(r.final.live_schedule_phase, "WITHIN_SLOT");
    assert.equal(r.final.manual_override_active, true);
    assertQuiet(r, "manual close until a time");
  });

  test("manual close until the merchant opens: stays closed, no writes (6 h re-check cursor kept)", async () => {
    const id = await createStore("manual-indefinite", CLOSED, "within", {
      ...AVAIL_CLOSED,
      unavailable_reason: "manual_indefinite",
      close_reason: "Closed by merchant",
    });
    const t0 = Date.now();
    const r = await settleThenSteady("manual close, no end time", id);
    assert.equal(isOpen(r.final), false);
    assert.equal(r.final.status_reason_code, "manual_indefinite");
    const cursor = new Date(r.final.next_schedule_transition_at ?? 0).getTime();
    assert.ok(Math.abs(cursor - (t0 + 6 * 3_600_000)) < 5 * 60_000, "re-check cursor about 6 h ahead");
    assertQuiet(r, "manual close, no end time");
  });

  test("scheduled closure (vacation): the first tick closes the store, later ticks write nothing", async () => {
    const id = await createStore("vacation", OPEN, "within", AVAIL_OPEN);
    const [c] = await sql<{ ends_at: Date }[]>`
      INSERT INTO merchant_store_scheduled_closures (store_id, reason, starts_at, ends_at, status)
      VALUES (${id}, 'Synthetic vacation', date_trunc('second', NOW() - INTERVAL '1 hour'),
              date_trunc('second', NOW() + INTERVAL '2 days'), 'active')
      RETURNING ends_at`;
    const endsAt = iso(c!.ends_at);
    const r = await settleThenSteady("scheduled closure (vacation)", id, { expectFirstTickWrites: true });
    assert.equal(isOpen(r.final), false, "vacation closes an open store");
    assert.equal(r.final.unavailable_reason, "vacation");
    assert.equal(r.final.restriction_type, "VACATION");
    assert.equal(r.final.manual_close_until, endsAt);
    assert.equal(r.final.status_reason_code, "vacation_active");
    assert.equal(r.final.next_schedule_transition_at, endsAt);
    assert.equal(r.final.live_schedule_phase, "OFF_DAY");
    assertQuiet(r, "scheduled closure (vacation)");
  });

  test("24-hour store, open: cursor stays NULL (due every tick in production), no writes", async () => {
    const id = await createStore("all-day", OPEN, "allDay", AVAIL_OPEN);
    const r = await settleThenSteady("24-hour store, open", id);
    assert.ok(isOpen(r.final));
    assert.equal(r.final.status_reason_code, "within_hours_open");
    assert.equal(r.final.next_schedule_transition_at, null);
    assert.equal(r.final.live_schedule_phase, "WITHIN_SLOT");
    assert.equal(r.final.next_open_at, null);
    assert.equal(r.final.next_close_at, null);
    assertQuiet(r, "24-hour store, open");
  });

  test("transition: closed inside its slot -> the tick opens it (writes), then quiet", async () => {
    const id = await createStore("opens", CLOSED, "within", {
      ...AVAIL_CLOSED,
      unavailable_reason: "schedule_closed",
      close_reason: "Scheduled hours ended",
      last_toggle_type: "AUTO_CLOSE",
      restriction_type: "schedule",
    });
    const before = await state(id);
    const w = await tick(id);
    const opened = await state(id);
    assert.ok((w["UPDATE merchant_stores"] ?? 0) >= 1 && (w["UPDATE merchant_store_availability"] ?? 0) >= 1, "the opening tick writes both rows");
    assert.notEqual(opened.ms_xmin, before.ms_xmin);
    assert.notEqual(opened.a_xmin, before.a_xmin);
    assert.ok(isOpen(opened), "the schedule opens the store");
    assert.equal(opened.last_toggle_type, "AUTO_OPEN");
    assert.equal(opened.unavailable_reason, null);
    assert.equal(opened.status_reason_code, "schedule_open");
    const [log1] = await sql`SELECT count(*)::int AS n FROM merchant_store_status_log WHERE store_id = ${id} AND action = 'store_opened_auto'`;
    assert.equal(log1!.n, 1, "one open entry in the status log");
    const r = await settleThenSteady("transition: opens inside its slot (after opening)", id);
    report[report.length - 1]!.firstTick = w;
    assert.ok(isOpen(r.final));
    assert.equal(r.final.status_reason_code, "within_hours_open");
    assertQuiet(r, "transition: opens inside its slot");
  });

  test("transition: open outside its slot -> the tick closes it (writes), then quiet", async () => {
    const id = await createStore("closes", OPEN, "outside", AVAIL_OPEN);
    const before = await state(id);
    const w = await tick(id);
    const closed = await state(id);
    assert.ok((w["UPDATE merchant_stores"] ?? 0) >= 1 && (w["UPDATE merchant_store_availability"] ?? 0) >= 1, "the closing tick writes both rows");
    assert.notEqual(closed.ms_xmin, before.ms_xmin);
    assert.notEqual(closed.a_xmin, before.a_xmin);
    assert.equal(isOpen(closed), false, "the schedule closes the store");
    assert.equal(closed.operational_status, "CLOSED");
    assert.equal(closed.unavailable_reason, "schedule_closed");
    assert.equal(closed.last_toggle_type, "AUTO_CLOSE");
    assert.equal(closed.status_reason_code, "outside_hours_closed");
    const [log1] = await sql`SELECT count(*)::int AS n FROM merchant_store_status_log WHERE store_id = ${id} AND action = 'store_closed_auto'`;
    assert.equal(log1!.n, 1, "one close entry in the status log");
    const r = await settleThenSteady("transition: closes outside its slot (after closing)", id);
    report[report.length - 1]!.firstTick = w;
    assert.equal(isOpen(r.final), false);
    // The next outside-hours tick clears the close reason columns; the automatic-close marker stays
    // so "Last: Auto closed" keeps showing (owner decision Q-SS-2).
    assert.equal(r.final.unavailable_reason, null);
    assert.equal(r.final.last_toggle_type, "AUTO_CLOSE");
    assert.equal(r.final.restriction_type, "schedule");
    assert.equal(r.final.status_reason_code, "schedule_closed_cleanup");
    assertQuiet(r, "transition: closes outside its slot");
  });

  for (const [mode, value] of [
    ["default (unset)", undefined],
    ["STORE_SCHEDULE_CONDITIONAL_WRITES=off", "off"],
  ] as const) {
    test(`${mode} keeps the per-tick rewrites (current behaviour)`, async () => {
      const id = await createStore(value === undefined ? "default-mode" : "kill-switch", OPEN, "within", AVAIL_OPEN);
      if (value === undefined) delete process.env.STORE_SCHEDULE_CONDITIONAL_WRITES;
      else process.env.STORE_SCHEDULE_CONDITIONAL_WRITES = value;
      try {
        const r = await settleThenSteady(`${mode}: within slot, open`, id);
        assert.ok(isOpen(r.final));
        assert.deepEqual(visible(r.final), visible(r.settled), "same visible outcome with the switch off");
        assert.equal(r.xminChanges, STEADY_TICKS, "every steady tick rewrites a row with the switch off");
        assert.ok((r.steadyWrites["UPDATE merchant_stores"] ?? 0) >= STEADY_TICKS);
        assert.ok((r.steadyWrites["UPDATE merchant_store_availability"] ?? 0) >= STEADY_TICKS);
      } finally {
        process.env.STORE_SCHEDULE_CONDITIONAL_WRITES = "on";
      }
    });
  }

  // ── "Last: Auto closed" (owner decision Q-SS-2, 2026-12-31) ──────────────────────────────
  // The merchant app header, the dashboard status card and the Partner Site show
  // last_toggle_type + last_toggled_at. An automatic close keeps the moment the store entered the
  // auto-closed state through every later evaluation, in both switch modes; a reopen and a later
  // close each record their own time; a manual close keeps its own time and actor.

  async function lastToggle(id: number): Promise<{ type: string | null; at: string | null; by: string | null }> {
    const [r] = await sql<{ t: string | null; at: Date | string | null; by: string | null }[]>`
      SELECT last_toggle_type AS t, last_toggled_at AS at, last_toggled_by_name AS by
      FROM merchant_store_availability WHERE store_id = ${id}`;
    assert.ok(r, `availability row for store ${id} missing`);
    return { type: r.t, at: iso(r.at), by: r.by };
  }
  const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));
  async function setSlot(id: number, win: { start: string; end: string }) {
    await sql`UPDATE merchant_store_operating_hours
              SET monday_slot1_start = ${win.start}, monday_slot1_end = ${win.end}
              WHERE store_id = ${id}`;
  }
  async function withSwitch(value: string | undefined, fn: () => Promise<void>) {
    if (value === undefined) delete process.env.STORE_SCHEDULE_CONDITIONAL_WRITES;
    else process.env.STORE_SCHEDULE_CONDITIONAL_WRITES = value;
    try {
      await fn();
    } finally {
      process.env.STORE_SCHEDULE_CONDITIONAL_WRITES = "on";
    }
  }
  const REPEATS = 4;
  const ms = (v: string | null) => new Date(v ?? 0).getTime();

  for (const [mode, value] of [
    ["switch unset, the production default", undefined],
    ["switch on", "on"],
  ] as const) {
    test(`Last: Auto closed (${mode}): open -> auto-closed keeps its time; reopen; close again later`, async () => {
      await withSwitch(value, async () => {
        const id = await createStore(`last-auto-${value ?? "default"}`, OPEN, "outside", AVAIL_OPEN);
        const t0 = Date.now();
        await tick(id);
        const closed = await lastToggle(id);
        assert.equal(isOpen(await state(id)), false, "the schedule closes the store");
        assert.equal(closed.type, "AUTO_CLOSE");
        assert.ok(closed.at, "the auto-close time is recorded");
        assert.ok(Math.abs(ms(closed.at) - t0) < 60_000, "the recorded time is this close");

        // Repeated evaluations while closed (the 30 s tick, merchant polls): nothing moves.
        await pause(1_100);
        for (let i = 0; i < REPEATS; i++) {
          await tick(id);
          assert.deepEqual(await lastToggle(id), closed, `evaluation ${i + 1} while closed changed "Last: Auto closed"`);
        }

        // Reopen: the slot now covers the current time.
        await setSlot(id, WITHIN);
        await tick(id);
        const opened = await lastToggle(id);
        assert.ok(isOpen(await state(id)), "the schedule reopens the store");
        assert.equal(opened.type, "AUTO_OPEN");
        assert.ok(ms(opened.at) > ms(closed.at), "the reopen records a newer time");
        await tick(id);
        assert.deepEqual(await lastToggle(id), opened, "an evaluation while open does not move the time");

        // Close again later: a new automatic close with its own time, then stable again.
        await pause(1_100);
        await setSlot(id, OUTSIDE);
        await tick(id);
        const closedAgain = await lastToggle(id);
        assert.equal(isOpen(await state(id)), false, "the schedule closes the store again");
        assert.equal(closedAgain.type, "AUTO_CLOSE");
        assert.ok(ms(closedAgain.at) > ms(opened.at), "the second close records its own time");
        await pause(1_100);
        for (let i = 0; i < REPEATS; i++) {
          await tick(id);
          assert.deepEqual(await lastToggle(id), closedAgain, `second close, evaluation ${i + 1} changed "Last: Auto closed"`);
        }
      });
    });

    test(`Last: Auto closed (${mode}): a vacation close keeps the moment it was applied`, async () => {
      await withSwitch(value, async () => {
        const id = await createStore(`vacation-time-${value ?? "default"}`, OPEN, "within", AVAIL_OPEN);
        await sql`
          INSERT INTO merchant_store_scheduled_closures (store_id, reason, starts_at, ends_at, status)
          VALUES (${id}, 'Synthetic vacation', date_trunc('second', NOW() - INTERVAL '1 hour'),
                  date_trunc('second', NOW() + INTERVAL '2 days'), 'active')`;
        await tick(id);
        const applied = await lastToggle(id);
        assert.equal(isOpen(await state(id)), false, "the vacation closes the store");
        assert.equal(applied.type, "AUTO_CLOSE");
        assert.ok(applied.at, "the vacation close time is recorded");
        await pause(1_100);
        for (let i = 0; i < REPEATS; i++) {
          await tick(id);
          assert.deepEqual(await lastToggle(id), applied, `vacation evaluation ${i + 1} changed "Last: Auto closed"`);
        }
      });
    });

    test(`Last: Closed by the merchant (${mode}): a manual close keeps its own time and actor`, async () => {
      await withSwitch(value, async () => {
        const until = new Date(Math.floor(Date.now() / 1000) * 1000 + 2 * 3_600_000).toISOString();
        const closedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 15 * 60_000).toISOString();
        const id = await createStore(`manual-time-${value ?? "default"}`, CLOSED, "within", {
          ...AVAIL_CLOSED,
          unavailable_reason: "manual_close",
          close_reason: "Closed by merchant",
          manual_close_until: until,
          last_toggle_type: "MANUAL_CLOSE",
          last_toggled_at: closedAt,
          last_toggled_by_name: "Fixture Owner",
        });
        for (let i = 0; i < REPEATS; i++) {
          await tick(id);
          assert.deepEqual(
            await lastToggle(id),
            { type: "MANUAL_CLOSE", at: closedAt, by: "Fixture Owner" },
            `evaluation ${i + 1} changed the manual close line`,
          );
        }
        assert.equal(isOpen(await state(id)), false, "a manual close wins over the open slot");
      });
    });
  }
});
