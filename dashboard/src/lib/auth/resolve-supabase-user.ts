/**
 * Resolve the current Supabase user for Node (Server Components / Route Handlers).
 *
 * Production strategy (cookie-first):
 * 1. Prefer the cookie JWT via local cookie parse (NOT getSession — that warns and may refresh),
 *    trusted ONLY after its signature is verified against the project JWKS
 *    (verify-access-token.ts). The cookie's `user` JSON is never an identity source.
 *    Order Details fires 10+ parallel APIs — calling Auth getUser() on each causes
 *    AbortError (8s timeout), refresh_token races, and logout loops.
 * 2. Only call Auth getUser() when the cookie is missing or the access token is
 *    expired / near expiry. Concurrent refreshes share one in-flight promise.
 * 3. Never signOut from this path. Parallel losers must not wipe the winner's cookies.
 * 4. On Auth unreachable / abort / refresh race: keep serving the cookie user.
 */
import type { Session, User } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  isInvalidRefreshToken,
  isNetworkOrTransientError,
  isRefreshTokenAlreadyUsed,
  isRefreshTokenNotFound,
  isTimeoutOrAbortError,
} from "@/lib/auth/session-errors";
import {
  parseCookieHeaderPairs,
  readCookieAccessSession,
  type CookieAccessSession,
} from "@/lib/auth/read-cookie-access-session";
import { createHash } from "node:crypto";
import { checkCookieSession, verifyDashboardAccessToken } from "@/lib/auth/verify-access-token";

export type ResolvedSupabaseAuth = {
  user: User | null;
  error: unknown;
  /** True when user came from cookie session without a fresh Auth API validation. */
  usedSessionFallback: boolean;
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>;
};

type ServerSupabase = Awaited<ReturnType<typeof createServerSupabaseClient>>;

/** Skip remote getUser() briefly after ConnectTimeout / fetch failed. */
let authNetworkDownUntil = 0;
const AUTH_NETWORK_COOLDOWN_MS = 60_000;

/**
 * Single-flight refresh KEYED BY the requesting cookie's credential (a hash of
 * its refresh token). Concurrent requests carrying the SAME session dedupe the
 * token refresh; two different sessions NEVER share a refresh result.
 *
 * SECURITY: a GLOBAL single-flight — or a global "last resolved user" cache —
 * authenticated Admin B's request as Admin A whenever B's own cookie parse
 * momentarily raced in the shared Next.js server process (the account-switching
 * incident). Authentication identity must derive ONLY from THIS request's own
 * VERIFIED cookie/token — never from process-global state shared across admins,
 * and never keyed on a client-settable value such as the user id (a forged
 * cookie naming an admin's id could otherwise adopt that admin's refresh).
 */
const refreshInFlightByCredential = new Map<string, Promise<ResolvedSupabaseAuth>>();

/** Sentinel for a cookie token this project did not sign (forged / tampered). */
const INVALID_SESSION_TOKEN_ERROR = {
  name: "AuthInvalidSessionTokenError",
  message: "Session token failed signature verification",
  code: "INVALID_SESSION_TOKEN",
} as const;

export type ResolveCookieReader = {
  get: (name: string) => { value: string } | undefined;
  getAll?: () => Array<{ name: string; value: string }>;
};

function markAuthNetworkDown(): void {
  authNetworkDownUntil = Date.now() + AUTH_NETWORK_COOLDOWN_MS;
}

/**
 * REMOVED cross-admin identity cache. This used to return "the last user any
 * request resolved" and was the root cause of admins seeing each other's
 * identity/permissions/data. It now always returns null; recovery from transient
 * cookie/refresh races is done strictly from THIS request's own cookie. Kept as a
 * null-returning shim so no caller can accidentally resurrect the shared cache.
 */
export function peekCachedResolvedUser(): User | null {
  return null;
}

