/**
 * Side-effect import for real-PostgreSQL tests that call backend services directly. Import it
 * FIRST (before any backend module) so services that read the environment see local, synthetic
 * values only:
 *   - DATABASE_URL points at the same local test database as DB_INTEGRATION_URL (never a remote one);
 *   - Supabase values are placeholders (nothing here talks to Supabase);
 *   - every REDIS_* variable is removed, so caches stay in process and no Redis is contacted.
 * Does nothing when DB_INTEGRATION_URL is unset (the tests skip).
 */
const url = (process.env.DB_INTEGRATION_URL ?? "").trim();
if (url) {
  if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
    throw new Error("DB_INTEGRATION_URL must point at a local database");
  }
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: url,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    INTERNAL_API_TOKEN: "dev-internal-token-for-local-tests-only",
  });
}
export {};
