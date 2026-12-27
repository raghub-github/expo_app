#!/usr/bin/env node
/**
 * Two postgres.js 3.4.9 defects (3.4.11 has the same code; 4.x is a rewrite).
 *
 * U-33: sql.reserve() never resolves when it is what opens a connection and
 * fetch_types is false (the workers' setting, U-28): ReadyForQuery returns
 * before handing the new connection to the pool, which is what resolves the
 * waiting reserve (with fetch_types on, the type lookup's ReadyForQuery does
 * it). Every batch that starts on a cold pool slot (start, after idle_timeout,
 * after a reconnect) hangs. Edit 5 below falls through to the pool hand-off.
 *
 * U-31: postgres.js writes to a closed connection.
 *
 * When a connection drops inside sql.begin() (drizzle's db.transaction), the
 * transaction scope sends ROLLBACK on that connection after it closed:
 * execute() buffers it and schedules a write, the write runs against a null
 * socket and throws an UNCAUGHT TypeError ("Cannot read properties of null
 * (reading 'write')"). A process that exits on uncaught exceptions (the
 * backend) restarts; one that survives keeps the stale buffer and timer, so
 * that pool slot never sends its startup message again (CONNECT_TIMEOUT
 * forever). 3.4.11 has the same code; 4.x is a rewrite.
 *
 * The patch (guarded lines, every module variant: cjs, src, cf):
 *   index.js, begin():
 *   1. once the pool reports the transaction's connection closed, the scope
 *      sends no ROLLBACK / ROLLBACK TO on it (the transaction is already gone
 *      server-side; the caller already got CONNECTION_CLOSED). This also
 *      covers a slot the pool is already reconnecting for queued queries,
 *      where a late ROLLBACK would reach the new socket ahead of its startup
 *      message.
 *   connection.js (defence for any other query on a closed connection):
 *   2. execute(): no socket -> the query fails at once with CONNECTION_CLOSED,
 *      and execute() answers true. Its callers in a reserve() or a begin()
 *      scope do `c.execute(q) || move(c, full)`: a falsy answer moved the
 *      closed connection out of the pool's `closed` queue into `full`, where
 *      nothing ever reconnects it (a slot lost for good; with max 1 the next
 *      query waited forever). Seen 2026-12-26 when a reserved connection was
 *      terminated between two statements (outbox-relay test). Revision 2 of
 *      this edit (marker "gatimitra U-31r2"); a tree with revision 1 is
 *      upgraded in place.
 *   3. nextWrite(): no socket -> drop the buffer instead of throwing.
 *   4. closed(): clear the buffer and the write timer, so a reconnect starts clean.
 *   5. (U-33) ReadyForQuery: a connection opened for a reserve is handed to the
 *      pool like any other (fetch_types off); nothing else changes.
 * Nothing changes while the connection is alive.
 *
 * Usage (repo root, after `npm ci`; the images and CI install with
 * --ignore-scripts, so this runs as its own step):
 *   node scripts/patches/apply-postgres-js-patch.mjs [--check] [node_modules/postgres ...]
 * Idempotent. Exits 1 if a target is a version or text it does not know
 * (re-verify U-31 before upgrading postgres.js), or with --check if unpatched.
 */
import fs from "node:fs";
import path from "node:path";

const SUPPORTED = new Set(["3.4.9"]);
const MARK = "gatimitra U-31";
const MARK_R2 = "gatimitra U-31r2";
const EXECUTE_HEAD =
  "  function execute(q) {\n" +
  "    if (terminated)\n" +
  "      return queryError(q, Errors.connection('CONNECTION_DESTROYED', options))\n";

const CONNECTION_EDITS = [
  {
    // A tree patched with revision 1 of the execute() guard: upgrade it in place.
    name: "execute() guard, revision 1 -> 2",
    optional: true,
    from:
      EXECUTE_HEAD +
      "\n" +
      `    if (!socket) // ${MARK}: never write to a closed connection\n` +
      "      return queryError(q, Errors.connection('CONNECTION_CLOSED', options))\n",
    to:
      EXECUTE_HEAD +
      "\n" +
      `    if (!socket) // ${MARK_R2}: never write to a closed connection; true keeps it in \`closed\`\n` +
      "      return (queryError(q, Errors.connection('CONNECTION_CLOSED', options)), true)\n",
  },
  {
    name: "execute() refuses a closed connection",
    from: EXECUTE_HEAD,
    to:
      EXECUTE_HEAD +
      "\n" +
      `    if (!socket) // ${MARK_R2}: never write to a closed connection; true keeps it in \`closed\`\n` +
      "      return (queryError(q, Errors.connection('CONNECTION_CLOSED', options)), true)\n",
  },
  {
    name: "nextWrite() without a socket drops the buffer",
    from: "  function nextWrite(fn) {\n    const x = socket.write(chunk, fn)\n",
    to:
      "  function nextWrite(fn) {\n" +
      `    if (!socket) // ${MARK}\n` +
      "      return (chunk = nextWriteTimer = null, false)\n" +
      "    const x = socket.write(chunk, fn)\n",
  },
  {
    name: "closed() clears the write buffer and timer",
    from: "    incomings = null\n    clearImmediate(nextWriteTimer)\n    socket.removeListener('data', data)\n",
    to:
      "    incomings = null\n" +
      "    clearImmediate(nextWriteTimer)\n" +
      `    nextWriteTimer = chunk = null // ${MARK}: no stale write survives a close\n` +
      "    socket.removeListener('data', data)\n",
  },
  {
    name: "a connection opened for reserve() is handed to the pool (U-33)",
    from:
      "      initial && !initial.reserve && execute(initial)\n" +
      "      options.shared.retries = retries = 0\n" +
      "      initial = null\n" +
      "      return\n" +
      "    }\n",
    to:
      "      const reserving = !!(initial && initial.reserve) // gatimitra U-33: hand it to the pool below\n" +
      "      initial && !initial.reserve && execute(initial)\n" +
      "      options.shared.retries = retries = 0\n" +
      "      initial = null\n" +
      "      if (!reserving)\n" +
      "        return\n" +
      "    }\n",
  },
];

