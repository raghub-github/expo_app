/**
 * POST /api/area-manager/riders/[id]/duty
 * Area manager turns a rider's duty off. One duty_logs insert, skipped when already off.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { requireAreaManagerApiAuth, requireRiderManager } from "@/lib/area-manager/auth";
import { DUTY_OFF_REASONS, markRiderDutyOffByAreaManager, type DutyOffReason } from "@/lib/area-manager/queries";
import { logAreaManagerActivity } from "@/lib/area-manager/activity";
import { apiErrorResponse } from "@/lib/api-errors";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const supabase = await createServerSupabaseClient();
    const authResult = await requireAreaManagerApiAuth(async () => {
      const { data } = await supabase.auth.getUser();
      return data?.user ?? null;
    });
    if (authResult.error) return authResult.error;
    const denied = requireRiderManager(authResult.resolved);
    if (denied) return denied;

    const { id } = await params;
    const riderId = Number(id);
    if (!Number.isInteger(riderId) || riderId <= 0) {
      return NextResponse.json({ success: false, error: "Invalid rider" }, { status: 400 });
    }

    const body = await request.json().catch(() => null);
    if (body?.on !== false) {
      return NextResponse.json(
        { success: false, error: "An area manager can only turn duty off" },
        { status: 400 }
      );
    }
    const reason = String(body?.reason ?? "") as DutyOffReason;
    if (!DUTY_OFF_REASONS.includes(reason)) {
      return NextResponse.json({ success: false, error: "Select a reason" }, { status: 400 });
    }
    const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : null;

    const { resolved } = authResult;
    const result = await markRiderDutyOffByAreaManager({
      riderId,
      areaManagerId: resolved.isSuperAdmin ? null : resolved.areaManager.id,
      actorId: resolved.systemUserId,
      reason,
      note: reason === "other" ? note : null,
    });
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.error }, { status: 404 });
    }
    if (!result.alreadyOff) {
      await logAreaManagerActivity({
        actorId: resolved.systemUserId,
        action: "RIDER_DUTY_OFF",
        entityType: "rider",
        entityId: riderId,
      });
    }

    return NextResponse.json({ success: true, data: { alreadyOff: result.alreadyOff } });
  } catch (error) {
    console.error("[POST /api/area-manager/riders/[id]/duty]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
