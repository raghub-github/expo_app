/**
 * Guard: new SQL migrations must not re-open the Supabase Data API.
 *
 * Supabase grants anon/authenticated ALL on every new public table, view and
 * function by default. Before 0656, 305 tables had RLS off, 56 SECURITY DEFINER
 * functions (wallet credit, payouts, purges) were callable with the public anon
 * key, and 16 owner-rights views were readable with it. 0656 closed them; this
 * test keeps later migrations (backend/drizzle > 0656, dashboard/drizzle > 0649)
 * from opening new ones.
 *
 * Rules, per migration file:
 *   - CREATE TABLE x            -> ALTER TABLE x ENABLE ROW LEVEL SECURITY in the same file
 *   - CREATE FUNCTION x ... SECURITY DEFINER (not RETURNS trigger)
 *                               -> REVOKE EXECUTE ON FUNCTION x ... anon in the same file
 *   - CREATE VIEW / MATERIALIZED VIEW x
 *                               -> REVOKE ... ON x FROM ... anon, or WITH (security_invoker...)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

const SCOPES: Array<{ label: string; dir: string; after: number }> = [
  { label: "backend", dir: path.join(repoRoot, "backend", "drizzle"), after: 656 },
  { label: "dashboard", dir: path.join(repoRoot, "dashboard", "drizzle"), after: 649 },
];

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function bareName(raw: string): string {
  return raw.replace(/"/g, "").replace(/^public\./i, "").toLowerCase();
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const qualified = (name: string) => `(?:"?public"?\\.)?"?${esc(name)}"?`;

export function findDataApiHoles(sqlText: string): string[] {
  const sql = stripComments(sqlText);
  const problems: string[] = [];

  for (const m of sql.matchAll(
    /create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?((?:"?public"?\.)?"?[a-z_][a-z0-9_]*"?)/gi,
  )) {
    const name = bareName(m[1]);
    const rls = new RegExp(
      `alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${qualified(name)}\\s+enable\\s+row\\s+level\\s+security`,
      "i",
    );
    if (!rls.test(sql)) problems.push(`table ${name}: missing ENABLE ROW LEVEL SECURITY`);
  }

  for (const m of sql.matchAll(
    /create\s+(?:or\s+replace\s+)?function\s+((?:"?public"?\.)?"?[a-z_][a-z0-9_]*"?)\s*\(([\s\S]*?)\$([a-z_]*)\$/gi,
  )) {
    const header = m[2];
    const name = bareName(m[1]);
    const tag = m[3];
    const bodyEnd = sql.indexOf(`$${tag}$`, (m.index ?? 0) + m[0].length);
    const tail = bodyEnd >= 0 ? sql.slice(bodyEnd, bodyEnd + 400).split(";")[0] : "";
    const decl = `${header} ${tail}`;
    if (!/security\s+definer/i.test(decl)) continue;
    if (/returns\s+trigger/i.test(header)) continue;
    const revoke = new RegExp(
      `revoke\\s+(?:all|execute)[\\s\\S]{0,40}?on\\s+function\\s+${qualified(name)}[\\s\\S]{0,300}?\\banon\\b`,
      "i",
    );
    if (!revoke.test(sql)) problems.push(`function ${name}: SECURITY DEFINER without REVOKE EXECUTE ... FROM anon`);
  }

  for (const m of sql.matchAll(
    /create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?((?:"?public"?\.)?"?[a-z_][a-z0-9_]*"?)([^;]{0,200})/gi,
  )) {
    const name = bareName(m[1]);
    if (/security_invoker\s*=?\s*(?:true|on|1)?/i.test(m[2])) continue;
    const revoke = new RegExp(
      `revoke\\s+[a-z ,]+?\\s+on\\s+(?:table\\s+)?${qualified(name)}\\s+from\\s+[^;]*\\banon\\b`,
      "i",
    );
    if (!revoke.test(sql)) problems.push(`view ${name}: readable by anon (REVOKE ... FROM anon, or security_invoker)`);
  }

  return problems;
}

test("findDataApiHoles flags each kind of hole and accepts the fixed form", () => {
  assert.deepEqual(findDataApiHoles("CREATE TABLE IF NOT EXISTS public.foo (id int);"), [
    "table foo: missing ENABLE ROW LEVEL SECURITY",
  ]);
  assert.deepEqual(
    findDataApiHoles("CREATE TABLE public.foo (id int);\nALTER TABLE public.foo ENABLE ROW LEVEL SECURITY;"),
    [],
  );
  assert.deepEqual(
    findDataApiHoles(
      "CREATE OR REPLACE FUNCTION public.pay(p bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN END $$;",
    ),
    ["function pay: SECURITY DEFINER without REVOKE EXECUTE ... FROM anon"],
  );
  assert.deepEqual(
    findDataApiHoles(
      "CREATE FUNCTION pay(p bigint) RETURNS void LANGUAGE plpgsql AS $fn$ BEGIN END $fn$ SECURITY DEFINER;\n" +
        "REVOKE EXECUTE ON FUNCTION public.pay(bigint) FROM PUBLIC, anon, authenticated;",
    ),
    [],
  );
  assert.deepEqual(
    findDataApiHoles(
      "CREATE FUNCTION t() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END $$;",
    ),
    [],
    "trigger functions are not callable over RPC",
  );
  assert.deepEqual(
    findDataApiHoles("CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;"),
    [],
    "invoker functions run under the caller's RLS",
  );
  assert.deepEqual(findDataApiHoles("CREATE OR REPLACE VIEW public.v AS SELECT 1;"), [
    "view v: readable by anon (REVOKE ... FROM anon, or security_invoker)",
  ]);
  assert.deepEqual(
    findDataApiHoles("CREATE VIEW v AS SELECT 1;\nREVOKE ALL ON public.v FROM anon, authenticated;"),
    [],
  );
  assert.deepEqual(findDataApiHoles("CREATE VIEW v WITH (security_invoker = true) AS SELECT 1;"), []);
  assert.deepEqual(findDataApiHoles("-- CREATE TABLE commented_out (id int);"), []);
});

test("0656 itself passes the guard and closes all three kinds of hole", () => {
  const sql = fs.readFileSync(
    path.join(repoRoot, "backend", "drizzle", "0656_lock_data_api_to_server_roles.sql"),
    "utf8",
  );
  assert.deepEqual(findDataApiHoles(sql), []);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON %s FROM anon, authenticated/);
  assert.match(sql, /RAISE EXCEPTION '0656 self-check failed/);
});

test("migrations after 0656 do not re-open the Data API", () => {
  const offenders: string[] = [];
  for (const { label, dir, after } of SCOPES) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      const m = /^(\d{4})_.*\.sql$/.exec(file);
      if (!m || Number(m[1]) <= after || /rollback/i.test(file)) continue;
      for (const p of findDataApiHoles(fs.readFileSync(path.join(dir, file), "utf8"))) {
        offenders.push(`${label}/drizzle/${file}: ${p}`);
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join("\n"));
});
