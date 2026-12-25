#!/usr/bin/env node
/**
 * Runs one or more node:test files N times in a row and keeps everything:
 * each run's full output, its exit code and duration, and (for the wallet
 * harness) its diagnostics file. A failure is never lost to a scrolled
 * terminal, and a run that hangs past --timeout-ms is killed and recorded as a
 * failure, not skipped.
 *
 * Usage (from backend/, against a LOCAL database only — the tests refuse others):
 *   DB_INTEGRATION_URL=postgres://gatimitra:dev@127.0.0.1:5433/gatimitra \
 *   node scripts/test/repeat-pg-test.mjs --runs 20 [--out <dir>] [--timeout-ms 900000] [--stop-on-fail] \
 *     src/lib/rider-wallet-concurrency.pg.test.ts [more files, run in sequence each time]
 *
 * Output: <out>/run-<n>.log, <out>/run-<n>-diag/ (WALLET_DIAG_DIR), <out>/summary.json.
 * Exit code 1 if any run failed or timed out.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, createWriteStream } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const files = [];
const opt = { runs: 10, out: "", timeoutMs: 15 * 60_000, stopOnFail: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--runs") opt.runs = Math.max(1, Number(args[++i]) || 1);
  else if (a === "--out") opt.out = args[++i];
  else if (a === "--timeout-ms") opt.timeoutMs = Math.max(10_000, Number(args[++i]) || opt.timeoutMs);
  else if (a === "--stop-on-fail") opt.stopOnFail = true;
  else files.push(a);
}
if (!files.length) {
  console.error("usage: node scripts/test/repeat-pg-test.mjs --runs N [--out DIR] [--timeout-ms MS] [--stop-on-fail] <test files…>");
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = resolve(opt.out || join("..", "test-results", `repeat-${stamp}`));
mkdirSync(out, { recursive: true });

function runOnce(n) {
  return new Promise((done) => {
    const diagDir = join(out, `run-${n}-diag`);
    const logPath = join(out, `run-${n}.log`);
    const log = createWriteStream(logPath);
    const t0 = Date.now();
    const child = spawn(
      process.execPath,
      ["--import", "tsx/esm", "--experimental-test-module-mocks", "--test", "--test-concurrency=1", "--test-reporter=spec", ...files],
      { env: { ...process.env, WALLET_DIAG_DIR: diagDir }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let text = "";
    const onData = (b) => {
      log.write(b);
      text += b.toString();
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opt.timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      log.end();
      const num = (label) => Number((text.match(new RegExp(`ℹ ${label} (\\d+)`)) ?? [])[1] ?? NaN);
      const failedTests = [...text.matchAll(/^\s*✖ (.+?) \(\d/gm)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) === i);
      const violations = [...text.matchAll(/^\[wallet-harness\] VIOLATION (.*)$/gm)].map((m) => m[1].slice(0, 4_000));
      const errorLines = text.split(/\r?\n/).filter((l) => /AssertionError|Error:|error:|ERR_|refusing/.test(l)).slice(0, 12);
      let diagFiles = [];
      try {
        diagFiles = readdirSync(diagDir).map((f) => join(diagDir, f));
      } catch {
        // no diagnostics written (test skipped or crashed before setup)
      }
      done({
        run: n,
        exitCode: code,
        timedOut,
        ms: Date.now() - t0,
        tests: num("tests"),
        pass: num("pass"),
        fail: num("fail"),
        ok: code === 0 && !timedOut,
        failedTests,
        violations,
        errorLines,
        log: logPath,
        diagFiles,
      });
    });
  });
}

const results = [];
for (let n = 1; n <= opt.runs; n++) {
  const r = await runOnce(n);
  results.push(r);
  console.log(
    `run ${n}/${opt.runs}: ${r.ok ? "pass" : r.timedOut ? "TIMEOUT" : "FAIL"} ` +
      `(${r.pass}/${r.tests} tests, ${Math.round(r.ms / 1000)} s)${r.failedTests.length ? ` failed: ${r.failedTests.join(" | ")}` : ""}`,
  );
  if (!r.ok && opt.stopOnFail) break;
}

// Pull each failed run's recorded errors from its diagnostics, so the summary
// answers "what failed" without opening the logs.
for (const r of results.filter((x) => !x.ok)) {
  r.recordedErrors = [];
  for (const f of r.diagFiles) {
    try {
      const d = JSON.parse(readFileSync(f, "utf8"));
      for (const t of d.tests ?? []) {
        if (!t.passed || t.invariants !== "ok") r.recordedErrors.push({ test: t.name, error: t.error ?? null, invariants: t.invariants });
      }
      r.databaseCounters = { start: d.database?.start ?? null, end: d.database?.end ?? null };
    } catch {
      // unreadable diagnostics are reported by their absence
    }
  }
}

const summary = {
  files,
  startedAt: stamp,
  runs: results.length,
  passed: results.filter((r) => r.ok).length,
  failed: results.filter((r) => !r.ok).length,
  timedOut: results.filter((r) => r.timedOut).length,
  durationsSec: results.map((r) => Math.round(r.ms / 1000)),
  failures: results.filter((r) => !r.ok),
};
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`\n${summary.passed}/${summary.runs} runs passed; ${summary.failed} failed (${summary.timedOut} timed out). Summary: ${join(out, "summary.json")}`);
process.exit(summary.failed ? 1 : 0);
