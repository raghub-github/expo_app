import { NextRequest, NextResponse } from "next/server";
import {
  orderAuthFailureResponse,
  requireOrderApiAuth,
} from "@/lib/auth/require-order-api-auth";
import { fetchBackendInternal } from "@/lib/backend-internal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Proxy to backend GET /v1/eta/orders/:orderIdText — same stageAware payload
 * every client surface uses (customer / merchant / rider / admin).
 * Staff with Orders access only; the backend is called with the internal secret.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ orderId: string }> }
) {
  const auth = await requireOrderApiAuth(req);
  if (!auth.ok) return orderAuthFailureResponse(auth);

  const { orderId } = await ctx.params;
  const id = String(orderId ?? "").trim();
  if (!id) {
    return NextResponse.json({ success: false, error: "orderId required" }, { status: 400 });
  }

  try {
    const { response, data } = await fetchBackendInternal(
      `/v1/eta/orders/${encodeURIComponent(id)}`,
      {
        method: "GET",
        actorRole: "admin",
        headers: { accept: "application/json", "X-Actor-Sub": auth.user.id },
        timeoutMs: 15_000,
      }
    );
    const body = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
    if (!response.ok) {
      return NextResponse.json(
        { success: false, error: (body.error as string | undefined) ?? "eta_fetch_failed" },
        { status: response.status }
      );
    }
    return NextResponse.json({ success: true, ...body });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "eta_proxy_error" },
      { status: 502 }
    );
  }
}
