// Lint ratchet: a site's ESLint error count per rule may not rise above the
// committed baseline. Existing debt does not fail the build; new debt does.
//
//   node scripts/ci/lint-ratchet.mjs --target <name> --report <eslint.json>
//        --baseline scripts/ci/lint-baseline/<name>.json --out <dir>
//
// <eslint.json> is ESLint's JSON formatter output (eslint --format json, or
// next lint --format json). Writes <dir>/lint-counts.json (same shape as the
// baseline, so a lowered count can be committed as the new baseline) and
// <dir>/lint-ratchet.md (the table that goes into the job summary).
// Exit 1 if any rule's error count is above its baseline (a rule missing from
// the baseline counts as 0), if the report is missing or unreadable, or if no
// baseline is committed. Warnings are counted and shown, never gated.
// Prints rule ids and counts only: no file contents, no environment values.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const target = opt("target");
const reportPath = opt("report");
const baselinePath = opt("baseline");
const outDir = opt("out") ?? ".";
if (!target || !reportPath || !baselinePath) {
  console.error("usage: lint-ratchet.mjs --target <name> --report <eslint.json> --baseline <file> [--out <dir>]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const fail = (msg, md) => {
  console.error(`::error::lint ratchet (${target}): ${msg}`);
  writeFileSync(join(outDir, "lint-ratchet.md"), md ?? `#### lint ratchet: ${target}\n\nFAILED: ${msg}\n`);
  process.exit(1);
};

let report;
try {
  report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (!Array.isArray(report)) throw new Error("not an ESLint JSON report (expected an array)");
} catch (e) {
  fail(`no readable ESLint report at ${reportPath}: ${String(e?.message ?? e).slice(0, 200)}`);
}

const NO_RULE = "(no rule id: parse or config error)";
const rules = {};
let files = 0;
let errors = 0;
let warnings = 0;
for (const f of report) {
  files++;
  for (const m of f.messages ?? []) {
    const id = m.ruleId ?? NO_RULE;
    const r = (rules[id] ??= { errors: 0, warnings: 0 });
    if (m.severity === 2 || m.fatal) {
      r.errors++;
      errors++;
    } else {
      r.warnings++;
      warnings++;
    }
  }
}
const sortedRules = Object.fromEntries(Object.entries(rules).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const counts = { target, files, errors, warnings, rules: sortedRules };
writeFileSync(join(outDir, "lint-counts.json"), JSON.stringify(counts, null, 2) + "\n");

if (!existsSync(baselinePath)) {
  fail(
    `no baseline committed at ${baselinePath}. This run's counts are in lint-counts.json (job artifact): review and commit them as the baseline.`,
  );
}
const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const base = baseline.rules ?? {};

const ids = [...new Set([...Object.keys(base), ...Object.keys(rules)])].sort();
const rows = [];
const raised = [];
const lowered = [];
for (const id of ids) {
  const b = base[id]?.errors ?? 0;
  const n = rules[id]?.errors ?? 0;
  if (n > b) raised.push({ id, b, n });
  else if (n < b) lowered.push({ id, b, n });
  rows.push({ id, b, n, w: rules[id]?.warnings ?? 0, bw: base[id]?.warnings ?? 0 });
}

const cell = (s) => String(s).replace(/\|/g, "\\|");
const md = [];
md.push(`#### lint ratchet: ${target}`);
md.push("");
md.push(`errors ${errors} (baseline ${baseline.errors ?? "?"}), warnings ${warnings} (baseline ${baseline.warnings ?? "?"}), files linted ${files}`);
md.push("");
md.push(
  raised.length
    ? `**FAILED**: error count rose for ${raised.length} rule(s): ${raised.map((r) => `\`${cell(r.id)}\` ${r.b} → ${r.n}`).join(", ")}`
    : lowered.length
      ? `pass; ${lowered.length} rule(s) went down (${lowered.map((r) => `\`${cell(r.id)}\` ${r.b} → ${r.n}`).join(", ")}): commit lint-counts.json from the artifact as the new baseline to keep the gain`
      : "pass; no rule's error count changed",
);
md.push("");
md.push("<details><summary>Errors and warnings per rule</summary>", "");
md.push("| rule | errors (baseline) | errors now | change | warnings now |", "|---|---:|---:|---:|---:|");
for (const r of rows.sort((x, y) => y.n - x.n || (x.id < y.id ? -1 : 1))) {
  const d = r.n - r.b;
  md.push(`| \`${cell(r.id)}\` | ${r.b} | ${r.n} | ${d > 0 ? `+${d}` : d} | ${r.w} |`);
}
md.push("", "</details>", "");
const text = md.join("\n");
writeFileSync(join(outDir, "lint-ratchet.md"), text);
console.log(text);
if (raised.length) {
  console.error(`::error::lint ratchet (${target}): error count rose for ${raised.map((r) => `${r.id} ${r.b}->${r.n}`).join(", ")}`);
  process.exit(1);
}
