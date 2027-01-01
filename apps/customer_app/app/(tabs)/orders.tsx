/**
 * My Orders — Active (live tracking) + History tabs.
 */

import { useMemo, useState, useCallback, useRef, useEffect, type ReactNode } from "react";
import { AppText } from "@/components/AppText";

import {
  View,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Share,
  Alert,
  Animated,
  useWindowDimensions,
} from "react-native";
import { Image } from "expo-image";
import { Gesture, GestureDetector, ScrollView as GHScrollView } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";
import { useAppSafeAreaInsets } from "@/hooks/useAppSafeAreaInsets";
import { useFocusEffect, useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { orderService } from "@/services/order.service";
import type { OrderDetail, OrderSummary } from "@/services/order.service";
import { BrandingFooter } from "@/components/BrandingFooter";
import { DietIndicator } from "@/components/store/DietIndicator";
import { RideHistoryRow } from "@/components/ride/RideHistoryRow";
import { RideActiveHistoryRow } from "@/components/ride/RideActiveHistoryRow";
import { isPersonRideOrderSummary } from "@/lib/person-ride-orders";
import { getRideDropTitle } from "@/lib/ride-order-display";
import { isParcelOrder } from "@/lib/customer-order-status-display";
import { resolveParcelTrackingNavigation } from "@/lib/parcel-orders";
import { checkReorderStoreEligibility } from "@/hooks/useReorderStoreEligibility";
import { resolveCheckoutDeliveryAddress } from "@/lib/deliveryDropResolution";
import { useLocationStore } from "@/store/locationStore";
import { useOrderStore } from "@/store/orderStore";
import { useAddresses, useActiveLocation } from "@/hooks/useAddresses";
import { useScreenChromeStore } from "@/store/screenChromeStore";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { GatiMitraColors } from "@/constants/gatimitra";
import { STATUS_BAR_TO_HEADER_GAP, resolveCustomerBottomNavHeight } from "@/constants/layout";
import {
  tryPopulateCartFromOrder,
  orderItemsMissingMenuIds,
  resolveOrderItemDiet,
  formatReorderSkippedMessage,
} from "@/lib/reorderFromOrder";
import { ReorderUnavailableBottomSheet } from "@/components/orders/ReorderUnavailableBottomSheet";
import {
  getMyOrdersCachedAt,
  readSyncMyOrders,
  seedMyOrdersQueryIfCached,
  writeCachedMyOrders,
} from "@/lib/myOrdersCache";
import { catchUpActiveCustomerOrders } from "@/lib/catchUpActiveCustomerOrders";
import { mergeIncomingMyOrdersList } from "@/lib/apply-customer-order-status";
import {
  findOrderInListCache,
  mergeIncomingOrderDetail,
  orderSummaryToDetail,
  seedOrderDetailCache,
} from "@/lib/orderDetailCache";
import {
  getActiveOrderBadge,
  getCustomerOrderCancellationDisplayLabel,
  getHistoryOrderStatusLabel,
  isActiveOrderStatus,
  isCustomerOrderRefundCompleted,
  isTerminalOrderStatus,
  normalizeCustomerOrderStatus,
} from "@/lib/customer-order-status-display";
import { resolveOrderCustomerPaidAmount } from "@/lib/orderBillBreakdown";
import { textIncludes } from "@/lib/safe-text";
import { navigatePrimaryTab } from "@/lib/navigatePrimaryTab";
import { useTabScreenDebug } from "@/lib/tabNavDebug";
import { HomeAdsStrip } from "@/components/HomeAdsStrip";
import { IMAGE_SLOT_PT, displayImageUri } from "@/lib/imageSizing";

const GREEN = GatiMitraColors.primaryMint;
const ERROR = GatiMitraColors.errorRed;
const TITLE_DARK = "#1C1C1C";
const TEXT_GRAY = "#828282";
const CARD_BG = "#FFFFFF";
const BORDER = "#EBEBEB";
const PAGE_BG = "#F5F5F5";
const PAD = 16;

type OrdersTab = "active" | "history";

/** Cashin + GatiCash for list cards (grand_total alone is ₹0 when fully wallet-paid). */
function orderListPriceDisplay(order: OrderSummary): {
  amount: number | null;
  fullyGatiCash: boolean;
} {
  const paid = resolveOrderCustomerPaidAmount(order);
  const gati = Number(order.gatiCashUsed);
  const gatiAmt = Number.isFinite(gati) && gati > 0.005 ? gati : 0;
  const cashin = Number(order.totalAmount);
  const fully =
    order.fullyGatiCashUsed === true ||
    (gatiAmt > 0.005 && (!Number.isFinite(cashin) || cashin <= 0.005));
  if (paid > 0.005) {
    return { amount: paid, fullyGatiCash: fully };
  }
  if (order.totalAmount != null && Number.isFinite(order.totalAmount)) {
    return { amount: Math.max(0, order.totalAmount), fullyGatiCash: fully };
  }
  return { amount: null, fullyGatiCash: fully };
}

function orderMatchesSearch(order: OrderSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (isPersonRideOrderSummary(order)) {
    return (
      textIncludes(getRideDropTitle(order), q) ||
      textIncludes(order.merchantAddress, q) ||
      textIncludes(order.deliveryAddress, q)
    );
  }
  if (isParcelOrderSummary(order)) {
    const parties = parcelCardParties(order);
    return (
      textIncludes("courier", q) ||
      textIncludes(parties.senderName, q) ||
      textIncludes(parties.receiverName, q) ||
      textIncludes(parties.senderAddress, q) ||
      textIncludes(parties.receiverAddress, q) ||
      textIncludes(order.merchantAddress, q) ||
      textIncludes(order.deliveryAddress, q) ||
      textIncludes(order.formattedOrderId, q) ||
      textIncludes(order.orderId, q)
    );
  }
  return (
    textIncludes(order.merchantName, q) ||
    textIncludes(order.merchantPublicName, q) ||
    !!order.items?.some((i) => textIncludes(i.name, q))
  );
}

function formatOrderDate(iso: string) {
  try {
    const d = new Date(iso);
    const day = d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
    const time = d
      .toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true })
      .replace(/\s/g, " ");
    return `${day}, ${time}`;
  } catch {
    return iso;
  }
}

function displayOrderId(order: OrderSummary): string {
  const id = order.formattedOrderId?.trim() || order.orderId;
  return id.startsWith("#") ? id : `#${id}`;
}

