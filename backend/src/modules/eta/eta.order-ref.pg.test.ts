/**
 * ETA order-ref lookup (findEtaOrderRows) on REAL PostgreSQL. Local database only
 * (gm_local_dev_marker); nothing is written outside a session temp table.
 *
 *  - Same rows as the previous single OR query on a temp table shaped like orders_core's ref
 *    columns (primary key id, unique order_id, unique formatted_order_id) with tricky refs; the one
 *    intended difference: when a ref matches exactly, rows that match only case-insensitively are
 *    not added.
 *  - Plans: on the temp table seeded with 50,000 rows the exact step uses the indexes and the
 *    previous query scans the table; on orders_core itself (seq scans disabled) the exact step's
 *    plan uses the real indexes. The plans are printed for the record.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import {
  ETA_ORDER_REF_EXACT_SQL,
  ETA_ORDER_REF_EXACT_WITH_ID_SQL,
  ETA_ORDER_REF_FALLBACK_SQL,
  findEtaOrderRows,
} from "./eta.order-ref.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");

async function hasMarker(url: string): Promise<boolean> {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => undefined, connect_timeout: 10 });
  try {
    const [r] = await sql<{ m: string | null }[]>`SELECT to_regclass('public.gm_local_dev_marker')::text AS m`;
    return Boolean(r?.m);
  } finally {
    await sql.end({ timeout: 2 });
  }
}
const skip = !URL_ ? "DB_INTEGRATION_URL not set" : (await hasMarker(URL_)) ? false : "not the local development database";

const PROBE = "pg_temp.eta_ref_probe";
/** The previous lookup (one OR query), on the probe table. */
const PREVIOUS_SQL = `SELECT id, order_id FROM ${PROBE}
  WHERE order_id = $1 OR formatted_order_id = $1
     OR UPPER(TRIM(COALESCE(formatted_order_id, ''))) = UPPER($1) OR id::text = $1 LIMIT $2`;
const previousOnOrdersCore = PREVIOUS_SQL.replace(PROBE, "orders_core");

/** Inline test constants for EXPLAIN (values below are fixed strings and numbers). */
function inline(query: string, params: unknown[]): string {
  return query.replace(/\$(\d+)/g, (_m, n: string) => {
    const v = params[Number(n) - 1];
    return typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
  });
}
const usesSeqScan = (plan: string) => /Seq Scan/.test(plan);
const usesIndex = (plan: string) => /Index (Only )?Scan|Bitmap Index Scan/.test(plan);

