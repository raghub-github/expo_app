/**
 * Orders Management — real-time operational board for GatiMitra Partner.
 * - Fixed search + status tabs; order list scrolls independently (Zomato-style).
 * - Swipe left/right on the list to switch tabs (no full-page slide transform).
 */

import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  View,
  StyleSheet,
  TextInput,
  Pressable,
  Platform,
  type TextStyle,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  LayoutChangeEvent,
  FlatList,
  Alert,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import { AppText as Text } from "@/components/AppText";
import { Ionicons } from "@expo/vector-icons";
import { useNowMs } from "@/hooks/useNowMs";
import { useDebouncedValue } from "@/lib/hooks/useDebouncedValue";
import { useRouter, useLocalSearchParams, useFocusEffect } from "expo-router";
import { useMerchantNavigate } from "@/lib/merchantNavigation";
import { useProfileNav } from "@/context/ProfileNavContext";
import {
  GatiMitraMerchant,
  H_PADDING,
  TAB_BAR_SCROLL_CONTENT_PADDING,
  CARD_RADIUS,
} from "@/constants/theme";
import {
  useOrders,
  type OrderRecord,
  type OrderStage,
  type OrderCounts,
} from "@/hooks/useOrders";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { fetchFoodOrders } from "@/services/ordersApi";
import { mapApiOrder } from "@/lib/orderRecord";
import { TerminalOrderCard } from "@/components/order/TerminalOrderCard";
import { RecentCompletedOrderCard } from "@/components/order/RecentCompletedOrderCard";
import { LiveOrderCard, canMerchantMarkDelivered } from "@/components/order/LiveOrderCard";
import { OrdersStageEmptyState } from "@/components/order/OrdersStageEmptyState";
import type { OrderStageEmptyKey } from "@/lib/orderStageAssets";
import { isOrderWithinLast24Hours } from "@/lib/orderRecency";
import { OrdersFilterSheet } from "@/components/order/OrdersFilterSheet";
import {
  EMPTY_ORDERS_FILTERS,
  countActiveFilters,
  orderMatchesSheetFilters,
  type OrdersFilters,
} from "@/components/order/ordersFilterTypes";
import { RejectOrderSheet } from "@/components/order/RejectOrderSheet";
import { MerchantPrepDelaySheet } from "@/components/order/MerchantPrepDelaySheet";
import { RejectFollowUpHost, useRejectFollowUp } from "@/components/order/RejectFollowUpHost";
import type { MerchantCancellationReason } from "@/lib/merchantCancellationReasons";
import { rejectReasonNeedsFollowUp } from "@/lib/merchantCancellationReasons";
import { PastOrdersBanner } from "@/components/order/PastOrdersBanner";
import { HomeAdsStrip } from "@/components/HomeAdsStrip";
import { StoreClosedActiveOrdersNotice } from "@/components/order/StoreClosedActiveOrdersNotice";
import {
  OrderDateRangeBar,
  OrderDateRangeSheet,
} from "@/components/order/OrderDateRangeSheet";
import {
  DEFAULT_HISTORY_DATE_RANGE,
  isVisibleOnLiveOrdersBoard,
  type OrderDateRange,
} from "@/lib/orderDateRange";
import { isActiveMerchantOrderStage } from "@/lib/merchantActiveOrders";
import {
  claimHorizontalGesture,
  horizontalGestureClaimed,
  releaseHorizontalGesture,
} from "@/lib/horizontalGestureLock";
import { openOrderDetailOnce } from "@/lib/openOrderDetailOnce";
import { useStoreStatus } from "@/context/StoreStatusContext";
import {
  clearVisibleRiderTrackingOrderIds,
  setVisibleRiderTrackingOrderIds,
} from "@/lib/riderTrackingVisibility";

export type OrdersListMode = "live" | "history";

const SEARCH_BG = "#F1F5F9";
const TAB_TEXT_COLOR = GatiMitraMerchant.textSecondary;
const STATUS_GREEN = "#22C55E";
const STATUS_RED = "#EF4444";
const SLIDER_DISABLED_BG = "#E5E7EB";
const SLIDER_LABEL_TEXT = "#FFFFFF";
type LiveFilterKey = "preparing" | "ready" | "picked_up" | "completed" | "rto" | "scheduled";

/**
 * Live board rows:
 * - past: sticky under search (Completed/RTO only)
 * - ads: scroll away under past banner (or search) — not sticky
 * - tabs: sticky under past/search — shift up as ads leave
 * - orders / empty follow
 */
type LiveListRow =
  | { kind: "past"; id: "__past" }
  | { kind: "ads"; id: "__ads" }
  | { kind: "tabs"; id: "__tabs" }
  | { kind: "empty"; id: "__empty" }
  | { kind: "order"; id: string; order: OrderRecord };

function liveFilterToEmptyStage(key: LiveFilterKey): OrderStageEmptyKey {
  return key;
}
type FilterKey = LiveFilterKey | "all";

const STATUS_TABS: { key: LiveFilterKey; label: string }[] = [
  { key: "preparing", label: "Preparing" },
  { key: "ready", label: "Ready" },
  { key: "picked_up", label: "Picked Up" },
  { key: "completed", label: "Completed" },
];

const RTO_TAB: { key: LiveFilterKey; label: string } = { key: "rto", label: "RTO" };
const SCHEDULED_TAB: { key: LiveFilterKey; label: string } = { key: "scheduled", label: "Scheduled" };

const DEFAULT_LIVE_TAB: LiveFilterKey = "preparing";

/** Tab order used for swipe navigation (left = previous, right = next). */
const SWIPE_TAB_ORDER: LiveFilterKey[] = [
  ...STATUS_TABS.map((t) => t.key),
  RTO_TAB.key,
  SCHEDULED_TAB.key,
];

