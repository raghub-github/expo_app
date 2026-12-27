/**
 * createSchemaProbe / pgErrorCode without a database: caching, the three write modes and
 * the statements each one issues. A fake drizzle database records every statement and
 * savepoint. The same behaviour on real PostgreSQL: pg-soft-write.pg.test.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";
import { createSchemaProbe, pgErrorCode } from "./pg-soft-write.js";

type Db = PostgresJsDatabase<Record<string, unknown>>;
const dialect = new PgDialect();

/** Catalog the fake answers the probe from: table -> its columns (absent = no such table). */
type Catalog = Record<string, string[]>;

function pgError(code: string): Error {
  // As drizzle 0.45 throws it: the SQLSTATE is on the driver error in `cause`.
  return Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("pg"), { code }) });
}

function fakeDb(catalog: Catalog, opts: { probeFails?: boolean } = {}) {
  const log: string[] = [];
  const failing = new Map<string, string>(); // statement text fragment -> SQLSTATE
  const exec = async (q: SQL) => {
    const text = dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim();
    const params = dialect.sqlToQuery(q).params;
    if (text.includes("to_regclass")) {
      log.push("probe");
      if (opts.probeFails) throw pgError("57014");
      const tables = JSON.parse(String(params[0])) as string[];
      return tables.map((t) => ({
        tbl: t,
        present: catalog[t] !== undefined,
        cols: catalog[t] ? JSON.stringify(catalog[t]) : "[]",
      }));
    }
    log.push(text);
    for (const [frag, code] of failing) if (text.includes(frag)) throw pgError(code);
    return [];
  };
  let depth = 0;
  const make = (): Db =>
    ({
      execute: exec,
      transaction: async <T>(fn: (scope: Db) => Promise<T>) => {
        const name = `sp${depth++}`;
        log.push(`savepoint ${name}`);
        try {
          return await fn(make());
        } catch (e) {
          log.push(`rollback to ${name}`);
          throw e;
        }
      },
    }) as unknown as Db;
  return { db: make(), log, failing };
}

const REQS = {
  rows: { table: "snap" },
  col: { table: "orders", columns: ["total"] },
} as const;

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const insertSnap = (scope: Db) => scope.execute(sql`INSERT INTO snap VALUES (1)`);

test("pgErrorCode follows drizzle's cause; non-SQLSTATE codes are ignored", () => {
  assert.equal(pgErrorCode(pgError("42P01")), "42P01");
  assert.equal(pgErrorCode(Object.assign(new Error("x"), { code: "23505" })), "23505");
  assert.equal(pgErrorCode(Object.assign(new Error("socket"), { code: "ECONNRESET" })), undefined);
  assert.equal(pgErrorCode(null), undefined);
});

test("present: one probe per TTL, writes run directly with no savepoint", async () => {
  const c = clock();
  const probe = createSchemaProbe("t", REQS, { now: c.now });
  const { db, log } = fakeDb({ snap: ["id"], orders: ["id", "total"] });
  for (let i = 0; i < 3; i++) {
    const r = await probe.write(db, "rows", ["42P01"], insertSnap);
    assert.deepEqual(r, { ok: true, value: [], mode: "direct" });
  }
  // The probe ran once, in a savepoint; the three writes added nothing but themselves.
  assert.deepEqual(log, ["savepoint sp0", "probe", ...Array(3).fill("INSERT INTO snap VALUES (1)")]);
  assert.equal(probe.probeCountForTests(), 1);
  c.advance(59_999);
  await probe.write(db, "rows", ["42P01"], insertSnap);
  assert.equal(probe.probeCountForTests(), 1, "still cached inside the TTL");
  c.advance(1);
  await probe.write(db, "rows", ["42P01"], insertSnap);
  assert.equal(probe.probeCountForTests(), 2, "probed again after the TTL");
});

