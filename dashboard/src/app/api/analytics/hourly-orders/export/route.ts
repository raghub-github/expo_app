import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { resolveAnalyticsAccessByAuth } from "@/lib/analytics/analytics-scope";
import { getAgentOrderEvents } from "@/lib/analytics/hourly-agent-orders";
import { buildHourlyOrdersWorkbook } from "@/lib/analytics/hourly-orders-workbook";

export const runtime = "nodejs";

const MAX_RANGE_DAYS = 366;
const MAX_EVENTS = 100_000;

/** `YYYY-MM-DDTHH:mm` IST wall clock → epoch ms, or null when malformed. */
function parseIst(raw: string | null): number | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) return null;
  const utc = new Date(`${raw}:00Z`);
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 16) !== raw) return null;
  return Date.parse(`${raw}:00+05:30`);
}

function formatIst(ms: number): string {
  return new Date(ms).toLocaleString("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function fail(status: number, error: string, code?: string) {
  return NextResponse.json({ success: false, error, code }, { status });
}

/**
 * GET /api/analytics/hourly-orders/export?from=YYYY-MM-DDTHH:mm&to=YYYY-MM-DDTHH:mm&agents=1,2
 * Excel download. Times are IST and the `to` minute is included.
 * No `agents` means everyone in scope; Own Record users only ever get themselves.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) {
      return NextResponse.json(auth.body, { status: auth.status });
    }
    const { user } = auth;
    if (!user.email) return fail(401, "Not authenticated", "SESSION_REQUIRED");

    const access = await resolveAnalyticsAccessByAuth(user.id, user.email);
    if (!access) return fail(403, "Analytics access required");

    const params = new URL(request.url).searchParams;
    const from = parseIst(params.get("from"));
    const to = parseIst(params.get("to"));
    if (from == null || to == null) return fail(400, "Choose a valid start and end date and time.");
    if (to < from) return fail(400, "The end must be after the start.");
    if (to - from > MAX_RANGE_DAYS * 86_400_000) {
      return fail(400, `Choose a period of ${MAX_RANGE_DAYS} days or less.`);
    }

    const agentsParam = params.get("agents");
    let agentIds: number[] | null = null;
    if (agentsParam != null) {
      agentIds = agentsParam.split(",").map(Number);
      if (agentIds.some((id) => !Number.isInteger(id) || id <= 0 || id > 2_147_483_647)) {
        return fail(400, "Choose at least one user.");
      }
    }
    if (access.scope === "OWN") agentIds = [access.systemUserId];

    const events = await getAgentOrderEvents({
      startTs: new Date(from).toISOString(),
      endTs: new Date(to + 60_000).toISOString(),
      agentIds,
      limit: MAX_EVENTS + 1,
    });
    if (events.length === 0) return fail(404, "No orders were worked in this period.");
    if (events.length > MAX_EVENTS) {
      return fail(400, "Too much data for one file. Choose a shorter period or fewer users.");
    }

    const names = [...new Set(events.map((e) => e.agentName))];
    const workbook = buildHourlyOrdersWorkbook(events, {
      period: `${formatIst(from)} to ${formatIst(to)}`,
      users: agentIds == null ? "All users" : names.join(", "),
    });
    const file = XLSX.write(workbook, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer;

    return new NextResponse(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="hourly-agent-orders.xlsx"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[GET /api/analytics/hourly-orders/export]", error);
    return fail(500, "Could not create the Excel file. Please try again.");
  }
}