const SWIPE_THRESHOLD = 56;
/** Flick past this (px/s) and the stage switches even on a short drag. */
const SWIPE_VELOCITY = 550;

function tabPillActiveStyle(isActive: boolean) {
  return isActive ? styles.tabPillActive : null;
}

function isTerminalCompletedStatus(status: OrderStage): boolean {
  return status === "delivered" || status === "rejected";
}

function TabPillLabel({ label, count, active }: { label: string; count: number; active: boolean }) {
  return (
    <View style={styles.tabLabelRow}>
      <Text
        style={[styles.tabLabel, active && styles.tabLabelActivePill]}
        numberOfLines={1}
      >
        {label}
      </Text>
      <Text
        style={[styles.tabCount, active && styles.tabLabelActivePill]}
        numberOfLines={1}
      >
        {count}
      </Text>
    </View>
  );
}

function isScheduledOrder(order: OrderRecord): boolean {
  return Boolean(order.isScheduledOrder);
}

function isOpenScheduledOrder(order: OrderRecord): boolean {
  return (
    isScheduledOrder(order) &&
    order.status !== "delivered" &&
    order.status !== "rejected" &&
    order.status !== "rto"
  );
}

function SearchBar({
  onDebouncedChange,
  filterCount,
  onFilterPress,
  showFilter,
}: {
  onDebouncedChange: (value: string) => void;
  filterCount: number;
  onFilterPress: () => void;
  showFilter?: boolean;
}) {
  const [value, setValue] = useState("");
  const debounced = useDebouncedValue(value, 250);

  useEffect(() => {
    onDebouncedChange(debounced);
  }, [debounced, onDebouncedChange]);

  return (
    <View style={styles.searchRow}>
      <View style={styles.searchWrap}>
        <Ionicons name="search" size={20} color={GatiMitraMerchant.textTertiary} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search by order id"
          placeholderTextColor={GatiMitraMerchant.textTertiary}
          value={value}
          onChangeText={setValue}
          returnKeyType="search"
        />
      </View>
      {showFilter ? (
        <Pressable
          onPress={onFilterPress}
          style={({ pressed }) => [
            styles.filterBtn,
            pressed && styles.pressed,
            filterCount > 0 && styles.filterBtnActive,
          ]}
          accessibilityRole="button"
          accessibilityLabel="Filters"
        >
          <Ionicons
            name="options-outline"
            size={20}
            color={filterCount > 0 ? GatiMitraMerchant.primary : GatiMitraMerchant.textPrimary}
          />
          {filterCount > 0 ? (
            <View style={styles.filterBadge}>
              <Text style={styles.filterBadgeText}>{filterCount > 9 ? "9+" : filterCount}</Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

type TabLayout = { x: number; width: number };

function StatusTabs({
  activeKey,
  counts,
  onChange,
}: {
  activeKey: LiveFilterKey;
  counts: Partial<Record<LiveFilterKey, number>>;
  onChange: (key: LiveFilterKey) => void;
}) {
  const scrollRef = useRef<ScrollView | null>(null);
  const layouts = useRef<Partial<Record<LiveFilterKey, TabLayout>>>({});

  const scrollToKey = useCallback((key: LiveFilterKey) => {
    const layout = layouts.current[key];
    if (!layout) return;
    scrollRef.current?.scrollTo({
      x: Math.max(0, layout.x - 40),
      animated: true,
    });
  }, []);

  useEffect(() => {
    scrollToKey(activeKey);
  }, [activeKey, scrollToKey]);

  const handleLayout =
    (key: LiveFilterKey) =>
    (e: LayoutChangeEvent): void => {
      const { x, width } = e.nativeEvent.layout;
      layouts.current[key] = { x, width };
    };

  const scheduledCount = counts.scheduled ?? 0;
  const rtoCount = counts.rto ?? 0;
  const scheduledActive = activeKey === SCHEDULED_TAB.key;
  const rtoActive = activeKey === RTO_TAB.key;

  return (
    // The pill strip scrolls sideways itself, so hold the horizontal gesture
    // while it is touched instead of letting the board switch stages.
    <View
      style={styles.tabsOuter}
      onTouchStart={claimHorizontalGesture}
      onTouchEnd={releaseHorizontalGesture}
      onTouchCancel={releaseHorizontalGesture}
    >
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabsRow}
      >
        {STATUS_TABS.map((tab) => {
          const isActive = tab.key === activeKey;
          const count = counts[tab.key] ?? 0;
          return (
            <Pressable
              key={tab.key}
              onPress={() => onChange(tab.key)}
              onLayout={handleLayout(tab.key)}
              style={({ pressed }) => [
                styles.tabPill,
                tabPillActiveStyle(isActive),
                pressed && styles.tabItemPressed,
                GatiMitraMerchant.cursorPointer,
              ]}
            >
              <TabPillLabel label={tab.label} count={count} active={isActive} />
            </Pressable>
          );
        })}

        <Pressable
          key={RTO_TAB.key}
          onPress={() => onChange(RTO_TAB.key)}
          onLayout={handleLayout(RTO_TAB.key)}
          style={({ pressed }) => [
            styles.tabPill,
            tabPillActiveStyle(rtoActive),
            pressed && styles.tabItemPressed,
            GatiMitraMerchant.cursorPointer,
          ]}
        >
          <TabPillLabel label={RTO_TAB.label} count={rtoCount} active={rtoActive} />
        </Pressable>

        <Pressable
          onPress={() => onChange(SCHEDULED_TAB.key)}
          onLayout={handleLayout(SCHEDULED_TAB.key)}
          style={({ pressed }) => [
            styles.tabPill,
            styles.tabPillScheduled,
            tabPillActiveStyle(scheduledActive),
            pressed && styles.tabItemPressed,
            GatiMitraMerchant.cursorPointer,
          ]}
        >
          <Ionicons
            name="calendar-outline"
            size={14}
            color={scheduledActive ? "#FFFFFF" : GatiMitraMerchant.textSecondary}
          />
          <TabPillLabel label={SCHEDULED_TAB.label} count={scheduledCount} active={scheduledActive} />
        </Pressable>
      </ScrollView>
    </View>
  );
}

function resolveInitialFilterKey(tabParam: string, _orders: OrderRecord[]): LiveFilterKey {
  if (tabParam === "active" || tabParam === "new" || tabParam === "created" || tabParam === "all") {
    return DEFAULT_LIVE_TAB;
  }
  if (tabParam === "delivered" || tabParam === "rejected") return "completed";
  if (tabParam === "rto") return "rto";
  if (SWIPE_TAB_ORDER.includes(tabParam as LiveFilterKey)) {
    return tabParam as LiveFilterKey;
  }
  // Always open on Preparing unless a route `tab` param says otherwise.
  return DEFAULT_LIVE_TAB;
}

function isTerminalStatus(status: OrderStage): boolean {
  return isTerminalCompletedStatus(status);
}

/** Past orders shown on history page only (delivered / rejected / RTO). */
function isHistoryTerminalOrder(order: OrderRecord): boolean {
  return isTerminalStatus(order.status) || order.status === "rto";
}

function historyOrderTimeIso(order: OrderRecord): string {
  if (
    (order.status === "rejected" || order.status === "rto") &&
    order.cancelledAt
  ) {
    return order.cancelledAt;
  }
  return order.createdAt;
}

export function OrdersListScreen({ mode }: { mode: OrdersListMode }) {
  const isHistory = mode === "history";
  const router = useRouter();
  const { push: navPush, pathname } = useMerchantNavigate();
  const { setReturnRoute } = useProfileNav();
  const params = useLocalSearchParams<{ tab?: string }>();
  const scrollBottomPadding = isHistory ? 24 : TAB_BAR_SCROLL_CONTENT_PADDING;
  const { selectedStore, managedStores } = useSelectedStore();
  const { isOnline } = useStoreStatus();
  const { token } = useAuth();

  const { orders, loading, error, refetch, transitionOrder, extendPrepDelay, acceptanceWindowMinutes } = useOrders();

  const [search, setSearch] = useState("");
  const [sheetFilters, setSheetFilters] = useState<OrdersFilters>(EMPTY_ORDERS_FILTERS);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [dateRange, setDateRange] = useState<OrderDateRange>(DEFAULT_HISTORY_DATE_RANGE);
  const [dateSheetOpen, setDateSheetOpen] = useState(false);
  /** Past Orders loads its own dated page — live board is capped to ~7 days / 40 rows. */
  const [historyOrders, setHistoryOrders] = useState<OrderRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyFetchGen = useRef(0);
  const initialTabParam = typeof params.tab === "string" ? params.tab.toLowerCase() : "";
  const [filterKey, setFilterKey] = useState<FilterKey>(
    isHistory ? "all" : resolveInitialFilterKey(initialTabParam, [])
  );
  const userSelectedTabRef = useRef(false);
  const lastAppliedRouteTabRef = useRef("");
  const filterKeyBootstrapped = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  // Live board: one shared 1s clock for card countdowns (avoids N timers per row).
  // History: 60s is enough for 24h visibility filtering.
  const nowMs = useNowMs(true, isHistory ? 60_000 : 1_000);
  const [rejectTarget, setRejectTarget] = useState<OrderRecord | null>(null);
  const [prepDelayOrder, setPrepDelayOrder] = useState<OrderRecord | null>(null);
  const [prepDelayLoading, setPrepDelayLoading] = useState(false);
  const { followUp, beginFollowUp, dismissFollowUp, setFollowUp } = useRejectFollowUp();

  useEffect(() => {
    if (isHistory || loading) return;

    if (initialTabParam) {
      if (lastAppliedRouteTabRef.current !== initialTabParam) {
        lastAppliedRouteTabRef.current = initialTabParam;
        userSelectedTabRef.current = false;
        setFilterKey(resolveInitialFilterKey(initialTabParam, orders));
      }
      return;
    }

    lastAppliedRouteTabRef.current = "";
    if (userSelectedTabRef.current || filterKeyBootstrapped.current) return;
    filterKeyBootstrapped.current = true;
    setFilterKey(resolveInitialFilterKey("", orders));
  }, [isHistory, loading, initialTabParam, orders]);

  const liveListRef = useRef<FlatList<OrderRecord | LiveListRow> | null>(null);

  const handleFilterChange = useCallback((key: LiveFilterKey) => {
    userSelectedTabRef.current = true;
    setFilterKey(key);
    // Keep chrome fixed; only the list content swaps — reset scroll like Zomato stage tabs.
    requestAnimationFrame(() => {
      liveListRef.current?.scrollToOffset({ offset: 0, animated: false });
    });
  }, []);

  /** `next` advances toward Scheduled, `previous` moves back toward Preparing. */
  const shiftTabBySwipe = useCallback(
    (direction: "next" | "previous") => {
      if (filterKey === "all") return;
      const idx = SWIPE_TAB_ORDER.indexOf(filterKey);
      if (idx < 0) return;
      const nextIdx = direction === "next" ? idx + 1 : idx - 1;
      if (nextIdx < 0 || nextIdx >= SWIPE_TAB_ORDER.length) return;
      handleFilterChange(SWIPE_TAB_ORDER[nextIdx]!);
    },
    [filterKey, handleFilterChange]
  );

  /**
   * Horizontal tab switch only — do NOT translate the list while dragging.
   * Translating the ScrollView/FlatList made the whole board feel like one slide
   * and fought native vertical scrolling (Zomato keeps chrome fixed + free list scroll).
   * activeOffsetX / failOffsetY keep vertical flings on the list.
   */
  const tabSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!isHistory)
        .activeOffsetX([-24, 24])
        .failOffsetY([-12, 12])
        .cancelsTouchesInView(false)
        .onTouchesDown((_e, state) => {
          "worklet";
          if (horizontalGestureClaimed.value) {
            state.fail();
          }
        })
        .onEnd((e) => {
          "worklet";
          if (horizontalGestureClaimed.value) return;
          const commitNext =
            e.translationX <= -SWIPE_THRESHOLD || e.velocityX <= -SWIPE_VELOCITY;
          const commitPrev =
            e.translationX >= SWIPE_THRESHOLD || e.velocityX >= SWIPE_VELOCITY;
          if (commitNext || commitPrev) {
            runOnJS(shiftTabBySwipe)(commitNext ? "next" : "previous");
          }
        }),
    [isHistory, shiftTabBySwipe]
  );

  const liveBoardOrders = useMemo(
    () => orders.filter((o) => isVisibleOnLiveOrdersBoard(o, nowMs)),
    [orders, nowMs]
  );

  const hasActiveOrders = useMemo(
    () => liveBoardOrders.some((o) => isActiveMerchantOrderStage(o.status)),
    [liveBoardOrders]
  );

  const loadHistoryOrders = useCallback(async () => {
    if (!isHistory) return;
    // Partner payloads sometimes send store id as a string ("94"); Number.isFinite("94") is false.
    const storeId = Number(selectedStore?.id);
    if (!token || !Number.isFinite(storeId) || storeId < 1) {
      setHistoryOrders([]);
      setHistoryError(null);
      setHistoryLoading(false);
      return;
    }
    const gen = ++historyFetchGen.current;
    setHistoryLoading(true);
    setHistoryError(null);
    const fromIso = new Date(dateRange.startMs).toISOString();
    const toIso = new Date(dateRange.endMs).toISOString();
    try {
      if (__DEV__) {
        if (__DEV__) console.log(`[orders] history fetch store=${storeId} from=${fromIso} to=${toIso}`);
      }
      const list = await fetchFoodOrders(storeId, token, {
        limit: 200,
        from: fromIso,
        to: toIso,
      });
      if (gen !== historyFetchGen.current) return;
      const mapped = list
        .filter((row) => row != null && (row.orders_core_id != null || row.orders_food_id != null))
        .map((row) =>
          mapApiOrder(row, {
            storeId,
            storeName: selectedStore?.store_name ?? null,
            storeLocality: selectedStore?.city ?? null,
          })
        );
      if (__DEV__) {
        if (__DEV__) console.log(`[orders] history ok count=${mapped.length}`);
      }
      setHistoryOrders(mapped);
    } catch (e) {
      if (gen !== historyFetchGen.current) return;
      setHistoryOrders([]);
      setHistoryError(e instanceof Error ? e.message : "Failed to load order history");
      if (__DEV__) {
        console.warn("[orders] history fetch failed", e);
      }
    } finally {
      if (gen === historyFetchGen.current) setHistoryLoading(false);
    }
  }, [
    isHistory,
    token,
    selectedStore?.id,
    selectedStore?.store_name,
    selectedStore?.city,
    dateRange.startMs,
    dateRange.endMs,
  ]);

  useEffect(() => {
    if (!isHistory) return;
    void loadHistoryOrders();
  }, [isHistory, loadHistoryOrders]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    if (isHistory) {
      await loadHistoryOrders();
    } else {
      await refetch({ force: true });
    }
    setRefreshing(false);
  }, [isHistory, loadHistoryOrders, refetch]);

  const sourceOrders = isHistory ? historyOrders : orders;
  const listLoading = isHistory ? historyLoading : loading;
  const listError = isHistory ? historyError : error;

  const filteredOrders = useMemo(() => {
    const list = sourceOrders.filter((o) => {
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        o.orderNumber.toLowerCase().includes(q) ||
        (o.formattedOrderId ?? "").toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q);

      if (isHistory) {
        if (!isHistoryTerminalOrder(o)) return false;
        // Server already scoped history by created_at for dateRange — do not
        // re-filter on cancelledAt or rows disappear after a successful fetch.
        if (!orderMatchesSheetFilters(o, sheetFilters)) return false;
        return matchesSearch;
      }

      const matchesSheet = orderMatchesSheetFilters(o, sheetFilters);
      const matchesTime = isVisibleOnLiveOrdersBoard(o, nowMs);

      if (filterKey === "scheduled") {
        return matchesSearch && matchesSheet && isOpenScheduledOrder(o);
      }

      if (filterKey === "rto") {
        return (
          matchesSearch &&
          matchesSheet &&
          matchesTime &&
          o.status === "rto"
        );
      }

      if (filterKey === "completed") {
        return (
          matchesSearch &&
          matchesSheet &&
          matchesTime &&
          isTerminalCompletedStatus(o.status)
        );
      }

      if (isOpenScheduledOrder(o)) return false;

      const matchesStatus = o.status === filterKey;
      return matchesSearch && matchesStatus && matchesSheet && matchesTime;
    });

    if (isHistory) {
      return [...list].sort(
        (a, b) =>
          new Date(historyOrderTimeIso(b)).getTime() -
          new Date(historyOrderTimeIso(a)).getTime()
      );
    }
    return list;
  }, [sourceOrders, search, filterKey, sheetFilters, isHistory, dateRange, nowMs]);

  const liveCounts = useMemo(() => {
    const base: Partial<Record<LiveFilterKey, number>> = {
      preparing: 0,
      ready: 0,
      picked_up: 0,
      completed: 0,
      rto: 0,
      scheduled: 0,
    };
    for (const o of liveBoardOrders) {
      if (isOpenScheduledOrder(o)) {
        base.scheduled! += 1;
        continue;
      }
      if (o.status === "rto") {
        base.rto! += 1;
      } else if (isTerminalCompletedStatus(o.status)) {
        base.completed! += 1;
      } else if (o.status === "preparing" || o.status === "ready" || o.status === "picked_up") {
        base[o.status]! += 1;
      }
    }
    return base;
  }, [liveBoardOrders]);

  const handleAccept = useCallback(
    (order: OrderRecord) => {
      if (order.status === "created") {
        void transitionOrder(order.id, "preparing").catch(() => {
          /* error surfaced via OrdersContext */
        });
      }
    },
    [transitionOrder]
  );

  const handleReject = useCallback((order: OrderRecord) => {
    if (order.status === "created") {
      setRejectTarget(order);
    }
  }, []);

  const confirmReject = useCallback(
    async (reason: MerchantCancellationReason) => {
      if (!rejectTarget) return;
      const orderSnap = rejectTarget;
      setRejectTarget(null);
      void transitionOrder(orderSnap.id, "rejected", { rejectedReason: reason }).catch(
        () => {}
      );
      if (rejectReasonNeedsFollowUp(reason)) {
        beginFollowUp(reason, orderSnap.lineItems, async () => {});
      }
    },
    [rejectTarget, transitionOrder, beginFollowUp]
  );

  const handleAdvance = useCallback(
    (order: OrderRecord) => {
      const pipeline = (order.pipelineStatus ?? "").toUpperCase();
      if (
        order.status === "preparing" ||
        pipeline === "ACCEPTED" ||
        pipeline === "PREPARING"
      ) {
        void transitionOrder(order.id, "ready").catch(() => {});
        return;
      }
      if (order.status === "ready" || pipeline === "READY_FOR_PICKUP") {
        void transitionOrder(order.id, "picked_up").catch(() => {});
        return;
      }
      if (
        (order.status === "picked_up" || pipeline === "OUT_FOR_DELIVERY") &&
        canMerchantMarkDelivered(order)
      ) {
        void transitionOrder(order.id, "delivered").catch(() => {});
      }
    },
    [transitionOrder]
  );

  const handleViewDetail = useCallback(
    (order: OrderRecord) => {
      const id = String(order.id ?? "").trim();
      if (!id || id.startsWith("core-")) {
        Alert.alert(
          "Order details unavailable",
          "This order cannot be opened in the app yet."
        );
        return;
      }
      openOrderDetailOnce(router, id, { fromPath: pathname, currentPath: pathname, setReturnRoute });
    },
    [router, pathname, setReturnRoute]
  );

  const handleOpenReview = useCallback(
    (order: OrderRecord) => {
      if (order.status !== "delivered" || !order.storeRating) return;
      const id = String(order.id ?? "").trim();
      if (!id || id.startsWith("core-")) return;
      const returnTo =
        filterKey === "completed" ? "/(tabs)/orders?tab=completed" : pathname;
      navPush(`/order-review/${id}`, returnTo);
    },
    [filterKey, navPush, pathname]
  );

  const handleNeedMoreTime = useCallback((order: OrderRecord) => {
    setPrepDelayOrder(order);
  }, []);

  const confirmPrepDelay = useCallback(
    async (minutes: number) => {
      if (!prepDelayOrder) return;
      setPrepDelayLoading(true);
      try {
        await extendPrepDelay(prepDelayOrder.id, minutes);
        setPrepDelayOrder(null);
      } catch {
        /* error surfaced via OrdersContext */
      } finally {
        setPrepDelayLoading(false);
      }
    },
    [prepDelayOrder, extendPrepDelay]
  );

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 35,
    minimumViewTime: 250,
  }).current;

  const onViewableItemsChanged = useRef(
    ({
      viewableItems,
    }: {
      viewableItems: Array<{ item: OrderRecord | LiveListRow }>;
    }) => {
      const ids: number[] = [];
      for (const row of viewableItems) {
        const raw = row.item as LiveListRow | OrderRecord;
        const orderId =
          raw && typeof raw === "object" && "kind" in raw && raw.kind === "order"
            ? raw.order.id
            : raw && typeof raw === "object" && "status" in raw
              ? (raw as OrderRecord).id
              : null;
        const n = parseInt(String(orderId ?? ""), 10);
        if (Number.isFinite(n) && n > 0) ids.push(n);
      }
      setVisibleRiderTrackingOrderIds(ids);
    }
  ).current;

  useFocusEffect(
    useCallback(() => {
      return () => clearVisibleRiderTrackingOrderIds();
    }, [])
  );

  const renderOrder = ({ item }: { item: OrderRecord }) => {
    const orderStoreName =
      item.merchantStoreName?.trim() ||
      (item.merchantStoreId != null
        ? managedStores.find((s) => s.id === item.merchantStoreId)?.store_name
        : null) ||
      selectedStore?.store_name;
    if (isHistory || filterKey === "completed" || filterKey === "rto") {
      if (isOrderWithinLast24Hours(item)) {
        return (
          <RecentCompletedOrderCard
            order={item}
            rejectedReason={item.rejectedReason}
            storeName={orderStoreName}
            onPress={() => handleViewDetail(item)}
            onReviewPress={() => handleOpenReview(item)}
          />
        );
      }
      return (
        <TerminalOrderCard
          order={item}
          rejectedReason={item.rejectedReason}
          storeName={orderStoreName}
          onPress={() => handleViewDetail(item)}
          onReviewPress={() => handleOpenReview(item)}
        />
      );
    }
    return (
      <LiveOrderCard
        order={item}
        nowMs={nowMs}
        acceptanceWindowMinutes={acceptanceWindowMinutes}
        storeName={orderStoreName}
        onAccept={() => handleAccept(item)}
        onReject={() => handleReject(item)}
        onAdvance={() => handleAdvance(item)}
        onMarkReady={() => {
          void (async () => {
            try {
              const ok = await transitionOrder(item.id, "ready");
              if (!ok) {
                Alert.alert("Couldn't mark ready", "Please slide to mark ready again.");
              }
            } catch (e) {
              const msg = e instanceof Error ? e.message : "";
              if (/timed out/i.test(msg) || /network request failed/i.test(msg)) {
                return;
              }
              Alert.alert(
                "Couldn't mark ready",
                msg || "Please try again."
              );
            }
          })();
        }}
        onNeedMoreTime={() => handleNeedMoreTime(item)}
        onViewDetail={() => handleViewDetail(item)}
        onReviewPress={() => handleOpenReview(item)}
      />
    );
  };

  const activeFilterCount = countActiveFilters(sheetFilters);

  /** Past-orders CTA only on Completed + RTO — never on live active stages. */
  const showPastOrdersBanner =
    !isHistory && (filterKey === "completed" || filterKey === "rto");

  /** History keeps search + date range in the list header. Live ads are a data row. */
  const listHeader = isHistory ? (
    <>
      <SearchBar
        onDebouncedChange={setSearch}
        filterCount={activeFilterCount}
        onFilterPress={() => setFilterSheetOpen(true)}
        showFilter
      />
      <OrderDateRangeBar range={dateRange} onPress={() => setDateSheetOpen(true)} />
    </>
  ) : null;

  const stageEmptyBody = useMemo(() => {
    if (listLoading && sourceOrders.length === 0) {
      return (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color={GatiMitraMerchant.primary} />
          <Text style={styles.loadingText}>Loading orders…</Text>
        </View>
      );
    }
    const emptyStage =
      filterKey !== "all" ? liveFilterToEmptyStage(filterKey as LiveFilterKey) : null;
    if (emptyStage && !search.trim()) {
      const stageMessage =
        filterKey === "completed"
          ? "No completed orders in the last 24 hours"
          : filterKey === "rto"
            ? "No RTO orders in the last 24 hours"
            : filterKey === "scheduled"
              ? "No scheduled orders right now"
              : undefined;
      return <OrdersStageEmptyState stage={emptyStage} message={stageMessage} />;
    }
    return (
      <View style={styles.emptyWrap}>
        <Ionicons
          name="receipt-outline"
          size={40}
          color={GatiMitraMerchant.textTertiary}
        />
        <Text style={styles.emptyText}>
          {search.trim()
            ? "No orders match your search"
            : `No orders in ${String(filterKey).replace("_", " ")}`}
        </Text>
      </View>
    );
  }, [filterKey, listLoading, search, sourceOrders.length]);

  /** Search fixed above; past banner + tabs sticky; ads scroll under past/search. */
  const liveFixedChrome = !isHistory ? (
    <View style={styles.fixedChrome}>
      <SearchBar
        onDebouncedChange={setSearch}
        filterCount={activeFilterCount}
        onFilterPress={() => setFilterSheetOpen(true)}
        showFilter
      />
      <StoreClosedActiveOrdersNotice visible={!isOnline && hasActiveOrders} />
    </View>
  ) : null;

  const liveListRows: LiveListRow[] = useMemo(() => {
    const rows: LiveListRow[] = [];
    if (showPastOrdersBanner) {
      rows.push({ kind: "past", id: "__past" });
    }
    rows.push({ kind: "ads", id: "__ads" }, { kind: "tabs", id: "__tabs" });
    if (filteredOrders.length === 0) {
      rows.push({ kind: "empty", id: "__empty" });
    } else {
      for (const order of filteredOrders) {
        rows.push({ kind: "order", id: order.id, order });
      }
    }
    return rows;
  }, [filteredOrders, showPastOrdersBanner]);

  /** Sticky: past banner (when shown) + status CTAs. Ads stay between them and scroll away. */
  const liveStickyHeaderIndices = useMemo(() => {
    if (showPastOrdersBanner) {
      // past=0, ads=1, tabs=2
      return [0, 2];
    }
    // ads=0, tabs=1
    return [1];
  }, [showPastOrdersBanner]);

  const renderLiveRow = useCallback(
    ({ item }: { item: LiveListRow }) => {
      if (item.kind === "past") {
        return (
          <View style={styles.stickyPastRow}>
            <PastOrdersBanner onPress={() => navPush("/order-history")} />
          </View>
        );
      }
      if (item.kind === "ads") {
        return (
          <View style={styles.liveAdsHeader}>
            <HomeAdsStrip placement="orders" />
          </View>
        );
      }
      if (item.kind === "tabs") {
        return (
          <View style={styles.stickyTabsRow}>
            <StatusTabs
              activeKey={filterKey as LiveFilterKey}
              counts={liveCounts}
              onChange={handleFilterChange}
            />
          </View>
        );
      }
      if (item.kind === "empty") {
        return <View style={styles.liveEmptyRow}>{stageEmptyBody}</View>;
      }
      return renderOrder({ item: item.order });
    },
    [filterKey, liveCounts, handleFilterChange, stageEmptyBody, navPush]
  );

  if (listError && !listLoading && sourceOrders.length === 0) {
    return (
      <View style={[styles.container, styles.centered]}>
        <Ionicons
          name="cloud-offline-outline"
          size={48}
          color={GatiMitraMerchant.textTertiary}
        />
        <Text style={styles.errorText}>{listError}</Text>
        <Pressable
          onPress={() => {
            if (isHistory) void loadHistoryOrders();
            else void refetch();
          }}
          style={({ pressed }) => [
            styles.retryBtn,
            pressed && styles.pressed,
            GatiMitraMerchant.cursorPointer,
          ]}
        >
          <Text style={styles.retryBtnText}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  const historyListEmpty =
    listLoading && sourceOrders.length === 0 ? (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color={GatiMitraMerchant.primary} />
        <Text style={styles.loadingText}>Loading orders…</Text>
      </View>
    ) : (
      <View style={styles.emptyWrap}>
        <Ionicons name="receipt-outline" size={40} color={GatiMitraMerchant.textTertiary} />
        <Text style={styles.emptyText}>
          {search.trim()
            ? "No orders match your search"
            : activeFilterCount > 0
              ? "No orders match your filters in this date range"
              : "No completed, rejected, or RTO orders in this date range"}
        </Text>
      </View>
    );

  return (
    <View style={styles.container}>
      <OrdersFilterSheet
        visible={filterSheetOpen}
        value={sheetFilters}
        onClose={() => setFilterSheetOpen(false)}
        onApply={setSheetFilters}
      />
      {isHistory ? (
        <OrderDateRangeSheet
          visible={dateSheetOpen}
          value={dateRange}
          onClose={() => setDateSheetOpen(false)}
          onApply={setDateRange}
        />
      ) : null}
      <RejectOrderSheet
        visible={rejectTarget != null}
        formattedOrderId={rejectTarget?.formattedOrderId}
        fallbackOrderId={
          rejectTarget
            ? Number(rejectTarget.id) || rejectTarget.ordersCoreId
            : 0
        }
        loading={false}
        onClose={() => setRejectTarget(null)}
        onConfirm={confirmReject}
      />
      <RejectFollowUpHost
        followUp={followUp}
        onDismiss={dismissFollowUp}
        setFollowUp={setFollowUp}
      />
      <MerchantPrepDelaySheet
        visible={prepDelayOrder != null}
        loading={prepDelayLoading}
        onClose={() => !prepDelayLoading && setPrepDelayOrder(null)}
        onSelectMinutes={(mins) => void confirmPrepDelay(mins)}
      />
      {liveFixedChrome}
      <GestureDetector gesture={tabSwipeGesture}>
        <View style={styles.listSwipeArea}>
          <FlatList
            ref={liveListRef}
            data={isHistory ? filteredOrders : liveListRows}
            keyExtractor={(item) =>
              isHistory ? (item as OrderRecord).id : (item as LiveListRow).id
            }
            renderItem={
              isHistory
                ? ({ item }) => renderOrder({ item: item as OrderRecord })
                : ({ item }) => renderLiveRow({ item: item as LiveListRow })
            }
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={listHeader}
            stickyHeaderIndices={
              isHistory ? undefined : liveStickyHeaderIndices
            }
            contentContainerStyle={[
              styles.listContent,
              !isHistory && styles.listContentUnderChrome,
              filteredOrders.length === 0 && styles.listContentStageEmpty,
              { paddingBottom: scrollBottomPadding },
            ]}
            ItemSeparatorComponent={({ leadingItem }) => {
              if (
                !isHistory &&
                leadingItem &&
                typeof leadingItem === "object" &&
                "kind" in leadingItem
              ) {
                const kind = (leadingItem as LiveListRow).kind;
                if (
                  kind === "past" ||
                  kind === "ads" ||
                  kind === "tabs" ||
                  kind === "empty"
                ) {
                  return null;
                }
              }
              return <View style={styles.separator} />;
            }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                colors={[GatiMitraMerchant.primary]}
                tintColor={GatiMitraMerchant.primary}
              />
            }
            ListEmptyComponent={isHistory ? historyListEmpty : null}
            showsVerticalScrollIndicator={false}
            initialNumToRender={10}
            windowSize={7}
            maxToRenderPerBatch={8}
            updateCellsBatchingPeriod={50}
            // Sticky headers jump on Android when clipped.
            removeClippedSubviews={false}
            extraData={
              isHistory
                ? undefined
                : `${filterKey}:${liveCounts.preparing}:${liveCounts.ready}:${liveCounts.picked_up}:${liveCounts.completed}:${liveCounts.rto}`
            }
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
          />
        </View>
      </GestureDetector>
    </View>
  );
}

export default function OrdersTabScreen() {
  return <OrdersListScreen mode="live" />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: GatiMitraMerchant.surfaceWarm,
  },
  fixedChrome: {
    paddingHorizontal: H_PADDING,
    paddingTop: 12,
    paddingBottom: 4,
    backgroundColor: GatiMitraMerchant.surfaceWarm,
    /** Ads tuck visually under search; keep chrome above the list (no shadow). */
    zIndex: 20,
  },
  /** Sticky past-orders CTA — ads tuck under this on Completed/RTO. */
  stickyPastRow: {
    backgroundColor: GatiMitraMerchant.surfaceWarm,
    marginHorizontal: -H_PADDING,
    paddingHorizontal: H_PADDING,
    paddingBottom: 2,
    zIndex: 12,
  },
  /** Ads row — scrolls away under past banner / search; never sticky. */
  liveAdsHeader: {
    marginBottom: 6,
    gap: 4,
    zIndex: 0,
  },
  /** Sticky status CTAs: shift up as ads leave (flat, no shadow). */
  stickyTabsRow: {
    backgroundColor: GatiMitraMerchant.surfaceWarm,
    paddingBottom: 6,
    paddingTop: 4,
    marginHorizontal: -H_PADDING,
    paddingHorizontal: H_PADDING,
    zIndex: 10,
  },
  liveEmptyRow: {
    flexGrow: 1,
    minHeight: 280,
  },
  listSwipeArea: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: H_PADDING,
    paddingTop: 12,
  },
  listContentUnderChrome: {
    paddingTop: 8,
  },
  listContentStageEmpty: {
    flexGrow: 1,
  },
  separator: {
    height: 14,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  loadingWrap: {
    paddingVertical: 48,
    alignItems: "center",
    gap: 10,
  },
  loadingText: {
    fontSize: 14,
    color: GatiMitraMerchant.textSecondary,
  },
  errorText: {
    marginTop: 12,
    fontSize: 15,
    color: GatiMitraMerchant.textSecondary,
    textAlign: "center",
  },
  retryBtn: {
    marginTop: 16,
    paddingVertical: 10,
    paddingHorizontal: 24,
    borderRadius: 12,
    backgroundColor: GatiMitraMerchant.primary,
  },
  retryBtnText: {
    fontSize: 15,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  pressed: {
    opacity: 0.8,
  },
  historySearchWrap: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: SEARCH_BG,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === "ios" ? 12 : 10,
    gap: 10,
    marginBottom: 10,
  },
  historySearchInput: {
    flex: 1,
    fontSize: 15,
    color: GatiMitraMerchant.textPrimary,
    paddingVertical: 0,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : {}),
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },
  searchWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: SEARCH_BG,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#BFDBFE",
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === "ios" ? 12 : 10,
    gap: 10,
    minWidth: 0,
  },
  filterBtn: {
    width: 40,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  filterBtnActive: {
    borderColor: GatiMitraMerchant.primary,
    backgroundColor: "#ECFDF5",
    borderRadius: 12,
  },
  filterBadge: {
    position: "absolute",
    top: 6,
    right: 6,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: GatiMitraMerchant.primary,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  filterBadgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#FFFFFF",
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: GatiMitraMerchant.textPrimary,
    paddingVertical: 0,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : {}),
  },
  tabsOuter: {
    marginBottom: 10,
  },
  tabsRow: {
    paddingHorizontal: 0,
    paddingBottom: 4,
    gap: 8,
    alignItems: "center",
  },
  tabPill: {
    minHeight: 33.5,
    paddingHorizontal: 12,
    paddingVertical: 6.5,
    borderRadius: 10,
    // Kept on every pill (transparent when idle) so selecting one does not
    // resize it and push the label off-centre.
    borderWidth: 1,
    borderColor: "transparent",
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  tabPillActive: {
    borderWidth: 1,
    borderColor: GatiMitraMerchant.navy,
    backgroundColor: GatiMitraMerchant.navy,
    borderRadius: 10,
  },
  tabPillScheduled: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  tabItemPressed: {
    opacity: 0.7,
  },
  tabLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: TAB_TEXT_COLOR,
    lineHeight: 18,
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  tabLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  tabCount: {
    fontSize: 13,
    fontWeight: "700",
    color: TAB_TEXT_COLOR,
    lineHeight: 18,
    includeFontPadding: false,
    textAlignVertical: "center",
  },
  tabLabelActivePill: {
    color: "#FFFFFF",
  },
  emptyWrap: {
    paddingTop: 120,
    paddingBottom: 48,
    alignItems: "center",
    gap: 12,
  },
  emptyText: {
    fontSize: 14,
    color: GatiMitraMerchant.textTertiary,
    textAlign: "center",
  },
  card: {
    backgroundColor: GatiMitraMerchant.cardBg,
    borderRadius: CARD_RADIUS,
    padding: 16,
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
    ...GatiMitraMerchant.shadowSm,
  },
  cardHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 10,
  },
  cardHeaderLeft: {
    flexShrink: 1,
    paddingRight: 8,
  },
  cardHeaderRight: {
    alignItems: "flex-end",
    gap: 6,
  },
  orderIdText: {
    fontSize: 16,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
  },
  dotSeparator: {
    color: GatiMitraMerchant.textTertiary,
    fontWeight: "400",
  },
  customerNameRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  customerName: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: STATUS_GREEN,
    minWidth: 0,
  },
  timeSince: {
    fontSize: 12,
    color: GatiMitraMerchant.textTertiary,
    marginTop: 2,
  },
  deliveryBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  deliveryBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  moreBtn: {
    marginTop: 4,
  },
  itemsSection: {
    marginBottom: 8,
  },
  itemRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
    gap: 8,
  },
  itemText: {
    flex: 1,
    fontSize: 14,
    color: GatiMitraMerchant.textPrimary,
    marginRight: 8,
  },
  itemPrice: {
    fontSize: 14,
    color: GatiMitraMerchant.textPrimary,
    fontWeight: "500",
  },
  moreItemsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 4,
    gap: 8,
  },
  moreItemsText: {
    fontSize: 12,
    fontWeight: "600",
    color: GatiMitraMerchant.textSecondary,
  },
  moreItemsTotal: {
    fontSize: 13,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
  },
  totalRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 8,
  },
  totalLabel: {
    fontSize: 14,
    color: GatiMitraMerchant.textSecondary,
  },
  totalAmount: {
    fontSize: 14,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
  },
  totalChevron: {
    marginLeft: 4,
  },
  otpRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
    marginTop: 4,
  },
  otpLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: GatiMitraMerchant.textSecondary,
    marginRight: 8,
  },
  otpBoxes: {
    flexDirection: "row",
    gap: 4,
  },
  otpBox: {
    width: 24,
    height: 28,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: GatiMitraMerchant.surfaceSubtle,
  },
  otpDigit: {
    fontSize: 14,
    fontWeight: "700",
    color: GatiMitraMerchant.textPrimary,
  },
  createdActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 10,
    gap: 8,
  },
  createdAcceptWrap: {
    flex: 0.7,
  },
  rejectBtn: {
    flex: 0.3,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: STATUS_RED,
    alignItems: "center",
    justifyContent: "center",
  },
  rejectBtnText: {
    fontSize: 13,
    fontWeight: "600",
    color: STATUS_RED,
  },
  sliderOnlyRow: {
    marginTop: 10,
  },
  sliderTrack: {
    height: 44,
    borderRadius: 999,
    justifyContent: "center",
    paddingHorizontal: 8,
    overflow: "hidden",
  },
  sliderTrackDisabled: {
    backgroundColor: SLIDER_DISABLED_BG,
  },
  sliderLabel: {
    position: "absolute",
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "700",
    color: SLIDER_LABEL_TEXT,
    textShadowColor: "rgba(0,0,0,0.25)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 1,
  },
  sliderLabelDisabled: {
    opacity: 0.8,
  },
  sliderKnob: {
    width: 40,
    height: 32,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
});

