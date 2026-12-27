/**
 * Process safety for workers that use postgres.js directly (U-28).
 *
 * KEEP IDENTICAL in services/financial-rule-worker/src/process-safety.ts and
 * services/outbox-relay/src/process-safety.ts (a test compares the two files).
 *
 * Why: postgres.js 3.4.x starts an array-type lookup on every new connection
 * (`return fetchArrayTypes()` inside a socket handler) and never attaches a
 * handler to that promise. When the lookup fails — a statement timeout or a
 * connection closed during a database stall — the rejection is unhandled, and
 * Node's default is to end the process. The worker's own queries on that
 * connection fail too and are retried by its loop, so a transient database
 * error is no reason to die. Anything else that is unhandled is unknown state:
 * the process exits with code 1 and the container restart policy starts a
 * clean one (the same outcome as Node's default, now with a log line).
 *
 * Second postgres.js 3.4.x trap (still in 3.4.11): when a connection drops
 * inside `sql.begin()`, postgres.js sends ROLLBACK on the dead connection; the
 * write runs in a setImmediate against a null socket and throws an UNCAUGHT
 * TypeError ("Cannot read properties of null (reading 'write')"). The workers
 * therefore run transactions with `inTransaction()` below, which never touches
 * a connection again after it is lost.
 *
 * Also here: exponential backoff with jitter for loops, and a deadline helper
 * for awaiting work that may never settle (a silent pooler).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type postgres from "postgres";

export type SafetyLog = {
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

/** SQLSTATE codes after which a retry on a fresh statement is reasonable. */
const TRANSIENT_SQLSTATE = new Set([
  "57014", // query_canceled (statement_timeout)
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "53300", // too_many_connections
  "55P03", // lock_not_available (lock_timeout)
  "40001", // serialization_failure
  "40P01", // deadlock_detected
]);

/** postgres.js client error codes and socket errors for a lost or unusable connection. */
const TRANSIENT_CLIENT_CODES = new Set([
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

function codeOf(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof e.code === "string" && e.code) return e.code;
  if (e.cause && typeof e.cause.code === "string") return e.cause.code;
  return "";
}

/** True for database errors that a later retry can clear (connection loss, timeouts, contention). */
export function isTransientDatabaseError(err: unknown): boolean {
  const code = codeOf(err);
  if (!code) return false;
  if (TRANSIENT_CLIENT_CODES.has(code)) return true;
  if (TRANSIENT_SQLSTATE.has(code)) return true;
  return code.startsWith("08"); // connection_exception class
}

/**
 * The connection itself is gone (or going): no further statement may be sent
 * on it — not even ROLLBACK (see the header) — and it must not be released.
 */
export function isConnectionLostError(err: unknown): boolean {
  const code = codeOf(err);
  if (!code) return false;
  if (TRANSIENT_CLIENT_CODES.has(code)) return true;
  if (code === "57P01" || code === "57P02" || code === "57P03") return true;
  return code.startsWith("08");
}

/**
 * BEGIN … COMMIT on a reserved connection, with transaction-local settings
 * (SET LOCAL via set_config; connection-level settings are dropped by the
 * pooler). On an error: ROLLBACK and release if the connection is alive; if it
 * is lost, leave it alone — postgres.js has already moved it to its closed
 * queue and reconnects it for the next query.
 */
export async function inTransaction<T>(
  sql: postgres.Sql,
  settings: Record<string, string>,
  fn: (tx: postgres.ReservedSql) => Promise<T>,
): Promise<T> {
  const tx = await sql.reserve();
  let usable = true;
  try {
    await tx`BEGIN`;
    for (const [name, value] of Object.entries(settings)) {
      await tx`SELECT set_config(${name}, ${value}, true)`;
    }
    const result = await fn(tx);
    await tx`COMMIT`;
    return result;
  } catch (err) {
    if (isConnectionLostError(err)) {
      usable = false;
    } else {
      try {
        await tx`ROLLBACK`;
      } catch {
        // Lost, or in an unknown transaction state: never hand it back to the pool.
        usable = false;
      }
    }
    throw err;
  } finally {
    if (usable) tx.release();
  }
}

/** A short, secret-free description for logs (never the connection string or query parameters). */
export function describeError(err: unknown): { name: string; code: string; message: string } {
  const name = err instanceof Error ? err.name : typeof err;
  const message = err instanceof Error ? err.message : String(err);
  return { name, code: codeOf(err), message: message.slice(0, 300) };
}

export type SafetyNetStats = { transientRejections: number; fatalRejections: number };

/**
 * Install the unhandled-rejection policy. Returns an uninstall function (tests).
 * `exit` is injectable for tests; production uses process.exit.
 */
export function installProcessSafetyNet(
  log: SafetyLog,
  opts: { exit?: (code: number) => void; stats?: SafetyNetStats } = {},
): () => void {
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const stats = opts.stats;
  const onRejection = (reason: unknown) => {
    if (isTransientDatabaseError(reason)) {
      if (stats) stats.transientRejections++;
      log.warn({ err: describeError(reason) }, "unhandled transient database rejection; process kept running");
      return;
    }
    if (stats) stats.fatalRejections++;
    log.error({ err: describeError(reason) }, "unhandled rejection; exiting for a clean restart");
    exit(1);
  };
  // An uncaught exception is never survived (state unknown), but it is logged
  // in the same shape before the exit, so the postgres.js write-after-close
  // TypeError (see the header) is recognisable in the logs.
  const onException = (err: unknown) => {
    if (stats) stats.fatalRejections++;
    log.error({ err: describeError(err) }, "uncaught exception; exiting for a clean restart");
    exit(1);
  };
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);
  return () => {
    process.off("unhandledRejection", onRejection);
    process.off("uncaughtException", onException);
  };
}

