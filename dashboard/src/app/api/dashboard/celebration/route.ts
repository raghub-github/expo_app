import { NextRequest, NextResponse } from "next/server";
import { authFailureResponse, getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { resolveSystemUserForSupabaseAuth } from "@/lib/auth/user-mapping";
import {
  getActiveCelebrationForSystemUser,
  getCelebrationRefreshAt,
} from "@/lib/db/operations/celebration-banners";

export const runtime = "nodejs";

/** Active celebration banner for the signed-in dashboard system user. */
export async function GET(request: NextRequest) {
  const auth = await getAuthenticatedApiUser(request);
  if (!auth.ok) return authFailureResponse(auth);
  try {
    const systemUser = await resolveSystemUserForSupabaseAuth(auth.user.id, auth.user.email);
    if (!systemUser) {
      return NextResponse.json({ success: true, banner: null, crackers: false });
    }
    const banner = await getActiveCelebrationForSystemUser(systemUser.id);
    const refreshAt = await getCelebrationRefreshAt(systemUser.id);
    return NextResponse.json({
      success: true,
      banner,
      crackers: Boolean(banner?.showCrackers),
      festivalName: banner?.festivalName ?? null,
      refreshAt,
    });
  } catch (error) {
    console.error("[GET /api/dashboard/celebration]", error);
    return NextResponse.json({ success: false, banner: null, crackers: false }, { status: 500 });
  }
}
