/**
 * Tolerated ("soft") writes that cannot poison the caller's transaction.
 *
 * PostgreSQL aborts a transaction on the first error: every later statement fails with
 * 25P02 ("current transaction is aborted") until ROLLBACK, whether or not the error was
 * caught in JavaScript. A `try { await tx.execute(...) } catch {}` that "tolerates" a
 * missing table therefore only moves the failure to the next statement of the order.
 *
 * `runTolerating` runs the write in a savepoint when `db` is a drizzle transaction, or in
 * a short transaction of its own when it is the plain database, so a tolerated error is
 * rolled back on its own and the caller's transaction stays usable. Any error whose code
 * is not tolerated is rethrown unchanged.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

type Db = PostgresJsDatabase<Record<string, unknown>>;

const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * SQLSTATE of a PostgreSQL error. drizzle 0.45 wraps driver errors in a DrizzleQueryError
 * whose own `code` is unset and whose `cause` is the postgres.js error, so `err.code` alone
 * never matches; this follows `cause` a few levels. Node/network codes (ECONNRESET, ...)
 * are not SQLSTATEs and give undefined.
 */
export function pgErrorCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e != null && typeof e === "object"; depth += 1) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && SQLSTATE.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

export type ToleratedResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; error: unknown };

/**
 * Run `fn` in a savepoint (inside a transaction) or its own transaction (plain database).
 * `fn` must issue its statements on the `scope` it is given, not on `db`.
 *
 * - success: committed with the caller's transaction (savepoint released), `{ ok: true }`;
 * - error with a code in `tolerated`: rolled back to the savepoint, `{ ok: false, code }`;
 * - any other error: rolled back to the savepoint and rethrown.
 */
export async function runTolerating<T>(
  db: Db,
  tolerated: readonly string[],
  fn: (scope: Db) => Promise<T>
): Promise<ToleratedResult<T>> {
  try {
    const value = await db.transaction(async (scope) => fn(scope as unknown as Db));
    return { ok: true, value };
  } catch (error) {
    const code = pgErrorCode(error);
    if (code !== undefined && tolerated.includes(code)) return { ok: false, code, error };
    throw error;
  }
}
