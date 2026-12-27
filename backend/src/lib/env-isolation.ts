/**
 * Development ↔ production isolation guard.
 *
 * Outside production (NODE_ENV !== "production") the backend refuses to open a
 * database pool to a non-local host unless the operator opts in explicitly with
 * ALLOW_REMOTE_DB_IN_DEV=true. Local `.env` files used to point at the
 * production database, so a local run could silently write production rows.
 *
 * Production containers set NODE_ENV=production (Dockerfile and compose), so
 * they are never affected. @gatimitra/redis applies the same rule to REDIS_URL
 * (override: REDIS_ALLOW_REMOTE_IN_DEV=true).
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0", "host.docker.internal", "postgres", "db"]);

export function hostOf(url: string): string | null {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  } catch {
    return null;
  }
}

export function isLocalHost(host: string | null): boolean {
  if (!host) return false;
  return LOCAL_HOSTS.has(host) || host.endsWith(".localhost") || host.startsWith("127.");
}

function truthy(raw: string | undefined): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

/**
 * The host a postgres.js pool will actually dial. Without a URL, postgres.js
 * falls back to PGHOST (else localhost), so that is what is checked.
 */
export function effectiveDatabaseHost(databaseUrl: string | undefined): string | null {
  if (databaseUrl && databaseUrl.trim()) return hostOf(databaseUrl.trim());
  const pgHost = process.env.PGHOST?.trim().toLowerCase();
  return pgHost || "localhost";
}

/** Throws when a non-production process would connect to a non-local database. */
export function assertDatabaseIsolation(
  databaseUrl: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): void {
  if (nodeEnv === "production") return;
  if (truthy(process.env.ALLOW_REMOTE_DB_IN_DEV)) return;
  if (isLocalHost(effectiveDatabaseHost(databaseUrl))) return;
  throw new Error(
    "Refusing to connect to a non-local database outside production (NODE_ENV is not 'production'). " +
      "Point DATABASE_URL at a local/test database, or set ALLOW_REMOTE_DB_IN_DEV=true if you really " +
      "intend to use a remote database from this machine.",
  );
}
