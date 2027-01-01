/**
 * GET /api/orders/[orderId]/rider-earning – what the order's rider earned and how it was
 * paid: the same settlement answer as the rider pages. Read-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { orderAuthFailureResponse, requireOrderApiAuth } from "@/lib/auth/require-order-api-auth";
import { getDb } from "@/lib/db/client";
import { loadRiderOrdersByCoreIds } from "@/lib/riders/rider-orders-query";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest, ctx: { params: Promise<{ orderId: string }> }) {
  const auth = await requireOrderApiAuth(request);
  if (!auth.ok) return orderAuthFailureResponse(auth);

  const coreId = Number((await ctx.params).orderId);
  if (!Number.isInteger(coreId) || coreId <= 0) {
    return NextResponse.json({ success: false, error: "Invalid order id" }, { status: 400 });
  }
  try {
    const [order] = await loadRiderOrdersByCoreIds(getDb(), [coreId]);
    return NextResponse.json({
      success: true,
      data: order ? { riderId: order.riderId, settlement: order.earningSettlement ?? null } : null,
    });
  } catch (error) {
    console.error("[GET /api/orders/[orderId]/rider-earning]", error);
    return NextResponse.json({ success: false, error: "Could not load the rider's earning" }, { status: 500 });
  }
}
