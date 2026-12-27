import { NextRequest, NextResponse } from "next/server";
import {
  orderAuthFailureResponse,
  requireOrderApiAuth,
} from "@/lib/auth/require-order-api-auth";
import { fetchBackendInternal } from "@/lib/backend-internal";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Proxy immutable ETA audit timeline (admin audience).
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

  const audience = req.nextUrl.searchParams.get("audience") === "customer" ? "customer" : "admin";
  const order = req.nextUrl.searchParams.get("order") === "asc" ? "asc" : "desc";

  try {
    const { response, data } = await fetchBackendInternal(
      `/v1/eta/orders/${encodeURIComponent(id)}/history?audience=${audience}&order=${order}`,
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
        { success: false, error: (body.error as string | undefined) ?? "eta_history_failed" },
        { status: response.status }
      );
    }
    return NextResponse.json({ success: true, ...body });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "eta_history_proxy_error" },
      { status: 502 }
    );
  }
}