function readSessionFromCookieReader(reader: ResolveCookieReader | null | undefined): CookieAccessSession | null {
  if (!reader) return null;
  try {
    return readCookieAccessSession(reader);
  } catch {
    return null;
  }
}

async function readLocalCookieSession(
  cookieReader?: ResolveCookieReader | null
): Promise<CookieAccessSession | null> {
  // Prefer the incoming request cookie jar — more reliable than next/headers
  // `cookies()` when many routes compile/render in parallel.
  const fromRequest = readSessionFromCookieReader(cookieReader);
  if (fromRequest?.user?.id) return fromRequest;

  try {
    const store = await cookies();
    return readCookieAccessSession({
      get: (name) => store.get(name),
      getAll: () => store.getAll(),
    });
  } catch {
    return fromRequest;
  }
}

/**
 * THIS request's identity from its own cookie — only after the access token's
 * signature is verified. The cookie's `user` JSON is never trusted.
 */
async function readVerifiedLocalUser(
  cookieReader?: ResolveCookieReader | null
): Promise<User | null> {
  const fromRequest = readSessionFromCookieReader(cookieReader);
  const check = await checkCookieSession(fromRequest);
  if (check?.status === "valid") return check.user;
  try {
    const store = await cookies();
    const fromStore = readCookieAccessSession({
      get: (name) => store.get(name),
      getAll: () => store.getAll(),
    });
    if (!fromStore?.accessToken || fromStore.accessToken === fromRequest?.accessToken) {
      return null;
    }
    const storeCheck = await checkCookieSession(fromStore);
    return storeCheck?.status === "valid" ? storeCheck.user : null;
  } catch {
    return null;
  }
}

/** Single-flight key: a hash of this request's own session credential. */
function credentialKey(session: CookieAccessSession | null): string | null {
  const secret = session?.refreshToken || session?.accessToken;
  if (!secret) return null;
  return createHash("sha256").update(secret).digest("hex");
}

/** Fallback when local parse fails — the decoded session is verified before use. */
async function readVerifiedSessionViaSupabase(supabase: ServerSupabase): Promise<User | null> {
  try {
    // getSession is only a last-resort cookie decode when local parse fails.
    const { data, error } = await supabase.auth.getSession();
    if (error) return null;
    return await verifyDashboardAccessToken((data.session as Session | null)?.access_token);
  } catch {
    return null;
  }
}

async function getUserSafe(
  supabase: ServerSupabase
): Promise<{ user: User | null; error: unknown }> {
  try {
    type AuthResult = Awaited<ReturnType<ServerSupabase["auth"]["getUser"]>>;
    const getUserPromise = supabase.auth.getUser().then(
      (r) => r,
      (err: unknown) => {
        // Convert AbortError → plain sentinel so nothing AbortError-shaped escapes.
        if (isTimeoutOrAbortError(err)) {
          return {
            data: { user: null },
            error: { name: "TimeoutError", message: "Auth probe aborted", code: "TIMEOUT" },
          } as AuthResult;
        }
        if (isNetworkOrTransientError(err)) {
          const msg = err instanceof Error ? err.message : "Auth network error";
          return {
            data: { user: null },
            error: { name: "NetworkError", message: msg, code: "FETCH_FAILED" },
          } as AuthResult;
        }
        throw err;
      }
    );
    // Race timeout may win first — keep orphan quiet forever.
    void getUserPromise.catch(() => undefined);

    const result = (await Promise.race([
      getUserPromise,
      new Promise<AuthResult>((resolve) => {
        setTimeout(() => {
          resolve({
            data: { user: null },
            error: { name: "TimeoutError", message: "Auth probe timeout", code: "TIMEOUT" },
          } as AuthResult);
        }, 1200);
      }),
    ])) as AuthResult;
    return { user: result.data?.user ?? null, error: result.error ?? null };
  } catch (err) {
    if (isTimeoutOrAbortError(err)) {
      return {
        user: null,
        error: { name: "TimeoutError", message: "Auth probe aborted", code: "TIMEOUT" },
      };
    }
    if (isNetworkOrTransientError(err)) {
      const msg = err instanceof Error ? err.message : "Auth network error";
      return {
        user: null,
        error: { name: "NetworkError", message: msg, code: "FETCH_FAILED" },
      };
    }
    return { user: null, error: err };
  }
}

