/**
 * TLS settings for an ioredis connection, from the URL scheme and environment.
 *
 * The same file lives in four places so every Redis client in the monorepo
 * verifies certificates the same way (packages/redis/src/tls.unit.test.ts
 * keeps the copies identical):
 *   packages/redis/src/tls.ts
 *   dashboard/src/lib/redis-tls.ts
 *   partnersite/src/lib/redis-tls.ts
 *   cxsite/lib/server/redis-tls.ts
 *
 *   redis://...            plaintext; refused when REDIS_TLS_REQUIRED=true.
 *   rediss://...           TLS. The server certificate and host name are always
 *                          verified; there is deliberately no setting to turn
 *                          that off (an explicit rejectUnauthorized also wins over
 *                          NODE_TLS_REJECT_UNAUTHORIZED=0).
 *   REDIS_TLS_CA_FILE      path to a PEM bundle with the provider's CA
 *                          certificates. When set, only these CAs are trusted
 *                          for Redis; otherwise Node's default CA store is used.
 *   REDIS_TLS_CA_PEM       the same bundle inline, for hosts without file
 *                          mounts ("\n" escapes accepted). Set at most one.
 *   REDIS_TLS_SERVERNAME   host name to verify when it differs from the URL host.
 *   REDIS_TLS_REQUIRED     true: a redis:// URL is a configuration error.
 *
 * Error messages never include the URL: it carries the password.
 */
import { readFileSync } from "node:fs";

export type RedisTlsEnv = Readonly<Record<string, string | undefined>>;

export type RedisTlsSettings = {
  rejectUnauthorized: true;
  minVersion: "TLSv1.2";
  servername?: string;
  ca?: string[];
};

export class RedisTlsConfigError extends Error {
  constructor(message: string) {
    super(`redis tls: ${message}`);
    this.name = "RedisTlsConfigError";
  }
}

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

function flag(value: string | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "on";
}

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** The certificates in a PEM bundle (inline "\n" escapes accepted). */
export function parsePemCertificates(text: string): string[] {
  return text.replace(/\\n/g, "\n").replace(/\r\n/g, "\n").match(PEM_CERTIFICATE) ?? [];
}

/**
 * Options to spread into the ioredis options: `{ ...options, ...redisTlsOptions(url) }`.
 * Returns {} for a plaintext URL. Throws RedisTlsConfigError for a TLS
 * configuration that cannot be honoured, so a mistake fails closed instead of
 * connecting without the intended verification.
 */
export function redisTlsOptions(
  url: string,
  env: RedisTlsEnv = process.env,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): { tls?: RedisTlsSettings } {
  let parsed: URL | null = null;
  try {
    parsed = new URL(url.trim());
  } catch {
    parsed = null;
  }
  if (!parsed || parsed.protocol.toLowerCase() !== "rediss:") {
    if (flag(env.REDIS_TLS_REQUIRED)) {
      throw new RedisTlsConfigError("REDIS_TLS_REQUIRED is set but REDIS_URL does not use rediss://");
    }
    return {};
  }

  const tls: RedisTlsSettings = { rejectUnauthorized: true, minVersion: "TLSv1.2" };
  const servername = (env.REDIS_TLS_SERVERNAME ?? "").trim() || parsed.hostname.replace(/^\[|\]$/g, "");
  if (servername && !isIpLiteral(servername)) tls.servername = servername;

  const caFile = (env.REDIS_TLS_CA_FILE ?? "").trim();
  const caPem = (env.REDIS_TLS_CA_PEM ?? "").trim();
  if (caFile && caPem) {
    throw new RedisTlsConfigError("set REDIS_TLS_CA_FILE or REDIS_TLS_CA_PEM, not both");
  }
  if (caFile || caPem) {
    let text = caPem;
    if (caFile) {
      try {
        text = readFile(caFile);
      } catch {
        throw new RedisTlsConfigError("REDIS_TLS_CA_FILE could not be read");
      }
    }
    const ca = parsePemCertificates(text);
    if (ca.length === 0) {
      throw new RedisTlsConfigError(`${caFile ? "REDIS_TLS_CA_FILE" : "REDIS_TLS_CA_PEM"} contains no PEM certificate`);
    }
    tls.ca = ca;
  }
  return { tls };
}
