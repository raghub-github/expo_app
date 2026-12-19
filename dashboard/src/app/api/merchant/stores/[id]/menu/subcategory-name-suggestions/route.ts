/**
 * GET /api/merchant/stores/[id]/menu/subcategory-name-suggestions?q=&limit=&parentCategoryId=&editingCategoryId=
 * Names from other stores' subcategories; excludes names already used under the same parent on this store.
 */
import { NextRequest, NextResponse } from "next/server";
import { assertStoreAccess } from "../assert-store-access";
import { suggestPeerSubcategoryNamesForStore } from "@/lib/db/operations/menu-category-suggestions";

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
    const parentRaw = sp.get("parentCategoryId");
    const parentParsed =
      parentRaw != null && parentRaw.trim() !== "" ? parseInt(String(parentRaw), 10) : NaN;
    if (!Number.isFinite(parentParsed) || parentParsed <= 0) {
      return NextResponse.json({ success: false, error: "parentCategoryId is required" }, { status: 400 });
    }

    const q = typeof sp.get("q") === "string" ? sp.get("q")! : "";
    const limitRaw = sp.get("limit");
    const limitParsed = limitRaw != null ? parseInt(String(limitRaw), 10) : 12;
    const limit = Number.isFinite(limitParsed) ? limitParsed : 12;
    const editRaw = sp.get("editingCategoryId");
    const editingParsed =
      editRaw != null && editRaw !== "" ? parseInt(String(editRaw), 10) : NaN;
    const editingCategoryId = Number.isFinite(editingParsed) ? editingParsed : null;

    const suggestions = await suggestPeerSubcategoryNamesForStore(storeId, {
      q,
      limit,
      parentCategoryId: parentParsed,
      editingCategoryId,
    });

    return NextResponse.json({ success: true, suggestions });
  } catch (e) {
    console.error("[GET subcategory-name-suggestions]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}
