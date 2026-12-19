import { useCallback, useEffect, useMemo, useState } from "react";
import { AppText as Text } from "@/components/AppText";
import { View, StyleSheet, ScrollView, Image, Switch, Alert, Modal, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { ItemVegMark } from "@/components/order/ItemVegMark";
import { MerchantBottomSheetShell } from "@/components/order/MerchantBottomSheetShell";
import { OutOfStockModal, type OutOfStockPayload } from "@/components/OutOfStockModal";
import {
  fetchMenuCategories,
  fetchMenuItem,
  patchItemOutOfStock,
  type MenuCategory,
  type MenuItemDetail,
  type OutOfStockMode,
} from "@/services/menuApi";
import { resolveImageUrl } from "@/services/outletApi";
import {
  merchantFoodItemCatalogAndNet,
  formatMerchantRs,
} from "@/lib/merchant-line-total";
import { getCachedMenuItem, setCachedMenuItem } from "@/lib/menuItemCache";
import { formatMenuItemNameWithPortion, formatMenuSize } from "@/lib/menu-size-preset";
import type { LineItem } from "@/hooks/useOrders";
import { GatiMitraMerchant, CARD_RADIUS } from "@/constants/theme";
import {
  foodOrderVariantLabel,
  resolveLineItemCookingNote,
} from "@/lib/merchant-order-food-item-display";
import { OrderLineAddImagePrompt } from "@/components/order/OrderLineAddImagePrompt";
import type { ApiFoodOrderItem } from "@/services/ordersApi";

function resolveCategoryLabels(
  menu: MenuItemDetail | null,
  categories: MenuCategory[]
): { categoryName: string | null; subcategoryName: string | null } {
  const fromApiCategory = menu?.category_name?.trim() || null;
  const fromApiSub = menu?.subcategory_name?.trim() || null;
  if (fromApiCategory || fromApiSub) {
    return { categoryName: fromApiCategory, subcategoryName: fromApiSub };
  }

  const categoryId = menu?.category_id;
  if (categoryId == null || !Number.isFinite(Number(categoryId))) {
    return { categoryName: null, subcategoryName: null };
  }
  const linked =
    categories.find((c) => Number(c.id) === Number(categoryId)) ?? null;
  if (!linked) return { categoryName: null, subcategoryName: null };

  const linkedName = linked.category_name?.trim() || null;
  if (linked.parent_category_id != null && Number.isFinite(Number(linked.parent_category_id))) {
    const parent =
      categories.find((c) => Number(c.id) === Number(linked.parent_category_id)) ?? null;
    return {
      categoryName: parent?.category_name?.trim() || null,
      subcategoryName: linkedName,
    };
  }
  return { categoryName: linkedName, subcategoryName: null };
}

type PortionChip = { key: string; label: string; tone?: "accent" | "default" };

function isDistinctSizeVariant(variant: string, itemName: string): boolean {
  const v = variant.trim().toLowerCase().replace(/\s+/g, " ");
  const n = itemName.trim().toLowerCase().replace(/\s+/g, " ");
  if (!v || !n) return false;
  if (v === n || v.includes(n) || n.includes(v)) return false;
  // True size choices: Half / Full / Plate / Regular — not a restated item title.
  return v.length <= 24 && v.split(" ").length <= 3;
}

/** Half / Full / other ordered or available variants only — never serves / base size. */
function resolveVariantChips(
  menu: MenuItemDetail | null,
  lineItem: LineItem | null
): PortionChip[] {
  const chips: PortionChip[] = [];
  if (!menu && !lineItem) return chips;

  const itemName = menu?.item_name ?? lineItem?.name ?? "";
  const orderedVariant = lineItem
    ? foodOrderVariantLabel(lineItem as ApiFoodOrderItem)
    : null;
  if (orderedVariant && isDistinctSizeVariant(orderedVariant, itemName)) {
    chips.push({ key: "ordered", label: orderedVariant, tone: "accent" });
  }

  const orderedNorm = orderedVariant?.trim().toLowerCase() ?? "";
  for (const v of menu?.variants ?? []) {
    const name = String(v.variant_name ?? "").trim();
    if (!name) continue;
    if (orderedNorm && name.toLowerCase() === orderedNorm) continue;
    if (!isDistinctSizeVariant(name, itemName)) continue;
    const variantSize = formatMenuSize(
      (v as { size_preset?: string | null }).size_preset,
      (v as { variant_size_value?: string | number | null }).variant_size_value,
      (v as { variant_size_unit?: string | null }).variant_size_unit
    );
    chips.push({
      key: `variant-${v.id ?? name}`,
      label: variantSize ? `${name} · ${variantSize}` : name,
    });
  }

  return chips;
}

type Props = {
  visible: boolean;
  lineItem: LineItem | null;
  onClose: () => void;
};

function itemInStock(menu: MenuItemDetail | null): boolean {
  if (!menu) return true;
  if (menu.effective_in_stock != null) return menu.effective_in_stock;
  return menu.in_stock !== false;
}

/** Same amount as order-card Price column — never live menu catalog. */
function resolveMerchantItemPrice(lineItem: LineItem): number {
  const { net } = merchantFoodItemCatalogAndNet(lineItem as ApiFoodOrderItem);
  if (net > 0) return net;
  const stored = Number(lineItem.price) || 0;
  return stored > 0 ? Math.round(stored) : 0;
}

export function OrderItemDetailsSheet({ visible, lineItem, onClose }: Props) {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  // Menu APIs expect public store_id (e.g. GMMC1026); numeric id also works as fallback.
  const storeId =
    selectedStore?.store_id ??
    (selectedStore?.id != null ? String(selectedStore.id) : null);

  const [menu, setMenu] = useState<MenuItemDetail | null>(null);
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [imageFailed, setImageFailed] = useState(false);
  const [oosModalOpen, setOosModalOpen] = useState(false);
  const [oosBusy, setOosBusy] = useState(false);
  const [restoreConfirm, setRestoreConfirm] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  const menuItemId = lineItem?.menuItemId ?? null;
  const menuItemIdNum =
    menuItemId != null && Number.isFinite(Number(menuItemId)) ? Number(menuItemId) : null;

  useEffect(() => {
    if (!visible || !lineItem) {
      setMenu(null);
      setCategories([]);
      setImageFailed(false);
      return;
    }
    if (!storeId || !token || menuItemIdNum == null) {
      setMenu(null);
      return;
    }

    const cached =
      getCachedMenuItem(storeId, menuItemIdNum) ??
      (selectedStore?.id != null
        ? getCachedMenuItem(selectedStore.id, menuItemIdNum)
        : null);
    if (cached) setMenu(cached);

    let cancelled = false;
    void Promise.all([
      fetchMenuItem(storeId, menuItemIdNum, token).catch(() => null),
      fetchMenuCategories(storeId, token).catch(() => ({ categories: [] as MenuCategory[] })),
    ]).then(([detail, catsRes]) => {
      if (cancelled) return;
      if (detail) {
        setCachedMenuItem(storeId, menuItemIdNum, detail);
        if (selectedStore?.id != null) {
          setCachedMenuItem(selectedStore.id, menuItemIdNum, detail);
        }
        setMenu(detail);
      } else if (!cached) {
        setMenu(null);
      }
      setCategories(catsRes?.categories ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, lineItem, storeId, token, menuItemIdNum, selectedStore?.id]);

  const rawDisplayName = menu?.item_name ?? lineItem?.name ?? "Item";
  const displayName = formatMenuItemNameWithPortion(
    rawDisplayName,
    menu?.size_preset,
    menu?.item_size_value,
    menu?.item_size_unit
  );
  const displayPrice = lineItem ? resolveMerchantItemPrice(lineItem) : 0;
  const description =
    (menu?.item_description && menu.item_description.trim()) || null;
  const foodType = menu?.food_type ?? lineItem?.vegNonveg ?? null;
  const { categoryName, subcategoryName } = useMemo(
    () => resolveCategoryLabels(menu, categories),
    [menu, categories]
  );
  const variantChips = useMemo(
    () => resolveVariantChips(menu, lineItem),
    [menu, lineItem]
  );
  const categoryPath = useMemo(() => {
    return [categoryName, subcategoryName].filter(Boolean).join(" › ");
  }, [categoryName, subcategoryName]);
  const imageUri = useMemo(() => {
    const raw = menu?.item_image_url ?? null;
    if (!raw) return null;
    return resolveImageUrl(raw) ?? raw;
  }, [menu?.item_image_url]);

  const inStock = itemInStock(menu);
  const canManageStock = menu != null && menuItemIdNum != null;

  const refreshMenu = useCallback(async () => {
    if (!storeId || !token || menuItemIdNum == null) return;
    try {
      const detail = await fetchMenuItem(storeId, menuItemIdNum, token);
      if (detail) {
        setCachedMenuItem(storeId, menuItemIdNum, detail);
        setMenu(detail);
      }
    } catch {
      // keep previous
    }
  }, [storeId, token, menuItemIdNum]);

  const handleConfirmOos = useCallback(
    async (payload: OutOfStockPayload) => {
      if (!storeId || !token || menuItemIdNum == null) return;
      setOosBusy(true);
      try {
        const mode: OutOfStockMode =
          payload.mode === "HOURS"
            ? "HOURS"
            : payload.mode === "NEXT_OPEN"
              ? "NEXT_OPEN"
              : payload.mode === "CUSTOM"
                ? "CUSTOM"
                : "MANUAL";
        await patchItemOutOfStock(storeId, menuItemIdNum, token, {
          mode,
          hours: payload.mode === "HOURS" ? payload.hours : undefined,
          until: payload.mode === "CUSTOM" ? payload.until : undefined,
        });
        await refreshMenu();
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Could not update stock";
        Alert.alert("Could not update stock", msg);
      } finally {
        setOosBusy(false);
        setOosModalOpen(false);
      }
    },
    [storeId, token, menuItemIdNum, refreshMenu]
  );

  const restoreInStock = useCallback(async () => {
    if (!storeId || !token || menuItemIdNum == null) return;
    setOosBusy(true);
    try {
      await patchItemOutOfStock(storeId, menuItemIdNum, token, { mode: "CLEAR" });
      await refreshMenu();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not restore stock";
      Alert.alert("Could not restore in stock", msg);
    } finally {
      setOosBusy(false);
      setRestoreConfirm(null);
    }
  }, [storeId, token, menuItemIdNum, refreshMenu]);

  const handleStockToggle = useCallback(
    (nextInStock: boolean) => {
      if (!canManageStock || !menu || oosBusy) return;
      if (!nextInStock) {
        setOosModalOpen(true);
        return;
      }
      setRestoreConfirm({
        title: "Bring back in stock?",
        message: "This will make it available to customers and start receiving orders.",
        onConfirm: () => void restoreInStock(),
      });
    },
    [canManageStock, menu, oosBusy, restoreInStock]
  );

  if (!visible || !lineItem) return null;

  const cookingNote = resolveLineItemCookingNote(lineItem);

  return (
    <>
      <MerchantBottomSheetShell
        visible={visible}
        onClose={onClose}
        maxHeightPercent="96%"
        footer={
          canManageStock ? (
            <View style={styles.stockFooter}>
              <View style={styles.stockRow}>
                <Text style={styles.stockLabel}>Item in stock</Text>
                <Switch
                  value={inStock}
                  onValueChange={handleStockToggle}
                  disabled={oosBusy}
                  trackColor={{ false: "#D1D5DB", true: "#22C55E" }}
                  thumbColor="#FFFFFF"
                  ios_backgroundColor="#D1D5DB"
                />
              </View>
              <Text style={styles.stockNote}>
                Note: Marking the item out of stock will not affect this or any live order. Once
                done, the item will not be available for future orders.
              </Text>
            </View>
          ) : menuItemIdNum == null ? (
            <View style={styles.stockFooter}>
              <Text style={styles.unlinkedNote}>
                This item is not linked to your menu — stock cannot be updated here.
              </Text>
            </View>
          ) : null
        }
      >
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Item details</Text>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          <View style={styles.imageWrap}>
            {imageUri && !imageFailed ? (
              <Image
                source={{ uri: imageUri }}
                style={styles.image}
                resizeMode="contain"
                onError={() => setImageFailed(true)}
              />
            ) : (
              <View style={styles.imagePlaceholder}>
                <Ionicons name="restaurant-outline" size={32} color={GatiMitraMerchant.textTertiary} />
                <Text style={styles.imagePlaceholderText}>
                  {imageUri ? "Image not available" : "No photo on menu yet"}
                </Text>
              </View>
            )}
          </View>
          {lineItem ? (
            <View style={{ paddingHorizontal: 16, marginTop: 8 }}>
              <OrderLineAddImagePrompt item={lineItem} enabled />
            </View>
          ) : null}

          <View style={styles.body}>
            <View style={styles.titleRow}>
              <View style={styles.titleLeft}>
                <ItemVegMark vegNonveg={foodType} name={displayName} size={16} />
                <View style={styles.titleTextCol}>
                  <Text style={styles.itemName} numberOfLines={3}>
                    {displayName}
                  </Text>
                  {categoryPath ? (
                    <Text style={styles.categoryPath} numberOfLines={1}>
                      {categoryPath}
                    </Text>
                  ) : null}
                </View>
              </View>
              <Text style={styles.itemPrice}>{formatMerchantRs(displayPrice)}</Text>
            </View>

            {variantChips.length > 0 ? (
              <View style={styles.chipRow}>
                {variantChips.map((chip) => (
                  <View
                    key={chip.key}
                    style={[styles.chip, chip.tone === "accent" && styles.chipAccent]}
                  >
                    <Text
                      style={[styles.chipText, chip.tone === "accent" && styles.chipTextAccent]}
                      numberOfLines={1}
                    >
                      {chip.label}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.descBlock}>
              <Text style={styles.sectionEyebrow}>Description</Text>
              <Text style={[styles.description, !description && styles.descriptionEmpty]}>
                {description || "No description added"}
              </Text>
            </View>

            {cookingNote ? (
              <View style={styles.cookingNoteCard}>
                <Text style={styles.cookingNoteLabel}>Cooking request</Text>
                <Text style={styles.cookingNoteText}>Cooking: {cookingNote}</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </MerchantBottomSheetShell>

      <OutOfStockModal
        visible={oosModalOpen}
        title="Mark item out of stock"
        subtitle={displayName}
        onClose={() => (oosBusy ? undefined : setOosModalOpen(false))}
        onConfirm={handleConfirmOos}
        busy={oosBusy}
      />

      <Modal
        visible={restoreConfirm != null}
        transparent
        animationType="fade"
        onRequestClose={() => setRestoreConfirm(null)}
      >
        <View style={styles.confirmOverlay}>
          <Pressable style={styles.confirmBackdrop} onPress={() => setRestoreConfirm(null)} />
          <View style={styles.confirmCard}>
            <Text style={styles.confirmTitle}>{restoreConfirm?.title ?? "Confirm"}</Text>
            <Text style={styles.confirmMessage}>{restoreConfirm?.message ?? ""}</Text>
            <View style={styles.confirmButtons}>
              <Pressable
                style={[styles.confirmBtn, styles.confirmBtnSecondary]}
                onPress={() => setRestoreConfirm(null)}
                disabled={oosBusy}
              >
                <Text style={styles.confirmBtnSecondaryText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[styles.confirmBtn, styles.confirmBtnPrimary]}
                onPress={() => restoreConfirm?.onConfirm?.()}
                disabled={oosBusy}
              >
                <Text style={styles.confirmBtnPrimaryText}>Bring back in stock</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GatiMitraMerchant.divider,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
  },
  scroll: { flexGrow: 0 },
  scrollContent: { paddingBottom: 4 },
  imageWrap: {
    width: "100%",
    minHeight: 280,
    height: 280,
    backgroundColor: "#F3F4F6",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  image: { width: "100%", height: "100%" },
  imagePlaceholder: { alignItems: "center", gap: 8 },
  imagePlaceholderText: {
    fontSize: 13,
    color: GatiMitraMerchant.textTertiary,
  },
  body: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12 },
  titleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  titleLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    minWidth: 0,
  },
  titleTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  itemName: {
    fontSize: 16,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
    lineHeight: 22,
  },
  itemPrice: {
    fontSize: 16,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
    fontVariant: ["tabular-nums"],
    paddingTop: 1,
  },
  categoryPath: {
    fontSize: 12,
    fontWeight: "600",
    color: GatiMitraMerchant.textTertiary,
    lineHeight: 16,
  },
  chipRow: {
    marginTop: 12,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    maxWidth: "100%",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: GatiMitraMerchant.surfaceSubtle,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: GatiMitraMerchant.border,
  },
  chipAccent: {
    backgroundColor: "#ECFDF5",
    borderColor: "#A7F3D0",
  },
  chipText: {
    fontSize: 12,
    fontWeight: "700",
    color: GatiMitraMerchant.textSecondary,
  },
  chipTextAccent: {
    color: "#047857",
  },
  descBlock: {
    marginTop: 14,
    gap: 6,
  },
  sectionEyebrow: {
    fontSize: 11,
    fontWeight: "800",
    color: GatiMitraMerchant.textTertiary,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  description: {
    fontSize: 14,
    color: GatiMitraMerchant.textSecondary,
    lineHeight: 21,
  },
  descriptionEmpty: {
    color: "#F472B6",
  },
  cookingNoteCard: {
    marginTop: 14,
    borderWidth: 1,
    borderColor: "#FCD34D",
    borderRadius: CARD_RADIUS,
    backgroundColor: "#FFFBEB",
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 4,
  },
  cookingNoteLabel: {
    fontSize: 11,
    fontWeight: "800",
    color: GatiMitraMerchant.textSecondary,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  cookingNoteText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#B45309",
    lineHeight: 20,
  },
  stockFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GatiMitraMerchant.divider,
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 4,
  },
  stockRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  stockLabel: {
    fontSize: 15,
    fontWeight: "600",
    color: GatiMitraMerchant.textPrimary,
  },
  stockNote: {
    marginTop: 12,
    fontSize: 12,
    color: GatiMitraMerchant.textSecondary,
    lineHeight: 18,
  },
  unlinkedNote: {
    fontSize: 12,
    color: GatiMitraMerchant.textSecondary,
    lineHeight: 18,
  },
  confirmOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  confirmBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  confirmCard: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#FFFFFF",
    borderRadius: CARD_RADIUS,
    padding: 20,
  },
  confirmTitle: {
    fontSize: 17,
    fontWeight: "700",
    color: "#111827",
    marginBottom: 8,
  },
  confirmMessage: {
    fontSize: 14,
    color: "#4B5563",
    lineHeight: 20,
    marginBottom: 18,
  },
  confirmButtons: {
    flexDirection: "row",
    gap: 10,
  },
  confirmBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  confirmBtnSecondary: {
    backgroundColor: "#F3F4F6",
  },
  confirmBtnSecondaryText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#374151",
  },
  confirmBtnPrimary: {
    backgroundColor: "#111827",
  },
  confirmBtnPrimaryText: {
    fontSize: 14,
    fontWeight: "600",
    color: "#FFFFFF",
  },
});
