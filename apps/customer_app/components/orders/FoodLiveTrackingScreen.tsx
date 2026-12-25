/**
 * Live food order tracking — mint header, map, scrollable cards.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppText } from "@/components/AppText";

import { View, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator, Linking, Alert, Dimensions, BackHandler, Platform } from "react-native";
import * as Location from "expo-location";
import { CheckoutText } from "@/components/checkout/CheckoutText";
import { useRouter, useFocusEffect } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LiveTrackingStatusChip } from "@/components/orders/LiveTrackingStatusChip";
import { MapboxWebDeliveryMap } from "@/components/maps/MapboxWebDeliveryMap";
import type { DeliveryMapPayload } from "@/components/maps/mapbox-web-delivery-html";
import { GatiMitraColors } from "@/constants/gatimitra";
import { DEFAULT_STATUS_BAR_HEIGHT, STATUS_BAR_TO_HEADER_GAP } from "@/constants/layout";
import { useScreenChromeStore } from "@/store/screenChromeStore";
import type { OrderDetail, OrderTrackingResponse } from "@/services/order.service";
import type { OrderEtaResponse } from "@/services/eta.service";
import { merchantService } from "@/services/merchant.service";
import { useLocationWeather } from "@/hooks/useLocationWeather";
import { WeatherStatusChip } from "@/components/weather";
import { PrepDelayMarqueeBanner } from "@/components/orders/PrepDelayMarqueeBanner";
import { PrepDelayStatusPillSlideshow } from "@/components/orders/PrepDelayStatusPillSlideshow";
import { SelfPickupOtpShareMarquee } from "@/components/orders/SelfPickupOtpShareMarquee";
import { useOrderStore } from "@/store/orderStore";
import { OrderItemCustomizationModal } from "@/components/orders/OrderItemCustomizationModal";
import { FoodOrderCancelSheet } from "@/components/orders/FoodOrderCancelSheet";
import { RideTripShareSheet } from "@/components/ride/RideTripShareSheet";
import { DeliveryPartnerSafetyBottomSheet } from "@/components/orders/DeliveryPartnerSafetyBottomSheet";
import { DeliveryPartnerTrackingCard } from "@/components/orders/DeliveryPartnerTrackingCard";
import { FoodOrderTipSheet } from "@/components/orders/FoodOrderTipSheet";
import { parseOrderBillFromSnapshot, resolveOrderPaymentDisplay } from "@/lib/orderBillBreakdown";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { useFoodDeliveryRouteProgress } from "@/hooks/useFoodDeliveryRouteProgress";
import { useAppInBackground } from "@/hooks/useAppInBackground";
import { useLiveTrackingEtaMinutes } from "@/hooks/useLiveTrackingEtaMinutes";
import { resolveOrderTrackingMapSnapshots } from "@/lib/orderTrackingMapSnapshots";
import {
  resolveSmoothDurationMs,
  useSmoothedRiderPosition,
} from "@gatimitra/map-tracking-engine";
import {
  FOOD_DELIVERY_GEOFENCE_RADIUS_M,
  FOOD_DELIVERY_GEOFENCE_PROXIMITY_M,
  getFoodDeliveryMapPhase,
  isFoodRiderAssignedForMap,
  shouldHighlightFoodDropZone,
  shouldHighlightFoodPickupZone,
} from "@/lib/food-delivery-map-phase";
import {
  isRiderAtCustomerStatus,
  isRiderAtStoreStatus,
  isTerminalOrderStatus,
  normalizeCustomerOrderStatus,
} from "@/lib/customer-order-status-display";
import {
  buildLiveOrderStatusView,
  orderPlacedAcceptWait,
} from "@/lib/live-order-status-engine";
import {
  orderItemHasCustomizations,
  type OrderDetailLineItem,
} from "@/lib/order-item-customization-display";
import { OrderDeliveryDetailsCard } from "@/components/orders/OrderDeliveryDetailsCard";
import { OrderRestaurantCard } from "@/components/orders/OrderRestaurantCard";
import { OrderBillBreakdownSheet } from "@/components/orders/OrderBillBreakdownSheet";
import { CookingRequestBottomSheet } from "@/components/orders/CookingRequestBottomSheet";
import { DeliveryPartnerInstructionSheet } from "@/components/address/DeliveryPartnerInstructionSheet";
import {
  AlternateContactFlow,
  type AlternateContactFlowRef,
} from "@/components/orders/AlternateContactFlow";
import { buildOrderDeliveryDetailsView, buildOrderSelfPickupDetailsView } from "@/lib/order-delivery-details";
import { isSelfPickupOrder, remapSelfPickupLiveStatus } from "@/lib/self-pickup-order";
import { openGoogleMapsNavigation } from "@/lib/openGoogleMapsNavigation";
import { useLocationStore } from "@/store/locationStore";
import { getCalculatedRouteCoordinates } from "@/services/directions.service";
import { buildPickupDropPreviewArc } from "@/lib/map-route-utils";
import { useStableOrderInstructionLists } from "@/lib/order-instruction-display";
import { canAddCookingRequestForOrder } from "@/lib/merchant-instructions";
import { canCustomerUpdateAlternateContact } from "@/lib/alternate-contact";
import { canCustomerUpdateDeliveryInstructions } from "@/lib/delivery-instructions";
import { orderService } from "@/services/order.service";
import { usePartnerChatUnread } from "@/hooks/usePartnerChatUnread";
import { useOrderStatePushHealthy } from "@/lib/orderStatePushHealth";
import { foodScreenRefreshTickMs } from "@/lib/orderLiveCadence";
import { useDiscoveryLayout } from "@/hooks/useDiscoveryLayout";

const MINT = GatiMitraColors.primaryMint;
const MINT_DARK = GatiMitraColors.deepMintStart;
/** Solid header fill — dense green (no visible gradient band). */
const HEADER_GREEN = MINT_DARK;
const PAGE_BG = GatiMitraColors.softBackground;
const CARD = GatiMitraColors.cardSurface;
const BORDER = GatiMitraColors.border;
const TEXT = GatiMitraColors.textPrimaryNew;
const MUTED = GatiMitraColors.textSecondary;

const { height: SCREEN_H, width: SCREEN_W } = Dimensions.get("window");
/** Pill + refresh btn + row gap + header horizontal padding */
const ETA_PILL_MAX_WIDTH = SCREEN_W - 70;
const MAP_CORNER_RADIUS = 20;
const MAP_HEIGHT = Math.round(SCREEN_H * 0.4);
/** ETA pill + refresh square — matched height. */
const ETA_CHIP_HEIGHT = 34;
const ETA_CHIP_RADIUS = 10;
const ETA_CHIP_BG = "rgba(0,0,0,0.22)";
const ETA_CHIP_BORDER = "rgba(255,255,255,0.22)";

type FoodLiveTrackingScreenProps = {
  order: OrderDetail;
  tracking: OrderTrackingResponse | undefined;
  /** Full ETA payload — used for live countdown between refetches. */
  eta?: OrderEtaResponse | null;
  /** Fallback when `eta` is unavailable. */
  etaMinutes: number | null;
  merchantDelayed?: boolean;
  etaUpdated?: boolean;
  etaContextLabel?: string | null;
  onBack: () => void;
  onOpenHelp: () => void;
  onOpenMerchant: () => void;
  onOrderCancelled?: () => void;
  /** Keep this screen mounted while cancel + ack run (avoids Mapbox crash). */
  onCancelFlowChange?: (active: boolean) => void;
};

function getCompactAddressLine(address: string | null | undefined) {
  const raw = (address ?? "").trim();
  if (!raw) return "";
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) return `${parts[parts.length - 2]}, ${parts[parts.length - 1]}`;
  return raw;
}

function formatMoney(value: number) {
  return `₹${value.toFixed(2)}`;
}

