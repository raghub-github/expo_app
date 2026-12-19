/**
 * GET /api/merchant/stores/[id]/stats
 * Returns order stats for the store (for Store overview KPIs).
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantStoreForId } from "@/lib/merchant-store-route-auth";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const storeId = parseInt(id, 10);
    if (!Number.isFinite(storeId)) {
      return NextResponse.json({ success: false, error: "Invalid store id" }, { status: 400 });
    }
    const access = await authenticateMerchantStoreForId(request, storeId);
    if (!access.ok) return access.response;
    const date = request.nextUrl.searchParams.get("date") || new Date().toISOString().slice(0, 10);
    // TODO: load from orders_food when wired
    return NextResponse.json({
      success: true,
      pendingCount: 0,
      acceptedTodayCount: 0,
      preparingCount: 0,
      outForDeliveryCount: 0,
      deliveredTodayCount: 0,
      cancelledTodayCount: 0,
      totalRevenueToday: 0,
      avgPreparationTimeMinutes: 0,
      acceptanceRatePercent: 0,
    });
  } catch (e) {
    console.error("[GET /api/merchant/stores/[id]/stats]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
