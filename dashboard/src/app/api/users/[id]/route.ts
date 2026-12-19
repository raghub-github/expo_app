/**
 * User Management API Routes
 * GET /api/users/[id] - Get user details
 * PUT /api/users/[id] - Update user
 * DELETE /api/users/[id] - Delete user (soft delete)
 */

import { NextRequest, NextResponse } from "next/server";
import { authFailureResponse, getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { resolveSystemUserForSupabaseAuth } from "@/lib/auth/user-mapping";
import {
  getSystemUserById,
  getSystemUserByEmail,
  updateSystemUser,
  deleteSystemUser,
  activateSystemUser,
  deactivateSystemUser,
} from "@/lib/db/operations/users";
import { checkPermission, isSuperAdmin } from "@/lib/permissions/engine";
import { logAPICall, logUserAction } from "@/lib/auth/activity-tracker";
import {
  logUserUpdate,
  logUserDeletion,
  logUserActivation,
  logUserDeactivation,
} from "@/lib/audit/audit-logger";
import { logActionByAuth } from "@/lib/audit/logger";
import { getDb } from "@/lib/db/client";
import { dashboardAccess, dashboardAccessPoints, areaManagers, type DashboardType } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { getAreaManagerByUserId } from "@/lib/area-manager/auth";

export const runtime = 'nodejs';

/**
 * GET /api/users/[id]
 * Get user details
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) return authFailureResponse(auth);
    const user = auth.user;

    // Check permission
    const hasPermission =
      (await isSuperAdmin(user.id, user.email ?? "")) ||
      (await checkPermission(
        user.id,
        user.email ?? "",
        "USERS",
        "VIEW"
      ));

    if (!hasPermission) {
      return NextResponse.json(
        { success: false, error: "Insufficient permissions" },
        { status: 403 }
      );
    }

    const { id } = await params;
    const userId = parseInt(id);
    if (isNaN(userId)) {
      return NextResponse.json(
        { success: false, error: "Invalid user ID" },
        { status: 400 }
      );
    }

    const targetUser = await getSystemUserById(userId);
    if (!targetUser) {
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 }
      );
    }

    // Fetch reportsTo user details if reportsToId exists
    let reportsToUser = null;
    if (targetUser.reportsToId) {
      reportsToUser = await getSystemUserById(targetUser.reportsToId);
      if (reportsToUser) {
        reportsToUser = {
          id: reportsToUser.id,
          systemUserId: reportsToUser.systemUserId,
          fullName: reportsToUser.fullName,
          primaryRole: reportsToUser.primaryRole,
        };
      }
    }

    // Include area_managers data if user is an Area Manager
    const areaManager = await getAreaManagerByUserId(userId);
    if (areaManager) {
      (targetUser as any).areaCode = areaManager.areaCode;
      (targetUser as any).localityCode = areaManager.localityCode;
      (targetUser as any).city = areaManager.city;
    }

    // Include reportsTo user in response
    const userData: any = { ...targetUser };
    if (reportsToUser) {
      userData.reportsTo = reportsToUser;
    }

    return NextResponse.json({
      success: true,
      data: userData,
    });
  } catch (error) {
    console.error("[GET /api/users/[id]] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/users/[id]
 * Update user
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) return authFailureResponse(auth);
    const user = auth.user;

    // Get user permissions (this includes system user and super admin check in one call)
    const { getUserPermissions } = await import("@/lib/permissions/engine");
    const userPerms = await getUserPermissions(user.id, user.email ?? "");
    const userIsSuperAdmin =
      Boolean(userPerms?.isSuperAdmin) || (await isSuperAdmin(user.id, user.email ?? ""));
    let systemUser: { id: number; fullName: string };
    if (userPerms) {
      const systemUserRow = await getSystemUserById(userPerms.systemUserId);
      if (!systemUserRow) {
        return NextResponse.json(
          { success: false, error: "User not found in system" },
          { status: 404 }
        );
      }
      systemUser = { id: systemUserRow.id, fullName: systemUserRow.fullName ?? "" };
    } else if (userIsSuperAdmin) {
      const resolved = await resolveSystemUserForSupabaseAuth(user.id, user.email);
      if (!resolved) {
        return NextResponse.json(
          { success: false, error: "User not found in system" },
          { status: 404 }
        );
      }
      systemUser = { id: resolved.id, fullName: resolved.full_name ?? "" };
    } else {
      return NextResponse.json(
        { success: false, error: "User not found in system" },
        { status: 404 }
      );
    }

    // Check permission (use cached userPerms if available, otherwise call checkPermission)
    // For super admin, they have all permissions
    const hasPermission = userIsSuperAdmin || await checkPermission(
      user.id,
      user.email ?? "",
      "USERS",
      "UPDATE"
    );

    if (!hasPermission) {
      return NextResponse.json(
        { success: false, error: "Insufficient permissions" },
        { status: 403 }
      );
    }

    const { id } = await params;
    const userId = parseInt(id);
    if (isNaN(userId)) {
      return NextResponse.json(
        { success: false, error: "Invalid user ID" },
        { status: 400 }
      );
    }

    // Get current user data for audit
    const oldUser = await getSystemUserById(userId);
    if (!oldUser) {
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 }
      );
    }

    // Parse request body
    const body = await request.json();
    let { 
      dashboardAccess: dashboardAccessData, 
      accessPoints: accessPointsData,
      subrole,
      subrole_other,
      suspension_expires_at,
      area_code,
      locality_code,
      city,
      ...updates 
    } = body;
    console.info("[PUT /api/users/[id]] incoming access payload", {
      userId,
      dashboardAccessCount: Array.isArray(dashboardAccessData) ? dashboardAccessData.length : 0,
      accessPointsCount: Array.isArray(accessPointsData) ? accessPointsData.length : 0,
      includesStatusToggle:
        Array.isArray(accessPointsData) &&
        accessPointsData.some(
          (p: any) =>
            String(p?.dashboardType).trim().toUpperCase() === "TICKET" &&
            String(p?.accessPointGroup).trim().toUpperCase() === "TICKET_AGENT_STATUS_TOGGLE"
        ),
    });

    const normalizeRoleValue = (value: string) => value.replace(/\s+/g, " ").trim();
    if (typeof updates.primary_role === "string") {
      updates.primary_role = normalizeRoleValue(updates.primary_role);
      if (!updates.primary_role) {
        delete updates.primary_role;
      }
    }
    
    // Handle suspension_expires_at separately
    if (suspension_expires_at !== undefined) {
      updates.suspension_expires_at = suspension_expires_at 
        ? (typeof suspension_expires_at === 'string' ? new Date(suspension_expires_at) : suspension_expires_at)
        : null;
    }
    
    // Handle subrole fields separately
    if (subrole !== undefined) {
      updates.subrole = subrole;
    }
    if (subrole === "OTHER" && subrole_other !== undefined) {
      updates.subroleOther = subrole_other;
    } else if (subrole !== "OTHER") {
      updates.subroleOther = null; // Clear subrole_other if not "OTHER"
    }

    // Normalize mobile numbers if provided
    const { normalizeMobileNumber } = await import("@/lib/utils/mobile-normalizer");
    if (updates.mobile) {
      updates.mobile = normalizeMobileNumber(updates.mobile);
    }
    if (updates.alternate_mobile) {
      updates.alternate_mobile = normalizeMobileNumber(updates.alternate_mobile);
    }

    if (updates.primary_role === "SUPER_ADMIN") {
      const { DASHBOARD_DEFINITIONS } = await import("@/components/users/DashboardAccessSelector");
      const dashboards = Object.keys(DASHBOARD_DEFINITIONS);

      dashboardAccessData = dashboards.map((dashboardType) => ({
        dashboardType,
        accessLevel: "FULL_ACCESS",
      }));

      accessPointsData = dashboards.flatMap((dashboardType) =>
        DASHBOARD_DEFINITIONS[dashboardType as keyof typeof DASHBOARD_DEFINITIONS].accessPoints.map((ap) => ({
          dashboardType,
          accessPointGroup: ap.group,
        }))
      );
    }

    // Prevent super admin from changing their own role
    if (updates.primary_role !== undefined && userId === systemUser.id) {
      if (oldUser.primaryRole === "SUPER_ADMIN") {
        return NextResponse.json(
          { success: false, error: "Super admins cannot change their own role for security reasons" },
          { status: 403 }
        );
      }
    }

    // Prevent any user (including other super admins) from changing a SUPER_ADMIN user's
    // role or status via the dashboard UI. These accounts are locked for safety.
    if (
      (updates.primary_role !== undefined || updates.status !== undefined) &&
      oldUser.primaryRole === "SUPER_ADMIN" &&
      userId !== systemUser.id
    ) {
      return NextResponse.json(
        {
          success: false,
          error: "Super admin accounts cannot be modified from the dashboard. Contact the platform owner for changes.",
        },
        { status: 403 }
      );
    }

    // If updating role or status, require super admin
    if (updates.primary_role !== undefined || updates.status !== undefined) {
      if (!userIsSuperAdmin) {
        return NextResponse.json(
          { success: false, error: "Super admin access required to update role or status" },
          { status: 403 }
        );
      }
      // Set approved_by and approved_at when super admin updates role/status
      updates.approved_by = systemUser.id;
      updates.approved_at = new Date();
    }

    // If role is being changed, regenerate system_user_id
    if (updates.primary_role !== undefined && updates.primary_role !== oldUser.primaryRole) {
      const { generateSystemUserId } = await import("@/lib/utils/user-id-generator");
      const newSystemUserId = await generateSystemUserId(updates.primary_role);
      updates.system_user_id = newSystemUserId;
    }

    // Update user
    const updatedUser = await updateSystemUser(userId, updates);

    if (!updatedUser) {
      return NextResponse.json(
        { success: false, error: "Failed to update user" },
        { status: 500 }
      );
    }

    // Update area_managers if this user is an Area Manager and area_code/locality_code/city provided
    const isAreaManager =
      updatedUser.primaryRole === "AREA_MANAGER_MERCHANT" ||
      updatedUser.primaryRole === "AREA_MANAGER_RIDER";
    if (
      isAreaManager &&
      (area_code !== undefined || locality_code !== undefined || city !== undefined)
    ) {
      const db = getDb();
      const existing = await getAreaManagerByUserId(userId);
      const managerType =
        updatedUser.primaryRole === "AREA_MANAGER_MERCHANT" ? "MERCHANT" : "RIDER";
      if (existing) {
        const amUpdates: { areaCode?: string | null; localityCode?: string | null; city?: string | null; updatedAt: Date } = {
          updatedAt: new Date(),
        };
        if (area_code !== undefined) amUpdates.areaCode = area_code?.trim() || null;
        if (locality_code !== undefined) amUpdates.localityCode = locality_code?.trim() || null;
        if (city !== undefined) amUpdates.city = city?.trim() || null;
        await db.update(areaManagers).set(amUpdates).where(eq(areaManagers.userId, userId));
      } else {
        await db.insert(areaManagers).values({
          userId,
          managerType,
          areaCode: area_code?.trim() || null,
          localityCode: locality_code?.trim() || null,
          city: city?.trim() || null,
          status: "ACTIVE",
        });
      }
    }

    // Calculate changed fields
    const changedFields: string[] = [];
    Object.keys(updates).forEach((key) => {
      if (oldUser[key as keyof typeof oldUser] !== updatedUser[key as keyof typeof updatedUser]) {
        changedFields.push(key);
      }
    });

    // Log activity
    const ipAddress = request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || undefined;
    await logUserAction(
      systemUser.id,
      "UPDATE",
      "USER",
      userId.toString(),
      true,
      { changedFields },
      ipAddress
    );

    await logUserUpdate(
      systemUser.id,
      userId,
      oldUser,
      updatedUser,
      changedFields,
      ipAddress
    );

    // Update dashboard access if provided and user is super admin
    let accessPointsPersistedSummary:
      | {
          activeAccessPointsCount: number;
          hasTicketAgentStatusToggle: boolean;
          ticketAgentStatusToggleActions: string[];
        }
      | null = null;
    if (userIsSuperAdmin && (dashboardAccessData || accessPointsData)) {
      const db = getDb();

      // Update dashboard access
      if (dashboardAccessData && Array.isArray(dashboardAccessData)) {
        // Get current dashboard access
        const currentAccess = await db
          .select()
          .from(dashboardAccess)
          .where(eq(dashboardAccess.systemUserId, userId));

        const currentTypes = new Set(currentAccess.map(a => a.dashboardType));
        const newTypes = new Set(dashboardAccessData.map((a: any) => a.dashboardType));

        // Remove access for dashboards not in new list
        for (const current of currentAccess) {
          if (!newTypes.has(current.dashboardType)) {
            await db
              .update(dashboardAccess)
              .set({
                isActive: false,
                revokedAt: new Date(),
                revokedBy: systemUser.id,
                revokeReason: "Removed by super admin",
              })
              .where(
                and(
                  eq(dashboardAccess.systemUserId, userId),
                  eq(dashboardAccess.dashboardType, current.dashboardType)
                )
              );
          }
        }

        // Add or update access for dashboards in new list
        for (const access of dashboardAccessData) {
          const existing = currentAccess.find(a => a.dashboardType === access.dashboardType);
          if (existing) {
            await db
              .update(dashboardAccess)
              .set({
                accessLevel: access.accessLevel || "FULL_ACCESS",
                isActive: true,
                revokedAt: null,
                revokedBy: null,
                revokeReason: null,
                updatedAt: new Date(),
              })
              .where(eq(dashboardAccess.id, existing.id));
          } else {
            await db.insert(dashboardAccess).values({
              systemUserId: userId,
              dashboardType: access.dashboardType,
              accessLevel: access.accessLevel || "FULL_ACCESS",
              isActive: true,
              grantedBy: systemUser.id,
              grantedByName: systemUser.fullName,
            });
          }
        }
      }

      // Update access points
      if (accessPointsData && Array.isArray(accessPointsData)) {
        // Get current access points
        const currentPoints = await db
          .select()
          .from(dashboardAccessPoints)
          .where(eq(dashboardAccessPoints.systemUserId, userId));

        // Create a map of current points by dashboard, group, and orderType
        // Include orderType in key for service-specific access points
        const currentPointsMap = new Map(
          currentPoints.map(p => [
            `${p.dashboardType}:${p.accessPointGroup}:${p.orderType || ''}`, 
            p
          ])
        );

        // Get access point definitions
        const { DASHBOARD_DEFINITIONS } = await import("@/components/users/DashboardAccessSelector");
        const allAccessPointDefs = Object.values(DASHBOARD_DEFINITIONS).flatMap((d) => d.accessPoints);

        // Helper function to extract orderType from access point group
        const getOrderType = (accessPoint: any): string | undefined => {
          if (accessPoint.orderType) return accessPoint.orderType;
          const group = accessPoint.accessPointGroup;
          if (group.endsWith('_FOOD')) return 'food';
          if (group.endsWith('_PARCEL')) return 'parcel';
          if (group.endsWith('_PERSON_RIDE')) return 'person_ride';
          if (accessPoint.dashboardType === "ORDER_FOOD") return "food";
          if (accessPoint.dashboardType === "ORDER_PARCEL") return "parcel";
          if (accessPoint.dashboardType === "ORDER_PERSON_RIDE") return "person_ride";
          return undefined;
        };

        // Process new access points
        const newPointsMap = new Map<string, any>();
        for (const accessPoint of accessPointsData) {
          const orderType = getOrderType(accessPoint);
          const key = `${accessPoint.dashboardType}:${accessPoint.accessPointGroup}:${orderType || ''}`;
          newPointsMap.set(key, { ...accessPoint, orderType });
        }

        // Remove access points not in new list
        for (const [key, currentPoint] of currentPointsMap) {
          if (!newPointsMap.has(key)) {
            await db
              .update(dashboardAccessPoints)
              .set({
                isActive: false,
                revokedAt: new Date(),
                revokedBy: systemUser.id,
                revokeReason: "Removed by super admin",
              })
              .where(eq(dashboardAccessPoints.id, currentPoint.id));
          }
        }

        // Add or update access points in new list
        for (const [key, accessPoint] of newPointsMap) {
          const existing = currentPointsMap.get(key);
          
          // Get access point definition
          let accessPointName = accessPoint.accessPointGroup;
          let accessPointDescription = "";
          let allowedActions: string[] = [];
          let context: Record<string, any> = {};

          const dashType = accessPoint.dashboardType as DashboardType;
          const dashboardScopedDef =
            DASHBOARD_DEFINITIONS && DASHBOARD_DEFINITIONS[dashType]
              ? DASHBOARD_DEFINITIONS[dashType].accessPoints.find(
                  (ap: any) => ap.group === accessPoint.accessPointGroup
                )
              : undefined;
          const fallbackDef = allAccessPointDefs.find(
            (ap: any) => ap.group === accessPoint.accessPointGroup
          );
          const def = dashboardScopedDef ?? fallbackDef;
          if (def) {
            accessPointName = def.label;
            accessPointDescription = def.description;
            allowedActions = Array.isArray(def.allowedActions) ? def.allowedActions : [];
          }
          if (allowedActions.length === 0 && Array.isArray(accessPoint.allowedActions)) {
            allowedActions = accessPoint.allowedActions;
          }
          if (
            allowedActions.length === 0 &&
            String(accessPoint.accessPointGroup).trim().toUpperCase() === "TICKET_AGENT_STATUS_TOGGLE"
          ) {
            // Hard fallback so queue permission checks always receive UPDATE action.
            allowedActions = ["UPDATE"];
          }
          if (
            allowedActions.length === 0 &&
            String(accessPoint.accessPointGroup).trim().toUpperCase() === "TICKET_QUEUE_SUPERVISOR"
          ) {
            // Required for queue sidebar + server page protection checks.
            allowedActions = ["VIEW"];
          }
          if (
            allowedActions.length === 0 &&
            String(accessPoint.accessPointGroup).trim().toUpperCase() === "TICKET_QUEUE_MANAGER"
          ) {
            // Required for queue sidebar + server page protection checks.
            allowedActions = ["VIEW"];
          }

          // Add context for ticket access points
          if (accessPoint.dashboardType === "TICKET") {
            // Extract ticket category from access point group
            if (accessPoint.accessPointGroup === "TICKET_MERCHANT") {
              context.ticket_category = "MERCHANT";
            } else if (accessPoint.accessPointGroup === "TICKET_CUSTOMER") {
              context.ticket_category = "CUSTOMER";
            } else if (accessPoint.accessPointGroup === "TICKET_RIDER") {
              context.ticket_category = "RIDER";
            } else if (accessPoint.accessPointGroup === "TICKET_OTHER") {
              context.ticket_category = "OTHER";
            }
            
            // If context is provided in the request, use it
            if (accessPoint.context) {
              context = { ...context, ...accessPoint.context };
            }
          }

          if (existing) {
            const orderType = getOrderType(accessPoint);
            const existingAllowedActions = Array.isArray(existing.allowedActions)
              ? (existing.allowedActions as string[])
              : [];
            await db
              .update(dashboardAccessPoints)
              .set({
                orderType: orderType || undefined,
                accessPointName,
                accessPointDescription,
                allowedActions: allowedActions.length > 0 ? allowedActions : existingAllowedActions,
                context: Object.keys(context).length > 0 ? context : undefined,
                isActive: true,
                revokedAt: null,
                revokedBy: null,
                revokeReason: null,
                updatedAt: new Date(),
              })
              .where(eq(dashboardAccessPoints.id, existing.id));
          } else {
            const orderType = getOrderType(accessPoint);
            await db.insert(dashboardAccessPoints).values({
              systemUserId: userId,
              dashboardType: accessPoint.dashboardType,
              orderType: orderType || undefined,
              accessPointGroup: accessPoint.accessPointGroup,
              accessPointName,
              accessPointDescription,
              allowedActions,
              context: Object.keys(context).length > 0 ? context : undefined,
              isActive: true,
              grantedBy: systemUser.id,
              grantedByName: systemUser.fullName,
            });
          }
        }
      }

      // Confirm what is actually persisted in DB (helps debug “UI shows granted but DB missing”)
      const activePoints = await db
        .select({
          dashboardType: dashboardAccessPoints.dashboardType,
          accessPointGroup: dashboardAccessPoints.accessPointGroup,
          allowedActions: dashboardAccessPoints.allowedActions,
          isActive: dashboardAccessPoints.isActive,
        })
        .from(dashboardAccessPoints)
        .where(and(eq(dashboardAccessPoints.systemUserId, userId), eq(dashboardAccessPoints.isActive, true)));

      const toggleRow = activePoints.find(
        (p) =>
          String(p.dashboardType).trim().toUpperCase() === "TICKET" &&
          String(p.accessPointGroup).trim().toUpperCase() === "TICKET_AGENT_STATUS_TOGGLE"
      );
      const toggleActions = Array.isArray(toggleRow?.allowedActions)
        ? (toggleRow!.allowedActions as string[])
        : [];
      accessPointsPersistedSummary = {
        activeAccessPointsCount: activePoints.length,
        hasTicketAgentStatusToggle: Boolean(toggleRow),
        ticketAgentStatusToggleActions: toggleActions,
      };
      console.info("[PUT /api/users/[id]] access points persisted summary", {
        userId,
        ...accessPointsPersistedSummary,
      });
    }

    // Audit log (action_audit_log)
    await logActionByAuth(user.id, user.email ?? "", "SYSTEM", "UPDATE", {
      resourceType: "USER",
      resourceId: userId.toString(),
      actionDetails: {
        changedFields,
        dashboardAccessProvided: Array.isArray(dashboardAccessData),
        dashboardAccessCount: Array.isArray(dashboardAccessData) ? dashboardAccessData.length : 0,
        accessPointsProvided: Array.isArray(accessPointsData),
        accessPointsCount: Array.isArray(accessPointsData) ? accessPointsData.length : 0,
        systemUserIdChanged: updates.system_user_id !== undefined,
        newSystemUserId: updates.system_user_id,
      },
      requestPath: `/api/users/${userId}`,
      requestMethod: "PUT",
    });

    // Refetch updated user with all relations to return complete data
    // Use the already imported function instead of dynamic import
    const refreshedUser = await getSystemUserById(userId);

    // Bust target user's permission/bootstrap caches so UI updates promptly.
    try {
      const { invalidateUserAccessCaches } = await import("@/lib/auth/invalidate-user-access-caches");
      const target = refreshedUser || updatedUser;
      await invalidateUserAccessCaches({
        supabaseAuthId: (target as { systemUserId?: string | null })?.systemUserId ?? null,
        email: (target as { email?: string | null })?.email ?? null,
      });
    } catch {
      // non-fatal
    }

    return NextResponse.json({
      success: true,
      data: refreshedUser || updatedUser,
      accessPointsPersistedSummary,
    });
  } catch (error) {
    console.error("[PUT /api/users/[id]] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/users/[id]
 * Soft delete user
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) return authFailureResponse(auth);
    const user = auth.user;

    // Check permission
    const hasPermission =
      (await isSuperAdmin(user.id, user.email ?? "")) ||
      (await checkPermission(
        user.id,
        user.email ?? "",
        "USERS",
        "DELETE"
      ));

    if (!hasPermission) {
      return NextResponse.json(
        { success: false, error: "Insufficient permissions" },
        { status: 403 }
      );
    }

    const { id } = await params;
    const userId = parseInt(id);
    if (isNaN(userId)) {
      return NextResponse.json(
        { success: false, error: "Invalid user ID" },
        { status: 400 }
      );
    }

    // Get system user ID for logging
    const { getSystemUserByEmail } = await import("@/lib/db/operations/users");
    const systemUser = await getSystemUserByEmail(user.email ?? "");
    if (!systemUser) {
      return NextResponse.json(
        { success: false, error: "User not found in system" },
        { status: 404 }
      );
    }

    // Delete user
    const deletedUser = await deleteSystemUser(userId, systemUser.id);

    if (!deletedUser) {
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 }
      );
    }

    // Log activity
    const ipAddress = request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || undefined;
    await logUserAction(
      systemUser.id,
      "DELETE",
      "USER",
      userId.toString(),
      true,
      {},
      ipAddress
    );

    await logUserDeletion(
      systemUser.id,
      userId,
      ipAddress
    );

    return NextResponse.json({
      success: true,
      data: deletedUser,
    });
  } catch (error) {
    console.error("[DELETE /api/users/[id]] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
