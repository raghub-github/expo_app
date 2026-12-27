/**
 * The CI migration list loader (migration-list.mjs): bare names, explicit
 * backend/drizzle and dashboard/drizzle paths, and loud failures. Also checks
 * that this folder's real lists resolve completely.
 *
 *   node --test backend/test-support/pg-ci/migration-list.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT, parseMigrationList, resolveMigrationEntry, resolveMigrationList } from "./migration-list.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "migration-list.mjs");

test("bare names are backend/drizzle; explicit backend and dashboard paths are kept", () => {
  assert.equal(resolveMigrationEntry("0246_gm_financial_rule_engine.sql"), "backend/drizzle/0246_gm_financial_rule_engine.sql");
  assert.equal(resolveMigrationEntry("backend/drizzle/0246_gm_financial_rule_engine.sql"), "backend/drizzle/0246_gm_financial_rule_engine.sql");
  assert.equal(resolveMigrationEntry("dashboard/drizzle/0160_billing_rule_engine.sql"), "dashboard/drizzle/0160_billing_rule_engine.sql");
});

test("comments, blank lines and CRLF are ignored; order is kept", () => {
  const text = "# c\r\n\r\n0246_gm_financial_rule_engine.sql\r\n  # indented comment\r\ndashboard/drizzle/0160_billing_rule_engine.sql\r\n";
  assert.deepEqual(parseMigrationList(text), ["0246_gm_financial_rule_engine.sql", "dashboard/drizzle/0160_billing_rule_engine.sql"]);
  assert.deepEqual(resolveMigrationList(text), [
    "backend/drizzle/0246_gm_financial_rule_engine.sql",
    "dashboard/drizzle/0160_billing_rule_engine.sql",
  ]);
});

test("a missing file fails loudly and names the entry", () => {
  assert.throws(() => resolveMigrationEntry("dashboard/drizzle/0999_does_not_exist.sql"), /"dashboard\/drizzle\/0999_does_not_exist\.sql" does not exist/);
  assert.throws(() => resolveMigrationEntry("0999_does_not_exist.sql"), /does not exist \(backend\/drizzle\/0999_does_not_exist\.sql\)/);
  // One bad line fails the whole list, wherever it is.
  assert.throws(() => resolveMigrationList("0246_gm_financial_rule_engine.sql\ndashboard/drizzle/0999_typo.sql\n"), /0999_typo\.sql/);
});

test("other folders, traversal, absolute paths and non-migrations are refused", () => {
  for (const bad of [
    "cxsite/drizzle/0010_merchant_domain_complete.sql",
    "dashboard/drizzle/../../backend/drizzle/0246_gm_financial_rule_engine.sql",
    "../backend/drizzle/0246_gm_financial_rule_engine.sql",
    "/etc/passwd",
    "dashboard/drizzle/README.md",
    "dashboard/drizzle/0381_mx_contract_v3_seed.json",
    "dashboard/schema.sql",
  ]) {
    assert.throws(() => resolveMigrationEntry(bad), /is not a migration in backend\/drizzle or dashboard\/drizzle/, bad);
  }
});

test("the same file twice is refused, also when written two ways", () => {
  assert.throws(
    () => resolveMigrationList("0246_gm_financial_rule_engine.sql\nbackend/drizzle/0246_gm_financial_rule_engine.sql\n"),
    /listed twice/,
  );
});

test("CLI: prints the resolved paths; a missing entry exits 1 with a ::error:: line", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gm-migration-list-"));
  try {
    const good = path.join(dir, "good.txt");
    writeFileSync(good, "0246_gm_financial_rule_engine.sql\ndashboard/drizzle/0160_billing_rule_engine.sql\n");
    const ok = spawnSync(process.execPath, [CLI, good], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, "backend/drizzle/0246_gm_financial_rule_engine.sql\ndashboard/drizzle/0160_billing_rule_engine.sql\n");

    const bad = path.join(dir, "bad.txt");
    writeFileSync(bad, "0246_gm_financial_rule_engine.sql\ndashboard/drizzle/0999_does_not_exist.sql\n");
    const ko = spawnSync(process.execPath, [CLI, bad], { encoding: "utf8" });
    assert.equal(ko.status, 1);
    assert.equal(ko.stdout, "", "nothing is printed for a list that does not resolve");
    assert.match(ko.stderr, /^::error::.*0999_does_not_exist\.sql" does not exist/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("this folder's lists resolve completely (every pending migration has its file)", () => {
  for (const name of ["baseline-migrations.txt", "pending-migrations.txt"]) {
    const rels = resolveMigrationList(readFileSync(path.join(HERE, name), "utf8"));
    assert.ok(rels.length > 0, name);
  }
  assert.equal(REPO_ROOT, path.resolve(HERE, "../../.."));
});
