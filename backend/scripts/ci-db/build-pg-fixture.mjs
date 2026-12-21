#!/usr/bin/env node
/**
 * Builds backend/test-support/pg-ci/schema.sql — the part of the production
 * schema that the real-PostgreSQL tests use — for CI.
 *
 * What goes in: the seed tables listed in backend/test-support/pg-ci/tables.txt
 * and everything they need to behave as in production: foreign-key parent
 * tables, partitions, indexes, constraints, triggers, the trigger functions and
 * every table and function those functions reference, the enum and domain types
 * of their columns and functions, and their sequences.
 *
 * What stays out: grants, row-level security, policies, comments, owners and
 * all data. Foreign keys that point outside the extracted set are dropped.
 *
 * Source: a LOCAL database loaded from a schema-only production dump exactly as
 * scripts/dev-db/README.md describes, BEFORE any unreleased migration is applied
 * (CI applies those itself, in the order production will). The script refuses a
 * non-local URL and a database without public.gm_local_dev_marker.
 *
 * Usage (from backend/):
 *   FIXTURE_SOURCE_URL=postgres://gatimitra:dev@127.0.0.1:5434/gatimitra \
 *   FIXTURE_SOURCE_CONTAINER=gm-fixture-src \
 *   node scripts/ci-db/build-pg-fixture.mjs
 *
 * pg_dump runs inside the source container (`docker exec`), so the dump uses the
 * server's own pg_dump version. Set DOCKER_BIN when docker is not on PATH.
 *
 * FROZEN (owner decision, 2026-12-21): schema.sql is a reviewed baseline and is
 * not regenerated from production any more. New schema reaches CI as migrations
 * (baseline-migrations.txt / pending-migrations.txt). Without
 * --write-production-derived-baseline this script writes to FIXTURE_OUT
 * (default: a file in the OS temp folder) for private comparison only;
 * overwriting the committed baseline needs the owner's approval.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const here = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(here, "..", "..");
const fixtureDir = join(backendRoot, "test-support", "pg-ci");
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\/[A-Za-z0-9_]+$/;

const url = (process.env.FIXTURE_SOURCE_URL ?? "").trim();
const container = (process.env.FIXTURE_SOURCE_CONTAINER ?? "").trim();
const dockerBin = (process.env.DOCKER_BIN ?? "docker").trim();
if (!LOCAL.test(url)) throw new Error("FIXTURE_SOURCE_URL must be a local postgres URL (localhost or 127.0.0.1)");
if (!/^[A-Za-z0-9_.-]+$/.test(container)) throw new Error("FIXTURE_SOURCE_CONTAINER must name the local source container");
const parsed = new URL(url);
const dbUser = decodeURIComponent(parsed.username);
const dbName = parsed.pathname.slice(1);

const seeds = readFileSync(join(fixtureDir, "tables.txt"), "utf8")
  .split(/\r?\n/)
  .map((l) => l.replace(/#.*/, "").trim())
  .filter(Boolean);

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => undefined });

