// Read-only preflight / verification for migrations 0661, 0662, 0663.
//
//   node scripts/db/check-0661-0663.mjs [--env-file .env.prod-access.local]
//
// Runs in a READ ONLY transaction. Prints catalog facts and counts only: no
// row data and never the connection string. See
// docs/redis-integration/REDIS_MIGRATION_VERIFICATION.md §6 for the expected values.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const postgres = require("postgres");

const i = process.argv.indexOf("--env-file");
let url = process.env.DATABASE_URL;
if (i > 0) {
  for (const line of readFileSync(resolve(process.argv[i + 1]), "utf8").split(/\r?\n/)) {
    const m = /^DATABASE_URL=(.*)$/.exec(line);
    if (m) url = m[1].replace(/^["']|["']$/g, "");
  }
}
if (!url) {
  console.error("DATABASE_URL is not set (environment or --env-file).");
  process.exit(2);
}

const NEW_FORMAT = "^rider_sub_renew:[0-9]+:due:[0-9]+$";
const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 15, onnotice: () => undefined });
const out = {};
try {
  await sql.begin("read only", async (tx) => {
    await tx`SET LOCAL statement_timeout = '15s'`;
    out.server = (await tx`SELECT current_setting('server_version') AS v`)[0].v;
    out.present = (await tx`
      SELECT to_regclass('public.cache_versions') IS NOT NULL AS "0661_cache_versions",
             to_regclass('public.store_menu_versions') IS NOT NULL AS "0662_store_menu_versions",
             to_regclass('public.wallet_ledger_rider_sub_renew_ref_uidx') IS NOT NULL AS "0663_renewal_index",
             (SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE 'cache_version_commission%') AS "0661_triggers_expect_6",
             (SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE 'gm_%menu%') AS "0662_triggers_expect_9"`)[0];
    out.preflight0663 = (await tx`
      SELECT count(*)::int AS duplicate_groups_expect_0
      FROM (SELECT rider_id, ref FROM wallet_ledger WHERE ref ~ ${NEW_FORMAT}
            GROUP BY 1, 2 HAVING count(*) > 1) d`)[0];
    out.sessions = (await tx`
      SELECT count(*) FILTER (WHERE state = 'idle in transaction')::int AS idle_in_tx_expect_0,
             count(*) FILTER (WHERE xact_start < now() - interval '5 seconds')::int AS xact_over_5s_expect_0
      FROM pg_stat_activity
      WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()`)[0];
    if (out.present["0661_cache_versions"]) {
      out.cacheVersions = (await tx`SELECT scope, version::text AS v FROM cache_versions ORDER BY scope`).map((r) => `${r.scope}=${r.v}`);
    }
    const grants = [];
    if (out.present["0661_cache_versions"]) {
      grants.push(tx`SELECT 'anon SELECT cache_versions' AS k, has_table_privilege('anon', 'public.cache_versions', 'SELECT') AS v`);
      grants.push(tx`SELECT 'anon EXECUTE bump_cache_version' AS k, has_function_privilege('anon', 'public.bump_cache_version()', 'EXECUTE') AS v`);
    }
    if (out.present["0662_store_menu_versions"]) {
      grants.push(tx`SELECT 'authenticated SELECT store_menu_versions' AS k, has_table_privilege('authenticated', 'public.store_menu_versions', 'SELECT') AS v`);
      grants.push(tx`SELECT 'authenticated EXECUTE gm_store_menu_changed' AS k, has_function_privilege('authenticated', 'public.gm_store_menu_changed(bigint[])', 'EXECUTE') AS v`);
    }
    if (grants.length) out.dataApiGrants_expect_false = Object.fromEntries((await Promise.all(grants)).map((r) => [r[0].k, r[0].v]));
  });
} catch (err) {
  console.error(`check failed: ${err.code ?? ""} ${String(err.message).replace(/postgres(ql)?:\/\/[^\s'"]+/g, "<redacted>")}`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
console.log(JSON.stringify(out, null, 1));
