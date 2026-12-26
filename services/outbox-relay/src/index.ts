/**
 * outbox-relay — polls event_outbox for unpublished rows and pushes them onto
 * a message bus (Kafka or, in development, a Redis stream fallback). Marks
 * the row published once the broker acks.
 *
 * Algorithm (single replica safe; distributed lock if you scale to >1):
 *   loop every POLL_INTERVAL_MS:
 *     SELECT id, topic, payload FROM event_outbox
 *       WHERE published_at IS NULL
 *       ORDER BY created_at ASC
 *       LIMIT BATCH_SIZE
 *       FOR UPDATE SKIP LOCKED      -- per-row lock, lets parallel relays cooperate
 *     for each row:
 *       publish to bus
 *       UPDATE event_outbox SET published_at = NOW() WHERE id = ...
 *
 * Failure modes:
 *   - bus unreachable → row stays unpublished, attempts++, last_error logged,
 *     retried next tick
 *   - database stalls, refusals and restarts (U-28): see process-safety.ts and
 *     relay.ts — the batch is one transaction, the loop backs off with jitter,
 *     a stalled batch gets a fresh pool, and transient database rejections never
 *     end the process
 *   - schema drift → eventSchema.parse throws, row is moved to a poison-queue
 *     (we just bump attempts; manual cleanup if it persists)
 *
 * Bus selection (decided at boot from env):
 *   - KAFKA_BROKERS set    → use kafkajs Producer
 *   - otherwise             → use Redis stream `gm.events` (good enough for
 *                            local dev; consumers read via XREAD)
 */
import "dotenv/config";
import postgres from "postgres";
import { Kafka, type Producer } from "kafkajs";
import { getRedis, closeRedis } from "@gatimitra/redis";
import { createLogger, incrCounter } from "@gatimitra/logger";
import { eventSchema } from "@gatimitra/event-contracts";
import { installProcessSafetyNet, PollLoop, postgresJsPatchApplied } from "./process-safety.js";
import { relayBatch, type Bus } from "./relay.js";

// Startup env validation — fail loud + early. KAFKA_BROKERS is intentionally
// optional (falls back to a Redis stream when unset).
function requireEnv(keys: string[]): void {
  const missing = keys.filter((k) => !process.env[k] || !process.env[k]!.trim());
  if (missing.length > 0) {
    console.error(`[outbox-relay] missing required env: ${missing.join(", ")}`);
    console.error("[outbox-relay] copy services/outbox-relay/.env.example → .env and fill it in");
    process.exit(2);
  }
}
requireEnv(["DATABASE_URL", "REDIS_URL"]);

const log = createLogger({ service: "outbox-relay" });
installProcessSafetyNet(log);
// U-31 / U-33: the images patch postgres.js after npm ci; unpatched, a batch on a
// cold connection hangs in sql.reserve(). Refuse to start rather than stall.
if (!postgresJsPatchApplied(import.meta.url)) {
  log.error("postgres.js is not patched (U-31/U-33): run node scripts/patches/apply-postgres-js-patch.mjs after npm ci; refusing to start");
  process.exit(1);
}
const DATABASE_URL = process.env.DATABASE_URL;
const KAFKA_BROKERS = (process.env.KAFKA_BROKERS ?? "").trim();
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS ?? 2000);
const BATCH_SIZE = Number(process.env.BATCH_SIZE ?? 50);
const LOOP_HEALTH_FILE = process.env.LOOP_HEALTH_FILE ?? "/tmp/loop-health.json";

if (!DATABASE_URL) {
  log.error("DATABASE_URL not set");
  process.exit(1);
}

function makeSql() {
  return postgres(DATABASE_URL!, {
    max: 4,
    idle_timeout: 20,
    connect_timeout: 10,
    // No array columns are read here. With type fetching on, postgres.js runs a
    // lookup on every new connection whose failure is never handled (an
    // unhandled rejection during a database stall) — the U-28 trigger.
    fetch_types: false,
    onnotice: () => undefined,
  });
}
let sql = makeSql();

/* ─── Bus adapters ───────────────────────────────────────────────── */

async function makeKafkaBus(brokers: string[]): Promise<Bus> {
  const kafka = new Kafka({ clientId: "outbox-relay", brokers });
  const producer: Producer = kafka.producer({ allowAutoTopicCreation: true });
  await producer.connect();
  log.info({ brokers }, "kafka producer connected");
  return {
    name: "kafka",
    publish: async (topic, payload) => {
      await producer.send({
        topic,
        messages: [{ value: JSON.stringify(payload) }],
      });
    },
    close: async () => {
      await producer.disconnect().catch(() => undefined);
    },
  };
}

async function makeRedisStreamBus(): Promise<Bus> {
  const redis = getRedis();
  log.info("kafka not configured — using Redis stream fallback (gm.events)");
  return {
    name: "redis-stream",
    publish: async (topic, payload) => {
      // XADD gm.events * topic <topic> data <json>
      await redis.xadd(
        "gm.events",
        "MAXLEN",
        "~",
        "100000", // ring buffer cap to prevent unbounded growth
        "*",
        "topic",
        topic,
        "data",
        JSON.stringify(payload),
      );
    },
    close: async () => undefined,
  };
}

const bus: Bus = KAFKA_BROKERS.length > 0
  ? await makeKafkaBus(KAFKA_BROKERS.split(",").map((s) => s.trim()))
  : await makeRedisStreamBus();

/* ─── Relay loop ──────────────────────────────────────────────────── */

const loop = new PollLoop(
  async () => {
    const r = await relayBatch(sql, bus, {
      batchSize: BATCH_SIZE,
      statementTimeoutMs: 10_000,
      lockTimeoutMs: 5_000,
      idleInTransactionTimeoutMs: 30_000,
      validate: (_topic, payload) => eventSchema.parse(payload),
      onPublished: (row) =>
        incrCounter("outbox_published_total", "Events relayed from outbox", 1, { topic: row.topic, bus: bus.name }),
      onFailed: (row, msg) => {
        incrCounter("outbox_publish_failed_total", "Outbox publish failures", 1, { topic: row.topic });
        log.warn({ id: row.id, topic: row.topic, err: msg }, "publish failed; will retry");
      },
    });
    if (r.published > 0) log.info({ published: r.published, failed: r.failed }, "batch relayed");
  },
  {
    intervalMs: POLL_INTERVAL_MS,
    maxBackoffMs: 30_000,
    batchDeadlineMs: 45_000,
    settleGraceMs: 15_000,
    heartbeatFile: LOOP_HEALTH_FILE,
    log,
    onStall: async () => {
      const old = sql;
      sql = makeSql();
      await old.end({ timeout: 0 }).catch(() => undefined);
    },
  },
);

/* ─── Shutdown ───────────────────────────────────────────────────── */

const shutdown = async (signal: string) => {
  log.info({ signal }, "shutting down");
  const drained = await loop.stop(15_000);
  if (!drained) log.warn("relay batch still running at shutdown");
  await bus.close().catch(() => undefined);
  await sql.end({ timeout: 5 }).catch(() => undefined);
  await closeRedis();
  process.exit(0);
};
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

log.info({ bus: bus.name, intervalMs: POLL_INTERVAL_MS, batchSize: BATCH_SIZE }, "outbox-relay ready");
await loop.start();
