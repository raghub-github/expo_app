#!/usr/bin/env node
// Markdown summary of load-<mode>.json files written by load.mjs.
//   node load-summary.mjs <dir>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "load-results";
const MODES = {
  A: "A: original (main branch backend)",
  B: "B: this branch, REDIS_CACHE_ENABLED=false",
  C: "C: this branch, L2 on (REDIS_CACHE_ENABLED=true, MENU_SNAPSHOT_REDIS=true)",
  D: "D: this branch, L2 on but Redis unavailable (port refuses)",
};
const runs = readdirSync(dir)
  .filter((f) => /^load-[A-Z]\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
const f1 = (x) => (x == null ? "–" : Number(x).toFixed(1));
const f0 = (x) => (x == null ? "–" : String(Math.round(Number(x))));
const per = (x, n) => (x == null || !n ? "–" : (x / n).toFixed(2));

const out = [
  "### Load test (MOCK-BASED isolated stack on a GitHub runner)",
  "",
  "Runner numbers are **not production numbers**: one shared 4-vCPU VM runs PostgreSQL, Redis, the mocks, the",
  "backend and the load generator. Read them as a comparison of modes on one machine, one synthetic dataset",
  "and one workload. SQL statements = pg_stat_database commits + rollbacks; Redis commands = INFO commandstats.",
  "",
];
for (const r of runs) {
  out.push(`#### ${MODES[r.mode] ?? r.mode}`, "", `session: ${r.session}; ${r.connections} connections x ${r.duration} s per endpoint after ${r.warmup} warm-up requests`, "");
  out.push("| endpoint | requests | req/s | p50 ms | p95 ms | p99 ms | errors | SQL stmts | SQL/req | Redis cmds | Redis/req | CPU ms/req | RSS MB | peak RSS MB |");
  out.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const x of r.results) {
    if (x.skipped) {
      out.push(`| ${x.endpoint} | skipped: ${x.skipped} |||||||||||||`);
      continue;
    }
    out.push(
      `| ${x.endpoint} | ${x.requests} | ${f1(x.rps)} | ${f1(x.p50)} | ${f1(x.p95)} | ${f1(x.p99)} | ${x.errors ?? "–"}` +
        `${x.errors ? ` (${Object.entries(x.statuses ?? {}).filter(([s]) => s < 200 || s >= 300).map(([s, n]) => `${s}×${n}`).join(" ")})` : ""}` +
        ` | ${f0(x.sqlStatements)} | ${per(x.sqlStatements, x.requests)} | ${f0(x.redisCommands)} | ${per(x.redisCommands, x.requests)} | ${per(x.cpuMs, x.requests)} | ${f0(x.rssMb)} | ${f0(x.peakRssMb)} |`,
    );
  }
  const bad = r.results.filter((x) => x.warmupSample);
  if (bad.length) out.push("", ...bad.map((x) => `- ${x.endpoint}: first warm-up answer ${x.warmupFirstStatus}: \`${x.warmupSample.replace(/`/g, "'")}\``));
  out.push("");
}
// Side-by-side p95 and SQL/req per endpoint.
const names = [...new Set(runs.flatMap((r) => r.results.filter((x) => !x.skipped && x.requests).map((x) => x.endpoint)))];
if (runs.length > 1 && names.length) {
  out.push("#### Side by side", "", `| endpoint | ${runs.map((r) => `${r.mode} p95 ms`).join(" | ")} | ${runs.map((r) => `${r.mode} req/s`).join(" | ")} | ${runs.map((r) => `${r.mode} SQL/req`).join(" | ")} | ${runs.map((r) => `${r.mode} errors`).join(" | ")} |`);
  out.push(`|---|${runs.map(() => "---:").join("|")}|${runs.map(() => "---:").join("|")}|${runs.map(() => "---:").join("|")}|${runs.map(() => "---:").join("|")}|`);
  for (const n of names) {
    const get = (r) => r.results.find((x) => x.endpoint === n);
    out.push(
      `| ${n} | ${runs.map((r) => f1(get(r)?.p95)).join(" | ")} | ${runs.map((r) => f1(get(r)?.rps)).join(" | ")} | ${runs.map((r) => per(get(r)?.sqlStatements, get(r)?.requests)).join(" | ")} | ${runs.map((r) => get(r)?.errors ?? "–").join(" | ")} |`,
    );
  }
  out.push("");
}
process.stdout.write(out.join("\n") + "\n");
