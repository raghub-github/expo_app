/**
 * Resolves a migration list of this folder (baseline-migrations.txt,
 * pending-migrations.txt) to repository files, and fails loudly on anything
 * it cannot resolve. One entry per line; blank lines and # comments are ignored.
 *
 *   0246_name.sql                    -> backend/drizzle/0246_name.sql
 *   backend/drizzle/0246_name.sql    -> backend/drizzle/0246_name.sql
 *   dashboard/drizzle/0160_name.sql  -> dashboard/drizzle/0160_name.sql
 *
 * Errors: another folder, "..", an absolute path, a name that is not a
 * numbered .sql migration, a file that does not exist, or the same file twice.
 *
 * CLI (used by .github/workflows/pg-integration.yml):
 *   node backend/test-support/pg-ci/migration-list.mjs <list file>
 * prints the repository-relative paths, one per line, in list order; on any
 * error it prints a GitHub ::error:: line naming the entry and exits 1.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The only folders a list may name. Bare names mean backend/drizzle. */
export const MIGRATION_DIRS = ["backend/drizzle", "dashboard/drizzle"];

const NAME = /^[0-9]{4}[a-z]?_[A-Za-z0-9_-]+\.sql$/;

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The entries of a list file, in order, without comments and blank lines. */
export function parseMigrationList(text) {
  return String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

/** One entry to its repository-relative path; throws when it is not an existing migration. */
export function resolveMigrationEntry(entry, repoRoot = REPO_ROOT) {
  const e = String(entry).trim();
  const rel = e.includes("/") || e.includes("\\") ? e : `backend/drizzle/${e}`;
  const dir = path.posix.dirname(rel);
  const base = path.posix.basename(rel);
  if (!MIGRATION_DIRS.includes(dir) || !NAME.test(base)) {
    throw new Error(`migration list entry "${e}" is not a migration in ${MIGRATION_DIRS.join(" or ")}`);
  }
  const abs = path.join(repoRoot, ...rel.split("/"));
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    throw new Error(`migration list entry "${e}" does not exist (${rel})`);
  }
  return rel;
}

/** All entries of a list, resolved; throws on the first bad entry or a repeated file. */
export function resolveMigrationList(text, repoRoot = REPO_ROOT) {
  const seen = new Set();
  return parseMigrationList(text).map((entry) => {
    const rel = resolveMigrationEntry(entry, repoRoot);
    if (seen.has(rel)) throw new Error(`migration list entry "${entry}" is listed twice`);
    seen.add(rel);
    return rel;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  try {
    if (!file) throw new Error("usage: migration-list.mjs <list file>");
    const rels = resolveMigrationList(readFileSync(file, "utf8"));
    process.stdout.write(rels.map((r) => `${r}\n`).join(""));
  } catch (err) {
    process.stderr.write(`::error::${file ?? "migration list"}: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