try {
  const [marker] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
  if (!marker?.m) throw new Error("refusing: source database has no gm_local_dev_marker table");
  const [version] = await sql`SELECT current_setting('server_version') AS v`;

  const tables = new Map(
    (await sql`
      SELECT c.relname AS name, c.relkind AS kind
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`).map((r) => [r.name, r.kind])
  );
  for (const s of seeds) if (!tables.has(s)) throw new Error(`seed table not in source: ${s}`);

  const fkRows = await sql`
    SELECT cl.relname AS child, pl.relname AS parent
    FROM pg_constraint k
    JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_namespace cn ON cn.oid = cl.relnamespace
    JOIN pg_class pl ON pl.oid = k.confrelid JOIN pg_namespace pn ON pn.oid = pl.relnamespace
    WHERE k.contype = 'f' AND cn.nspname = 'public' AND pn.nspname = 'public'`;
  const inhRows = await sql`
    SELECT c.relname AS child, p.relname AS parent
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'`;
  const trigRows = await sql`
    SELECT c.relname AS tbl, t.tgfoid::int AS fn
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal AND n.nspname = 'public'`;
  const fnRows = await sql`
    SELECT p.oid::int AS oid, p.proname AS name, p.prosrc AS src, pg_get_functiondef(p.oid) AS def,
           p.prorettype::int AS ret, p.proargtypes::text AS args
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`;
  const exprRows = await sql`
    SELECT c.relname AS tbl, pg_get_expr(d.adbin, d.adrelid) AS expr
    FROM pg_attrdef d JOIN pg_class c ON c.oid = d.adrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
    UNION ALL
    SELECT c.relname, pg_get_constraintdef(k.oid)
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE k.contype = 'c' AND n.nspname = 'public'`;
  const colTypeRows = await sql`
    SELECT c.relname AS tbl, a.atttypid::int AS typ
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped`;
  const typeRows = await sql`
    SELECT t.oid::int AS oid, t.typname AS name, t.typtype AS kind, t.typelem::int AS elem,
           t.typbasetype::int AS base, format_type(t.typbasetype, t.typtypmod) AS base_sql,
           t.typnotnull AS notnull, t.typdefault AS dflt
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND (t.typtype IN ('e', 'd') OR t.typelem <> 0)`;

  const fnsByName = new Map();
  for (const f of fnRows) {
    if (!fnsByName.has(f.name)) fnsByName.set(f.name, []);
    fnsByName.get(f.name).push(f);
  }
  const fnByOid = new Map(fnRows.map((f) => [f.oid, f]));
  const typeByOid = new Map(typeRows.map((t) => [t.oid, t]));
  const typeByName = new Map(typeRows.filter((t) => t.kind === "e" || t.kind === "d").map((t) => [t.name, t]));

  const tableRefRe = /\b(?:from|join|into|update|table)\s+(?:only\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi;
  const fnRefRe = /\b(?:public\.)?([a-z_][a-z0-9_]*)\s*\(/gi;
  const castRe = /::\s*(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi;
  const nextvalRe = /nextval\('(?:public\.)?"?([a-z_][a-z0-9_]*)"?'/gi;

  const inTables = new Set();
  const inFns = new Set();
  const inTypes = new Set();
  const sequences = new Set();
  const queue = [...seeds];

  const addTypeOid = (oid) => {
    const t = typeByOid.get(oid);
    if (!t) return;
    if (t.elem) return addTypeOid(t.elem);
    if (inTypes.has(t.name)) return;
    inTypes.add(t.name);
    if (t.kind === "d") addTypeOid(t.base);
  };
  const scanText = (text) => {
    for (const m of text.matchAll(tableRefRe)) if (tables.has(m[1]) && !inTables.has(m[1])) queue.push(m[1]);
    for (const m of text.matchAll(fnRefRe)) for (const f of fnsByName.get(m[1]) ?? []) addFn(f);
    for (const m of text.matchAll(castRe)) if (typeByName.has(m[1])) addTypeOid(typeByName.get(m[1]).oid);
    for (const m of text.matchAll(nextvalRe)) sequences.add(m[1]);
  };
  function addFn(f) {
    if (inFns.has(f.oid)) return;
    inFns.add(f.oid);
    addTypeOid(f.ret);
    for (const a of String(f.args ?? "").split(/\s+/).filter(Boolean)) addTypeOid(Number(a));
    scanText(f.src ?? "");
  }

  while (queue.length) {
    const t = queue.shift();
    if (inTables.has(t)) continue;
    inTables.add(t);
    for (const r of fkRows) if (r.child === t && !inTables.has(r.parent)) queue.push(r.parent);
    for (const r of inhRows) {
      if (r.parent === t && !inTables.has(r.child)) queue.push(r.child);
      if (r.child === t && !inTables.has(r.parent)) queue.push(r.parent);
    }
    for (const r of trigRows) if (r.tbl === t) addFn(fnByOid.get(r.fn) ?? { oid: r.fn, src: "", args: "" });
    for (const r of exprRows) if (r.tbl === t) scanText(r.expr ?? "");
    for (const r of colTypeRows) if (r.tbl === t) addTypeOid(r.typ);
  }

  // Types: enums first, then domains (a domain may sit on an enum).
  const typeDdl = [];
  const enumNames = [...inTypes].filter((n) => typeByName.get(n)?.kind === "e").sort();
  for (const name of enumNames) {
    const labels = await sql`
      SELECT e.enumlabel AS l FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typname = ${name} ORDER BY e.enumsortorder`;
    typeDdl.push(`CREATE TYPE public.${q(name)} AS ENUM (${labels.map((r) => lit(r.l)).join(", ")});`);
  }
  for (const name of [...inTypes].filter((n) => typeByName.get(n)?.kind === "d").sort()) {
    const t = typeByName.get(name);
    const checks = await sql`
      SELECT pg_get_constraintdef(k.oid) AS def FROM pg_constraint k
      JOIN pg_type ty ON ty.oid = k.contypid JOIN pg_namespace n ON n.oid = ty.typnamespace
      WHERE n.nspname = 'public' AND ty.typname = ${name} ORDER BY k.conname`;
    const parts = [`CREATE DOMAIN public.${q(name)} AS ${t.base_sql}`];
    if (t.dflt) parts.push(`DEFAULT ${t.dflt}`);
    if (t.notnull) parts.push("NOT NULL");
    for (const c of checks) parts.push(c.def);
    typeDdl.push(`${parts.join(" ")};`);
  }

  const fnDdl = [...inFns]
    .map((oid) => fnByOid.get(oid))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || a.oid - b.oid)
    .map((f) => `${f.def.trim()};`);

  const dumpArgs = [
    "exec", container, "pg_dump", "-U", dbUser, "-d", dbName,
    "--schema-only", "--no-owner", "--no-privileges", "--no-comments", "--no-publications",
    "--no-subscriptions", "--no-security-labels", "--no-tablespaces",
  ];
  for (const t of [...inTables].sort()) dumpArgs.push("-t", `public.${t}`);
  for (const s of [...sequences].sort()) dumpArgs.push("-t", `public.${s}`);
  const dump = execFileSync(dockerBin, dumpArgs, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

  // pg_dump separates objects with "--\n-- Name: …; Type: …" headers.
  const blocks = dump.replace(/\r\n/g, "\n").split(/\n(?=--\n-- (?:Name|Data for Name): )/);
  const kept = [];
  const dropped = { policy: 0, rls: 0, foreignKey: 0, other: 0 };
  for (const block of blocks) {
    const type = block.match(/^--\n-- Name: [^\n]*; Type: ([^;]+);/)?.[1] ?? "";
    if (type === "POLICY") { dropped.policy++; continue; }
    if (type === "ROW SECURITY") { dropped.rls++; continue; }
    if (type === "FK CONSTRAINT") {
      const target = block.match(/REFERENCES public\.("?)([a-z_][a-z0-9_]*)\1\(/)?.[2];
      if (!target || !inTables.has(target)) { dropped.foreignKey++; continue; }
    }
    if (type === "COMMENT" || type === "PUBLICATION") { dropped.other++; continue; }
    kept.push(block.replace(/\n-- Dumped (from|by) [^\n]*/g, ""));
  }

  const header = [
    "-- GENERATED FILE — do not edit by hand.",
    "-- Production schema subset for the real-PostgreSQL CI tests (no data, grants or policies).",
    `-- Source server version: ${version.v}. Regenerate: backend/scripts/ci-db/build-pg-fixture.mjs`,
    `-- Seed tables: ${seeds.length}; extracted tables: ${inTables.size}; functions: ${fnDdl.length}; types: ${typeDdl.length}.`,
    "-- Load order: scripts/dev-db/bootstrap.sql, this file, scripts/dev-db/post-load.sql, then pending migrations.",
    "",
    "SET client_min_messages = warning;",
    "SET check_function_bodies = false;",
    "",
    "-- Types",
    ...typeDdl,
    "",
    "-- Functions (trigger functions and the functions they call)",
    ...fnDdl,
    "",
    "-- Tables, partitions, sequences, constraints, indexes and triggers (pg_dump)",
  ].join("\n");
  const out = `${header}\n${kept.join("\n")}\n`;
  const overwriteBaseline = process.argv.includes("--write-production-derived-baseline");
  const target = overwriteBaseline
    ? join(fixtureDir, "schema.sql")
    : (process.env.FIXTURE_OUT ?? "").trim() || join(tmpdir(), "gm-pg-ci-schema.private.sql");
  writeFileSync(target, out);
  if (!overwriteBaseline) console.error(`schema.sql is frozen; wrote a private comparison copy to ${target} (do not commit it)`);
  console.log(JSON.stringify({ tables: inTables.size, functions: fnDdl.length, types: typeDdl.length, sequences: sequences.size, dropped, bytes: out.length }));
} finally {
  await sql.end({ timeout: 2 });
}

function q(name) {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}
function lit(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}
