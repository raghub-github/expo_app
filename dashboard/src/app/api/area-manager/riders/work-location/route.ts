/**
 * GET /api/area-manager/riders/work-location?level=states
 * GET /api/area-manager/riders/work-location?level=districts&stateId=
 * Same State / District lists the rider onboarding location screen uses.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { requireAreaManagerApiAuth, requireRiderManager } from "@/lib/area-manager/auth";
import { listWorkLocationDistricts, listWorkLocationStates } from "@/lib/area-manager/work-location";
import { apiErrorResponse } from "@/lib/api-errors";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const authResult = await requireAreaManagerApiAuth(async () => {
      const { data } = await supabase.auth.getUser();
      return data?.user ?? null;
    });
    if (authResult.error) return authResult.error;
    const denied = requireRiderManager(authResult.resolved);
    if (denied) return denied;

    const level = request.nextUrl.searchParams.get("level");
    if (level === "states") {
      const states = await listWorkLocationStates();
      return NextResponse.json({ success: true, data: { states } });
    }
    if (level === "districts") {
      const stateId = request.nextUrl.searchParams.get("stateId")?.trim() ?? "";
      if (!UUID_RE.test(stateId)) {
        return NextResponse.json({ success: false, error: "Select a state" }, { status: 400 });
      }
      const districts = await listWorkLocationDistricts(stateId);
      return NextResponse.json({ success: true, data: { districts } });
    }
    return NextResponse.json({ success: false, error: "Unknown location list" }, { status: 400 });
  } catch (error) {
    console.error("[GET /api/area-manager/riders/work-location]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
