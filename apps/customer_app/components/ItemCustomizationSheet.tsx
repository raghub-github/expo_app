/**
 * DB-driven item customization bottom sheet — GatiMitra-style UI; CTA/controls use cartAction green.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppText } from "@/components/AppText";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  View,
  TouchableOpacity,
  StyleSheet,
  Modal,
  Pressable,
  ScrollView,
  Image,
  ActivityIndicator,
  useWindowDimensions,
  Platform,
  TextInput,
  Keyboard,
  Animated,
} from "react-native";
import { Ionicons, Feather } from "@expo/vector-icons";
import { StoreTheme } from "@/constants/storeTheme";
import { MerchantDarkPalette, useMerchantUiDark } from "@/features/merchant-detail/merchantUiTheme";
import { DietIndicator } from "@/components/store/DietIndicator";
import { getItemDiet } from "@/components/store/storeMenuUtils";
import { isMerchantBrandOrPlaceholderImageUrl } from "@/lib/merchantHeroMedia";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import type { MenuItem, MenuItemFullConfig } from "@/services/merchant.service";
import { merchantService } from "@/services/merchant.service";
import { mapAnchorPairsToCompanionItems } from "@/components/store/storeMenuUtils";
import {
  buildMenuItemFullConfigFallback,
  clearCachedMenuItemFullConfig,
  getCachedMenuItemFullConfig,
  menuItemConfigQueryKey,
  menuItemNeedsServerOptions,
  prefetchMenuItemFullConfig,
  queueMenuItemFullConfigPrefetch,
  resolveFullConfigItemId,
  fullConfigMatchesItemKey,
  setCachedMenuItemFullConfig,
  seedMenuItemFullConfigQuery,
} from "@/lib/menu-item-config-query";
import { MENU_ITEM_CONFIG_CACHE_TTL_MS, menuItemConfigCacheOwner } from "@/lib/menu-item-config-cache";
import {
  normalizeMenuItemFullConfig,
  resolveInitialVariantId,
} from "@/lib/normalize-menu-item-full-config";
import { isBaseMenuItemVariantId } from "@/lib/menu-item-base-variant";
import { buildCompositeMenuItemId } from "@/lib/cart-line-identity";
import {
  formatMenuOptionDisplayName,
  formatMenuPortionLabel,
} from "@/lib/format-menu-portion-label";
import {
  estimateBoostUnitPrice,
  formatOfferRupee,
  type ItemOfferDisplay,
} from "@/lib/itemOfferDisplay";
import { useCookingSheetKeyboardDock } from "@/hooks/useCookingSheetKeyboardDock";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { buildGrocerySheetCarouselItems } from "@/lib/buildGrocerySheetCarouselItems";
import {
  GrocerySheetProductCarousel,
  groceryCarouselBottomInset,
} from "@/components/store/GrocerySheetProductCarousel";

import {
  normalizeOrderItemSpecialInstructions,
  ORDER_ITEM_SPECIAL_INSTRUCTIONS_MAX_LENGTH,
} from "@/lib/order-item-special-instructions";
import { IMAGE_SLOT_PT, displayImageUri } from "@/lib/imageSizing";

const SHEET_MAX_HEIGHT_RATIO = 0.84;
const CTA_HEIGHT = 56;
const STEPPER_WIDTH = 118;
const ADD_GREEN = "#137243";
const QTY_FILL = "#E8F5EE";
const THUMB = 48;
const ADDON_IMG = 40;
/** Stable empty menu — `storeMenu = []` in props recreates every render and loops RQ seed. */
const EMPTY_STORE_MENU: MenuItem[] = [];
const EMPTY_CAROUSEL: MenuItem[] = [];

export type ItemCustomizationInitialSelection = {
  variantId?: string | null;
  variantName?: string | null;
  addons?: Array<{ addonId: string }>;
  quantity?: number;
  specialInstructions?: string | null;
};

export type ItemCustomizationSheetProps = {
  visible: boolean;
  onClose: () => void;
  storeId: string;
  item: MenuItem;
  merchantName: string;
  isStoreClosed?: boolean;
  /** FOOD | GROCERY — cooking request is hidden for grocery stores. */
  storeType?: string | null;
  /** Full store menu — powers the grocery peek carousel. */
  storeMenu?: MenuItem[];
  /** Locks grocery carousel sheets to a stable height (never shrinks mid-session). */
  grocerySheetHeightMode?: "base" | "expanded";
  onSelectMenuItem?: (item: MenuItem) => void;
  onAddCompanionItem?: (item: MenuItem) => void;
  /** Pre-select variant/addons/qty when editing from checkout cart. */
  initialSelection?: ItemCustomizationInitialSelection | null;
  /** Item-surface Boost / BOGO — size rows show strike / badge. */
  itemOffer?: ItemOfferDisplay | null;
  onAdd: (params: {
    menuItemId: string;
    name: string;
    price: number;
    quantity: number;
    isVeg: boolean;
    basePrice?: number;
    variantId?: string;
    variantName?: string;
    variantSizeValue?: string | null;
    variantSizeUnit?: string | null;
    variantSizePreset?: string | null;
    addons?: Array<{
      addonId: string;
      customizationId?: string;
      addonName: string;
      addonPrice: number;
      quantity: number;
      addonSizeValue?: string | null;
      addonSizeUnit?: string | null;
      addonSizePreset?: string | null;
    }>;
    imageUrl?: string | null;
    specialInstructions?: string | null;
  }) => void;
};

