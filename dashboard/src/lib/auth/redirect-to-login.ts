import { clearDashboardAuthCaches } from "@/lib/dashboard-auth-client-state";
import { isHardSessionDeathCode } from "@/lib/auth/session-errors";

declare global {
  interface Window {
    __gatiRedirectingToLogin?: boolean;
    __gatiAuthFetchGuardInstalled?: boolean;
    __gatiNativeFetch?: typeof fetch;
  }
}

/**
 * Hard-redirect to /login when the session is dead.
 * Idempotent so parallel 401s don't spam navigation.
 */
export function redirectToLoginOnSessionExpired(options?: {
  reason?: string;
  redirectPath?: string;
  clearServerCookies?: boolean;
}): void {
  if (typeof window === "undefined") return;
  if (window.__gatiRedirectingToLogin) return;

  const path = window.location.pathname;
  if (path === "/login" || path.startsWith("/login?")) return;

  window.__gatiRedirectingToLogin = true;
  clearDashboardAuthCaches();

  const fallbackRedirect =
    `${window.location.pathname}${window.location.search}` || "/dashboard";
  const params = new URLSearchParams();
  params.set("expired", "1");
  params.set("redirect", options?.redirectPath ?? fallbackRedirect);
  if (options?.reason) params.set("reason", options.reason);

  const go = () => {
    window.location.href = `/login?${params.toString()}`;
  };

  if (options?.clearServerCookies === false) {
    go();
    return;
  }

  // Best-effort cookie clear; always navigate even if logout fails.
  fetch("/api/auth/logout", { method: "POST", credentials: "include" })
    .catch(() => {})
    .finally(go);
}

/** True for API/session payloads that mean the user must sign in again. */
export function isUnauthenticatedApiPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const p = payload as { error?: unknown; code?: unknown; message?: unknown };
  const code = String(p.code ?? "").toUpperCase();
  if (
    code === "SESSION_REQUIRED" ||
    code === "SESSION_INVALID" ||
    code === "SESSION_EXPIRED" ||
    code === "UNAUTHENTICATED"
  ) {
    return true;
  }
  return isUnauthenticatedErrorMessage(
    [p.error, p.message].filter((x) => typeof x === "string").join(" ")
  );
}

/** True for human-readable auth failure strings (never show these in UI banners). */
export function isUnauthenticatedErrorMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  const m = message.trim().toLowerCase();
  if (!m) return false;
  return (
    m === "not authenticated" ||
    m.includes("not authenticated") ||
    m.includes("session required") ||
    m.includes("session invalid") ||
    m.includes("session expired") ||
    m.includes("your session has expired") ||
    m.includes("sign in required") ||
    m.includes("please log in") ||
    m.includes("please sign in") ||
    m.includes("redirecting to login")
  );
}

/**
 * If `error` is an auth/session failure, logout + redirect and return true.
 * Call sites should skip rendering banners when this returns true.
 */
export function redirectIfUnauthenticatedError(
  error: unknown,
  reason = "not_authenticated"
): boolean {
  if (typeof window === "undefined") return false;
  if (window.__gatiRedirectingToLogin) return true;

  if (typeof error === "string" && isUnauthenticatedErrorMessage(error)) {
    if (
      error.toLowerCase().includes("expired") ||
      error.toLowerCase().includes("invalid")
    ) {
      redirectToLoginOnSessionExpired({ reason });
      return true;
    }
    return false;
  }
  if (error instanceof Error && isUnauthenticatedErrorMessage(error.message)) {
    const msg = error.message.toLowerCase();
    if (msg.includes("expired") || msg.includes("invalid")) {
      redirectToLoginOnSessionExpired({ reason });
      return true;
    }
    return false;
  }
  if (isSessionExpiredApiError(error)) {
    redirectToLoginOnSessionExpired({ reason });
    return true;
  }
  if (isUnauthenticatedApiPayload(error)) {
    const code =
      error && typeof error === "object"
        ? String((error as { code?: unknown }).code ?? "").toUpperCase()
        : "";
    if (isHardSessionDeathCode(code)) {
      redirectToLoginOnSessionExpired({ reason: code || reason });
      return true;
    }
  }
  return false;
}