function ok(
  user: User,
  supabase: ServerSupabase,
  usedSessionFallback: boolean
): ResolvedSupabaseAuth {
  return { user, error: null, usedSessionFallback, supabase };
}

async function resolveWithRemoteValidation(
  supabase: ServerSupabase,
  options: {
    maxAttempts: number;
    retryDelayMs: number;
    cookieReader?: ResolveCookieReader | null;
  }
): Promise<ResolvedSupabaseAuth> {
  const { maxAttempts, retryDelayMs, cookieReader } = options;
  let user: User | null = null;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const result = await getUserSafe(supabase);
    user = result.user;
    lastError = result.error;

    // Prefer id — JWT/email claims can be omitted while the session is still valid.
    if (!lastError && user?.id) {
      authNetworkDownUntil = 0;
      return ok(user, supabase, false);
    }

    if (lastError && isRefreshTokenAlreadyUsed(lastError) && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 350));
      // Recover ONLY from this request's own VERIFIED cookie — never a shared cache.
      const local = await readVerifiedLocalUser(cookieReader);
      if (local) {
        return ok(local, supabase, true);
      }
      continue;
    }

    if (lastError && isInvalidRefreshToken(lastError) && !isRefreshTokenAlreadyUsed(lastError)) {
      break;
    }

    if (lastError && isTimeoutOrAbortError(lastError)) {
      markAuthNetworkDown();
      break;
    }

    if (lastError && isNetworkOrTransientError(lastError) && attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
      continue;
    }

    if (lastError && isNetworkOrTransientError(lastError)) {
      markAuthNetworkDown();
      break;
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }

  if (lastError && isRefreshTokenNotFound(lastError)) {
    return { user: null, error: lastError, usedSessionFallback: false, supabase };
  }

  // Signature-verified cookie identity (within the expiry grace) only — serves
  // parallel compile-time API storms with 200 instead of cascading 503s, without
  // ever trusting an unverified cookie.
  const local = await readVerifiedLocalUser(cookieReader);
  if (local) {
    if (lastError && (isTimeoutOrAbortError(lastError) || isNetworkOrTransientError(lastError))) {
      markAuthNetworkDown();
    }
    return ok(local, supabase, true);
  }

  // Last resort: supabase cookie decode (may warn once) when local parse failed.
  // Skip on abort/timeout — getSession() would abort again and spam the terminal.
  if (!(lastError && (isTimeoutOrAbortError(lastError) || isNetworkOrTransientError(lastError)))) {
    const sessionUser = await readVerifiedSessionViaSupabase(supabase);
    if (sessionUser) {
      return ok(sessionUser, supabase, true);
    }
  }

  return {
    user: null,
    error: lastError,
    usedSessionFallback: false,
    supabase,
  };
}

