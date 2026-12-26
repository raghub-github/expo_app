/**
 * Real-PostgreSQL tests on the CI baseline: backend/test-support/pg-ci/schema.sql holds a
 * reviewed subset of production's tables (92), so a test that needs a table outside it skips
 * with the list of what is missing instead of failing. On the local development database
 * (all of production's tables) nothing is missing and the test runs.
 */
import postgres from "postgres";

/** Tables from `tables` that the database at `url` does not have in `public`. */
export async function missingTables(url: string, tables: readonly string[]): Promise<string[]> {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => undefined, connect_timeout: 10 });
  try {
    const out: string[] = [];
    for (const t of [...new Set(tables)]) {
      const [r] = await sql<{ t: string | null }[]>`SELECT to_regclass(${`public.${t}`})::text AS t`;
      if (!r?.t) out.push(t);
    }
    return out;
  } finally {
    await sql.end({ timeout: 2 });
  }
}

/** node:test `skip` value: false when the test can run here, otherwise the reason. */
export async function pgTestSkip(url: string, tables: readonly string[]): Promise<string | false> {
  if (!url) return "DB_INTEGRATION_URL not set";
  const missing = await missingTables(url, tables);
  return missing.length
    ? `needs tables this database does not have (not in the CI baseline schema): ${missing.join(", ")}`
    : false;
}
