/**
 * PATCH /api/merchant/stores/[id]/menu/items/[itemId]/stock
 * Body: { in_stock: boolean }
 */
import { NextRequest, NextResponse } from "next/server";
import { assertStoreAccess } from "../../../assert-store-access";
import { patchMenuItemStockToggle } from "@/lib/merchant-menu-out-of-stock-server";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  try {
    const { id, itemId } = await params;
    const storeId = parseInt(id, 10);
    const menuItemId = parseInt(itemId, 10);
    if (!Number.isFinite(storeId) || !Number.isFinite(menuItemId)) {
      return NextResponse.json({ success: false, error: "Invalid id" }, { status: 400 });
    }

    const access = await assertStoreAccess(storeId, request);
    if (!access.ok) {
      return NextResponse.json({ success: false, error: access.error }, { status: access.status });
    }
    if (!access.access.can_update_menu) {
      return NextResponse.json({ success: false, error: "Menu update permission required" }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as { in_stock?: boolean };
    if (typeof body.in_stock !== "boolean") {
      return NextResponse.json({ success: false, error: "in_stock boolean required" }, { status: 400 });
    }

    const result = await patchMenuItemStockToggle(storeId, menuItemId, body.in_stock);
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    console.error("[PATCH /api/merchant/stores/[id]/menu/items/[itemId]/stock]", e);
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
}

