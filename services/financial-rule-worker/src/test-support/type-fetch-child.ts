/**
 * Child process for process-safety.pg.test.ts: one query through the fault
 * proxy, then report whether the process is still alive.
 *   argv: <database url> <fetch_types 0|1> <safety net 0|1>
 */
import postgres from "postgres";
import { installProcessSafetyNet } from "../process-safety.js";

const [url, fetchTypes, handler] = process.argv.slice(2);
if (!url) throw new Error("url required");
if (handler === "1") {
  installProcessSafetyNet({
    warn: (...a: unknown[]) => console.log("SAFETY-WARN", JSON.stringify(a)),
    error: (...a: unknown[]) => console.log("SAFETY-ERROR", JSON.stringify(a)),
  });
}
const sql = postgres(url, { max: 1, fetch_types: fetchTypes === "1", connect_timeout: 5, prepare: false, onnotice: () => undefined });
try {
  const r = await sql`SELECT 1 AS one`;
  console.log("QUERY ok", r[0]?.one);
} catch (e) {
  console.log("QUERY failed", (e as { code?: string }).code ?? (e as Error).message);
}
await new Promise((r) => setTimeout(r, 500));
console.log("SURVIVED");
await sql.end({ timeout: 1 }).catch(() => undefined);
process.exit(0);