export async function resolveSupabaseUser(options?: {
  maxAttempts?: number;
  /** Extra delay between attempts (ms). Timeouts skip further retries. */
  retryDelayMs?: number;
  /** Force Auth API validation even when cookie access token is usable. */
  forceRemote?: boolean;
  /** Prefer request.cookies when provided (avoids next/headers races). */
  cookieReader?: ResolveCookieReader | null;
}): Promise<ResolvedSupabaseAuth> {
  const maxAttempts = options?.maxAttempts ?? 2;
  const retryDelayMs = options?.retryDelayMs ?? 300;
  const forceRemote = options?.forceRemote === true;
  const cookieReader = options?.cookieReader ?? null;
  const supabase = await createServerSupabaseClient();

  const cookieSession = await readLocalCookieSession(cookieReader);
  const check = await checkCookieSession(cookieSession);

  // Fast path: a signature-verified cookie identity — never block API routes on
  // Auth refresh. Parallel getUser()/refresh under ticket list load was the main
  // 503 storm source. A signed token that has expired is still served up to the
  // dashboard inactivity window (DASHBOARD_ACCESS_TOKEN_EXPIRY_GRACE_SEC): the
  // BROWSER's supabase client owns token refresh. Refreshing server-side across a
  // page's ~10 parallel API calls rotates the refresh token concurrently, races,
  // can overwrite the cookie with a stale token, and wedges auth into 504s.
  if (!forceRemote && check?.status === "valid") {
    return ok(check.user, supabase, true);
  }

  // A token this project never signed (forged / tampered cookie): reject locally.
  // Forwarding it to Supabase Auth would only let anyone burn our Auth rate limit.
  if (check?.status === "invalid") {
    return { user: null, error: INVALID_SESSION_TOKEN_ERROR, usedSessionFallback: false, supabase };
  }

  // (No global "last user" cooldown fallback — that leaked identity across admins.)

  // Need remote validation / refresh — single-flight PER SESSION, keyed by a hash
  // of THIS request's own credential, never by a client-settable user id.
  const requestKey = credentialKey(cookieSession);
  if (requestKey) {
    const shared = refreshInFlightByCredential.get(requestKey);
    if (shared) {
      try {
        const result = await shared;
        if (result.user?.id) {
          const latest = await readVerifiedLocalUser(cookieReader);
          if (latest?.id === result.user.id) {
            return ok(latest, supabase, true);
          }
          return ok(result.user, supabase, result.usedSessionFallback);
        }
      } catch {
        /* fall through to this request's own resolution */
      }
    }
  }

  const run = resolveWithRemoteValidation(supabase, {
    maxAttempts,
    retryDelayMs,
    cookieReader,
  });
  if (requestKey) {
    refreshInFlightByCredential.set(
      requestKey,
      run.finally(() => {
        refreshInFlightByCredential.delete(requestKey);
      })
    );
  }
  return run;
}

/**
 * Safe auth user for API `requireAreaManagerApiAuth` getters.
 * Never throws — network failures fall back to cookie session.
 * Reads the raw Cookie header when next/headers `cookies()` is empty (compile races).
 */
export async function getAuthUserSafe(): Promise<{
  id: string;
  email?: string;
} | null> {
  let cookieReader: ResolveCookieReader | null = null;
  try {
    const store = await cookies();
    const hdrs = await headers();
    const header = hdrs.get("cookie") ?? "";
    const fromStore = store.getAll();
    const pairs =
      fromStore.some((c) => c.name.startsWith("sb-") && c.value)
        ? fromStore
        : parseCookieHeaderPairs(header);
    if (pairs.length > 0) {
      cookieReader = {
        get: (name: string) => pairs.find((c) => c.name === name),
        getAll: () => pairs,
      };
    }
  } catch {
    cookieReader = null;
  }

  const { user } = await resolveSupabaseUser({
    maxAttempts: 2,
    retryDelayMs: 200,
    cookieReader,
  });
  if (!user?.id) return null;
  const jwtEmail = user.email?.trim();
  if (jwtEmail?.includes("@")) {
    return { id: user.id, email: jwtEmail };
  }
  try {
    // Server-side identity cache only (filled from DB-resolved logins). The
    // gm_auth_email cookie is client-settable and is never an identity source.
    const { peekDashboardIdentity } = await import("@/lib/auth/auth-identity-cache");
    const cached = peekDashboardIdentity(user.id)?.email?.trim();
    if (cached?.includes("@")) {
      return { id: user.id, email: cached };
    }
  } catch {
    /* cache is optional */
  }
  return { id: user.id, email: jwtEmail || undefined };
}
