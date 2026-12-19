/**
 * GET /api/merchant/stores/[id]/menu/category-name-suggestions?q=&limit=&editingCategoryId=
 * Suggestions from other stores' menu categories; excludes names already on this store.
 */
import { NextRequest, NextResponse } from "next/server";
import { assertStoreAccess } from "../assert-store-access";
import { suggestPeerCategoryNamesForStore } from "@/lib/db/operations/menu-category-suggestions";

export const runtime = "nodejs";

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

    const access = await assertStoreAccess(storeId, request);
    if (!access.ok) {
      return NextResponse.json({ success: false, error: access.error }, { status: access.status });
    }

    const sp = request.nextUrl.searchParams;
    const q = typeof sp.get("q") === "string" ? sp.get("q")! : "";
    const limitRaw = sp.get("limit");
    const limitParsed = limitRaw != null ? parseInt(String(limitRaw), 10) : 12;
    const limit = Number.isFinite(limitParsed) ? limitParsed : 12;
    const editRaw = sp.get("editingCategoryId");
    const editingParsed =
      editRaw != null && editRaw !== "" ? parseInt(String(editRaw), 10) : NaN;
    const editingCategoryId = Number.isFinite(editingParsed) ? editingParsed : null;

    const suggestions = await suggestPeerCategoryNamesForStore(storeId, {
      q,
      limit,
      editingCategoryId,
    });

    return NextResponse.json({ success: true, suggestions });
  } catch (e) {
    console.error("[GET category-name-suggestions]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
