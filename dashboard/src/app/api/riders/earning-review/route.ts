/**
 * GET /api/riders/earning-review?days=30 – delivered orders in the window whose rider has
 * no automatic wallet entry of their own, with the reason and what is still due. Read-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { requireRiderApiAuth, riderAuthFailureResponse } from "@/lib/auth/require-rider-api-auth";
import { getDb } from "@/lib/db/client";
import { loadRiderOrdersByCoreIds } from "@/lib/riders/rider-orders-query";
import {
  RIDER_EARNING_REVIEW_MAX_ORDERS,
  parseReviewDays,
  riderEarningReviewGroup,
  summariseRiderEarningReview,
  type RiderEarningReviewRow,
} from "@/lib/riders/rider-earning-review";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const toIso = (v: Date | string | null | undefined): string | null => {
  const ms = v == null ? NaN : new Date(v).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export async function GET(request: NextRequest) {
  const auth = await requireRiderApiAuth(request);
  if (!auth.ok) return riderAuthFailureResponse(auth);

  const days = parseReviewDays(request.nextUrl.searchParams.get("days"));
  try {
    const db = getDb();
    const result = await db.execute(sql`
      SELECT c.id
      FROM orders_core c
      WHERE c.status = 'delivered'
        AND c.rider_id IS NOT NULL
        AND c.updated_at >= NOW() - make_interval(days => ${days}::int)
        AND NOT EXISTS (
          SELECT 1 FROM wallet_ledger l
          WHERE l.rider_id = c.rider_id
            AND l.ref IN (
              'rider_earn:delivery:' || c.id, 'rider_earn:tip:' || c.id, 'rider_earn:dyn:' || c.id,
              'ride_cash_settle:' || c.id, 'parcel_cash_settle:' || c.id
            )
            AND (l.metadata->>'orderIdText' IS NULL
                 OR l.metadata->>'orderIdText' = COALESCE(NULLIF(btrim(c.order_id), ''), l.metadata->>'orderIdText'))
        )
      ORDER BY c.updated_at DESC
      LIMIT ${RIDER_EARNING_REVIEW_MAX_ORDERS + 1}
    `);
    const found = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as Array<{
      id: number | string;
    }>;
    const truncated = found.length > RIDER_EARNING_REVIEW_MAX_ORDERS;
    const orders = await loadRiderOrdersByCoreIds(
      db,
      found.slice(0, RIDER_EARNING_REVIEW_MAX_ORDERS).map((r) => Number(r.id))
    );
    const rows: RiderEarningReviewRow[] = [];
    for (const o of orders) {
      if (!o.earningSettlement || o.riderId == null) continue;
      const group = riderEarningReviewGroup(o.earningSettlement);
      if (group === "ok") continue;
      rows.push({
        orderCoreId: o.id,
        orderId: o.displayOrderId ?? String(o.id),
        service: o.orderType,
        riderId: o.riderId,
        deliveredAt: toIso(o.actualDeliveryTime) ?? toIso(o.updatedAt),
        group,
        settlement: o.earningSettlement,
      });
    }
    return NextResponse.json({
      success: true,
      data: { days, rows, summary: summariseRiderEarningReview(rows), truncated },
    });
  } catch (error) {
    console.error("[GET /api/riders/earning-review]", error);
    return NextResponse.json({ success: false, error: "Could not load the earning review" }, { status: 500 });
  }
}
