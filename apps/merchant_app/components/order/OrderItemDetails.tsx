import { useEffect, useMemo, useState } from "react";
import { AppText as Text } from "@/components/AppText";
import { View, StyleSheet, Pressable } from "react-native";
import type { ApiFoodOrder, ApiFoodOrderItem } from "@/services/ordersApi";
import { OrderItemDetailsSheet } from "@/components/order/OrderItemDetailsSheet";
import { ItemVegMark } from "@/components/order/ItemVegMark";
import { ItemNameDashedLabel } from "@/components/order/ItemNameDashedLabel";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import type { LineItem } from "@/hooks/useOrders";
import type { MenuItemDetail } from "@/services/menuApi";
import { fetchMenuItem } from "@/services/menuApi";
import { GatiMitraMerchant, CARD_PADDING, CARD_RADIUS, FONT_LABEL } from "@/constants/theme";
import { merchantLineTotalForFoodItem, formatMerchantRs } from "@/lib/merchant-line-total";
import {
  foodOrderAddonRows,
  foodOrderVariantLabel,
  resolveLineItemCookingNote,
} from "@/lib/merchant-order-food-item-display";
import { resolveMenuItemTitleAndPortion } from "@/lib/menu-size-preset";
import { getCachedMenuItem, setCachedMenuItem } from "@/lib/menuItemCache";
import { resolveLineItemMenuPk } from "@/lib/resolveLineItemMenuPk";

type Props = {
  order: ApiFoodOrder;
};

function foodItemToLineItem(item: ApiFoodOrderItem): LineItem {
  return {
    qty: Math.max(1, item.qty || 1),
    name: item.name,
    price: merchantLineTotalForFoodItem(item),
    menuItemId: resolveLineItemMenuPk(item),
    vegNonveg: item.veg_nonveg ?? null,
    customizations: item.customizations,
    variant_tag: item.variant_tag,
    customization_lines: item.customization_lines,
    special_instructions: item.special_instructions ?? item.specialInstructions ?? null,
    specialInstructions: item.specialInstructions ?? item.special_instructions ?? null,
  };
}