function toDietType(itemVeg: string | null | undefined): "veg" | "nonveg" | "egg" | null {
  return resolveOrderItemDiet(itemVeg);
}

function getCompactAddressLine(address: string | null | undefined) {
  const raw = (address ?? "").trim();
  if (!raw) return "";
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) return `${parts[parts.length - 2]}, ${parts[parts.length - 1]}`;
  return raw;
}

function isParcelOrderSummary(order: OrderSummary): boolean {
  return isParcelOrder(order);
}

function parcelCardParties(order: OrderSummary): {
  senderName: string;
  senderAddress: string;
  receiverName: string;
  receiverAddress: string;
} {
  const meta = (order.checkoutMetadata ?? {}) as Record<string, unknown>;
  const senderName =
    (typeof meta.senderName === "string" && meta.senderName.trim()) || "Sender";
  const senderAddress =
    (typeof meta.pickupFullAddress === "string" && meta.pickupFullAddress.trim()) ||
    (typeof meta.pickupLabel === "string" && meta.pickupLabel.trim()) ||
    order.merchantAddress?.trim() ||
    "Pickup";
  const receiverName =
    (typeof meta.receiverName === "string" && meta.receiverName.trim()) || "Receiver";
  const receiverAddress =
    (typeof meta.dropFullAddress === "string" && meta.dropFullAddress.trim()) ||
    (typeof meta.dropLabel === "string" && meta.dropLabel.trim()) ||
    order.deliveryAddress?.trim() ||
    "Drop";
  return { senderName, senderAddress, receiverName, receiverAddress };
}

function DashedDivider() {
  return <View style={styles.dashedDivider} />;
}

