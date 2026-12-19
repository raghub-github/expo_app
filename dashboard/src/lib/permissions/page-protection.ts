/**
 * Page Protection Utilities
 *
 * Server-side utilities to protect dashboard pages based on dashboard access.
 * Uses getUser() (with cookie-session fallback when Auth is unreachable).
 * Irrecoverable refresh failures clear the session; parallel refresh races do not.
 *
 * IMPORTANT: Only send users to /login when Supabase auth itself fails.
 * Authorization / permissions lookup failures must NOT wipe the session UX
 * (that was logging super-admins out when opening Payments under DB load).
 */

import { redirect } from "next/navigation";
import { isRetryablePgError } from "@/lib/db/client";
import { cookies } from "next/headers";
import { resolveSupabaseUser } from "@/lib/auth/resolve-supabase-user";
import {
  peekDashboardIdentity,
  rememberDashboardIdentity,
  DASHBOARD_IDENTITY_EMAIL_COOKIE,
} from "../auth/auth-identity-cache";
import {
  isNetworkOrTransientError,
  isRefreshTokenAlreadyUsed,
  isTimeoutOrAbortError,
} from "@/lib/auth/session-errors";
import {
  getDashboardTypeFromPath,
  hasAccessPointAction,
  getUserPermissions,
  hasDashboardAccess,
  getUserDashboardAccess,
  getSystemUserIdFromAuthUser,
} from "./engine";
import { isOpenDashboardPath } from "./path-mapping";
import type { AccessPointGroup, ActionType, DashboardType } from "../db/schema";

async function loadPagePermissions(
  userId: string,
  email?: string | null
): Promise<Awaited<ReturnType<typeof getUserPermissions>>> {
  try {
    return await getUserPermissions(userId, email);
  } catch (error) {
    if (isRetryablePgError(error)) return null;
    throw error;
  }
}

function rethrowIfNextControlFlow(err: unknown): void {
  if (err == null || typeof err !== "object" || !("digest" in err)) return;
  const digest = String((err as { digest?: unknown }).digest ?? "");
  if (
    digest.startsWith("NEXT_REDIRECT") ||
    digest.startsWith("NEXT_NOT_FOUND") ||
    digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")
  ) {
    throw err;
  }
}

async function getAuthenticatedUser() {
  try {
    const { user, error } = await resolveSupabaseUser({ maxAttempts: 2 });
    if (!user?.id) return { user, error };
    if (typeof user.email === "string" && user.email.includes("@")) {
      return { user, error };
    }
    const cached = peekDashboardIdentity(user.id);
    let email = cached?.email;
    if (!email) {
      try {
        const store = await cookies();
        const v = store.get(DASHBOARD_IDENTITY_EMAIL_COOKIE)?.value?.trim().toLowerCase();
        if (v?.includes("@")) email = v;
      } catch {
        /* cookies() can throw outside a request */
      }
    }
    if (!email) return { user, error };
    if (!cached?.email) {
      rememberDashboardIdentity(user.id, {
        email,
        systemUserNumericId: 0,
        primaryRole: "",
      });
    }
    return { user: { ...user, email }, error };
  } catch (err) {
    rethrowIfNextControlFlow(err);
    if (isTransientPageAuthFailure(err)) {
      return { user: null, error: err };
    }
    throw err;
  }
}

function isTransientPageAuthFailure(error: unknown): boolean {
  return (
    isTimeoutOrAbortError(error) ||
    isNetworkOrTransientError(error) ||
    isRefreshTokenAlreadyUsed(error)
  );
}

/**
 * Require super admin (server-side). Redirects if not.
 */
export async function requireSuperAdminAccess(
  redirectTo: string = "/dashboard"
): Promise<void> {
  const { user, error } = await getAuthenticatedUser();

  if (error || !user?.id) {
    if (error && isTransientPageAuthFailure(error)) {
      redirect(redirectTo);
    }
    if (!user?.id) {
      redirect("/login");
    }
    redirect(redirectTo);
  }

  const userPerms = await loadPagePermissions(user.id, user.email);
  if (!userPerms) {
    redirect(redirectTo);
  }
  if (!userPerms.isSuperAdmin) {
    redirect(redirectTo);
  }
}

/**
 * Resolve the default orders sub-dashboard in one auth round-trip (food → parcel → ride).
 * Redirects to login when the session is missing or invalid.
 */
export async function getDefaultOrdersDashboardHref(): Promise<string | null> {
  const { user, error } = await getAuthenticatedUser();

  if (error || !user?.id) {
    if (error && isTransientPageAuthFailure(error)) {
      return "/dashboard";
    }
    redirect("/login");
  }

  const userPerms = await loadPagePermissions(user.id, user.email);
  if (!userPerms) {
    // Permissions lookup failed (e.g. DB blip) — do not treat as logout.
    return "/dashboard";
  }

  if (userPerms.isSuperAdmin) {
    return "/dashboard/orders/food";
  }

  const [hasFood, hasParcel, hasRide] = await Promise.all([
    hasDashboardAccess(userPerms.systemUserId, "ORDER_FOOD"),
    hasDashboardAccess(userPerms.systemUserId, "ORDER_PARCEL"),
    hasDashboardAccess(userPerms.systemUserId, "ORDER_PERSON_RIDE"),
  ]);

  if (hasFood) return "/dashboard/orders/food";
  if (hasParcel) return "/dashboard/orders/parcel";
  if (hasRide) return "/dashboard/orders/person-ride";

  return null;
}