function SectionCard({ children, style }: { children: ReactNode; style?: object }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

function DashedDivider() {
  return (
    <View style={styles.dashedDividerWrap}>
      <AppText style={styles.dashedDivider} numberOfLines={1}>
        - - - - - - - - - - - - - - - - - - - -
      </AppText>
    </View>
  );
}

function ChevronRow({
  icon,
  iconColor = MUTED,
  title,
  subtitle,
  trailing,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  iconColor?: string;
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  onPress?: () => void;
}) {
  const content = (
    <View style={styles.chevronRow}>
      <View style={styles.chevronIconWrap}>
        <Ionicons name={icon} size={18} color={iconColor} />
      </View>
      <View style={styles.chevronTextWrap}>
        <CheckoutText style={styles.chevronTitle}>{title}</CheckoutText>
        {subtitle ? (
          <CheckoutText style={styles.chevronSub} numberOfLines={2}>
            {subtitle}
          </CheckoutText>
        ) : null}
      </View>
      {trailing ?? <Ionicons name="chevron-forward" size={18} color="#C4C4C4" />}
    </View>
  );
  if (!onPress) return content;
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.75}>
      {content}
    </TouchableOpacity>
  );
}

function DeliveryOtpBanner({ otp, label = "Delivery OTP" }: { otp: string; label?: string }) {
  return (
    <View style={styles.otpBanner}>
      <View style={styles.otpRow}>
        <View style={styles.otpLeft}>
          <Ionicons name="shield-checkmark-outline" size={17} color={MINT_DARK} />
          <CheckoutText style={styles.otpLabel} numberOfLines={1}>
            {label}
          </CheckoutText>
        </View>
        <CheckoutText style={styles.otpValue} numberOfLines={1}>
          {otp}
        </CheckoutText>
      </View>
    </View>
  );
}