function ActiveOrderCard({
  order,
  onTrack,
  onViewMenu,
}: {
  order: OrderSummary;
  onTrack: () => void;
  onViewMenu: () => void;
}) {
  const badge = getActiveOrderBadge(order.status);
  const isParcel = isParcelOrderSummary(order);
  const restaurantName = isParcel
    ? "Courier"
    : order.merchantPublicName ?? order.merchantName ?? "";
  const merchantArea = getCompactAddressLine(order.merchantAddress);
  const bannerUri = isParcel ? null : toAbsoluteImageUrl(order.merchantBannerUrl);
  const items = order.items ?? [];
  const primaryItems = items.slice(0, 2);
  const moreCount = Math.max(0, items.length - 2);
  const price = orderListPriceDisplay(order);
  const parties = isParcel ? parcelCardParties(order) : null;

  return (
    <View style={styles.orderCard}>
      <View style={styles.orderCardHeader}>
        <View style={styles.orderThumb}>
          {bannerUri ? (
            <Image source={{ uri: displayImageUri(bannerUri, IMAGE_SLOT_PT.thumb) }} style={styles.orderThumbImage} contentFit="cover" />
          ) : (
            <View style={styles.orderThumbFallback}>
              {isParcel ? (
                <MaterialCommunityIcons name="package-variant-closed" size={22} color="#B0B0B0" />
              ) : (
                <Ionicons name="restaurant-outline" size={22} color="#B0B0B0" />
              )}
            </View>
          )}
        </View>

        <View style={styles.orderCardHeadRight}>
          {!!restaurantName && (
            <AppText style={styles.orderRestaurantName} numberOfLines={1}>
              {restaurantName}
            </AppText>
          )}
          {!!merchantArea && !isParcel && (
            <AppText style={styles.orderLocation} numberOfLines={1}>
              {merchantArea}
            </AppText>
          )}
          <TouchableOpacity onPress={onViewMenu} style={styles.viewMenuBtn} activeOpacity={0.8}>
            <AppText style={styles.viewMenuText}>{isParcel ? "View Info" : "View menu"}</AppText>
            <Ionicons name="chevron-forward" size={12} color={GREEN} />
          </TouchableOpacity>
        </View>

        <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
          <AppText style={[styles.statusBadgeText, { color: badge.color }]}>{badge.label}</AppText>
        </View>
      </View>

      {isParcel && parties ? (
        <>
          <DashedDivider />
          <TouchableOpacity
            style={styles.orderItemsBlock}
            onPress={onTrack}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Track parcel"
          >
            <AppText style={styles.parcelPartyLine} numberOfLines={2}>
              <AppText style={styles.parcelPartyLabel}>Sender · </AppText>
              {parties.senderName}
              {parties.senderAddress ? ` · ${getCompactAddressLine(parties.senderAddress) || parties.senderAddress}` : ""}
            </AppText>
            <AppText style={[styles.parcelPartyLine, { marginTop: 6 }]} numberOfLines={2}>
              <AppText style={styles.parcelPartyLabel}>Receiver · </AppText>
              {parties.receiverName}
              {parties.receiverAddress
                ? ` · ${getCompactAddressLine(parties.receiverAddress) || parties.receiverAddress}`
                : ""}
            </AppText>
          </TouchableOpacity>
        </>
      ) : primaryItems.length > 0 ? (
        <>
          <DashedDivider />
          <TouchableOpacity
            style={styles.orderItemsBlock}
            onPress={onTrack}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Track order"
          >
            {primaryItems.map((item, index) => {
              const diet = toDietType(item.vegNonVeg);
              const subtext = item.customization?.trim() || item.variantName?.trim() || "";
              return (
                <View key={`${order.orderId}-item-${index}`} style={styles.orderLineWrap}>
                  <View style={styles.orderLine}>
                    {diet != null && (
                      <View style={styles.dietWrap}>
                        <DietIndicator type={diet} />
                      </View>
                    )}
                    <View style={styles.orderLineContent}>
                      <AppText style={styles.orderLineText} numberOfLines={2}>
                        <AppText style={styles.orderQty}>{item.quantity} x </AppText>
                        {item.name}
                      </AppText>
                      {!!subtext && (
                        <AppText style={styles.orderLineSubtext} numberOfLines={2}>
                          {subtext}
                        </AppText>
                      )}
                    </View>
                  </View>
                </View>
              );
            })}
            {moreCount > 0 && (
              <AppText style={styles.moreItemsText}>+{moreCount} more item{moreCount > 1 ? "s" : ""}</AppText>
            )}
          </TouchableOpacity>
        </>
      ) : null}

      <DashedDivider />

      <TouchableOpacity style={styles.orderFooter} onPress={onTrack} activeOpacity={0.85}>
        <AppText style={styles.orderDate}>Order placed on {formatOrderDate(order.createdAt)}</AppText>
        <View style={styles.priceRow}>
          <View style={styles.priceCol}>
            {price.amount != null && (
              <AppText style={styles.orderPrice}>₹{price.amount.toFixed(2)}</AppText>
            )}
            {price.fullyGatiCash ? (
              <AppText style={styles.gatiCashUsedHint}>100% GatiCash</AppText>
            ) : null}
          </View>
          <Ionicons name="chevron-forward" size={16} color="#9CA3AF" />
        </View>
      </TouchableOpacity>

      <DashedDivider />

      <View style={styles.actionRow}>
        <View style={styles.actionLeft}>
          <AppText style={styles.activeStatusText}>{displayOrderId(order)}</AppText>
        </View>
        <TouchableOpacity style={styles.trackBtn} onPress={onTrack} activeOpacity={0.85}>
          <Ionicons name="navigate" size={14} color={GREEN} />
          <AppText style={styles.trackBtnText}>Track</AppText>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function HistoryOrderCard({
  order,
  onPress,
  onViewMenu,
  onReorder,
  onShareFeedback,
  onViewFeedback,
  isMenuOpen,
  onToggleMenu,
  onShareRestaurant,
  onOrderDetails,
  onDeleteOrder,
}: {
  order: OrderSummary;
  onPress: () => void;
  onViewMenu: () => void;
  onReorder: () => void;
  onShareFeedback: () => void;
  onViewFeedback: () => void;
  isMenuOpen: boolean;
  onToggleMenu: () => void;
  onShareRestaurant: () => void;
  onOrderDetails: () => void;
  onDeleteOrder: () => void;
}) {
  const statusNorm = normalizeCustomerOrderStatus(order.status);
  const isCancelledOrFailed =
    statusNorm === "CANCELLED" || statusNorm === "PAYMENT_FAILED" || statusNorm === "FAILED";
  const delivered = statusNorm === "DELIVERED";
  const showActionRow = delivered || isCancelledOrFailed;
  const cancellationDisplayLabel = getCustomerOrderCancellationDisplayLabel({
    status: order.status,
    paymentStatus: order.paymentStatus,
    cancellationReason: order.cancellationReason,
    cancelledByLabel: order.cancelledByLabel,
  });
  const showRefunded =
    statusNorm === "CANCELLED" &&
    isCustomerOrderRefundCompleted({
      paymentStatus: order.paymentStatus,
      refundStatus: order.refundStatus,
    });
  const isParcel = isParcelOrderSummary(order);
  // Parcel / courier: only delivery-partner stars are stored (no restaurant).
  const ratedStars = isParcel
    ? order.deliveryRating != null && Number(order.deliveryRating) >= 1
      ? Math.round(Number(order.deliveryRating))
      : null
    : order.storeRatingSubmitted === true && order.storeRating != null
      ? Math.round(Number(order.storeRating))
      : null;
  const hasRating = ratedStars != null;
  const hasStoreReply = !isParcel && Boolean(order.storeMerchantReplyText?.trim());
  const price = orderListPriceDisplay(order);
  const restaurantName = isParcel
    ? "Courier"
    : order.merchantPublicName ?? order.merchantName ?? "";
  const merchantArea = getCompactAddressLine(order.merchantAddress);
  const bannerUri = isParcel ? null : toAbsoluteImageUrl(order.merchantBannerUrl);
  const items = order.items ?? [];
  const primaryItems = items.slice(0, 2);
  const moreCount = Math.max(0, items.length - 2);
  const parties = isParcel ? parcelCardParties(order) : null;

  return (
    <View style={styles.orderCard}>
      <View style={styles.orderCardHeader}>
        <View style={styles.orderThumb}>
          {bannerUri ? (
            <Image source={{ uri: displayImageUri(bannerUri, IMAGE_SLOT_PT.thumb) }} style={styles.orderThumbImage} contentFit="cover" />
          ) : (
            <View style={styles.orderThumbFallback}>
              {isParcel ? (
                <MaterialCommunityIcons name="package-variant-closed" size={22} color="#B0B0B0" />
              ) : (
                <Ionicons name="restaurant-outline" size={22} color="#B0B0B0" />
              )}
            </View>
          )}
        </View>

        <View style={styles.orderCardHeadRight}>
          {!!restaurantName && (
            <AppText style={styles.orderRestaurantName} numberOfLines={1}>
              {restaurantName}
            </AppText>
          )}
          {!!merchantArea && !isParcel && (
            <AppText style={styles.orderLocation} numberOfLines={1}>
              {merchantArea}
            </AppText>
          )}
          <TouchableOpacity onPress={onViewMenu} style={styles.viewMenuBtn} activeOpacity={0.8}>
            <AppText style={styles.viewMenuText}>{isParcel ? "View Info" : "View menu"}</AppText>
            <Ionicons name="chevron-forward" size={12} color={GREEN} />
          </TouchableOpacity>
        </View>

        <TouchableOpacity hitSlop={12} style={styles.ellipsisBtn} onPress={onToggleMenu}>
          <Ionicons name="ellipsis-vertical" size={18} color="#696969" />
        </TouchableOpacity>

        {isMenuOpen && (
          <View style={styles.moreMenu}>
            {!isParcel ? (
              <TouchableOpacity style={styles.moreMenuItem} onPress={onShareRestaurant} activeOpacity={0.8}>
                <Ionicons name="share-social-outline" size={18} color="#696969" />
                <AppText style={styles.moreMenuText}>Share restaurant</AppText>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={styles.moreMenuItem} onPress={onOrderDetails} activeOpacity={0.8}>
              <Ionicons name="receipt-outline" size={18} color="#696969" />
              <AppText style={styles.moreMenuText}>Order details</AppText>
            </TouchableOpacity>
            <TouchableOpacity style={styles.moreMenuItem} onPress={onDeleteOrder} activeOpacity={0.8}>
              <Ionicons name="trash-outline" size={18} color="#696969" />
              <AppText style={styles.moreMenuText}>Delete this order</AppText>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {isParcel && parties ? (
        <>
          <DashedDivider />
          <TouchableOpacity
            style={styles.orderItemsBlock}
            onPress={onPress}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="View parcel details"
          >
            <AppText style={styles.parcelPartyLine} numberOfLines={2}>
              <AppText style={styles.parcelPartyLabel}>Sender · </AppText>
              {parties.senderName}
              {parties.senderAddress
                ? ` · ${getCompactAddressLine(parties.senderAddress) || parties.senderAddress}`
                : ""}
            </AppText>
            <AppText style={[styles.parcelPartyLine, { marginTop: 6 }]} numberOfLines={2}>
              <AppText style={styles.parcelPartyLabel}>Receiver · </AppText>
              {parties.receiverName}
              {parties.receiverAddress
                ? ` · ${getCompactAddressLine(parties.receiverAddress) || parties.receiverAddress}`
                : ""}
            </AppText>
          </TouchableOpacity>
        </>
      ) : primaryItems.length > 0 ? (
        <>
          <DashedDivider />
          <TouchableOpacity
            style={styles.orderItemsBlock}
            onPress={onPress}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="View order details"
          >
            {primaryItems.map((item, index) => {
              const diet = toDietType(item.vegNonVeg);
              const subtext = item.customization?.trim() || item.variantName?.trim() || "";
              return (
                <View key={`${order.orderId}-item-${index}`} style={styles.orderLineWrap}>
                  <View style={styles.orderLine}>
                    {diet != null && (
                      <View style={styles.dietWrap}>
                        <DietIndicator type={diet} />
                      </View>
                    )}
                    <View style={styles.orderLineContent}>
                      <AppText style={styles.orderLineText} numberOfLines={2}>
                        <AppText style={styles.orderQty}>{item.quantity} x </AppText>
                        {item.name}
                      </AppText>
                      {!!subtext && (
                        <AppText style={styles.orderLineSubtext} numberOfLines={2}>
                          {subtext}
                        </AppText>
                      )}
                    </View>
                  </View>
                </View>
              );
            })}
            {moreCount > 0 && (
              <AppText style={styles.moreItemsText}>+{moreCount} more item{moreCount > 1 ? "s" : ""}</AppText>
            )}
          </TouchableOpacity>
        </>
      ) : null}

      <DashedDivider />

      {delivered ? (
        <>
          <TouchableOpacity style={styles.orderFooterDateOnly} onPress={onPress} activeOpacity={0.85}>
            <AppText style={styles.orderDate}>Order placed on {formatOrderDate(order.createdAt)}</AppText>
          </TouchableOpacity>
          <DashedDivider />
          <TouchableOpacity style={styles.statusPriceRow} onPress={onPress} activeOpacity={0.85}>
            <AppText style={styles.deliveredText}>
              {getHistoryOrderStatusLabel(order.status, {
                orderType: isPersonRideOrderSummary(order) ? "person_ride" : order.orderType,
              })}
            </AppText>
            <View style={styles.priceRow}>
              <View style={styles.priceCol}>
                {price.amount != null && (
                  <AppText style={styles.orderPrice}>₹{price.amount.toFixed(2)}</AppText>
                )}
                {price.fullyGatiCash ? (
                  <AppText style={styles.gatiCashUsedHint}>100% GatiCash</AppText>
                ) : null}
              </View>
              <Ionicons name="chevron-forward" size={16} color="#9CA3AF" />
            </View>
          </TouchableOpacity>
        </>
      ) : (
        <TouchableOpacity style={styles.orderFooter} onPress={onPress} activeOpacity={0.85}>
          <AppText style={styles.orderDate}>Order placed on {formatOrderDate(order.createdAt)}</AppText>
          <View style={styles.priceRow}>
            <View style={styles.priceCol}>
              {price.amount != null && (
                <AppText style={styles.orderPrice}>₹{price.amount.toFixed(2)}</AppText>
              )}
              {price.fullyGatiCash ? (
                <AppText style={styles.gatiCashUsedHint}>100% GatiCash</AppText>
              ) : null}
            </View>
            <Ionicons name="chevron-forward" size={16} color="#9CA3AF" />
          </View>
        </TouchableOpacity>
      )}

      {showActionRow && (
        <>
          <DashedDivider />
          <View style={styles.actionRow}>
            <View style={styles.actionLeft}>
              {isCancelledOrFailed ? (
                <View style={styles.cancelStatusBlock}>
                  <View style={styles.actionLeftRow}>
                    <Ionicons name="alert-circle" size={16} color={ERROR} />
                    <AppText style={styles.paymentFailedText}>{cancellationDisplayLabel}</AppText>
                  </View>
                  {showRefunded ? (
                    <AppText style={styles.refundedText}>
                      Refunded
                      {order.refundAmount != null &&
                      Number.isFinite(order.refundAmount) &&
                      order.refundAmount > 0
                        ? ` · ₹${order.refundAmount.toFixed(2)}`
                        : ""}
                    </AppText>
                  ) : null}
                </View>
              ) : hasRating ? (
                <View style={styles.ratingBlock}>
                  <View style={styles.ratedRow}>
                    <AppText style={styles.ratedLabel}>You rated {ratedStars}</AppText>
                    <Ionicons name="star" size={14} color="#F59E0B" />
                  </View>
                  <TouchableOpacity
                    style={styles.viewFeedbackBtn}
                    onPress={onViewFeedback}
                    activeOpacity={0.8}
                  >
                    <AppText style={styles.viewFeedbackText}>
                      {hasStoreReply ? "Store replied to your review" : "View your feedback"}
                    </AppText>
                    <Ionicons name="chevron-forward" size={12} color={GREEN} />
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity onPress={onShareFeedback} activeOpacity={0.8} style={styles.shareFeedbackBtn}>
                  <AppText style={styles.shareFeedbackText}>Share feedback</AppText>
                </TouchableOpacity>
              )}
            </View>

            {delivered && !isParcel ? (
              <TouchableOpacity style={styles.reorderBtn} onPress={onReorder} activeOpacity={0.9}>
                <Ionicons name="refresh" size={15} color="#fff" />
                <AppText style={styles.reorderText}>Reorder</AppText>
              </TouchableOpacity>
            ) : null}
          </View>
        </>
      )}
    </View>
  );
}

export default function OrdersScreen() {
  useTabScreenDebug("orders");
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useAppSafeAreaInsets();
  const { width: pageWidth } = useWindowDimensions();
  const indicatorX = useRef(new Animated.Value(0)).current;
  const [tab, setTab] = useState<OrdersTab>("active");
  const tabRef = useRef<OrdersTab>(tab);
  tabRef.current = tab;
  const [search, setSearch] = useState("");
  const [openMenuOrderId, setOpenMenuOrderId] = useState<string | null>(null);
  const [hiddenOrderIds, setHiddenOrderIds] = useState<Set<string>>(new Set());
  const [reorderSheet, setReorderSheet] = useState<{
    title: string;
    message: string;
    order: OrderSummary | null;
  } | null>(null);
  // Only poll while this tab is actually on screen. `freezeOnBlur` halts renders but
  // NOT the query's refetch timer, so without this gate the 5s active-orders poll keeps
  // hitting the network (and waking the JS thread) while the user sits on Home/Food.
  const [isScreenFocused, setIsScreenFocused] = useState(true);
  const lastOrdersFocusRefetchRef = useRef(0);
  /** Blocks double-tap `router.push` stacking multiple `/orders/[id]` (or store) layers. */
  const navLockRef = useRef(false);
  const reorderInFlightRef = useRef(false);

  const coords = useLocationStore((s) => s.coords);
  const locationSource = useLocationStore((s) => s.locationSource);

  const { data: activeLocation } = useActiveLocation();
  const { data: addresses = [] } = useAddresses();

  const resolvedDeliveryAddress = useMemo(
    () =>
      resolveCheckoutDeliveryAddress(addresses, coords, locationSource, activeLocation),
    [addresses, coords, locationSource, activeLocation]
  );

  const dropCoords = useMemo(() => {
    if (resolvedDeliveryAddress) return null;
    if (coords?.latitude != null && coords?.longitude != null) {
      return { latitude: coords.latitude, longitude: coords.longitude };
    }
    return null;
  }, [resolvedDeliveryAddress, coords?.latitude, coords?.longitude]);

  const cachedOrders = useMemo(
    () => readSyncMyOrders() as OrderSummary[] | undefined,
    []
  );

  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      navLockRef.current = false;
      reorderInFlightRef.current = false;
      seedMyOrdersQueryIfCached(queryClient);
      const listed =
        (queryClient.getQueryData<OrderSummary[]>(["my-orders"]) as OrderSummary[] | undefined) ??
        (readSyncMyOrders() as OrderSummary[] | undefined) ??
        [];
      const hasLive = listed.some((o) => isActiveOrderStatus(o.status));
      const now = Date.now();
      if (hasLive || now - lastOrdersFocusRefetchRef.current > 15_000) {
        lastOrdersFocusRefetchRef.current = now;
        void queryClient.invalidateQueries({ queryKey: ["my-orders"] });
      }
      void catchUpActiveCustomerOrders(queryClient);
      return () => setIsScreenFocused(false);
    }, [queryClient])
  );

  const hasTrackedActiveOrders = useOrderStore((s) => s.activeOrders.length > 0);
  const { data, isPending, isFetching, isError, refetch, error } = useQuery({
    queryKey: ["my-orders"],
    queryFn: async () => {
      const list = await orderService.getMyOrders({ limit: 50 });
      const prev =
        queryClient.getQueryData<OrderSummary[]>(["my-orders"]) ??
        (readSyncMyOrders() as OrderSummary[] | undefined);
      const merged = mergeIncomingMyOrdersList(list, prev);
      void writeCachedMyOrders(merged);
      return merged;
    },
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) => {
      if (!isScreenFocused) return false;
      // Orders the app already tracks are refreshed by the app-wide list poll (8 s) and the
      // per-order status poll (4 s, which also patches this list). Polling the full list here
      // too only duplicated those requests; keep a poll just for live orders the tracker
      // does not know yet (e.g. placed on another device).
      if (hasTrackedActiveOrders) return false;
      const list = query.state.data as OrderSummary[] | undefined;
      if (!list?.some((o) => isActiveOrderStatus(o.status))) return false;
      return 8_000;
    },
    refetchIntervalInBackground: false,
    initialData: cachedOrders,
    initialDataUpdatedAt: getMyOrdersCachedAt(),
    placeholderData: (previous) => previous ?? cachedOrders,
  });

  const orders = data ?? [];
  /**
   * Full-page spinner only while a fetch is actually in flight and we have
   * nothing to paint. `isPending && !isFetching` used to happen after a canceled
   * auth race — that left Active/History stuck on "Loading orders..." forever.
   */
  const showFullPageLoading = data === undefined && isFetching;
  const showLoadFailed =
    data === undefined && !isFetching && (isError || isPending);

  const visibleOrders = orders.filter((o) => !hiddenOrderIds.has(o.orderId));

  useFocusEffect(
    useCallback(() => {
      useScreenChromeStore.setState({
        statusBarBackground: PAGE_BG,
        statusBarStyle: "dark",
        // Stay immersive like Home/Food — root spacer must not toggle on tab switch.
        hideStatusBarSpacer: true,
      });
    }, [])
  );

  const activeOrders = useMemo(
    () =>
      visibleOrders
        .filter((o) => isActiveOrderStatus(o.status))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [visibleOrders]
  );

  const historyOrders = useMemo(
    () =>
      visibleOrders
        .filter((o) => isTerminalOrderStatus(o.status))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [visibleOrders]
  );

  const filteredActive = useMemo(
    () => activeOrders.filter((o) => orderMatchesSearch(o, search)),
    [activeOrders, search]
  );

  const filteredHistory = useMemo(
    () => historyOrders.filter((o) => orderMatchesSearch(o, search)),
    [historyOrders, search]
  );

  const selectTab = useCallback(
    (next: OrdersTab) => {
      if (next === tabRef.current) return;
      setTab(next);
      Animated.timing(indicatorX, {
        toValue: next === "history" ? 1 : 0,
        duration: 180,
        useNativeDriver: true,
      }).start();
    },
    [indicatorX]
  );

  const swipeToHistory = useCallback(() => selectTab("history"), [selectTab]);
  const swipeToActive = useCallback(() => selectTab("active"), [selectTab]);

  // Only treat clear horizontal pans as tab switches — vertical list scroll must win otherwise.
  const tabSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-32, 32])
        .failOffsetY([-10, 10])
        .onEnd((e) => {
          "worklet";
          if (Math.abs(e.translationY) > Math.abs(e.translationX)) return;
          if (e.translationX < -56) {
            runOnJS(swipeToHistory)();
          } else if (e.translationX > 56) {
            runOnJS(swipeToActive)();
          }
        }),
    [swipeToActive, swipeToHistory]
  );

  useEffect(() => {
    indicatorX.setValue(tabRef.current === "history" ? 1 : 0);
  }, [pageWidth, indicatorX]);

  const handleShareRestaurant = async (order: OrderSummary) => {
    setOpenMenuOrderId(null);
    try {
      const storeId = order.merchantPublicStoreId ?? order.merchantStoreId?.toString() ?? null;
      const restaurantLink = storeId != null ? `gatimitra://home/merchant/${storeId}` : null;
      const restaurantName = order.merchantPublicName ?? order.merchantName ?? "this restaurant";
      await Share.share({
        message: restaurantLink
          ? `Just discovered ${restaurantName} on GatiMitra — totally worth it!\n\n${restaurantLink}`
          : `Just discovered ${restaurantName} on GatiMitra — totally worth it!`,
        url: restaurantLink ?? undefined,
        title: order.merchantName ?? "Restaurant",
      });
    } catch {
      // User cancelled share sheet.
    }
  };

  const handleDeleteOrder = (orderId: string) => {
    Alert.alert("Delete this order", "Remove this order card from history view?", [
      { text: "Cancel", style: "cancel", onPress: () => setOpenMenuOrderId(null) },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          setHiddenOrderIds((prev) => new Set(prev).add(orderId));
          setOpenMenuOrderId(null);
        },
      },
    ]);
  };

  const navigateToStore = (order: OrderSummary) => {
    const storeId = order.merchantPublicStoreId ?? order.merchantStoreId?.toString();
    if (!storeId) return;
    if (navLockRef.current) return;
    navLockRef.current = true;
    router.push(`/home/merchant/${storeId}`);
  };

  const openOrderDetails = (
    orderId: string,
    opts?: { rate?: boolean; history?: boolean }
  ) => {
    if (navLockRef.current) return;
    navLockRef.current = true;
    const fromList = findOrderInListCache(queryClient, orderId);
    if (fromList && isParcelOrderSummary(fromList) && !opts?.history && !opts?.rate) {
      const nav = resolveParcelTrackingNavigation(fromList);
      if (nav.pathname === "/home/service/parcel-searching") {
        router.push({ pathname: nav.pathname, params: nav.params } as never);
        return;
      }
    }
    if (fromList) {
      seedOrderDetailCache(queryClient, orderId, orderSummaryToDetail(fromList));
    }
    void queryClient.fetchQuery({
      queryKey: ["order", orderId],
      queryFn: async () =>
        mergeIncomingOrderDetail(
          queryClient.getQueryData<OrderDetail>(["order", orderId]),
          await orderService.getOrder(orderId)
        ),
      staleTime: 0,
    });
    const params: { id: string; rate?: string; view?: string } = { id: orderId };
    if (opts?.rate) params.rate = "1";
    if (opts?.history) params.view = "history";
    router.push({ pathname: "/orders/[id]", params });
  };

  const closeReorderSheet = useCallback(() => setReorderSheet(null), []);

  const handleReorder = useCallback(
    async (order: OrderSummary) => {
      if (reorderInFlightRef.current || navLockRef.current) return;
      reorderInFlightRef.current = true;
      try {
        const storeId = order.merchantPublicStoreId?.trim() || null;
        const gate = await checkReorderStoreEligibility({
          storeId,
          deliveryAddressId: resolvedDeliveryAddress?.id ?? null,
          dropCoords,
        });
        if (gate === "out_of_zone") {
          setReorderSheet({
            title: "Out of delivery zone",
            message: "This store does not deliver to your current location.",
            order,
          });
          return;
        }
        if (gate === "store_closed") {
          setReorderSheet({
            title: "Store closed",
            message: "This store is closed right now. You can still browse the menu.",
            order,
          });
          return;
        }
        if (gate !== "ok") {
          setReorderSheet({
            title: "Unable to reorder",
            message: "This store is not available for delivery right now.",
            order,
          });
          return;
        }
        // List payloads often have display items without menuItemId (orders_core.items JSON).
        // Always load detail when ids are missing/empty so reorder can rebuild the cart.
        let orderData = order;
        if (orderItemsMissingMenuIds(order)) {
          try {
            orderData = await orderService.getOrder(order.orderId);
          } catch {
            setReorderSheet({
              title: "Reorder failed",
              message: "Could not load order items. Please try again.",
              order,
            });
            return;
          }
        }
        const result = await tryPopulateCartFromOrder(orderData);
        if (!result.ok) {
          const allOos =
            result.reason === "all_unavailable" && result.skippedNames.length > 0;
          setReorderSheet({
            title: allOos ? "Items out of stock" : "Unable to reorder",
            message: allOos
              ? `${formatReorderSkippedMessage(result.skippedNames)} You can browse the menu for other items.`
              : "Items from this order are unavailable. Try viewing the menu instead.",
            order,
          });
          return;
        }
        if (navLockRef.current) return;
        navLockRef.current = true;
        if (result.skippedNames.length > 0) {
          Alert.alert(
            "Some items unavailable",
            formatReorderSkippedMessage(result.skippedNames),
            [{ text: "Continue", onPress: () => router.push("/checkout") }]
          );
        } else {
          router.push("/checkout");
        }
      } finally {
        reorderInFlightRef.current = false;
      }
    },
    [router, resolvedDeliveryAddress?.id, dropCoords]
  );

  const renderHistoryList = () => {
    const nodes: ReactNode[] = [];
    let rideGroup: OrderSummary[] = [];

    const flushRideGroup = () => {
      if (rideGroup.length === 0) return;
      nodes.push(
        <View key={`ride-group-${rideGroup[0]!.orderId}`} style={styles.rideHistoryList}>
          {rideGroup.map((order, index) => (
            <View key={order.orderId}>
              {index > 0 ? <View style={styles.rideHistoryDivider} /> : null}
              <RideHistoryRow
                order={order}
                onPress={() => openOrderDetails(order.orderId, { history: true })}
                onRateCaptain={() =>
                  openOrderDetails(order.orderId, { rate: true, history: true })
                }
              />
            </View>
          ))}
        </View>
      );
      rideGroup = [];
    };

    for (const order of filteredHistory) {
      if (isPersonRideOrderSummary(order)) {
        rideGroup.push(order);
        continue;
      }
      flushRideGroup();
      nodes.push(
        <HistoryOrderCard
          key={order.orderId}
          order={order}
          onPress={() => openOrderDetails(order.orderId, { history: true })}
          onViewMenu={() =>
            isParcelOrderSummary(order)
              ? openOrderDetails(order.orderId, { history: true })
              : navigateToStore(order)
          }
          onReorder={() => handleReorder(order)}
          onShareFeedback={() => openOrderDetails(order.orderId, { rate: true, history: true })}
          onViewFeedback={() => openOrderDetails(order.orderId, { history: true })}
          isMenuOpen={openMenuOrderId === order.orderId}
          onToggleMenu={() =>
            setOpenMenuOrderId((prev) => (prev === order.orderId ? null : order.orderId))
          }
          onShareRestaurant={() => handleShareRestaurant(order)}
          onOrderDetails={() => {
            setOpenMenuOrderId(null);
            openOrderDetails(order.orderId, { history: true });
          }}
          onDeleteOrder={() => handleDeleteOrder(order.orderId)}
        />
      );
    }
    flushRideGroup();
    return nodes;
  };

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + STATUS_BAR_TO_HEADER_GAP }]}>
        <AppText style={styles.pageTitle}>My Orders</AppText>
      </View>

      <View style={styles.tabRow}>
        <TouchableOpacity
          style={styles.tabBtn}
          onPress={() => selectTab("active")}
          activeOpacity={0.85}
        >
          <AppText style={[styles.tabLabel, tab === "active" && styles.tabLabelActive]}>Active</AppText>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.tabBtn}
          onPress={() => selectTab("history")}
          activeOpacity={0.85}
        >
          <AppText style={[styles.tabLabel, tab === "history" && styles.tabLabelActive]}>History</AppText>
        </TouchableOpacity>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.tabIndicatorSliding,
            {
              width: pageWidth / 2,
              transform: [
                {
                  translateX: indicatorX.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, pageWidth / 2],
                  }),
                },
              ],
            },
          ]}
        />
      </View>

      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={GREEN} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search by destination or restaurant"
          placeholderTextColor={TEXT_GRAY}
          value={search}
          onChangeText={setSearch}
        />
      </View>

      <HomeAdsStrip placement="orders" />

      {showFullPageLoading ? (
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={GREEN} />
          <AppText style={styles.loadingText}>Loading orders...</AppText>
        </View>
      ) : showLoadFailed ? (
        <View style={styles.centered}>
          <Ionicons name="cloud-offline-outline" size={48} color={BORDER} />
          <AppText style={styles.emptyTitle}>Couldn't load orders</AppText>
          <AppText style={styles.emptySub}>
            {error instanceof Error && error.message
              ? error.message
              : "Check your connection and try again."}
          </AppText>
          <TouchableOpacity
            onPress={() => {
              void refetch();
            }}
            style={styles.exploreBtn}
            activeOpacity={0.9}
          >
            <AppText style={styles.exploreBtnText}>Try again</AppText>
          </TouchableOpacity>
        </View>
      ) : (
        <GestureDetector gesture={tabSwipeGesture}>
          <View style={styles.pager}>
            {tab === "active" ? (
              filteredActive.length === 0 ? (
                <View style={styles.centered}>
                  <Ionicons name="bicycle-outline" size={56} color={BORDER} />
                  <AppText style={styles.emptyTitle}>
                    {search.trim() ? "No matching orders" : "No active orders"}
                  </AppText>
                  <AppText style={styles.emptySub}>
                    {search.trim()
                      ? "Try a different restaurant or destination."
                      : "When you place an order, track it here until delivery."}
                  </AppText>
                  {!search.trim() ? (
                    <TouchableOpacity
                      onPress={() => navigatePrimaryTab("food", "OrdersEmpty.browseFood", router)}
                      style={styles.exploreBtn}
                      activeOpacity={0.9}
                    >
                      <AppText style={styles.exploreBtnText}>Order food</AppText>
                    </TouchableOpacity>
                  ) : null}
                  <BrandingFooter />
                </View>
              ) : (
                <GHScrollView
                  style={styles.scroll}
                  contentContainerStyle={[
                    styles.scrollContent,
                    { paddingBottom: resolveCustomerBottomNavHeight(insets.bottom) + 8 },
                  ]}
                  showsVerticalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  onScrollBeginDrag={() => setOpenMenuOrderId(null)}
                >
                  {filteredActive.map((order) =>
                    isPersonRideOrderSummary(order) ? (
                      <RideActiveHistoryRow
                        key={order.orderId}
                        order={order}
                        onPress={() => openOrderDetails(order.orderId)}
                      />
                    ) : (
                      <ActiveOrderCard
                        key={order.orderId}
                        order={order}
                        onTrack={() => openOrderDetails(order.orderId)}
                        onViewMenu={() =>
                          isParcelOrderSummary(order)
                            ? openOrderDetails(order.orderId)
                            : navigateToStore(order)
                        }
                      />
                    )
                  )}
                  <BrandingFooter />
                </GHScrollView>
              )
            ) : filteredHistory.length === 0 ? (
              <View style={styles.centered}>
                <Ionicons name="receipt-outline" size={56} color={BORDER} />
                <AppText style={styles.emptyTitle}>
                  {search.trim() ? "No matching orders" : "No past orders"}
                </AppText>
                <AppText style={styles.emptySub}>
                  {search.trim()
                    ? "Try a different restaurant or destination."
                    : "Delivered and cancelled orders will show up here."}
                </AppText>
                <BrandingFooter />
              </View>
            ) : (
              <GHScrollView
                style={styles.scroll}
                contentContainerStyle={[
                  styles.scrollContent,
                  { paddingBottom: resolveCustomerBottomNavHeight(insets.bottom) + 8 },
                ]}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                onScrollBeginDrag={() => setOpenMenuOrderId(null)}
              >
                {renderHistoryList()}
                <BrandingFooter />
              </GHScrollView>
            )}
          </View>
        </GestureDetector>
      )}

      <ReorderUnavailableBottomSheet
        visible={reorderSheet != null}
        title={reorderSheet?.title}
        message={reorderSheet?.message}
        onClose={closeReorderSheet}
        onViewMenu={
          reorderSheet?.order &&
          (reorderSheet.order.merchantPublicStoreId || reorderSheet.order.merchantStoreId)
            ? () => {
                const order = reorderSheet.order!;
                closeReorderSheet();
                navigateToStore(order);
              }
            : null
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: PAGE_BG },
  header: {
    alignItems: "center",
    paddingHorizontal: PAD,
    paddingBottom: 4,
    backgroundColor: PAGE_BG,
  },
  pageTitle: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "700",
    color: TITLE_DARK,
  },
  tabRow: {
    flexDirection: "row",
    position: "relative",
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    backgroundColor: PAGE_BG,
  },
  tabBtn: {
    flex: 1,
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 13,
  },
  tabLabel: {
    fontSize: 15,
    fontWeight: "600",
    color: TEXT_GRAY,
  },
  tabLabelActive: {
    color: GREEN,
    fontWeight: "700",
  },
  tabIndicatorSliding: {
    position: "absolute",
    bottom: 0,
    left: 0,
    height: 3,
    backgroundColor: GREEN,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: CARD_BG,
    marginHorizontal: PAD,
    marginTop: 12,
    marginBottom: 10,
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: 12,
    gap: 10,
    borderWidth: 1,
    borderColor: BORDER,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: TITLE_DARK,
    paddingVertical: 8,
  },
  pager: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: PAD, paddingTop: 12, gap: 12 },
  rideHistoryList: {
    backgroundColor: CARD_BG,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: BORDER,
  },
  rideHistoryDivider: {
    height: 1,
    backgroundColor: BORDER,
    marginHorizontal: 16,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  loadingText: { marginTop: 12, fontSize: 15, color: TEXT_GRAY },
  emptyTitle: { fontSize: 18, fontWeight: "700", color: TITLE_DARK, marginTop: 12 },
  emptySub: { fontSize: 14, color: TEXT_GRAY, marginTop: 8, textAlign: "center" },
  exploreBtn: {
    marginTop: 24,
    backgroundColor: GREEN,
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 8,
  },
  exploreBtnText: { fontSize: 15, fontWeight: "600", color: "#fff" },

  statusBadge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    alignSelf: "flex-start",
    marginTop: 2,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: "700",
  },
  activeStatusText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
    color: TEXT_GRAY,
  },
  trackBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1.5,
    borderColor: GREEN,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 14,
    backgroundColor: "#fff",
  },
  trackBtnText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "700",
    color: GREEN,
  },

  orderCard: {
    backgroundColor: CARD_BG,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: BORDER,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  dashedDivider: {
    borderBottomWidth: 1,
    borderBottomColor: BORDER,
    borderStyle: "dashed",
    marginHorizontal: 12,
  },
  orderCardHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  orderThumb: {
    width: 52,
    height: 52,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "#F0F0F0",
  },
  orderThumbImage: { width: "100%", height: "100%" },
  orderThumbFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  orderCardHeadRight: { flex: 1, marginLeft: 10, paddingRight: 4 },
  orderRestaurantName: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: "600",
    color: TITLE_DARK,
  },
  orderLocation: {
    fontSize: 12,
    color: TEXT_GRAY,
    marginTop: 2,
    lineHeight: 16,
  },
  viewMenuBtn: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
    alignSelf: "flex-start",
    gap: 2,
  },
  viewMenuText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
    color: GREEN,
  },
  ellipsisBtn: { paddingTop: 2, paddingHorizontal: 2 },
  moreMenu: {
    position: "absolute",
    top: 36,
    right: 8,
    backgroundColor: "#fff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BORDER,
    paddingVertical: 6,
    minWidth: 180,
    zIndex: 30,
    elevation: 8,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
  },
  moreMenuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  moreMenuText: {
    fontSize: 15,
    lineHeight: 18,
    fontWeight: "500",
    color: "#4B5563",
  },
  orderItemsBlock: {
    marginHorizontal: 10,
    marginVertical: 4,
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 8,
    backgroundColor: "#F8FAF9",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#E8F5EE",
  },
  parcelPartyLine: {
    fontSize: 13,
    lineHeight: 18,
    color: TITLE_DARK,
    fontWeight: "500",
  },
  parcelPartyLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: TEXT_GRAY,
  },
  orderLineWrap: { paddingVertical: 2 },
  orderLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  dietWrap: { marginTop: 3 },
  orderLineContent: { flex: 1 },
  orderLineText: {
    fontSize: 14,
    lineHeight: 19,
    color: TITLE_DARK,
    fontWeight: "500",
  },
  orderQty: {
    fontWeight: "700",
    color: TITLE_DARK,
  },
  orderLineSubtext: {
    marginTop: 3,
    fontSize: 12,
    lineHeight: 16,
    color: TEXT_GRAY,
  },
  moreItemsText: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 16,
    color: GREEN,
    fontWeight: "600",
  },
  orderFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  orderFooterDateOnly: {
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  statusPriceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  orderDate: {
    fontSize: 12,
    lineHeight: 16,
    color: TEXT_GRAY,
    flex: 1,
    paddingRight: 8,
  },
  priceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  orderPrice: {
    fontSize: 15,
    lineHeight: 18,
    fontWeight: "700",
    color: TITLE_DARK,
  },
  priceCol: {
    alignItems: "flex-end",
  },
  gatiCashUsedHint: {
    marginTop: 2,
    fontSize: 10,
    lineHeight: 13,
    fontWeight: "600",
    color: GREEN,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  actionLeft: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
    flex: 1,
    gap: 2,
  },
  actionLeftRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  cancelStatusBlock: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    gap: 2,
    paddingRight: 4,
  },
  refundedText: {
    marginLeft: 22,
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    color: GREEN,
  },
  ratingBlock: {
    gap: 2,
  },
  ratedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  ratedLabel: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "600",
    color: TITLE_DARK,
  },
  viewFeedbackBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    marginTop: 2,
  },
  viewFeedbackText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "600",
    color: GREEN,
  },
  shareFeedbackBtn: {
    alignSelf: "flex-start",
  },
  shareFeedbackText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "700",
    color: GREEN,
  },
  paymentFailedText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "600",
    color: ERROR,
    flexShrink: 0,
  },
  deliveredText: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "500",
    color: TEXT_GRAY,
  },
  reorderBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: GREEN,
    paddingVertical: 9,
    paddingHorizontal: 16,
    borderRadius: 10,
    shadowColor: GREEN,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  reorderText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "700",
    color: "#fff",
  },
  outOfZoneBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: "#B9BDCA",
    borderRadius: 8,
    maxWidth: "52%",
    flexShrink: 1,
  },
  outOfZoneText: {
    fontSize: 11,
    lineHeight: 14,
    color: "#FFFFFF",
    fontWeight: "600",
    textAlign: "center",
  },
});
