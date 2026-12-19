/**
 * User Mapping: Supabase Auth Users <-> System Users
 * 
 * This module handles the mapping between Supabase Auth users (auth.users)
 * and our custom system_users table for authorization.
 * 
 * Mapping Strategy:
 * - Email is used as the primary link (system_users.email = auth.users.email)
 * - Supabase auth user ID (UUID) can be stored in system_users for direct lookup
 * - Fallback: Use email if UUID mapping doesn't exist
 */

import { getDb, getSql, withPgRetry, isRetryablePgError } from "../db/client";
import { eq, and, isNull, sql, type InferSelectModel } from "drizzle-orm";
import { systemUsers } from "../db/schema";
import { peekDashboardIdentity } from "./auth-identity-cache";

type SystemUserRow = InferSelectModel<typeof systemUsers>;

export interface SystemUser {
  id: number;
  system_user_id: string;
  email: string;
  mobile: string;
  full_name: string;
  primary_role: string;
  status: string;
  can_toggle_portal: boolean;
  supabase_auth_id?: string; // Supabase auth.users.id (UUID)
}

// Request-level cache to avoid duplicate queries within the same request
const requestCache = new Map<string, { data: SystemUser | null; timestamp: number }>();
const CACHE_TTL = 1000; // 1 second cache per request

/**
 * Find system user by Supabase auth user ID (UUID).
 * `system_users.system_user_id` matches `auth.uid()::text` (see ticket RLS migrations).
 * Uses the unique index on system_user_id — avoids slow email / LOWER(TRIM) fallbacks.
 */
/**
 * Resolve a dashboard `system_users` row for the current Supabase session.
 * Tries `system_users.system_user_id = auth.uid()` first (ticket/agent pattern), then email.
 * Keeps bootstrap and dashboard-access aligned with `getUserPermissions` / permission engine.
 */
export async function resolveSystemUserForSupabaseAuth(
  supabaseAuthId: string,
  email?: string | null
): Promise<SystemUser | null> {
  const id = supabaseAuthId?.trim();
  if (id) {
    const byAuth = await getSystemUserByAuthId(id);
    if (byAuth) return byAuth;
  }
  const resolvedEmail =
    email?.trim() || (id ? peekDashboardIdentity(id)?.email : "") || "";
  if (resolvedEmail) {
    return getSystemUserByEmail(resolvedEmail);
  }
  return null;
}

export async function getSystemUserByAuthId(
  supabaseAuthId: string
): Promise<SystemUser | null> {
  try {
    const id = supabaseAuthId?.trim();
    if (!id) return null;

    const cacheKey = `authid:${id}`;
    const cached = requestCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.timestamp < CACHE_TTL) {
      return cached.data;
    }

    const notDeleted = isNull(systemUsers.deletedAt);

    const result = await withPgRetry(() => {
      const db = getDb();
      return db
        .select({
          id: systemUsers.id,
          system_user_id: systemUsers.systemUserId,
          email: systemUsers.email,
          mobile: systemUsers.mobile,
          full_name: systemUsers.fullName,
          primary_role: systemUsers.primaryRole,
          status: systemUsers.status,
          can_toggle_portal: systemUsers.canTogglePortal,
        })
        .from(systemUsers)
        .where(and(eq(systemUsers.systemUserId, id), notDeleted))
        .limit(1);
    }, "getSystemUserByAuthId");

    let userData: SystemUser | null = null;
    if (result.length > 0) {
      const user = result[0];
      const numericId = Number(user.id);
      if (Number.isFinite(numericId)) {
        userData = {
          id: numericId,
          system_user_id: user.system_user_id,
          email: user.email,
          mobile: user.mobile,
          full_name: user.full_name,
          primary_role: user.primary_role,
          status: user.status,
          can_toggle_portal: Boolean(user.can_toggle_portal),
        };
      }
    }

    requestCache.set(cacheKey, { data: userData, timestamp: now });
    if (requestCache.size > 100) {
      for (const [key, value] of requestCache.entries()) {
        if (now - value.timestamp > CACHE_TTL) {
          requestCache.delete(key);
        }
      }
    }

    return userData;
  } catch (error) {
    if (isRetryablePgError(error)) {
      throw error;
    }
    if (error instanceof Error) {
      const isConnectionError =
        error.message.includes("CONNECT_TIMEOUT") ||
        error.message.includes("CONNECTION_DESTROYED") ||
        error.message.includes("ECONNRESET") ||
        error.message.includes("ECONNREFUSED") ||
        error.message.includes("ETIMEDOUT") ||
        error.message.includes("ENOTFOUND");
      if (isConnectionError) {
        throw error;
      }
    }
    return null;
  }
}

/**
 * Find system user by email
 * This is the primary mapping method
 */
export async function getSystemUserByEmail(
  email: string | null | undefined
): Promise<SystemUser | null> {
  return lookupSystemUserByEmail(email, false);
}

/**
 * Like getSystemUserByEmail, but a failed query THROWS instead of returning null.
 * Use wherever "no such user" and "could not ask the DB" must not be confused —
 * login validation turned a query timeout into "account not registered".
 */
export async function getSystemUserByEmailStrict(
  email: string | null | undefined
): Promise<SystemUser | null> {
  return lookupSystemUserByEmail(email, true);
}

