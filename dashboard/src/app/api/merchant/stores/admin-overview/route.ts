/**
 * GET /api/merchant/stores/admin-overview
 * Admin merchants home: growth + verification trends + recent stores table.
 */
import { NextRequest, NextResponse } from "next/server";
import { authFailureResponse, getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { hasDashboardAccessByAuth, isSuperAdmin } from "@/lib/permissions/engine";
import { resolveMerchantListAreaManagerId } from "@/lib/merchants/resolve-merchant-list-scope";
import {
  getMerchantGrowthTrend,
  getVerificationTrend,
  listMerchantStores,
} from "@/lib/db/operations/merchant-stores";
import { getSystemUserEmailsByIds } from "@/lib/db/operations/users";
import { getSql } from "@/lib/db/client";

export const runtime = "nodejs";

/** Admin home must list every matching child store, not only the newest page. */
async function listAllChildStores(
  filters: Omit<Parameters<typeof listMerchantStores>[0], "limit" | "cursor">
) {
  const items: Awaited<ReturnType<typeof listMerchantStores>>["items"] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const result = await listMerchantStores({ ...filters, limit: 100, cursor });
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthenticatedApiUser(request);
    if (!auth.ok) return authFailureResponse(auth);
    const { user } = auth;
    const userEmail = user.email ?? "";

    const allowed =
      (await isSuperAdmin(user.id, userEmail)) ||
      (await hasDashboardAccessByAuth(user.id, userEmail, "MERCHANT"));
    if (!allowed) {
      return NextResponse.json(
        { success: false, error: "Merchant dashboard access required", code: "MERCHANT_ACCESS_REQUIRED" },
        { status: 403 }
      );
    }

    const areaManagerId = await resolveMerchantListAreaManagerId({
      supabaseAuthId: user.id,
      email: userEmail,
    });

    const fromDate = request.nextUrl.searchParams.get("fromDate")?.trim() || undefined;
    const toDate = request.nextUrl.searchParams.get("toDate")?.trim() || undefined;
    const storeType = request.nextUrl.searchParams.get("storeType")?.trim() || undefined;
    const statusFilter = request.nextUrl.searchParams.get("status")?.trim().toLowerCase() || "";
    const trendDaysRaw = request.nextUrl.searchParams.get("trendDays");
    const trendFrom = request.nextUrl.searchParams.get("trendFrom")?.trim() || undefined;
    const trendTo = request.nextUrl.searchParams.get("trendTo")?.trim() || undefined;
    const trendDays = trendDaysRaw ? Math.max(1, Math.min(365, parseInt(trendDaysRaw, 10) || 7)) : 7;

    const trendRange =
      trendFrom && trendTo
        ? { fromDate: trendFrom, toDate: trendTo }
        : { days: trendDays };

    let approval_status: string | undefined;
    let draftedOnly = false;
    if (statusFilter === "verified") approval_status = "APPROVED";
    else if (statusFilter === "pending") approval_status = "PENDING";
    else if (statusFilter === "rejected") approval_status = "REJECTED";
    else if (statusFilter === "drafted") draftedOnly = true;

    const listFilters = {
      areaManagerId,
      filter: "child" as const,
      storeType,
      createdFrom: fromDate,
      createdTo: toDate,
      approval_status,
      draftedOnly,
    };
    const [growth, verificationTrend, storesPage] = await Promise.all([
      getMerchantGrowthTrend(areaManagerId, trendRange),
      getVerificationTrend(areaManagerId, trendRange),
      listAllChildStores(listFilters),
    ]);

    const approvedByIds = [
      ...new Set(
        storesPage
          .map((s) => (s.approved_by != null ? Number(s.approved_by) : NaN))
          .filter((id) => Number.isFinite(id) && id > 0)
      ),
    ];
    const verifiedByEmails = await getSystemUserEmailsByIds(approvedByIds);

    // Older approvals may not have merchant_stores.approved_by. Use the last agent who verified a step.
    const missingVerifierStoreIds = storesPage
      .filter(
        (s) =>
          (s.approval_status || "").toUpperCase() === "APPROVED" &&
          (s.approved_by == null || !verifiedByEmails.get(Number(s.approved_by)))
      )
      .map((s) => Number(s.id))
      .filter((id) => Number.isFinite(id) && id > 0);
    const stepVerifierByStore = new Map<number, number>();
    if (missingVerifierStoreIds.length > 0) {
      try {
        const sql = getSql();
        const rows = await sql<{ store_id: number; verified_by: number }[]>`
          SELECT DISTINCT ON (store_id) store_id, verified_by
          FROM store_verification_steps
          WHERE store_id IN ${sql(missingVerifierStoreIds)}
            AND verified_by IS NOT NULL
          ORDER BY store_id, verified_at DESC NULLS LAST
        `;
        for (const row of Array.isArray(rows) ? rows : []) {
          const storeId = Number(row.store_id);
          const verifiedBy = Number(row.verified_by);
          if (Number.isFinite(storeId) && Number.isFinite(verifiedBy) && verifiedBy > 0) {
            stepVerifierByStore.set(storeId, verifiedBy);
          }
        }
        const extraIds = [...new Set(stepVerifierByStore.values())].filter((id) => !verifiedByEmails.has(id));
        if (extraIds.length > 0) {
          const extraEmails = await getSystemUserEmailsByIds(extraIds);
          for (const [id, email] of extraEmails) verifiedByEmails.set(id, email);
        }
      } catch (e) {
        console.warn("[admin-overview] verification step verifier lookup failed", e);
      }
    }

    return NextResponse.json({
      success: true,
      growth,
      verificationTrend,
      stores: storesPage.map((s) => {
        const approved = (s.approval_status || "").toUpperCase() === "APPROVED";
        const verifierId =
          approved && s.approved_by != null
            ? Number(s.approved_by)
            : approved
              ? stepVerifierByStore.get(Number(s.id)) ?? null
              : null;
        const email = verifierId != null ? verifiedByEmails.get(verifierId)?.trim() || null : null;
        return {
          type: "child" as const,
          id: s.id,
          store_id: s.store_id,
          parent_id: s.parent_id,
          name: s.store_display_name || s.store_name,
          city: s.city,
          state: s.state ?? null,
          approval_status: s.approval_status,
          store_type: s.store_type ?? null,
          onboarding_step: s.current_onboarding_step,
          onboarding_completed: s.onboarding_completed,
          store_email: s.store_email ?? null,
          store_phones: s.store_phones ?? null,
          created_at: s.created_at ? new Date(s.created_at).toISOString() : null,
          verified_by_email: email,
        };
      }),
      totalListed: storesPage.length,
    });
  } catch (e) {
    console.error("[GET /api/merchant/stores/admin-overview]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
