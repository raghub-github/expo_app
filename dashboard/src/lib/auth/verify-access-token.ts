/**
 * Verify the Supabase access token carried in the dashboard session cookie.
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
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import {
  readCookieAccessSession,
  type CookieAccessSession,
} from "./read-cookie-access-session";

/**
 * Signature is always verified; only the `exp` deadline is relaxed.
 *
 * The dashboard deliberately lets the BROWSER own token refresh (server-side
 * refresh across a page's parallel API calls rotated the refresh token
 * concurrently and logged admins out). A signed token that expired while the
 * laptop slept is therefore still accepted, up to the dashboard inactivity
 * window (session-manager INACTIVITY_TIMEOUT, 24h) — the same window after
 * which the middleware ends the session anyway.
 */
export const DASHBOARD_ACCESS_TOKEN_EXPIRY_GRACE_SEC = 24 * 60 * 60;
const JWKS_TTL_MS = 10 * 60 * 1000;
/** Unknown `kid` may trigger at most one JWKS refetch per window (key rotation). */
const JWKS_REFETCH_MIN_INTERVAL_MS = 60 * 1000;
const ASYMMETRIC_ALGS = new Set(["ES256", "RS256"]);

export type Jwk = { kid?: string; kty?: string; alg?: string; [k: string]: unknown };

type GetClaimsKeys = NonNullable<
  NonNullable<Parameters<SupabaseClient["auth"]["getClaims"]>[1]>["keys"]
>;

export type VerifyDeps = {
  /** Returns the project's published signing keys. */
  fetchJwks?: () => Promise<Jwk[]>;
  now?: () => number;
  client?: SupabaseClient;
  graceSec?: number;
};

/**
 * - valid: signature verified, within the expiry grace → `user` is trustworthy.
 * - expired: signature verified but too old → only a real refresh can help.
 * - invalid: not a token this project signed (forged / tampered / wrong role).
 *   Never forward these to Supabase Auth.
 * - unavailable: could not verify right now (JWKS unreachable / misconfigured).
 */
export type AccessTokenCheck =
  | { status: "valid"; user: User }
  | { status: "expired" }
  | { status: "invalid" }
  | { status: "unavailable" };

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

async function signingKeyFor(
  kid: string,
  deps: VerifyDeps
): Promise<{ key: Jwk | null; haveKeys: boolean }> {
  const now = (deps.now ?? Date.now)();
  const cached = jwksState.keys.find((k) => k.kid === kid);
  if (cached && now - jwksState.fetchedAt < JWKS_TTL_MS) return { key: cached, haveKeys: true };
  // Stale cache or unknown kid: refetch, but never more than once per interval.
  if (now - jwksState.lastAttemptAt >= JWKS_REFETCH_MIN_INTERVAL_MS) {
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
  return {
    key: jwksState.keys.find((k) => k.kid === kid) ?? null,
    haveKeys: jwksState.keys.length > 0,
  };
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

function plainObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Build a User strictly from VERIFIED claims. */
function userFromVerifiedClaims(claims: Record<string, unknown>): User | null {
  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!sub) return null;
  const email =
    typeof claims.email === "string" && claims.email.includes("@") ? claims.email.trim() : undefined;
  const phone =
    typeof claims.phone === "string" && claims.phone.trim() ? claims.phone.trim() : undefined;
  return {
    id: sub,
    email,
    phone,
    aud: typeof claims.aud === "string" ? claims.aud : "authenticated",
    role: "authenticated",
    app_metadata: plainObject(claims.app_metadata),
    // Display-only: user-editable, never used for identity or authorization.
    user_metadata: plainObject(claims.user_metadata),
    created_at: "",
  } as User;
}

export async function checkDashboardAccessToken(
  token: string | null | undefined,
  deps: VerifyDeps = {}
): Promise<AccessTokenCheck> {
  const raw = String(token ?? "").trim();
  const parts = raw.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return { status: "invalid" };

  const header = decodeSegment(parts[0]);
  const alg = typeof header?.alg === "string" ? header.alg : "";
  const kid = typeof header?.kid === "string" ? header.kid : "";
  if (!ASYMMETRIC_ALGS.has(alg) || !kid) return { status: "invalid" };

  const { key, haveKeys } = await signingKeyFor(kid, deps);
  if (!key) return haveKeys ? { status: "invalid" } : { status: "unavailable" };

  const client = deps.client ?? verifierClient();
  if (!client) return { status: "unavailable" };

  try {
    const { data, error } = await client.auth.getClaims(raw, {
      allowExpired: true,
      keys: [key] as unknown as GetClaimsKeys,
    });
    if (error || !data?.claims) return { status: "invalid" };
    const claims = data.claims as Record<string, unknown>;
    if (claims.role !== "authenticated") return { status: "invalid" };

    const exp = typeof claims.exp === "number" ? claims.exp : 0;
    if (!exp) return { status: "invalid" };
    const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
    const grace = deps.graceSec ?? DASHBOARD_ACCESS_TOKEN_EXPIRY_GRACE_SEC;
    if (exp + grace < nowSec) return { status: "expired" };

    const user = userFromVerifiedClaims(claims);
    return user ? { status: "valid", user } : { status: "invalid" };
  } catch {
    return { status: "invalid" };
  }
}

/** Verified user or null (any non-valid status). */
export async function verifyDashboardAccessToken(
  token: string | null | undefined,
  deps: VerifyDeps = {}
): Promise<User | null> {
  const check = await checkDashboardAccessToken(token, deps);
  return check.status === "valid" ? check.user : null;
}

type CookieReader = Parameters<typeof readCookieAccessSession>[0];

/** Parse the session cookie and verify its access token (no Auth network call). */
export async function checkCookieSession(
  session: CookieAccessSession | null | undefined,
  deps: VerifyDeps = {}
): Promise<AccessTokenCheck | null> {
  if (!session?.accessToken) return null;
  return checkDashboardAccessToken(session.accessToken, deps);
}

/** This request's verified cookie identity, or null. */
export async function readVerifiedCookieUser(
  reader: CookieReader | null | undefined,
  deps: VerifyDeps = {}
): Promise<User | null> {
  if (!reader) return null;
  let session: CookieAccessSession | null = null;
  try {
    session = readCookieAccessSession(reader);
  } catch {
    return null;
  }
  const check = await checkCookieSession(session, deps);
  return check?.status === "valid" ? check.user : null;
}