export function FoodLiveTrackingScreen({
  order,
  tracking,
  eta = null,
  etaMinutes,
  merchantDelayed = false,
  etaUpdated = false,
  etaContextLabel = null,
  onBack,
  onOpenHelp,
  onOpenMerchant,
  onOrderCancelled,
  onCancelFlowChange,
}: FoodLiveTrackingScreenProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const isDiscoveryDark = useDiscoveryLayout();
  const setStatusBarBackground = useScreenChromeStore((s) => s.setStatusBarBackground);
  const resetStatusBarBackground = useScreenChromeStore((s) => s.resetStatusBarBackground);

  useFocusEffect(
    useCallback(() => {
      setStatusBarBackground(HEADER_GREEN, "light");
      return () => resetStatusBarBackground();
    }, [setStatusBarBackground, resetStatusBarBackground])
  );

  // While this screen is focused, refresh order status often so accept/prep
  // headlines update instantly even if a WS status event was missed. With healthy
  // order-state push (W10-01) every status change already triggers a refetch, so
  // only the on-focus refresh remains.
  const orderPushHealthy = useOrderStatePushHealthy();
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const tick = () => {
        if (cancelled) return;
        void queryClient.invalidateQueries({ queryKey: ["order", order.orderId] });
      };
      tick();
      const every = foodScreenRefreshTickMs({
        appActive: true,
        screenFocused: true,
        pushHealthy: orderPushHealthy,
      });
      const id = every === false ? null : setInterval(tick, every);
      return () => {
        cancelled = true;
        if (id) clearInterval(id);
      };
    }, [queryClient, order.orderId, orderPushHealthy])
  );

  /** Device clock for the "restaurant is reviewing" sentence. Not the ETA clock. */
  const [acceptWaitNow, setAcceptWaitNow] = useState(() => Date.now());
  const [mapFullscreen, setMapFullscreen] = useState(false);
  const [mapRefitNonce, setMapRefitNonce] = useState(0);
  const [itemsExpanded, setItemsExpanded] = useState(false);
  const [customizationItem, setCustomizationItem] = useState<OrderDetailLineItem | null>(null);
  const [refreshingEta, setRefreshingEta] = useState(false);
  const [refreshAckVisible, setRefreshAckVisible] = useState(false);
  const refreshAckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alternateContactFlowRef = useRef<AlternateContactFlowRef>(null);
  const [cancelSheetVisible, setCancelSheetVisible] = useState(false);
  const [tipSheetVisible, setTipSheetVisible] = useState(false);
  const [cookingSheetVisible, setCookingSheetVisible] = useState(false);
  const [deliveryInstructionSheetVisible, setDeliveryInstructionSheetVisible] = useState(false);
  const [safetySheetVisible, setSafetySheetVisible] = useState(false);
  const [billSheetVisible, setBillSheetVisible] = useState(false);
  const [shareSheetVisible, setShareSheetVisible] = useState(false);
  const [selfPickupNavFix, setSelfPickupNavFix] = useState<{
    latitude: number;
    longitude: number;
    heading: number | null;
    speedMps: number | null;
  } | null>(null);
  const { deliveryInstructionsList, merchantInstructionsList } =
    useStableOrderInstructionLists(order);
  const [deliveryEditLocked, setDeliveryEditLocked] = useState({
    contact: false,
    address: false,
    instructions: false,
  });

  const { data: chatUnread } = usePartnerChatUnread(
    order.orderId,
    Boolean(order.rider)
  );
  const chatUnreadCount = chatUnread?.unreadCount ?? 0;

  const prepDelayBanner = useOrderStore((s) => s.prepDelayBanner);
  const prepDelayBannerMatches =
    !!prepDelayBanner &&
    (prepDelayBanner.orderId === order.orderId ||
      (!!order.formattedOrderId && prepDelayBanner.orderId === order.formattedOrderId));
  const showPrepDelayMarquee =
    prepDelayBannerMatches && prepDelayBanner!.expiresAt > Date.now();
  const prepDelayExtraMinutes =
    prepDelayBannerMatches &&
    prepDelayBanner!.additionalMinutes != null &&
    prepDelayBanner!.additionalMinutes > 0
      ? prepDelayBanner!.additionalMinutes
      : null;

  const orderStatus = normalizeCustomerOrderStatus(order.status);
  const isSelfPickup = isSelfPickupOrder(order);
  /** Assigned delivery partner — hide dashed store↔home preview once true. */
  const hasTrackingFix =
    tracking?.rider?.latitude != null &&
    tracking?.rider?.longitude != null &&
    Number.isFinite(tracking.rider.latitude) &&
    Number.isFinite(tracking.rider.longitude);
  const assignedRider = isFoodRiderAssignedForMap(
    orderStatus,
    order.rider,
    hasTrackingFix,
    eta?.stageAware?.currentStage ??
      (eta?.customer?.contextMessage === "RIDER_PICKING_UP"
        ? "AT_STORE"
        : eta?.customer?.contextMessage === "RIDER_TO_MERCHANT"
          ? "RIDER_TO_MERCHANT"
          : eta?.customer?.contextMessage === "READY_FOR_PICKUP"
            ? "READY_AWAITING_RIDER"
            : null)
  );
  const hasRider = isSelfPickup ? false : assignedRider;
  const riderArrived = isRiderAtCustomerStatus(orderStatus);
  const trackingLive = !isTerminalOrderStatus(orderStatus);
  const trackingPaused = useAppInBackground();
  const deliveryOtpCode = (order.deliveryOtp ?? "").trim();
  const showDeliveryOtp =
    !isSelfPickup && Boolean(deliveryOtpCode) && !isTerminalOrderStatus(orderStatus);

  const restaurantName = order.merchantPublicName ?? order.merchantName ?? "Restaurant";
  const sessionCoords = useLocationStore((s) => s.coords);

  // High-rate GPS while walking/driving to the store for self-pickup navigation.
  useEffect(() => {
    if (!isSelfPickup || !trackingLive || trackingPaused) {
      setSelfPickupNavFix(null);
      return;
    }
    let cancelled = false;
    let sub: Location.LocationSubscription | null = null;
    void (async () => {
      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (!perm.granted) {
          const req = await Location.requestForegroundPermissionsAsync();
          if (!req.granted) return;
        }
        sub = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Highest,
            timeInterval: 1000,
            distanceInterval: 4,
          },
          (pos) => {
            if (cancelled) return;
            const { latitude, longitude, heading, speed } = pos.coords;
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
            setSelfPickupNavFix({
              latitude,
              longitude,
              heading: heading != null && Number.isFinite(heading) && heading >= 0 ? heading : null,
              speedMps: speed != null && Number.isFinite(speed) && speed >= 0 ? speed : null,
            });
          }
        );
      } catch {
        /* location optional — map still shows store */
      }
    })();
    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [isSelfPickup, trackingLive, trackingPaused]);

  const customerLat =
    selfPickupNavFix?.latitude ??
    (sessionCoords?.latitude != null && Number.isFinite(sessionCoords.latitude)
      ? sessionCoords.latitude
      : null);
  const customerLng =
    selfPickupNavFix?.longitude ??
    (sessionCoords?.longitude != null && Number.isFinite(sessionCoords.longitude)
      ? sessionCoords.longitude
      : null);
  const hasCustomerFix =
    customerLat != null &&
    customerLng != null &&
    !(Math.abs(customerLat) < 1e-6 && Math.abs(customerLng) < 1e-6);
  const customerHeading = selfPickupNavFix?.heading ?? null;
  const customerSpeedMps = selfPickupNavFix?.speedMps ?? null;
  const merchantArea = getCompactAddressLine(order.merchantAddress);
  const displayOrderId = order.formattedOrderId ?? order.orderId;
  const bannerUri = toAbsoluteImageUrl(order.merchantBannerUrl);
  const items = order.items ?? [];
  const bill = parseOrderBillFromSnapshot(
    order.billingSnapshot,
    order.totalAmount ?? null,
    order.tipAmount ?? null
  );
  const paymentDisplay = resolveOrderPaymentDisplay(order);
  const billItemTotalFallback = useMemo(
    () => items.reduce((sum, item) => sum + (item.lineTotal ?? item.price * item.quantity), 0),
    [items]
  );
  const deliveryDetails = useMemo(
    () =>
      isSelfPickup
        ? buildOrderSelfPickupDetailsView({ ...order, deliveryInstructionsList })
        : buildOrderDeliveryDetailsView({ ...order, deliveryInstructionsList }),
    [order, deliveryInstructionsList, isSelfPickup]
  );
  const canAddCookingRequest = canAddCookingRequestForOrder(orderStatus, {
    riderReachedPickupAt: order.riderReachedPickupAt,
  });
  const hasAlternateContact = Boolean(order.alternateContactSetAt);
  const canUpdateAlternateContact = canCustomerUpdateAlternateContact(orderStatus);
  const canUpdateDeliveryInstructions = canCustomerUpdateDeliveryInstructions(orderStatus);

  useEffect(() => {
    setDeliveryEditLocked({ contact: false, address: false, instructions: false });
  }, [order.orderId]);

  // Immutable order snapshots + store fallback when pickup was stored as 0/null.
  const storeIdForMap =
    order.merchantPublicStoreId?.trim() ||
    (order.merchantStoreId != null ? String(order.merchantStoreId) : null);
  const { data: mapStore } = useQuery({
    queryKey: ["merchant", storeIdForMap, "tracking-map"],
    queryFn: () => merchantService.getMerchantById(storeIdForMap!),
    enabled: Boolean(storeIdForMap),
    staleTime: 5 * 60 * 1000,
  });
  const {
    deliveryLat,
    deliveryLng,
    pickupLat,
    pickupLng,
  } = resolveOrderTrackingMapSnapshots({
    deliveryLat: order.deliveryLat,
    deliveryLng: order.deliveryLng,
    pickupLat: order.pickupLat,
    pickupLng: order.pickupLng,
    storeLat: mapStore?.latitude ?? null,
    storeLng: mapStore?.longitude ?? null,
    distanceKm: order.distanceKm ?? null,
  });

  const riderLat = tracking?.rider?.latitude ?? null;
  const riderLng = tracking?.rider?.longitude ?? null;
  const riderHeading = tracking?.rider?.headingDegrees ?? null;
  const riderPos =
    riderLat != null && riderLng != null ? { latitude: riderLat, longitude: riderLng } : null;
  const riderUpdatedAtMs = (() => {
    const raw = tracking?.rider?.updatedAt;
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  })();
  const riderSample =
    riderPos && riderUpdatedAtMs > 0
      ? { latitude: riderPos.latitude, longitude: riderPos.longitude, updatedAtMs: riderUpdatedAtMs }
      : riderPos
        ? {
            latitude: riderPos.latitude,
            longitude: riderPos.longitude,
            updatedAtMs: Date.now(),
          }
        : null;

  const mapPhase = getFoodDeliveryMapPhase(orderStatus, {
    riderReachedPickupAt: order.riderReachedPickupAt,
    riderPickedUpAt: order.riderPickedUpAt,
  });
  const waitingAtStore =
    isRiderAtStoreStatus(orderStatus) ||
    Boolean(order.riderReachedPickupAt && mapPhase === "rider_to_pickup");
  const highlightPickupZone = shouldHighlightFoodPickupZone({
    status: orderStatus,
    riderReachedPickupAt: order.riderReachedPickupAt,
    riderPickedUpAt: order.riderPickedUpAt,
    riderLat,
    riderLng,
    pickupLat,
    pickupLng,
  });
  const highlightDropZone = shouldHighlightFoodDropZone({
    status: orderStatus,
    riderPickedUpAt: order.riderPickedUpAt,
    riderLat,
    riderLng,
    dropLat: deliveryLat,
    dropLng: deliveryLng,
  });

  const pickupPoint = useMemo(
    () => ({ latitude: pickupLat, longitude: pickupLng }),
    [pickupLat, pickupLng]
  );
  const dropPoint = useMemo(
    () => ({ latitude: deliveryLat, longitude: deliveryLng }),
    [deliveryLat, deliveryLng]
  );

  const {
    fullRoute,
    remainingRoute,
    preRiderArcRoute,
    connectorRoute,
    routeJoinPoint,
    remainingDistanceM,
    hideRouteLine,
  } = useFoodDeliveryRouteProgress({
    phase: mapPhase,
    rider: riderPos,
    pickup: pickupPoint,
    drop: dropPoint,
    orderId: order.orderId,
    riderArrived,
    riderHeading,
    hasRider,
    trackingLive,
  });

  const riderGpsFix = useMemo(() => {
    if (!hasRider || !riderPos || !trackingLive) return undefined;
    return {
      lat: riderPos.latitude,
      lng: riderPos.longitude,
      headingDeg: riderHeading ?? undefined,
      speedMps: tracking?.rider?.speedMps ?? undefined,
    };
  }, [
    hasRider,
    trackingLive,
    riderPos?.latitude,
    riderPos?.longitude,
    riderHeading,
    tracking?.rider?.speedMps,
  ]);

  const smoothedRider = useSmoothedRiderPosition(
    riderGpsFix,
    resolveSmoothDurationMs(tracking?.rider?.speedMps),
    trackingPaused
  );

  const selfPickupRouteQuery = useQuery({
    queryKey: [
      "self-pickup-route",
      order.orderId,
      customerLat?.toFixed(3),
      customerLng?.toFixed(3),
      pickupLat.toFixed(5),
      pickupLng.toFixed(5),
    ],
    enabled:
      isSelfPickup &&
      hasCustomerFix &&
      Number.isFinite(pickupLat) &&
      Number.isFinite(pickupLng) &&
      !isTerminalOrderStatus(orderStatus),
    staleTime: 60_000,
    queryFn: async () => {
      const route = await getCalculatedRouteCoordinates(
        [
          { latitude: customerLat!, longitude: customerLng! },
          { latitude: pickupLat, longitude: pickupLng },
        ],
        "bike"
      );
      return route?.coordinates ?? [];
    },
  });

  const selfPickupRoadRoute = selfPickupRouteQuery.data ?? [];
  const selfPickupFallbackArc = useMemo(() => {
    if (!isSelfPickup || !hasCustomerFix) return [];
    if (selfPickupRoadRoute.length >= 2) return [];
    return buildPickupDropPreviewArc(
      { latitude: customerLat!, longitude: customerLng! },
      { latitude: pickupLat, longitude: pickupLng }
    );
  }, [
    isSelfPickup,
    hasCustomerFix,
    selfPickupRoadRoute.length,
    customerLat,
    customerLng,
    pickupLat,
    pickupLng,
  ]);
  const selfPickupRouteCoords =
    selfPickupRoadRoute.length >= 2 ? selfPickupRoadRoute : selfPickupFallbackArc;

  const liveEta = useLiveTrackingEtaMinutes({
    eta,
    orderId: order.orderId,
    movementEtaMinutes: null,
    remainingDistanceM,
    mapPhase,
    orderStatus,
    hasRider,
    riderArrived,
    waitingAtStore,
    riderSample,
    accuracyMeters: tracking?.rider?.accuracyMeters ?? null,
    enabled: !isTerminalOrderStatus(orderStatus),
  });
  const displayEtaMinutes = liveEta.minutes ?? etaMinutes;
  const deliveryLiveStatus = buildLiveOrderStatusView({
    status: orderStatus,
    hasRider,
    riderName: order.rider?.name,
    riderReachedPickupAt: order.riderReachedPickupAt,
    prepReadyByAt: order.prepReadyByAt ?? eta?.prep?.readyByAt,
    eta,
    merchantDelayed,
    nowMs: liveEta.nowMs || Date.now(),
  });
  const liveStatus = isSelfPickup
    ? remapSelfPickupLiveStatus(deliveryLiveStatus)
    : deliveryLiveStatus;
  const pickupOtpCode = (order.pickupOtp ?? order.deliveryOtp ?? "").trim();
  const [pinnedSelfPickupOtp, setPinnedSelfPickupOtp] = useState<string | null>(null);
  useEffect(() => {
    if (isSelfPickup && pickupOtpCode) setPinnedSelfPickupOtp(pickupOtpCode);
  }, [isSelfPickup, pickupOtpCode]);
  useEffect(() => {
    setPinnedSelfPickupOtp(null);
  }, [order.orderId]);
  const displaySelfPickupOtp = pickupOtpCode || pinnedSelfPickupOtp || "";
  /** Self-pick-up / takeaway: show pickup OTP for the whole active order. */
  const showPickupOtp =
    isSelfPickup && Boolean(displaySelfPickupOtp) && !isTerminalOrderStatus(orderStatus);
  const waitingForAccept = liveStatus.stage === "ORDER_PLACED";
  useEffect(() => {
    if (!waitingForAccept) return;
    setAcceptWaitNow(Date.now());
    const id = setInterval(() => setAcceptWaitNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [waitingForAccept, order.orderId]);
  const placedWait = waitingForAccept
    ? orderPlacedAcceptWait(order.createdAt, acceptWaitNow)
    : null;
  const awaitingAcceptOverdue = placedWait?.overdue === true;
  const headline = placedWait?.headline || liveStatus.headline;
  const headlineReassurance = placedWait
    ? placedWait.reassurance !== placedWait.pillText
      ? placedWait.reassurance
      : ""
    : liveStatus.reassurance;
  /**
   * `buildLiveOrderStatusView` returns `kitchenDelayed: stage === "PREPARATION_DELAYED"`
   * (live-order-status-engine.ts), so the old second clause — `kitchenDelayed &&
   * (stage === "MERCHANT_PREPARING" || stage === "PREPARATION_DELAYED")` — could
   * never add a case the first clause had not already matched, and its
   * MERCHANT_PREPARING arm was unreachable. Reduced to the one condition that
   * actually decides this; behaviour is unchanged.
   */
  const prepPastPromised = liveStatus.stage === "PREPARATION_DELAYED";
  const showPrepDelayPillSlideshow =
    prepPastPromised && prepDelayExtraMinutes != null;
  const waitingForRider = liveStatus.stage === "WAITING_FOR_RIDER";
  const riderToMerchant =
    liveStatus.stage === "RIDER_TO_MERCHANT" || liveStatus.stage === "AT_STORE";
  /** Sticky: once prep was delayed, keep white header even after ready + rider en route. */
  const everPrepDelayedRef = useRef(false);
  if (
    merchantDelayed ||
    eta?.customer?.merchantDelayed === true ||
    prepPastPromised ||
    showPrepDelayMarquee
  ) {
    everPrepDelayedRef.current = true;
  }
  useEffect(() => {
    everPrepDelayedRef.current = false;
  }, [order.orderId]);
  /**
   * White header: accept overdue, prep delayed, waiting for rider, rider en route
   * after a prior delay, or delivery ETA already past while still on the way.
   * Green when on-time OTW / assigned.
   */
  const deliveryLate = liveStatus.deliveryLate === true;
  const headerLight =
    awaitingAcceptOverdue ||
    prepPastPromised ||
    (!isSelfPickup && waitingForRider) ||
    (!isSelfPickup && deliveryLate) ||
    (!isSelfPickup && riderToMerchant && everPrepDelayedRef.current);
  const headerFg = headerLight ? "#111827" : "#fff";
  const headerFgMuted = headerLight ? "#4B5563" : "rgba(255,255,255,0.88)";
  const headerBg = headerLight ? "#FFFFFF" : HEADER_GREEN;
  /** Nested status card duplicates headline for these stages — pill only. */
  const hideLiveStatusCard =
    liveStatus.stage === "ORDER_PLACED" ||
    liveStatus.stage === "MERCHANT_PREPARING" ||
    liveStatus.stage === "PREPARATION_DELAYED" ||
    liveStatus.stage === "WAITING_FOR_RIDER" ||
    liveStatus.stage === "RIDER_TO_MERCHANT" ||
    liveStatus.stage === "AT_STORE" ||
    liveStatus.stage === "PICKED_UP" ||
    liveStatus.stage === "NEARBY";
  /** Status pill — prefer engine pillText; fall back to live ETA when promise window is past/zero. */
  const etaPillText = (() => {
    if (placedWait) return placedWait.pillText;
    if (isSelfPickup || liveStatus.stage !== "PICKED_UP") return liveStatus.pillText;

    const liveMins =
      displayEtaMinutes != null && displayEtaMinutes > 0
        ? Math.round(displayEtaMinutes)
        : null;
    const promiseMins =
      liveStatus.deliveryAwayMinutes != null && liveStatus.deliveryAwayMinutes > 0
        ? liveStatus.deliveryAwayMinutes
        : null;
    const mins = liveMins ?? promiseMins;
    if (mins != null) {
      const minLabel = mins === 1 ? "min" : "mins";
      if (deliveryLate) return `Arriving in ${mins} ${minLabel} • Slight delay`;
      return `Arriving in ${mins} ${minLabel}`;
    }
    if (deliveryLate) return "Slight delay · Arriving soon";
    return liveStatus.pillText;
  })();

  useEffect(() => {
    setStatusBarBackground(headerBg, headerLight ? "dark" : "light");
  }, [headerBg, headerLight, setStatusBarBackground]);

  const mapRiderLat = smoothedRider?.lat ?? riderLat;
  const mapRiderLng = smoothedRider?.lng ?? riderLng;
  const mapRiderHeading = smoothedRider?.headingDeg ?? riderHeading;

  const prevMapPhaseRef = useRef(mapPhase);

  useEffect(() => {
    if (prevMapPhaseRef.current !== mapPhase) {
      prevMapPhaseRef.current = mapPhase;
      // Phase change (store → customer) may re-fit once so both pins stay on screen.
      // Radar appearance must never drive camera zoom.
      setMapRefitNonce((n) => n + 1);
    }
  }, [mapPhase]);

  const deliveryMapPayload = useMemo<DeliveryMapPayload>(
    () => ({
      pickupLat,
      pickupLng,
      dropLat: deliveryLat,
      dropLng: deliveryLng,
      // Never show rider pin / GPS until a partner is assigned (avoids ghost marker + dashed arc).
      riderLat: hasRider ? mapRiderLat : null,
      riderLng: hasRider ? mapRiderLng : null,
      riderHeading: hasRider ? mapRiderHeading : null,
      riderSpeedMps: hasRider ? tracking?.rider?.speedMps ?? null : null,
      fullRoute: hasRider ? fullRoute : [],
      remainingRoute: hasRider ? remainingRoute : [],
      preRiderArcRoute: hasRider ? undefined : preRiderArcRoute ?? undefined,
      connectorRoute: hasRider ? connectorRoute ?? undefined : undefined,
      routeJoinLat: hasRider ? routeJoinPoint?.latitude ?? null : null,
      routeJoinLng: hasRider ? routeJoinPoint?.longitude ?? null : null,
      hideRouteLine,
      highlightPickupZone: hasRider ? highlightPickupZone : false,
      highlightDropZone: hasRider ? highlightDropZone : false,
      geofenceRadiusM: FOOD_DELIVERY_GEOFENCE_RADIUS_M,
      geofenceProximityM: FOOD_DELIVERY_GEOFENCE_PROXIMITY_M,
      riderArrived,
      mapPhase,
      showPickupMarker: !hasRider || mapPhase === "rider_to_pickup",
      showDropMarker: !hasRider || mapPhase === "rider_to_drop",
      mapPadding: { top: 64, bottom: 64, left: 40, right: 40 },
    }),
    [
      pickupLat,
      pickupLng,
      deliveryLat,
      deliveryLng,
      mapRiderLat,
      mapRiderLng,
      mapRiderHeading,
      riderHeading,
      fullRoute,
      remainingRoute,
      preRiderArcRoute,
      connectorRoute,
      routeJoinPoint,
      hideRouteLine,
      highlightPickupZone,
      highlightDropZone,
      riderArrived,
      mapPhase,
      hasRider,
      tracking?.rider?.speedMps,
    ]
  );

  const selfPickupMapPayload = useMemo<DeliveryMapPayload>(
    () => ({
      // Store = green restaurant pin; customer = drop/home pin + camera follow.
      pickupLat,
      pickupLng,
      dropLat: hasCustomerFix ? customerLat : pickupLat,
      dropLng: hasCustomerFix ? customerLng : pickupLng,
      riderLat: null,
      riderLng: null,
      riderHeading: null,
      fullRoute: selfPickupRouteCoords,
      remainingRoute: selfPickupRouteCoords,
      hideRouteLine: selfPickupRouteCoords.length < 2,
      highlightPickupZone: !isTerminalOrderStatus(orderStatus) && orderStatus !== "ORDER_PLACED",
      highlightDropZone: false,
      geofenceRadiusM: FOOD_DELIVERY_GEOFENCE_RADIUS_M,
      geofenceProximityM: FOOD_DELIVERY_GEOFENCE_PROXIMITY_M,
      riderArrived: false,
      mapPhase: "rider_to_pickup",
      showPickupMarker: true,
      showDropMarker: hasCustomerFix,
      cameraFollow: hasCustomerFix && !isTerminalOrderStatus(orderStatus),
      followLat: hasCustomerFix ? customerLat : null,
      followLng: hasCustomerFix ? customerLng : null,
      followHeading: customerHeading,
      followSpeedMps: customerSpeedMps,
      mapPadding: { top: 64, bottom: 64, left: 40, right: 40 },
    }),
    [
      pickupLat,
      pickupLng,
      hasCustomerFix,
      customerLat,
      customerLng,
      customerHeading,
      customerSpeedMps,
      selfPickupRouteCoords,
      orderStatus,
    ]
  );

  const trackingMapPayload = isSelfPickup ? selfPickupMapPayload : deliveryMapPayload;

  const deliveryMapCenter = useMemo(() => {
    const latitude = (pickupLat + deliveryLat) / 2;
    const longitude = (pickupLng + deliveryLng) / 2;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return { latitude: 22, longitude: 88 };
    }
    return { latitude, longitude };
  }, [pickupLat, pickupLng, deliveryLat, deliveryLng]);

  const trackingMapCenter = useMemo(() => {
    if (!isSelfPickup) return deliveryMapCenter;
    if (hasCustomerFix && Number.isFinite(pickupLat) && Number.isFinite(pickupLng)) {
      return {
        latitude: (customerLat! + pickupLat) / 2,
        longitude: (customerLng! + pickupLng) / 2,
      };
    }
    if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) {
      return deliveryMapCenter;
    }
    return { latitude: pickupLat, longitude: pickupLng };
  }, [
    isSelfPickup,
    deliveryMapCenter,
    hasCustomerFix,
    customerLat,
    customerLng,
    pickupLat,
    pickupLng,
  ]);

  const { data: trackingWeather } = useLocationWeather({
    lat: isSelfPickup ? pickupLat : order.deliveryLat,
    lng: isSelfPickup ? pickupLng : order.deliveryLng,
    enabled: true,
  });

  const itemsPreview = useMemo(() => {
    if (items.length === 0) return "";
    const first = items[0]!;
    const rest = items.length > 1 ? ` +${items.length - 1} more` : "";
    return `${first.quantity} x ${first.name}${rest}`;
  }, [items]);

  const normalizeRiderPhone = useCallback(() => {
    const phone = order.rider?.phone?.replace(/\D/g, "");
    if (!phone) return null;
    return phone.length === 10 ? `+91${phone}` : phone.startsWith("+") ? phone : `+${phone}`;
  }, [order.rider?.phone]);

  const handleShare = useCallback(() => {
    setShareSheetVisible(true);
  }, []);

  useEffect(() => {
    return () => {
      if (refreshAckTimerRef.current) clearTimeout(refreshAckTimerRef.current);
    };
  }, []);

  const showRefreshAck = useCallback(() => {
    setRefreshAckVisible(true);
    if (refreshAckTimerRef.current) clearTimeout(refreshAckTimerRef.current);
    refreshAckTimerRef.current = setTimeout(() => {
      setRefreshAckVisible(false);
      refreshAckTimerRef.current = null;
    }, 2500);
  }, []);

  const handleRefitMap = useCallback(() => {
    setMapRefitNonce((n) => n + 1);
  }, []);

  const openMapFullscreen = useCallback(() => {
    setMapFullscreen(true);
  }, []);

  const closeMapFullscreen = useCallback(() => {
    setMapFullscreen(false);
  }, []);

  useEffect(() => {
    if (!mapFullscreen || Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      closeMapFullscreen();
      return true;
    });
    return () => sub.remove();
  }, [mapFullscreen, closeMapFullscreen]);

  const renderTrackingMap = () => {
    const fullscreen = mapFullscreen;
    const mapControlTop = fullscreen ? insets.top + 12 : 12;
    const mapControlBottom = fullscreen ? Math.max(insets.bottom, 8) + 12 : 16;
    return (
      <>
        <View
          style={
            fullscreen
              ? styles.mapSectionFullscreen
              : [
                  styles.mapSection,
                  showDeliveryOtp || showPickupOtp ? styles.mapSectionFlushBottom : null,
                ]
          }
        >
          <MapboxWebDeliveryMap
            key={order.orderId}
            style={StyleSheet.absoluteFill}
            center={trackingMapCenter}
            payload={trackingMapPayload}
            refitNonce={mapRefitNonce}
          />
        </View>
        <LiveTrackingStatusChip
          hasRiderFix={!isSelfPickup && riderLat != null && riderLng != null}
          style={
            fullscreen
              ? [styles.liveStatusChipFullscreen, { bottom: mapControlBottom + 8 }]
              : styles.liveStatusChip
          }
        />
        <TouchableOpacity
          style={[
            styles.mapControlBtn,
            fullscreen ? styles.mapCloseBtn : styles.mapExpandBtn,
            { top: mapControlTop },
          ]}
          activeOpacity={0.85}
          onPress={fullscreen ? closeMapFullscreen : openMapFullscreen}
          hitSlop={8}
          accessibilityLabel={fullscreen ? "Close full screen map" : "Open full screen map"}
        >
          <MaterialCommunityIcons
            name={fullscreen ? "arrow-collapse" : "arrow-expand"}
            size={18}
            color="#1C1C1C"
          />
        </TouchableOpacity>
        <TouchableOpacity
          style={[
            styles.mapControlBtn,
            fullscreen ? styles.mapLocateBtnFullscreen : styles.mapLocateBtn,
            { bottom: mapControlBottom },
          ]}
          activeOpacity={0.85}
          onPress={handleRefitMap}
          hitSlop={8}
          accessibilityLabel="Center map on route"
        >
          <MaterialCommunityIcons name="crosshairs-gps" size={18} color="#1C1C1C" />
        </TouchableOpacity>
      </>
    );
  };

  const handleRefreshEta = useCallback(async () => {
    setRefreshingEta(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["orderEta", order.orderId] }),
        queryClient.invalidateQueries({ queryKey: ["order", order.orderId] }),
        queryClient.invalidateQueries({ queryKey: ["orderTracking", order.orderId] }),
      ]);
      showRefreshAck();
    } finally {
      setTimeout(() => setRefreshingEta(false), 400);
    }
  }, [queryClient, order.orderId, showRefreshAck]);

  const handleCallRider = useCallback(() => {
    const normalized = normalizeRiderPhone();
    if (!normalized) {
      Alert.alert("Unavailable", "Delivery partner contact is not available yet.");
      return;
    }
    Linking.openURL(`tel:${normalized}`).catch(() => {
      Alert.alert("Could not open dialer", "Please try again.");
    });
  }, [normalizeRiderPhone]);

  const handleMessageRider = useCallback(() => {
    router.push({
      pathname: "/orders/partner-chat",
      params: {
        orderId: order.orderId,
        partnerName: order.rider?.name ?? "Delivery partner",
        restaurantName,
        ...(order.rider?.phone ? { partnerPhone: order.rider.phone } : {}),
        ...(order.rider?.photoUrl ? { partnerPhoto: order.rider.photoUrl } : {}),
      },
    });
  }, [router, order.orderId, order.rider, restaurantName]);

  const handleCancelOrder = useCallback(() => {
    setCancelSheetVisible(true);
  }, []);

  const handleEditContact = useCallback(() => {
    if (deliveryEditLocked.contact || hasAlternateContact || !canUpdateAlternateContact) return;
    alternateContactFlowRef.current?.open();
  }, [deliveryEditLocked.contact, hasAlternateContact, canUpdateAlternateContact]);

  const handleChangeAddress = useCallback(() => {
    if (deliveryEditLocked.address) return;
    setDeliveryEditLocked((prev) => ({ ...prev, address: true }));
    Alert.alert(
      "Change delivery address",
      "Contact support if you need to update the delivery address for this order.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Get help", onPress: onOpenHelp },
      ]
    );
  }, [deliveryEditLocked.address, onOpenHelp]);

  const handleOpenDeliveryInstructions = useCallback(() => {
    if (!canUpdateDeliveryInstructions) {
      Alert.alert(
        "Instructions update closed",
        "Delivery instructions can no longer be updated for this order."
      );
      return;
    }
    if (deliveryEditLocked.instructions) return;
    setDeliveryInstructionSheetVisible(true);
  }, [canUpdateDeliveryInstructions, deliveryEditLocked.instructions]);

  const handleGetPickupDirections = useCallback(() => {
    if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) {
      Alert.alert("Directions unavailable", "Restaurant location is not available yet.");
      return;
    }
    const origin =
      sessionCoords?.latitude != null &&
      sessionCoords?.longitude != null &&
      Number.isFinite(sessionCoords.latitude) &&
      Number.isFinite(sessionCoords.longitude)
        ? { lat: sessionCoords.latitude, lng: sessionCoords.longitude }
        : undefined;
    void openGoogleMapsNavigation({
      destination: { lat: pickupLat, lng: pickupLng },
      origin,
      destinationLabel: restaurantName,
      mode: "directions",
    });
  }, [pickupLat, pickupLng, sessionCoords, restaurantName]);

  const handleCallRestaurant = useCallback(() => {
    const digits = order.merchantPhone?.replace(/\D/g, "") ?? "";
    if (!digits) {
      onOpenMerchant();
      return;
    }
    const tel = digits.length === 10 ? `+91${digits}` : digits.startsWith("+") ? digits : `+${digits}`;
    void Linking.openURL(`tel:${tel}`);
  }, [order.merchantPhone, onOpenMerchant]);

  const handleCookingRequestAdded = useCallback(
    (nextList: string[]) => {
      queryClient.setQueryData<OrderDetail>(["order", order.orderId], (prev) =>
        prev ? { ...prev, merchantInstructionsList: nextList } : prev
      );
      void queryClient.invalidateQueries({ queryKey: ["order", order.orderId] });
    },
    [queryClient, order.orderId]
  );

  const deliveryInstructionAddressLine = useMemo(() => {
    const parts = [
      deliveryDetails.addressTitle,
      deliveryDetails.addressLine,
    ].filter(Boolean);
    return parts.join("\n") || order.deliveryAddress?.trim() || "Delivery address";
  }, [deliveryDetails.addressTitle, deliveryDetails.addressLine, order.deliveryAddress]);

  const handleSaveDeliveryInstructions = useCallback(
    async (instructions: string[]) => {
      const res = await orderService.updateDeliveryInstructions(order.orderId, instructions);
      queryClient.setQueryData<OrderDetail>(["order", order.orderId], (prev) =>
        prev ? { ...prev, deliveryInstructionsList: res.deliveryInstructionsList } : prev
      );
      setDeliveryEditLocked((prev) => ({ ...prev, instructions: true }));
      void queryClient.invalidateQueries({ queryKey: ["order", order.orderId] });
    },
    [order.orderId, queryClient]
  );

  const handleTipPaid = useCallback(
    (amount: number) => {
      void queryClient.invalidateQueries({ queryKey: ["order", order.orderId] });
      void queryClient.invalidateQueries({ queryKey: ["my-orders"] });
    },
    [queryClient, order.orderId]
  );

  const existingTip = order.tipAmount != null && order.tipAmount > 0 ? order.tipAmount : 0;
  const paymentMethodLabel = paymentDisplay.compactLabel;
  const riderName = order.rider?.name?.trim() || "Delivery partner";
  const riderFirstName = riderName.split(" ")[0] ?? riderName;
  const riderPhotoUri = toAbsoluteImageUrl(order.rider?.photoUrl);
  const riderRating =
    order.rider?.rating != null && Number.isFinite(order.rider.rating)
      ? order.rider.rating.toFixed(1)
      : null;
  const headerTopPadding =
    (insets.top > 0 ? insets.top : DEFAULT_STATUS_BAR_HEIGHT) + STATUS_BAR_TO_HEADER_GAP;

  const showOtpStrip = showPickupOtp || showDeliveryOtp;
  const mapInScroll = !mapFullscreen;
  /** OTP sticks under the mint header once the map scrolls away. */
  const otpStickyIndex = showOtpStrip ? (mapInScroll ? 1 : 0) : null;

  return (
    <View style={styles.screen}>
      <StatusBar
        style={headerLight ? "dark" : "light"}
        backgroundColor={headerBg}
        hidden={mapFullscreen}
      />

      <LinearGradient
        colors={[headerBg, headerBg]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={[
          styles.heroHeader,
          { paddingTop: headerTopPadding, backgroundColor: headerBg },
          headerLight ? styles.heroHeaderLight : null,
        ]}
      >
        <View style={styles.heroTopRow}>
          <TouchableOpacity onPress={onBack} hitSlop={12} style={styles.heroSideBtnLeft}>
            <Ionicons name="arrow-back" size={22} color={headerFg} />
          </TouchableOpacity>
          <CheckoutText style={[styles.heroRestaurant, { color: headerFgMuted }]} numberOfLines={1}>
            {restaurantName}
          </CheckoutText>
          <TouchableOpacity onPress={handleShare} hitSlop={12} style={styles.heroSideBtnRight}>
            <Ionicons name="share-social-outline" size={22} color={headerFg} />
          </TouchableOpacity>
        </View>

        <CheckoutText style={[styles.heroHeadline, { color: headerFg }]}>{headline}</CheckoutText>
        {!prepPastPromised && headlineReassurance ? (
          <CheckoutText style={[styles.heroReassurance, { color: headerFgMuted }]}>
            {headlineReassurance}
          </CheckoutText>
        ) : null}

        {/* Prep / placed: headline + pill only — no nested duplicate status card */}
        {!hideLiveStatusCard && liveStatus.layers.length > 0 ? (
          <View style={[styles.liveStatusCard, headerLight ? styles.liveStatusCardLight : null]}>
            {liveStatus.layers.map((layer, idx) => (
              <View key={layer.key}>
                {idx > 0 ? (
                  <View
                    style={[
                      styles.liveStatusDivider,
                      headerLight ? styles.liveStatusDividerLight : null,
                    ]}
                  />
                ) : null}
                <View style={styles.liveStatusLayer}>
                  <CheckoutText style={styles.liveStatusEmoji}>{layer.emoji}</CheckoutText>
                  <View style={styles.liveStatusTextCol}>
                    <CheckoutText style={[styles.liveStatusTitle, { color: headerFg }]}>
                      {layer.title}
                    </CheckoutText>
                    {layer.subtitle ? (
                      <CheckoutText style={[styles.liveStatusSubtitle, { color: headerFgMuted }]}>
                        {layer.subtitle}
                      </CheckoutText>
                    ) : null}
                  </View>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.etaPillRow}>
          <View style={styles.etaPillInner}>
            {showPrepDelayPillSlideshow ? (
              <PrepDelayStatusPillSlideshow
                followUpText={etaPillText}
                extraMinutes={prepDelayExtraMinutes!}
                light={headerLight}
                textColor={headerFg}
                chipStyle={[
                  styles.etaPillChipBase,
                  { maxWidth: ETA_PILL_MAX_WIDTH },
                  headerLight ? styles.etaPillChipLight : null,
                ]}
                textStyle={headerLight ? { color: headerFg } : styles.etaPillText}
              />
            ) : (
              <View
                style={[
                  styles.etaPill,
                  styles.etaPillChipBase,
                  { maxWidth: ETA_PILL_MAX_WIDTH },
                  headerLight ? styles.etaPillChipLight : null,
                ]}
              >
                <CheckoutText
                  style={[styles.etaPillText, headerLight ? { color: headerFg } : null]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {etaPillText}
                </CheckoutText>
              </View>
            )}
            <TouchableOpacity
              style={[
                styles.etaRefreshBtn,
                styles.etaPillChipBase,
                headerLight ? styles.etaPillChipLight : null,
              ]}
              onPress={() => void handleRefreshEta()}
              activeOpacity={0.85}
            >
              {refreshingEta ? (
                <ActivityIndicator size="small" color={headerLight ? headerFg : "#fff"} />
              ) : (
                <Ionicons name="refresh" size={18} color={headerLight ? headerFg : "#fff"} />
              )}
            </TouchableOpacity>
          </View>
          {refreshAckVisible ? (
            <CheckoutText style={[styles.refreshAckText, { color: headerFgMuted }]}>
              Just refreshed now
            </CheckoutText>
          ) : null}
        </View>
      </LinearGradient>

      {mapFullscreen ? (
        <View style={styles.mapOverlayHost} collapsable={false}>
          {renderTrackingMap()}
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{
          // Extra room so Cancel / last card can scroll fully above the home indicator.
          paddingBottom: Math.max(insets.bottom, 12) + 56,
        }}
        showsVerticalScrollIndicator={false}
        nestedScrollEnabled
        scrollEnabled={!mapFullscreen}
        stickyHeaderIndices={otpStickyIndex != null ? [otpStickyIndex] : undefined}
      >
        {mapInScroll ? (
          <View style={styles.mapWrap} collapsable={false}>
            {renderTrackingMap()}
          </View>
        ) : null}

        {showOtpStrip ? (
          <View style={styles.otpStickyHost} collapsable={false}>
            {showPickupOtp ? (
              <>
                <DeliveryOtpBanner otp={displaySelfPickupOtp} label="Pickup OTP" />
                <SelfPickupOtpShareMarquee />
              </>
            ) : null}
            {showDeliveryOtp ? <DeliveryOtpBanner otp={deliveryOtpCode} /> : null}
          </View>
        ) : null}

        <View style={styles.cardsSection}>
        {showPrepDelayMarquee ? (
          <PrepDelayMarqueeBanner message={prepDelayBanner!.message} />
        ) : null}

        {trackingWeather?.showChip ? (
          <View style={styles.weatherChipWrap}>
            <WeatherStatusChip weather={trackingWeather} variant="inline" />
          </View>
        ) : null}

        {!isSelfPickup && order.rider ? (
          <DeliveryPartnerTrackingCard
            riderName={riderName}
            riderFirstName={riderFirstName}
            riderPhotoUri={riderPhotoUri}
            riderRating={riderRating}
            deliveredOrdersCount={order.rider.deliveredOrdersCount}
            chatUnreadCount={chatUnreadCount}
            existingTipAmount={existingTip}
            onMessage={handleMessageRider}
            onCall={handleCallRider}
            onTipPreset={() => setTipSheetVisible(true)}
            onSafetyPress={() => setSafetySheetVisible(true)}
          />
        ) : null}

        <OrderDeliveryDetailsCard
          {...deliveryDetails}
          editDisabled={{
            contact:
              deliveryEditLocked.contact || hasAlternateContact || !canUpdateAlternateContact,
            address: deliveryEditLocked.address,
            instructions: deliveryEditLocked.instructions || !canUpdateDeliveryInstructions,
          }}
          onEditContact={handleEditContact}
          onEditAddress={isSelfPickup ? undefined : handleChangeAddress}
          onEditInstructions={isSelfPickup ? undefined : handleOpenDeliveryInstructions}
          onGetDirections={isSelfPickup ? handleGetPickupDirections : undefined}
          showViewMapBox={isSelfPickup}
          mapLat={isSelfPickup ? pickupLat : null}
          mapLng={isSelfPickup ? pickupLng : null}
          footerBannerText={
            isSelfPickup ? "Please go to the store to pick up your order." : null
          }
          otp={null}
          otpLabel={isSelfPickup ? "Pickup OTP" : "Delivery OTP"}
        />

        <OrderRestaurantCard
          restaurantName={restaurantName}
          merchantArea={merchantArea}
          bannerUri={bannerUri}
          displayOrderId={displayOrderId}
          items={items}
          itemsExpanded={itemsExpanded}
          itemsPreview={itemsPreview}
          merchantInstructionsList={merchantInstructionsList}
          canAddCookingRequest={canAddCookingRequest}
          onToggleItems={() => setItemsExpanded((v) => !v)}
          onCallRestaurant={handleCallRestaurant}
          onOpenCookingRequest={() => setCookingSheetVisible(true)}
          itemHasCustomizations={orderItemHasCustomizations}
          onItemPress={(lineItem) => setCustomizationItem(lineItem)}
        />

        <SectionCard>
          <TouchableOpacity
            style={styles.billCompactRow}
            onPress={() => setBillSheetVisible(true)}
            activeOpacity={0.85}
          >
            <Ionicons name="wallet-outline" size={18} color={MUTED} />
            <View style={styles.billCompactTextCol}>
              <CheckoutText style={styles.billCompactLabel}>Paid via {paymentMethodLabel}</CheckoutText>
              {paymentDisplay.gatiCashAmount > 0.005 && paymentDisplay.cashinAmount <= 0.005 ? (
                <CheckoutText style={styles.billGatiCashHint}>100% GatiCash</CheckoutText>
              ) : null}
            </View>
            <CheckoutText style={styles.billCompactValue}>
              {formatMoney(paymentDisplay.totalPaid)}
            </CheckoutText>
            <Ionicons name="chevron-forward" size={16} color="#C4C4C4" />
          </TouchableOpacity>
        </SectionCard>

        <SectionCard>
          <ChevronRow
            icon="help-buoy-outline"
            iconColor={MINT}
            title="Need help with your order?"
            subtitle="Get help & support"
            onPress={onOpenHelp}
          />
          <DashedDivider />
          <ChevronRow
            icon="bag-remove-outline"
            iconColor={MUTED}
            title="Cancel order"
            onPress={handleCancelOrder}
          />
        </SectionCard>
        </View>
      </ScrollView>

      <OrderItemCustomizationModal
        visible={customizationItem != null}
        item={customizationItem}
        onClose={() => setCustomizationItem(null)}
      />

      <FoodOrderCancelSheet
        visible={cancelSheetVisible}
        order={order}
        onClose={() => setCancelSheetVisible(false)}
        onOpenHelp={onOpenHelp}
        onOpenChat={handleMessageRider}
        onCancelled={onOrderCancelled}
        onCancelFlowChange={onCancelFlowChange}
        chatEnabled={hasRider}
        showPartnerChat={!isSelfPickup}
      />

      {order.rider && existingTip <= 0 ? (
        <FoodOrderTipSheet
          visible={tipSheetVisible}
          orderId={order.orderId}
          partnerName={riderName}
          partnerPhotoUri={riderPhotoUri}
          paymentMethodLabel={paymentMethodLabel}
          existingTipAmount={existingTip}
          onClose={() => setTipSheetVisible(false)}
          onTipPaid={handleTipPaid}
        />
      ) : null}

      <CookingRequestBottomSheet
        visible={cookingSheetVisible}
        orderId={order.orderId}
        restaurantName={restaurantName}
        existingInstructions={merchantInstructionsList}
        onClose={() => setCookingSheetVisible(false)}
        onAdded={handleCookingRequestAdded}
      />

      <DeliveryPartnerInstructionSheet
        visible={deliveryInstructionSheetVisible}
        onClose={() => setDeliveryInstructionSheetVisible(false)}
        addressLine={deliveryInstructionAddressLine}
        initialInstructions={deliveryInstructionsList}
        onSave={handleSaveDeliveryInstructions}
        dark={isDiscoveryDark}
      />

      <DeliveryPartnerSafetyBottomSheet
        visible={safetySheetVisible}
        onClose={() => setSafetySheetVisible(false)}
      />

      <OrderBillBreakdownSheet
        visible={billSheetVisible}
        onClose={() => setBillSheetVisible(false)}
        bill={bill}
        paymentMethodLabel={paymentMethodLabel}
        paymentLines={paymentDisplay.lines}
        itemTotalFallback={billItemTotalFallback}
      />

      <RideTripShareSheet
        visible={shareSheetVisible}
        orderId={order.orderId}
        shareKind="food"
        onClose={() => setShareSheetVisible(false)}
      />

      <AlternateContactFlow
        ref={alternateContactFlowRef}
        orderId={order.orderId}
        hasAlternateContact={hasAlternateContact}
        canUpdateAlternateContact={canUpdateAlternateContact}
        onSuccess={() => setDeliveryEditLocked((prev) => ({ ...prev, contact: true }))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: PAGE_BG },
  heroHeader: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    zIndex: 10,
    // Keep above the map without a drop-shadow edge (reads as overlap).
    elevation: 0,
    overflow: "hidden",
  },
  heroHeaderLight: {
    backgroundColor: "#FFFFFF",
    borderBottomWidth: 0,
    // No bottom shadow — otherwise the white header looks like it overlaps the map.
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  heroTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 36,
    marginBottom: 4,
    position: "relative",
  },
  heroSideBtnLeft: {
    position: "absolute",
    left: 0,
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  heroSideBtnRight: {
    position: "absolute",
    right: 0,
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  heroRestaurant: {
    maxWidth: "68%",
    textAlign: "center",
    fontSize: 12,
    fontWeight: "600",
    color: "rgba(255,255,255,0.95)",
  },
  heroHeadline: {
    fontSize: 22,
    fontWeight: "800",
    color: "#fff",
    lineHeight: 27,
    textAlign: "center",
    letterSpacing: -0.2,
    marginBottom: 12,
    paddingHorizontal: 2,
  },
  heroReassurance: {
    fontSize: 12,
    fontWeight: "500",
    color: "rgba(255,255,255,0.88)",
    textAlign: "center",
    marginBottom: 10,
    paddingHorizontal: 8,
    lineHeight: 16,
  },
  liveStatusCard: {
    alignSelf: "stretch",
    backgroundColor: "rgba(0,0,0,0.18)",
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  liveStatusCardLight: {
    backgroundColor: "#F3F4F6",
    borderColor: "#E5E7EB",
  },
  liveStatusLayer: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  liveStatusEmoji: {
    fontSize: 16,
    lineHeight: 20,
    marginTop: 1,
  },
  liveStatusTextCol: {
    flex: 1,
    minWidth: 0,
  },
  liveStatusTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: "#fff",
    lineHeight: 18,
  },
  liveStatusSubtitle: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: "500",
    color: "rgba(255,255,255,0.85)",
    lineHeight: 16,
  },
  liveStatusDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.22)",
    marginVertical: 8,
  },
  liveStatusDividerLight: {
    backgroundColor: "#D1D5DB",
  },
  etaPillRow: {
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  etaPillInner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    alignSelf: "center",
  },
  etaPillChipBase: {
    backgroundColor: ETA_CHIP_BG,
    borderWidth: 1,
    borderColor: ETA_CHIP_BORDER,
    overflow: "hidden",
  },
  etaPillChipLight: {
    backgroundColor: "#F3F4F6",
    borderColor: "#D1D5DB",
  },
  etaPill: {
    height: ETA_CHIP_HEIGHT,
    maxHeight: ETA_CHIP_HEIGHT,
    paddingHorizontal: 14,
    paddingVertical: 0,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    flexShrink: 1,
  },
  etaPillText: {
    fontSize: 12,
    fontWeight: "600",
    color: "#fff",
    lineHeight: 16,
    textAlign: "center",
  },
  etaRefreshBtn: {
    width: ETA_CHIP_HEIGHT,
    height: ETA_CHIP_HEIGHT,
    borderRadius: ETA_CHIP_RADIUS,
    alignItems: "center",
    justifyContent: "center",
  },
  refreshAckText: {
    marginTop: 5,
    fontSize: 11,
    fontWeight: "500",
    color: "rgba(255,255,255,0.88)",
    textAlign: "center",
  },
  mapWrap: {
    position: "relative",
  },
  mapOverlayHost: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 40,
    elevation: 40,
    backgroundColor: "#E5E7EB",
  },
  liveStatusChip: {
    position: "absolute",
    left: 12,
    right: 56,
    bottom: 16,
    zIndex: 4,
  },
  liveStatusChipFullscreen: {
    position: "absolute",
    left: 12,
    right: 56,
    zIndex: 4,
  },
  mapSection: {
    height: MAP_HEIGHT,
    backgroundColor: "#E5E7EB",
    borderBottomLeftRadius: MAP_CORNER_RADIUS,
    borderBottomRightRadius: MAP_CORNER_RADIUS,
    overflow: "hidden",
  },
  mapSectionFullscreen: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#E5E7EB",
    overflow: "hidden",
  },
  mapSectionFlushBottom: {
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  mapControlBtn: {
    position: "absolute",
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
    elevation: 3,
    zIndex: 2,
  },
  mapExpandBtn: { right: 12 },
  mapCloseBtn: { right: 12 },
  mapLocateBtn: { right: 12 },
  mapLocateBtnFullscreen: { right: 12 },
  mapLoading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#EEF2F0",
  },
  scroll: { flex: 1 },
  /** Sticky OTP strip — solid fill so cards scroll underneath cleanly. */
  otpStickyHost: {
    backgroundColor: GatiMitraColors.mintSoft,
    zIndex: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(16, 120, 80, 0.16)",
  },
  cardsSection: {
    paddingHorizontal: 14,
    paddingTop: 8,
  },
  weatherChipWrap: { marginTop: 8, marginBottom: 4, alignItems: "flex-start" },
  card: {
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 14,
    marginTop: 12,
    borderWidth: 1,
    borderColor: BORDER,
  },
  dashedDividerWrap: { marginVertical: 10, overflow: "hidden" },
  dashedDivider: { fontSize: 10, color: "#E5E7EB", letterSpacing: 1 },
  chevronRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  chevronIconWrap: { width: 24, alignItems: "center" },
  chevronTextWrap: { flex: 1 },
  chevronTitle: { fontSize: 14, fontWeight: "600", color: TEXT },
  chevronSub: { fontSize: 12, color: MUTED, marginTop: 3, lineHeight: 17 },
  billCompactRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  billCompactTextCol: {
    flex: 1,
    minWidth: 0,
  },
  billCompactLabel: { fontSize: 13, color: MUTED, textTransform: "capitalize" },
  billGatiCashHint: {
    marginTop: 2,
    fontSize: 11,
    fontWeight: "600",
    color: MINT,
  },
  billCompactValue: { fontSize: 14, fontWeight: "700", color: TEXT },
  otpBanner: {
    backgroundColor: GatiMitraColors.mintSoft,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  otpRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 32,
  },
  otpLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  otpLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: MINT_DARK,
    flexShrink: 1,
  },
  otpValue: {
    fontSize: 22,
    fontWeight: "900",
    color: MINT_DARK,
    letterSpacing: 2,
    flexShrink: 0,
  },
});
