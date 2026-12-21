/**
 * financial_rule outbox delivery on REAL PostgreSQL (the production table
 * shape from the local schema copy). Runs only against DB_INTEGRATION_URL — a
 * local database with `gm_local_dev_marker` — and only touches synthetic rows
 * under its own topic prefix. Skipped otherwise.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… node --import tsx --test src/outbox.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { outboxOptionsFromEnv, processOutboxBatch, type OutboxRow } from "./outbox.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `fr${Date.now().toString(36)}`;
const PREFIX = `financial_rule.${RUN}.`;
const HOUR = 3_600_000;

describe("outbox options", () => {
  test("defaults: 25 per batch, 24 h age cutoff, 10 attempts; values are clamped", () => {
    assert.deepEqual(outboxOptionsFromEnv({}), { batchSize: 25, maxAgeMs: 24 * HOUR, maxAttempts: 10 });
    const o = outboxOptionsFromEnv({ FIN_RULE_BATCH_SIZE: "0", FIN_RULE_MAX_EVENT_AGE_HOURS: "99999", FIN_RULE_MAX_ATTEMPTS: "x" });
    assert.deepEqual(o, { batchSize: 1, maxAgeMs: 24 * 30 * HOUR, maxAttempts: 10 });
  });
});

describe("financial_rule outbox delivery on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  const opts = { batchSize: 2, maxAgeMs: 24 * HOUR, maxAttempts: 3, topicPrefix: PREFIX };

  const add = async (name: string, ageMs = 0) => {
    const [r] = await sql`INSERT INTO event_outbox (topic, payload, created_at)
      VALUES (${PREFIX + name}, ${sql.json({ synthetic: true })}, now() - make_interval(secs => ${ageMs / 1000}))
      RETURNING id`;
    return Number(r!.id);
  };
  const row = async (id: number) =>
    (await sql`SELECT published_at, attempts, last_error FROM event_outbox WHERE id = ${id}`)[0]!;

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    const m = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m[0]?.m, "refusing: not the local development database (marker table missing)");
  });

  after(async () => {
    if (!sql) return;
    await sql`DELETE FROM event_outbox WHERE topic LIKE ${PREFIX + "%"}`.catch(() => undefined);
    await sql`DELETE FROM event_outbox WHERE topic = ${`order.${RUN}`}`.catch(() => undefined);
    await sql.end({ timeout: 2 });
  });

  test("fresh events are delivered once; events past the age cutoff are neither sent nor modified", async () => {
    const fresh = await add("fresh", 5 * 60_000);
    const stale = await add("stale", 30 * 24 * HOUR);
    const before = await row(stale);
    const sent: number[] = [];
    const deliver = async (r: OutboxRow) => {
      sent.push(Number(r.id));
      return true;
    };
    const r1 = await processOutboxBatch(sql, deliver, opts);
    assert.deepEqual(sent, [fresh]);
    assert.deepEqual(r1, { processed: 1, failed: 0 });
    assert.ok((await row(fresh)).published_at, "published");
    assert.deepEqual(await row(stale), before, "stale row untouched");

    const r2 = await processOutboxBatch(sql, deliver, opts);
    assert.deepEqual(r2, { processed: 0, failed: 0 }, "nothing sent twice");
    await sql`DELETE FROM event_outbox WHERE id IN ${sql([fresh, stale])}`;
  });

  test("failing rows stop after the retry cap and do not starve newer events", async () => {
    const bad1 = await add("bad1", 3 * 60_000);
    const bad2 = await add("bad2", 2 * 60_000);
    const good = await add("good", 60_000);
    const sent: number[] = [];
    const deliver = async (r: OutboxRow) => {
      sent.push(Number(r.id));
      if (Number(r.id) === good) return true;
      if (Number(r.id) === bad2) throw new Error("backend down");
      return false;
    };
    // batchSize 2: the two oldest (failing) rows fill each batch until they reach the cap (3).
    for (let i = 0; i < 3; i++) await processOutboxBatch(sql, deliver, opts);
    assert.equal(sent.includes(good), false, "starved while the failing rows are below the cap");
    assert.equal((await row(bad1)).attempts, 3);
    assert.equal((await row(bad2)).attempts, 3, "a thrown delivery counts as a failure");

    const r = await processOutboxBatch(sql, deliver, opts);
    assert.deepEqual(r, { processed: 1, failed: 0 });
    assert.ok((await row(good)).published_at, "newer event delivered once the failing rows are capped");
    assert.equal((await row(bad1)).published_at, null);
    await sql`DELETE FROM event_outbox WHERE id IN ${sql([bad1, bad2, good])}`;
  });

  test("other topics are never picked", async () => {
    const [other] = await sql`INSERT INTO event_outbox (topic, payload) VALUES (${`order.${RUN}`}, ${sql.json({})}) RETURNING id`;
    let called = false;
    await processOutboxBatch(sql, async () => ((called = true), true), opts);
    assert.equal(called, false);
    await sql`DELETE FROM event_outbox WHERE id = ${other!.id}`;
  });
});
