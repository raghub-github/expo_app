import { useEffect, useMemo, useState } from "react";
import { AppText as Text } from "@/components/AppText";
import { View, StyleSheet, Pressable } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ItemVegMark } from "@/components/order/ItemVegMark";
import { ItemNameDashedLabel } from "@/components/order/ItemNameDashedLabel";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import type { LineItem } from "@/hooks/useOrders";
import type { ApiFoodOrderItem } from "@/services/ordersApi";
import type { MenuItemDetail } from "@/services/menuApi";
import { fetchMenuItem } from "@/services/menuApi";
import {
  foodOrderVariantLabel,
  lineItemHasCustomizations,
  resolveLineItemCookingNote,
} from "@/lib/merchant-order-food-item-display";
import { formatMerchantRs, merchantFoodItemCatalogAndNet } from "@/lib/merchant-line-total";
import { resolveMenuItemTitleAndPortion } from "@/lib/menu-size-preset";
import { getCachedMenuItem, setCachedMenuItem } from "@/lib/menuItemCache";

function readCachedMenu(
  storeKeys: Array<string | number>,
  menuItemIdNum: number
): MenuItemDetail | null {
  for (const key of storeKeys) {
    const hit = getCachedMenuItem(key, menuItemIdNum);
    if (hit) return hit;
  }
  return null;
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

function resolveOrderItemTitleAndPortion(
  item: LineItem,
  menu: MenuItemDetail | null
): { title: string; portion: string | null } {
  const { title, portion } = resolveMenuItemTitleAndPortion(
    String(item.name ?? "").trim() || "Item",
    menu?.size_preset,
    menu?.item_size_value,
    menu?.item_size_unit
  );

  const variant = String(foodOrderVariantLabel(item as ApiFoodOrderItem) ?? "").trim();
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

function resolveCategoryPath(menu: MenuItemDetail | null): string | null {
  const category = menu?.category_name?.trim() || null;
  const subcategory = menu?.subcategory_name?.trim() || null;
  if (category && subcategory) return `${category} › ${subcategory}`;
  return category || subcategory || null;
}

type Props = {
  item: LineItem;
  orderVeg?: string | null;
  onItemNamePress: () => void;
  onRowPress: () => void;
  showPrice?: boolean;
  /** Incoming-order table presentation: Item | QTY | Amount. */
  showQuantityColumn?: boolean;
  /**
   * Show portion (8 Pieces) on a second gray line under the item name
   * instead of beside it. Qty column stays when showQuantityColumn is set.
   */
  portionBelowName?: boolean;
  /** Chevron when item has customizations (expandable row). */
  showExpandChevron?: boolean;
  /** Tighter padding for compact sheets (incoming order). */
  dense?: boolean;
  /** 1-based line index shown as "1." before the item (order cards / modal). */
  index?: number | null;
};

export function OrderCardItemRow({
  item,
  orderVeg,
  onItemNamePress,
  onRowPress,
  showPrice,
  showQuantityColumn = false,
  portionBelowName = false,
  showExpandChevron = false,
  dense = false,
  index = null,
}: Props) {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  const hasCust = lineItemHasCustomizations(item);
  const cookingNote = resolveLineItemCookingNote(item);
  const expandable = showExpandChevron && (hasCust || !!cookingNote);
  const { catalog, net, showStrike, offerBadge, offerKind } = merchantFoodItemCatalogAndNet(
    item as ApiFoodOrderItem
  );
  const nth =
    index != null && Number.isFinite(index) && index > 0 ? Math.floor(index) : null;
  const storeKeys = useMemo(() => {
    const keys: Array<string | number> = [];
    if (selectedStore?.store_id) keys.push(selectedStore.store_id);
    if (selectedStore?.id != null) keys.push(selectedStore.id);
    return keys;
  }, [selectedStore?.store_id, selectedStore?.id]);
  const menuItemIdNum =
    item.menuItemId != null && Number.isFinite(Number(item.menuItemId))
      ? Number(item.menuItemId)
      : null;
  const [menu, setMenu] = useState<MenuItemDetail | null>(() =>
    menuItemIdNum != null ? readCachedMenu(storeKeys, menuItemIdNum) : null
  );

  useEffect(() => {
    if (menuItemIdNum == null || storeKeys.length === 0) {
      setMenu(null);
      return;
    }
    const cached = readCachedMenu(storeKeys, menuItemIdNum);
    if (cached) {
      setMenu(cached);
      return;
    }
    const storeId = selectedStore?.store_id ?? (selectedStore?.id != null ? String(selectedStore.id) : null);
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

  const { title: displayName, portion: portionLabel } = useMemo(
    () => resolveOrderItemTitleAndPortion(item, menu),
    [item, menu]
  );
  const categoryPath = useMemo(() => resolveCategoryPath(menu), [menu]);
  const showQtyColumn = showQuantityColumn;

  return (
    <Pressable
      onPress={onRowPress}
      style={({ pressed }) => [
        styles.row,
        dense && styles.rowDense,
        expandable && styles.rowExpandable,
        pressed && styles.pressed,
      ]}
    >
      {nth != null ? (
        <Text style={[styles.nthLabel, dense && styles.nthLabelDense]} maxFontSizeMultiplier={1.2}>
          {nth}.
        </Text>
      ) : null}
      <ItemVegMark
        vegNonveg={item.vegNonveg ?? (orderVeg && !/^mixed$/i.test(String(orderVeg)) ? orderVeg : null)}
        name={displayName}
        size={dense ? 16 : 15}
      />
      <View style={styles.body}>
        {offerBadge ? (
          <View
            style={[
              styles.offerPill,
              offerKind === "bogo" ? styles.offerPillBogo : styles.offerPillBoost,
            ]}
          >
            <Text
              style={[
                styles.offerPillText,
                offerKind === "bogo" ? styles.offerPillTextBogo : null,
              ]}
              numberOfLines={1}
            >
              {offerBadge}
            </Text>
          </View>
        ) : null}
        <View style={styles.titleRow}>
          <Pressable onPress={onItemNamePress} hitSlop={4} style={styles.itemNamePress}>
            <View style={styles.itemNameWrap}>
              {!showQtyColumn && !portionBelowName ? (
                <Text
                  style={[styles.itemLabel, dense && styles.itemLabelDense, styles.qtyPrefix]}
                  numberOfLines={2}
                  maxFontSizeMultiplier={1.3}
                >
                  {`${item.qty} x ${displayName}`}
                </Text>
              ) : (
                <ItemNameDashedLabel
                  textStyle={[styles.itemName, dense && styles.itemLabelDense]}
                  maxFontSizeMultiplier={1.3}
                >
                  {displayName}
                </ItemNameDashedLabel>
              )}
              {portionBelowName && categoryPath ? (
                <Text style={styles.portionBelow} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                  {categoryPath}
                </Text>
              ) : null}
              {portionBelowName && portionLabel ? (
                <Text style={styles.portionBelow} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                  {portionLabel}
                </Text>
              ) : null}
            </View>
          </Pressable>
          {hasCust ? (
            <View style={styles.custPill}>
              <Text style={styles.custPillText} maxFontSizeMultiplier={1.2}>
                Customization added
              </Text>
            </View>
          ) : null}
        </View>
        {cookingNote ? (
          <Text style={styles.cookingNote} numberOfLines={dense ? 1 : 3}>
            Cooking: {cookingNote}
          </Text>
        ) : null}
      </View>
      {expandable ? (
        <Ionicons name="chevron-down" size={dense ? 16 : 18} color="#0F766E" style={styles.chevron} />
      ) : null}
      {showQtyColumn ? (
        <View style={styles.qtyCol}>
          <View style={[styles.qtyCell, dense && styles.qtyCellDense]}>
            <Text style={[styles.qtyText, dense && styles.qtyTextDense]}>{item.qty}</Text>
          </View>
        </View>
      ) : null}
      {showPrice ? (
        <View style={[styles.priceCol, (showQtyColumn || portionBelowName) && styles.amountCol]}>
          {showStrike ? <Text style={styles.priceStrike}>{formatMerchantRs(catalog)}</Text> : null}
          <Text style={[styles.price, dense && styles.priceDense]}>{formatMerchantRs(net)}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  rowDense: {
    gap: 6,
  },
  rowExpandable: {
    paddingVertical: 2,
  },
  pressed: { opacity: 0.85 },
  nthLabel: {
    minWidth: 18,
    marginTop: 2,
    fontSize: 13,
    fontWeight: "800",
    color: "#64748B",
    fontVariant: ["tabular-nums"],
    flexShrink: 0,
  },
  nthLabelDense: {
    minWidth: 16,
    fontSize: 12,
  },
  chevron: {
    flexShrink: 0,
    marginLeft: -2,
  },
  body: { flex: 1, minWidth: 0 },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    width: "100%",
    minWidth: 0,
  },
  itemNameWrap: {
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
  itemLabel: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    fontSize: 14.5,
    fontWeight: "700",
    color: "#1A1A1A",
  },
  itemLabelDense: {
    fontSize: 14,
    fontWeight: "700",
  },
  itemNamePress: {
    flexGrow: 0,
    flexShrink: 1,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  itemName: {
    fontWeight: "800",
    fontSize: 14.5,
    color: "#1A1A1A",
  },
  qtyPrefix: {
    fontWeight: "700",
  },
  custPill: {
    flexShrink: 0,
    backgroundColor: "#CCFBF1",
    borderWidth: 1,
    borderColor: "#99F6E4",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  custPillText: {
    fontSize: 9,
    fontWeight: "700",
    color: "#0F766E",
    letterSpacing: 0.2,
  },
  cookingNote: {
    marginTop: 4,
    fontSize: 11,
    fontWeight: "600",
    color: "#B45309",
    lineHeight: 15,
  },
  offerPill: {
    alignSelf: "flex-start",
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
    marginBottom: 2,
    maxWidth: "100%",
  },
  offerPillBoost: {
    backgroundColor: "#FFFBEB",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#FDE68A",
  },
  offerPillBogo: {
    backgroundColor: "#ECFDF5",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#A7F3D0",
  },
  offerPillText: {
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.2,
    color: "#92400E",
  },
  offerPillTextBogo: {
    color: "#166534",
  },
  priceCol: {
    alignItems: "flex-end",
    flexShrink: 0,
  },
  /** Keep in sync with IncomingOrderModal / AllItemsSheet headers. */
  qtyCol: {
    width: 48,
    minWidth: 48,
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
  qtyCellDense: {
    height: 26,
    minWidth: 28,
    paddingHorizontal: 5,
  },
  qtyText: {
    fontSize: 13,
    fontWeight: "800",
    color: "#1A1A1A",
    fontVariant: ["tabular-nums"],
  },
  qtyTextDense: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  amountCol: {
    width: 72,
    minWidth: 72,
    flexShrink: 0,
    paddingTop: 2,
  },
  priceStrike: {
    fontSize: 11,
    fontWeight: "600",
    color: "#9CA3AF",
    textDecorationLine: "line-through",
  },
  price: {
    fontSize: 14,
    fontWeight: "800",
    color: "#1A1A1A",
    fontVariant: ["tabular-nums"],
  },
  priceDense: {
    fontSize: 13.5,
    fontWeight: "800",
  },
});