test("concurrent first calls share one probe", async () => {
  const probe = createSchemaProbe("t", REQS);
  const { db, log } = fakeDb({ snap: ["id"], orders: ["id", "total"] });
  const all = await Promise.all(Array.from({ length: 8 }, () => probe.states(db)));
  assert.equal(probe.probeCountForTests(), 1);
  assert.equal(log.filter((l) => l === "probe").length, 1);
  for (const s of all) assert.deepEqual(s, { rows: "present", col: "present" });
});

test("missing table or column: the write is skipped and issues no statement", async () => {
  const probe = createSchemaProbe("t", REQS);
  const { db, log } = fakeDb({ orders: ["id"] }); // no snap table, no orders.total
  let ran = 0;
  const rows = await probe.write(db, "rows", ["42P01"], async (s) => (ran++, insertSnap(s)));
  const col = await probe.write(db, "col", ["42703"], async (s) => (ran++, s.execute(sql`UPDATE orders SET total = 1`)));
  assert.deepEqual(rows, { ok: false, mode: "skipped" });
  assert.deepEqual(col, { ok: false, mode: "skipped" });
  assert.equal(ran, 0);
  assert.deepEqual(log, ["savepoint sp0", "probe"]);
});

test("probe failure: writes run in a savepoint; a tolerated error marks the object missing", async () => {
  const probe = createSchemaProbe("t", REQS);
  const { db, log, failing } = fakeDb({}, { probeFails: true });
  const ok = await probe.write(db, "col", ["42703"], (s) => s.execute(sql`UPDATE orders SET total = 1`));
  assert.deepEqual(ok, { ok: true, value: [], mode: "savepoint" });
  failing.set("INSERT INTO snap", "42P01");
  const missing = await probe.write(db, "rows", ["42P01"], insertSnap);
  assert.equal(missing.ok, false);
  assert.equal(missing.mode, "savepoint");
  assert.equal(missing.ok === false && missing.mode === "savepoint" ? missing.code : null, "42P01");
  // Known missing now: skipped without a statement and without probing again.
  const again = await probe.write(db, "rows", ["42P01"], insertSnap);
  assert.deepEqual(again, { ok: false, mode: "skipped" });
  assert.equal(probe.probeCountForTests(), 1);
  assert.deepEqual(log, [
    "savepoint sp0", "probe", "rollback to sp0",
    "savepoint sp1", "UPDATE orders SET total = 1",
    "savepoint sp2", "INSERT INTO snap VALUES (1)", "rollback to sp2",
  ]);
});

test("probe failure: an error that is not tolerated is rethrown", async () => {
  const probe = createSchemaProbe("t", REQS);
  const { db, failing } = fakeDb({}, { probeFails: true });
  failing.set("INSERT INTO snap", "23514");
  await assert.rejects(probe.write(db, "rows", ["42P01"], insertSnap), (e) => pgErrorCode(e) === "23514");
});

test("present, then the object disappears: the write fails with its own code and the next call probes again", async () => {
  const probe = createSchemaProbe("t", REQS);
  const catalog: Catalog = { snap: ["id"], orders: ["id", "total"] };
  const { db, failing } = fakeDb(catalog);
  await probe.write(db, "rows", ["42P01"], insertSnap);
  delete catalog.snap;
  failing.set("INSERT INTO snap", "42P01");
  await assert.rejects(probe.write(db, "rows", ["42P01"], insertSnap), (e) => pgErrorCode(e) === "42P01");
  const next = await probe.write(db, "rows", ["42P01"], insertSnap);
  assert.deepEqual(next, { ok: false, mode: "skipped" });
  assert.equal(probe.probeCountForTests(), 2);
});

test("present: an error that is not a missing-object code keeps the cache", async () => {
  const probe = createSchemaProbe("t", REQS);
  const { db, failing } = fakeDb({ snap: ["id"], orders: ["id", "total"] });
  await probe.states(db);
  failing.set("INSERT INTO snap", "23505");
  await assert.rejects(probe.write(db, "rows", ["42P01"], insertSnap), (e) => pgErrorCode(e) === "23505");
  failing.clear();
  await probe.write(db, "rows", ["42P01"], insertSnap);
  assert.equal(probe.probeCountForTests(), 1);
});
