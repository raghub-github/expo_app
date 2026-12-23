#!/usr/bin/env node
// Summarise node:test JUnit reports as Markdown (for $GITHUB_STEP_SUMMARY).
//
//   node scripts/ci/junit-summary.mjs --title "Backend unit" [--json out.json] a.xml [b.xml ...]
//
// Counts leaf test cases (describe blocks are <testsuite> elements and are not
// counted), failures and skips, and lists every failure with its file (when the
// reporter records one) and the first line of its message. No dependencies; it
// only reads the files it is given and never prints environment variables.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
let title = "Test results";
let jsonOut = "";
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--title") title = args[++i];
  else if (args[i] === "--json") jsonOut = args[++i];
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

const attr = (head, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(head);
  return m ? unescape(m[1]) : "";
};

const totals = { files: 0, tests: 0, pass: 0, fail: 0, skipped: 0 };
const failures = [];
const missing = [];

for (const f of files) {
  if (!existsSync(f)) {
    missing.push(f);
    continue;
  }
  totals.files++;
  const xml = readFileSync(f, "utf8");
  // <testcase ...> either self-closing or with a body up to </testcase>.
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  let m;
  while ((m = re.exec(xml))) {
    const head = m[1];
    const body = m[3] ?? "";
    totals.tests++;
    if (/<failure\b/.test(body) || /<error\b/.test(body)) {
      totals.fail++;
      const fm = /<(?:failure|error)\b([^>]*)>?([\s\S]*?)(?:<\/(?:failure|error)>|$)/.exec(body);
      const message = unescape(attr(fm?.[1] ?? "", "message") || (fm?.[2] ?? "")).trim();
      failures.push({
        report: f,
        file: attr(head, "file"),
        name: attr(head, "name"),
        classname: attr(head, "classname"),
        message: message.split("\n").find((l) => l.trim()) ?? "",
      });
    } else if (/<skipped\b/.test(body)) {
      totals.skipped++;
    } else {
      totals.pass++;
    }
  }
}

const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 300);
const out = [];
out.push(`### ${title}`);
out.push("");
out.push("| reports | tests | pass | fail | skipped |");
out.push("|---:|---:|---:|---:|---:|");
out.push(`| ${totals.files} | ${totals.tests} | ${totals.pass} | ${totals.fail} | ${totals.skipped} |`);
if (missing.length) {
  out.push("");
  out.push(`Missing reports (the step did not produce them): ${missing.map((x) => `\`${x}\``).join(", ")}`);
}
if (failures.length) {
  out.push("");
  out.push("| # | test | file | first line of the failure |");
  out.push("|---:|---|---|---|");
  failures.slice(0, 200).forEach((x, i) => {
    out.push(`| ${i + 1} | ${cell(x.name)} | ${cell(x.file || x.classname || x.report)} | ${cell(x.message)} |`);
  });
  if (failures.length > 200) out.push(`| … | ${failures.length - 200} more | | |`);
}
out.push("");
process.stdout.write(out.join("\n") + "\n");
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ title, totals, failures, missing }, null, 2));
