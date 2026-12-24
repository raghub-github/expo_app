import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { resolveAnalyticsAccessByAuth, resolveTargetAgentIds } from "@/lib/analytics/analytics-scope";
import { getHourlyAgentOrders } from "@/lib/analytics/hourly-agent-orders";

export const runtime = "nodejs";

const MAX_RANGE_DAYS = 366;

function isValidDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

/**
 * GET /api/analytics/hourly-orders?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Orders worked per IST hour of the day, split by agent. Both dates are included;
 * defaults to today (IST).
 * Own Record users only see their own work.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) {
      return NextResponse.json(auth.body, { status: auth.status });
    }
    const { user } = auth;
    if (!user.email) {
      return NextResponse.json(
        { success: false, error: "Not authenticated", code: "SESSION_REQUIRED" },
        { status: 401 }
      );
    }

    const access = await resolveAnalyticsAccessByAuth(user.id, user.email);
    if (!access) {
      return NextResponse.json(
        { success: false, error: "Analytics access required" },
        { status: 403 }
      );
    }

    const params = new URL(request.url).searchParams;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const from = params.get("from")?.trim() || today;
    const to = params.get("to")?.trim() || from;
    if (!isValidDay(from) || !isValidDay(to) || to < from) {
      return NextResponse.json(
        { success: false, error: "Choose a valid From and To date." },
        { status: 400 }
      );
    }
    if (Date.parse(to) - Date.parse(from) >= MAX_RANGE_DAYS * 86_400_000) {
      return NextResponse.json(
        { success: false, error: `Choose a period of ${MAX_RANGE_DAYS} days or less.` },
        { status: 400 }
      );
    }

    const data = await getHourlyAgentOrders({
      from,
      to,
      agentIds: resolveTargetAgentIds(access.scope, access.systemUserId, null),
    });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("[GET /api/analytics/hourly-orders]", error);
    return NextResponse.json(
      { success: false, error: "Failed to load hourly report" },
      { status: 500 }
    );
  }
}