export function isSessionExpiredApiError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object" && error !== null) {
    const e = error as { status?: number | string; data?: { code?: string; error?: string }; message?: string };
    if (isHardSessionDeathCode(e.data?.code)) return true;
    // Generic 401/403 without an explicit dead-session code may be abort/transient — do not logout.
    if (typeof e.data?.error === "string" && isUnauthenticatedErrorMessage(e.data.error)) {
      return isHardSessionDeathCode(e.data.code);
    }
    if (typeof e.message === "string" && isUnauthenticatedErrorMessage(e.message)) {
      return isHardSessionDeathCode(e.data?.code);
    }
  }
  return false;
}

const AUTH_FETCH_SKIP_PREFIXES = [
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/callback",
  "/api/auth/otp",
  "/api/auth/verify",
  "/api/auth/force-logout",
  // Live-map ticket mint — soft-fails to HTTP poll; never a session death signal.
  "/api/auth/ws-ticket",
];

function resolveFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (typeof Request !== "undefined" && input instanceof Request) return input.url;
  return String(input);
}

function headerValue(input: RequestInfo | URL, init: RequestInit | undefined, name: string): string | null {
  const fromInit = init?.headers;
  if (fromInit) {
    try {
      const value = new Headers(fromInit).get(name);
      if (value != null) return value;
    } catch {
      /* ignore invalid HeadersInit */
    }
  }
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.headers.get(name);
  }
  return null;
}

/** Next App Router RSC / prefetch / server-action requests — never inspect these. */
function isNextRouterFetch(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (headerValue(input, init, "RSC") === "1") return true;
  if (headerValue(input, init, "Next-Router-Prefetch")) return true;
  if (headerValue(input, init, "Next-Router-Segment-Prefetch")) return true;
  if (headerValue(input, init, "Next-Router-State-Tree")) return true;
  if (headerValue(input, init, "Next-Action")) return true;
  const url = resolveFetchUrl(input);
  try {
    const parsed = url.startsWith("http") ? new URL(url) : new URL(url, window.location.origin);
    if (parsed.searchParams.has("_rsc")) return true;
  } catch {
    /* ignore */
  }
  return false;
}