function normalizeNameCompare(value: string): string {
  return value
    .toLowerCase()
    .replace(/[()[\],._-]+/g, " ")
    .replace(/\bpieces?\b/g, "pc")
    .replace(/\bpcs?\b/g, "pc")
    .replace(/(\d+)\.0+\b/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function isDistinctSizeVariant(variant: string, itemTitle: string): boolean {
  const v = normalizeNameCompare(variant);
  const n = normalizeNameCompare(itemTitle);
  if (!v || !n) return false;
  if (v === n || v.includes(n) || n.includes(v)) return false;
  return v.length <= 24 && v.split(" ").length <= 3;
}

function resolvePackedItemTitleAndPortion(
  item: ApiFoodOrderItem,
  menu: MenuItemDetail | null
): { title: string; portion: string | null } {
  const { title, portion } = resolveMenuItemTitleAndPortion(
    String(item.name ?? "").trim() || "Item",
    menu?.size_preset,
    menu?.item_size_value,
    menu?.item_size_unit
  );
  const variant = String(foodOrderVariantLabel(item) ?? "").trim();
  if (!variant || !isDistinctSizeVariant(variant, title)) {
    return { title, portion };
  }
  const portionNorm = portion ? normalizeNameCompare(portion) : "";
  const variantNorm = normalizeNameCompare(variant);
  if (portionNorm && (portionNorm === variantNorm || portionNorm.includes(variantNorm))) {
    return { title, portion };
  }
  if (!portion) return { title, portion: variant };
  return { title, portion: `${portion} · ${variant}` };
}

function PackedItemName({ item }: { item: ApiFoodOrderItem }) {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  const storeKeys = useMemo(() => {
    const keys: Array<string | number> = [];
    if (selectedStore?.store_id) keys.push(selectedStore.store_id);
    if (selectedStore?.id != null) keys.push(selectedStore.id);
    return keys;
  }, [selectedStore?.store_id, selectedStore?.id]);
  const menuItemId = resolveLineItemMenuPk(item);
  const menuItemIdNum =
    menuItemId != null && Number.isFinite(Number(menuItemId)) ? Number(menuItemId) : null;

  const [menu, setMenu] = useState<MenuItemDetail | null>(() => {
    if (menuItemIdNum == null) return null;
    for (const key of storeKeys) {
      const hit = getCachedMenuItem(key, menuItemIdNum);
      if (hit) return hit;
    }
    return null;
  });

  useEffect(() => {
    if (menuItemIdNum == null || storeKeys.length === 0) {
      setMenu(null);
      return;
    }
    for (const key of storeKeys) {
      const hit = getCachedMenuItem(key, menuItemIdNum);
      if (hit) {
        setMenu(hit);
        return;
      }
    }
    const storeId =
      selectedStore?.store_id ??
      (selectedStore?.id != null ? String(selectedStore.id) : null);
    if (!storeId || !token) return;
    let cancelled = false;
    void fetchMenuItem(storeId, menuItemIdNum, token)
      .then((detail) => {
        if (cancelled || !detail) return;
        for (const key of storeKeys) setCachedMenuItem(key, menuItemIdNum, detail);
        setMenu(detail);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [menuItemIdNum, storeKeys, selectedStore?.store_id, selectedStore?.id, token]);

  const { title, portion } = useMemo(
    () => resolvePackedItemTitleAndPortion(item, menu),
    [item, menu]
  );
  const categoryPath = useMemo(() => {
    const category = menu?.category_name?.trim() || null;
    const subcategory = menu?.subcategory_name?.trim() || null;
    if (category && subcategory) return `${category} › ${subcategory}`;
    return category || subcategory || null;
  }, [menu]);

  return (
    <View style={styles.itemTitleWrap}>
      <View style={styles.itemNameBlock}>
        <ItemNameDashedLabel textStyle={styles.itemName}>{title}</ItemNameDashedLabel>
        {categoryPath ? (
          <Text style={styles.portionBelow} numberOfLines={1}>
            {categoryPath}
          </Text>
        ) : null}
        {portion ? (
          <Text style={styles.portionBelow} numberOfLines={1}>
            {portion}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function OrderItemDetails({ order }: Props) {
  const items = order.items ?? [];
  const [detailsItem, setDetailsItem] = useState<LineItem | null>(null);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionHeading}>Item details</Text>

      <View style={styles.itemsCard}>
        {items.length === 0 ? (
          <Text style={styles.empty}>No items listed.</Text>
        ) : (
          <>
            <View style={styles.columnsHeader}>
              <Text style={styles.itemNameHeader}>Items to be packed</Text>
              <Text style={styles.qtyHeader}>QTY</Text>
              <Text style={styles.amountHeader}>Amount</Text>
            </View>
            {items.map((item, i) => {
              const qty = Math.max(1, item.qty || 1);
              const custRows = foodOrderAddonRows(item);
              const cookingNote = resolveLineItemCookingNote(item);
              const showCust = custRows.length > 0 || Boolean(cookingNote);
              const lineAmount = merchantLineTotalForFoodItem(item);

              return (
                <View
                  key={`${item.name}-${i}`}
                  style={[styles.itemCard, i < items.length - 1 && styles.itemCardBorder]}
                >
                  <Pressable
                    onPress={() => setDetailsItem(foodItemToLineItem(item))}
                    style={({ pressed }) => [styles.itemHeader, pressed && styles.itemHeaderPressed]}
                  >
                    <ItemVegMark
                      vegNonveg={item.veg_nonveg ?? order.veg_non_veg}
                      name={item.name}
                      size={16}
                    />
                    <PackedItemName item={item} />
                    <View style={styles.qtyCol}>
                      <View style={styles.qtyCell}>
                        <Text style={styles.qtyText}>{qty}</Text>
                      </View>
                    </View>
                    <Text style={styles.itemPrice}>{formatMerchantRs(lineAmount)}</Text>
                  </Pressable>

                  {showCust ? (
                    <View style={styles.custSection}>
                      {cookingNote ? (
                        <Text style={styles.cookingNote} numberOfLines={3}>
                          {cookingNote}
                        </Text>
                      ) : null}
                      {custRows.map((row, j) => (
                        <View key={j} style={styles.custRow}>
                          <Text style={styles.custBullet}>•</Text>
                          <Text style={styles.custLabel} numberOfLines={2}>
                            {row.label}
                          </Text>
                          {row.amount != null ? (
                            <Text style={styles.custAmount}>{formatMerchantRs(row.amount)}</Text>
                          ) : (
                            <Text style={styles.custDash}>—</Text>
                          )}
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </>
        )}
      </View>

      <OrderItemDetailsSheet
        visible={detailsItem != null}
        lineItem={detailsItem}
        onClose={() => setDetailsItem(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: 18,
  },
  sectionHeading: {
    fontSize: 15,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
    marginBottom: 10,
  },
  itemsCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: CARD_RADIUS,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    overflow: "hidden",
  },
  columnsHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: CARD_PADDING,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GatiMitraMerchant.divider,
    backgroundColor: "#F8FAFC",
  },
  itemNameHeader: {
    flex: 1,
    minWidth: 0,
    fontSize: 10,
    fontWeight: "700",
    color: GatiMitraMerchant.textSecondary,
  },
  qtyHeader: {
    width: 46,
    textAlign: "center",
    fontSize: 10,
    fontWeight: "700",
    color: GatiMitraMerchant.textSecondary,
  },
  amountHeader: {
    width: 72,
    textAlign: "right",
    fontSize: 10,
    fontWeight: "700",
    color: GatiMitraMerchant.textSecondary,
  },
  empty: {
    fontSize: 13,
    color: GatiMitraMerchant.textTertiary,
    padding: CARD_PADDING,
  },
  itemCard: {
    padding: CARD_PADDING,
  },
  itemCardBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GatiMitraMerchant.divider,
  },
  itemHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  itemHeaderPressed: {
    opacity: 0.85,
  },
  itemTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  itemNameBlock: {
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  portionBelow: {
    marginTop: 3,
    fontSize: 11,
    fontWeight: "500",
    color: "#64748B",
    lineHeight: 14,
  },
  itemName: {
    fontSize: FONT_LABEL,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
    lineHeight: 20,
  },
  qtyCol: {
    width: 38,
    flexShrink: 0,
    alignItems: "center",
    paddingTop: 1,
  },
  qtyCell: {
    minWidth: 30,
    height: 28,
    paddingHorizontal: 6,
    borderWidth: 1,
    borderColor: "#D7DCE2",
    borderRadius: 4,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  qtyText: {
    fontSize: 13,
    fontWeight: "600",
    color: GatiMitraMerchant.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  itemPrice: {
    width: 65,
    textAlign: "right",
    fontSize: FONT_LABEL,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
    fontVariant: ["tabular-nums"],
    paddingTop: 2,
  },
  custSection: {
    marginTop: 10,
    marginLeft: 26,
    paddingLeft: 10,
    borderLeftWidth: 2,
    borderLeftColor: "#E5E7EB",
  },
  cookingNote: {
    fontSize: 12,
    fontWeight: "500",
    color: GatiMitraMerchant.textSecondary,
    lineHeight: 18,
    marginBottom: 6,
    fontStyle: "italic",
  },
  custRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginBottom: 4,
  },
  custBullet: {
    fontSize: 12,
    color: "#0D9488",
    lineHeight: 18,
  },
  custLabel: {
    flex: 1,
    fontSize: 12,
    color: GatiMitraMerchant.textSecondary,
    lineHeight: 18,
  },
  custAmount: {
    fontSize: 12,
    fontWeight: "600",
    color: GatiMitraMerchant.textPrimary,
    fontVariant: ["tabular-nums"],
  },
  custDash: {
    fontSize: 12,
    color: GatiMitraMerchant.textTertiary,
  },
});
