/**
 * Child process for process-safety.pg.test.ts: start a transaction through the
 * fault proxy, announce it, and let the parent drop the connection mid-statement.
 *   argv: <database url> <begin|helper>
 *   begin  = postgres.js sql.begin() (what drizzle's db.transaction uses)
 *   helper = inTransaction() from process-safety.ts (what the workers use)
 */
import postgres from "postgres";
import { inTransaction } from "../process-safety.js";

const [url, mode] = process.argv.slice(2);
if (!url) throw new Error("url required");
process.on("uncaughtException", (e) => {
  console.log("UNCAUGHT", (e as Error).name, (e as Error).message);
  process.exit(3);
});
const sql = postgres(url, { max: 1, fetch_types: false, connect_timeout: 5, prepare: false, onnotice: () => undefined });
const body = async (tx: postgres.TransactionSql | postgres.ReservedSql) => {
  await tx`SELECT 1`;
  console.log("IN-TX");
  await tx`SELECT pg_sleep(5)`;
};
try {
  if (mode === "begin") await sql.begin((tx) => body(tx));
  else await inTransaction(sql, { statement_timeout: "10000" }, body);
  console.log("TX committed");
} catch (e) {
  console.log("TX failed", (e as { code?: string }).code ?? (e as Error).message);
}
await new Promise((r) => setTimeout(r, 800));
// The pool still works afterwards (a fresh connection).
try {
  const r = await sql`SELECT 2 AS two`;
  console.log("AFTER ok", r[0]?.two);
} catch (e) {
  console.log("AFTER failed", (e as { code?: string }).code ?? (e as Error).message);
}
console.log("SURVIVED");
await sql.end({ timeout: 1 }).catch(() => undefined);
process.exit(0);
