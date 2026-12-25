#!/usr/bin/env node
// Summarise node:test results as Markdown (for $GITHUB_STEP_SUMMARY).
//
//   node scripts/ci/junit-summary.mjs --title "Backend unit" [--json out.json] [--root <dir>] a.ndjson|a.xml ...
//
// Inputs: NDJSON from scripts/ci/node-test-ndjson-reporter.mjs (preferred: it
// names the file of every test) or node:test JUnit XML (no file names). Counts
// leaf tests (describe blocks are not counted), failures (cancelled tests are
// counted as failures and shown separately), skips; lists failing files and
// every failure with the first line of its message. Reads only the files it is
// given; never prints environment variables.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { relative, isAbsolute } from "node:path";

const args = process.argv.slice(2);
let title = "Test results";
let jsonOut = "";
let root = process.cwd();
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--title") title = args[++i];
  else if (args[i] === "--json") jsonOut = args[++i];
  else if (args[i] === "--root") root = args[++i];
  else files.push(args[i]);
}

const unescape = (s) =>
  String(s ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");

const rel = (f) => (f && isAbsolute(f) ? relative(root, f).replace(/\\/g, "/") : f || "");

const totals = { reports: 0, tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
const failures = [];
const hookFailures = [];
const missing = [];

function addResult(x) {
  if (x.r === "hook") {
    hookFailures.push({ file: rel(x.file), name: x.name ?? "", kind: x.kind ?? "", message: x.error ?? "" });
    return;
  }
  totals.tests++;
  if (x.r === "pass") totals.pass++;
  else if (x.r === "skip") totals.skipped++;
  else if (x.r === "todo") totals.todo++;
  else {
    totals.fail++;
    if (x.kind === "cancelledByParent" || x.kind === "cancelledBySignal") totals.cancelled++;
    failures.push({ file: rel(x.file), name: x.name ?? "", kind: x.kind ?? "", message: x.error ?? "" });
  }
}

for (const f of files) {
  if (!existsSync(f)) {
    missing.push(f);
    continue;
  }
  totals.reports++;
  const text = readFileSync(f, "utf8");
  if (f.endsWith(".ndjson")) {
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        addResult(JSON.parse(line));
      } catch {
        /* a partial last line from a killed run */
      }
    }
    continue;
  }
  // JUnit: attributes are parsed as name="value" pairs (values may contain '>').
  const re = /<testcase((?:\s+[A-Za-z_:][-\w:.]*="[^"]*")*)\s*(\/>|>([\s\S]*?)<\/testcase>)/g;
  let m;
  while ((m = re.exec(text))) {
    const head = m[1];
    const body = m[3] ?? "";
    const attr = (n) => {
      const a = new RegExp(`\\s${n}="([^"]*)"`).exec(head);
      return a ? unescape(a[1]) : "";
    };
    if (/<failure\b|<error\b/.test(body)) {
      const fm = /<(?:failure|error)\b((?:\s+[A-Za-z_:][-\w:.]*="[^"]*")*)\s*\/?>([\s\S]*?)(?:<\/(?:failure|error)>|$)/.exec(body);
      const msgAttr = fm ? /\smessage="([^"]*)"/.exec(fm[1]) : null;
      const message = unescape(msgAttr?.[1] || fm?.[2] || "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
      addResult({ r: "fail", file: attr("file"), name: attr("name"), error: message });
    } else if (/<skipped\b/.test(body)) addResult({ r: "skip" });
    else addResult({ r: "pass" });
  }
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 300);
const out = [`### ${title}`, ""];
out.push("| reports | tests | pass | fail | of which cancelled | skipped | todo |");
out.push("|---:|---:|---:|---:|---:|---:|---:|");
out.push(
  `| ${totals.reports} | ${totals.tests} | ${totals.pass} | ${totals.fail} | ${totals.cancelled} | ${totals.skipped} | ${totals.todo} |`,
);
if (missing.length) out.push("", `Missing reports: ${missing.map((x) => `\`${x}\``).join(", ")}`);
if (failures.length) {
  const byFile = new Map();
  for (const x of failures) {
    const k = x.file || "(file not recorded)";
    const e = byFile.get(k) ?? { n: 0, first: "" };
    e.n++;
    if (!e.first && x.kind !== "cancelledByParent") e.first = `${x.name}: ${x.message}`;
    byFile.set(k, e);
  }
  for (const h of hookFailures) {
    const e = byFile.get(h.file || "(file not recorded)");
    if (e && !e.first) e.first = `${h.name} (${h.kind}): ${h.message}`;
  }
  out.push("", "Failing files:", "", "| file | failed tests | first failure |", "|---|---:|---|");
  for (const [k, e] of byFile) out.push(`| \`${cell(k)}\` | ${e.n} | ${cell(e.first)} |`);
  out.push("", "<details><summary>Every failure</summary>", "", "| # | file | test | kind | first line |", "|---:|---|---|---|---|");
  failures.slice(0, 300).forEach((x, i) =>
    out.push(`| ${i + 1} | \`${cell(x.file)}\` | ${cell(x.name)} | ${cell(x.kind)} | ${cell(x.message)} |`),
  );
  out.push("", "</details>");
}
if (hookFailures.length) {
  out.push("", "Describe blocks that failed for their own reason (a before/after hook; not counted as tests):", "");
  out.push("| file | describe | kind | first line |", "|---|---|---|---|");
  for (const h of hookFailures) out.push(`| \`${cell(h.file)}\` | ${cell(h.name)} | ${cell(h.kind)} | ${cell(h.message)} |`);
}
out.push("");
process.stdout.write(out.join("\n") + "\n");
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ title, totals, failures, hookFailures, missing }, null, 2));