const INDEX_EDITS = [
  {
    name: "begin() remembers that its connection closed",
    from: "    let savepoints = 0\n      , connection\n      , prepare = null\n",
    to:
      "    let savepoints = 0\n" +
      "      , connection\n" +
      "      , prepare = null\n" +
      `      , lost = false // ${MARK}: the connection closed inside this transaction\n`,
  },
  {
    name: "begin() marks the connection lost when the pool reports the close",
    from: "        new Promise((_, reject) => connection.onclose = reject)\n",
    to: `        new Promise((_, reject) => connection.onclose = (e) => (lost = true, reject(e))) // ${MARK}\n`,
  },
  {
    name: "scope() sends no ROLLBACK on a lost connection",
    from: "      } catch (e) {\n        await (name\n",
    to: `      } catch (e) {\n        lost || await (name // ${MARK}: no ROLLBACK on a closed connection\n`,
  },
];

const VARIANTS = [
  ["cjs/src/index.js", INDEX_EDITS],
  ["src/index.js", INDEX_EDITS],
  ["cf/src/index.js", INDEX_EDITS],
  ["cjs/src/connection.js", CONNECTION_EDITS],
  ["src/connection.js", CONNECTION_EDITS],
  ["cf/src/connection.js", CONNECTION_EDITS],
];

function patchFile(file, edits, check) {
  const raw = fs.readFileSync(file, "utf8");
  const crlf = raw.includes("\r\n");
  let s = crlf ? raw.replace(/\r\n/g, "\n") : raw;
  let applied = 0;
  for (const e of edits) {
    if (s.includes(e.to)) continue;
    const n = s.split(e.from).length - 1;
    if (n === 0 && e.optional) continue;
    if (n !== 1) throw new Error(`${file}: "${e.name}": expected the original text once, found ${n}`);
    if (check) throw new Error(`${file}: not patched ("${e.name}")`);
    s = s.replace(e.from, e.to);
    applied++;
  }
  if (applied) fs.writeFileSync(file, crlf ? s.replace(/\n/g, "\r\n") : s);
  return applied;
}

function patchPackage(dir, check) {
  const pkgFile = path.join(dir, "package.json");
  if (!fs.existsSync(pkgFile)) throw new Error(`${dir}: no postgres.js package here`);
  const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
  if (pkg.name !== "postgres") throw new Error(`${dir}: package is ${pkg.name}, not postgres`);
  if (!SUPPORTED.has(pkg.version)) {
    throw new Error(
      `${dir}: postgres.js ${pkg.version} is not a version this patch was verified on (${[...SUPPORTED].join(", ")}). ` +
        "Re-verify U-31 and U-33 (docs/redis-integration/REDIS_UNRESOLVED_ISSUES.md) and update this script.",
    );
  }
  let files = 0;
  let applied = 0;
  for (const [v, edits] of VARIANTS) {
    const f = path.join(dir, v);
    if (!fs.existsSync(f)) continue;
    files++;
    applied += patchFile(f, edits, check);
  }
  if (!fs.existsSync(path.join(dir, "src/index.js")) || !fs.existsSync(path.join(dir, "cjs/src/index.js"))) {
    throw new Error(`${dir}: expected src/ and cjs/src/ module variants`);
  }
  return { version: pkg.version, files, applied };
}

const args = process.argv.slice(2);
const check = args.includes("--check");
const targets = args.filter((a) => a !== "--check");
if (targets.length === 0) targets.push("node_modules/postgres");

let failed = false;
for (const t of targets) {
  try {
    const r = patchPackage(path.resolve(t), check);
    console.log(
      `[postgres.js U-31/U-33] ${t} ${r.version}: ${r.applied ? `${r.applied} edit(s) applied` : "already patched"} (${r.files} file(s))`,
    );
  } catch (e) {
    failed = true;
    console.error(`[postgres.js U-31/U-33] ${(e instanceof Error ? e.message : String(e))}`);
  }
}
process.exit(failed ? 1 : 0);