/**
 * Delay before the next loop iteration: `baseMs` while healthy; after n
 * consecutive failures, an exponential delay capped at `maxMs` with "equal
 * jitter" (half fixed, half random) so restarted replicas do not retry in step.
 */
export function backoffDelayMs(
  consecutiveFailures: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  if (consecutiveFailures <= 0) return baseMs;
  const exp = Math.min(maxMs, baseMs * 2 ** Math.min(consecutiveFailures, 30));
  const half = exp / 2;
  return Math.round(half + random() * half);
}

export class DeadlineExceededError extends Error {
  readonly code = "DEADLINE_EXCEEDED";
  constructor(label: string, ms: number) {
    super(`${label} did not finish within ${ms} ms`);
    this.name = "DeadlineExceededError";
  }
}

/**
 * Wait for `work` at most `ms`. The work itself is not cancelled (postgres.js
 * cannot cancel a query on a silent connection); the caller stops waiting and
 * decides what to do (PollLoop replaces the pool, then waits for the old batch).
 */
export async function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineExceededError(label, ms)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Resolves true once `work` settles (either way), false if it is still pending after `ms`. */
export async function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  try {
    await withDeadline(
      work.then(
        () => undefined,
        () => undefined,
      ),
      ms,
      "settle",
    );
    return true;
  } catch {
    return false;
  }
}

export type LoopLog = SafetyLog & { info: (...args: unknown[]) => void };

export type PollLoopOptions = {
  /** Delay between iterations while healthy. */
  intervalMs: number;
  /** Cap for the backoff delay after consecutive failures. */
  maxBackoffMs: number;
  /** Client-side limit for one batch (a silent pooler never answers, so no server timeout fires). */
  batchDeadlineMs: number;
  /** After a missed deadline and onStall, how long the old batch may take to finish. */
  settleGraceMs: number;
  /** Written after every iteration: {at, lastSuccessAt, consecutiveFailures, iterations}. */
  heartbeatFile?: string;
  log: LoopLog;
  /** Called when a batch misses its deadline, e.g. to destroy and replace the database pool. */
  onStall?: () => Promise<void> | void;
  /**
   * Called when a batch is still running after onStall and the grace period.
   * Default: exit(1). Never start another batch while one may still be writing.
   */
  onAbandon?: () => void;
  random?: () => number;
};

/**
 * One batch at a time, forever: backoff with jitter on failure, a deadline per
 * batch, a heartbeat file for the container health check, and a stop() that
 * waits for the batch in flight.
 */
