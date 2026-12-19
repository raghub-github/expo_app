/**
 * Admission gate for the shared postgres.js pool (DB-01).
 *
 * When every pool connection is busy, postgres.js does not wait: it pipelines the next
 * query onto a connection that is still running one (up to `max_pipeline`, default 100).
 * Through the Supabase transaction pooler pipelined queries are not reliable, so the
 * gate admits at most `limit` top-level queries and transactions at once and
 * queues the rest here, in arrival order, so an admitted query always finds an idle (or
 * new) connection and is never pipelined.
 *
 * What holds a slot:
 *  - a query from `sql\`…\``, `sql.unsafe()` or `sql.file()`, from the moment it is sent
 *    until it resolves or rejects (fragments that are only embedded in other queries are
 *    never sent, so they never take a slot);
 *  - a transaction (`sql.begin`, and drizzle's `db.transaction`) for its whole duration —
 *    its own statements run on its reserved connection and take no further slot;
 *  - a reserved connection (`sql.reserve()`) until `release()`.
 *
 * A query sent on the shared client from inside a transaction callback (instead of on the
 * transaction itself) jumps the queue and may use the headroom slots: the transaction
 * already holds a slot and cannot finish without it, so making it wait behind the queue
 * could stall every slot on transactions waiting for each other.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Sql } from "postgres";

export class DbQueueTimeoutError extends Error {
  readonly code = "DB_QUEUE_TIMEOUT";
  constructor(waitedMs: number) {
    // "database_slot_timeout" keeps the existing 503 "Database is busy" mapping.
    super(`database_slot_timeout: waited ${waitedMs} ms for a database connection`);
    this.name = "DbQueueTimeoutError";
  }
}

export function isDbQueueTimeoutError(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 6 && cur && typeof cur === "object"; depth++) {
    if (cur instanceof DbQueueTimeoutError) return true;
    if ((cur as { code?: unknown }).code === "DB_QUEUE_TIMEOUT") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

export type QueryGateStats = {
  limit: number;
  /** Extra slots only queries from inside a transaction may use. */
  headroom: number;
  active: number;
  waiting: number;
  /** Longest wait (ms) any admitted caller has had since the gate was created. */
  maxWaitMs: number;
  timeouts: number;
};

export type QueryGate = {
  readonly limit: number;
  /**
   * Resolves with an idempotent release function once a slot is free.
   * `priority` callers (queries issued from inside a transaction) go ahead of the queue
   * and may also use the headroom slots, so a transaction is never stuck behind the
   * queries waiting for the slot it holds.
   */
  acquire(priority?: boolean): Promise<() => void>;
  stats(): QueryGateStats;
};

type Waiter = {
  grant: (release: () => void) => void;
  timer: ReturnType<typeof setTimeout> | null;
  done: boolean;
  queuedAt: number;
};

/** FIFO of waiters: array + head index, O(1) push/shift, compacted as it drains. */
class WaiterQueue {
  private items: Array<Waiter | undefined> = [];
  private head = 0;
  push(w: Waiter): void {
    this.items.push(w);
  }
  /** Next waiter that has not timed out, removed from the queue. */
  takeLive(): Waiter | undefined {
    while (this.head < this.items.length) {
      const w = this.items[this.head];
      this.items[this.head] = undefined;
      this.head++;
      if (w && !w.done) {
        this.compact();
        return w;
      }
    }
    this.items = [];
    this.head = 0;
    return undefined;
  }
  private compact(): void {
    if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
  }
}

/**
 * Counting semaphore with FIFO queues. A freed slot goes straight to the next waiter in
 * the same call (it is never free in between), so late arrivals cannot overtake the
 * queue. Timed-out waiters are flagged and skipped: O(1) acquire, release and timeout.
 */
export function createQueryGate(limit: number, timeoutMs: number, headroom = 0): QueryGate {
  const max = Math.max(1, Math.floor(limit));
  const extra = Math.max(0, Math.floor(headroom));
  let active = 0;
  let maxWaitMs = 0;
  let timeouts = 0;
  const normal = new WaiterQueue();
  const urgent = new WaiterQueue();
  let waitingNormal = 0;
  let waitingUrgent = 0;

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
      drain();
    };
  };

  function admit(w: Waiter): void {
    w.done = true;
    if (w.timer) clearTimeout(w.timer);
    maxWaitMs = Math.max(maxWaitMs, Date.now() - w.queuedAt);
    active++;
    w.grant(makeRelease());
  }

  function drain(): void {
    for (;;) {
      if (waitingUrgent > 0 && active < max + extra) {
        const w = urgent.takeLive();
        if (w) {
          waitingUrgent--;
          admit(w);
          continue;
        }
      }
      if (waitingNormal > 0 && active < max) {
        const w = normal.takeLive();
        if (w) {
          waitingNormal--;
          admit(w);
          continue;
        }
      }
      return;
    }
  }

  return {
    limit: max,
    acquire(priority = false) {
      if (priority ? active < max + extra && waitingUrgent === 0 : active < max && waitingNormal + waitingUrgent === 0) {
        active++;
        return Promise.resolve(makeRelease());
      }
      return new Promise<() => void>((resolve, reject) => {
        const waiter: Waiter = { grant: resolve, timer: null, done: false, queuedAt: Date.now() };
        if (timeoutMs > 0) {
          waiter.timer = setTimeout(() => {
            if (waiter.done) return;
            waiter.done = true;
            if (priority) waitingUrgent--;
            else waitingNormal--;
            timeouts++;
            reject(new DbQueueTimeoutError(Date.now() - waiter.queuedAt));
          }, timeoutMs);
          // Never keep the process alive just for a queued query.
          (waiter.timer as { unref?: () => void }).unref?.();
        }
        if (priority) {
          urgent.push(waiter);
          waitingUrgent++;
        } else {
          normal.push(waiter);
          waitingNormal++;
        }
      });
    },
    stats() {
      return {
        limit: max,
        headroom: extra,
        active,
        waiting: waitingNormal + waitingUrgent,
        maxWaitMs,
        timeouts,
      };
    },
  };
}

