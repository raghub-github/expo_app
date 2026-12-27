/**
 * financial_rule.* event handling is exactly-once per outbox row (U-28), on
 * REAL PostgreSQL (local database only; synthetic rows; pushes go to a fake).
 *
 * Auto-tickets (financial_rule.ticket_required) write the enterprise ticket schema
 * (tickets.ticket_number, ticket_participants, ticket_messages). Production's
 * `tickets` is a different, older table without those columns (U-34), so:
 *   - on a database with the enterprise schema, the ticket tests prove one ticket per row;
 *   - on the production schema (CI), a ticket event fails before any side effect and
 *     leaves its row unmarked, and the exactly-once ticket tests are skipped.
 * The exactly-once mechanism itself (row lock + mark in one transaction) is proven
 * on both through the approval-notice (push) path.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/financial-rules/process-event.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { processFinancialRuleEvent, type ProcessEventDeps } from "./process-event.js";
import { processOutboxBatch, type OutboxRow } from "../../../../services/financial-rule-worker/src/outbox.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

// A rule id no real rule has: the ticket subject carries it, so this run's tickets are findable.
const RULE_ID = 900_000_000 + Math.floor(Math.random() * 90_000_000);
const SUBJECT = `Financial rule review: ${RULE_ID}`;
const TICKET = "financial_rule.ticket_required";
const EXECUTED = "financial_rule.executed";

describe("financial_rule event handling on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  // drizzle(client) replaces the client's json/jsonb serializers with pass-through ones, so the
  // handler gets its own client (as getDb() has in production) and setup keeps a raw one.
  let dbClient: postgres.Sql;
  let deps: ProcessEventDeps;
  /** true when `tickets` is the enterprise ticket table the handler writes (not production's, U-34). */
  let enterpriseTickets = false;
  const NO_ENTERPRISE_TICKETS = "U-34: this database's tickets table is production's, not the enterprise ticket schema";
  const sends: unknown[] = [];
  const ids: number[] = [];

  const add = async (topic: string, payload: Record<string, unknown>) => {
    const [r] = await sql`INSERT INTO event_outbox (topic, payload) VALUES (${topic}, ${sql.json(payload as postgres.JSONValue)}) RETURNING id`;
    const id = Number(r!.id);
    ids.push(id);
    return id;
  };
  const ticketPayload = () => ({ rule_id: RULE_ID, execution_log_id: Math.floor(Math.random() * 1e9) + 1 });
  const approvalPayload = () => ({
    rule_id: RULE_ID,
    execution_log_id: Math.floor(Math.random() * 1e9) + 1,
    order_id: 1,
    result: { execution_status: "APPROVAL_REQUIRED", amounts: { refund: 12.5 } },
  });
  const tickets = async () =>
    Number((await sql`SELECT count(*)::int AS n FROM tickets WHERE subject = ${SUBJECT}`)[0]!.n);
  const publishedAt = async (id: number) => (await sql`SELECT published_at FROM event_outbox WHERE id = ${id}`)[0]!.published_at;

  before(async () => {
    sql = postgres(URL_, { max: 8, prepare: false, onnotice: () => undefined });
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    const [e] = await sql`SELECT
        EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'ticket_number')
        AND to_regclass('public.ticket_participants') IS NOT NULL
        AND to_regclass('public.ticket_messages') IS NOT NULL AS ok`;
    enterpriseTickets = Boolean(e?.ok);
    dbClient = postgres(URL_, { max: 8, prepare: false, onnotice: () => undefined });
    deps = {
      db: drizzle(dbClient),
      send: async (intent) => {
        sends.push(intent);
        return { queued: 1 };
      },
      tokensForRoles: async () => ["synthetic-admin-token"],
      customerTokensForOrder: async () => ["synthetic-customer-token"],
    };
  });

  after(async () => {
    if (!sql) return;
    await sql`DELETE FROM ticket_messages WHERE ticket_id IN (SELECT id FROM tickets WHERE subject = ${SUBJECT})`.catch(() => undefined);
    await sql`DELETE FROM ticket_participants WHERE ticket_id IN (SELECT id FROM tickets WHERE subject = ${SUBJECT})`.catch(() => undefined);
    await sql`DELETE FROM tickets WHERE subject = ${SUBJECT}`.catch(() => undefined);
    if (ids.length > 0) {
      // Suppressed rows are undeletable by design; the guard is off only inside this transaction.
      await sql
        .begin(async (tx) => {
          await tx`ALTER TABLE event_outbox DISABLE TRIGGER event_outbox_disposition_guard`;
          await tx`DELETE FROM event_outbox WHERE id IN ${tx(ids)}`;
          await tx`ALTER TABLE event_outbox ENABLE TRIGGER event_outbox_disposition_guard`;
        })
        .catch(() => undefined);
    }
    await dbClient?.end({ timeout: 2 });
    await sql.end({ timeout: 2 });
  });

  test("a repeated delivery creates one ticket; repeats are answered 'duplicate'", async (t) => {
    if (!enterpriseTickets) return t.skip(NO_ENTERPRISE_TICKETS);
    const before = await tickets();
    const payload = ticketPayload();
    const id = await add(TICKET, payload);
    const r1 = await processFinancialRuleEvent(deps, { topic: TICKET, payload, outboxId: id });
    const r2 = await processFinancialRuleEvent(deps, { topic: TICKET, payload, outboxId: id });
    const r3 = await processFinancialRuleEvent(deps, { topic: TICKET, payload, outboxId: id });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.handled, "ticket_created");
    assert.equal(r2.body.handled, "duplicate");
    assert.equal(r3.body.handled, "duplicate");
    assert.equal((await tickets()) - before, 1);
    assert.ok(await publishedAt(id), "marked in the same transaction");
  });

  test("concurrent deliveries of one row: one ticket, the others wait and see the first one's commit", async (t) => {
    if (!enterpriseTickets) return t.skip(NO_ENTERPRISE_TICKETS);
    const before = await tickets();
    const payload = ticketPayload();
    const id = await add(TICKET, payload);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => processFinancialRuleEvent(deps, { topic: TICKET, payload, outboxId: id })),
    );
    const handled = results.map((r) => r.body.handled).sort();
    assert.deepEqual(handled, ["duplicate", "duplicate", "duplicate", "duplicate", "duplicate", "ticket_created"]);
    assert.equal((await tickets()) - before, 1);
  });

  test("concurrent deliveries of an approval notice: one push", async () => {
    sends.length = 0;
    const payload = approvalPayload();
    const id = await add(EXECUTED, payload);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => processFinancialRuleEvent(deps, { topic: EXECUTED, payload, outboxId: id })),
    );
    assert.equal(results.filter((r) => r.body.handled === "executed").length, 1);
    assert.equal(sends.length, 1);
  });

  test("a failure inside the handler rolls back: nothing marked, no ticket, and the retry acts once", async () => {
    const before = await tickets();
    const payload = approvalPayload();
    const id = await add(EXECUTED, payload);
    const failing: ProcessEventDeps = { ...deps, send: async () => Promise.reject(new Error("synthetic push outage")) };
    await assert.rejects(processFinancialRuleEvent(failing, { topic: EXECUTED, payload, outboxId: id }), /synthetic push outage/);
    assert.equal(await publishedAt(id), null, "not marked: the worker retries");
    sends.length = 0;
    const r = await processFinancialRuleEvent(deps, { topic: EXECUTED, payload, outboxId: id });
    assert.equal(r.body.handled, "executed");
    assert.equal(sends.length, 1);
    assert.equal(await tickets(), before);
  });

  test("on production's ticket schema (U-34) a ticket event fails before any side effect and stays unmarked", async (t) => {
    if (enterpriseTickets) return t.skip("enterprise ticket schema present: the ticket tests above cover this database");
    const [log] = await sql`SELECT to_regclass('public.gm_rule_execution_log') IS NOT NULL AS ok`;
    assert.ok(log?.ok, "gm_rule_execution_log must exist (CI applies migration 0246 as a baseline migration)");
    const before = await tickets();
    const payload = ticketPayload();
    const id = await add(TICKET, payload);
    await assert.rejects(
      processFinancialRuleEvent(deps, { topic: TICKET, payload, outboxId: id }),
      (err: unknown) => {
        const cause = (err as { cause?: { code?: string } }).cause;
        // 42703 undefined_column: tickets has no ticket_number / service_type / … in production.
        assert.equal(cause?.code ?? (err as { code?: string }).code, "42703");
        return true;
      },
    );
    assert.equal(await publishedAt(id), null, "not marked: nothing was done, the worker would retry");
    assert.equal(await tickets(), before, "no ticket");
  });

  test("a ticket event without an execution id is refused (400) and leaves the row unmarked", async () => {
    const before = await tickets();
    const payload = { rule_id: RULE_ID, execution_log_id: 0 };
    const id = await add(TICKET, payload);
    const r = await processFinancialRuleEvent(deps, { topic: TICKET, payload, outboxId: id });
    assert.equal(r.status, 400, "missing execution id");
    assert.equal(await publishedAt(id), null);
    assert.equal(await tickets(), before);
  });

  test("unknown outbox id → 404, topic mismatch → 409, suppressed row → duplicate with no side effect", async () => {
    const missing = await processFinancialRuleEvent(deps, { topic: TICKET, payload: ticketPayload(), outboxId: 2_000_000_000 });
    assert.equal(missing.status, 404);

    const payload = ticketPayload();
    const id = await add(TICKET, payload);
    const mismatch = await processFinancialRuleEvent(deps, { topic: EXECUTED, payload, outboxId: id });
    assert.equal(mismatch.status, 409);
    assert.equal(await publishedAt(id), null);

    const before = await tickets();
    const sPayload = ticketPayload();
    const sid = await add(TICKET, sPayload);
    await sql`UPDATE event_outbox SET disposition = 'SUPPRESSED', published_at = now(), disposition_at = now(),
                 disposition_reason = 'synthetic test', disposition_by = 'process-event.pg.test'
              WHERE id = ${sid}`;
    const r = await processFinancialRuleEvent(deps, { topic: TICKET, payload: sPayload, outboxId: sid });
    assert.equal(r.body.handled, "duplicate");
    assert.equal(await tickets(), before, "a suppressed notice is never acted on");
    const [row] = await sql`SELECT disposition FROM event_outbox WHERE id = ${sid}`;
    assert.equal(row!.disposition, "SUPPRESSED", "and never re-marked as delivered");
  });

  test("worker + backend: a lost response makes the worker deliver again; the backend acts once", async () => {
    sends.length = 0;
    const prefix = EXECUTED; // processOutboxBatch filters by prefix; this run's row is told apart by id
    const payload = approvalPayload();
    const id = await add(EXECUTED, payload);
    let calls = 0;
    // The backend handles the event, but the worker never hears back (response lost):
    // it records a failure and retries on its next batch.
    const lostResponse = async (row: OutboxRow) => {
      if (Number(row.id) !== id) return false;
      calls++;
      await processFinancialRuleEvent(deps, { topic: row.topic, payload: row.payload, outboxId: Number(row.id) });
      return calls > 1;
    };
    // maxAgeMs keeps the batch to rows this run just inserted (other rows would get a failed attempt).
    const opts = { batchSize: 500, maxAgeMs: 120_000, maxAttempts: 1_000, topicPrefix: prefix, budgetMs: 30_000, statementTimeoutMs: 10_000, lockTimeoutMs: 5_000 };
    await processOutboxBatch(sql, lostResponse, opts);
    // The backend already marked the row; the worker's next batch no longer sees it.
    await processOutboxBatch(sql, lostResponse, opts);
    assert.equal(calls, 1, "a row the backend marked is not picked again");
    assert.equal(sends.length, 1, "one push");
    // Same row delivered again directly (a second worker that read it before the mark): duplicate.
    const again = await processFinancialRuleEvent(deps, { topic: EXECUTED, payload, outboxId: id });
    assert.equal(again.body.handled, "duplicate");
    assert.equal(sends.length, 1, "still one push");
  });

  test("without outboxId (an older worker) the event is handled as before, with no duplicate protection", async () => {
    sends.length = 0;
    const payload = approvalPayload();
    await processFinancialRuleEvent(deps, { topic: EXECUTED, payload });
    await processFinancialRuleEvent(deps, { topic: EXECUTED, payload });
    assert.equal(sends.length, 2);
  });
});
