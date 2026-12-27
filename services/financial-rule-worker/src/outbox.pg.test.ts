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
  test("defaults: 25 per batch, 24 h age cutoff, 10 attempts, 20 s budget; values are clamped", () => {
    const timeouts = { statementTimeoutMs: 10_000, lockTimeoutMs: 5_000 };
    assert.deepEqual(outboxOptionsFromEnv({}), { batchSize: 25, maxAgeMs: 24 * HOUR, maxAttempts: 10, budgetMs: 20_000, ...timeouts });
    const o = outboxOptionsFromEnv({ FIN_RULE_BATCH_SIZE: "0", FIN_RULE_MAX_EVENT_AGE_HOURS: "99999", FIN_RULE_MAX_ATTEMPTS: "x", FIN_RULE_BATCH_BUDGET_MS: "5" });
    assert.deepEqual(o, { batchSize: 1, maxAgeMs: 24 * 30 * HOUR, maxAttempts: 10, budgetMs: 1_000, ...timeouts });
  });
});

describe("financial_rule outbox delivery on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  const opts = {
    batchSize: 2,
    maxAgeMs: 24 * HOUR,
    maxAttempts: 3,
    topicPrefix: PREFIX,
    budgetMs: 60_000,
    statementTimeoutMs: 10_000,
    lockTimeoutMs: 5_000,
  };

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
    assert.deepEqual(r1, { processed: 1, failed: 0, deferred: 0 });
    assert.ok((await row(fresh)).published_at, "published");
    assert.deepEqual(await row(stale), before, "stale row untouched");

    const r2 = await processOutboxBatch(sql, deliver, opts);
    assert.deepEqual(r2, { processed: 0, failed: 0, deferred: 0 }, "nothing sent twice");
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
    assert.deepEqual(r, { processed: 1, failed: 0, deferred: 0 });
    assert.ok((await row(good)).published_at, "newer event delivered once the failing rows are capped");
    assert.equal((await row(bad1)).published_at, null);
    await sql`DELETE FROM event_outbox WHERE id IN ${sql([bad1, bad2, good])}`;
  });

  test("a batch stops starting deliveries once its time budget is spent; the rest wait for the next batch", async () => {
    const a = await add("budget-a", 3 * 60_000);
    const b = await add("budget-b", 2 * 60_000);
    const sent: number[] = [];
    const slow = async (r: OutboxRow) => {
      sent.push(Number(r.id));
      await new Promise((res) => setTimeout(res, 1_200));
      return true;
    };
    const r1 = await processOutboxBatch(sql, slow, { ...opts, budgetMs: 1_000 });
    assert.deepEqual(r1, { processed: 1, failed: 0, deferred: 1 });
    assert.deepEqual(sent, [a]);
    assert.equal((await row(b)).published_at, null, "deferred row untouched");
    assert.equal((await row(b)).attempts, 0, "a deferred row is not counted as a failure");
    const r2 = await processOutboxBatch(sql, slow, { ...opts, budgetMs: 1_000 });
    assert.deepEqual(r2, { processed: 1, failed: 0, deferred: 0 });
    assert.deepEqual(sent, [a, b]);
    await sql`DELETE FROM event_outbox WHERE id IN ${sql([a, b])}`;
  });

  test("the batch SELECT runs under transaction-local statement and lock timeouts", async () => {
    // A lock_timeout of 100 ms on a table held in ACCESS EXCLUSIVE by another
    // session: the batch fails fast with 55P03 instead of waiting.
    const holder = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      const tx = holder.begin(async (t) => {
        await t`SELECT set_config('lock_timeout', '3000', true)`;
        await t`LOCK TABLE event_outbox IN ACCESS EXCLUSIVE MODE`;
        locked();
        await held;
      });
      await isLocked;
      const started = Date.now();
      let code = "";
      try {
        await processOutboxBatch(sql, async () => true, { ...opts, lockTimeoutMs: 100, statementTimeoutMs: 2_000 });
      } catch (e) {
        code = String((e as { code?: string }).code ?? "");
      }
      release();
      await tx;
      assert.equal(code, "55P03", "lock_timeout applied to the batch");
      assert.ok(Date.now() - started < 1_500, `failed fast (${Date.now() - started} ms)`);
      const [s] = await sql`SELECT current_setting('lock_timeout') AS lt`;
      assert.notEqual(s!.lt, "100ms", "the setting did not leak out of the batch transaction");
    } finally {
      await holder.end({ timeout: 2 });
    }
  });

  test("other topics are never picked", async () => {
    const [other] = await sql`INSERT INTO event_outbox (topic, payload) VALUES (${`order.${RUN}`}, ${sql.json({})}) RETURNING id`;
    let called = false;
    await processOutboxBatch(sql, async () => ((called = true), true), opts);
    assert.equal(called, false);
    await sql`DELETE FROM event_outbox WHERE id = ${other!.id}`;
  });
});
