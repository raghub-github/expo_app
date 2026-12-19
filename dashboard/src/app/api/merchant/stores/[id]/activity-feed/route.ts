/**
 * GET /api/merchant/stores/[id]/activity-feed?limit=50&section=offer
 * Returns unified activity feed for the store.
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantStoreForId } from "@/lib/merchant-store-route-auth";
import { getStoreActivityFeed } from "@/lib/db/operations/store-activity-feed";

export const runtime = "nodejs";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const storeId = parseInt(id, 10);
    if (!Number.isFinite(storeId)) {
      return NextResponse.json({ success: false, error: "Invalid store id" }, { status: 400 });
    }
    const access = await authenticateMerchantStoreForId(request, storeId);
    if (!access.ok) return access.response;
    const store = access.store as { id: number };
    const limit = Math.min(Number(request.nextUrl.searchParams.get("limit")) || 50, 200);
    const section = request.nextUrl.searchParams.get("section") || undefined;
    const source = request.nextUrl.searchParams.get("source") || undefined;
    const actorType = request.nextUrl.searchParams.get("actor_type") || undefined;
    const action = request.nextUrl.searchParams.get("action") || undefined;
    const activities = await getStoreActivityFeed(store.id, { limit, section, source, actorType, action });
    return NextResponse.json({ success: true, activities });
  } catch (e) {
    console.error("[GET /api/merchant/stores/[id]/activity-feed]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
