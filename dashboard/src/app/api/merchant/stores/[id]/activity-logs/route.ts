/**
 * GET /api/merchant/stores/[id]/activity-logs
 * Returns activity logs for this store (chronological, latest first).
 * Resolves agent_id to agent_email (system user or area manager's user email).
 */
import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantStoreForId } from "@/lib/merchant-store-route-auth";
import { getAreaManagerById } from "@/lib/area-manager/auth";
import { getActivityLogsByStoreId } from "@/lib/db/operations/merchant-portal-activity-logs";
import { getSystemUserById } from "@/lib/db/operations/users";

export const runtime = "nodejs";

/** Resolve agent_id (system_users.id or area_managers.id) to email. */
async function getAgentEmail(agentId: number): Promise<string | null> {
  const systemUser = await getSystemUserById(agentId);
  if (systemUser?.email) return systemUser.email;
  const am = await getAreaManagerById(agentId);
  if (am) {
    const user = await getSystemUserById(am.userId);
    return user?.email ?? null;
  }
  return null;
}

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
    const logs = await getActivityLogsByStoreId(storeId, 200);
    const agentIds = [...new Set(logs.map((r) => r.agent_id).filter((id): id is number => id != null))];
    const agentEmailMap: Record<number, string | null> = {};
    await Promise.all(
      agentIds.map(async (aid) => {
        agentEmailMap[aid] = await getAgentEmail(aid);
      })
    );
    return NextResponse.json({
      success: true,
      logs: logs.map((row) => ({
        id: row.id,
        store_id: row.store_id,
        agent_id: row.agent_id,
        agent_email: row.agent_id != null ? agentEmailMap[row.agent_id] ?? null : null,
        changed_section: row.changed_section,
        field_name: row.field_name,
        old_value: row.old_value,
        new_value: row.new_value,
        change_reason: row.change_reason,
        action_type: row.action_type,
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      })),
    });
  } catch (e) {
    console.error("[GET /api/merchant/stores/[id]/activity-logs]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
