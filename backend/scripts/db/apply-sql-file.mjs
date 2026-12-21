// Apply one SQL migration file as a single transaction.
//
//   node scripts/db/apply-sql-file.mjs --file drizzle/0661_cache_versions_commission.sql \
//        [--env-file .env.prod-access.local] [--yes]
//
// The whole file is sent as ONE simple-protocol query. PostgreSQL runs a
// multi-statement simple query as one implicit transaction on one server
// connection, so:
//   - a failure leaves nothing half-applied;
//   - the file's SET lock_timeout / statement_timeout apply to its DDL even
//     through a transaction-mode pooler (separate statements could each land
//     on a different server connection).
// Files must not contain their own BEGIN/COMMIT or CONCURRENTLY.
//
// A non-local target needs --yes. The connection string is never printed:
// only the host class and port.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const postgres = require("postgres");

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function readEnvFile(path) {
  const out = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

const redact = (s) => String(s).replace(/postgres(ql)?:\/\/[^\s'"]+/g, "<redacted>");

const file = arg("--file");
if (!file) {
  console.error("usage: node scripts/db/apply-sql-file.mjs --file <sql> [--env-file <path>] [--yes]");
  process.exit(2);
}
const envFile = arg("--env-file");
const url = envFile ? readEnvFile(resolve(envFile)).DATABASE_URL : process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (environment or --env-file).");
  process.exit(2);
}

const body = readFileSync(resolve(file), "utf8");
if (/\bCONCURRENTLY\b/i.test(body.replace(/--[^\n]*/g, ""))) {
  console.error("refusing: CONCURRENTLY cannot run inside a transaction; apply that file statement by statement.");
  process.exit(2);
}
if (/^\s*(BEGIN|COMMIT|START\s+TRANSACTION)\b/im.test(body.replace(/--[^\n]*/g, "").replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, ""))) {
  console.error("refusing: the file has its own transaction control.");
  process.exit(2);
}

let host = "";
let port = "";
try {
  const u = new URL(url);
  host = u.hostname;
  port = u.port || "5432";
} catch {
  console.error("DATABASE_URL is not a valid URL.");
  process.exit(2);
}
const local = ["localhost", "127.0.0.1", "::1"].includes(host);
const target = local ? `local:${port}` : `remote${/pooler/.test(host) ? " pooler" : ""}:${port}`;
if (!local && !process.argv.includes("--yes")) {
  console.error(`refusing: ${target} is not local; pass --yes to apply ${file} there.`);
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 15, onnotice: () => undefined });
const t0 = performance.now();
try {
  await sql.unsafe(body).simple();
  console.log(`applied ${file} on ${target} in ${Math.round(performance.now() - t0)} ms`);
} catch (err) {
  const e = err;
  console.error(`FAILED ${file} on ${target} after ${Math.round(performance.now() - t0)} ms: ${e.code ?? ""} ${redact(e.message)}`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