function shouldGuardApiUrl(url: string): boolean {
  try {
    const path = url.startsWith("http") ? new URL(url).pathname : url.split("?")[0] || "";
    if (!path.startsWith("/api/")) return false;
    if (AUTH_FETCH_SKIP_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Patch `window.fetch` once so any dashboard `/api/*` 401/auth failure
 * logs the user out instead of leaving pages to render "Not authenticated" banners.
 * Install from the authenticated shell only.
 *
 * Next.js App Router navigations (RSC) must call native fetch unchanged —
 * wrapping them in an async function makes "Failed to fetch" (dev server
 * restart / OOM / compile) surface as a console TypeError overlay.
 */
export function installDashboardAuthFetchGuard(): void {
  if (typeof window === "undefined") return;

  const nativeFetch = window.__gatiNativeFetch ?? window.fetch.bind(window);
  window.__gatiNativeFetch = nativeFetch;
  window.__gatiAuthFetchGuardInstalled = true;

  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (isNextRouterFetch(input, init) || !shouldGuardApiUrl(resolveFetchUrl(input))) {
      return nativeFetch(input, init);
    }
    return inspectApiAuthFetch(nativeFetch, input, init);
  };
}

const SESSION_RECHECK_DELAY_MS = 1200;
let sessionRecheckInFlight: Promise<"alive" | "dead" | "unknown"> | null = null;

/**
 * SESSION_INVALID describes the cookies that request carried. Another tab or
 * request may have just refreshed them, so ask again with the current cookies.
 * Single-flight: a page's parallel 401s share one probe.
 */
function recheckSession(nativeFetch: typeof fetch): Promise<"alive" | "dead" | "unknown"> {
  sessionRecheckInFlight ??= (async () => {
    try {
      await new Promise((r) => setTimeout(r, SESSION_RECHECK_DELAY_MS));
      const res = await nativeFetch("/api/auth/session-status", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok && res.status !== 401) return "unknown";
      const body = (await res.json()) as { authenticated?: boolean; code?: string } | null;
      if (body?.authenticated === true) return "alive";
      return body?.code === "SESSION_REQUIRED" || isHardSessionDeathCode(body?.code)
        ? "dead"
        : "unknown";
    } catch {
      return "unknown";
    } finally {
      sessionRecheckInFlight = null;
    }
  })();
  return sessionRecheckInFlight;
}

async function inspectApiAuthFetch(
  nativeFetch: typeof fetch,
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  let response: Response;
  try {
    response = await nativeFetch(input, init);
  } catch (err) {
    // Network / abort — never treat as session death. Re-throw for the caller.
    throw err;
  }

  try {
    if (window.__gatiRedirectingToLogin) return response;
    const path = window.location.pathname || "";
    if (path === "/login" || path.startsWith("/login/")) return response;

    const url = resolveFetchUrl(input);

    // Auth session probes: only hard-logout on explicit dead-session codes.
    const pathname = url.startsWith("http") ? new URL(url).pathname : url.split("?")[0] || "";
    const isAuthProbe =
      pathname === "/api/auth/session" ||
      pathname === "/api/auth/session-status" ||
      pathname === "/api/auth/bootstrap";

    if (response.status !== 401 && response.status !== 403) return response;

    const contentType = response.headers.get("content-type") ?? "";
    let payload: unknown = null;
    if (contentType.includes("application/json")) {
      try {
        payload = await response.clone().json();
      } catch {
        payload = null;
      }
    }

    const code =
      payload && typeof payload === "object"
        ? String((payload as { code?: unknown }).code ?? "").toUpperCase()
        : "";
    // Never hard-logout on transient/abort/permission-denied codes.
    // (499/503 already returned above — status here is only 401|403.)
    if (
      code === "SERVICE_UNAVAILABLE" ||
      code === "REQUEST_ABORTED" ||
      code === "FORBIDDEN" ||
      code === "SESSION_REQUIRED" ||
      code === "UNAUTHENTICATED" ||
      !code
    ) {
      return response;
    }

    // Bare 403 without a dead-session code is usually RBAC, not auth death.
    if (response.status === 403 && !isHardSessionDeathCode(code)) {
      return response;
    }

    if (code === "SESSION_INVALID") {
      const verdict = await recheckSession(nativeFetch);
      if (verdict !== "dead") {
        const method = (
          init?.method ?? (input instanceof Request ? input.method : "GET")
        ).toUpperCase();
        if (verdict === "alive" && method === "GET") return await nativeFetch(input, init);
        // Callers log out on SESSION_INVALID themselves; hand them a retryable error.
        return new Response(
          JSON.stringify({
            success: false,
            error: "Service temporarily unavailable",
            code: "SERVICE_UNAVAILABLE",
          }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        );
      }
    }

    if (isAuthProbe) {
      // SESSION_REQUIRED on bootstrap/session probes is often a transient race right
      // after set-cookie or during parallel ticket-detail loads — never hard-logout for it.
      if (isHardSessionDeathCode(code)) {
        redirectToLoginOnSessionExpired({ reason: code });
      }
      return response;
    }

    // Only hard-logout on explicit dead-session codes — bare 401 may be abort/transient.
    if (isHardSessionDeathCode(code)) {
      redirectToLoginOnSessionExpired({ reason: code });
    }
  } catch {
    // Never break the original caller.
  }

  return response;
}
