/**
 * Verify a Supabase access token from the partner session cookie.
 *
 * Cookie contents are client-controlled: the JSON session's `user` object and
 * the JWT payload are only trustworthy after the JWT signature is checked.
 * Identity (id / email / phone) therefore comes exclusively from verified
 * top-level claims — never from the cookie's `user` object and never from
 * `user_metadata` (users can edit their own metadata).
 *
 * The project signs access tokens with an asymmetric key (ES256), so
 * verification is local against a cached JWKS. Tokens that are not signed with
 * a currently published key are rejected without any network call, so forged
 * cookies cannot be used to hammer Supabase Auth.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type VerifiedPartnerUser = {
  id: string;
  email: string | null;
  phone: string | null;
};

export type Jwk = { kid?: string; kty?: string; alg?: string; [k: string]: unknown };

/**
 * Signature is always verified; only the `exp` deadline is relaxed.
 *
 * Partner routes never refresh tokens server-side (that raced the browser's
 * refresh and logged merchants out); the browser client refreshes the cookie.
 * Order-receiving devices sleep for long stretches and wake up firing API calls
 * with the token they went to sleep with, so a signed token stays acceptable for
 * a day past `exp` instead of turning every wake-up into a run of 503s.
 */
export const ACCESS_TOKEN_EXPIRY_GRACE_SEC = 24 * 60 * 60;
const JWKS_TTL_MS = 10 * 60 * 1000;
/** Unknown `kid` may trigger at most one JWKS refetch per window (key rotation). */
const JWKS_REFETCH_MIN_INTERVAL_MS = 60 * 1000;
const ASYMMETRIC_ALGS = new Set(["ES256", "RS256"]);

type GetClaimsKeys = NonNullable<
  NonNullable<Parameters<SupabaseClient["auth"]["getClaims"]>[1]>["keys"]
>;

export type VerifyDeps = {
  /** Returns the project's published signing keys. */
  fetchJwks?: () => Promise<Jwk[]>;
  now?: () => number;
  client?: SupabaseClient;
};

let _client: SupabaseClient | null = null;
function verifierClient(): SupabaseClient | null {
  if (_client) return _client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  if (!url || !anonKey) return null;
  // Stateless: never holds a session or identity — only used for getClaims().
  _client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return _client;
}

async function fetchProjectJwks(): Promise<Jwk[]> {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!url) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4_000);
  try {
    const res = await fetch(`${url}/auth/v1/.well-known/jwks.json`, {
      signal: ctrl.signal,
      cache: "no-store",
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { keys?: Jwk[] };
    return Array.isArray(body.keys) ? body.keys : [];
  } finally {
    clearTimeout(timer);
  }
}

type JwksState = { keys: Jwk[]; fetchedAt: number; lastAttemptAt: number };
const jwksState: JwksState = { keys: [], fetchedAt: 0, lastAttemptAt: 0 };

/** Test hook: forget cached keys. */
export function resetVerifyAccessTokenCacheForTests(): void {
  jwksState.keys = [];
  jwksState.fetchedAt = 0;
  jwksState.lastAttemptAt = 0;
  _client = null;
}

async function signingKeyFor(kid: string, deps: VerifyDeps): Promise<Jwk | null> {
  const now = (deps.now ?? Date.now)();
  const cached = jwksState.keys.find((k) => k.kid === kid);
  if (cached && now - jwksState.fetchedAt < JWKS_TTL_MS) return cached;
  // Empty cache (cold start / failed JWKS) must retry quickly. A 60s lock after a
  // miss made every poll return 503 until the throttle expired.
  const minInterval =
    jwksState.keys.length === 0 ? 1_000 : JWKS_REFETCH_MIN_INTERVAL_MS;
  if (now - jwksState.lastAttemptAt >= minInterval) {
    jwksState.lastAttemptAt = now;
    try {
      const keys = await (deps.fetchJwks ?? fetchProjectJwks)();
      if (keys.length > 0) {
        jwksState.keys = keys;
        jwksState.fetchedAt = now;
      }
    } catch {
      /* keep the previous key set */
    }
  }
  return jwksState.keys.find((k) => k.kid === kid) ?? null;
}

function decodeSegment(seg: string): Record<string, unknown> | null {
  try {
    const b64 = seg.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function verifyPartnerAccessToken(
  token: string | null | undefined,
  deps: VerifyDeps = {}
): Promise<VerifiedPartnerUser | null> {
  const raw = String(token ?? "").trim();
  const parts = raw.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;

  const header = decodeSegment(parts[0]);
  const alg = typeof header?.alg === "string" ? header.alg : "";
  const kid = typeof header?.kid === "string" ? header.kid : "";
  if (!ASYMMETRIC_ALGS.has(alg) || !kid) return null;

  const key = await signingKeyFor(kid, deps);
  if (!key) return null;

  const client = deps.client ?? verifierClient();
  if (!client) return null;

  try {
    const { data, error } = await client.auth.getClaims(raw, {
      allowExpired: true,
      keys: [key] as unknown as GetClaimsKeys,
    });
    if (error || !data?.claims) return null;
    const claims = data.claims as Record<string, unknown>;

    const exp = typeof claims.exp === "number" ? claims.exp : 0;
    const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
    if (!exp || exp + ACCESS_TOKEN_EXPIRY_GRACE_SEC < nowSec) return null;
    if (claims.role !== "authenticated") return null;

    const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
    if (!sub) return null;
    const email =
      typeof claims.email === "string" && claims.email.includes("@") ? claims.email.trim() : null;
    const phone =
      typeof claims.phone === "string" && claims.phone.trim() ? claims.phone.trim() : null;
    return { id: sub, email, phone };
  } catch {
    return null;
  }
}
