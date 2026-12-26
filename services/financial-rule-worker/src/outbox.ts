/**
 * financial_rule.* outbox delivery (one batch per call).
 *
 * Safety rules (2026-12-21):
 *   - Age cutoff: an event older than `maxAgeMs` is never sent. These events
 *     become customer and admin notifications ("refund initiated", "approval
 *     pending"); sending them days or months late is misleading. Old events are
 *     left untouched (no writes) so the backlog can be reviewed separately.
 *   - Retry cap: a row that has failed `maxAttempts` times is no longer picked,
 *     so permanently failing rows cannot fill every batch and starve newer events.
 *   - One instance: the worker runs as a single container. The previous
 *     `FOR UPDATE SKIP LOCKED` ran outside a transaction (each statement commits
 *     on its own), so it never prevented a second instance from sending the same
 *     event; it is removed rather than kept as a false guarantee.
 *   - Exactly-once side effects (2026-12-25): the backend locks the outbox row,
 *     acts, and sets published_at in one transaction (process-event.ts), so a
 *     repeat delivery (lost response, restart, second instance) is answered
 *     "duplicate" without acting. The UPDATE here is then a no-op.
 *   - Bounded work (U-28): the SELECT runs in a short transaction with
 *     transaction-local statement and lock timeouts (connection-level settings
 *     are dropped by the pooler), and a batch stops starting new deliveries once
 *     its time budget is spent; the rest wait for the next batch.
 */
import type postgres from "postgres";
import { inTransaction } from "./process-safety.js";

export type OutboxRow = { id: number; topic: string; payload: Record<string, unknown> };

export type OutboxOptions = {
  batchSize: number;
  maxAgeMs: number;
  maxAttempts: number;
  /** Topic prefix to deliver; default "financial_rule.". */
  topicPrefix?: string;
  /** Stop starting deliveries after this long; remaining rows wait for the next batch. */
  budgetMs: number;
  /** Transaction-local statement_timeout / lock_timeout for the batch SELECT. */
  statementTimeoutMs: number;
  lockTimeoutMs: number;
};

export type OutboxBatchResult = { processed: number; failed: number; deferred: number };

function intEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function outboxOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): OutboxOptions {
  return {
    batchSize: intEnv(env, "FIN_RULE_BATCH_SIZE", 25, 1, 500),
    maxAgeMs: intEnv(env, "FIN_RULE_MAX_EVENT_AGE_HOURS", 24, 1, 24 * 30) * 3_600_000,
    maxAttempts: intEnv(env, "FIN_RULE_MAX_ATTEMPTS", 10, 1, 1_000),
    budgetMs: intEnv(env, "FIN_RULE_BATCH_BUDGET_MS", 20_000, 1_000, 300_000),
    statementTimeoutMs: intEnv(env, "FIN_RULE_STATEMENT_TIMEOUT_MS", 10_000, 100, 120_000),
    lockTimeoutMs: intEnv(env, "FIN_RULE_LOCK_TIMEOUT_MS", 5_000, 100, 120_000),
  };
}

export async function processOutboxBatch(
  sql: postgres.Sql,
  deliver: (row: OutboxRow) => Promise<boolean>,
  opts: OutboxOptions,
): Promise<OutboxBatchResult> {
  const prefix = opts.topicPrefix ?? "financial_rule.";
  const maxAgeSec = Math.floor(opts.maxAgeMs / 1000);
  const startedAt = Date.now();
  const settings = { statement_timeout: String(opts.statementTimeoutMs), lock_timeout: String(opts.lockTimeoutMs) };
  const rows = (await inTransaction(sql, settings, async (tx) => {
    return tx<OutboxRow[]>`
      SELECT id, topic, payload
      FROM event_outbox
      WHERE published_at IS NULL
        AND topic LIKE ${prefix + "%"}
        AND created_at > now() - make_interval(secs => ${maxAgeSec})
        AND COALESCE(attempts, 0) < ${opts.maxAttempts}
      ORDER BY created_at ASC
      LIMIT ${opts.batchSize}
    `;
  })) as unknown as OutboxRow[];

  let processed = 0;
  let failed = 0;
  let deferred = 0;
  for (const row of rows) {
    if (Date.now() - startedAt > opts.budgetMs) {
      deferred = rows.length - processed - failed;
      break;
    }
    let ok = false;
    try {
      ok = await deliver(row);
    } catch {
      ok = false;
    }
    if (ok) {
      await sql`UPDATE event_outbox SET published_at = NOW() WHERE id = ${row.id} AND published_at IS NULL`;
      processed++;
    } else {
      await sql`
        UPDATE event_outbox
        SET attempts = COALESCE(attempts, 0) + 1, last_error = 'financial-rule-worker process failed'
        WHERE id = ${row.id}
      `;
      failed++;
    }
  }
  return { processed, failed, deferred };
}
