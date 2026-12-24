import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdminApi } from "@/lib/super-admin-api";
import { searchCelebrationSystemUsers } from "@/lib/db/operations/celebration-banners";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const gate = await requireSuperAdminApi(request);
  if (!gate.ok) return gate.response;
  const q = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (q.length < 1) {
    return NextResponse.json({ success: true, users: [] });
  }
  try {
    const users = await searchCelebrationSystemUsers(q);
    return NextResponse.json({ success: true, users });
  } catch (error) {
    console.error("[GET /api/super-admin/celebrations/system-users]", error);
    return NextResponse.json(
      { success: false, error: "Could not search system users." },
      { status: 500 }
    );
  }
}