/** The parts of a postgres.js Query this module touches. */
type GatedQuery = Promise<unknown> & {
  handler: ((q: GatedQuery) => void) & { debug?: unknown };
  handle: () => unknown;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  cancelled?: unknown;
};

const GATED = Symbol.for("gatimitra.db.queryGated");

function isQuery(x: unknown): x is GatedQuery {
  return (
    x instanceof Promise &&
    typeof (x as Partial<GatedQuery>).handle === "function" &&
    typeof (x as Partial<GatedQuery>).handler === "function"
  );
}

/** Release `release` exactly once when the query finishes, however it finishes. */
function releaseWhenDone(query: GatedQuery, release: () => void): void {
  // Wrap resolve/reject, including replacements assigned later (async-iterator cursors
  // swap them per batch), so the slot is freed at the real end of the query.
  for (const key of ["resolve", "reject"] as const) {
    let current = query[key];
    Object.defineProperty(query, key, {
      configurable: true,
      enumerable: true,
      get: () => (value: unknown) => {
        release();
        return current(value);
      },
      set: (fn: (v: unknown) => void) => {
        current = fn;
      },
    });
  }
  // Belt and braces: the settled promise also frees it. Query's species is Promise, and
  // calling the native `then` directly never re-triggers query execution.
  Promise.prototype.then.call(query, release, release);
}

function gateQuery<T>(result: T, gate: QueryGate, priority: () => boolean): T {
  if (!isQuery(result)) return result;
  const query = result as GatedQuery & { [GATED]?: true };
  if (query[GATED]) return result;
  query[GATED] = true;
  const dispatch = query.handler;
  const gated = ((q: GatedQuery) => {
    gate.acquire(priority()).then(
      (release) => {
        // Cancelled (and already rejected) while waiting: never send it.
        if (q.cancelled) {
          release();
          return;
        }
        releaseWhenDone(q, release);
        try {
          dispatch(q);
        } catch (err) {
          // Never leave the caller hanging or the slot taken (reject is wrapped above).
          q.reject(err);
        }
      },
      (err: unknown) => q.reject(err),
    );
  }) as GatedQuery["handler"];
  // Query#origin reads handler.debug.
  gated.debug = dispatch.debug;
  query.handler = gated;
  return result;
}

/**
 * Wrap a postgres.js `Sql` so every query and transaction goes through `gate`.
 * Everything else (helpers, `end`, `options`, types) is the original object.
 */
export function gateSql<S extends Sql<Record<string, unknown>>>(sql: S, gate: QueryGate): S {
  const target = sql as unknown as Record<string | symbol, unknown> & ((...a: unknown[]) => unknown);
  // Set while a transaction callback runs. A pool query issued from there (code that uses
  // the shared client instead of the transaction's) gets priority, so the transaction is
  // not stuck behind the queue while it holds a slot.
  const insideTransaction = new AsyncLocalStorage<true>();
  const priority = () => insideTransaction.getStore() === true;
  const unsafe = (...args: unknown[]) =>
    gateQuery((target.unsafe as (...a: unknown[]) => unknown)(...args), gate, priority);
  const file = (...args: unknown[]) =>
    gateQuery((target.file as (...a: unknown[]) => unknown)(...args), gate, priority);
  const begin = async (...args: unknown[]) => {
    const release = await gate.acquire(priority());
    try {
      return await insideTransaction.run(true, () =>
        (target.begin as (...a: unknown[]) => Promise<unknown>)(...args),
      );
    } finally {
      release();
    }
  };
  const reserve = async () => {
    const release = await gate.acquire(priority());
    try {
      const reserved = (await (target.reserve as () => Promise<Record<string, unknown>>)()) as Record<
        string,
        unknown
      > & { release: () => void };
      const done = reserved.release.bind(reserved);
      reserved.release = () => {
        try {
          done();
        } finally {
          release();
        }
      };
      return reserved;
    } catch (err) {
      release();
      throw err;
    }
  };
  const overrides: Record<string | symbol, unknown> = { unsafe, file, begin, reserve };

  return new Proxy(sql, {
    apply(fn, thisArg, args) {
      return gateQuery(Reflect.apply(fn as unknown as (...a: unknown[]) => unknown, thisArg, args), gate, priority);
    },
    get(obj, prop) {
      if (Object.prototype.hasOwnProperty.call(overrides, prop)) return overrides[prop];
      return Reflect.get(obj, prop, obj);
    },
  }) as S;
}
