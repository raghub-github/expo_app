import { NextRequest, NextResponse } from "next/server";
import { orderAuthFailureResponse, requireOrderApiAuth } from "@/lib/auth/require-order-api-auth";
import { listOrderRoutedToHistory } from "@/lib/orders/stamp-order-routed-to";

export const runtime = "nodejs";

function parseOrderId(param: string | undefined): number | null {
  if (!param) return null;
  const id = Number(param);
  return Number.isFinite(id) ? id : null;
}

/**
 * GET /api/orders/[orderId]/routed-to-history
 * Fast path: session auth only (caller is already on the order page).
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ orderId: string }> }
) {
  try {
    const { orderId: orderIdParam } = await context.params;
    const orderId = parseOrderId(orderIdParam);
    if (!orderId) {
      return NextResponse.json(
        { success: false, error: "Invalid order id" },
        { status: 400 }
      );
    }

    // Staff with Orders dashboard access (or super admin) — not merely any
    // signed-in account of the shared Supabase project.
    const auth = await requireOrderApiAuth(request);
    if (!auth.ok) {
      return orderAuthFailureResponse(auth);
    }

    const history = await listOrderRoutedToHistory(orderId);
    return NextResponse.json({
      success: true,
      data: history,
    });
  } catch (error) {
    console.error("[GET /api/orders/[orderId]/routed-to-history] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
