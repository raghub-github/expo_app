/**
 * One relay batch: domain events from event_outbox to the bus.
 *
 * The batch runs in ONE transaction (2026-12-25, U-28). Before, the
 * `FOR UPDATE SKIP LOCKED` SELECT ran on its own and committed at once, so the
 * row locks were released before anything was published and two relays could
 * pick the same rows. Now the locks hold until the batch commits:
 *   - a second relay skips rows this one is publishing;
 *   - a row is marked published in the same transaction, so the mark commits
 *     only if the batch commits. If the commit fails after a publish (database
 *     lost mid-batch), the row is published again later: delivery is
 *     at-least-once, and consumers must tolerate repeats (the event id is in
 *     the payload).
 *   - transaction-local statement, lock and idle timeouts bound the batch on
 *     the database side (connection-level settings are dropped by the pooler).
 */
import type postgres from "postgres";
import { inTransaction } from "./process-safety.js";

export type RelayRow = { id: number | string; topic: string; payload: Record<string, unknown> };

export type Bus = {
  publish(topic: string, payload: unknown): Promise<void>;
  close(): Promise<void>;
  name: string;
};

export type RelayOptions = {
  batchSize: number;
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  idleInTransactionTimeoutMs: number;
  /** Validates/normalises a payload before publishing (schema parse); throws to fail the row. */
  validate: (topic: string, payload: Record<string, unknown>) => unknown;
  /** Topic prefix excluded from the relay (handled by its own worker). */
  excludePrefix?: string;
  /** Tests only: restrict the batch to one topic prefix (a shared local database). */
  onlyPrefix?: string;
  onPublished?: (row: RelayRow) => void;
  onFailed?: (row: RelayRow, message: string) => void;
};

export type RelayResult = { published: number; failed: number };

export async function relayBatch(sql: postgres.Sql, bus: Bus, opts: RelayOptions): Promise<RelayResult> {
  const exclude = `${opts.excludePrefix ?? "financial_rule."}%`;
  const settings = {
    statement_timeout: String(opts.statementTimeoutMs),
    lock_timeout: String(opts.lockTimeoutMs),
    idle_in_transaction_session_timeout: String(opts.idleInTransactionTimeoutMs),
  };
  return (await inTransaction(sql, settings, async (tx) => {
    const rows = await tx<RelayRow[]>`
      SELECT id, topic, payload
      FROM event_outbox
      WHERE published_at IS NULL
        AND topic NOT LIKE ${exclude}
        ${opts.onlyPrefix ? tx`AND topic LIKE ${opts.onlyPrefix + "%"}` : tx``}
      ORDER BY created_at ASC
      LIMIT ${opts.batchSize}
      FOR UPDATE SKIP LOCKED
    `;
    let published = 0;
    let failed = 0;
    for (const row of rows) {
      let evt: unknown;
      try {
        evt = opts.validate(row.topic, row.payload);
        await bus.publish(row.topic, evt);
      } catch (err) {
        const msg = String((err as Error)?.message ?? err).slice(0, 500);
        await tx`UPDATE event_outbox SET attempts = COALESCE(attempts, 0) + 1, last_error = ${msg} WHERE id = ${row.id}`;
        failed++;
        opts.onFailed?.(row, msg);
        continue;
      }
      await tx`UPDATE event_outbox SET published_at = NOW() WHERE id = ${row.id} AND published_at IS NULL`;
      published++;
      opts.onPublished?.(row);
    }
    return { published, failed };
  })) as unknown as RelayResult;
}