export class PollLoop {
  consecutiveFailures = 0;
  iterations = 0;
  lastSuccessAt: number | null = null;
  private stopping = false;
  private wake: (() => void) | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly batch: () => Promise<unknown>,
    private readonly o: PollLoopOptions,
  ) {}

  start(): Promise<void> {
    if (!this.running) this.running = this.run();
    return this.running;
  }

  /** Stop after the current batch. Resolves true if the loop ended within `timeoutMs`. */
  async stop(timeoutMs: number): Promise<boolean> {
    this.stopping = true;
    this.wake?.();
    if (!this.running) return true;
    return settlesWithin(this.running, timeoutMs);
  }

  private async run(): Promise<void> {
    const { log } = this.o;
    while (!this.stopping) {
      const work = Promise.resolve().then(() => this.batch());
      let ok = false;
      try {
        await withDeadline(work, this.o.batchDeadlineMs, "batch");
        ok = true;
      } catch (err) {
        if (err instanceof DeadlineExceededError) {
          log.error({ deadlineMs: this.o.batchDeadlineMs }, "batch missed its deadline; replacing the database pool");
          try {
            await this.o.onStall?.();
          } catch (stallErr) {
            log.error({ err: describeError(stallErr) }, "pool replacement failed");
          }
          if (!(await settlesWithin(work, this.o.settleGraceMs))) {
            log.error({ graceMs: this.o.settleGraceMs }, "stalled batch did not finish; exiting for a clean restart");
            (this.o.onAbandon ?? (() => process.exit(1)))();
            return;
          }
        } else {
          log.warn(
            { err: describeError(err), transient: isTransientDatabaseError(err), consecutiveFailures: this.consecutiveFailures + 1 },
            "batch failed; backing off",
          );
        }
      }
      this.iterations++;
      if (ok) {
        if (this.consecutiveFailures > 0) log.info({ after: this.consecutiveFailures }, "batch recovered");
        this.consecutiveFailures = 0;
        this.lastSuccessAt = Date.now();
      } else {
        this.consecutiveFailures++;
      }
      await this.writeHeartbeat();
      if (this.stopping) break;
      await this.sleep(backoffDelayMs(this.consecutiveFailures, this.o.intervalMs, this.o.maxBackoffMs, this.o.random));
    }
  }

  private async writeHeartbeat(): Promise<void> {
    if (!this.o.heartbeatFile) return;
    const body = JSON.stringify({
      at: new Date().toISOString(),
      lastSuccessAt: this.lastSuccessAt ? new Date(this.lastSuccessAt).toISOString() : null,
      consecutiveFailures: this.consecutiveFailures,
      iterations: this.iterations,
    });
    try {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(this.o.heartbeatFile, body);
    } catch (err) {
      this.o.log.warn({ err: describeError(err) }, "heartbeat write failed");
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = () => {
        this.wake = null;
        done();
      };
    });
  }
}

/** Seconds as an integer for SET LOCAL (SET cannot take bind parameters). */
export function timeoutSetting(ms: number): string {
  const n = Math.floor(Number(ms));
  if (!Number.isFinite(n) || n < 1) throw new Error(`invalid timeout ${ms}`);
  return `${n}ms`;
}

/**
 * U-31 / U-33: whether the postgres.js this process loads carries
 * scripts/patches/apply-postgres-js-patch.mjs (the images run it after npm ci).
 * Unpatched, a batch that starts on a cold connection hangs in sql.reserve()
 * (U-33) and a connection lost inside a transaction can throw out of band
 * (U-31). Revision 1 of the patch's execute() guard (no "U-31r2" marker) lost a
 * pool slot when a connection closed between two statements of a transaction, so
 * it counts as unpatched. A worker refuses to start rather than stall. `fromUrl` is the
 * calling module's import.meta.url (resolution starts there).
 */
export function postgresJsPatchApplied(fromUrl: string): boolean {
  try {
    // The package exports no ./package.json; "postgres" resolves (require
    // condition) to <pkg>/cjs/src/index.js. ESM loads <pkg>/src.
    const pkg = join(dirname(createRequire(fromUrl).resolve("postgres")), "..", "..");
    const has = (file: string, mark: string) => readFileSync(join(pkg, file), "utf8").includes(mark);
    return (
      has("src/connection.js", "gatimitra U-33") &&
      has("src/connection.js", "gatimitra U-31r2") &&
      has("src/index.js", "gatimitra U-31") &&
      has("cjs/src/connection.js", "gatimitra U-33") &&
      has("cjs/src/connection.js", "gatimitra U-31r2") &&
      has("cjs/src/index.js", "gatimitra U-31")
    );
  } catch {
    return false;
  }
}
