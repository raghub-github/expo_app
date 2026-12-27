/**
 * Outbox disposition (migration 0664) and the suppression procedure
 * (scripts/ops/outbox-suppress-legacy-cancel-notices.sql) on REAL PostgreSQL.
 *
 * Synthetic rows only, under a topic unique to this run. The procedure is run
 * as written, with its topic and expected set swapped for this run's synthetic
 * ones (the two marked constants and the topic literal); every check in it is
 * the production one.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/outbox/outbox-disposition.pg.test.ts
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
const PROCEDURE = readFileSync(join(backendRoot, "scripts", "ops", "outbox-suppress-legacy-cancel-notices.sql"), "utf8");
const ROLLBACK_0664 = readFileSync(join(backendRoot, "drizzle", "0664_event_outbox_disposition_rollback.sql"), "utf8");

const RUN = `od${Date.now().toString(36)}`;
const PREFIX = `financial_rule.${RUN}.`;
const TOPIC = `${PREFIX}executed`;
const DAY = 86_400_000;

function procedureFor(expectedCount: number, expectedMd5: string): string {
  const swap = (s: string, from: RegExp, to: string, times: number) => {
    const n = (s.match(from) ?? []).length;
    assert.equal(n, times, `procedure text changed: ${from} found ${n} times`);
    return s.replace(from, to);
  };
  let s = PROCEDURE;
  s = swap(s, /expected_count CONSTANT int := \d+;/g, `expected_count CONSTANT int := ${expectedCount};`, 1);
  s = swap(s, /expected_ids_md5 CONSTANT text := '[0-9a-f]{32}';/g, `expected_ids_md5 CONSTANT text := '${expectedMd5}';`, 1);
  s = swap(s, /topic = 'financial_rule\.executed'/g, `topic = '${TOPIC}'`, 4);
  return s;
}

describe("outbox disposition and suppression on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  const ids = { targets: [] as number[], otherRule: 0, afterCutoff: 0, delivered: 0 };

  const add = async (o: { rule: number; createdAt: string; publishedAt?: string | null; attempts?: number; lastError?: string | null }) => {
    const [r] = await sql`INSERT INTO event_outbox (topic, payload, created_at, published_at, attempts, last_error)
      VALUES (${TOPIC}, ${sql.json({ rule_id: o.rule, execution_log_id: Math.floor(Math.random() * 1e9), result: { ok: true } })},
        ${o.createdAt}::timestamptz, ${o.publishedAt ?? null}::timestamptz, ${o.attempts ?? 0}, ${o.lastError ?? null})
      RETURNING id`;
    return Number(r!.id);
  };
  const rowOf = async (id: number) =>
    (await sql`SELECT id, topic, payload, created_at, published_at, attempts, last_error,
                      disposition, disposition_reason, disposition_at, disposition_by
               FROM event_outbox WHERE id = ${id}`)[0]!;
  const md5Of = async (list: number[]) =>
    (await sql`SELECT md5(string_agg(x::text, ',' ORDER BY x)) AS h FROM unnest(${list}::bigint[]) AS x`)[0]!.h as string;
  const runProcedure = (count: number, md5: string) => sql.unsafe(procedureFor(count, md5)).simple();
  const pgCode = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (e) {
      return String((e as { code?: string }).code ?? (e as Error).message);
    }
  };

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'event_outbox' AND column_name = 'disposition') AS d`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(m?.d, "apply backend/drizzle/0664_event_outbox_disposition.sql to the local database first");

    ids.targets.push(await add({ rule: 3, createdAt: "2026-08-01T05:08:34Z" }));
    ids.targets.push(await add({ rule: 3, createdAt: "2026-10-15T09:00:00Z", attempts: 1, lastError: "financial-rule-worker process failed" }));
    ids.targets.push(await add({ rule: 3, createdAt: "2026-12-12T11:14:51Z" }));
    ids.otherRule = await add({ rule: 4, createdAt: "2026-11-01T00:00:00Z" });
    ids.afterCutoff = await add({ rule: 3, createdAt: "2026-12-13T00:00:01Z" });
    ids.delivered = await add({ rule: 3, createdAt: "2026-09-01T00:00:00Z", publishedAt: "2026-09-01T00:00:05Z" });
  });

  after(async () => {
    if (!sql) return;
    // Suppressed rows are undeletable by design; the cleanup turns the guard off
    // inside one transaction, so no other session ever sees it off.
    await sql
      .begin(async (tx) => {
        await tx`ALTER TABLE event_outbox DISABLE TRIGGER event_outbox_disposition_guard`;
        await tx`DELETE FROM event_outbox WHERE topic LIKE ${PREFIX + "%"}`;
        await tx`ALTER TABLE event_outbox ENABLE TRIGGER event_outbox_disposition_guard`;
      })
      .catch(() => undefined);
    await sql.end({ timeout: 2 });
  });

  test("a target set that differs by count or ids aborts and changes nothing", async () => {
    const snapshot = await Promise.all(ids.targets.map(rowOf));
    const rightMd5 = await md5Of(ids.targets);
    assert.match(await pgCode(runProcedure(3, "0".repeat(32))), /P0001|target set differs/);
    assert.match(await pgCode(runProcedure(4, rightMd5)), /P0001|target set differs/);
    assert.match(await pgCode(runProcedure(3, await md5Of(ids.targets.slice(0, 2).concat(ids.afterCutoff)))), /P0001|target set differs/);
    assert.deepEqual(await Promise.all(ids.targets.map(rowOf)), snapshot, "nothing changed");
  });

  test("the exact set is suppressed with reason, time and actor; the original event and its history are kept", async () => {
    const beforeRows = await Promise.all(ids.targets.map(rowOf));
    const others = await Promise.all([ids.otherRule, ids.afterCutoff, ids.delivered].map(rowOf));
    assert.equal(await pgCode(runProcedure(3, await md5Of(ids.targets))), "ok");
    for (const [i, id] of ids.targets.entries()) {
      const r = await rowOf(id);
      const b = beforeRows[i]!;
      assert.equal(r.disposition, "SUPPRESSED");
      assert.ok(r.published_at instanceof Date && r.disposition_at instanceof Date);
      assert.match(String(r.disposition_reason), /LEGACY_CANCEL_BEFORE_ACCEPT/);
      assert.match(String(r.disposition_by), /owner-approved/);
      for (const k of ["topic", "payload", "created_at", "attempts", "last_error"] as const) {
        assert.deepEqual(r[k], b[k], `${k} kept on ${id}`);
      }
    }
    assert.deepEqual(await Promise.all([ids.otherRule, ids.afterCutoff, ids.delivered].map(rowOf)), others, "rows outside the set untouched");
  });

  test("running the procedure again changes nothing (the set no longer matches)", async () => {
    const snapshot = await Promise.all(ids.targets.map(rowOf));
    assert.match(await pgCode(runProcedure(3, await md5Of(ids.targets))), /P0001|target set differs/);
    assert.deepEqual(await Promise.all(ids.targets.map(rowOf)), snapshot);
  });

  test("the financial-rule worker never delivers a suppressed event", async () => {
    const delivered: number[] = [];
    const opts = {
      batchSize: 50,
      maxAgeMs: 400 * DAY,
      maxAttempts: 10,
      topicPrefix: PREFIX,
      budgetMs: 30_000,
      statementTimeoutMs: 10_000,
      lockTimeoutMs: 5_000,
    } satisfies OutboxOptions;
    for (let i = 0; i < 3; i++) {
      await processOutboxBatch(sql, async (row) => {
        delivered.push(Number(row.id));
        return true;
      }, opts);
    }
    assert.deepEqual(delivered.sort((a, b) => a - b), [ids.otherRule, ids.afterCutoff].sort((a, b) => a - b));
    for (const id of ids.targets) assert.ok(!delivered.includes(id), `suppressed ${id} not delivered`);
  });

  test("a suppressed event cannot be re-queued, edited or deleted", async () => {
    const id = ids.targets[0]!;
    const snapshot = await rowOf(id);
    assert.equal(await pgCode(sql`UPDATE event_outbox SET published_at = NULL WHERE id = ${id}`), "23001");
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = NULL, published_at = NULL WHERE id = ${id}`), "23001");
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = 'DELIVERED' WHERE id = ${id}`), "23001");
    assert.equal(await pgCode(sql`UPDATE event_outbox SET payload = '{}'::jsonb WHERE id = ${id}`), "23001");
    assert.equal(await pgCode(sql`DELETE FROM event_outbox WHERE id = ${id}`), "23001");
    assert.deepEqual(await rowOf(id), snapshot);
  });

  test("suppressing needs an undelivered event, an unchanged event, a reason and an actor", async () => {
    const suppress = (id: number, extra = sql``) => sql`
      UPDATE event_outbox SET disposition = 'SUPPRESSED', disposition_reason = 'test', disposition_by = 'test',
        disposition_at = now(), published_at = now() ${extra}
      WHERE id = ${id}`;
    // A fresh undelivered event (the worker test above delivered the others).
    const waiting = await add({ rule: 6, createdAt: new Date().toISOString(), attempts: 2, lastError: "earlier failure" });
    assert.equal(await pgCode(suppress(ids.delivered)), "23001", "already delivered");
    assert.equal(await pgCode(suppress(waiting, sql`, payload = '{"rule_id":6}'::jsonb`)), "23001", "payload changed");
    assert.equal(await pgCode(suppress(waiting, sql`, attempts = 0, last_error = NULL`)), "23001", "history changed");
    assert.equal(
      await pgCode(sql`UPDATE event_outbox SET disposition = 'SUPPRESSED', disposition_at = now(), published_at = now(), disposition_by = 'test' WHERE id = ${waiting}`),
      "23514",
      "no reason",
    );
    assert.equal(
      await pgCode(sql`UPDATE event_outbox SET disposition = 'SUPPRESSED', disposition_reason = 'r', disposition_at = now(), published_at = now() WHERE id = ${waiting}`),
      "23514",
      "no actor",
    );
    assert.equal(
      await pgCode(sql`UPDATE event_outbox SET disposition = 'SUPPRESSED', disposition_reason = 'r', disposition_by = 'test', disposition_at = now() WHERE id = ${waiting}`),
      "23514",
      "published_at must be set so every worker version skips it",
    );
    const w = await rowOf(waiting);
    assert.equal(w.disposition, null);
    assert.equal(w.published_at, null);
    assert.equal(await pgCode(suppress(waiting)), "ok", "a complete suppression of an undelivered event is accepted");
  });

  test("delivery is unaffected: a delivered event may be marked DELIVERED, an undelivered one may not", async () => {
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = 'DELIVERED' WHERE id = ${ids.delivered}`), "ok");
    // afterCutoff was delivered by the worker test above.
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = 'DELIVERED' WHERE id = ${ids.afterCutoff}`), "ok");
    assert.equal((await rowOf(ids.afterCutoff)).disposition, "DELIVERED");
    const waiting = await add({ rule: 5, createdAt: new Date().toISOString() });
    assert.equal(await pgCode(sql`UPDATE event_outbox SET disposition = 'DELIVERED' WHERE id = ${waiting}`), "23514");
  });

  test("the 0664 rollback refuses while suppressed events exist", async () => {
    assert.match(await pgCode(sql.unsafe(ROLLBACK_0664).simple()), /P0001|refusing to roll back 0664/);
    const [c] = await sql`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'event_outbox' AND column_name LIKE 'disposition%'`;
    assert.equal(c!.n, 4, "columns still there");
  });
});