function isDuplicateHeaderName(primary: string, secondary: string | null | undefined): boolean {
  if (!secondary?.trim()) return true;
  const normalize = (value: string | null | undefined) =>
    String(value ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  return normalize(primary) === normalize(secondary);
}

function sectionSubtitle(isRequired: boolean, maxSelection: number): string {
  if (isRequired && maxSelection === 1) return "Select any 1 option";
  if (isRequired) return `Select up to ${maxSelection} options`;
  if (maxSelection === 1) return "Select any 1 option";
  return `Select up to ${maxSelection} options`;
}

function SectionHeader({
  title,
  subtitle,
  required,
}: {
  title: string;
  subtitle: string;
  required?: boolean;
}) {
  const dark = useMerchantUiDark();
  return (
    <View style={[styles.sectionHeader, dark && styles.sectionHeaderDark]}>
      <View style={styles.sectionTitleRow}>
        <AppText style={[styles.sectionTitle, dark && styles.headerNameDark]}>{title}</AppText>
        {required ? (
          <View style={styles.requiredPill}>
            <AppText style={styles.requiredPillText}>Required</AppText>
          </View>
        ) : null}
      </View>
      <AppText style={[styles.sectionSub, dark && styles.sectionSubDark]}>{subtitle}</AppText>
    </View>
  );
}

type CustomizationOptionRowProps = {
  name: string;
  sizeValue?: string | null;
  sizeUnit?: string | null;
  sizePreset?: string | null;
  price: number;
  /** Catalog price to strike when Boost applies. */
  strikePrice?: number | null;
  /** Payable price after Boost (shown instead of `price` when set). */
  offerPrice?: number | null;
  /** Compact BOGO chip next to the price. */
  bogoLabel?: string | null;
  selected: boolean;
  disabled?: boolean;
  singleSelect: boolean;
  imageUrl?: string | null;
  showImage?: boolean;
  highlight?: boolean;
  diet?: "veg" | "egg" | "nonveg";
  onPress: () => void;
};

function guessAddonDiet(name: string, fallback: "veg" | "egg" | "nonveg"): "veg" | "egg" | "nonveg" {
  const n = String(name ?? "").toLowerCase();
  if (/\begg\b|\banda\b/.test(n)) return "egg";
  if (/chicken|mutton|fish|prawn|keema|bacon|meat|non.?veg/.test(n)) return "nonveg";
  return fallback === "nonveg" ? "veg" : fallback;
}

function CustomizationOptionRow({
  name,
  sizeValue,
  sizeUnit,
  sizePreset,
  price,
  strikePrice = null,
  offerPrice = null,
  bogoLabel = null,
  selected,
  disabled = false,
  singleSelect,
  imageUrl,
  showImage = false,
  highlight = false,
  diet = "veg",
  onPress,
}: CustomizationOptionRowProps) {
  const dark = useMerchantUiDark();
  // API sometimes sends name/size as numbers or null — never call .trim() on raw values
  // (that was the CustomizationOptionRow crash: TypeError on name.trim()).
  const safeName = String(name ?? "").trim() || "Option";
  const safeSizeValue =
    sizeValue == null || sizeValue === "" ? null : String(sizeValue).trim() || null;
  const safeSizeUnit =
    sizeUnit == null || sizeUnit === "" ? null : String(sizeUnit).trim() || null;
  const safeSizePreset =
    sizePreset == null || sizePreset === "" ? null : String(sizePreset).trim() || null;
  const safePrice = Number(price);
  const priceNum = Number.isFinite(safePrice) ? safePrice : 0;
  const strikeNum =
    strikePrice == null ? null : Number.isFinite(Number(strikePrice)) ? Number(strikePrice) : null;
  const offerNum =
    offerPrice == null ? null : Number.isFinite(Number(offerPrice)) ? Number(offerPrice) : null;
  const dietType: "veg" | "egg" | "nonveg" =
    diet === "egg" || diet === "nonveg" ? diet : "veg";

  const rawImage = typeof imageUrl === "string" ? imageUrl.trim() : "";
  const resolvedImage = rawImage ? (toAbsoluteImageUrl(rawImage) ?? rawImage) : null;
  const absImage =
    resolvedImage && !isMerchantBrandOrPlaceholderImageUrl(resolvedImage) ? resolvedImage : null;
  const [imageFailed, setImageFailed] = useState(false);
  const showThumb = Boolean(absImage) && !imageFailed;
  useEffect(() => {
    setImageFailed(false);
  }, [absImage]);
  const showOfferStrike =
    offerNum != null && strikeNum != null && strikeNum > offerNum + 0.001;
  const displayPayable = showOfferStrike ? offerNum! : priceNum;
  const showPrice = displayPayable > 0 || priceNum > 0;
  const portionLabel = formatMenuPortionLabel(safeSizeValue, safeSizeUnit, safeSizePreset);
  const a11yLabel =
    formatMenuOptionDisplayName(safeName, safeSizeValue, safeSizeUnit, safeSizePreset) ||
    safeName;
  const labelText = portionLabel ? `${safeName} · ${portionLabel}` : safeName;

  const control = singleSelect ? (
    <View style={[styles.radioOuter, dark && styles.radioOuterDark, selected && styles.radioOuterSelected]}>
      {selected ? <View style={styles.radioInner} /> : null}
    </View>
  ) : (
    <View
      style={[
        styles.checkboxOuter,
        dark && styles.checkboxOuterDark,
        selected && styles.checkboxOuterSelected,
        disabled && styles.checkboxOuterDisabled,
      ]}
    >
      {selected ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}
    </View>
  );

  return (
    <Pressable
      style={({ pressed }) => [
        styles.optionRowCard,
        dark && styles.optionRowCardDark,
        selected && (dark ? styles.optionRowCardSelectedDark : styles.optionRowCardSelected),
        highlight && !selected && !dark && styles.optionRowCardHighlight,
        pressed && !disabled && styles.rowPressed,
        disabled && styles.optionRowDisabled,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={singleSelect ? "radio" : "checkbox"}
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={a11yLabel}
    >
      <View style={styles.optionRowInner}>
        {showImage ? (
          <View style={styles.optionThumbWrap}>
            {highlight ? (
              <View style={styles.mostOrderedBadge}>
                <AppText style={styles.mostOrderedText} numberOfLines={1}>
                  Most Ordered
                </AppText>
              </View>
            ) : null}
            <View style={[styles.optionThumb, dark && styles.optionThumbDark, !showThumb && styles.optionThumbEmpty]}>
              {showThumb ? (
                <>
                  <Image
                    source={{ uri: displayImageUri(absImage!, IMAGE_SLOT_PT.menuItem) }}
                    style={styles.optionThumbImage}
                    resizeMode="cover"
                    onError={() => setImageFailed(true)}
                  />
                  <View style={[styles.dietOnThumbSmall, dark && styles.dietOnThumbSmallDark]}>
                    <DietIndicator type={dietType} />
                  </View>
                </>
              ) : (
                <View style={styles.optionThumbEmptyInner}>
                  <DietIndicator type={dietType} />
                </View>
              )}
            </View>
          </View>
        ) : null}

        <View style={styles.optionCenter}>
          <AppText
            style={[
              styles.optionNameInline,
              styles.optionLineText,
              dark && styles.optionNameInlineDark,
              disabled && styles.optionNameDisabled,
            ]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {labelText}
          </AppText>
        </View>

        <View style={styles.optionTrailing}>
          {showPrice ? (
            <View style={styles.optionPriceCol}>
              {bogoLabel ? (
                <View style={styles.bogoChip}>
                  <AppText style={styles.bogoChipText} numberOfLines={1}>
                    {String(bogoLabel)}
                  </AppText>
                </View>
              ) : null}
              {showOfferStrike ? (
                <View style={styles.optionPriceStrikeRow}>
                  <AppText style={styles.optionPriceStrike}>{formatOfferRupee(strikeNum!)}</AppText>
                  <AppText style={styles.optionPriceOffer}>{formatOfferRupee(displayPayable)}</AppText>
                </View>
              ) : (
                <AppText style={[styles.optionPrice, dark && styles.optionPriceDark]}>
                  {formatOfferRupee(displayPayable)}
                </AppText>
              )}
            </View>
          ) : null}
          {control}
        </View>
      </View>
    </Pressable>
  );
}

function applyInitialSelection(
  c: MenuItemFullConfig,
  initialSelection: ItemCustomizationInitialSelection | null | undefined,
  setSelectedVariantId: (id: string | null) => void,
  setSelectedAddons: (v: Record<string, string[]>) => void,
  setQuantity: (n: number) => void
) {
  setQuantity(initialSelection?.quantity ?? 1);
  const addonIdsFromCart = new Set(
    (initialSelection?.addons ?? []).map((a) => String(a.addonId))
  );

  setSelectedVariantId(resolveInitialVariantId(c.variants ?? [], initialSelection));

  if (c.customizations?.length && addonIdsFromCart.size > 0) {
    const next: Record<string, string[]> = {};
    for (const group of c.customizations) {
      const picked = group.addons
        .filter((a) => addonIdsFromCart.has(String(a.id)))
        .map((a) => a.id);
      if (picked.length) next[group.id] = picked;
    }
    setSelectedAddons(next);
  } else {
    setSelectedAddons({});
  }
}

export function ItemCustomizationSheet({
  visible,
  onClose,
  storeId,
  item,
  merchantName,
  isStoreClosed = false,
  storeType = null,
  storeMenu = EMPTY_STORE_MENU,
  grocerySheetHeightMode: _grocerySheetHeightMode,
  onSelectMenuItem,
  onAddCompanionItem,
  initialSelection = null,
  itemOffer = null,
  onAdd,
}: ItemCustomizationSheetProps) {
  const queryClient = useQueryClient();
  const dark = useMerchantUiDark();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const isGroceryStore = (storeType ?? "FOOD").trim().toUpperCase() === "GROCERY";
  const { keyboardLift, reset } = useCookingSheetKeyboardDock(visible);
  const carouselItems = useMemo(
    () => (isGroceryStore ? buildGrocerySheetCarouselItems(storeMenu, item) : EMPTY_CAROUSEL),
    [isGroceryStore, item, storeMenu]
  );
  const carouselInset = groceryCarouselBottomInset(carouselItems.length, insets.bottom);
  const closeBtnBlock = 54;
  const groceryAvailableH = Math.max(
    240,
    screenHeight - carouselInset - closeBtnBlock - 8
  );
  const sheetMaxHeight = isGroceryStore
    ? Math.min(Math.round(screenHeight * 0.88), groceryAvailableH + closeBtnBlock)
    : Math.round(screenHeight * SHEET_MAX_HEIGHT_RATIO);
  const sheetBodyMaxH = sheetMaxHeight - closeBtnBlock;
  const optionsMaxHeight = Math.max(140, sheetBodyMaxH - 196);
  const footerPadBottom = isGroceryStore && carouselInset > 0 ? 10 : insets.bottom;

  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [selectedAddons, setSelectedAddons] = useState<Record<string, string[]>>({});
  const [quantity, setQuantity] = useState(1);
  const [cookingRequest, setCookingRequest] = useState("");
  const appliedConfigKeyRef = useRef<string | null>(null);
  const addTapLockRef = useRef(false);
  const wasVisibleRef = useRef(false);
  const contentOpacity = useRef(new Animated.Value(1)).current;

  const configItemKey = resolveFullConfigItemId(item);
  const isEditMode = initialSelection != null;
  const hasConfigFlags = menuItemNeedsServerOptions(item);
  const fallbackConfig = useMemo(() => buildMenuItemFullConfigFallback(item), [item]);

  const trackedConfigItemKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!visible) {
      wasVisibleRef.current = false;
      trackedConfigItemKeyRef.current = null;
      return;
    }
    if (!storeId || !configItemKey) return;

    wasVisibleRef.current = true;
    trackedConfigItemKeyRef.current = configItemKey;

    // Paint from memory cache immediately — avoids a long "Loading options…" flash.
    // seedMenuItemFullConfigQuery no-ops when RQ already has data (prevents update loops).
    const seeded = seedMenuItemFullConfigQuery(queryClient, storeId, configItemKey);
    void prefetchMenuItemFullConfig(queryClient, storeId, configItemKey);
    contentOpacity.setValue(seeded || !hasConfigFlags ? 1 : 0.82);
    Animated.timing(contentOpacity, {
      toValue: 1,
      duration: seeded || !hasConfigFlags ? 80 : 140,
      useNativeDriver: true,
    }).start();
    if (isGroceryStore && carouselItems.length > 1) {
      const idx = carouselItems.findIndex(
        (row) => resolveFullConfigItemId(row) === configItemKey
      );
      const neighbors = [carouselItems[idx - 1], carouselItems[idx + 1], carouselItems[idx + 2]];
      for (const neighbor of neighbors) {
        if (!neighbor) continue;
        void prefetchMenuItemFullConfig(queryClient, storeId, resolveFullConfigItemId(neighbor));
      }
    }
  }, [
    visible,
    storeId,
    configItemKey,
    queryClient,
    isGroceryStore,
    carouselItems,
    contentOpacity,
    hasConfigFlags,
  ]);

  useEffect(() => {
    // Only clear when the item key actually changes — avoid redundant setStates on mount.
    setSelectedVariantId(null);
    setSelectedAddons({});
    setQuantity(1);
    appliedConfigKeyRef.current = null;
  }, [configItemKey]);

  const {
    data: config,
    isError,
    refetch,
  } = useQuery({
    queryKey: menuItemConfigQueryKey(storeId, configItemKey),
    queryFn: async () => {
      const fetchedFor = menuItemConfigCacheOwner();
      const data = await merchantService.getMenuItemFullConfig(storeId, configItemKey);
      if (!data) throw new Error("Item config unavailable");
      setCachedMenuItemFullConfig(storeId, configItemKey, data, fetchedFor);
      return data;
    },
    enabled: visible && !!storeId && !!configItemKey,
    // Real cache only as initialData — fallback must stay placeholder so fetch still runs.
    initialData: () =>
      storeId && configItemKey ? getCachedMenuItemFullConfig(storeId, configItemKey) : undefined,
    placeholderData: (prev) => {
      if (prev) return prev;
      if (!hasConfigFlags) return fallbackConfig;
      return undefined;
    },
    staleTime: MENU_ITEM_CONFIG_CACHE_TTL_MS,
    gcTime: 30 * 60 * 1000,
    retry: 0,
  });

  const displayConfig = useMemo(() => {
    if (!config) return null;
    try {
      return normalizeMenuItemFullConfig(config);
    } catch {
      return null;
    }
  }, [config]);

  const configReadyForItem = useMemo(() => {
    if (!displayConfig) return false;
    // Prefer strict id match; if the query already returned for this key, trust it
    // (home/public id vs PK mismatches used to leave the sheet stuck on Loading).
    if (fullConfigMatchesItemKey(displayConfig, configItemKey)) return true;
    return Boolean(config);
  }, [config, displayConfig, configItemKey]);

  const itemPhotoUrl = useMemo(() => {
    const raw = displayConfig?.item?.imageUrl ?? item.imageUrl ?? null;
    const abs = raw?.trim() ? (toAbsoluteImageUrl(raw) ?? raw) : null;
    if (!abs || isMerchantBrandOrPlaceholderImageUrl(abs)) return null;
    return abs;
  }, [displayConfig?.item?.imageUrl, item.imageUrl]);

  // Spinner only when the menu row says options exist and we still lack real config.
  // Home rails omit has_* → fallback placeholder paints immediately (no eternal spinner).
  const optionsLoading = visible && hasConfigFlags && !configReadyForItem && !isError;
  const optionsFailed =
    visible && hasConfigFlags && !configReadyForItem && (isError || (Boolean(config) && !displayConfig));

  const { data: anchorCoPurchasePairs = [] } = useQuery({
    queryKey: ["ordered-together", storeId, configItemKey],
    queryFn: () =>
      merchantService.getOrderedTogetherPairs(storeId, {
        anchorMenuItemId: configItemKey,
        limit: 6,
      }),
    enabled: visible && configReadyForItem && !!storeId && !!configItemKey,
    staleTime: 5 * 60 * 1000,
  });

  const companionItems = useMemo(
    () => mapAnchorPairsToCompanionItems(storeMenu, configItemKey, anchorCoPurchasePairs),
    [storeMenu, configItemKey, anchorCoPurchasePairs]
  );

  // Adding a companion with options opens this sheet for it; warm those while shown.
  useEffect(() => {
    if (!visible || !storeId || companionItems.length === 0) return;
    queueMenuItemFullConfigPrefetch(
      queryClient,
      storeId,
      companionItems.map((c) => c.item),
      { front: true }
    );
  }, [visible, storeId, companionItems, queryClient]);

  useEffect(() => {
    if (!visible) {
      appliedConfigKeyRef.current = null;
      reset();
      return;
    }
    if (!displayConfig) return;
    const key = `${storeId}:${configItemKey}:${JSON.stringify(initialSelection ?? null)}`;
    if (appliedConfigKeyRef.current === key) return;
    appliedConfigKeyRef.current = key;
    applyInitialSelection(
      displayConfig,
      initialSelection,
      setSelectedVariantId,
      setSelectedAddons,
      setQuantity
    );
    setCookingRequest(initialSelection?.specialInstructions ?? "");
    // `reset` is stable; omit from deps so keyboard dock identity never retriggers apply.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
  }, [visible, displayConfig, storeId, configItemKey, initialSelection]);

  const handleClose = useCallback(() => {
    Keyboard.dismiss();
    reset();
    onClose();
  }, [onClose, reset]);

  const variantPrice = useMemo(() => {
    if (!displayConfig?.variants?.length) return displayConfig?.item?.price ?? item.price;
    const v = displayConfig.variants.find((x) => x.id === selectedVariantId);
    return v ? v.price : displayConfig.variants[0]?.price ?? item.price;
  }, [displayConfig, selectedVariantId, item.price]);

  const boostVariantUnit = useMemo(
    () => estimateBoostUnitPrice(variantPrice, itemOffer),
    [variantPrice, itemOffer]
  );

  const addonsTotal = useMemo(() => {
    if (!displayConfig?.customizations) return 0;
    let total = 0;
    displayConfig.customizations.forEach((c) => {
      (selectedAddons[c.id] ?? []).forEach((addonId) => {
        const addon = c.addons.find((a) => a.id === addonId);
        if (addon) total += addon.price;
      });
    });
    return total;
  }, [displayConfig, selectedAddons]);

  const payableUnit = (boostVariantUnit ?? variantPrice) + addonsTotal;
  const totalPrice = payableUnit * quantity;
  const catalogTotalPrice = (variantPrice + addonsTotal) * quantity;
  const showCtaStrike = boostVariantUnit != null && boostVariantUnit < variantPrice - 0.001;

  const requiredVariantSelected = useMemo(() => {
    if (!displayConfig?.variants?.length) return true;
    return selectedVariantId != null;
  }, [displayConfig?.variants?.length, selectedVariantId]);

  const requiredCustomizationsMet = useMemo(() => {
    if (!displayConfig?.customizations) return true;
    return displayConfig.customizations.every((c) => {
      if (!c.isRequired) return true;
      const count = (selectedAddons[c.id] ?? []).length;
      return count >= Math.max(1, c.minSelection);
    });
  }, [displayConfig?.customizations, selectedAddons]);

  const canAdd = !isStoreClosed && requiredVariantSelected && requiredCustomizationsMet;

  const selectedVariant = useMemo(() => {
    if (!displayConfig?.variants?.length || !selectedVariantId) return null;
    return displayConfig.variants.find((v) => v.id === selectedVariantId) ?? null;
  }, [displayConfig?.variants, selectedVariantId]);

  const selectedVariantDisplayName = useMemo(
    () =>
      selectedVariant
        ? formatMenuOptionDisplayName(
            selectedVariant.name,
            selectedVariant.sizeValue,
            selectedVariant.sizeUnit,
            selectedVariant.sizePreset
          )
        : null,
    [selectedVariant]
  );

  const toggleAddon = useCallback(
    (customizationId: string, addonId: string) => {
      setSelectedAddons((prev) => {
        const group = displayConfig?.customizations.find((c) => c.id === customizationId);
        const max = group?.maxSelection ?? 1;
        const list = prev[customizationId] ?? [];

        if (max === 1) {
          if (list[0] === addonId) {
            if (group?.isRequired && (group.minSelection ?? 1) >= 1) return prev;
            return { ...prev, [customizationId]: [] };
          }
          return { ...prev, [customizationId]: [addonId] };
        }

        if (list.includes(addonId)) {
          return { ...prev, [customizationId]: list.filter((id) => id !== addonId) };
        }
        if (list.length >= max) return prev;
        return { ...prev, [customizationId]: [...list, addonId] };
      });
    },
    [displayConfig?.customizations]
  );

  const handleAdd = useCallback(() => {
    if (!canAdd || addTapLockRef.current) return;
    addTapLockRef.current = true;
    Keyboard.dismiss();
    const variant =
      displayConfig?.variants?.length && selectedVariantId
        ? displayConfig.variants.find((v) => v.id === selectedVariantId)
        : null;
    const effectiveVariantId = isBaseMenuItemVariantId(selectedVariantId) ? null : selectedVariantId;
    const addonIds = displayConfig?.customizations?.flatMap((c) => selectedAddons[c.id] ?? []) ?? [];
    const addonsList: Array<{
      addonId: string;
      customizationId: string;
      addonName: string;
      addonPrice: number;
      quantity: number;
    }> = [];
    displayConfig?.customizations?.forEach((c) => {
      (selectedAddons[c.id] ?? []).forEach((addonId) => {
        const addon = c.addons.find((a) => a.id === addonId);
        if (addon) {
          const stableAddonId = String(addon.id ?? "").trim();
          if (!stableAddonId || stableAddonId === "0") return;
          addonsList.push({
            addonId: stableAddonId,
            customizationId: c.id,
            addonName: formatMenuOptionDisplayName(
              addon.name,
              addon.sizeValue,
              addon.sizeUnit,
              addon.sizePreset
            ),
            addonPrice: addon.price,
            quantity: 1,
          });
        }
      });
    });
    const catalogUnit = variantPrice + addonsTotal;
    const baseMenuItemId = String(item.menuItemId != null ? item.menuItemId : item.id);
    onAdd({
      menuItemId: displayConfig?.variants?.length
        ? buildCompositeMenuItemId({
            baseMenuItemId,
            variantId: effectiveVariantId,
            addonIds: addonIds.sort(),
          })
        : baseMenuItemId,
      name: item.name,
      // Catalog all-in — Boost is display-only; checkout/billing re-apply from offers.
      price: catalogUnit,
      quantity,
      isVeg: item.isVeg,
      basePrice: variant ? variant.price : (displayConfig?.item?.price ?? item.price),
      variantId: effectiveVariantId ?? undefined,
      variantName: selectedVariantDisplayName ?? variant?.name,
      variantSizeValue: variant?.sizeValue ?? null,
      variantSizeUnit: variant?.sizeUnit ?? null,
      variantSizePreset: variant?.sizePreset ?? null,
      addons: addonsList.length
        ? addonsList.map((a) => {
            const src = displayConfig?.customizations
              ?.flatMap((c) => c.addons)
              .find((x) => String(x.id) === a.addonId);
            return {
              ...a,
              addonSizeValue: src?.sizeValue ?? null,
              addonSizeUnit: src?.sizeUnit ?? null,
              addonSizePreset: src?.sizePreset ?? null,
            };
          })
        : undefined,
      imageUrl: displayConfig?.item?.imageUrl ?? item.imageUrl ?? null,
      specialInstructions: normalizeOrderItemSpecialInstructions(cookingRequest),
    });
    onClose();
    setTimeout(() => {
      addTapLockRef.current = false;
    }, 400);
  }, [
    canAdd,
    cookingRequest,
    displayConfig,
    item,
    selectedVariantId,
    selectedVariantDisplayName,
    selectedAddons,
    quantity,
    totalPrice,
    onAdd,
    onClose,
  ]);

  if (!visible) return null;

  const cookingField = (
    <View style={styles.cookingSection}>
      <AppText style={[styles.cookingLabel, dark && styles.cookingLabelDark]}>Add a cooking request (optional)</AppText>
      <View style={styles.cookingInputWrap}>
        <TextInput
          style={[styles.cookingInput, dark && styles.cookingInputDark]}
          placeholder="e.g. Don’t make it too spicy"
          placeholderTextColor={dark ? MerchantDarkPalette.textDim : StoreTheme.textMuted}
          value={cookingRequest}
          onChangeText={(t) =>
            setCookingRequest(t.slice(0, ORDER_ITEM_SPECIAL_INSTRUCTIONS_MAX_LENGTH))
          }
          maxLength={ORDER_ITEM_SPECIAL_INSTRUCTIONS_MAX_LENGTH}
          multiline
          textAlignVertical="top"
          blurOnSubmit={false}
          accessibilityLabel="Cooking request"
        />
        <AppText style={[styles.cookingCounter, dark && styles.cookingCounterDark]}>
          {ORDER_ITEM_SPECIAL_INSTRUCTIONS_MAX_LENGTH - cookingRequest.length}
        </AppText>
      </View>
    </View>
  );

  const footerBar = (
    <View style={[styles.footer, dark && styles.footerDark, { paddingBottom: footerPadBottom }]}>
      <View style={[styles.stepper, dark && styles.stepperDark]}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Decrease quantity"
          style={styles.stepperButton}
          onPress={() => setQuantity((q) => Math.max(1, q - 1))}
          disabled={quantity <= 1}
          activeOpacity={0.7}
        >
          <AppText
            style={[
              styles.stepperGlyph,
              dark && styles.stepperGlyphDark,
              quantity <= 1 && styles.stepperGlyphDisabled,
            ]}
          >
            −
          </AppText>
        </TouchableOpacity>
        <AppText style={[styles.stepperQuantity, dark && styles.stepperQuantityDark]}>
          {quantity}
        </AppText>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Increase quantity"
          style={styles.stepperButton}
          onPress={() => setQuantity((q) => q + 1)}
          activeOpacity={0.7}
        >
          <AppText style={[styles.stepperGlyph, dark && styles.stepperGlyphDark]}>+</AppText>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        onPress={handleAdd}
        disabled={!canAdd}
        style={[styles.addBtn, dark && styles.addBtnDarkSurface, !canAdd && styles.addBtnDisabled]}
        activeOpacity={0.9}
      >
        <AppText style={[styles.addBtnText, !canAdd && styles.addBtnTextDisabled]}>
          {isStoreClosed
            ? "Store closed"
            : isEditMode
              ? "Update item"
              : "Add item"}
        </AppText>
        {!isStoreClosed && canAdd ? (
          showCtaStrike ? (
            <View style={styles.addBtnPriceRow}>
              <AppText style={styles.addBtnSubStrike}>
                {formatOfferRupee(catalogTotalPrice)}
              </AppText>
              <AppText style={styles.addBtnSub}>
                {formatOfferRupee(totalPrice)}
                {quantity > 1
                  ? ` · ${quantity} × ${formatOfferRupee(payableUnit)}`
                  : ""}
              </AppText>
            </View>
          ) : (
            <AppText style={styles.addBtnSub}>
              {formatOfferRupee(totalPrice)}
              {quantity > 1
                ? ` · ${quantity} × ${formatOfferRupee(payableUnit)}`
                : ""}
            </AppText>
          )
        ) : null}
      </TouchableOpacity>
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={handleClose}
      statusBarTranslucent
      presentationStyle="overFullScreen"
    >
      <View style={styles.root}>
        <Pressable
          style={styles.backdrop}
          onPress={handleClose}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
        />

        {/*
          SINGLE TREE — keyboard only lifts via marginBottom.
          Never swap to a compact tree (that remounted TextInput and auto-dismissed).
        */}
        <Animated.View
          style={[
            styles.anchor,
            {
              maxHeight: sheetMaxHeight,
              bottom:
                carouselInset > 0 ? Animated.add(keyboardLift, carouselInset) : keyboardLift,
            },
          ]}
        >
          <TouchableOpacity
            style={styles.closeBtn}
            onPress={handleClose}
            hitSlop={12}
            activeOpacity={0.85}
          >
            <Ionicons name="close" size={22} color="#fff" />
          </TouchableOpacity>

          <View
            style={[
              styles.sheet,
              dark && styles.sheetDark,
              { maxHeight: sheetBodyMaxH },
            ]}
          >
            <View style={[styles.sheetHandle, dark && styles.sheetHandleDark]} />
            <View style={styles.sheetBody}>
              <View style={[styles.header, dark && styles.headerDark]}>
                <View style={styles.headerTopRow}>
                  <View style={[styles.headerImageWrap, dark && styles.headerImageWrapDark]}>
                    {itemPhotoUrl ? (
                      <Image
                        source={{ uri: displayImageUri(itemPhotoUrl, IMAGE_SLOT_PT.menuItem) }}
                        style={styles.headerImage}
                        resizeMode="cover"
                      />
                    ) : (
                      <View style={[styles.headerImagePlaceholder, dark && styles.headerImagePlaceholderDark]}>
                        <DietIndicator type={getItemDiet(item)} />
                      </View>
                    )}
                    {itemPhotoUrl ? (
                      <View style={[styles.dietOnThumb, dark && styles.dietOnThumbDark]}>
                        <DietIndicator type={getItemDiet(item)} />
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.headerTitleCol}>
                    <AppText style={[styles.headerName, dark && styles.headerNameDark]} numberOfLines={2}>
                      {item.name}
                    </AppText>
                    {!optionsLoading &&
                    selectedVariantDisplayName &&
                    !isDuplicateHeaderName(item.name, selectedVariantDisplayName) ? (
                      <AppText style={[styles.headerPortion, dark && styles.headerPortionDark]} numberOfLines={2}>
                        {selectedVariantDisplayName}
                      </AppText>
                    ) : null}
                  </View>

                  <View style={styles.headerIcons}>
                    <TouchableOpacity
                      hitSlop={8}
                      style={[styles.headerIconCircle, dark && styles.headerIconCircleDark]}
                      activeOpacity={0.75}
                    >
                      <Feather name="share-2" size={17} color={dark ? MerchantDarkPalette.text : StoreTheme.textPrimary} />
                    </TouchableOpacity>
                  </View>
                </View>
              </View>

              <Animated.View style={[styles.optionsPane, { opacity: contentOpacity }]}>
              {optionsLoading ? (
                <View style={styles.loadingWrap}>
                  <ActivityIndicator size="large" color={dark ? MerchantDarkPalette.accent : StoreTheme.accentMint} />
                  <AppText style={[styles.loadingText, dark && styles.loadingTextDark]}>Loading options…</AppText>
                </View>
              ) : (
                <ScrollView
                  style={[styles.scroll, dark && styles.scrollDark, { maxHeight: optionsMaxHeight }]}
                  contentContainerStyle={styles.scrollContent}
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="always"
                  keyboardDismissMode="none"
                  nestedScrollEnabled
                >
                  {optionsFailed ||
                  (!displayConfig?.variants?.length && !displayConfig?.customizations?.length) ? (
                    <View style={styles.sectionBlock}>
                      <AppText style={styles.sectionSub}>
                        {hasConfigFlags || optionsFailed
                          ? "Customization options could not be loaded. Try again."
                          : "No customization options are available for this item right now."}
                      </AppText>
                      {hasConfigFlags || optionsFailed ? (
                        <TouchableOpacity
                          style={styles.retryBtn}
                          onPress={() => {
                            clearCachedMenuItemFullConfig(storeId, configItemKey);
                            void queryClient.resetQueries({
                              queryKey: menuItemConfigQueryKey(storeId, configItemKey),
                            });
                            void refetch();
                          }}
                          activeOpacity={0.85}
                        >
                          <AppText style={styles.retryBtnText}>Retry</AppText>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ) : null}

                  {displayConfig?.variants && displayConfig.variants.length > 0 ? (
                    <View style={styles.sectionBlock}>
                      <SectionHeader
                        title="Choose size"
                        subtitle={
                          itemOffer?.kind === "bogo"
                            ? `${sectionSubtitle(true, 1)} · ${itemOffer.label}`
                            : sectionSubtitle(true, 1)
                        }
                        required
                      />
                      <View style={styles.optionList}>
                        {displayConfig.variants.map((v, vIdx) => {
                          if (!v || typeof v !== "object") return null;
                          const priceNum = Number(v.price);
                          const safePrice = Number.isFinite(priceNum) ? priceNum : 0;
                          const boostUnit = estimateBoostUnitPrice(safePrice, itemOffer);
                          const showStrike =
                            boostUnit != null && boostUnit < safePrice - 0.001;
                          const rowKey = String(v.id ?? `variant-${vIdx}`);
                          return (
                            <CustomizationOptionRow
                              key={rowKey}
                              name={String(v.name ?? "").trim() || "Option"}
                              sizeValue={v.sizeValue != null ? String(v.sizeValue) : null}
                              sizeUnit={v.sizeUnit != null ? String(v.sizeUnit) : null}
                              sizePreset={v.sizePreset != null ? String(v.sizePreset) : null}
                              price={safePrice}
                              strikePrice={showStrike ? Math.round(safePrice) : null}
                              offerPrice={showStrike ? boostUnit : null}
                              bogoLabel={
                                itemOffer?.kind === "bogo" ? itemOffer.label : null
                              }
                              selected={selectedVariantId === v.id}
                              singleSelect
                              showImage
                              imageUrl={itemPhotoUrl}
                              diet={getItemDiet(item)}
                              onPress={() => setSelectedVariantId(v.id)}
                            />
                          );
                        })}
                      </View>
                    </View>
                  ) : null}

                  {companionItems.length > 0 ? (
                    <View style={styles.companionSection}>
                      <AppText style={styles.companionTitle}>Most ordered together</AppText>
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.companionScroll}
                      >
                        {companionItems.map(({ item: companion, orderCount, source }) => (
                          <View key={companion.id} style={styles.companionCard}>
                            <AppText style={styles.companionName} numberOfLines={2}>
                              {companion.name}
                            </AppText>
                            <AppText style={styles.companionMeta}>
                              {source === "popular_fallback"
                                ? "Popular add-on"
                                : `${orderCount}+ orders together`}
                            </AppText>
                            <View style={styles.companionFooter}>
                              <AppText style={styles.companionPrice}>
                                ₹{Math.round(companion.price)}
                              </AppText>
                              <TouchableOpacity
                                style={[
                                  styles.companionAddBtn,
                                  isStoreClosed && styles.companionAddBtnDisabled,
                                ]}
                                disabled={isStoreClosed}
                                onPress={() => onAddCompanionItem?.(companion)}
                                activeOpacity={0.85}
                              >
                                <AppText style={styles.companionAddText}>ADD</AppText>
                              </TouchableOpacity>
                            </View>
                          </View>
                        ))}
                      </ScrollView>
                    </View>
                  ) : null}

                  {displayConfig?.customizations?.map((c, groupIdx) => (
                    <View
                      key={c.id}
                      style={[
                        styles.sectionBlock,
                        groupIdx > 0 && styles.sectionBlockGap,
                        dark && groupIdx > 0 && styles.sectionBlockGapDark,
                      ]}
                    >
                      <SectionHeader
                        title={c.title}
                        subtitle={sectionSubtitle(c.isRequired, c.maxSelection)}
                        required={c.isRequired}
                      />
                      <View style={styles.optionList}>
                        {c.addons.map((a, aIdx) => {
                          if (!a || typeof a !== "object") return null;
                          const addonId = String(a.id ?? "").trim();
                          if (!addonId) return null;
                          const groupSelected = selectedAddons[c.id] ?? [];
                          const selected = groupSelected.includes(addonId);
                          const isSingleSelect = c.maxSelection === 1;
                          const atMax = groupSelected.length >= c.maxSelection;
                          const disabled = !isSingleSelect && !selected && atMax;
                          const priceNum = Number(a.price);
                          return (
                            <CustomizationOptionRow
                              key={`${c.id}-${addonId}-${aIdx}`}
                              name={String(a.name ?? "").trim() || "Option"}
                              sizeValue={a.sizeValue != null ? String(a.sizeValue) : null}
                              sizeUnit={a.sizeUnit != null ? String(a.sizeUnit) : null}
                              sizePreset={a.sizePreset != null ? String(a.sizePreset) : null}
                              price={Number.isFinite(priceNum) ? priceNum : 0}
                              selected={selected}
                              disabled={disabled}
                              singleSelect={isSingleSelect}
                              imageUrl={typeof a.imageUrl === "string" ? a.imageUrl : null}
                              showImage
                              highlight={a.isMostOrdered === true}
                              diet={guessAddonDiet(String(a.name ?? ""), getItemDiet(item))}
                              onPress={() => toggleAddon(c.id, addonId)}
                            />
                          );
                        })}
                      </View>
                    </View>
                  ))}

                  {!isGroceryStore ? cookingField : null}
                </ScrollView>
              )}
              </Animated.View>

              {footerBar}
            </View>
          </View>
        </Animated.View>

        {carouselItems.length > 1 && onSelectMenuItem ? (
          <GrocerySheetProductCarousel
            items={carouselItems}
            activeItemId={String(item.id)}
            onSelectItem={onSelectMenuItem}
          />
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  anchor: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    width: "100%",
    alignItems: "center",
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(0,0,0,0.78)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
    ...(Platform.OS === "android"
      ? { elevation: 8 }
      : {
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.25,
          shadowRadius: 4,
        }),
  },
  sheet: {
    width: "100%",
    backgroundColor: "#fff",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    overflow: "hidden",
    ...StoreTheme.cardShadow,
  },
  sheetDark: {
    backgroundColor: MerchantDarkPalette.surface,
  },
  sheetHandle: {
    alignSelf: "center",
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#D1D5DB",
    marginTop: 10,
    marginBottom: 4,
  },
  sheetHandleDark: {
    backgroundColor: MerchantDarkPalette.border,
  },
  sheetBody: {
    flexDirection: "column",
    flexShrink: 1,
  },
  optionsPane: {
    flexGrow: 0,
    flexShrink: 1,
  },
  retryBtn: {
    marginTop: 12,
    alignSelf: "flex-start",
    backgroundColor: ADD_GREEN,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  retryBtnText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "700",
  },
  loadingWrap: {
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
    color: StoreTheme.textSecondary,
  },
  loadingTextDark: {
    color: MerchantDarkPalette.textMuted,
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: StoreTheme.border,
    backgroundColor: "#fff",
  },
  headerDark: {
    backgroundColor: MerchantDarkPalette.surface,
    borderBottomColor: MerchantDarkPalette.border,
  },
  headerTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 6,
  },
  headerPortion: {
    fontSize: 13,
    fontWeight: "500",
    color: StoreTheme.textSecondary,
    lineHeight: 18,
    marginTop: 2,
  },
  headerPortionDark: {
    color: MerchantDarkPalette.textMuted,
  },
  headerImageWrap: {
    width: THUMB,
    height: THUMB,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#F5F5F5",
    borderWidth: 1,
    borderColor: "#EEEEEE",
    position: "relative",
  },
  headerImageWrapDark: {
    backgroundColor: MerchantDarkPalette.elevated,
    borderWidth: 0,
  },
  headerImagePlaceholder: {
    width: THUMB,
    height: THUMB,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F5F5F5",
  },
  headerImagePlaceholderDark: {
    backgroundColor: MerchantDarkPalette.elevated,
  },
  headerImage: {
    width: THUMB,
    height: THUMB,
  },
  dietOnThumb: {
    position: "absolute",
    top: 4,
    left: 4,
    backgroundColor: "#fff",
    borderRadius: 2,
    padding: 1,
  },
  dietOnThumbDark: {
    backgroundColor: "rgba(18,18,18,0.88)",
  },
  headerName: {
    fontSize: 17,
    fontWeight: "800",
    color: StoreTheme.textPrimary,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  headerNameDark: {
    color: MerchantDarkPalette.text,
  },
  headerIcons: {
    flexDirection: "row",
    gap: 8,
    flexShrink: 0,
  },
  headerIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: StoreTheme.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
  },
  headerIconCircleDark: {
    backgroundColor: MerchantDarkPalette.elevated,
    borderColor: MerchantDarkPalette.border,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
    backgroundColor: "#fff",
  },
  scrollDark: {
    backgroundColor: MerchantDarkPalette.surface,
  },
  scrollContent: {
    paddingBottom: 8,
  },
  sectionBlock: {
    paddingHorizontal: 16,
    paddingBottom: 4,
  },
  sectionBlockGap: {
    borderTopWidth: 8,
    borderTopColor: "#F4F4F5",
  },
  sectionBlockGapDark: {
    borderTopColor: MerchantDarkPalette.bg,
  },
  companionSection: {
    marginTop: 16,
    marginBottom: 4,
    paddingHorizontal: 16,
  },
  companionTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: StoreTheme.textPrimary,
    marginBottom: 10,
  },
  companionScroll: {
    gap: 10,
    paddingRight: 8,
  },
  companionCard: {
    width: 148,
    borderWidth: 1,
    borderColor: StoreTheme.border,
    borderRadius: 10,
    padding: 10,
    backgroundColor: "#fff",
  },
  companionName: {
    fontSize: 13,
    fontWeight: "600",
    color: StoreTheme.textPrimary,
    minHeight: 34,
  },
  companionMeta: {
    fontSize: 10,
    color: StoreTheme.textSecondary,
    marginTop: 4,
    marginBottom: 8,
  },
  companionFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  companionPrice: {
    fontSize: 13,
    fontWeight: "700",
    color: StoreTheme.textPrimary,
  },
  companionAddBtn: {
    borderWidth: 1,
    borderColor: StoreTheme.accentMint,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  companionAddBtnDisabled: {
    borderColor: "#9CA3AF",
    opacity: 0.7,
  },
  companionAddText: {
    fontSize: 12,
    fontWeight: "700",
    color: StoreTheme.accentMint,
  },
  sectionHeader: {
    paddingTop: 12,
    paddingBottom: 8,
    marginBottom: 2,
  },
  sectionHeaderDark: {
    backgroundColor: MerchantDarkPalette.surface,
  },
  sectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: StoreTheme.textPrimary,
    letterSpacing: -0.2,
  },
  requiredPill: {
    backgroundColor: StoreTheme.accentMintSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(34, 197, 94, 0.3)",
  },
  requiredPillText: {
    fontSize: 10,
    fontWeight: "800",
    color: StoreTheme.accentMintDark,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  sectionSub: {
    fontSize: 12,
    color: StoreTheme.textSecondary,
    marginTop: 4,
    lineHeight: 17,
  },
  sectionSubDark: {
    color: MerchantDarkPalette.textMuted,
  },
  rowPressed: {
    opacity: 0.92,
  },
  optionList: {
    gap: 8,
    paddingTop: 4,
    paddingBottom: 8,
    width: "100%",
  },
  optionRowCard: {
    width: "100%",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#F0F0F0",
    backgroundColor: "#FCFCFC",
    overflow: "hidden",
  },
  optionRowInner: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    paddingVertical: 12,
    paddingHorizontal: 12,
    minHeight: 52,
    flexWrap: "nowrap",
  },
  optionRowCardSelected: {
    borderColor: StoreTheme.cartAction,
    backgroundColor: "#ECFDF5",
  },
  optionRowCardDark: {
    backgroundColor: MerchantDarkPalette.card,
    borderColor: MerchantDarkPalette.border,
  },
  optionRowCardSelectedDark: {
    borderColor: MerchantDarkPalette.accent,
    backgroundColor: MerchantDarkPalette.accentSoft,
  },
  optionRowCardHighlight: {
    borderColor: "rgba(21, 128, 61, 0.35)",
    backgroundColor: "#F6FEF9",
  },
  optionRowDisabled: {
    opacity: 0.45,
  },
  optionThumbWrap: {
    width: ADDON_IMG,
    height: ADDON_IMG,
    marginRight: 10,
    flexShrink: 0,
    flexGrow: 0,
    position: "relative",
  },
  optionThumb: {
    width: ADDON_IMG,
    height: ADDON_IMG,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "#F5F5F5",
    borderWidth: 1,
    borderColor: "#EEEEEE",
    position: "relative",
  },
  optionThumbDark: {
    backgroundColor: MerchantDarkPalette.elevated,
    borderWidth: 0,
  },
  optionThumbEmpty: {
    borderWidth: 0,
  },
  optionThumbEmptyInner: {
    flex: 1,
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  optionThumbPlaceholder: {
    width: ADDON_IMG,
    height: ADDON_IMG,
    overflow: "hidden",
    backgroundColor: "#F5F5F5",
    alignItems: "center",
    justifyContent: "center",
  },
  optionThumbImage: {
    width: ADDON_IMG,
    height: ADDON_IMG,
  },
  dietOnThumbSmall: {
    position: "absolute",
    top: 3,
    left: 3,
    backgroundColor: "#fff",
    borderRadius: 2,
    padding: 1,
  },
  dietOnThumbSmallDark: {
    backgroundColor: "rgba(18,18,18,0.88)",
  },
  optionCenter: {
    flex: 1,
    minWidth: 0,
    marginRight: 8,
    justifyContent: "center",
  },
  optionLineText: {
    fontSize: 15,
    lineHeight: 20,
  },
  optionNameInline: {
    fontSize: 15,
    fontWeight: "600",
    color: StoreTheme.textPrimary,
  },
  optionNameInlineDark: {
    color: MerchantDarkPalette.text,
  },
  optionQtyInline: {
    fontSize: 14,
    fontWeight: "500",
    color: StoreTheme.textSecondary,
  },
  optionQtyInlineDark: {
    color: MerchantDarkPalette.textMuted,
  },
  optionNameDisabled: {
    color: StoreTheme.textMuted,
  },
  optionTrailing: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    flexGrow: 0,
    gap: 12,
    marginLeft: "auto",
  },
  optionPrice: {
    fontSize: 15,
    fontWeight: "700",
    color: StoreTheme.textPrimary,
    textAlign: "right",
    flexShrink: 0,
  },
  optionPriceDark: {
    color: MerchantDarkPalette.text,
  },
  optionPriceCol: {
    alignItems: "flex-end",
    gap: 2,
    flexShrink: 0,
  },
  optionPriceStrikeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  optionPriceStrike: {
    fontSize: 13,
    fontWeight: "600",
    color: StoreTheme.textMuted,
    textDecorationLine: "line-through",
  },
  optionPriceOffer: {
    fontSize: 15,
    fontWeight: "800",
    color: StoreTheme.offerBlue,
  },
  bogoChip: {
    backgroundColor: StoreTheme.accentMintSoft,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    maxWidth: 88,
    marginBottom: 2,
  },
  bogoChipText: {
    fontSize: 9,
    fontWeight: "800",
    color: StoreTheme.cartAction,
    letterSpacing: 0.2,
  },
  addBtnPriceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  addBtnSubStrike: {
    fontSize: 12,
    fontWeight: "600",
    color: "rgba(255,255,255,0.65)",
    textDecorationLine: "line-through",
  },
  radioOuter: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: "#CFCFCF",
    alignItems: "center",
    justifyContent: "center",
  },
  radioOuterDark: {
    borderColor: MerchantDarkPalette.chipBorder,
    backgroundColor: "transparent",
  },
  radioOuterSelected: {
    borderColor: StoreTheme.cartAction,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: StoreTheme.cartAction,
  },
  mostOrderedBadge: {
    position: "absolute",
    top: -8,
    left: -4,
    right: -4,
    zIndex: 2,
    backgroundColor: StoreTheme.cartAction,
    borderRadius: 3,
    paddingHorizontal: 4,
    paddingVertical: 2,
    alignItems: "center",
  },
  mostOrderedText: {
    fontSize: 7,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 0,
    includeFontPadding: false,
  },
  checkboxOuter: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: StoreTheme.cartAction,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
  },
  checkboxOuterDark: {
    backgroundColor: MerchantDarkPalette.elevated,
    borderColor: MerchantDarkPalette.accent,
  },
  checkboxOuterSelected: {
    backgroundColor: StoreTheme.cartAction,
    borderColor: StoreTheme.cartAction,
  },
  checkboxOuterDisabled: {
    opacity: 0.4,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 14,
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: StoreTheme.border,
    backgroundColor: "#fff",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: -2 },
        shadowOpacity: 0.06,
        shadowRadius: 6,
      },
      android: { elevation: 8 },
    }),
  },
  footerDark: {
    backgroundColor: MerchantDarkPalette.surface,
    borderTopColor: MerchantDarkPalette.border,
  },
  stepper: {
    width: STEPPER_WIDTH,
    height: CTA_HEIGHT,
    minHeight: CTA_HEIGHT,
    maxHeight: CTA_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1.5,
    borderColor: ADD_GREEN,
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: QTY_FILL,
    flexGrow: 0,
    flexShrink: 0,
    alignSelf: "center",
  },
  stepperDark: {
    borderColor: MerchantDarkPalette.accent,
    backgroundColor: MerchantDarkPalette.accentSoft,
  },
  stepperButton: {
    width: 36,
    height: CTA_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  stepperGlyph: {
    fontSize: 22,
    lineHeight: 24,
    fontWeight: "700",
    color: ADD_GREEN,
  },
  stepperGlyphDark: {
    color: MerchantDarkPalette.accent,
  },
  stepperGlyphDisabled: {
    color: "#9CA3AF",
  },
  stepperQuantity: {
    fontSize: 16,
    fontWeight: "800",
    color: ADD_GREEN,
    minWidth: 24,
    textAlign: "center",
  },
  stepperQuantityDark: {
    color: MerchantDarkPalette.accent,
  },
  addBtn: {
    flex: 1,
    height: CTA_HEIGHT,
    minHeight: CTA_HEIGHT,
    maxHeight: CTA_HEIGHT,
    backgroundColor: ADD_GREEN,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: ADD_GREEN,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    alignSelf: "center",
    ...Platform.select({
      ios: {
        shadowColor: StoreTheme.cartActionPressed,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.28,
        shadowRadius: 4,
      },
      android: { elevation: 3 },
    }),
  },
  addBtnDarkSurface: {
    backgroundColor: MerchantDarkPalette.accent,
  },
  addBtnDisabled: {
    backgroundColor: "#86EFAC",
    opacity: 0.75,
    ...Platform.select({
      ios: { shadowOpacity: 0 },
      android: { elevation: 0 },
    }),
  },
  addBtnText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 0.2,
  },
  addBtnTextDisabled: {
    color: StoreTheme.cartActionPressed,
  },
  addBtnSub: {
    fontSize: 13,
    fontWeight: "600",
    color: "rgba(255,255,255,0.92)",
  },
  cookingSection: {
    marginTop: 8,
    marginBottom: 4,
    paddingHorizontal: 16,
    gap: 6,
  },
  cookingLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: StoreTheme.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  cookingLabelDark: {
    color: MerchantDarkPalette.textMuted,
  },
  cookingInputWrap: {
    position: "relative",
  },
  cookingInput: {
    borderWidth: 1,
    borderColor: StoreTheme.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    paddingBottom: 22,
    minHeight: 72,
    fontSize: 14,
    color: StoreTheme.textPrimary,
    textAlignVertical: "top",
    backgroundColor: "#FAFAFA",
  },
  cookingInputDark: {
    backgroundColor: MerchantDarkPalette.card,
    borderColor: MerchantDarkPalette.border,
    color: MerchantDarkPalette.text,
  },
  cookingCounter: {
    position: "absolute",
    right: 10,
    bottom: 8,
    fontSize: 11,
    color: StoreTheme.textMuted,
  },
  cookingCounterDark: {
    color: MerchantDarkPalette.textDim,
  },
});
