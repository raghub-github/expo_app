/**
 * GET /api/merchant/menu-items/[itemId]?storeId=XXX
 * Single menu item with images (for photo sheet / edit).
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { assertStoreAccess } from "@/lib/auth/assert-store-access";
import { assertStorePermission } from "@/lib/auth/assert-store-permission";
import { partnerCanEditMenuDetails } from "@/lib/auth/merchant-staff-permissions";
import { deleteFromR2 } from "@/lib/r2";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "placeholder-service-role-key";
const supabase = createClient(supabaseUrl, supabaseServiceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const storeId = req.nextUrl.searchParams.get("storeId");
  const access = await assertStoreAccess(storeId);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const menuItemId = parseInt((await params).itemId, 10);
  if (!Number.isFinite(menuItemId)) {
    return NextResponse.json({ error: "Invalid item id" }, { status: 400 });
  }

  const { data: item, error } = await supabase
    .from("merchant_menu_items")
    .select(
      "id, item_id, item_name, item_description, item_image_url, approval_status, rejection_reason, category_id, food_type, spice_level, cuisine_type, base_price, selling_price, in_stock, is_active",
    )
    .eq("id", menuItemId)
    .eq("store_id", access.storeIdNum)
    .single();

  if (error || !item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  const { data: images } = await supabase
    .from("merchant_menu_item_images")
    .select("id, image_url, is_primary, display_order, moderation_status, rejection_reason, moderated_at, created_at")
    .eq("menu_item_id", menuItemId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  // Collapse duplicate URL rows (re-upload / materialize can insert the same key twice).
  const deduped: typeof images = [];
  const seenUrls = new Set<string>();
  for (const img of images ?? []) {
    const url = typeof img.image_url === "string" ? img.image_url.trim() : "";
    if (!url) continue;
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    deduped.push(img);
  }
  deduped.sort((a, b) => {
    if (Boolean(a.is_primary) !== Boolean(b.is_primary)) return a.is_primary ? -1 : 1;
    return Number(a.display_order ?? 0) - Number(b.display_order ?? 0);
  });

  return NextResponse.json({
    ...item,
    images: deduped,
  });
}

/**
 * DELETE /api/merchant/menu-items/[itemId]?storeId=XXX
 * [itemId] is the numeric id or the public item_id (never numeric).
 * Same rule as the backend (merchant-menu.service deleteItem):
 *   - APPROVED item → soft delete (is_deleted = true, images kept for history)
 *   - otherwise     → hard delete the item + its image rows; R2 objects best-effort
 * Replaces a browser-side delete that RLS silently turned into a no-op.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
) {
  try {
    const storeId = req.nextUrl.searchParams.get("storeId");
    const access = await assertStorePermission(
      storeId,
      partnerCanEditMenuDetails,
      "Staff can mark items in or out of stock, but cannot delete menu items.",
    );
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    const rawId = decodeURIComponent((await params).itemId ?? "").trim();
    if (!rawId) return NextResponse.json({ error: "Invalid item id" }, { status: 400 });
    const lookup = supabase
      .from("merchant_menu_items")
      .select("id, approval_status")
      .eq("store_id", access.storeIdNum);
    const { data: item, error: itemErr } = await (/^\d+$/.test(rawId)
      ? lookup.eq("id", Number(rawId))
      : lookup.eq("item_id", rawId)
    ).maybeSingle();
    if (itemErr) {
      console.error("[menu-items DELETE] lookup", itemErr.message);
      return NextResponse.json({ error: "Could not delete item" }, { status: 500 });
    }
    if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

    const menuItemId = Number(item.id);
    if (String(item.approval_status ?? "").toUpperCase() === "APPROVED") {
      const { error } = await supabase
        .from("merchant_menu_items")
        .update({ is_deleted: true, updated_at: new Date().toISOString() })
        .eq("id", menuItemId)
        .eq("store_id", access.storeIdNum);
      if (error) {
        console.error("[menu-items DELETE] soft", error.message);
        return NextResponse.json({ error: "Could not delete item" }, { status: 500 });
      }
      return NextResponse.json({ ok: true, mode: "soft" });
    }

    const { data: images } = await supabase
      .from("merchant_menu_item_images")
      .select("id, r2_key")
      .eq("menu_item_id", menuItemId);
    const { error: imgDelErr } = await supabase
      .from("merchant_menu_item_images")
      .delete()
      .eq("menu_item_id", menuItemId);
    if (imgDelErr) {
      console.error("[menu-items DELETE] images", imgDelErr.message);
      return NextResponse.json({ error: "Could not delete item" }, { status: 500 });
    }
    const { error: delErr } = await supabase
      .from("merchant_menu_items")
      .delete()
      .eq("id", menuItemId)
      .eq("store_id", access.storeIdNum);
    if (delErr) {
      console.error("[menu-items DELETE] hard", delErr.message);
      return NextResponse.json({ error: "Could not delete item" }, { status: 500 });
    }
    const keys = (images ?? [])
      .map((img: { r2_key?: string | null }) => img.r2_key)
      .filter((k): k is string => typeof k === "string" && k.length > 0);
    await Promise.all(keys.map((k) => deleteFromR2(k).catch(() => undefined)));
    return NextResponse.json({ ok: true, mode: "hard" });
  } catch (e) {
    console.error("[menu-items DELETE]", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