async function lookupSystemUserByEmail(
  email: string | null | undefined,
  strict: boolean
): Promise<SystemUser | null> {
  try {
    if (!email || typeof email !== 'string' || email.trim() === '') {
      return null;
    }

    const normalizedEmail = email.toLowerCase().trim();

    const cacheKey = `email:${normalizedEmail}`;
    const cached = requestCache.get(cacheKey);
    const now = Date.now();
    if (cached && (now - cached.timestamp) < CACHE_TTL) {
      return cached.data;
    }

    // Only consider non-deleted users
    const notDeleted = isNull(systemUsers.deletedAt);

    // Try exact match first (emails in DB should be lowercase)
    let result = await withPgRetry(() => {
      const db = getDb();
      return db
        .select({
          id: systemUsers.id,
          system_user_id: systemUsers.systemUserId,
          email: systemUsers.email,
          mobile: systemUsers.mobile,
          full_name: systemUsers.fullName,
          primary_role: systemUsers.primaryRole,
          status: systemUsers.status,
          can_toggle_portal: systemUsers.canTogglePortal,
        })
        .from(systemUsers)
        .where(and(eq(systemUsers.email, normalizedEmail), notDeleted))
        .limit(1);
    }, "getSystemUserByEmail");

    // If no result, try case-insensitive + trim-insensitive via raw SQL (handles DB storage quirks)
    if (result.length === 0) {
      try {
        const rawRows = await withPgRetry(() => {
          const sqlClient = getSql();
          return sqlClient`
          SELECT id, system_user_id, email, mobile, full_name, primary_role, status, can_toggle_portal
          FROM system_users
          WHERE LOWER(TRIM(email)) = ${normalizedEmail}
            AND deleted_at IS NULL
          LIMIT 1
        `;
        }, "getSystemUserByEmail.fallback");
        if (rawRows.length > 0) {
          const row = rawRows[0] as {
            id: number | string;
            system_user_id: string;
            email: string;
            mobile: string;
            full_name: string;
            primary_role: string;
            status: string;
            can_toggle_portal: boolean | null;
          };
          const numericId = Number(row.id);
          if (!Number.isFinite(numericId)) {
            result = [];
          } else {
            result = [{
              id: numericId,
              system_user_id: row.system_user_id,
              email: row.email,
              mobile: row.mobile,
              full_name: row.full_name,
              primary_role: row.primary_role as SystemUserRow["primaryRole"],
              status: row.status as SystemUserRow["status"],
              can_toggle_portal: Boolean(row.can_toggle_portal),
            }];          }
        }
      } catch (rawErr) {
        if (strict || isRetryablePgError(rawErr)) throw rawErr;
        // Ignore raw fallback errors; result stays empty
      }
    }

    let userData: SystemUser | null = null;
    if (result.length > 0) {
      const user = result[0];
      const numericId = Number(user.id);
      if (!Number.isFinite(numericId)) {
        return null;
      }
      userData = {
        id: numericId,
        system_user_id: user.system_user_id,
        email: user.email,
        mobile: user.mobile,
        full_name: user.full_name,
        primary_role: user.primary_role,
        status: user.status,
        can_toggle_portal: Boolean(user.can_toggle_portal),
      };
    }

    requestCache.set(cacheKey, { data: userData, timestamp: now });

    if (requestCache.size > 100) {
      for (const [key, value] of requestCache.entries()) {
        if ((now - value.timestamp) > CACHE_TTL) {
          requestCache.delete(key);
        }
      }
    }

    return userData;
  } catch (error) {
    if (strict || isRetryablePgError(error)) throw error;
    if (error instanceof Error) {
      const isConnectionError =
        error.message.includes('CONNECT_TIMEOUT') ||
        error.message.includes('CONNECTION_DESTROYED') ||
        error.message.includes('ECONNRESET') ||
        error.message.includes('ECONNREFUSED') ||
        error.message.includes('ETIMEDOUT') ||
        error.message.includes('ENOTFOUND');
      if (isConnectionError) {
        throw error;
      }
    }
    return null;
  }
}

/**
 * Create or link Supabase auth user to system user
 */
export async function linkAuthUserToSystemUser(
  supabaseAuthId: string,
  email: string
): Promise<SystemUser | null> {
  const db = getDb();

  try {
    // 1. Try to find existing system user by email
    let systemUser = await getSystemUserByEmail(email);

    if (systemUser) {
      // 2. Update with Supabase auth ID if column exists
      // await db.update(systemUsers).set({ supabase_auth_id: supabaseAuthId }).where(eq(systemUsers.id, systemUser.id));
      return systemUser;
    }

    // 3. If no system user exists, this might be a customer/rider/merchant
    // They should be created through their respective onboarding flows
    // For dashboard users, they must be pre-created by Super Admin
    
    return null;
  } catch (error) {
    console.error("Error linking auth user to system user:", error);
    return null;
  }
}

/**
 * Check if user account is active and approved
 */
export async function isUserAccountActive(
  systemUserId: number
): Promise<boolean> {
  const db = getDb();

  try {
    const result = await withPgRetry(
      () =>
        db
          .select({
            status: systemUsers.status,
            deletedAt: systemUsers.deletedAt,
            accountLockedUntil: systemUsers.accountLockedUntil,
          })
          .from(systemUsers)
          .where(eq(systemUsers.id, systemUserId))
          .limit(1),
      "isUserAccountActive"
    );

    if (result.length === 0) {
      return false;
    }

    const user = result[0];

    // Check if status is ACTIVE
    if (user.status !== "ACTIVE") {
      return false;
    }

    // Check if account is deleted
    if (user.deletedAt !== null) {
      return false;
    }

    // Check if account is locked
    if (user.accountLockedUntil !== null) {
      const now = new Date();
      const lockedUntil = new Date(user.accountLockedUntil);
      if (lockedUntil > now) {
        return false; // Still locked
      }
    }

    return true;
  } catch (error) {
    console.error("Error checking user account status:", error);
    throw error;
  }
}
