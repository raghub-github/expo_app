/**
 * GET /api/riders/lookup?q=<search>&mode=simple|dashboard&fields=basic|summary|full&limit=1..100
 *
 * Rider search for dashboard screens. These screens used to query `riders`
 * straight from the browser, which only worked because an RLS policy let
 * *anyone* holding the public key read every rider (Aadhaar/PAN/DOB/address).
 * The lookup now runs server-side behind a staff session + RIDER dashboard
 * access check; the search classification is the same code the screens used.
 *
 *   mode=simple     GMR<id> / 1–9 digit id / 10+ digit phone (eq) / partial mobile (ilike)
 *   mode=dashboard  classifyRiderDashboardSearch (phone variants, id, fuzzy mobile)
 */
import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient, supabaseAdmin } from "@/lib/supabase/server";
import { hasDashboardAccessByAuth, isSuperAdmin } from "@/lib/permissions/engine";
import {
  classifyRiderDashboardSearch,
  supabaseRiderMobileOrFilter,
} from "@/lib/riders/resolve-rider-search";

export const runtime = "nodejs";

const FIELD_SETS = {
  basic: "id, name, mobile",
  summary: "id, name, mobile, city, state, status, onboarding_stage, kyc_status",
  full: "*",
} as const;
type FieldSet = keyof typeof FIELD_SETS;

const MAX_LIMIT = 100;

function noStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();
    if (userError || !user) {
      return noStore({ success: false, error: "Not authenticated", code: "SESSION_REQUIRED" }, 401);
    }
    const email = user.email ?? "";
    const allowed =
      (await isSuperAdmin(user.id, email)) || (await hasDashboardAccessByAuth(user.id, email, "RIDER"));
    if (!allowed) {
      return noStore(
        { success: false, error: "Insufficient permissions. RIDER dashboard access required." },
        403
      );
    }
    if (!supabaseAdmin) {
      return noStore({ success: false, error: "Server configuration error" }, 500);
    }

    const params = request.nextUrl.searchParams;
    const value = (params.get("q") ?? "").trim();
    const mode = params.get("mode") === "dashboard" ? "dashboard" : "simple";
    const fieldsParam = params.get("fields") ?? "basic";
    const fields: FieldSet = fieldsParam in FIELD_SETS ? (fieldsParam as FieldSet) : "basic";
    const limitRaw = parseInt(params.get("limit") ?? "1", 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(MAX_LIMIT, Math.max(1, limitRaw)) : 1;
    if (!value || value.length > 64) return noStore({ success: true, data: [] });

    let query = supabaseAdmin.from("riders").select(FIELD_SETS[fields]);
    if (mode === "dashboard") {
      const classified = classifyRiderDashboardSearch(value);
      if (!classified) return noStore({ success: true, data: [] });
      if (classified.kind === "id") query = query.eq("id", classified.id);
      else if (classified.kind === "phone")
        query = query.or(supabaseRiderMobileOrFilter(classified.last10, classified.variants));
      else query = query.ilike("mobile", `%${classified.term}%`);
    } else {
      const isRiderId = /^GMR(\d+)$/i.test(value);
      const isNumeric = /^\d{1,9}$/.test(value);
      const isPhone = /^\d{10,}$/.test(value.replace(/^\+?91/, ""));
      if (isRiderId) query = query.eq("id", parseInt(value.replace(/^GMR/i, ""), 10));
      else if (isNumeric) query = query.eq("id", parseInt(value, 10));
      else if (isPhone) query = query.eq("mobile", value.replace(/^\+?91/, ""));
      else query = query.ilike("mobile", `%${value}%`);
    }

    const { data, error } = await query.limit(limit);
    if (error) {
      // Callers treat "out of range" (id overflow) as "no rider"; pass the message through.
      return noStore({ success: false, error: error.message || "Search failed" });
    }
    return noStore({ success: true, data: data ?? [] });
  } catch (e) {
    console.error("[api/riders/lookup]", e);
    return noStore({ success: false, error: "Search failed" }, 500);
  }
}