/**
 * Require any authenticated dashboard agent (same bar as Home).
 * No specific DashboardType grant required — just a valid session with ≥1 dashboard.
 */
export async function requireAnyDashboardAccess(
  redirectTo: string = "/login"
): Promise<void> {
  const { user, error } = await getAuthenticatedUser();

  if (error || !user?.id) {
    if (error && isTransientPageAuthFailure(error)) {
      redirect("/dashboard");
    }
    if (!user?.id) {
      redirect(redirectTo);
    }
    redirect("/dashboard");
  }

  const userPerms = await loadPagePermissions(user.id, user.email);
  if (!userPerms) {
    console.warn(
      `[requireAnyDashboardAccess] permissions unavailable for ${user.email ?? user.id}; soft-fail to /dashboard`
    );
    redirect("/dashboard");
  }
  if (userPerms.isSuperAdmin) {
    return;
  }

  const systemUserId = await getSystemUserIdFromAuthUser(user.id, user.email);
  if (!systemUserId) {
    redirect("/dashboard");
  }
  const dashboards = await getUserDashboardAccess(systemUserId);
  if (dashboards.length === 0) {
    redirect("/dashboard");
  }
}

/**
 * Check if user has access to a dashboard page and redirect if not
 * Use this in server components to protect dashboard pages
 */
export async function requireDashboardAccess(
  dashboardType: DashboardType,
  redirectTo: string = "/dashboard"
): Promise<void> {
  const { user, error } = await getAuthenticatedUser();

  if (error || !user?.id) {
    if (error && isTransientPageAuthFailure(error)) {
      redirect(redirectTo);
    }
    if (!user?.id) {
      redirect("/login");
    }
    redirect(redirectTo);
  }

  const userPerms = await loadPagePermissions(user.id, user.email);
  if (!userPerms) {
    // Authenticated but permissions unavailable (DB timeout / pool pressure).
    // NEVER send to /login — that was the Payments auto-logout bug.
    console.warn(
      `[requireDashboardAccess] permissions unavailable for ${user.email ?? user.id}; soft-fail to ${redirectTo}`
    );
    redirect(redirectTo);
  }
  if (userPerms.isSuperAdmin) {
    return;
  }

  // Special case: Payment dashboard is super admin only
  if (dashboardType === "PAYMENT") {
    redirect(redirectTo);
  }

  const hasAccess = await hasDashboardAccess(userPerms.systemUserId, dashboardType);
  if (!hasAccess) {
    redirect(redirectTo);
  }
}

/**
 * Check if user has access to a dashboard page by path
 * Use this when you have the page path instead of dashboard type
 */
export async function requireDashboardAccessByPath(
  pagePath: string,
  redirectTo: string = "/dashboard"
): Promise<void> {
  if (isOpenDashboardPath(pagePath)) {
    await requireAnyDashboardAccess(redirectTo === "/dashboard" ? "/login" : redirectTo);
    return;
  }

  const dashboardType = getDashboardTypeFromPath(pagePath);

  if (!dashboardType) {
    // Unknown page - deny access
    redirect(redirectTo);
  }

  await requireDashboardAccess(dashboardType, redirectTo);
}

/**
 * Get dashboard access status without redirecting
 * Returns true if user has access, false otherwise
 */
export async function checkDashboardAccess(
  dashboardType: DashboardType
): Promise<boolean> {
  try {
    const { user, error } = await getAuthenticatedUser();

    // Transient Auth blip after idle — do not treat as "no access" (that forces
    // requireSuperAdminAccess → redirect and looks like a crash on All).
    if ((!user?.id) && error && isTransientPageAuthFailure(error)) {
      return true;
    }

    if (error || !user?.id) {
      return false;
    }

    const userPerms = await loadPagePermissions(user.id, user.email);
    if (!userPerms) {
      return false;
    }
    if (userPerms.isSuperAdmin) {
      return true;
    }

    if (dashboardType === "PAYMENT") {
      return false;
    }

    return hasDashboardAccess(userPerms.systemUserId, dashboardType);
  } catch (err) {
    if (isTransientPageAuthFailure(err)) {
      return true;
    }
    console.error("Error checking dashboard access:", err);
    return false;
  }
}

/**
 * Check access-point action without redirecting.
 * Useful for page-level guards that depend on specific feature toggles.
 */
export async function checkDashboardAccessPointAction(
  dashboardType: DashboardType,
  accessPointGroup: AccessPointGroup,
  actionType: ActionType
): Promise<boolean> {
  try {
    const { user, error } = await getAuthenticatedUser();
    if (error || !user?.id) {
      return false;
    }

    const userPerms = await loadPagePermissions(user.id, user.email);
    if (!userPerms) {
      return false;
    }
    if (userPerms.isSuperAdmin) {
      return true;
    }

    const hasAccess = await hasDashboardAccess(userPerms.systemUserId, dashboardType);
    if (!hasAccess) {
      return false;
    }

    return hasAccessPointAction(
      userPerms.systemUserId,
      dashboardType,
      accessPointGroup,
      actionType
    );
  } catch (err) {
    console.error("Error checking dashboard access point action:", err);
    return false;
  }
}
