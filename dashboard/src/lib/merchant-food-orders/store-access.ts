import { getAuthenticatedApiUser } from "@/lib/auth/api-session";
import { resolveSystemUserForSupabaseAuth } from "@/lib/auth/user-mapping";
import { hasDashboardAccessByAuth, isSuperAdmin } from "@/lib/permissions/engine";
import { resolveMerchantListAreaManagerId } from "@/lib/merchants/resolve-merchant-list-scope";
import { getMerchantStoreById, type MerchantStoreRow } from "@/lib/db/operations/merchant-stores";
import { supabaseAdmin } from "@/lib/supabase/server";

export type MerchantApiActor =
  | { ok: true; id: string; email: string }
  | { ok: false; error: string; status: 401 | 503 };

/**
 * Cookie-safe merchant actor (avoids raw getUser() 401/503 races under parallel loads).
 */
export async function resolveMerchantApiActor(
  request?: Parameters<typeof getAuthenticatedApiUser>[0]
): Promise<MerchantApiActor> {
  const auth = await getAuthenticatedApiUser(request);
  if (!auth.ok) {
    if (auth.status === 503 || auth.status === 499) {
      return { ok: false, error: "Service temporarily unavailable", status: 503 };
    }
    return { ok: false, error: auth.body.error || "Not authenticated", status: 401 };
  }
  const authUser = auth.user;
  let email = (authUser.email ?? "").trim();
  if (!email) {
    const mapped = await resolveSystemUserForSupabaseAuth(authUser.id, undefined);
    email = (mapped?.email ?? "").trim();
  }
  if (!email && !(await isSuperAdmin(authUser.id, undefined))) {
    return { ok: true, id: authUser.id, email: "" };
  }
  return { ok: true, id: authUser.id, email };
}

export type MerchantStoreAccessResult =
  | { error: string; status: 401 | 403 | 404 | 503 }
  | { store: MerchantStoreRow & { parent?: unknown }; user: { id: string; email: string } };

/** Dashboard store URL id = merchant_stores.id (internal bigint). */
export async function ensureMerchantStoreDashboardAccess(
  storeIdParam: number,
  request?: Parameters<typeof getAuthenticatedApiUser>[0]
): Promise<MerchantStoreAccessResult> {
  if (!Number.isFinite(storeIdParam)) {
    return { error: "Invalid store id", status: 404 };
  }

  const actor = await resolveMerchantApiActor(request);
  if (!actor.ok) {
    return { error: actor.error, status: actor.status };
  }

  const allowed =
    (await isSuperAdmin(actor.id, actor.email)) ||
    (await hasDashboardAccessByAuth(actor.id, actor.email, "MERCHANT"));
  if (!allowed) {
    return { error: "Merchant dashboard access required", status: 403 };
  }

  // Org-wide when MERCHANT_VIEW / admin merchant access; otherwise AM assignment scope.
  const areaManagerId = await resolveMerchantListAreaManagerId({
    supabaseAuthId: actor.id,
    email: actor.email,
  });
  let store: (MerchantStoreRow & { parent?: unknown }) | null = null;
  try {
    store = await getMerchantStoreById(storeIdParam, areaManagerId);
  } catch (err) {
    // Postgres pool outages previously turned every order poll into HTTP 500.
    // Order reads/writes use the Supabase admin client, so a scoped REST lookup
    // keeps accept/reject available while the pooler is unavailable.
    console.warn("[merchant store access] postgres lookup failed, using REST fallback", err);
    store = await loadStoreViaSupabase(storeIdParam, areaManagerId);
    if (!store) {
      return { error: "Store lookup temporarily unavailable", status: 503 };
    }
  }
  if (!store) {
    return { error: "Store not found", status: 404 };
  }
  return { store, user: { id: actor.id, email: actor.email } };
}

async function loadStoreViaSupabase(
  storeIdParam: number,
  areaManagerId: number | null
): Promise<(MerchantStoreRow & { parent?: unknown }) | null> {
  if (!supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin
    .from("merchant_stores")
    .select(
      "id, store_id, parent_id, store_name, store_display_name, store_type, area_manager_id, deleted_at, avg_preparation_time_minutes, status, approval_status, is_active, is_accepting_orders"
    )
    .eq("id", storeIdParam)
    .is("deleted_at", null)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as MerchantStoreRow & { deleted_at?: string | null };
  // Same rule as getMerchantStoreById: a scoped viewer sees only stores assigned to
  // them (unassigned stores included in that "not theirs").
  if (areaManagerId != null && Number(row.area_manager_id) !== Number(areaManagerId)) {
    return null;
  }
  return row;
}
