/**
 * Completed / rejected / RTO card for orders in the last 24 hours.
 * Shows printer (KOT), speak, and 3-dot menu — reference completed-card layout.
 */

import { useCallback, useMemo, useState } from "react";
import { AppText as Text } from "@/components/AppText";
import { View, StyleSheet } from "react-native";
import type { OrderRecord, LineItem } from "@/hooks/useOrders";
import { useOrderSpeech } from "@/hooks/useOrderSpeech";
import { useMerchantPrintContext } from "@/hooks/useMerchantPrintContext";
import { MerchantOrderCardLayout } from "@/components/order/MerchantOrderCardLayout";
import { MerchantOrderActionsSheet } from "@/components/order/MerchantOrderActionsSheet";
import { OrderTimelineSheet } from "@/components/order/OrderTimelineSheet";
import { OrderCustomerBottomSheet } from "@/components/order/OrderCustomerBottomSheet";
import { OrderItemDetailsSheet } from "@/components/order/OrderItemDetailsSheet";
import { formatOrderDateTime } from "@/components/order/orderFormatters";
import { formatTerminalOrderFooter } from "@/lib/terminalOrderFooter";
import { printOrderBill } from "@/lib/orderCardActions";
import { MerchantOrderRatingBlock } from "@/components/order/MerchantOrderRatingBlock";
import {
  OrderVegOnlyBadge,
  orderHasVegOnlyTag,
} from "@/components/order/OrderVegOnlyBadge";
import { Ionicons } from "@expo/vector-icons";

type Props = {
  order: OrderRecord;
  storeName?: string | null;
  rejectedReason?: string | null;
  onPress: () => void;
  onReviewPress?: () => void;
  onItemPress?: (item: LineItem) => void;
};

function statusBadge(order: OrderRecord) {
  if (order.status === "rejected") {
    return { label: "REJECTED", bg: "#DC2626", color: "#FFFFFF", border: "#B91C1C" };
  }
  if (order.status === "rto") {
    return { label: "RTO", bg: "#EA580C", color: "#FFFFFF", border: "#C2410C" };
  }
  return { label: "DELIVERED", bg: "#22C55E", color: "#FFFFFF", border: "#16A34A" };
}

export function RecentCompletedOrderCard({
  order,
  storeName,
  onPress,
  onReviewPress,
  onItemPress,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<LineItem | null>(null);
  const { speaking, speak } = useOrderSpeech();
  const printContext = useMerchantPrintContext();
  const handleItemPress = useCallback(
    (item: LineItem) => {
      if (onItemPress) {
        onItemPress(item);
        return;
      }
      setSelectedItem(item);
    },
    [onItemPress]
  );

  const isTerminalRejected = order.status === "rejected" || order.status === "rto";
  const dateIso =
    isTerminalRejected && order.cancelledAt ? order.cancelledAt : order.createdAt;
  const placedAt = formatOrderDateTime(dateIso);
  const footerMeta = formatTerminalOrderFooter(order);
  const badge = statusBadge(order);
  const showVegOnly = orderHasVegOnlyTag(order);

  const storeLine = useMemo(() => {
    const name = storeName?.trim() || "";
    const locality = order.merchantStoreLocality?.trim() || "";
    if (name && locality) return `${name}, ${locality}`;
    return name || locality || null;
  }, [storeName, order.merchantStoreLocality]);

  const showRating = order.status === "delivered" && order.storeRating != null;

  const footer = useMemo(() => {
    if (!showRating && !footerMeta) return null;
    return (
      <View style={styles.footerStack}>
        {showRating && order.storeRating ? (
          <MerchantOrderRatingBlock rating={order.storeRating} onPress={onReviewPress} />
        ) : null}
        {footerMeta ? (
          <View style={styles.footerRow}>
            <Ionicons
              name="stopwatch-outline"
              size={14}
              color={footerMeta.tone === "success" ? "#166534" : "#CA8A04"}
            />
            <Text
              style={[
                styles.footerText,
                footerMeta.tone === "success" ? styles.footerSuccess : styles.footerWarn,
              ]}
              numberOfLines={2}
            >
              {footerMeta.text}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }, [footerMeta, onReviewPress, order.storeRating, showRating]);

  return (
    <>
      <MerchantOrderCardLayout
        order={order}
        storeName={storeLine}
        placedAt={placedAt}
        onViewDetail={onPress}
        onItemPress={handleItemPress}
        speakingActive={speaking}
        onSpeak={() => void speak(order)}
        onPrint={() => void printOrderBill(order, printContext)}
        onMenu={() => setMenuOpen(true)}
        showRider={false}
        detailsDefaultOpen={false}
        pressCardOpensDetail
        statusBadge={
          <View style={styles.badgeRow}>
            <View style={[styles.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
              <Text style={[styles.badgeText, { color: badge.color }]}>{badge.label}</Text>
            </View>
            {showVegOnly ? <OrderVegOnlyBadge /> : null}
          </View>
        }
        footer={footer}
      />

      <MerchantOrderActionsSheet
        visible={menuOpen}
        order={order}
        printContext={printContext}
        variant="compact"
        onClose={() => setMenuOpen(false)}
        onOpenTimeline={() => setTimelineOpen(true)}
        onOpenCustomer={() => setCustomerOpen(true)}
        onViewDetails={onPress}
      />

      <OrderTimelineSheet
        visible={timelineOpen}
        order={order}
        onClose={() => setTimelineOpen(false)}
      />

      <OrderCustomerBottomSheet
        visible={customerOpen}
        order={order}
        onClose={() => setCustomerOpen(false)}
      />

      {!onItemPress ? (
        <OrderItemDetailsSheet
          visible={selectedItem != null}
          lineItem={selectedItem}
          onClose={() => setSelectedItem(null)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    alignSelf: "flex-start",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  footerStack: { gap: 8 },
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 4,
  },
  footerText: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: "600",
    textAlign: "center",
  },
  footerSuccess: { color: "#166534" },
  footerWarn: { color: "#CA8A04" },
});
