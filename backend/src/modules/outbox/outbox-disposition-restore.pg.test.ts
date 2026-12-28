/**
 * Outbox disposition audit and the audited restore (migration 0677), with the
 * suppression and restore procedures (scripts/ops/outbox-suppress-…sql,
 * scripts/ops/outbox-restore-…sql) on REAL PostgreSQL.
 *
 * Synthetic rows only, under a topic unique to this run. Both procedures run as
 * written, with only their topic and expected set swapped for this run's
 * synthetic ones; every check in them is the production one.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/outbox/outbox-disposition-restore.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { processOutboxBatch, type OutboxOptions } from "../../../../services/financial-rule-worker/src/outbox.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const here = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(here, "..", "..", "..");
const SUPPRESS = readFileSync(join(backendRoot, "scripts", "ops", "outbox-suppress-legacy-cancel-notices.sql"), "utf8");
const RESTORE = readFileSync(join(backendRoot, "scripts", "ops", "outbox-restore-legacy-cancel-notices.sql"), "utf8");
const ROLLBACK_0677 = readFileSync(join(backendRoot, "drizzle", "0677_event_outbox_disposition_audit_rollback.sql"), "utf8");

const RUN = `or${Date.now().toString(36)}`;
const PREFIX = `financial_rule.${RUN}.`;
const TOPIC = `${PREFIX}executed`;
const SUPPRESS_ACTOR = "ops: outbox-suppress-legacy-cancel-notices.sql (owner-approved)";
const RESTORE_ACTOR = "ops: outbox-restore-legacy-cancel-notices.sql (owner-approved)";
const COLS = ["topic", "payload", "created_at", "attempts", "last_error", "published_at",
  "disposition", "disposition_reason", "disposition_at", "disposition_by"] as const;

function swapped(text: string, topicTimes: number, expectedCount: number, expectedMd5: string): string {
  const swap = (s: string, from: RegExp, to: string, times: number) => {
    const n = (s.match(from) ?? []).length;
    assert.equal(n, times, `procedure text changed: ${from} found ${n} times`);
    return s.replace(from, to);
  };
  let s = text;
  s = swap(s, /expected_count CONSTANT int := \d+;/g, `expected_count CONSTANT int := ${expectedCount};`, 1);
  s = swap(s, /expected_ids_md5 CONSTANT text := '[0-9a-f]{32}';/g, `expected_ids_md5 CONSTANT text := '${expectedMd5}';`, 1);
  s = swap(s, /topic = 'financial_rule\.executed'/g, `topic = '${TOPIC}'`, topicTimes);
  return s;
}

describe("outbox disposition audit and audited restore on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  const targets: number[] = [];
  let outside = 0;
  let original: Record<number, Record<string, unknown>> = {};

  const add = async (o: { rule: number; createdAt: string; attempts?: number; lastError?: string | null }) => {
    const [r] = await sql`INSERT INTO event_outbox (topic, payload, created_at, published_at, attempts, last_error)
      VALUES (${TOPIC}, ${sql.json({ rule_id: o.rule, execution_log_id: Math.floor(Math.random() * 1e9), result: { execution_status: "COMPLETED" } })},
        ${o.createdAt}::timestamptz, NULL, ${o.attempts ?? 0}, ${o.lastError ?? null})
      RETURNING id`;
    return Number(r!.id);
  };
  const rowOf = async (id: number) =>
    (await sql`SELECT id, topic, payload, created_at, published_at, attempts, last_error,
                      disposition, disposition_reason, disposition_at, disposition_by
               FROM event_outbox WHERE id = ${id}`)[0]!;
  const auditOf = async (id: number) =>
    sql`SELECT action, old_disposition, new_disposition, old_published_at, new_published_at, reason, actor, db_user, txid::text AS txid
        FROM event_outbox_disposition_audit WHERE outbox_id = ${id} ORDER BY id`;
  const md5Of = async (list: number[]) =>
    (await sql`SELECT md5(string_agg(x::text, ',' ORDER BY x)) AS h FROM unnest(${list}::bigint[]) AS x`)[0]!.h as string;
  const suppress = async (count: number, md5: string) => sql.unsafe(swapped(SUPPRESS, 4, count, md5)).simple();
  const restore = async (count: number, md5: string) => sql.unsafe(swapped(RESTORE, 3, count, md5)).simple();
  const pgCode = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (e) {
      return String((e as { code?: string }).code ?? (e as Error).message);
    }
  };
  /** Runs `body` in a transaction with the given restore settings (transaction-local). */
  const withRestoreSettings = (reason: string | null, actor: string | null, body: (tx: postgres.TransactionSql) => Promise<unknown>) =>
    sql.begin(async (tx) => {
      if (reason != null) await tx`SELECT set_config('gm.outbox_restore_reason', ${reason}, true)`;
      if (actor != null) await tx`SELECT set_config('gm.outbox_restore_actor', ${actor}, true)`;
      await body(tx);
    });
  const restoreRow = (tx: postgres.TransactionSql, id: number, extra = tx``) => tx`
    UPDATE event_outbox SET disposition = NULL, disposition_reason = NULL, disposition_at = NULL,
      disposition_by = NULL, published_at = NULL ${extra} WHERE id = ${id}`;

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m,
      to_regclass('public.event_outbox_disposition_audit') AS a`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(m?.a, "apply backend/drizzle/0664 and 0677 to the local database first");

    targets.push(await add({ rule: 3, createdAt: "2026-08-01T05:08:34Z", attempts: 1, lastError: "financial-rule-worker process failed" }));
    targets.push(await add({ rule: 3, createdAt: "2026-10-15T09:00:00Z" }));
    targets.push(await add({ rule: 3, createdAt: "2026-12-12T11:14:51Z" }));
    outside = await add({ rule: 4, createdAt: "2026-11-01T00:00:00Z" });
    original = Object.fromEntries(await Promise.all(targets.map(async (id) => [id, await rowOf(id)] as const)));
  });

  after(async () => {
    if (!sql) return;
    // Suppressed rows and audit rows are undeletable by design; the cleanup turns
    // those guards off inside one transaction, so no other session sees them off.
    await sql
      .begin(async (tx) => {
        await tx`ALTER TABLE event_outbox DISABLE TRIGGER event_outbox_disposition_guard`;
        await tx`ALTER TABLE event_outbox_disposition_audit DISABLE TRIGGER event_outbox_disposition_audit_append_only`;
        await tx`DELETE FROM event_outbox_disposition_audit
                 WHERE outbox_id IN (SELECT id FROM event_outbox WHERE topic LIKE ${PREFIX + "%"})`;
        await tx`DELETE FROM event_outbox WHERE topic LIKE ${PREFIX + "%"}`;
        await tx`ALTER TABLE event_outbox_disposition_audit ENABLE TRIGGER event_outbox_disposition_audit_append_only`;
        await tx`ALTER TABLE event_outbox ENABLE TRIGGER event_outbox_disposition_guard`;
      })
      .catch(() => undefined);
    await sql.end({ timeout: 2 });
  });

  test("the restore procedure refuses while nothing is suppressed (set differs), changing nothing", async () => {
    assert.match(await pgCode(restore(3, await md5Of(targets))), /P0001|target set differs/);
    for (const id of targets) assert.deepEqual(await rowOf(id), original[id]);
    for (const id of targets) assert.equal((await auditOf(id)).length, 0);
  });

  test("suppression writes one SUPPRESS audit row per event, in the suppressing transaction", async () => {
    assert.equal(await pgCode(suppress(3, await md5Of(targets))), "ok");
    const txids = new Set<string>();
    for (const id of targets) {
      const r = await rowOf(id);
      assert.equal(r.disposition, "SUPPRESSED");
      const a = await auditOf(id);
      assert.equal(a.length, 1, `one audit row for ${id}`);
      assert.equal(a[0]!.action, "SUPPRESS");
      assert.equal(a[0]!.old_disposition, null);
      assert.equal(a[0]!.new_disposition, "SUPPRESSED");
      assert.equal(a[0]!.old_published_at, null);
      assert.deepEqual(a[0]!.new_published_at, r.published_at);
      assert.equal(a[0]!.reason, r.disposition_reason);
      assert.equal(a[0]!.actor, SUPPRESS_ACTOR);
      assert.ok(String(a[0]!.db_user).length > 0);
      txids.add(String(a[0]!.txid));
    }
    assert.equal(txids.size, 1, "all audit rows come from the one suppressing transaction");
    assert.equal((await auditOf(outside)).length, 0, "row outside the set has no audit row");
    assert.equal((await rowOf(outside)).disposition, null);
  });

  test("a suppressed event cannot be restored without both restore settings, or with any other change", async () => {
    const id = targets[0]!;
    const snapshot = await rowOf(id);
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = NULL, disposition_reason = NULL, disposition_at = NULL,
      disposition_by = NULL, published_at = NULL WHERE id = ${id}`), "23001", "no settings");
    assert.equal(await pgCode(withRestoreSettings("r", null, (tx) => restoreRow(tx, id))), "23001", "no actor");
    assert.equal(await pgCode(withRestoreSettings(null, "a", (tx) => restoreRow(tx, id))), "23001", "no reason");
    assert.equal(await pgCode(withRestoreSettings("  ", "a", (tx) => restoreRow(tx, id))), "23001", "blank reason");
    assert.equal(await pgCode(withRestoreSettings("r", "a", (tx) => restoreRow(tx, id, tx`, payload = '{}'::jsonb`))), "23001", "payload changed");
    assert.equal(await pgCode(withRestoreSettings("r", "a", (tx) => restoreRow(tx, id, tx`, attempts = 0, last_error = NULL`))), "23001", "history changed");
    assert.equal(await pgCode(withRestoreSettings("r", "a", (tx) =>
      tx`UPDATE event_outbox SET disposition = NULL, disposition_reason = NULL, disposition_at = NULL, disposition_by = NULL WHERE id = ${id}`)),
    "23001", "published_at kept");
    assert.equal(await pgCode(withRestoreSettings("r", "a", (tx) =>
      tx`UPDATE event_outbox SET disposition = NULL, disposition_at = NULL, disposition_by = NULL, published_at = NULL WHERE id = ${id}`)),
    "23001", "reason kept");
    assert.equal(await pgCode(withRestoreSettings("r", "a", (tx) =>
      tx`UPDATE event_outbox SET disposition = 'DELIVERED' WHERE id = ${id}`)), "23001", "re-labelled");
    assert.equal(await pgCode(sql`DELETE FROM event_outbox WHERE id = ${id}`), "23001", "delete");
    assert.deepEqual(await rowOf(id), snapshot);
    assert.equal((await auditOf(id)).length, 1, "no audit row for refused changes");
  });

  test("the restore procedure aborts on a different set and changes nothing", async () => {
    const snapshot = await Promise.all(targets.map(rowOf));
    assert.match(await pgCode(restore(3, "0".repeat(32))), /P0001|target set differs/);
    assert.match(await pgCode(restore(2, await md5Of(targets.slice(0, 2)))), /P0001|target set differs/);
    assert.match(await pgCode(restore(4, await md5Of(targets.concat(outside)))), /P0001|target set differs/);
    assert.deepEqual(await Promise.all(targets.map(rowOf)), snapshot);
  });

  test("the restore procedure returns every event to exactly its pre-suppression state, audited", async () => {
    assert.equal(await pgCode(restore(3, await md5Of(targets))), "ok");
    const txids = new Set<string>();
    for (const id of targets) {
      const r = await rowOf(id);
      for (const k of COLS) assert.deepEqual(r[k], original[id]![k], `${k} back to its original value on ${id}`);
      const a = await auditOf(id);
      assert.deepEqual(a.map((x) => x.action), ["SUPPRESS", "RESTORE"]);
      const last = a[1]!;
      assert.equal(last.old_disposition, "SUPPRESSED");
      assert.equal(last.new_disposition, null);
      assert.ok(last.old_published_at instanceof Date);
      assert.equal(last.new_published_at, null);
      assert.match(String(last.reason), /reversal/);
      assert.equal(last.actor, RESTORE_ACTOR);
      txids.add(String(last.txid));
    }
    assert.equal(txids.size, 1, "one restoring transaction");
    const [g] = await sql`SELECT coalesce(current_setting('gm.outbox_restore_reason', true), '') AS r,
                                 coalesce(current_setting('gm.outbox_restore_actor', true), '') AS a`;
    assert.equal(g!.r, "", "restore reason does not outlive the transaction");
    assert.equal(g!.a, "", "restore actor does not outlive the transaction");
  });

  test("suppress and restore can repeat; the audit keeps every step", async () => {
    assert.equal(await pgCode(suppress(3, await md5Of(targets))), "ok");
    for (const id of targets) assert.deepEqual((await auditOf(id)).map((x) => x.action), ["SUPPRESS", "RESTORE", "SUPPRESS"]);
    // A suppressed row is again protected: no settings, no restore.
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = NULL, disposition_reason = NULL, disposition_at = NULL,
      disposition_by = NULL, published_at = NULL WHERE id = ${targets[1]!}`), "23001");
    assert.equal(await pgCode(restore(3, await md5Of(targets))), "ok");
    for (const id of targets) {
      assert.deepEqual((await auditOf(id)).map((x) => x.action), ["SUPPRESS", "RESTORE", "SUPPRESS", "RESTORE"]);
      const r = await rowOf(id);
      for (const k of COLS) assert.deepEqual(r[k], original[id]![k]);
    }
  });

  test("the audit table is append-only", async () => {
    const id = targets[0]!;
    const before_ = await auditOf(id);
    assert.equal(await pgCode(sql`UPDATE event_outbox_disposition_audit SET reason = 'edited' WHERE outbox_id = ${id}`), "23001");
    assert.equal(await pgCode(sql`DELETE FROM event_outbox_disposition_audit WHERE outbox_id = ${id}`), "23001");
    const truncated = await pgCode(
      sql.begin(async (tx) => {
        await tx`TRUNCATE event_outbox_disposition_audit`;
        throw Object.assign(new Error("rollback: truncate was allowed"), { code: "TRUNCATE_ALLOWED" });
      }),
    );
    assert.equal(truncated, "23001", "truncate refused");
    assert.deepEqual(await auditOf(id), before_);
  });

  test("clients (anon, authenticated) have no access to the audit table; RLS is on", async () => {
    const [t] = await sql`SELECT relrowsecurity AS rls FROM pg_class WHERE oid = 'public.event_outbox_disposition_audit'::regclass`;
    assert.equal(t!.rls, true);
    const roles = (await sql`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`).map((r) => String(r.rolname));
    for (const role of roles) {
      for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
        const [p] = await sql`SELECT has_table_privilege(${role}, 'public.event_outbox_disposition_audit', ${priv}) AS ok`;
        assert.equal(p!.ok, false, `${role} ${priv}`);
      }
    }
  });

  test("the financial-rule worker does not deliver restored events older than its age cutoff", async () => {
    const delivered: number[] = [];
    const fresh = await add({ rule: 9, createdAt: new Date().toISOString() });
    const opts = {
      batchSize: 50,
      maxAgeMs: 24 * 3_600_000, // the worker default (FIN_RULE_MAX_EVENT_AGE_HOURS=24)
      maxAttempts: 10,
      topicPrefix: PREFIX,
      budgetMs: 30_000,
      statementTimeoutMs: 10_000,
      lockTimeoutMs: 5_000,
    } satisfies OutboxOptions;
    await processOutboxBatch(sql, async (row) => {
      delivered.push(Number(row.id));
      return true;
    }, opts);
    assert.deepEqual(delivered, [fresh], "only the fresh event; the restored months-old events are not sent");
  });

  test("the 0677 rollback refuses while audit rows exist", async () => {
    assert.match(await pgCode(sql.unsafe(ROLLBACK_0677).simple()), /P0001|refusing to roll back 0677/);
    const [c] = await sql`SELECT to_regclass('public.event_outbox_disposition_audit') AS t,
      EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'event_outbox_disposition_audit' AND NOT tgisinternal) AS trg`;
    assert.ok(c!.t, "audit table still there");
    assert.equal(c!.trg, true, "audit trigger still there");
  });
});
