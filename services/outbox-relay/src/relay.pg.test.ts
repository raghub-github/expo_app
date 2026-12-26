/**
 * outbox-relay batch on REAL PostgreSQL (local database only, synthetic rows
 * under this run's own topic prefix, a fake bus).
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… node --import tsx --test src/relay.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { relayBatch, type Bus, type RelayOptions } from "./relay.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `relay${Date.now().toString(36)}`;
const PREFIX = `test.${RUN}.`;

describe("outbox relay batch on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  const opts = (extra: Partial<RelayOptions> = {}): RelayOptions => ({
    batchSize: 50,
    statementTimeoutMs: 5_000,
    lockTimeoutMs: 2_000,
    idleInTransactionTimeoutMs: 30_000,
    validate: (_t, p) => p,
    onlyPrefix: PREFIX,
    ...extra,
  });
  const bus = (publish: Bus["publish"]): Bus => ({ name: "fake", publish, close: async () => undefined });
  const add = async (name: string) => {
    const [r] = await sql`INSERT INTO event_outbox (topic, payload) VALUES (${PREFIX + name}, ${sql.json({ synthetic: true, name })}) RETURNING id`;
    return Number(r!.id);
  };

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, fetch_types: false, onnotice: () => undefined });
    const [m] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
  });

  after(async () => {
    if (!sql) return;
    await sql`DELETE FROM event_outbox WHERE topic LIKE ${PREFIX + "%"}`.catch(() => undefined);
    await sql.end({ timeout: 2 });
  });

  test("two relays at once never publish the same row: the row locks hold until the batch commits", { timeout: 120_000 }, async () => {
    const ids = [await add("a"), await add("b"), await add("c")];
    const published: Array<{ relay: string; id: unknown }> = [];
    let releaseA!: () => void;
    const aHolding = new Promise<void>((r) => (releaseA = r));
    let aStarted!: () => void;
    const aIsPublishing = new Promise<void>((r) => (aStarted = r));
    const relayA = relayBatch(
      sql,
      bus(async (_topic, payload) => {
        published.push({ relay: "A", id: payload });
        aStarted();
        await aHolding; // A holds its row locks while "publishing"
      }),
      opts(),
    );
    await aIsPublishing;
    const b = await relayBatch(sql, bus(async (_t, payload) => void published.push({ relay: "B", id: payload })), opts());
    assert.equal(b.published, 0, "B skipped every row A holds");
    releaseA();
    const a = await relayA;
    assert.equal(a.published, 3);
    assert.equal(published.length, 3);
    assert.ok(published.every((p) => p.relay === "A"));
    const [n] = await sql`SELECT count(*)::int AS n FROM event_outbox WHERE id IN ${sql(ids)} AND published_at IS NOT NULL`;
    assert.equal(n!.n, 3);
    const again = await relayBatch(sql, bus(async () => assert.fail("nothing left to publish")), opts());
    assert.equal(again.published, 0);
  });

  test("a bus failure counts an attempt and keeps the row for the next batch; others in the batch still go", { timeout: 120_000 }, async () => {
    const bad = await add("bad");
    const good = await add("good");
    const r = await relayBatch(
      sql,
      bus(async (_t, payload) => {
        if ((payload as { name?: string }).name === "bad") throw new Error("synthetic bus outage");
      }),
      opts(),
    );
    assert.deepEqual(r, { published: 1, failed: 1 });
    const rows = await sql`SELECT id, published_at, attempts, last_error FROM event_outbox WHERE id IN ${sql([bad, good])} ORDER BY id`;
    const byId = new Map(rows.map((x) => [Number(x.id), x]));
    assert.equal(byId.get(bad)!.published_at, null);
    assert.equal(byId.get(bad)!.attempts, 1);
    assert.match(String(byId.get(bad)!.last_error), /synthetic bus outage/);
    assert.ok(byId.get(good)!.published_at);
  });

  test("connection lost mid-batch: nothing is marked, the error is returned (no crash), every row is relayed again", { timeout: 120_000 }, async () => {
    const own = postgres(URL_, { max: 1, prepare: false, fetch_types: false, onnotice: () => undefined, connection: { application_name: RUN } });
    try {
      // Own sub-prefix: the previous test leaves its failed row unpublished on purpose.
      const only = { onlyPrefix: `${PREFIX}lost.` };
      const x = await add("lost.x");
      const y = await add("lost.y");
      const sent: unknown[] = [];
      let n = 0;
      await assert.rejects(
        relayBatch(
          own,
          bus(async (_t, payload) => {
            sent.push(payload);
            if (++n === 1) {
              // The relay's own database session is terminated after the first publish.
              await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${RUN}`;
              await new Promise((r) => setTimeout(r, 200));
            }
          }),
          opts(only),
        ),
        (e: unknown) => ["57P01", "CONNECTION_CLOSED", "ECONNRESET"].includes(String((e as { code?: string }).code)),
      );
      const [m] = await sql`SELECT count(*)::int AS n FROM event_outbox WHERE id IN ${sql([x, y])} AND published_at IS NOT NULL`;
      assert.equal(m!.n, 0, "the batch rolled back: nothing marked");
      const again = await relayBatch(own, bus(async (_t, payload) => void sent.push(payload)), opts(only));
      assert.equal(again.published, 2, "the same pool recovers and relays both rows");
      assert.equal(sent.length, 3, "the first row went out twice: delivery is at-least-once");
    } finally {
      await own.end({ timeout: 2 });
    }
  });
});
