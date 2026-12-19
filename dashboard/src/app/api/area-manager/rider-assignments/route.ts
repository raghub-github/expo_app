/**
 * GET  /api/area-manager/rider-assignments — riders and who their team leader is
 * PATCH /api/area-manager/rider-assignments — assign or clear a rider's area manager
 * Super admin only. The assigned manager is who the rider app shows under Connect with Team Leader.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { requireAreaManagerApiAuth } from "@/lib/area-manager/auth";
import {
  listAssignableAreaManagers,
  listRidersForAreaManagerAssignment,
  setRiderAreaManager,
} from "@/lib/area-manager/queries";
import { logAreaManagerActivity } from "@/lib/area-manager/activity";
import { apiErrorResponse } from "@/lib/api-errors";

export const runtime = "nodejs";

async function requireSuperAdmin() {
  const supabase = await createServerSupabaseClient();
  const authResult = await requireAreaManagerApiAuth(async () => {
    const { data } = await supabase.auth.getUser();
    return data?.user ?? null;
  });
  if (authResult.error) return { error: authResult.error };
  if (!authResult.resolved.isSuperAdmin) {
    return {
      error: NextResponse.json(
        { success: false, error: "Super admin access required" },
        { status: 403 }
      ),
    };
  }
  return { resolved: authResult.resolved };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin();
    if (auth.error) return auth.error;

    const search = request.nextUrl.searchParams.get("search") ?? undefined;
    const assignmentParam = request.nextUrl.searchParams.get("assignment");
    const assignment =
      assignmentParam === "assigned" || assignmentParam === "unassigned"
        ? assignmentParam
        : "all";

    const [riders, managers] = await Promise.all([
      listRidersForAreaManagerAssignment({ search, assignment, limit: 40 }),
      listAssignableAreaManagers(),
    ]);

    return NextResponse.json({
      success: true,
      data: {
        items: riders.items,
        assignedCount: riders.assignedCount,
        totalCount: riders.totalCount,
        managers,
      },
    });
  } catch (error) {
    console.error("[GET /api/area-manager/rider-assignments]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireSuperAdmin();
    if (auth.error) return auth.error;

    const body = await request.json().catch(() => null);
    const riderId = Number(body?.riderId);
    const rawManagerId = body?.areaManagerId;
    const areaManagerId =
      rawManagerId == null || rawManagerId === "" ? null : Number(rawManagerId);

    if (!Number.isInteger(riderId) || riderId <= 0) {
      return NextResponse.json({ success: false, error: "Invalid rider id" }, { status: 400 });
    }
    if (areaManagerId != null && (!Number.isInteger(areaManagerId) || areaManagerId <= 0)) {
      return NextResponse.json(
        { success: false, error: "Invalid area manager id" },
        { status: 400 }
      );
    }

    const result = await setRiderAreaManager({
      riderId,
      areaManagerId,
      updatedBy: auth.resolved.systemUserId,
    });
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.error }, { status: 404 });
    }

    await logAreaManagerActivity({
      actorId: auth.resolved.systemUserId,
      action: areaManagerId == null ? "RIDER_AREA_MANAGER_CLEARED" : "RIDER_AREA_MANAGER_ASSIGNED",
      entityType: "rider",
      entityId: riderId,
    });

    return NextResponse.json({ success: true, data: { riderId, areaManagerId } });
  } catch (error) {
    console.error("[PATCH /api/area-manager/rider-assignments]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