describe("ETA order-ref lookup on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let conn: postgres.ReservedSql;
  /** postgres.js stand-in that runs findEtaOrderRows' queries on the probe table. */
  let probe: postgres.Sql;

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    conn = await sql.reserve();
    await conn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    await conn.unsafe(`
      CREATE TEMP TABLE eta_ref_probe (
        id bigint PRIMARY KEY,
        order_id text UNIQUE,
        formatted_order_id text UNIQUE
      )`);
    await conn.unsafe(`
      INSERT INTO eta_ref_probe (id, order_id, formatted_order_id) VALUES
        (1, 'GMA0001', 'GMF0001'),
        (2, 'GMA0002', 'gmf0002'),
        (3, 'GMA0003', ' GMF0003 '),
        (4, '1', 'GMF0004'),
        (5, 'GMA0005', NULL),
        (123, 'GMA0123', 'GMF0123'),
        (7, 'GMA0007', 'GMF0007'),
        (8, 'GMA0008', 'gmf0007')`);
    await conn.unsafe(`
      INSERT INTO eta_ref_probe (id, order_id, formatted_order_id)
      SELECT g, 'GMX' || g, 'GMFX' || g FROM generate_series(1000, 50999) g`);
    await conn.unsafe(`ANALYZE eta_ref_probe`);
    probe = Object.assign(() => Promise.reject(new Error("tagged-template query not expected")), {
      unsafe: (q: string, params: unknown[]) => conn.unsafe(q.replace("orders_core", PROBE), params as never[]),
    }) as unknown as postgres.Sql;
  });

  after(async () => {
    try {
      if (conn) {
        await conn.unsafe(`DROP TABLE IF EXISTS eta_ref_probe`).catch(() => undefined);
        await conn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        conn.release();
      }
    } finally {
      await sql?.end({ timeout: 5 });
    }
  });

  const ids = (rows: ReadonlyArray<{ id: string | number }>) => rows.map((r) => Number(r.id)).sort((a, b) => a - b);
  const previous = async (ref: string) => {
    const trimmed = String(ref).replace(/^#/, "").trim();
    return trimmed ? ids(await conn.unsafe(PREVIOUS_SQL, [trimmed, 50])) : [];
  };
  const current = async (ref: string) => ids(await findEtaOrderRows(probe, ref, 50));

  test("same rows as the previous lookup", async () => {
    const refs = [
      "GMA0001", "GMF0001", "gmf0001", "#GMF0001", " GMF0001 ", "GMF0002", "gmf0002", "GMF0003", "gmf0003",
      "1", "4", "0123", "123", "+123", "GMA0005", "missing", "GMX20000", "20000", "GMFX20000", "gmfx20000",
      "", "#", "9223372036854775808",
    ];
    for (const ref of refs) {
      assert.deepEqual(await current(ref), await previous(ref), JSON.stringify(ref));
    }
    assert.deepEqual(await current("1"), [1, 4], "order_id '1' and id 1 both match, as before");
    assert.deepEqual(await current("gmf0001"), [1], "case-insensitive formatted id, as before");
    assert.deepEqual(await current("GMF0003"), [3], "a stored formatted id with spaces, as before");
    assert.deepEqual(await current("0123"), [], "id::text never equals '0123', as before");
  });

  test("an exact match no longer adds rows that match only case-insensitively", async () => {
    assert.deepEqual(await previous("GMF0007"), [7, 8]);
    assert.deepEqual(await current("GMF0007"), [7]);
    assert.deepEqual(await previous("gmf0007"), [7, 8]);
    assert.deepEqual(await current("gmf0007"), [8]);
  });

  test("plans on 50,000 rows: the exact step uses the indexes; the previous query scans", async () => {
    const plan = async (q: string, params: unknown[]) =>
      (await conn.unsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${inline(q, params)}`)).map((r) => r["QUERY PLAN"]).join("\n");
    const onProbe = (q: string) => q.replace("orders_core", PROBE);
    const exact = await plan(onProbe(ETA_ORDER_REF_EXACT_SQL), ["GMX20000", 5]);
    const exactWithId = await plan(onProbe(ETA_ORDER_REF_EXACT_WITH_ID_SQL), ["20000", "20000", 5]);
    const fallback = await plan(onProbe(ETA_ORDER_REF_FALLBACK_SQL), ["gmfx20000", 5]);
    const before = await plan(PREVIOUS_SQL, ["GMX20000", 5]);
    console.log(
      [
        "", "EXPLAIN, eta_ref_probe (50,008 rows, analyzed):",
        "-- exact (order_id / formatted_order_id):", exact,
        "-- exact with id:", exactWithId,
        "-- fallback (only when nothing exact):", fallback,
        "-- previous single OR query:", before, "",
      ].join("\n"),
    );
    for (const p of [exact, exactWithId]) {
      assert.ok(usesIndex(p) && !usesSeqScan(p), p);
    }
    assert.ok(usesSeqScan(before), before);
  });

  test("plans on orders_core (seq scans disabled): the exact step can use its indexes; the previous query cannot", async () => {
    const plans = await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const plan = async (q: string, params: unknown[]) =>
        (await tx.unsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${inline(q, params)}`)).map((r) => r["QUERY PLAN"]).join("\n");
      return {
        exact: await plan(ETA_ORDER_REF_EXACT_SQL, ["GMZZ0001", 5]),
        exactWithId: await plan(ETA_ORDER_REF_EXACT_WITH_ID_SQL, ["4321", "4321", 5]),
        before: await plan(previousOnOrdersCore, ["GMZZ0001", 5]),
      };
    });
    console.log(
      ["", "EXPLAIN, orders_core (enable_seqscan off):", "-- exact:", plans.exact, "-- exact with id:", plans.exactWithId,
        "-- previous single OR query:", plans.before, ""].join("\n"),
    );
    assert.ok(usesIndex(plans.exact) && !usesSeqScan(plans.exact), plans.exact);
    assert.ok(usesIndex(plans.exactWithId) && !usesSeqScan(plans.exactWithId), plans.exactWithId);
    assert.ok(usesSeqScan(plans.before), plans.before);
  });
});
