/**
 * Child process for src/db/postgres-js-closed-connection.pg.test.ts (U-31).
 * A drizzle transaction (postgres.js sql.begin underneath) with the backend's
 * client options, through the parent's TCP proxy; the parent drops every
 * connection once the transaction is open ("IN-TX").
 *   argv: <database url> <drizzle|queued|between>
 *   drizzle  the transaction alone; afterwards the same pool runs a query
 *   queued   also queues a plain query behind the transaction (pool of 1):
 *            the pool reconnects the slot for it while the transaction scope
 *            is still unwinding
 *   between  the connection drops while the transaction's code is between two
 *            statements (awaiting something else); its next statement must fail
 *            with CONNECTION_CLOSED and leave the slot reconnectable. Revision 1
 *            of the patch moved the closed connection out of the pool here, so
 *            the query after the transaction waited forever ("AFTER timeout").
 * U31_POSTGRES_MODULE=<path to a postgres.js package> loads another copy
 * (pristine or sabotaged) instead of the installed one; local evidence only.
 * Exit 3 = uncaught exception (the backend's handler shuts down on it).
 */
import { pathToFileURL } from "node:url";
import path from "node:path";
import { sql as dsql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import type postgresType from "postgres";

const [url, scenario] = process.argv.slice(2);
if (!url || !scenario) throw new Error("usage: <url> <drizzle|queued|between>");
process.on("uncaughtException", (e) => {
  console.log("UNCAUGHT", (e as Error).name, (e as Error).message);
  process.exit(3);
});
process.on("unhandledRejection", (e) => {
  console.log("UNHANDLED", (e as { code?: string }).code ?? (e as Error).message);
});

const override = process.env.U31_POSTGRES_MODULE;
const mod = override
  ? await import(pathToFileURL(path.join(override, "src", "index.js")).href)
  : await import("postgres");
const postgres = mod.default as typeof postgresType;

const codeOf = (e: unknown): string => {
  const x = e as { code?: string; cause?: { code?: string }; message?: string };
  return x?.code ?? x?.cause?.code ?? x?.message ?? String(e);
};

// The backend's client options (src/db/client.ts), with a pool of 1.
const sql = postgres(url, {
  max: 1,
  idle_timeout: 30,
  max_lifetime: 600,
  connect_timeout: 5,
  keep_alive: 10,
  connection: {
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
    lock_timeout: 8_000,
    application_name: "gm-u31-test",
  },
  prepare: false,
  fetch_types: true,
  onnotice: () => undefined,
});
const db = drizzle(sql);

let queued: Promise<void> | null = null;
let late: Promise<void> | null = null;
try {
  await db.transaction(async (tx) => {
    await tx.execute(dsql`select 1`);
    if (scenario === "between") {
      console.log("IN-TX");
      // No statement in flight while the parent drops the connection (200 ms after IN-TX).
      late = (async () => {
        await new Promise((r) => setTimeout(r, 1_500));
        try {
          await tx.execute(dsql`select 4`);
          console.log("LATE ran");
        } catch (e) {
          console.log("LATE failed", codeOf(e));
        }
      })();
      await late;
      return;
    }
    if (scenario === "queued") {
      queued = sql`select 3 as three`.then(
        (r) => console.log("QUEUED ok", r[0]?.three),
        (e) => console.log("QUEUED failed", codeOf(e)),
      );
    }
    console.log("IN-TX");
    await tx.execute(dsql`select pg_sleep(5)`);
  });
  console.log("TX committed");
} catch (e) {
  console.log("TX failed", codeOf(e));
}
if (queued) await queued;
if (late) await late;
await new Promise((r) => setTimeout(r, 800));
try {
  const r = await Promise.race([
    db.execute(dsql`select 2 as two`),
    // Not unref'd: with the pool's only slot lost nothing else holds the event loop,
    // and the process would exit before saying why.
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 10_000)),
  ]);
  console.log("AFTER ok", (r as unknown as Array<{ two: number }>)[0]?.two);
} catch (e) {
  console.log((e as Error).message === "timeout" ? "AFTER timeout" : "AFTER failed", codeOf(e));
}
console.log("SURVIVED");
await sql.end({ timeout: 1 }).catch(() => undefined);
process.exit(0);
