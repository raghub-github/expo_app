/**
 * GatiMitra Checkout — premium, production-level food delivery experience.
 * Single compact header, order summary with thumbnails, delivery card, coupons,
 * bill summary, optional contributions (tip + donation), inline payment, Place Order CTA.
 * No COD. No duplicate headers. All data backend-driven.
 */

import React, { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  View,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Share,
  TextInput,
  Pressable,
  Modal,
  BackHandler,
  Platform,
  Alert,
  useWindowDimensions,
  Dimensions,
  KeyboardAvoidingView,
  Animated as RNAnimated,
  StatusBar as RNStatusBar,
  InteractionManager,
} from "react-native";
import { Image } from "expo-image";
import * as Location from "expo-location";
import * as Contacts from "expo-contacts";
import { useRouter, useFocusEffect } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { checkoutRulesetPollMs } from "@/lib/screenPollCadence";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppSafeAreaInsets } from "@/hooks/useAppSafeAreaInsets";
import { resolveTabBarBottomInset } from "@/constants/layout";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import Animated, { Easing, FadeIn, FadeInDown, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { keepPreviousData, useQuery, useQueries, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCartStore, type CartItem } from "@/store/cartStore";
import { useLocationStore, getDeviceLocationReadiness } from "@/store/locationStore";
import { LegalFooter, LegalLink } from "@/components/LegalLinks";
import { BrandingFooter } from "@/components/BrandingFooter";
import { useOrderStore } from "@/store/orderStore";
import { useStoreStatusStore } from "@/store/storeStatusStore";
import { useEnsureStoreLiveStatus } from "@/hooks/useEnsureStoreLiveStatus";
import { orderService } from "@/services/order.service";
import { billingService, type BillingLine, type CalculateBillResponse } from "@/services/billing.service";
import { previewEtaRange, formatEtaRange } from "@/lib/etaPreview";
import { useLocationWeather } from "@/hooks/useLocationWeather";
import { applyWeatherToEtaRange } from "@/services/weather.service";
import { paymentService } from "@/services/payment.service";
import { addressService, type Address } from "@/services/address.service";
import { shareAddressViaLink } from "@/services/addressShare.service";
import { profileService } from "@/services/profile.service";
import { RazorpayCheckoutModal, type RazorpayPaymentResult, type RazorpayOrderParams } from "@/components/RazorpayCheckoutModal";
import { CheckoutDeliveryTypeToggle } from "@/components/checkout/CheckoutDeliveryTypeToggle";
import { CheckoutRiderUnavailableBanner } from "@/components/checkout/CheckoutRiderUnavailableBanner";
import { CheckoutTakeawayConfirmModal } from "@/components/checkout/CheckoutTakeawayConfirmModal";
import { CheckoutAlmostThereModal } from "@/components/checkout/CheckoutAlmostThereModal";
import { CheckoutPayUsingButton } from "@/components/checkout/CheckoutPayUsingButton";
import { CheckoutPaymentMethodsSheet } from "@/components/checkout/CheckoutPaymentMethodsSheet";
import { CheckoutUpiQrPayModal } from "@/components/checkout/CheckoutUpiQrPayModal";
import {
  DEFAULT_PAY_INSTRUMENT,
  ensureUpiQrAndCollectVisible,
  FALLBACK_PAY_METHODS,
  isOpenCheckoutPayInstrument,
  isPayableCheckoutPaymentMethod,
  orderPayloadPaymentMethod,
  pickDefaultCheckoutPayInstrument,
  toRazorpayCheckoutMethod,
  type CheckoutPayMethodItem,
  type CheckoutPayMethodsResponse,
} from "@/lib/razorpayPaymentMethods";
import {
  CheckoutPaymentStatusSheet,
  type CheckoutPaymentStatusPhase,
} from "@/components/checkout/CheckoutPaymentStatusSheet";
import { openUpiApp } from "@/lib/openUpiApp";
import { useCheckoutPaymentFailureStore, presentCheckoutPaymentFailure } from "@/store/checkoutPaymentFailureStore";
import { DietIndicator } from "@/components/store/DietIndicator";
import { resolveItemDiet } from "@/lib/itemDiet";
import { merchantService, type MerchantSummary, type MenuItem } from "@/services/merchant.service";
import { formatMenuOptionDisplayName, formatMenuPortionLabel } from "@/lib/format-menu-portion-label";
import { ItemCustomizationSheet } from "@/components/ItemCustomizationSheet";
import { GatiMitraColors } from "@/constants/gatimitra";
import { resolveCheckoutHeaderTopPadding } from "@/lib/checkoutHeaderInset";
import { GMSkeleton } from "@/components/ShimmerSkeleton";
import { haversineKm, SERVICE_RADIUS_KM } from "@/lib/billSummary";
import { formatMerchantDistanceKm } from "@/lib/merchantDistance";
import { useStoreDeliveryQuote } from "@/hooks/useStoreDeliveryQuote";
import { findMerchantSummaryInCache } from "@/lib/prefetchMerchantDetail";
import { matchSavedAddressIdNearCoords } from "@/lib/deliveryDropResolution";
import {
  buildDeliveryInstructionsList,
  parseDeliveryInstructionsList,
} from "@/lib/delivery-instructions";
import { seedOrderDetailCache } from "@/lib/orderDetailCache";
import {
  persistPendingCheckoutPayment,
  peekPendingCheckoutPayment,
  clearPendingCheckoutPayment,
} from "@/lib/pendingCheckoutPayment";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { reverseGeocode } from "@/services/location.service";
import { checkDispatchServiceability } from "@/services/geoServices.service";
import { subscribeRiderOnlineCheckSignal } from "@/hooks/useRiderOnlineCheckRealtime";
import { getStoreDeliveryQuote, type StoreDeliveryQuote } from "@/services/distance.service";
import { checkoutRouterBack } from "@/lib/safeRouterBack";
import { evaluateCartCheckoutEligibility } from "@/lib/cartCheckoutGate";
import { useCartCheckoutGateStore } from "@/store/cartCheckoutGateStore";
import { useCheckoutPresentation } from "@/lib/checkoutPresentation";
import { useCheckoutSheetStore } from "@/store/checkoutSheetStore";
import { isNetworkError, getNetworkErrorMessage } from "@/utils/networkError";
import {
  getCheckoutBillStatusMessage,
  isCanceledRequestError,
  isTimeoutError,
} from "@/lib/checkoutBillStatus";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useAnimatedCount } from "@/hooks/useAnimatedCount";
import { CouponApplyCelebration } from "@/components/checkout/CouponApplyCelebration";
import { CouponAvailableBottomSheet } from "@/components/checkout/CouponAvailableBottomSheet";
import { BillSummarySheet } from "@/components/checkout/BillSummarySheet";
import { CheckoutText } from "@/components/checkout/CheckoutText";
import { RecentlyRemovedSection } from "@/components/cart/RecentlyRemovedSection";
import { useRecentlyRemovedStore } from "@/store/recentlyRemovedStore";
import { AnimatedRupeeAmount } from "@/components/checkout/AnimatedRupeeAmount";
import { CheckoutGatiCashWalletBar } from "@/components/checkout/CheckoutGatiCashWalletBar";
import { CheckoutMissedOfferWalletCard } from "@/components/checkout/CheckoutMissedOfferWalletCard";
import { MissedOfferUnlockSheet } from "@/components/checkout/MissedOfferUnlockSheet";
import { MissedOfferWalletCelebration } from "@/components/checkout/MissedOfferWalletCelebration";
import {
  resolveMissedOfferWalletCompensation,
  missedOfferKeyForCandidate,
  listMissedOfferWalletCandidates,
  isMerchantPrecisionOfferBlockedFromGatiCash,
  liveUnlockGapInr,
  type MissedOfferWalletCompensation,
} from "@/lib/checkout-missed-offer-wallet";
import {
  DonateWithBottomSheet,
  type DonationScope,
} from "@/components/checkout/DonateWithBottomSheet";
import {
  CheckoutGratitudeSections,
  BILL_SUMMARY_SHEET_HEIGHT_RATIO,
} from "@/components/checkout/CheckoutGratitudeSections";
import { CheckoutOffersSheet } from "@/components/checkout/CheckoutOffersSheet";
import { OutOfDeliveryZoneSheet } from "@/components/checkout/OutOfDeliveryZoneSheet";
import {
  useCouponAvailablePrompt,
  type CouponAvailablePrompt,
} from "@/hooks/useCouponAvailablePrompt";
import {
  friendlyCheckoutDiscountLabel,
  resolveCheckoutDiscountDisplayLabel,
  isSubscriptionBenefitDiscount,
  splitCheckoutDiscounts,
  flashSaleSavingsByOfferId as flashSaleSavingsMapFromDiscounts,
  extractFlashSaleDiscounts,
} from "@/lib/checkout-discount-display";
import {
  computeAppliedCheckoutSavings,
  estimateOptimisticCheckoutSavings,
  formatCheckoutSavingsRupees,
  hasAppliedMembershipFreeDelivery,
} from "@/lib/checkoutAppliedSavings";
import { resolveMembershipDeliverySavingsDisplay } from "@/lib/gmitraPlusDeliverySave";
import { isStoreWithinMembershipFreeDeliveryRadius } from "@/lib/membershipFreeDelivery";
import {
  formatMinOrderLockReason,
  resolveOfferMinOrderAmount,
  resolveOfferMinOrderGap,
} from "@/lib/checkoutOfferMinOrder";
import {
  buildFreeDeliveryUnlockCompensation,
  formatAddMoreForFreeDelivery,
  resolveFreeDeliveryProgress,
} from "@/lib/firstOrderFreeDeliveryProgress";
import {
  buildBillingCalculateParams,
  buildBillingCalculateQueryKey,
  type BillingCalculateKeyParams,
} from "@/lib/billingCalculateQuery";
import { buildCheckoutOffersQueryKey } from "@/lib/checkoutOffersQuery";
import { DeliveryAddressText } from "@/components/address/DeliveryAddressText";
import {
  computeCheckoutStrikethroughTotal,
  computeCheckoutToPayAmount,
  estimateOptimisticPreWalletAmount,
  isDeliverySpecificDiscount,
  sumCheckoutFixedFeeComponents,
} from "@/lib/checkoutToPayAmount";
import { CURRENT_SUBSCRIPTION_QUERY_KEY } from "@/lib/subscriptionCache";
import { useCheckoutOfferStore } from "@/store/checkoutOfferStore";
import { useCheckoutAddressHandoffStore } from "@/store/checkoutAddressHandoffStore";
import { useAuthStore } from "@/store/authStore";
import { walletService } from "@/services/wallet.service";
import { DeliveryPartnerInstructionSheet } from "@/components/address/DeliveryPartnerInstructionSheet";
import { StoreScheduleSheet } from "@/components/store/StoreScheduleSheet";
import { cartAddonTotalPerUnit, cartLineBaseUnitPrice } from "@/lib/cart-line-pricing";
import { cartItemBaseId } from "@/lib/cart-line-identity";
import {
  normalizeOrderItemSpecialInstructions,
  specialInstructionsIntoSnapshot,
} from "@/lib/order-item-special-instructions";
import { openCheckoutAddAddress } from "@/lib/openCheckoutAddAddress";
import { invalidateFoodHomeLocationQueries } from "@/lib/invalidateFoodHomeLocationQueries";
import {
  buildItemOfferDisplayMap,
  computeFlashSaleSplitPricing,
  estimateBoostUnitPrice,
  formatOfferRupee,
  parseMenuFlashSale,
  resolveMenuOfferPriceDisplay,
  type ItemOfferDisplay,
} from "@/lib/itemOfferDisplay";
import { getBasePrice } from "@/components/store/storeMenuUtils";
import { isFlashSaleCheckoutError, flashSaleCheckoutMessage } from "@/lib/flashSaleCheckoutError";
import { computeIsDiscountEligible } from "@/lib/cartDiscountEligibility";
import {
  buildStoreOffersQueryKey,
  STORE_OFFERS_STALE_MS,
} from "@/lib/prefetchStoreOffers";
import { offersService } from "@/services/offers.service";
import {
  prefetchMenuItemFullConfig,
  queueMenuItemFullConfigPrefetch,
  resolveFullConfigItemId,
} from "@/lib/menu-item-config-query";
import { useScreenChromeStore } from "@/store/screenChromeStore";
import { useDiscoveryLayout } from "@/hooks/useDiscoveryLayout";
import { DiscoveryColors } from "@/features/discovery-home/discoveryTheme";
import { MerchantUiThemeProvider, useMerchantUiDark, MerchantDarkPalette } from "@/features/merchant-detail/merchantUiTheme";
import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import {
  useCheckoutSubscriptionPlan,
  useCurrentSubscription,
} from "@/hooks/useCustomerSubscription";
import {
  buildAddPlanCopy,
  formatPlanPriceLine,
} from "@/services/subscription.service";
import { hydrateSubscriptionPlansCache, prefetchSubscriptionPlans } from "@/lib/subscriptionCache";
import {
  buildCheckoutShareMessage,
  buildMerchantShareUrl,
} from "@/lib/merchantShare";
import { IMAGE_SLOT_PT, displayImageUri } from "@/lib/imageSizing";

/** Wait before POST /billing/calculate after tip/donation slider moves. */
const BILLING_INPUT_DEBOUNCE_MS = 400;
/**
 * Wait before re-hitting billing-calculate / checkout-offers after a quantity +/- tap —
 * coalesces rapid taps into one network round trip instead of one per tap. The displayed
 * total does NOT wait on this: see the optimistic `toPayAmount` overlay below, which
 * updates instantly from the last confirmed server bill + the client-known price delta.
 */
const CART_QTY_BILLING_DEBOUNCE_MS = 250;
/** Hold-to-repeat stepper timing — pause before repeat starts, then repeat interval. */
const STEPPER_HOLD_DELAY_MS = 400;
const STEPPER_REPEAT_MS = 120;

function roundBillAmount(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Stable empty-array reference — `data: addresses = []` would otherwise allocate a new
 * array every render while the query hasn't resolved, invalidating any memo keyed on it. */
const EMPTY_ADDRESSES: Address[] = [];

/**
 * Compare-at unit the store menu would strike through for this line.
 * Uses the same `getBasePrice` + offer display as `StoreMenuItemRow`.
 * Customized lines keep the variant price — their strike is not the base item MRP.
 */
function checkoutCatalogStrikeUnit(
  menuItem: import("@/services/merchant.service").MenuItem | null | undefined,
  cartItem: CartItem,
  itemOfferById: Map<string, ItemOfferDisplay>
): number | null {
  if (cartItem.variantId || (cartItem.addons?.length ?? 0) > 0) return null;
  const offer =
    itemOfferById.get(cartItem.menuItemId) ??
    itemOfferById.get(cartItemBaseId(cartItem.menuItemId)) ??
    null;
  if (!menuItem) {
    return cartItem.basePrice != null && cartItem.basePrice > cartItem.price + 0.001
      ? cartItem.basePrice
      : null;
  }
  const selling = Number.isFinite(menuItem.price) ? menuItem.price : cartItem.price;
  const display = resolveMenuOfferPriceDisplay({
    sellingPrice: selling,
    basePrice: getBasePrice(menuItem),
    itemOffer: offer,
  });
  return display.showStrike && display.strike != null && display.strike > selling + 0.001
    ? display.strike
    : null;
}

/**
 * Catalog / strike / net line totals — same rules as `CheckoutCartLineRow`
 * (Boost "Get for", then MRP strike when no Boost).
 */
function cartLineStrikeNetTotals(
  item: CartItem & { catalogMrp?: number | null },
  itemOfferById: Map<string, ItemOfferDisplay>
): { strike: number | null; net: number; catalog: number } {
  const baseId = cartItemBaseId(item.menuItemId);
  const itemOffer = itemOfferById.get(item.menuItemId) ?? itemOfferById.get(baseId) ?? null;
  const addonPerUnit = cartAddonTotalPerUnit(item);

  // Flash Sale: soft max_flash_quantity — only capped units at flash price.
  if (
    itemOffer?.kind === "flash_sale" &&
    itemOffer.offerPrice != null &&
    itemOffer.strikePrice != null &&
    itemOffer.strikePrice > itemOffer.offerPrice + 0.001
  ) {
    const split = computeFlashSaleSplitPricing({
      quantity: item.quantity,
      flashUnit: itemOffer.offerPrice,
      regularUnit: itemOffer.strikePrice,
      // Align with billing: missing cap → 1 (prevents unlimited flash on over-qty).
      maxFlashQuantity: itemOffer.maxFlashQuantity ?? 1,
    });
    const net = split.lineTotal + Math.round(addonPerUnit) * item.quantity;
    const catalog = Math.round(itemOffer.strikePrice + addonPerUnit) * item.quantity;
    return {
      strike: catalog > net ? catalog : null,
      net,
      catalog,
    };
  }

  const plainLine = addonPerUnit <= 0.005 && !item.variantId;
  // Plain lines store the menu selling price on `price` and the compare-at
  // (the struck price on the store page) on `basePrice`. Customized lines store
  // the variant unit on `basePrice` — that amount is what the customer pays.
  const sellingUnit = plainLine
    ? item.price
    : item.basePrice != null && item.basePrice > 0
      ? item.basePrice
      : cartLineBaseUnitPrice(item);
  const compareAt =
    item.catalogMrp != null && item.catalogMrp > sellingUnit + 0.001
      ? item.catalogMrp
      : plainLine && item.basePrice != null && item.basePrice > sellingUnit + 0.001
        ? item.basePrice
        : null;
  const boostBase = estimateBoostUnitPrice(sellingUnit, itemOffer);
  const showOfferPrice = boostBase != null && boostBase < sellingUnit - 0.001;
  const catalogAllIn = Math.round(sellingUnit + addonPerUnit);
  const offerAllIn = showOfferPrice ? Math.round(boostBase! + addonPerUnit) : catalogAllIn;
  const catalog = catalogAllIn * item.quantity;
  const mrpLineTotal =
    compareAt != null ? Math.round(compareAt + addonPerUnit) * item.quantity : null;
  const showMrpStrike = !showOfferPrice && mrpLineTotal != null && mrpLineTotal > catalog;
  const strike = showOfferPrice ? catalog : showMrpStrike ? mrpLineTotal! : null;
  const net = showOfferPrice ? offerAllIn * item.quantity : catalog;
  return {
    strike: strike != null && strike > net ? strike : null,
    net,
    catalog,
  };
}

/** Effective per-unit price (post Boost/BOGO override + addons) — same math used for
 * each row's own "Get for" price, kept here so the optimistic total delta never diverges
 * from what each line already displays. */
function effectiveCartLineUnitPrice(
  item: CartItem,
  itemOfferById: Map<string, ItemOfferDisplay>
): number {
  const { net } = cartLineStrikeNetTotals(item, itemOfferById);
  return item.quantity > 0 ? Math.round(net / item.quantity) : net;
}

/** Sum of effectiveCartLineUnitPrice × quantity across a cart snapshot. */
function effectiveCartValue(
  cartItems: CartItem[],
  itemOfferById: Map<string, ItemOfferDisplay>
): number {
  return cartItems.reduce(
    (sum, item) => sum + effectiveCartLineUnitPrice(item, itemOfferById) * item.quantity,
    0
  );
}

/** Full item+addon cart value — shared by the instant (live) and debounced (network) views. */
function computeFullCartSubtotal(cartItems: CartItem[]): number {
  return cartItems.reduce((s, i) => {
    const base = cartLineBaseUnitPrice(i);
    const line = base * i.quantity;
    const addonLine = (i.addons ?? []).reduce(
      (a, ad) => a + ad.addonPrice * ad.quantity * i.quantity,
      0
    );
    return s + line + addonLine;
  }, 0);
}

type ServerLineEligibility = {
  isDiscountEligible: boolean;
  ineligibilityReason: "ITEM_PROMO" | "MRP" | null;
};

/** Same gates as checkout line "NOT ELIGIBLE FOR CHECKOUT OFFERS". */
function cartLineHasCheckoutOfferBlock(
  item: CartItem & { catalogMrp?: number | null },
  itemOfferById: Map<string, ItemOfferDisplay>,
  serverLineEligibilityById?: Map<string, ServerLineEligibility>
): boolean {
  const baseId = cartItemBaseId(item.menuItemId);
  const itemOffer = itemOfferById.get(item.menuItemId) ?? itemOfferById.get(baseId) ?? null;
  if (itemOffer != null) return true;
  if (item.isDiscountEligible === false) return true;
  const serverElig =
    serverLineEligibilityById?.get(baseId) ?? serverLineEligibilityById?.get(item.menuItemId);
  if (serverElig?.isDiscountEligible === false) return true;
  if (serverElig?.ineligibilityReason === "ITEM_PROMO" || serverElig?.ineligibilityReason === "MRP") {
    return true;
  }
  const catalogBase =
    item.basePrice != null && item.basePrice > 0 ? item.basePrice : cartLineBaseUnitPrice(item);
  const boostBase = estimateBoostUnitPrice(catalogBase, itemOffer);
  if (boostBase != null && boostBase < catalogBase - 0.001) return true;
  const { strike, net } = cartLineStrikeNetTotals(item, itemOfferById);
  if (strike != null && strike > net + 0.005) return true;
  const selling = cartLineBaseUnitPrice(item);
  const catalogOrBase =
    item.basePrice != null && item.basePrice > 0
      ? item.basePrice
      : item.catalogMrp != null && item.catalogMrp > 0
        ? item.catalogMrp
        : selling;
  return catalogOrBase > selling + 0.005;
}

/** Checkout-offer-eligible base — only lines with no strikethrough / item offer price. */
function computeEligibleCheckoutSubtotal(
  cartItems: CartItem[],
  itemOfferById: Map<string, ItemOfferDisplay>,
  serverLineEligibilityById?: Map<string, ServerLineEligibility>
): number {
  let sum = 0;
  for (const item of cartItems) {
    if (cartLineHasCheckoutOfferBlock(item, itemOfferById, serverLineEligibilityById)) continue;
    const selling = cartLineBaseUnitPrice(item);
    const unit = selling + cartAddonTotalPerUnit(item);
    sum += unit * item.quantity;
  }
  return Math.max(0, Math.round(sum * 100) / 100);
}

/** True when every cart line already has an item offer / strikethrough price. */
function cartIsOnlyItemDealLines(
  cartItems: CartItem[],
  itemOfferById: Map<string, ItemOfferDisplay>,
  serverLineEligibilityById?: Map<string, ServerLineEligibility>
): boolean {
  if (cartItems.length === 0) return false;
  return cartItems.every((item) =>
    cartLineHasCheckoutOfferBlock(item, itemOfferById, serverLineEligibilityById)
  );
}

function normalizePlanHexColor(hex: string | null | undefined, fallback = "#059669"): string {
  const value = hex?.trim();
  if (value && /^#[0-9A-Fa-f]{6}$/.test(value)) return value;
  return fallback;
}

function planHexWithAlpha(hex: string, alphaHex: string): string {
  return `${hex}${alphaHex}`;
}

function discountMatchesCoupon(
  label: string | undefined | null,
  code: string | null,
  couponLabel: string | null
): boolean {
  if (!code) return false;
  const lbl = (label ?? "").toLowerCase();
  const c = code.toLowerCase();
  if (lbl.includes(c)) return true;
  if (couponLabel) {
    const cl = couponLabel.toLowerCase();
    if (cl.length > 2 && lbl.includes(cl)) return true;
  }
  return false;
}

function isSubscriptionDisplayCharge(c: BillingLine): boolean {
  if (c.hidden || c.amount <= 0.005) return false;
  if (c.meta?.source === "customer_subscription_delivery_waived_marker") return false;
  if (c.label === "__delivery_fee_waived_inr__") return false;
  const lbl = (c.label || "").toLowerCase();
  return (
    lbl.includes("gmitra") ||
    lbl.includes("plus") ||
    lbl.includes("gold") ||
    lbl.includes("subscription")
  );
}

/** One subscription row in bill UI — prefer DB checkout charge over generic rules. */
function pickSubscriptionBillCharges(charges: BillingLine[] | undefined): BillingLine[] {
  const list = charges ?? [];
  const checkout = list.find(
    (c) => c.meta?.source === "customer_subscription_checkout" && c.amount > 0.005 && !c.hidden
  );
  if (checkout) return [checkout];
  const matches = list.filter(isSubscriptionDisplayCharge);
  if (matches.length <= 1) return matches;
  const named = matches.find((c) => !/^subscription fee$/i.test(c.label.trim()));
  return [named ?? matches[0]];
}

function subscriptionDisplayTotal(charges: BillingLine[]): number {
  return roundBillAmount(charges.reduce((s, c) => s + c.amount, 0));
}

// gstComponentLineTotal was used by the old inclusive-amount modal — removed
// because the modal now shows only the tax portion (`.gst`) per line so we
// don't duplicate the base values already displayed on the main bill rows.

/**
 * Total for the "GST & other charges" row.
 *
 * The bill displays each fee-bucket BASE separately (packaging, platform,
 * delivery, surge, small-order, convenience, subscription). This row is just
 * the taxes + any non-displayed residual — so the math reconciles:
 *
 *   itemsNet + Σ(displayed fee bases) + "GST & other charges" = preFinal
 *
 * which means:
 *
 *   "GST & other charges" = preFinal − itemsNet − Σ(displayed fee bases)
 *
 * For a typical bill this equals `taxTotal` exactly. If a misc rule wasn't
 * surfaced as its own row (rare), the difference appears here so the bill
 * always sums to To-pay.
 */
function computeGstAndOtherChargesTotal(
  bill: CalculateBillResponse,
  displayedMiscTotal: number,
): number {
  const preTipDon = roundBillAmount(bill.finalAmount - bill.tipAmount - bill.donationAmount);
  const accounted =
    bill.itemsNetAfterDiscounts +
    bill.packagingFee +
    bill.platformFee +
    bill.deliveryFee +
    bill.surgeFee +
    bill.smallOrderFee +
    bill.convenienceFee +
    displayedMiscTotal;
  return Math.max(0, roundBillAmount(preTipDon - accounted));
}

const GRID = 6;
const SPACING = GRID * 2;
/** Checkout item / bill cards — reference uses ~16px radius */
const CARD_RADIUS = 16;
const ANIM_DURATION = 240;

/** Checkout accents — mint green CTAs / links (replaces maroon & pink-red) */
const CX = {
  mint: "#2DB5A0",
  mintDark: "#249682",
  mintSoft: "#E8F8F5",
  mintBorder: "#9FD9CD",
  mintGradient: ["#3EC9A8", "#2DB5A0"] as const,
  textSecondary: "#666666",
} as const;

/** Place Order CTA — solid forest green (never LinearGradient; paints reliably on Android). */
const CHECKOUT_CTA_GREEN = "#137243";
const CHECKOUT_CTA_GREEN_WAIT = "#0F5132";
const CHECKOUT_CTA_GREEN_MUTED = "#6B7280";

/** Matches checkout header strip — synced with root status bar via screenChromeStore. */
const CHECKOUT_HEADER_BG = "#F8F8F8";

/** Shared size for address / instructions / contact / bill trailing chevrons. */
const CHECKOUT_META_CHEVRON_SIZE = 14;

function checkoutAddressRowIcon(
  label: string | null | undefined,
  contactName: string | null | undefined
): React.ComponentProps<typeof Ionicons>["name"] {
  if (contactName?.trim()) return "person-outline";
  if (!label?.trim()) return "location-outline";
  const l = label.toLowerCase();
  if (l === "home") return "home-outline";
  if (l === "work") return "briefcase-outline";
  return "location-outline";
}

function formatCanonicalQuoteDistance(quote: StoreDeliveryQuote | undefined): string {
  const km = quote?.distance_km;
  if (km == null || !Number.isFinite(km)) return "—";
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

function isCheckoutSheetAddressOutOfZone(
  quote: StoreDeliveryQuote | undefined,
  _storeLat: number | null | undefined,
  _storeLng: number | null | undefined,
  _addr: Address
): boolean {
  if (quote == null) return false;
  if (quote.unserviceable_reason === "out_of_range") return true;
  return quote.serviceable === false;
}

/** One-line summary in the checkout card (GatiMitra-style). */
function formatCheckoutReceiverLine(
  name: string | null | undefined,
  mobile: string | null | undefined
): string {
  const n = name?.trim() ?? "";
  const m = mobile?.trim() ?? "";
  if (!n && !m) return "Add receiver details";
  let mDisp = m;
  if (m && !m.startsWith("+")) {
    const digits = m.replace(/\D/g, "");
    if (digits.length === 10) mDisp = `+91-${digits}`;
    else mDisp = m;
  } else if (m.startsWith("+91")) {
    const rest = m.slice(3).replace(/\D/g, "");
    mDisp = rest.length >= 10 ? `+91-${rest.slice(0, 10)}` : m;
  }
  if (n && mDisp) return `${n}, ${mDisp}`;
  return n || mDisp;
}

function cartItemSubline(item: CartItem): string {
  const parts: string[] = [];
  if (item.variantName?.trim()) {
    parts.push(
      formatMenuOptionDisplayName(
        item.variantName.trim(),
        item.variantSizeValue,
        item.variantSizeUnit,
        item.variantSizePreset
      )
    );
  } else {
    const portion = formatMenuPortionLabel(
      item.variantSizeValue,
      item.variantSizeUnit,
      item.variantSizePreset
    );
    if (portion) parts.push(portion);
  }
  if (item.addons?.length) {
    for (const a of item.addons) {
      const q = a.quantity > 1 ? ` ×${a.quantity}` : "";
      const addonLabel = formatMenuOptionDisplayName(
        a.addonName,
        a.addonSizeValue,
        a.addonSizeUnit,
        a.addonSizePreset
      );
      parts.push(`${addonLabel}${q}`);
    }
  }
  return parts.join(" · ");
}

function findMenuItemByCartBaseId(
  menu: import("@/services/merchant.service").MenuItem[] | undefined,
  baseId: string
): import("@/services/merchant.service").MenuItem | undefined {
  if (!menu?.length || !baseId) return undefined;
  return menu.find(
    (m) => m.id === baseId || (m.menuItemId != null && String(m.menuItemId) === baseId)
  );
}

/**
 * Billing/order APIs require a positive integer menu_item PK.
 * Classic home historically stored public SKUs (e.g. SS1026_…) — resolve via menu when needed.
 */
function resolveBillingMenuItemId(
  cartBaseId: string,
  menuItem: import("@/services/merchant.service").MenuItem | undefined
): string {
  const raw = String(cartBaseId ?? "").trim();
  if (/^\d+$/.test(raw) && Number(raw) > 0) return raw;
  const pk = menuItem?.menuItemId;
  if (pk != null && Number.isFinite(pk) && pk > 0) return String(pk);
  const fromPublicId = menuItem?.id != null ? Number(menuItem.id) : NaN;
  if (Number.isFinite(fromPublicId) && fromPublicId > 0) return String(fromPublicId);
  return raw;
}

/** Shared by the live (order-payload) and debounced (billing-preview) snapshots below —
 * keeping one function means the two can never silently diverge in shape. */
function buildItemsWithSnapshots(
  cartItems: CartItem[],
  merchantMenu: import("@/services/merchant.service").MenuItem[] | undefined,
  itemOfferById?: Map<string, ItemOfferDisplay>
) {
  return cartItems.map((i) => {
    const bid = cartItemBaseId(i.menuItemId);
    const menuItem = findMenuItemByCartBaseId(merchantMenu, bid);
    const billingMenuItemId = resolveBillingMenuItemId(bid, menuItem);
    const categoryName =
      (menuItem as { categoryName?: string } | undefined)?.categoryName ??
      (menuItem as { category_name?: string } | undefined)?.category_name;
    const rawPack =
      (menuItem as { packaging_charges?: number; packagingCharges?: number } | undefined)
        ?.packaging_charges ??
      (menuItem as { packagingCharges?: number } | undefined)?.packagingCharges;
    const packNum = rawPack != null ? Number(rawPack) : NaN;
    const note = normalizeOrderItemSpecialInstructions(i.specialInstructions);
    const snap: Record<string, unknown> = { isVeg: i.isVeg };
    if (i.variantName) snap.variant_name = i.variantName;
    if (i.variantSizeValue) snap.variant_size_value = i.variantSizeValue;
    if (i.variantSizeUnit) snap.variant_size_unit = i.variantSizeUnit;
    if (i.variantSizePreset) snap.variant_size_preset = i.variantSizePreset;
    if (categoryName) snap.category_name = categoryName;
    if (Number.isFinite(packNum) && packNum > 0) {
      snap.packaging_enabled = true;
      snap.packaging_charges = packNum;
    }
    // Carry menu flash / canonical pricing so billing can revalidate FLASH_SALE
    // (server still rewrites prices authoritatively and re-applies the overlay).
    const menuCanon =
      menuItem?.canonicalPricing &&
      typeof menuItem.canonicalPricing === "object" &&
      !Array.isArray(menuItem.canonicalPricing)
        ? (menuItem.canonicalPricing as Record<string, unknown>)
        : null;
    if (menuCanon) snap.canonical_pricing = menuCanon;
    const flash = parseMenuFlashSale(
      (menuItem as unknown as Record<string, unknown> | undefined) ??
        (menuCanon ? { canonical_pricing: menuCanon } : null)
    );
    if (flash) {
      snap.flash_sale = {
        offer_id: flash.offerId,
        original_customer_unit: flash.originalCustomerUnit,
        flash_price: flash.flashPrice,
        max_flash_quantity: flash.maxFlashQuantity,
      };
      if (snap.customer_strike_price == null) {
        snap.customer_strike_price = flash.originalCustomerUnit;
      }
    }
    const itemOffer =
      itemOfferById?.get(i.menuItemId) ?? itemOfferById?.get(bid) ?? null;
    // Prefer live menu/offer math over cart-store flag so we don't wait on
    // syncDiscountEligibility (which used to rewrite cart and re-key billing).
    const isDiscountEligible = computeIsDiscountEligible(menuItem, itemOffer);
    return {
      menuItemId: billingMenuItemId,
      itemName: i.name,
      quantity: i.quantity,
      basePrice: cartLineBaseUnitPrice(i),
      variantId: i.variantId ?? null,
      variantName: i.variantName ?? null,
      specialInstructions: note,
      isDiscountEligible,
      addons: (i.addons ?? [])
        .filter((a) => {
          const id = String(a.addonId ?? "").trim();
          return id.length > 0 && id !== "0";
        })
        .map((a) => ({
          addonId: String(a.addonId).trim(),
          customizationId: a.customizationId ?? null,
          addonName: a.addonName,
          addonPrice: a.addonPrice,
          quantity: a.quantity,
          addon_size_value: a.addonSizeValue ?? undefined,
          addon_size_unit: a.addonSizeUnit ?? undefined,
          addon_size_preset: a.addonSizePreset ?? undefined,
        })),
      itemSnapshot: specialInstructionsIntoSnapshot(snap, note),
    };
  });
}

function isCartItemCustomizable(
  cartItem: CartItem,
  menuItem?: import("@/services/merchant.service").MenuItem
): boolean {
  if (cartItem.variantId || cartItem.variantName?.trim() || (cartItem.addons?.length ?? 0) > 0) {
    return true;
  }
  if (!menuItem) return false;
  return !!(menuItem.hasVariants || menuItem.hasAddons || menuItem.hasCustomizations);
}

/** Shown in "Order failed" alert when payment may have been charged. */
const ORDER_FAILED_REFUND_NOTE =
  " If you were charged, the amount will be reverted within 24–48 working hours. In some cases, refunds may be instant. For any issues, contact support with your payment details.";

/** Max tip amount (₹) for custom "Other" — was 60 and silently capped every larger tip to ₹60. */
const TIP_CUSTOM_MAX = 10_000;

/** Horizontal marquee for restaurant note below utility pills. */
function RestaurantNoteMarquee({ note }: { note: string }) {
  const dark = useMerchantUiDark();
  const translateX = useRef(new RNAnimated.Value(0)).current;
  const textW = useRef(0);
  const viewW = useRef(0);
  const loopRef = useRef<RNAnimated.CompositeAnimation | null>(null);

  useEffect(() => {
    loopRef.current?.stop();
    translateX.setValue(0);
    const overflow = textW.current - viewW.current;
    if (overflow <= 4) return;
    const scrollMs = Math.max(3500, overflow * 22);
    loopRef.current = RNAnimated.loop(
      RNAnimated.sequence([
        RNAnimated.delay(600),
        RNAnimated.timing(translateX, {
          toValue: -overflow,
          duration: scrollMs,
          useNativeDriver: true,
        }),
        RNAnimated.delay(900),
        RNAnimated.timing(translateX, {
          toValue: 0,
          duration: 350,
          useNativeDriver: true,
        }),
      ])
    );
    loopRef.current.start();
    return () => loopRef.current?.stop();
  }, [note, translateX]);

  return (
    <View
      style={[restaurantNoteMarqueeStyles.wrap, dark && restaurantNoteMarqueeStyles.wrapDark]}
      onLayout={(e) => {
        viewW.current = e.nativeEvent.layout.width;
      }}
    >
      <RNAnimated.View style={{ flexDirection: "row", transform: [{ translateX }] }}>
        <CheckoutText
          style={[restaurantNoteMarqueeStyles.text, dark && restaurantNoteMarqueeStyles.textDark]}
          onLayout={(e) => {
            textW.current = e.nativeEvent.layout.width;
          }}
          numberOfLines={1}
        >
          {note}
        </CheckoutText>
      </RNAnimated.View>
    </View>
  );
}

const restaurantNoteMarqueeStyles = StyleSheet.create({
  wrap: {
    marginTop: 6,
    overflow: "hidden",
    borderRadius: 8,
    backgroundColor: CX.mintSoft,
    borderWidth: 1,
    borderColor: "rgba(45, 181, 160, 0.25)",
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  text: {
    fontSize: 11,
    fontWeight: "600",
    color: CX.mintDark,
    flexShrink: 0,
  },
  wrapDark: {
    backgroundColor: "rgba(45, 212, 191, 0.12)",
    borderColor: "rgba(45, 212, 191, 0.35)",
  },
  textDark: { color: DiscoveryColors.teal },
});

const MEAL_TAB_TRACK_PAD = 3;

function MealUpsellTabTrack({
  tabs,
  activeId,
  onChange,
  isDark,
}: {
  tabs: Array<{ id: string; label: string }>;
  activeId: string;
  onChange: (id: string) => void;
  isDark: boolean;
}) {
  const index = Math.max(0, tabs.findIndex((tab) => tab.id === activeId));
  const count = Math.max(1, tabs.length);
  const progress = useSharedValue(index);
  const segPx = useSharedValue(0);
  const [trackW, setTrackW] = useState(0);

  const seg = Math.max(0, trackW - MEAL_TAB_TRACK_PAD * 2) / count;

  useEffect(() => {
    segPx.value = seg;
  }, [seg, segPx]);

  useEffect(() => {
    progress.value = withTiming(index, {
      duration: 240,
      easing: Easing.out(Easing.cubic),
    });
  }, [index, progress]);

  const pillStyle = useAnimatedStyle(() => ({
    width: segPx.value,
    transform: [{ translateX: progress.value * segPx.value }],
  }));

  return (
    <View
      onLayout={(e) => {
        const next = e.nativeEvent.layout.width;
        setTrackW((prev) => (prev === next ? prev : next));
      }}
      style={[styles.upsellTabTrack, styles.upsellTabTrackFill, isDark && styles.darkUpsellTabTrack]}
    >
      {trackW > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.upsellTabPill,
            { left: MEAL_TAB_TRACK_PAD },
            isDark && styles.darkUpsellTabPill,
            pillStyle,
          ]}
        />
      ) : null}
      {tabs.map((tab) => {
        const selected = tab.id === activeId;
        return (
          <Pressable
            key={tab.id}
            onPress={() => onChange(tab.id)}
            style={[styles.upsellTab, styles.upsellTabFlex]}
            accessibilityRole="button"
            accessibilityState={{ selected }}
          >
            <CheckoutText
              style={[
                styles.upsellTabLabel,
                selected && styles.upsellTabLabelActive,
                isDark && styles.darkUpsellTabLabel,
                selected && isDark && styles.darkUpsellTabLabelActive,
              ]}
              numberOfLines={1}
            >
              {tab.label}
            </CheckoutText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Footer delivery / takeaway — active segment matches Place Order CTA green. */
const DELIVERY_TOGGLE_ACTIVE = CHECKOUT_CTA_GREEN;
const DELIVERY_TOGGLE_BORDER = "rgba(19, 114, 67, 0.38)";

/**
 * Footer row: fixed-width toggle + flex CTA (`footerCtaFlex`) so the row never overflows.
 * Toggle segments use `overflow: hidden` so active fill stays inside rounded corners.
 */
const CHECKOUT_FOOTER_H_PAD = 24;
/** Horizontal inset for header, scroll sections, and footer — keeps content off screen edges. */
const CHECKOUT_PAGE_H_MARGIN = 12;
const CHECKOUT_FOOTER_TOGGLE_WIDTH = 132;
const CHECKOUT_FOOTER_GAP = 20;
/** Extra inset so the CTA does not hug the toggle on the left. */
const CHECKOUT_FOOTER_CTA_LEFT_INSET = 6;
/** Same outer radius as `deliveryTypeToggle` (not a full pill). */
const CHECKOUT_FOOTER_CTA_RADIUS = 14;
/** Scroll clearance for fixed footer (toggle + legal) without GatiCash row — keep in sync with `fixedBottom`. */
const CHECKOUT_SCROLL_FOOTER_BASE = 110;
/** Extra scroll inset when GatiCash wallet bar is visible above the place-order row. */
const CHECKOUT_SCROLL_GATICASH_BAR_EXTRA = 92;
/** Breathing room so `BrandingFooter` tagline + watermark sit fully above the fixed footer. */
const CHECKOUT_SCROLL_BRANDING_CLEARANCE = 20;
/**
 * Soft "taking longer" hint — keep below BILLING_CALCULATE_TIMEOUT_MS (45s) but
 * above typical slow calculates (~19s in logs) so we don't show RETRY while the
 * server is still successfully computing.
 */
const CHECKOUT_BILL_STALL_MS = 28_000;
/** Hard reset if React Query stays isFetching past the axios timeout. */
const CHECKOUT_BILL_FETCH_WATCHDOG_MS = 50_000;

type CheckoutCartLineItem = CartItem & {
  imageUrl: string | null;
  checkoutSubtext: string | null;
  catalogMrp: number | null;
};

type CheckoutCartLineRowProps = {
  item: CheckoutCartLineItem;
  itemOfferById: Map<string, ItemOfferDisplay>;
  serverLineEligibilityById: Map<
    string,
    { isDiscountEligible: boolean; ineligibilityReason: "ITEM_PROMO" | "MRP" | null }
  >;
  foodType?: string | null;
  onEdit: (item: CartItem) => void;
  onIncrement: (lineId: string) => void;
  onDecrement: (lineId: string) => void;
};

/**
 * One cart line in the checkout order summary — quantity stepper + price. Memoized so a
 * quantity tap on ONE line only re-renders that line, not the other ~10-20 lines in the
 * cart or anything else on this 8000-line screen. `onIncrement`/`onDecrement` must be
 * stable (menuItemId-parameterized dispatchers, not fresh per-row closures) for this to
 * actually bail out — see `handleIncrementCartLine`/`handleDecrementCartLine` below.
 */
const CheckoutCartLineRow = React.memo(function CheckoutCartLineRow({
  item,
  itemOfferById,
  serverLineEligibilityById,
  foodType,
  onEdit,
  onIncrement,
  onDecrement,
}: CheckoutCartLineRowProps) {
  const dark = useMerchantUiDark();
  const baseId = cartItemBaseId(item.menuItemId);
  const itemOffer = itemOfferById.get(item.menuItemId) ?? itemOfferById.get(baseId) ?? null;
  const { strike: strikeLineTotal, net: netLineTotal, catalog: catalogLineTotalRounded } =
    cartLineStrikeNetTotals(item, itemOfferById);
  const showStrikeRow = strikeLineTotal != null && strikeLineTotal > netLineTotal;
  // Any strikethrough / item deal / Flash / Boost → not for checkout coupons.
  const showCheckoutOfferIneligible = cartLineHasCheckoutOfferBlock(
    item,
    itemOfferById,
    serverLineEligibilityById
  );
  const fmtLine = formatOfferRupee;

  const handleEditPress = useCallback(() => onEdit(item), [onEdit, item]);

  /** Blocks double-fire if pressIn fires twice for one gesture (no recycling risk here —
   * this row is a stable instance per item.menuItemId, not reused across items). */
  const stepperHandledRef = useRef(false);
  const runStepperOnce = useCallback((fn: () => void) => {
    if (stepperHandledRef.current) return;
    stepperHandledRef.current = true;
    fn();
    setTimeout(() => {
      stepperHandledRef.current = false;
    }, 90);
  }, []);
  const handleDecPress = useCallback(
    () => runStepperOnce(() => onDecrement(item.lineId)),
    [runStepperOnce, onDecrement, item.lineId]
  );
  const handleIncPress = useCallback(
    () => runStepperOnce(() => onIncrement(item.lineId)),
    [runStepperOnce, onIncrement, item.lineId]
  );

  /** Hold-to-repeat: first tap fires immediately (above), then holding auto-repeats
   * every STEPPER_REPEAT_MS after an initial STEPPER_HOLD_DELAY_MS pause. */
  const repeatTimersRef = useRef<{
    timeout: ReturnType<typeof setTimeout> | null;
    interval: ReturnType<typeof setInterval> | null;
  }>({ timeout: null, interval: null });
  const clearRepeatTimers = useCallback(() => {
    const t = repeatTimersRef.current;
    if (t.timeout) clearTimeout(t.timeout);
    if (t.interval) clearInterval(t.interval);
    t.timeout = null;
    t.interval = null;
  }, []);
  useEffect(() => clearRepeatTimers, [clearRepeatTimers]);
  const startHoldRepeat = useCallback(
    (step: () => void) => {
      clearRepeatTimers();
      repeatTimersRef.current.timeout = setTimeout(() => {
        repeatTimersRef.current.interval = setInterval(step, STEPPER_REPEAT_MS);
      }, STEPPER_HOLD_DELAY_MS);
    },
    [clearRepeatTimers]
  );
  const handleDecPressIn = useCallback(() => {
    handleDecPress();
    startHoldRepeat(() => onDecrement(item.lineId));
  }, [handleDecPress, startHoldRepeat, onDecrement, item.lineId]);
  const handleIncPressIn = useCallback(() => {
    handleIncPress();
    startHoldRepeat(() => onIncrement(item.lineId));
  }, [handleIncPress, startHoldRepeat, onIncrement, item.lineId]);

  const animatedQuantity = Math.round(useAnimatedCount(item.quantity));
  const animatedNetLineTotal = useAnimatedCount(netLineTotal);
  const animatedStrikeLineTotal = useAnimatedCount(strikeLineTotal ?? netLineTotal);
  const animatedCatalogLineTotal = useAnimatedCount(catalogLineTotalRounded);

  return (
    <View style={styles.orderItemRow}>
      <View style={styles.orderItemDietWrap}>
        <DietIndicator type={resolveItemDiet({ foodType, isVeg: item.isVeg })} />
      </View>
      <View style={styles.orderItemMid}>
        <View style={styles.orderItemNameRow}>
          <View style={[styles.orderItemNameDashWrap, dark && styles.orderItemNameDashWrapDark]}>
            <CheckoutText style={[styles.orderItemName, dark && styles.darkText]} numberOfLines={2}>
              {item.name}
            </CheckoutText>
          </View>
          {itemOffer?.kind === "bogo" ? (
            <View style={[styles.orderItemBogoPill, dark && styles.darkBogoPill]} accessibilityLabel={itemOffer.label}>
              <CheckoutText style={[styles.orderItemBogoPillText, dark && styles.darkTealText]} numberOfLines={1}>
                {itemOffer.label}
              </CheckoutText>
            </View>
          ) : null}
        </View>
        {item.specialInstructions?.trim() ? (
          <CheckoutText style={styles.orderItemCooking} numberOfLines={2}>
            Cooking: {item.specialInstructions.trim()}
          </CheckoutText>
        ) : null}
        <TouchableOpacity
          style={styles.orderItemEditHit}
          onPress={handleEditPress}
          activeOpacity={0.7}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          accessibilityLabel="Edit item"
        >
          <View style={styles.orderItemEditRow}>
          <CheckoutText style={styles.orderItemEditText}>Edit</CheckoutText>
          <Ionicons
            name="chevron-forward"
            size={11}
            color={CX.mint}
            style={styles.orderItemEditChevron}
          />
          </View>
        </TouchableOpacity>
        {showCheckoutOfferIneligible ? (
          <CheckoutText style={styles.orderItemIneligible}>
            NOT ELIGIBLE FOR CHECKOUT OFFERS
          </CheckoutText>
        ) : null}
      </View>
      <View style={styles.orderItemRightCol}>
        <View style={[styles.orderItemStepperPill, dark && styles.darkStepper]}>
          <Pressable
            onPressIn={handleDecPressIn}
            onPressOut={clearRepeatTimers}
            delayPressIn={0}
            unstable_pressDelay={0}
            style={styles.qtyBtnSmall}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Decrease quantity"
          >
            <CheckoutText style={styles.qtyGlyph}>−</CheckoutText>
          </Pressable>
          <CheckoutText style={[styles.qtyValueSmall, dark && styles.darkText]}>{animatedQuantity}</CheckoutText>
          <Pressable
            onPressIn={handleIncPressIn}
            onPressOut={clearRepeatTimers}
            delayPressIn={0}
            unstable_pressDelay={0}
            style={styles.qtyBtnSmall}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Increase quantity"
          >
            <CheckoutText style={styles.qtyGlyph}>+</CheckoutText>
          </Pressable>
        </View>
        {showStrikeRow ? (
          <View style={styles.orderItemPriceCol}>
            <CheckoutText style={styles.orderItemLinePriceStrike}>
              {fmtLine(animatedStrikeLineTotal)}
            </CheckoutText>
            <CheckoutText style={styles.orderItemLinePriceOffer}>
              {fmtLine(animatedNetLineTotal)}
            </CheckoutText>
          </View>
        ) : (
            <CheckoutText style={[styles.orderItemLinePrice, dark && styles.darkText]}>
              {fmtLine(animatedCatalogLineTotal)}
            </CheckoutText>
        )}
      </View>
    </View>
  );
});

/**
 * Dev-only checkout perf tracing (Phase 13). The `__DEV__` guard compiles this out
 * of release builds — it emits nothing in production. Pair it with the adb
 * `top -H` / gfxinfo capture to correlate JS timings against the on-device freeze.
 */
const perfNow = (): number =>
  (globalThis as { performance?: { now?: () => number } }).performance?.now?.() ??
  Date.now();
function checkoutPerfLog(evt: string, ms?: number): void {
  if (!__DEV__) return;
  // eslint-disable-next-line no-console
  console.log(
    ms == null
      ? `[PERF][CHECKOUT] ${evt}`
      : `[PERF][CHECKOUT] ${evt} ${ms.toFixed(0)}ms`
  );
}

export default function CheckoutRoute() {
  return (
    <AppErrorBoundary source="checkout" resetKey="checkout">
      <CheckoutScreen />
    </AppErrorBoundary>
  );
}

function CheckoutScreen() {
  const router = useRouter();
  const checkoutScreenFocused = useIsFocused();
  const { variant: checkoutVariant, onSheetClose } = useCheckoutPresentation();
  const isCheckoutSheet = checkoutVariant === "sheet";
  const isDiscoveryDark = useDiscoveryLayout();
  const insets = useAppSafeAreaInsets();
  const rawInsets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const checkoutHeaderTopPadding = useMemo(
    () =>
      resolveCheckoutHeaderTopPadding({
        insetsTop: rawInsets.top,
        isSheet: isCheckoutSheet,
        platform: Platform.OS,
        apiLevel: typeof Platform.Version === "number" ? Platform.Version : 0,
        screenHeight: Dimensions.get("screen").height,
        windowHeight,
        statusBarHeight: Platform.OS === "android" ? RNStatusBar.currentHeight ?? 0 : 0,
      }),
    [isCheckoutSheet, rawInsets.top, windowHeight]
  );
  const resolvedFooterBottom = resolveTabBarBottomInset(rawInsets.bottom);
  // Keep the footer clear of the system nav without letting an oversized inset stretch it.
  const footerBottomInset =
    resolvedFooterBottom <= 0 ? 8 : Math.min(Math.max(resolvedFooterBottom, 8), 56);
  const queryClient = useQueryClient();
  const scrollRef = useRef<ScrollView>(null);
  const missedOfferSheetPromptKeyRef = useRef<string | null>(null);
  /** Once user dismisses unlock sheet (X / backdrop), never auto-open again this checkout. */
  const missedOfferAutoPromptDismissedRef = useRef(false);
  const pendingMissedOfferWalletRef = useRef<import("@/lib/checkout-missed-offer-wallet").MissedOfferWalletCompensation | null>(null);
  const merchantMenuRef = useRef<import("@/services/merchant.service").MenuItem[] | undefined>(undefined);

  // [PERF][CHECKOUT] mount timing — first render → committed mount (dev only).
  const perfMountStartRef = useRef(perfNow());
  const perfMountLoggedRef = useRef(false);
  useEffect(() => {
    if (perfMountLoggedRef.current) return;
    perfMountLoggedRef.current = true;
    checkoutPerfLog("mount", perfNow() - perfMountStartRef.current);
  }, []);

  useLayoutEffect(() => {
    void hydrateSubscriptionPlansCache(queryClient);
  }, [queryClient]);

  useEffect(() => {
    void prefetchSubscriptionPlans(queryClient);
  }, [queryClient]);

  /**
   * Narrow selectors — the un-selected `useCartStore()` used to subscribe this whole
   * ~8000-line screen to every store field (stashedCarts, hydrated, merchantBannerUrl,
   * etc.), not just the ones actually used here, so unrelated store writes re-rendered
   * the entire page.
   */
  const items = useCartStore((s) => s.items);
  const merchantId = useCartStore((s) => s.merchantId);
  const merchantName = useCartStore((s) => s.merchantName);
  const recentlyRemovedEntries = useRecentlyRemovedStore((s) => s.entries);
  const recentlyRemovedCount = useMemo(() => {
    if (!merchantId) return 0;
    let n = 0;
    for (const e of recentlyRemovedEntries) {
      if (e.merchantId === merchantId) n += 1;
    }
    return n;
  }, [merchantId, recentlyRemovedEntries]);
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const clearCart = useCartStore((s) => s.clearCart);
  const syncPricesFromMap = useCartStore((s) => s.syncPricesFromMap);
  const resolveMenuItemIdsFromCatalog = useCartStore((s) => s.resolveMenuItemIdsFromCatalog);
  const syncDiscountEligibility = useCartStore((s) => s.syncDiscountEligibility);

  const { data: merchantAbout } = useQuery({
    queryKey: ["merchant-about", merchantId],
    queryFn: () => merchantService.getMerchantAbout(merchantId!),
    enabled: !!merchantId,
  });

  /** Grocery checkouts must not receive FOOD-scoped platform offers. */
  const billingServiceType = useMemo(() => {
    const st = String(merchantAbout?.store_type ?? "").trim().toUpperCase();
    return st === "GROCERY" ? "GROCERY" : "FOOD";
  }, [merchantAbout?.store_type]);

  useEffect(() => {
    if (items.length === 0) return;
    void evaluateCartCheckoutEligibility(queryClient).then((eligibility) => {
      if (eligibility.allowed) return;
      if (isCheckoutSheet) {
        useCheckoutSheetStore.getState().hide();
      } else {
        checkoutRouterBack(router, merchantId);
      }
      useCartCheckoutGateStore.getState().show();
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- gate only on first checkout entry
  /** Stable per-line dispatchers — required for CheckoutCartLineRow's React.memo to bail
   * on rows other than the one actually tapped (see component definition above). */
  const handleIncrementCartLine = useCallback(
    (lineId: string) => {
      // Flash Sale cap is soft: qty past max_flash_quantity is charged at regular price by billing.
      updateQuantity(lineId, 1);
    },
    [updateQuantity]
  );
  const handleDecrementCartLine = useCallback(
    (lineId: string) => updateQuantity(lineId, -1),
    [updateQuantity]
  );
  const replaceLine = useCartStore((s) => s.replaceLine);
  const handleCheckoutBack = useCallback(() => {
    if (isCheckoutSheet && onSheetClose) {
      onSheetClose();
      return;
    }
    checkoutRouterBack(router, merchantId);
  }, [isCheckoutSheet, onSheetClose, router, merchantId]);
  useEnsureStoreLiveStatus(merchantId ?? null);
  const setActiveOrder = useOrderStore((s) => s.setActiveOrder);
  const storeStatus = useStoreStatusStore((s) =>
    merchantId ? (s.statusMap[merchantId] ?? null) : null
  );
  const isStoreClosed = storeStatus === "CLOSED";
  const { checkoutPlan, defaultPrice, hasPlans } = useCheckoutSubscriptionPlan();
  const { data: currentSubscription, isFetched: subscriptionFetched } =
    useCurrentSubscription(true);
  /** Live membership from GET /subscription/current (DB: active + not expired). */
  const subscriptionActiveFromApi = currentSubscription?.active === true;
  const alreadySubscribed = subscriptionActiveFromApi;
  /** Upsell / opt-in — never for users the API already marks as active members.
   * Wait until /subscription/current has settled so we don't bill with upsell
   * fields then re-key after membership resolves. */
  const showSubscriptionPromo =
    subscriptionFetched && hasPlans && !alreadySubscribed && checkoutPlan != null;
  const subscriptionPlanName = checkoutPlan?.planName ?? checkoutPlan?.name ?? "Membership";
  const subscriptionAccentColor = useMemo(
    () => normalizePlanHexColor(checkoutPlan?.badgeColor),
    [checkoutPlan?.badgeColor]
  );
  const subscriptionAttachTheme = useMemo(
    () => ({
      softBg: planHexWithAlpha(subscriptionAccentColor, "18"),
      border: planHexWithAlpha(subscriptionAccentColor, "55"),
      accent: subscriptionAccentColor,
    }),
    [subscriptionAccentColor]
  );

  const [selectedAddressId, setSelectedAddressId] = useState<number | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<string>("upi");
  const [payMethodsVisible, setPayMethodsVisible] = useState(false);
  /** Start loading — do not invent a full catalog before Razorpay /v1/methods responds. */
  const [payMethodsLoading, setPayMethodsLoading] = useState(true);
  const [payMethodsFailed, setPayMethodsFailed] = useState(false);
  const [payMethodsCatalog, setPayMethodsCatalog] = useState<CheckoutPayMethodsResponse>({
    dummy: false,
    sections: [],
  });
  const [selectedPayInstrument, setSelectedPayInstrument] = useState<CheckoutPayMethodItem>(
    () => pickDefaultCheckoutPayInstrument([]) ?? DEFAULT_PAY_INSTRUMENT
  );
  /** null = open Razorpay with all enabled methods (default "UPI, Cards & more"). */
  const [checkoutMethod, setCheckoutMethod] = useState<ReturnType<
    typeof toRazorpayCheckoutMethod
  > | null>(null);
  const [upiQrVisible, setUpiQrVisible] = useState(false);
  const [upiQrLoading, setUpiQrLoading] = useState(false);
  const [upiQrError, setUpiQrError] = useState<string | null>(null);
  const [upiQrImageUrl, setUpiQrImageUrl] = useState<string | null>(null);
  const [upiQrAmountPaise, setUpiQrAmountPaise] = useState<number | null>(null);
  const [upiQrExpiresAt, setUpiQrExpiresAt] = useState<number | null>(null);
  /** Delivery / Self pickup toggle. Self pickup waives the delivery fee server-side. */
  const [deliveryType, setDeliveryType] = useState<"delivery" | "self_pickup">("delivery");
  const [tipSliderValue, setTipSliderValue] = useState(0);
  const [tipCustomMode, setTipCustomMode] = useState(false);
  const [tipCustomInput, setTipCustomInput] = useState("");
  const [donationEnabled, setDonationEnabled] = useState(false);
  const [subscriptionOptIn, setSubscriptionOptIn] = useState(false);
  const [subscriptionBillingCycle, setSubscriptionBillingCycle] = useState<"weekly" | "monthly" | "yearly">("monthly");
  useEffect(() => {
    if (defaultPrice?.billingCycle === "weekly" || defaultPrice?.billingCycle === "monthly" || defaultPrice?.billingCycle === "yearly") {
      setSubscriptionBillingCycle(defaultPrice.billingCycle);
    }
  }, [checkoutPlan?.id, defaultPrice?.billingCycle]);

  useEffect(() => {
    if (!showSubscriptionPromo) setSubscriptionOptIn(false);
  }, [showSubscriptionPromo]);

  const [donationAmount, setDonationAmount] = useState("");
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [appliedCouponLabel, setAppliedCouponLabel] = useState<string | null>(null);
  const [leaveAtDoor, setLeaveAtDoor] = useState(true);
  const [restaurantNote, setRestaurantNote] = useState("");
  const [restaurantNoteModalVisible, setRestaurantNoteModalVisible] = useState(false);
  const [skipCutlery, setSkipCutlery] = useState(false);
  const [scheduleSheetVisible, setScheduleSheetVisible] = useState(false);
  const [instructionSheetVisible, setInstructionSheetVisible] = useState(false);
  const [addressSheetVisible, setAddressSheetVisible] = useState(false);
  const [addressSheetBusyId, setAddressSheetBusyId] = useState<number | null>(null);
  const [outOfZoneMessageVisible, setOutOfZoneMessageVisible] = useState(false);
  const [deliveryUnavailableAlert, setDeliveryUnavailableAlert] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [riderAvailabilityRefreshing, setRiderAvailabilityRefreshing] = useState(false);
  const [takeawayConfirmVisible, setTakeawayConfirmVisible] = useState(false);
  const [almostThereModal, setAlmostThereModal] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const recheckDeliveryUnavailableGateRef = useRef<(forceShow: boolean) => Promise<boolean>>(
    async () => true
  );
  useEffect(
    () =>
      subscribeRiderOnlineCheckSignal((payload) => {
        if (payload.require_rider_online_check === false) {
          setDeliveryUnavailableAlert(null);
        }
        void recheckDeliveryUnavailableGateRef.current(payload.require_rider_online_check === true);
      }),
    []
  );
  const [receiverSheetVisible, setReceiverSheetVisible] = useState(false);
  const [communityInitiativeSheetVisible, setCommunityInitiativeSheetVisible] = useState(false);
  const [donateWithSheetVisible, setDonateWithSheetVisible] = useState(false);
  const [donationScope, setDonationScope] = useState<DonationScope>("every_order");
  const [receiverDraftName, setReceiverDraftName] = useState("");
  const [receiverDraftMobile, setReceiverDraftMobile] = useState("");
  /** Order contact — defaults to logged-in profile; override only if user edits this checkout. */
  const [checkoutReceiverName, setCheckoutReceiverName] = useState("");
  const [checkoutReceiverMobile, setCheckoutReceiverMobile] = useState("");
  /** Once true, do not re-seed from profile for this checkout session. */
  const receiverManuallyEditedRef = useRef(false);
  const [deliveryPartnerNote, setDeliveryPartnerNote] = useState("");
  const [instrLeaveWithGuard, setInstrLeaveWithGuard] = useState(false);
  const [instrAvoidCalling, setInstrAvoidCalling] = useState(false);
  const [instrDontRingBell, setInstrDontRingBell] = useState(false);
  const [instrPetAtHome, setInstrPetAtHome] = useState(false);
  const [editingCartItemId, setEditingCartItemId] = useState<string | null>(null);
  const [pendingCustomizationItem, setPendingCustomizationItem] = useState<MenuItem | null>(null);
  const [billSummarySheetVisible, setBillSummarySheetVisible] = useState(false);
  /** Modal showing the per-line GST + extras breakdown when the user taps the `i` chip. */
  const [gstBreakdownModalVisible, setGstBreakdownModalVisible] = useState(false);
  const [gmitraPlusSheetVisible, setGmitraPlusSheetVisible] = useState(false);
  const [couponSheetVisible, setCouponSheetVisible] = useState(false);
  const [couponCodeInput, setCouponCodeInput] = useState("");
  const [couponApplyError, setCouponApplyError] = useState<string | null>(null);
  const [couponCelebrationVisible, setCouponCelebrationVisible] = useState(false);
  const [couponCelebrationCode, setCouponCelebrationCode] = useState("");
  /** Crackers fire on user Apply only — not on auto savings / quote refetch. */
  const pendingCouponCelebrationRef = useRef<string | null>(null);
  const [useGatiCashWallet, setUseGatiCashWallet] = useState(false);
  const [missedOfferWalletPending, setMissedOfferWalletPending] = useState(false);
  const [selectedMissedOfferKey, setSelectedMissedOfferKey] = useState<string | null>(null);
  const [missedOfferSheetVisible, setMissedOfferSheetVisible] = useState(false);
  /** Unlock sheet opened from Total Bill FREE_DELIVERY "ADD" (not the GatiCash card). */
  const [freeDeliveryUnlockSheetVisible, setFreeDeliveryUnlockSheetVisible] = useState(false);
  const [missedOfferCelebration, setMissedOfferCelebration] =
    useState<MissedOfferWalletCompensation | null>(null);
  const [selectedPlatformOfferId, setSelectedPlatformOfferId] = useState<number | null>(null);
  const [selectedMerchantOfferId, setSelectedMerchantOfferId] = useState<number | null>(null);
  const [forceNoAutoOffer, setForceNoAutoOffer] = useState(false);
  /** True only after user taps Apply / enters coupon — keeps that pick until they remove it. */
  const [checkoutOfferUserPinned, setCheckoutOfferUserPinned] = useState(false);
  const [currentLocationDisplay, setCurrentLocationDisplay] = useState<{ label: string; fullAddress: string } | null>(null);
  const [currentLocationCoords, setCurrentLocationCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [donationPreset, setDonationPreset] = useState<5 | 10 | 15 | 20 | "custom" | null>(null);
  const [razorpayOrderParams, setRazorpayOrderParams] = useState<(RazorpayOrderParams & { pendingId?: string }) | null>(null);
  const [razorpayModalVisible, setRazorpayModalVisible] = useState(false);

  const loadPayMethods = useCallback(async () => {
    setPayMethodsLoading(true);
    setPayMethodsFailed(false);
    try {
      // GET /v1/payment/methods → Razorpay GET /v1/methods (enabled only).
      const data = await paymentService.getAvailableMethods();
      const catalog = ensureUpiQrAndCollectVisible(data);
      setPayMethodsCatalog(catalog);
      setPayMethodsFailed(catalog.dummy === true && catalog.sections.length === 0);
      setSelectedPayInstrument((prev) => {
        // Keep the open "UPI, Cards & more" default — do not replace with PhonePe/GPay.
        if (isOpenCheckoutPayInstrument(prev)) return prev;
        const stillValid = catalog.sections.some((s) =>
          s.items.some((i) => i.id === prev.id && i.action === "pay")
        );
        if (stillValid) return prev;
        const next = pickDefaultCheckoutPayInstrument(catalog.sections);
        setPaymentMethod(orderPayloadPaymentMethod(next));
        setCheckoutMethod(toRazorpayCheckoutMethod(next));
        return next;
      });
    } catch {
      setPayMethodsFailed(true);
      // Soft fallback only when the methods API is unreachable.
      const catalog = ensureUpiQrAndCollectVisible({ ...FALLBACK_PAY_METHODS, dummy: true });
      setPayMethodsCatalog(catalog);
      setSelectedPayInstrument((prev) => {
        if (isOpenCheckoutPayInstrument(prev)) return prev;
        const stillValid = catalog.sections.some((s) =>
          s.items.some((i) => i.id === prev.id && i.action === "pay")
        );
        if (stillValid) return prev;
        const next = pickDefaultCheckoutPayInstrument(catalog.sections);
        setPaymentMethod(orderPayloadPaymentMethod(next));
        setCheckoutMethod(toRazorpayCheckoutMethod(next));
        return next;
      });
    } finally {
      setPayMethodsLoading(false);
    }
  }, []);

  // Defer Razorpay methods catalog — it was taking 11s+ and competing with
  // POST /billing/calculate for the same LAN/DB budget, causing bill Network Errors.
  useEffect(() => {
    let cancelled = false;
    let delayTimer: ReturnType<typeof setTimeout> | null = null;
    const task = InteractionManager.runAfterInteractions(() => {
      delayTimer = setTimeout(() => {
        if (!cancelled) void loadPayMethods();
      }, 1500);
    });
    return () => {
      cancelled = true;
      if (delayTimer) clearTimeout(delayTimer);
      task.cancel?.();
    };
  }, [loadPayMethods]);
  const [razorpayCreating, setRazorpayCreating] = useState(false);
  const [paymentReturnBusy, setPaymentReturnBusy] = useState(false);
  /** Magicpin-style status sheet phase (replaces center loading modals). */
  const [paymentStatusPhase, setPaymentStatusPhase] =
    useState<CheckoutPaymentStatusPhase | null>(null);
  /** Gateway order minted — sheet finishes progress, then opens payment. */
  const [paymentSheetReady, setPaymentSheetReady] = useState(false);
  /**
   * Progress finished and Razorpay is mounting. Keep Magicpin status sheet up
   * until Standard Checkout actually paints (onNativeSheetOpening) — otherwise
   * users see a blank checkout then Payment failed with no pay UI.
   */
  const [awaitingGatewayUi, setAwaitingGatewayUi] = useState(false);
  const openGatewayAfterProgressRef = useRef(false);
  /**
   * Bumped on every Place Order start and on ✕ cancel. In-flight createPending /
   * progress-complete must match this seq or they must not reopen the payment UI.
   */
  const paymentUiAttemptSeqRef = useRef(0);
  /** Aborted when the customer closes the placing sheet, so pending/finalize cannot finish. */
  const checkoutPlaceAbortRef = useRef<AbortController | null>(null);
  /** Pending id created this attempt, so ✕ can mark it FAILED instead of leaving CREATED. */
  const checkoutPendingIdRef = useRef<string | null>(null);
  const paymentFailureRetryNonce = useCheckoutPaymentFailureStore((s) => s.retryNonce);
  const paymentFailureChooseMethodNonce = useCheckoutPaymentFailureStore((s) => s.chooseMethodNonce);
  const paymentFailureVisible = useCheckoutPaymentFailureStore((s) => s.visible);
  const [simulatedPaymentOrder, setSimulatedPaymentOrder] = useState<{ orderId: string; amount: number; pendingId?: string } | null>(null);

  const paymentInProgress =
    razorpayModalVisible ||
    paymentReturnBusy ||
    razorpayCreating ||
    paymentStatusPhase != null ||
    awaitingGatewayUi ||
    simulatedPaymentOrder != null;

  useFocusEffect(
    useCallback(() => {
      if (paymentInProgress) return;
      // One refresh max — never pair refetch() with invalidateQueries (that
      // double-hit GET /subscription/current on every checkout focus).
      void queryClient.refetchQueries({
        queryKey: CURRENT_SUBSCRIPTION_QUERY_KEY,
        type: "active",
        stale: true,
      });
    }, [queryClient, paymentInProgress])
  );

  /**
   * Idempotency key for the current checkout attempt. Generated on first
   * "Place order" tap and cleared on success / cancel / address change, so
   * retries of the SAME user-intent collapse to a single pending order, while
   * a new intent (e.g. after editing the cart) gets a fresh key.
   */
  const idempotencyKeyRef = useRef<string | null>(null);
  const instructionsHydratedForAddressRef = useRef<number | null>(null);
  /** Latest checkout ETA preview — read in order-success callbacks (mutations defined above useMemo). */
  const checkoutDeliveryEtaRef = useRef({ label: "", etaMaxMinutes: 0 });

  useEffect(() => {
    void peekPendingCheckoutPayment().then((pending) => {
      if (pending?.idempotencyKey && !idempotencyKeyRef.current) {
        idempotencyKeyRef.current = pending.idempotencyKey;
      }
    });
  }, []);

  const { data: addresses = EMPTY_ADDRESSES, isLoading: addressesLoading } = useQuery({
    queryKey: ["addresses"],
    queryFn: () => addressService.getAddresses(),
  });

  const { data: userProfile } = useQuery({
    queryKey: ["me", "profile"],
    queryFn: () => profileService.getProfile(),
    staleTime: 60_000,
  });

  const authSession = useAuthStore((s) => s.session);
  const authHydrated = useAuthStore((s) => s.hydrated);

  const gatiCashBalanceQ = useQuery({
    queryKey: ["wallet", "balance"],
    queryFn: () => walletService.getBalance(),
    enabled: authHydrated && !!authSession,
    staleTime: 60_000,
    retry: false,
  });

  const gatiCashAvailable = useMemo(() => {
    const raw = gatiCashBalanceQ.data?.available_balance ?? gatiCashBalanceQ.data?.balance ?? 0;
    return roundBillAmount(Math.max(0, raw));
  }, [gatiCashBalanceQ.data?.available_balance, gatiCashBalanceQ.data?.balance]);

  const sessionCoords = useLocationStore((s) => s.coords);
  const locationSource = useLocationStore((s) => s.locationSource);
  const setAddressAndCoords = useLocationStore((s) => s.setAddressAndCoords);
  const liveLocationAddress = useLocationStore((s) => s.address);

  const { data: activeLocation } = useQuery({
    queryKey: ["active-location"],
    queryFn: () => addressService.getActiveLocation(),
    // Address changes are explicitly invalidated elsewhere (address picker,
    // handoff flow below) — staleTime: 0 forced a network round trip on
    // every checkout open, adding latency before pricing/quote can settle.
    staleTime: 60_000,
  });

  useFocusEffect(
    useCallback(() => {
      const handoff = useCheckoutAddressHandoffStore.getState().consumePending();
      if (
        handoff?.addressId != null &&
        Number.isFinite(handoff.addressId) &&
        merchantId
      ) {
        if (handoff.serviceable === false) {
          setSelectedAddressId(null);
          setAddressSheetVisible(true);
          setOutOfZoneMessageVisible(true);
        } else if (handoff.serviceable === true) {
          // Address cache was optimistically populated before navigation, so
          // delivery row + Place Order footer render on the first checkout frame.
          idempotencyKeyRef.current = null;
          setSelectedAddressId(handoff.addressId);
          setAddressSheetVisible(false);
          instructionsHydratedForAddressRef.current = null;
        } else {
        // A newly-created address is only handed into checkout after the
        // canonical store quote confirms it is deliverable.
        void getStoreDeliveryQuote({
          storeId: merchantId,
          addressId: handoff.addressId,
          serviceType: "FOOD",
          skipCache: true,
        })
          .then((quote) => {
            if (!quote.serviceable) {
              setSelectedAddressId(null);
              setAddressSheetVisible(true);
              setOutOfZoneMessageVisible(true);
              return;
            }
            idempotencyKeyRef.current = null;
            setSelectedAddressId(handoff.addressId);
            setAddressSheetVisible(false);
            instructionsHydratedForAddressRef.current = null;
          })
          .catch(() => {
            setSelectedAddressId(null);
            setAddressSheetVisible(true);
            Alert.alert(
              "Could not verify address",
              "Please check your connection and select the address again."
            );
          });
        }
      }
    }, [merchantId, queryClient])
  );

  const resetStatusBarBackground = useScreenChromeStore((s) => s.resetStatusBarBackground);

  useFocusEffect(
    useCallback(() => {
      if (isCheckoutSheet) return;
      const headerBg = isDiscoveryDark ? DiscoveryColors.bg : CHECKOUT_HEADER_BG;
      useScreenChromeStore.setState({
        statusBarBackground: headerBg,
        statusBarStyle: isDiscoveryDark ? "light" : "dark",
        // Checkout stack already owns top inset. Keep spacer off-guard: `true` here
        // gets overwritten to a white bar by StatusBarRouteChromeGuard.
        hideStatusBarSpacer: false,
      });
      RNStatusBar.setHidden(false, "none");
      RNStatusBar.setBarStyle(isDiscoveryDark ? "light-content" : "dark-content", true);
      if (Platform.OS === "android") {
        RNStatusBar.setTranslucent(false);
        RNStatusBar.setBackgroundColor(headerBg, true);
      }
      return () => resetStatusBarBackground();
    }, [isCheckoutSheet, isDiscoveryDark, resetStatusBarBackground])
  );

  // Only a serviceability-validated id can become the checkout address.
  // Candidate resolution (nearby/default/handoff) happens below and must pass
  // the canonical store quote before writing selectedAddressId.
  const selectedAddress = useMemo(() => {
    if (selectedAddressId == null) return undefined;
    return addresses.find((a) => a.id === selectedAddressId) ?? undefined;
  }, [addresses, selectedAddressId]);

  const hasDeliveryAddress = selectedAddress != null;
  const needsDeliveryAddress =
    deliveryType === "delivery" && !hasDeliveryAddress;
  const deliveryFeePending = needsDeliveryAddress;

  const checkoutAddressServiceability = useQueries({
    queries: addresses.map((addr) => ({
      queryKey: ["store-delivery-quote", merchantId, addr.id, "checkout-address-sheet"],
      queryFn: () =>
        getStoreDeliveryQuote({
          storeId: merchantId!,
          addressId: addr.id,
          serviceType: "FOOD",
        }),
      enabled: addressSheetVisible && !!merchantId,
      staleTime: 5 * 60 * 1000,
      gcTime: 15 * 60 * 1000,
    })),
  });

  const checkoutReceiverSummary = useMemo(() => {
    return formatCheckoutReceiverLine(checkoutReceiverName, checkoutReceiverMobile);
  }, [checkoutReceiverName, checkoutReceiverMobile]);

  const hasCheckoutReceiverDetails =
    checkoutReceiverName.trim().length > 0 && checkoutReceiverMobile.trim().length > 0;

  const profileContactName = userProfile?.full_name?.trim() || "";
  const profileContactMobile = userProfile?.mobile_number?.trim() || "";

  // Every checkout visit: use logged-in profile name + number until the user
  // manually edits contact for this order. Never prefer address.contact* —
  // that stores past one-off receivers and caused stale wrong names.
  useEffect(() => {
    if (receiverManuallyEditedRef.current) return;
    if (profileContactName) setCheckoutReceiverName(profileContactName);
    if (profileContactMobile) setCheckoutReceiverMobile(profileContactMobile);
  }, [profileContactName, profileContactMobile]);

  /** Clear then rehydrate rider instructions whenever the delivery address changes. */
  useEffect(() => {
    if (!selectedAddress) {
      instructionsHydratedForAddressRef.current = null;
      setDeliveryPartnerNote("");
      setLeaveAtDoor(false);
      setInstrLeaveWithGuard(false);
      setInstrAvoidCalling(false);
      setInstrDontRingBell(false);
      setInstrPetAtHome(false);
      return;
    }
    if (instructionsHydratedForAddressRef.current === selectedAddress.id) return;
    instructionsHydratedForAddressRef.current = selectedAddress.id;
    if (!selectedAddress.deliveryInstructionsList?.length) {
      setDeliveryPartnerNote("");
      // New addresses start with the checkout's default safe instruction.
      setLeaveAtDoor(true);
      setInstrLeaveWithGuard(false);
      setInstrAvoidCalling(false);
      setInstrDontRingBell(false);
      setInstrPetAtHome(false);
      return;
    }
    const parsed = parseDeliveryInstructionsList(selectedAddress.deliveryInstructionsList);
    setDeliveryPartnerNote(parsed.note);
    setLeaveAtDoor(parsed.leaveAtDoor);
    setInstrLeaveWithGuard(parsed.leaveWithGuard);
    setInstrAvoidCalling(parsed.avoidCalling);
    setInstrDontRingBell(parsed.dontRingBell);
    setInstrPetAtHome(parsed.petAtHome);
  }, [selectedAddress?.id, selectedAddress?.deliveryInstructionsList]);

  const saveDeliveryPartnerInstructions = useCallback(
    async (list: string[]) => {
      if (!selectedAddress) return;
      await addressService.updateAddress(selectedAddress.id, { deliveryInstructionsList: list });
      await queryClient.invalidateQueries({ queryKey: ["addresses"] });
      instructionsHydratedForAddressRef.current = selectedAddress.id;
      const parsed = parseDeliveryInstructionsList(list);
      setDeliveryPartnerNote(parsed.note);
      setLeaveAtDoor(parsed.leaveAtDoor);
      setInstrLeaveWithGuard(parsed.leaveWithGuard);
      setInstrAvoidCalling(parsed.avoidCalling);
      setInstrDontRingBell(parsed.dontRingBell);
      setInstrPetAtHome(parsed.petAtHome);
    },
    [queryClient, selectedAddress]
  );

  const checkoutDeliveryInstructionSeed = useMemo(
    () =>
      buildDeliveryInstructionsList({
        note: deliveryPartnerNote,
        leaveAtDoor,
        leaveWithGuard: instrLeaveWithGuard,
        avoidCalling: instrAvoidCalling,
        dontRingBell: instrDontRingBell,
        petAtHome: instrPetAtHome,
      }),
    [
      deliveryPartnerNote,
      leaveAtDoor,
      instrLeaveWithGuard,
      instrAvoidCalling,
      instrDontRingBell,
      instrPetAtHome,
    ]
  );

  // Keep "active location" and global location pin in sync with the checkout delivery address.
  // Only promote to locationSource "selected" when the user is already on a selected pin
  // or explicitly chose an address in this checkout — never when browsing on live GPS
  // with a far-away default address auto-filled.
  useEffect(() => {
    if (!selectedAddress) return;

    const lat = selectedAddress.latitude;
    const lng = selectedAddress.longitude;

    const sameAsSession =
      sessionCoords != null &&
      Math.abs(sessionCoords.latitude - lat) < 1e-6 &&
      Math.abs(sessionCoords.longitude - lng) < 1e-6;

    const activeLat = activeLocation?.latitude;
    const activeLng = activeLocation?.longitude;
    const sameAsActive =
      activeLat != null &&
      activeLng != null &&
      Math.abs(activeLat - lat) < 1e-6 &&
      Math.abs(activeLng - lng) < 1e-6;

    if (locationSource === "current") {
      // Live GPS: sync pin coords only when checkout snapped to a nearby saved row.
      // Omit addressId so we never clear a concurrent Saved Address binding.
      const nearGps =
        sessionCoords != null &&
        matchSavedAddressIdNearCoords(addresses, sessionCoords.latitude, sessionCoords.longitude, 0.25) ===
          selectedAddress.id;
      if (nearGps && !sameAsActive) {
        addressService
          .setActiveLocation({
            latitude: lat,
            longitude: lng,
            address: selectedAddress.fullAddress,
          })
          .catch(() => {});
      }
      return;
    }

    if (
      sameAsSession &&
      sameAsActive &&
      locationSource === "selected" &&
      activeLocation?.addressId === selectedAddress.id
    ) {
      return;
    }

    // Update local app "selected" location (used by merchants list + merchant detail).
    if (!sameAsSession || locationSource !== "selected") {
      setAddressAndCoords(
        {
          primary: selectedAddress.label ?? "Delivery location",
          secondary: [selectedAddress.city, selectedAddress.state].filter(Boolean).join(", "),
          fullAddress: selectedAddress.fullAddress,
          city: selectedAddress.city ?? null,
          state: selectedAddress.state ?? null,
          pincode: selectedAddress.pincode ?? null,
        },
        { latitude: lat, longitude: lng },
        { source: "selected" }
      );
    }

    // Best-effort: update backend active location so future sessions/devices are consistent.
    if (!sameAsActive || activeLocation?.addressId !== selectedAddress.id) {
      addressService
        .setActiveLocation({
          latitude: lat,
          longitude: lng,
          address: selectedAddress.fullAddress,
          addressId: selectedAddress.id,
        })
        .catch(() => {});
    }
  }, [
    activeLocation?.latitude,
    activeLocation?.longitude,
    activeLocation?.addressId,
    addresses,
    locationSource,
    sessionCoords?.latitude,
    sessionCoords?.longitude,
    selectedAddress?.id,
    selectedAddress?.latitude,
    selectedAddress?.longitude,
    selectedAddress?.fullAddress,
    selectedAddress?.label,
    selectedAddress?.city,
    selectedAddress?.state,
    selectedAddress?.pincode,
    setAddressAndCoords,
  ]);

  /**
   * Delivery pin must follow the same source as home / "Select a location":
   * 1) Backend-bound activeLocation.addressId (Saved / Add New)
   * 2) In-memory map pin when user chose a saved address or map (locationSource === "selected")
   * 3) Nearby saved address to live GPS (when source === "current")
   * 4) Server active-location coords only when source is selected
   * Never auto-pick a far default/home while on live GPS.
   */
  useEffect(() => {
    if (addresses.length === 0 || selectedAddressId != null || !merchantId) return;

    let resolved: number | null = null;
    if (
      locationSource !== "current" &&
      activeLocation?.addressId != null &&
      addresses.some((a) => a.id === activeLocation.addressId)
    ) {
      resolved = activeLocation.addressId;
    }
    if (resolved == null && sessionCoords && locationSource === "selected") {
      resolved = matchSavedAddressIdNearCoords(
        addresses,
        sessionCoords.latitude,
        sessionCoords.longitude,
        0.25
      );
    }
    if (resolved == null && sessionCoords && locationSource === "current") {
      resolved = matchSavedAddressIdNearCoords(
        addresses,
        sessionCoords.latitude,
        sessionCoords.longitude,
        0.25
      );
    }
    if (
      resolved == null &&
      locationSource === "selected" &&
      activeLocation?.latitude != null &&
      activeLocation.longitude != null
    ) {
      resolved = matchSavedAddressIdNearCoords(
        addresses,
        activeLocation.latitude,
        activeLocation.longitude,
        0.08
      );
    }

    // Never invent a far default/home — prompt Select Address instead.
    if (resolved == null) return;
    const candidateId = resolved;
    const fromBackendBinding =
      locationSource !== "current" && activeLocation?.addressId === candidateId;

    // Bind immediately so billing can price this drop in the same request.
    // The quote below only clears the pin if the store cannot deliver there.
    // Waiting for that quote first left Total Bill on a skeleton for the whole
    // route lookup, then started billing only after it returned.
    setSelectedAddressId((prev) => prev ?? candidateId);

    let cancelled = false;
    void getStoreDeliveryQuote({
      storeId: merchantId,
      addressId: candidateId,
      serviceType: "FOOD",
    })
      .then((quote) => {
        if (cancelled) return;
        if (quote.serviceable) return;
        setSelectedAddressId((prev) => (prev === candidateId ? null : prev));
        if (fromBackendBinding) setOutOfZoneMessageVisible(true);
      })
      .catch(() => {
        // Strict fail-closed for proximity/default candidates only.
        // Backend-bound id stays until quote proves unserviceable.
      });
    return () => {
      cancelled = true;
    };
  }, [
    addresses,
    selectedAddressId,
    merchantId,
    sessionCoords?.latitude,
    sessionCoords?.longitude,
    locationSource,
    activeLocation?.latitude,
    activeLocation?.longitude,
    activeLocation?.addressId,
  ]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const readiness = await getDeviceLocationReadiness();
        if (!readiness.isReady) {
          useLocationStore.getState().promptLocationPermissionIfNeeded({
            skipDeviceFetch: true,
          });
          return;
        }
        const { coords } = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (cancelled) return;
        const result = await reverseGeocode(coords.longitude, coords.latitude);
        if (cancelled) return;
        setCurrentLocationCoords({ latitude: coords.latitude, longitude: coords.longitude });
        setCurrentLocationDisplay({
          label: "Current location",
          fullAddress: result.fullAddress,
        });
      } catch {
        if (!cancelled) setCurrentLocationDisplay({ label: "Current location", fullAddress: "Enable location to set" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const { data: merchant } = useQuery({
    queryKey: ["merchant", merchantId],
    queryFn: () => merchantService.getMerchantById(merchantId!),
    enabled: !!merchantId,
    // Fresh menu prices within 30s; realtime invalidation handles merchant edits.
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    staleTime: 30_000,
  });
  merchantMenuRef.current = merchant?.menu;

  const storeOffersGeo = useMemo(
    () => ({
      // Prefer checkout delivery address geo while checkout is open.
      pincode: selectedAddress?.pincode ?? liveLocationAddress?.pincode ?? null,
      state: selectedAddress?.state ?? liveLocationAddress?.state ?? null,
      city: selectedAddress?.city ?? liveLocationAddress?.city ?? null,
      lat: selectedAddress?.latitude ?? sessionCoords?.latitude ?? null,
      lng: selectedAddress?.longitude ?? sessionCoords?.longitude ?? null,
    }),
    [
      selectedAddress?.pincode,
      selectedAddress?.state,
      selectedAddress?.city,
      selectedAddress?.latitude,
      selectedAddress?.longitude,
      liveLocationAddress?.pincode,
      liveLocationAddress?.state,
      liveLocationAddress?.city,
      sessionCoords?.latitude,
      sessionCoords?.longitude,
    ]
  );

  const storeOffersQuery = useQuery({
    queryKey: buildStoreOffersQueryKey(merchantId ?? "", storeOffersGeo),
    queryFn: () =>
      offersService.getStoreOffers({
        storeId: merchantId!,
        pincode: storeOffersGeo.pincode?.trim() || undefined,
        state: storeOffersGeo.state?.trim() || undefined,
        city: storeOffersGeo.city?.trim() || undefined,
        lat: storeOffersGeo.lat ?? undefined,
        lng: storeOffersGeo.lng ?? undefined,
        serviceType: billingServiceType,
      }),
    enabled: !!merchantId,
    staleTime: STORE_OFFERS_STALE_MS,
  });
  const storeOffersData = storeOffersQuery.data;

  const itemOfferById = useMemo(() => {
    const offers = storeOffersData?.merchant_offers ?? [];
    if (!merchant?.menu?.length) return new Map();
    const catalog = merchant.menu.map((m) => ({
      id: m.id,
      menuItemId: m.menuItemId ?? null,
      price: m.price,
      customerStrikePrice: m.basePrice != null && m.basePrice > m.price ? m.basePrice : null,
      flashSale: parseMenuFlashSale(m as unknown as Record<string, unknown>),
    }));
    return buildItemOfferDisplayMap(offers, catalog);
  }, [storeOffersData?.merchant_offers, merchant?.menu]);

  useEffect(() => {
    if (!merchantId || !merchant?.menu?.length || items.length === 0) return;
    for (const line of items) {
      const baseId = cartItemBaseId(line.menuItemId);
      const menuItem = findMenuItemByCartBaseId(merchant.menu, baseId);
      if (!isCartItemCustomizable(line, menuItem)) continue;
      const refItem = menuItem ?? {
        id: baseId,
        menuItemId: /^\d+$/.test(baseId) ? Number(baseId) : undefined,
        name: line.name,
        price: line.price,
        isVeg: line.isVeg,
        hasVariants: !!line.variantId,
        hasAddons: (line.addons?.length ?? 0) > 0,
        hasCustomizations: !!(line.variantId || line.variantName || (line.addons?.length ?? 0) > 0),
      };
      void prefetchMenuItemFullConfig(
        queryClient,
        merchantId,
        resolveFullConfigItemId(refItem)
      );
    }
  }, [merchantId, merchant?.menu, items, queryClient]);

  // Whenever the menu refreshes, push the live per-item price into the cart
  // store so the cart UI displays the same number the menu list shows. This
  // matters for items added before a commission rate change or before a
  // subscription benefit kicked in — without this the cart would keep showing
  // the stale add-time price even though the bill is server-recalculated.
  useEffect(() => {
    if (!merchant?.menu || merchant.menu.length === 0 || items.length === 0) return;
    // Heal legacy classic-home lines that stored public SKU instead of menu PK.
    resolveMenuItemIdsFromCatalog(
      merchant.menu.map((m) => ({ id: m.id, menuItemId: m.menuItemId ?? null }))
    );
    const priceById: Record<string, number> = {};
    for (const m of merchant.menu) {
      if (typeof m.price === "number" && Number.isFinite(m.price)) {
        priceById[m.id] = m.price;
        // Cart lines may store numeric PK (billing) or public SKU (legacy classic add).
        if (m.menuItemId != null && Number.isFinite(m.menuItemId) && m.menuItemId > 0) {
          priceById[String(m.menuItemId)] = m.price;
        }
      }
    }
    if (Object.keys(priceById).length > 0) {
      syncPricesFromMap(priceById);
    }
    // Intentionally omit `items` from deps — we react to menu changes only;
    // sync helpers read the latest items via the store getter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchant?.menu, resolveMenuItemIdsFromCatalog, syncPricesFromMap]);

  // Eligibility is computed live in buildItemsWithSnapshots for billing.
  // Persist a best-effort cart flag for other screens without rewriting when unchanged
  // (a mid-checkout rewrite used to churn React Query keys).
  useEffect(() => {
    if (!merchant?.menu || items.length === 0) return;
    const eligibleById: Record<string, boolean> = {};
    for (const line of items) {
      const baseId = cartItemBaseId(line.menuItemId);
      const menuItem = findMenuItemByCartBaseId(merchant.menu, baseId);
      const offer =
        itemOfferById.get(line.menuItemId) ?? itemOfferById.get(baseId) ?? null;
      const eligible = computeIsDiscountEligible(menuItem, offer);
      if (line.isDiscountEligible === eligible) continue;
      eligibleById[line.menuItemId] = eligible;
      eligibleById[baseId] = eligible;
    }
    if (Object.keys(eligibleById).length === 0) return;
    syncDiscountEligibility(eligibleById);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [merchant?.menu, itemOfferById, syncDiscountEligibility, items.length]);

  const checkoutCartBannerUrl = useMemo(() => {
    if (!merchant) return null;
    const m = merchant as MerchantSummary & { imageUrl?: string | null };
    const raw = m.displayImage ?? m.banner_url ?? m.imageUrl ?? null;
    return raw ? toAbsoluteImageUrl(raw) ?? raw : null;
  }, [merchant]);

  const storeFullAddress = merchantAbout?.full_address ?? merchant?.address ?? merchant?.city ?? merchantName;

  const recheckDeliveryUnavailableGate = useCallback(
    async (_forceShow: boolean): Promise<boolean> => {
      if (deliveryType === "self_pickup") {
        setDeliveryUnavailableAlert(null);
        return true;
      }
      if (merchant?.latitude == null || merchant?.longitude == null) return true;
      const svc = await checkDispatchServiceability({
        service: "food",
        fulfillment: "delivery",
        lat: Number(merchant.latitude),
        lng: Number(merchant.longitude),
        ...(merchantAbout?.postal_code ? { pincode: String(merchantAbout.postal_code) } : {}),
        ...(merchantAbout?.state ? { state: String(merchantAbout.state) } : {}),
        ...(merchantId ? { merchantStoreId: String(merchantId) } : {}),
      });
      if (!svc.ok) return true;
      if (svc.result.serviceable || svc.result.riderOnlineCheckRequired === false) {
        setDeliveryUnavailableAlert(null);
        return true;
      }
      const isNoRider = svc.result.reason === "no_rider_available";
      // Trust the backend's accurate copy (it distinguishes "all busy" from "none
      // online in your area"); only fall back if it didn't send one.
      const alert = {
        title: isNoRider ? "No delivery partner available" : "Delivery unavailable",
        message:
          svc.result.message ||
          "We couldn't find a delivery partner for your area right now. Please try again shortly.",
      };
      // Always surface the footer banner while riders are unavailable (Magicpin-style).
      setDeliveryUnavailableAlert(alert);
      return false;
    },
    [
      deliveryType,
      merchant?.latitude,
      merchant?.longitude,
      merchantAbout?.postal_code,
      merchantAbout?.state,
      merchantId,
    ]
  );

  useEffect(() => {
    recheckDeliveryUnavailableGateRef.current = recheckDeliveryUnavailableGate;
  }, [recheckDeliveryUnavailableGate]);

  // Re-check rider availability once on delivery select; poll only while the gate is blocking checkout.
  useEffect(() => {
    if (deliveryType !== "delivery") return;
    if (merchant?.latitude == null || merchant?.longitude == null) return;
    void recheckDeliveryUnavailableGate(true);
    if (deliveryUnavailableAlert == null) return;
    const id = setInterval(() => {
      void recheckDeliveryUnavailableGate(false);
    }, 15_000);
    return () => clearInterval(id);
  }, [
    deliveryType,
    deliveryUnavailableAlert,
    merchant?.latitude,
    merchant?.longitude,
    merchantId,
    recheckDeliveryUnavailableGate,
  ]);

  const refreshRiderAvailability = useCallback(async () => {
    setRiderAvailabilityRefreshing(true);
    try {
      await recheckDeliveryUnavailableGate(true);
    } finally {
      setRiderAvailabilityRefreshing(false);
    }
  }, [recheckDeliveryUnavailableGate]);

  const openCheckoutAddressSheet = useCallback(() => {
    setAddressSheetVisible(true);
  }, []);

  const deleteCheckoutAddressMutation = useMutation({
    mutationFn: (id: number) => addressService.deleteAddress(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["addresses"] });
      await queryClient.invalidateQueries({ queryKey: ["active-location"] });
      const { applyActiveLocationFromBackend } = await import(
        "@/lib/applyActiveLocationFromBackend"
      );
      await applyActiveLocationFromBackend(queryClient);
      const { promptCartIfLocationBrokeServiceability } = await import(
        "@/lib/promptCartIfLocationBrokeServiceability"
      );
      void promptCartIfLocationBrokeServiceability(queryClient);
      setSelectedAddressId((prev) => {
        const active = queryClient.getQueryData<{ addressId?: number | null }>([
          "active-location",
        ]);
        if (prev != null && active?.addressId != null && prev !== active.addressId) {
          return active.addressId;
        }
        if (prev != null && active?.addressId == null) return null;
        return prev;
      });
    },
  });

  const selectAddressFromCheckoutSheet = useCallback(
    async (addr: Address) => {
      if (addressSheetBusyId != null) return;
      if (!merchantId) return;
      setAddressSheetBusyId(addr.id);
      try {
        // Revalidate immediately before mutation so a stale row quote can
        // never promote an out-of-zone address to active/default.
        const quote = await getStoreDeliveryQuote({
          storeId: merchantId,
          addressId: addr.id,
          serviceType: "FOOD",
          skipCache: true,
        });
        if (!quote.serviceable) {
          setOutOfZoneMessageVisible(true);
          return;
        }
        idempotencyKeyRef.current = null;
        // Mirror the home-page picker: update active-location, persist this
        // pick as the customer's default (so re-opening any screen uses it),
        // then invalidate the local cache. setAddressDefault is best-effort —
        // local state still updates if the network call fails.
        await Promise.all([
          addressService.setActiveLocation({
            latitude: addr.latitude,
            longitude: addr.longitude,
            address: addr.fullAddress,
            addressId: addr.id,
          }),
          addressService.setAddressDefault(addr.id).catch(() => {}),
        ]);
        const primary = addr.label ?? "Other";
        setAddressAndCoords(
          {
            primary,
            secondary: addr.fullAddress.slice(0, 80),
            fullAddress: addr.fullAddress,
            city: addr.city ?? null,
            state: addr.state ?? null,
            pincode: addr.pincode ?? null,
          },
          { latitude: addr.latitude, longitude: addr.longitude },
          { source: "selected" }
        );
        setSelectedAddressId(addr.id);
        await queryClient.invalidateQueries({ queryKey: ["addresses"] });
        await queryClient.invalidateQueries({ queryKey: ["active-location"] });
        await queryClient.invalidateQueries({ queryKey: ["store-delivery-quote"] });
        await queryClient.invalidateQueries({ queryKey: ["billing-calculate"] });
        await queryClient.invalidateQueries({ queryKey: ["billing-checkout-offers"] });
        void invalidateFoodHomeLocationQueries(queryClient);
        setAddressSheetVisible(false);
      } catch {
        Alert.alert("Could not update address", "Please try again.");
      } finally {
        setAddressSheetBusyId(null);
      }
    },
    [addressSheetBusyId, merchantId, queryClient, setAddressAndCoords]
  );

  const shareCheckoutAddress = useCallback(async (addr: Address) => {
    try {
      await shareAddressViaLink(addr);
    } catch {
      Alert.alert("Share failed", "Could not create address link. Please try again.");
    }
  }, []);

  const confirmDeleteCheckoutAddress = useCallback(
    (addr: Address) => {
      Alert.alert("Delete address?", "Remove this saved address?", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              try {
                idempotencyKeyRef.current = null;
                await deleteCheckoutAddressMutation.mutateAsync(addr.id);
                if (selectedAddressId === addr.id) {
                  setSelectedAddressId(null);
                }
              } catch {
                Alert.alert("Could not delete", "Please try again.");
              }
            })();
          },
        },
      ]);
    },
    [deleteCheckoutAddressMutation, selectedAddressId]
  );

  const openCheckoutAddressEditMap = useCallback(
    (addr: Address) => {
      setAddressSheetVisible(false);
      router.push({
        pathname: "/location-address",
        params: {
          latitude: String(addr.latitude),
          longitude: String(addr.longitude),
          addressId: String(addr.id),
          primary: addr.label ?? addr.fullAddress.slice(0, 40),
          afterSaveReturn: "checkout",
        },
      });
    },
    [router]
  );

  const openReceiverSheet = useCallback(() => {
    if (!selectedAddress) return;
    setReceiverDraftName(
      checkoutReceiverName.trim() || profileContactName || ""
    );
    setReceiverDraftMobile(
      checkoutReceiverMobile.trim() || profileContactMobile || ""
    );
    setReceiverSheetVisible(true);
  }, [
    selectedAddress,
    checkoutReceiverName,
    checkoutReceiverMobile,
    profileContactName,
    profileContactMobile,
  ]);

  const pickReceiverFromContacts = useCallback(async () => {
    try {
      const { status } = await Contacts.requestPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Contacts", "Please allow access to pick someone from your contacts.");
        return;
      }
      const c = await Contacts.presentContactPickerAsync();
      if (!c) return;
      const composed = [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
      const dn = (typeof c.name === "string" ? c.name : composed).trim();
      const raw = c.phoneNumbers?.[0]?.number?.replace(/[\s-]/g, "") ?? "";
      if (dn) setReceiverDraftName(dn);
      if (raw) setReceiverDraftMobile(raw);
    } catch {
      Alert.alert("Contacts", "Contact picker is not available on this device.");
    }
  }, []);

  const saveReceiverDetails = useCallback(async () => {
    if (!selectedAddress) return;
    const contactName = receiverDraftName.trim() || null;
    const contactMobile = receiverDraftMobile.trim().replace(/\s+/g, "") || null;
    if (!contactName || !contactMobile) {
      Alert.alert("Receiver details", "Please enter both name and mobile number.");
      return;
    }
    // This-order override only — next checkout still seeds from logged-in profile.
    receiverManuallyEditedRef.current = true;
    setCheckoutReceiverName(contactName);
    setCheckoutReceiverMobile(contactMobile);
    setReceiverSheetVisible(false);
  }, [selectedAddress, receiverDraftName, receiverDraftMobile]);

  const currentVsSelectedDistanceKm = useMemo(() => {
    if (!selectedAddress || !currentLocationCoords) return null;
    return haversineKm(
      selectedAddress.latitude,
      selectedAddress.longitude,
      currentLocationCoords.latitude,
      currentLocationCoords.longitude
    );
  }, [selectedAddress, currentLocationCoords]);

  /** Full item+addon cart — listing API scales eligible share from this. */
  const clientFullCartSubtotal = useMemo(() => computeFullCartSubtotal(items), [items]);

  /**
   * Optimistic checkout-offer base — only lines without item Boost/BOGO.
   * Never fall back to full cart when every line already has an item promo
   * (that incorrectly unlocked coupons / missed-offer sheets).
   */
  const clientEligibleCheckoutSubtotal = useMemo(
    () => computeEligibleCheckoutSubtotal(items, itemOfferById),
    [items, itemOfferById]
  );

  /**
   * Debounced cart snapshot — only this (not live `items`) feeds the network-bound
   * billing/offers queries below, so rapid +/- taps coalesce into one request instead
   * of one per tap. Everything the user actually SEES (quantity, per-line price, the
   * optimistic grand total further down) still reacts to live `items` instantly.
   */
  const debouncedItems = useDebouncedValue(items, CART_QTY_BILLING_DEBOUNCE_MS);
  const debouncedClientFullCartSubtotal = useMemo(
    () => roundBillAmount(computeFullCartSubtotal(debouncedItems)),
    [debouncedItems]
  );
  const debouncedClientEligibleCheckoutSubtotal = useMemo(
    () => roundBillAmount(computeEligibleCheckoutSubtotal(debouncedItems, itemOfferById)),
    [debouncedItems, itemOfferById]
  );

  const tipValue = useMemo(
    () => Math.max(0, Math.min(TIP_CUSTOM_MAX, tipSliderValue)),
    [tipSliderValue]
  );

  /** Reset tip when opening checkout for a store — never carry over from scroll glitches. */
  useEffect(() => {
    setTipSliderValue(0);
    setTipCustomMode(false);
    setTipCustomInput("");
  }, [merchantId]);

  const donationValue = donationEnabled
    ? donationPreset !== "custom" && donationPreset != null
      ? Number(donationPreset)
      : (() => {
          const n = parseFloat(String(donationAmount).replace(/[^\d.]/g, ""));
          return Number.isFinite(n) ? Math.max(0, n) : 0;
        })()
    : 0;

  const debouncedTipForBilling = useDebouncedValue(tipValue, BILLING_INPUT_DEBOUNCE_MS);
  const debouncedDonationForBilling = useDebouncedValue(donationValue, BILLING_INPUT_DEBOUNCE_MS);
  // Offer / coupon pins must settle before re-keying billing — otherwise each
  // sync effect aborts the in-flight POST /billing/calculate (AbortSignal) and
  // the bill never lands while the UI falsely says "check your connection".
  const debouncedPlatformOfferIdForBilling = useDebouncedValue(
    selectedPlatformOfferId,
    BILLING_INPUT_DEBOUNCE_MS
  );
  const debouncedMerchantOfferIdForBilling = useDebouncedValue(
    selectedMerchantOfferId,
    BILLING_INPUT_DEBOUNCE_MS
  );
  const debouncedCouponCodeForBilling = useDebouncedValue(
    appliedCouponCode,
    BILLING_INPUT_DEBOUNCE_MS
  );
  const debouncedForceNoAutoOfferForBilling = useDebouncedValue(
    forceNoAutoOffer,
    BILLING_INPUT_DEBOUNCE_MS
  );

  const clearCheckoutDonation = useCallback(() => {
    setDonationEnabled(false);
    setDonationPreset(null);
    setDonationAmount("");
  }, []);

  const handleBillTipSelect = useCallback((amount: number) => {
    setTipCustomMode(false);
    setTipCustomInput("");
    setTipSliderValue(amount);
  }, []);

  const handleBillTipCustomMode = useCallback(() => {
    setTipCustomMode(true);
    const n = parseFloat(String(tipCustomInput).replace(/[^\d.]/g, ""));
    setTipSliderValue(Number.isFinite(n) ? Math.min(TIP_CUSTOM_MAX, Math.max(0, Math.round(n))) : 0);
  }, [tipCustomInput]);

  const handleBillTipCustomInputChange = useCallback((v: string) => {
    const cleaned = v.replace(/[^\d.]/g, "");
    setTipCustomInput(cleaned);
    const n = parseFloat(cleaned);
    setTipSliderValue(Number.isFinite(n) ? Math.min(TIP_CUSTOM_MAX, Math.max(0, Math.round(n))) : 0);
  }, []);

  const handleDonationAmountChange = useCallback((v: string) => {
    setDonationAmount(v.replace(/[^\d.]/g, ""));
  }, []);

  const handleDonationPresetPress = useCallback(
    (amt: 5 | 10 | 15 | "custom") => {
      if (donationEnabled && donationPreset === amt) {
        clearCheckoutDonation();
        return;
      }
      setDonationEnabled(true);
      setDonationPreset(amt);
      if (amt !== "custom") setDonationAmount(String(amt));
      else setDonationAmount("");
    },
    [donationEnabled, donationPreset, clearCheckoutDonation]
  );

  const checkoutGratitudeProps = useMemo(
    () => ({
      tipValue,
      onTipSelect: handleBillTipSelect,
      tipCustomMode,
      onTipCustomMode: handleBillTipCustomMode,
      tipCustomInput,
      onTipCustomInputChange: handleBillTipCustomInputChange,
      donationEnabled,
      donationPreset,
      donationAmount,
      onDonationPresetPress: handleDonationPresetPress,
      onDonationClear: clearCheckoutDonation,
      onDonationAmountChange: handleDonationAmountChange,
      onFeedingInfoPress: () => setCommunityInitiativeSheetVisible(true),
      onDonateEveryOrderPress: () => setDonateWithSheetVisible(true),
      donationScope,
    }),
    [
      tipValue,
      handleBillTipSelect,
      tipCustomMode,
      handleBillTipCustomMode,
      tipCustomInput,
      handleBillTipCustomInputChange,
      donationEnabled,
      donationPreset,
      donationAmount,
      handleDonationPresetPress,
      clearCheckoutDonation,
      handleDonationAmountChange,
      donationScope,
    ]
  );

  const billSummarySheetMaxHeight = useMemo(
    () => Math.min(640, Math.round(windowHeight * BILL_SUMMARY_SHEET_HEIGHT_RATIO)),
    [windowHeight]
  );

  /**
   * Order-payload snapshot — ALWAYS built from the live cart, never the debounced one.
   * This is what actually gets submitted to the server on "Place Order"; it must never
   * lag behind a quantity tap the user just made.
   */
  const itemsWithSnapshots = useMemo(
    () => buildItemsWithSnapshots(items, merchant?.menu, itemOfferById),
    [items, merchant?.menu, itemOfferById]
  );

  /**
   * Same snapshot shape, but built from the debounced cart — used ONLY to feed the
   * billing-preview network call's key/body, so rapid +/- taps coalesce into one
   * request instead of firing on every tap. Never used for order submission.
   */
  const debouncedItemsWithSnapshots = useMemo(
    () => buildItemsWithSnapshots(debouncedItems, merchant?.menu, itemOfferById),
    [debouncedItems, merchant?.menu, itemOfferById]
  );

  const billingCartKey = useMemo(
    () =>
      JSON.stringify(
        debouncedItemsWithSnapshots.map((i) => ({
          id: i.menuItemId,
          q: i.quantity,
          p: i.basePrice,
          v: i.variantId ?? null,
          n: i.specialInstructions ?? null,
          // Do NOT fingerprint eligibility (`e`) here. Offer/menu settle flips
          // isDiscountEligible after the first calculate starts; including it
          // re-keys React Query, aborts the request via AbortSignal, and leaves
          // checkout with no bill. Eligibility is still sent in the request body.
          a: (i.addons ?? []).map((ad) => [ad.addonId, ad.quantity, ad.addonPrice]),
        }))
      ),
    [debouncedItemsWithSnapshots]
  );

  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [billingCartKey]);

  const provisionalDropLat = useMemo(() => {
    const lat = sessionCoords?.latitude ?? currentLocationCoords?.latitude;
    if (lat == null || !Number.isFinite(lat)) return null;
    return Math.round(lat * 1e5) / 1e5;
  }, [sessionCoords?.latitude, currentLocationCoords?.latitude]);

  const provisionalDropLon = useMemo(() => {
    const lon = sessionCoords?.longitude ?? currentLocationCoords?.longitude;
    if (lon == null || !Number.isFinite(lon)) return null;
    return Math.round(lon * 1e5) / 1e5;
  }, [sessionCoords?.longitude, currentLocationCoords?.longitude]);

  const pickupLat =
    merchant?.latitude != null && Number.isFinite(Number(merchant.latitude))
      ? Number(merchant.latitude)
      : null;
  const pickupLon =
    merchant?.longitude != null && Number.isFinite(Number(merchant.longitude))
      ? Number(merchant.longitude)
      : null;
  const hasPickupCoords = pickupLat != null && pickupLon != null;

  const billingCalculateKeyParams: BillingCalculateKeyParams = {
    merchantId,
    // Takeaway is priced from the restaurant. Send the store coordinates so billing
    // can run without a saved address. Do not send the customer's GPS as the drop.
    addressId:
      deliveryType === "self_pickup"
        ? null
        : selectedAddress?.id != null
          ? String(selectedAddress.id)
          : null,
    dropLat: deliveryType === "self_pickup" ? pickupLat : selectedAddress == null ? provisionalDropLat : null,
    dropLon: deliveryType === "self_pickup" ? pickupLon : selectedAddress == null ? provisionalDropLon : null,
    billingCartKey,
    tipAmount: debouncedTipForBilling,
    donationAmount: debouncedDonationForBilling,
    // Platform offers apply by id — omit their display code from the billing coupon slot.
    // Debounced so pin/sync churn does not abort in-flight calculate.
    couponCode:
      debouncedPlatformOfferIdForBilling != null ? null : debouncedCouponCodeForBilling,
    selectedPlatformOfferId: debouncedPlatformOfferIdForBilling,
    selectedMerchantOfferId: debouncedMerchantOfferIdForBilling,
    forceNoAutoOffer: debouncedForceNoAutoOfferForBilling,
    // Keep subscription fields out of the key unless the upsell is actually offered —
    // otherwise plans/membership settling re-keys billing after the first settle.
    subscriptionOptIn: showSubscriptionPromo ? subscriptionOptIn : false,
    subscriptionBillingCycle: showSubscriptionPromo ? subscriptionBillingCycle : undefined,
    subscriptionPlanId: showSubscriptionPromo ? checkoutPlan?.id : undefined,
    deliveryType,
    pickupLat,
    pickupLon,
    serviceType: billingServiceType,
  };

  const canRequestBilling =
    !!merchantId &&
    items.length > 0 &&
    hasPickupCoords &&
    !paymentInProgress &&
    (deliveryType === "self_pickup" ||
      selectedAddress != null ||
      (provisionalDropLat != null && provisionalDropLon != null));

  /** Public SKU cart lines need merchant menu to map to numeric PKs before billing. */
  const billingItemsHaveResolvableIds = useMemo(() => {
    if (debouncedItemsWithSnapshots.length === 0) return false;
    return debouncedItemsWithSnapshots.every((row) => {
      const id = String(row.menuItemId ?? "").trim();
      return /^\d+$/.test(id) && Number(id) > 0;
    });
  }, [debouncedItemsWithSnapshots]);

  const billingQuery = useQuery({
    queryKey: buildBillingCalculateQueryKey(billingCalculateKeyParams),
    queryFn: () =>
      // Intentionally ignore React Query's AbortSignal. Soft key churn (offers /
      // subscription / tip debounce) was aborting in-flight POST /billing/calculate
      // via XHR; axios then reported Network Error / Request aborted and isFetching
      // never settled — checkout stuck on "Still calculating your bill…".
      billingService.calculateBill(
        buildBillingCalculateParams({
          ...billingCalculateKeyParams,
          items: debouncedItemsWithSnapshots,
          showSubscriptionPromo,
          // Prefer saved address city; fall back to live geocode so first bill
          // still has geo context when address.postalCode/state are empty placeholders.
          cityName: selectedAddress?.city ?? liveLocationAddress?.city ?? undefined,
          pincode: selectedAddress?.pincode ?? liveLocationAddress?.pincode ?? undefined,
          stateName: selectedAddress?.state ?? liveLocationAddress?.state ?? undefined,
          pickupLat: pickupLat ?? undefined,
          pickupLon: pickupLon ?? undefined,
        })
      ),
    // Offers load in parallel; their soft fields are debounced into the key so the
    // first calculate is not aborted by AbortSignal on every offer settle tick.
    enabled: canRequestBilling && billingItemsHaveResolvableIds,
    /** Keeps last bill on screen while cart/tip/donation refetch — avoids skeleton layout jump. */
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    // Axios also retries /billing/calculate network drops. Extra RQ attempts cover
    // the case where the whole adapter call fails before axios's own retry runs.
    // Never retry cancelled key-churn aborts as if they were real failures.
    retry: (failureCount, err) => {
      if (isCanceledRequestError(err)) return false;
      // A timed-out calculate is already a 45s hold. Retrying it stacks another
      // on the server and is what turned one slow bill into a Network Error.
      if (isTimeoutError(err)) return false;
      if (isNetworkError(err)) return false;
      return failureCount < 1;
    },
    retryDelay: (attempt) => Math.min(600 * 2 ** attempt, 2500),
  });

  // [PERF][CHECKOUT] billing calculate timing — logs each fetch cycle's duration so a
  // "billing section hang" shows up as a long (or never-ending) billing:end (dev only).
  const perfBillingStartRef = useRef<number | null>(null);
  useEffect(() => {
    if (billingQuery.isFetching) {
      if (perfBillingStartRef.current == null) {
        perfBillingStartRef.current = perfNow();
        checkoutPerfLog("billing:start");
      }
    } else if (perfBillingStartRef.current != null) {
      checkoutPerfLog("billing:end", perfNow() - perfBillingStartRef.current);
      perfBillingStartRef.current = null;
    }
  }, [billingQuery.isFetching]);

  // Live location from the location store — geocoded by Mapbox in the app, fresh every session.
  // Pass to backend so geo-bound platform offers resolve even when the saved address has
  // placeholder values (e.g. "—" stored when reverse-geocoding failed at save time).
  const livePincode = liveLocationAddress?.pincode ?? undefined;
  const liveState = liveLocationAddress?.state ?? undefined;
  const liveCity = liveLocationAddress?.city ?? undefined;

  /**
   * Keep the last bill on screen while address / cart refetches.
   * Place Order still waits on `billMatchesSelectedAddress` so we never charge
   * a stale provisional total.
   */
  const serverBill = billingQuery.data ?? null;
  const showCheckoutTip = serverBill != null && serverBill.tipEnabled !== false;
  const showCheckoutDonation = serverBill != null && serverBill.donationEnabled !== false;

  useEffect(() => {
    if (serverBill?.tipEnabled !== false) return;
    setTipSliderValue(0);
    setTipCustomMode(false);
    setTipCustomInput("");
  }, [serverBill?.tipEnabled]);

  useEffect(() => {
    if (serverBill?.donationEnabled !== false) return;
    clearCheckoutDonation();
  }, [serverBill?.donationEnabled, clearCheckoutDonation]);

  /**
   * Live tip/donation vs last settled bill — keeps Total / GatiCash / CTA in sync while
   * billing-calculate is still debouncing (custom amounts must not only appear on the wallet row).
   */
  const gratitudePendingDelta = useMemo(() => {
    if (serverBill == null) return 0;
    const serverTip = serverBill.tipAmount ?? 0;
    const serverDonation = serverBill.donationAmount ?? 0;
    const liveTip = serverBill.tipEnabled === false ? 0 : tipValue;
    const liveDonation = serverBill.donationEnabled === false ? 0 : donationValue;
    return roundBillAmount(liveTip - serverTip + (liveDonation - serverDonation));
  }, [serverBill, tipValue, donationValue]);

  /** Settled bill finalAmount + any tip/donation still awaiting billing refetch. */
  const billFinalWithLiveGratitude = useMemo(() => {
    if (serverBill == null) return null;
    return roundBillAmount(serverBill.finalAmount + gratitudePendingDelta);
  }, [serverBill, gratitudePendingDelta]);

  useEffect(() => {
    if (deliveryType === "self_pickup") return;
    if (
      !selectedAddress ||
      billingQuery.isPlaceholderData ||
      serverBill?.serviceable !== false ||
      serverBill.unserviceableReason === "store_inactive"
    ) {
      return;
    }
    // Serviceability may change while checkout is open. Remove the stale
    // selection immediately and force the user back to a deliverable address.
    setSelectedAddressId(null);
    setAddressSheetVisible(true);
    setOutOfZoneMessageVisible(true);
    idempotencyKeyRef.current = null;
  }, [
    deliveryType,
    selectedAddress?.id,
    billingQuery.isPlaceholderData,
    serverBill?.serviceable,
    serverBill?.unserviceableReason,
  ]);

  useEffect(() => {
    if (deliveryType !== "self_pickup") return;
    setAddressSheetVisible(false);
    setOutOfZoneMessageVisible(false);
    setAlmostThereModal((current) =>
      current && /delivery address/i.test(current.message) ? null : current
    );
  }, [deliveryType]);

  /**
   * Offer Engine v2 — prefer server eligibleSubtotal (never invent from client flags).
   * While loading, use only Boost/BOGO-free lines — never full cart.
   */
  const cartSubtotalForOffers = useMemo(() => {
    const fromBill = serverBill?.eligibleSubtotal;
    if (fromBill != null && Number.isFinite(fromBill) && fromBill >= 0) return fromBill;
    return clientEligibleCheckoutSubtotal;
  }, [serverBill?.eligibleSubtotal, clientEligibleCheckoutSubtotal]);

  const serverLineEligibilityById = useMemo(() => {
    const map = new Map<
      string,
      {
        isDiscountEligible: boolean;
        ineligibilityReason: "ITEM_PROMO" | "MRP" | null;
      }
    >();
    for (const row of serverBill?.orderLineEligibility ?? []) {
      map.set(String(row.menuItemId), {
        isDiscountEligible: row.isDiscountEligible,
        ineligibilityReason: row.ineligibilityReason ?? null,
      });
    }
    return map;
  }, [serverBill?.orderLineEligibility]);
  /** Store→drop km from the billing engine (same canonical getRoute as listing). */
  const serverDistanceKm = serverBill?.distanceKm ?? null;
  const uiDistanceKm = serverDistanceKm;
  /** Serviceability comes from the server (respects store.delivery_radius_km + env fallback),
   * falling back to the platform default if the server hasn't been updated yet.
   * Only treat as out-of-zone once a delivery address is selected and the bill matches it.
   */
  /** Delivery address on the current billing request matches the user's selection. */
  const billAddressMatchesSelection =
    hasDeliveryAddress &&
    selectedAddress != null &&
    billingCalculateKeyParams.addressId === String(selectedAddress.id);
  /**
   * Authoritative for Place Order — never charge while keepPreviousData is showing a
   * prior key's bill (e.g. right after an address change).
   */
  const billMatchesSelectedAddress =
    billAddressMatchesSelection && !billingQuery.isPlaceholderData;
  /** Takeaway bills are keyed without a customer address, so they must not wait on one. */
  const billMatchesFulfillment =
    deliveryType === "self_pickup"
      ? !billingQuery.isPlaceholderData &&
        billingCalculateKeyParams.deliveryType === "self_pickup" &&
        billingCalculateKeyParams.addressId == null
      : billMatchesSelectedAddress;
  const isDeliveryOutOfRange =
    billMatchesSelectedAddress &&
    (serverBill?.serviceable === false ||
      serverBill?.unserviceableReason === "out_of_range" ||
      (uiDistanceKm != null &&
        serverBill?.serviceable == null &&
        uiDistanceKm > (serverBill?.serviceRadiusKm ?? SERVICE_RADIUS_KM)));
  const visibleDiscounts = useMemo(
    () =>
      (serverBill?.discounts ?? []).filter(
        (c) => !c.hidden && c.meta?.doesNotReducePayable !== true && c.meta?.flashSale !== true
      ),
    [serverBill?.discounts]
  );

  /** Offer IDs that are menu Boost/BOGO — folded into Item total strike, not listed again. */
  const itemSurfaceMerchantOfferIds = useMemo(() => {
    const ids = new Set<number>();
    for (const o of storeOffersData?.merchant_offers ?? []) {
      const type = String(o.offer_type ?? "").toUpperCase();
      if (type === "BOGO" || type === "BUY_X_GET_Y" || type === "BUY_N_GET_M") {
        ids.add(o.id);
        continue;
      }
      if (o.conditions_mode === "precision") continue;
      if (
        type === "CART_PERCENTAGE" ||
        type === "CART_FLAT" ||
        type === "FREE_DELIVERY" ||
        type === "COUPON" ||
        type === "TIERED" ||
        type === "BUNDLE"
      ) {
        continue;
      }
      if (type === "PERCENTAGE" || type === "FLAT") {
        if (o.conditions_mode === "boost" || o.conditions_mode == null) ids.add(o.id);
      }
    }
    return ids;
  }, [storeOffersData?.merchant_offers]);

  const merchantItemDiscountTotal = useMemo(() => {
    let sum = 0;
    for (const d of visibleDiscounts) {
      const id = d.meta?.merchantOfferId;
      if (typeof id === "number" && itemSurfaceMerchantOfferIds.has(id)) {
        sum += d.amount ?? 0;
      }
    }
    return sum;
  }, [visibleDiscounts, itemSurfaceMerchantOfferIds]);

  /**
   * Item total after Boost — whole rupees, same as menu "Get for" / line prices.
   * The billing API's own item total (net of item-surface discounts) is authoritative
   * once available; the catalog/offer-config estimate below only covers the brief
   * window before the first billing response resolves, so the item list doesn't
   * flash from struck to unstruck prices while billingQuery is still in flight.
   */
  const itemTotalNetOverride = useMemo(() => {
    if (serverBill && merchantItemDiscountTotal > 0.05) {
      return Math.max(0, Math.round(serverBill.itemTotal - merchantItemDiscountTotal));
    }

    let hasOfferLine = false;
    let net = 0;
    for (const item of items) {
      const baseId = cartItemBaseId(item.menuItemId);
      const itemOffer =
        itemOfferById.get(item.menuItemId) ?? itemOfferById.get(baseId) ?? null;
      const catalogBase =
        item.basePrice != null && item.basePrice > 0
          ? item.basePrice
          : cartLineBaseUnitPrice(item);
      const addonPerUnit = cartAddonTotalPerUnit(item);
      const boostBase = estimateBoostUnitPrice(catalogBase, itemOffer);
      if (boostBase != null && boostBase < catalogBase - 0.001) {
        hasOfferLine = true;
        net += Math.round(boostBase + addonPerUnit) * item.quantity;
      } else {
        net += Math.round(catalogBase + addonPerUnit) * item.quantity;
      }
    }
    return hasOfferLine ? Math.max(0, Math.round(net)) : null;
  }, [items, itemOfferById, serverBill, merchantItemDiscountTotal]);

  /**
   * Per Boost/item-deal offerId → rupees saved, read straight from the billing API
   * response (same source + filter as merchantItemDiscountTotal above) — never
   * re-derived from catalog price + offer config, which can silently drift from
   * what the billing engine actually computed (caps, rounding, targeting).
   */
  const itemDealSavingsByOfferId = useMemo(() => {
    const map: Record<number, number> = {};
    for (const d of visibleDiscounts) {
      const id = d.meta?.merchantOfferId;
      if (typeof id === "number" && itemSurfaceMerchantOfferIds.has(id)) {
        map[id] = (map[id] ?? 0) + (d.amount ?? 0);
      }
    }
    return map;
  }, [visibleDiscounts, itemSurfaceMerchantOfferIds]);

  /** FLASH_SALE subsidy from billing (hidden lines) — coupon sheet + bill label. */
  const flashSaleSavingsByOfferId = useMemo(() => {
    const fromBill = flashSaleSavingsMapFromDiscounts(serverBill?.discounts);
    if (Object.keys(fromBill).length > 0) return fromBill;
    const map: Record<number, number> = {};
    for (const cartItem of items) {
      const baseId = cartItemBaseId(cartItem.menuItemId);
      const offer = itemOfferById.get(cartItem.menuItemId) ?? itemOfferById.get(baseId) ?? null;
      if (!offer || offer.kind !== "flash_sale" || !(offer.offerId > 0)) continue;
      const { strike, net } = cartLineStrikeNetTotals(cartItem, itemOfferById);
      if (strike != null && strike > net + 0.005) {
        map[offer.offerId] = (map[offer.offerId] ?? 0) + (strike - net);
      }
    }
    return map;
  }, [serverBill?.discounts, items, itemOfferById]);

  const flashSaleSavingsTotal = useMemo(() => {
    const fromMap = Object.values(flashSaleSavingsByOfferId).reduce((s, n) => s + n, 0);
    if (fromMap > 0.005) return Math.round(fromMap * 100) / 100;
    const fromBill = extractFlashSaleDiscounts(serverBill?.discounts).reduce(
      (s, d) => s + (Number(d.amount) || 0),
      0
    );
    return Math.round(fromBill * 100) / 100;
  }, [flashSaleSavingsByOfferId, serverBill?.discounts]);

  const flashSaleBillLine = useMemo(() => {
    if (!(flashSaleSavingsTotal > 0.005)) return null;
    const rows = extractFlashSaleDiscounts(serverBill?.discounts);
    const first = rows[0];
    const label = (first?.label && String(first.label).trim()) || "Flash Sale";
    return { label: friendlyCheckoutDiscountLabel(label) || "Flash Sale", amount: flashSaleSavingsTotal };
  }, [flashSaleSavingsTotal, serverBill?.discounts]);

  const billVisibleDiscounts = useMemo(() => {
    if (itemSurfaceMerchantOfferIds.size === 0) return visibleDiscounts;
    return visibleDiscounts.filter((d) => {
      const id = d.meta?.merchantOfferId;
      if (typeof id === "number" && itemSurfaceMerchantOfferIds.has(id)) return false;
      return true;
    });
  }, [visibleDiscounts, itemSurfaceMerchantOfferIds]);

  const { subscriptionBenefits: subscriptionBenefitDiscounts, checkoutPromos: checkoutPromoDiscounts } =
    useMemo(() => splitCheckoutDiscounts(visibleDiscounts), [visibleDiscounts]);

  /**
   * checkoutPromoDiscounts includes item-surface Boost/BOGO (always-on, independent of
   * the "exactly one cart-level promo" rule) — every consumer that needs "the currently
   * active cart-level promo" (Precision / Platform / coupon) must use THIS list instead,
   * or an always-on Boost discount (usually larger) wins the "primary"/id lookups and
   * masks whichever cart-level offer is actually selected. Single source of truth for
   * that filter — do not re-implement it inline elsewhere.
   */
  const cartLevelCheckoutPromoDiscounts = useMemo(
    () =>
      checkoutPromoDiscounts.filter((d) => {
        const mid = d.meta?.merchantOfferId;
        return !(typeof mid === "number" && itemSurfaceMerchantOfferIds.has(mid));
      }),
    [checkoutPromoDiscounts, itemSurfaceMerchantOfferIds]
  );

  const subscriptionBenefitSavings = useMemo(
    () => subscriptionBenefitDiscounts.reduce((sum, d) => sum + (d.amount ?? 0), 0),
    [subscriptionBenefitDiscounts]
  );

  /**
   * Bill already includes membership free delivery without checkout opt-in → treat as
   * active member for UI (hides Join/APPLY upsell when /subscription/current was stale).
   */
  const membershipFreeDeliveryOnBill = subscriptionBenefitSavings > 0.005;

  /** Drop must be within plan free-delivery radius before Plus upsell is shown. */
  const membershipDeliveryWithinRadius = useMemo(() => {
    if (deliveryType !== "delivery" || !checkoutPlan?.freeDeliveryEnabled) return false;
    return isStoreWithinMembershipFreeDeliveryRadius({
      storeDistanceKm: uiDistanceKm,
      maxFreeDeliveryRadiusKm: checkoutPlan.maxFreeDeliveryRadiusKm,
    });
  }, [deliveryType, checkoutPlan, uiDistanceKm]);

  /** Single GMitra Plus delivery savings figure — upsell, ADDED state, and green applied row. */
  const membershipDeliverySavingsDisplay = useMemo(() => {
    if (!serverBill || deliveryType !== "delivery" || !checkoutPlan?.freeDeliveryEnabled) {
      return null;
    }
    const benefit =
      serverBill.subscriptionDeliveryBenefit ?? serverBill.subscriptionDeliveryBenefitEstimate ?? null;
    const quoted = serverBill.deliveryFeeQuotedInr ?? 0;
    const current =
      serverBill.deliveryFee ?? serverBill.components?.delivery?.taxable_value ?? 0;
    const strike = quoted > current + 0.005 ? quoted : null;
    return resolveMembershipDeliverySavingsDisplay({
      deliveryType,
      freeDeliveryEnabled: checkoutPlan.freeDeliveryEnabled,
      maxFreeDeliveryRadiusKm: checkoutPlan.maxFreeDeliveryRadiusKm ?? 7,
      distanceKm: uiDistanceKm,
      deliveryFeeQuotedInr: serverBill.deliveryFeeQuotedInr ?? null,
      deliveryFeeStrikeAmount: strike,
      currentDeliveryFee: current,
      serverBenefit: benefit,
      appliedBillSavings: subscriptionBenefitSavings,
      membershipOnBill: membershipFreeDeliveryOnBill,
    });
  }, [
    serverBill,
    deliveryType,
    checkoutPlan,
    uiDistanceKm,
    subscriptionBenefitSavings,
    membershipFreeDeliveryOnBill,
  ]);

  /** Platform FREE_DELIVERY (or any delivery-fee discount line) already on this bill. */
  const platformFreeDeliveryOnBill = useMemo(() => {
    for (const d of cartLevelCheckoutPromoDiscounts) {
      const kind = String(d.meta?.offerKind ?? "").toUpperCase();
      if (kind === "FREE_DELIVERY" && (d.amount ?? 0) > 0.005) return true;
      if (
        typeof d.meta?.platformOfferId === "number" &&
        (d.amount ?? 0) > 0.005 &&
        /free\s*delivery|delivery\s*discount/i.test(String(d.label ?? ""))
      ) {
        return true;
      }
    }
    if (!serverBill || deliveryType !== "delivery") return false;
    const quoted = serverBill.deliveryFeeQuotedInr ?? 0;
    if (serverBill.deliveryFee <= 0.005 && quoted > 0.005) {
      // Delivery fully waived with a quoted fee — hide subscription unlock upsell.
      return cartLevelCheckoutPromoDiscounts.some(
        (d) => typeof d.meta?.platformOfferId === "number" && (d.amount ?? 0) > 0.005
      );
    }
    return false;
  }, [cartLevelCheckoutPromoDiscounts, serverBill, deliveryType]);

  const showMembershipUpsellBase =
    showSubscriptionPromo &&
    !(membershipFreeDeliveryOnBill && !subscriptionOptIn) &&
    !platformFreeDeliveryOnBill;

  /** Exact delivery save — only when drop is inside membership free-delivery radius. */
  const hasValidMembershipSaveAmount =
    membershipDeliveryWithinRadius &&
    membershipDeliverySavingsDisplay != null &&
    membershipDeliverySavingsDisplay > 0.005;

  // Keep checkout opt-in sticky while the membership row is shown (even without a
  // delivery-save amount on this drop). Billing still applies only eligible benefits.

  /** Debounced — this query is read-only (fetches available offers, doesn't submit
   * anything), so it's safe to fully key off the debounced cart like billingQuery. */
  const checkoutCartMenuItemIds = useMemo(() => {
    const ids: string[] = [];
    for (const line of debouncedItems) {
      const raw = String(line.menuItemId ?? "").trim();
      if (!raw) continue;
      const base = cartItemBaseId(raw) || raw;
      const qty = Math.max(1, Math.floor(Number(line.quantity) || 1));
      // Repeat id by qty so checkout-offers catalog share matches cart (API uses qty=1 per id token).
      for (let i = 0; i < qty; i++) ids.push(base);
    }
    return ids;
  }, [debouncedItems]);

  const checkoutCartQtyFingerprint = useMemo(
    () =>
      debouncedItems
        .map((i) => `${cartItemBaseId(i.menuItemId)}:${i.quantity}`)
        .sort()
        .join("|"),
    [debouncedItems]
  );

  const checkoutOffersQuery = useQuery({
    queryKey: buildCheckoutOffersQueryKey({
      merchantId,
      addressId: selectedAddress?.id,
      cartQtyFingerprint: checkoutCartQtyFingerprint,
      // Address geo only — live GPS used to re-key offers after geocode settles.
      pincode: selectedAddress?.pincode ?? livePincode,
      state: selectedAddress?.state ?? liveState,
    }),
    queryFn: async () => {
      // Send full item+addon cart — backend scales min-order to the eligible share.
      const cartSubtotal = debouncedClientFullCartSubtotal;
      const data = await billingService.getCheckoutOffers({
        merchantId: merchantId!,
        addressId: selectedAddress ? String(selectedAddress.id) : null,
        dropLat: selectedAddress ? null : provisionalDropLat,
        dropLon: selectedAddress ? null : provisionalDropLon,
        cartSubtotal,
        serviceType: billingServiceType,
        pincode: selectedAddress?.pincode ?? livePincode,
        state: selectedAddress?.state ?? liveState,
        city: selectedAddress?.city ?? liveCity,
        menuItemIds: checkoutCartMenuItemIds,
      });
      // Live unlock math must use eligible checkout base (not full cart).
      return { ...data, fetchedCartSubtotal: debouncedClientEligibleCheckoutSubtotal };
    },
    enabled:
      !!merchantId &&
      items.length > 0 &&
      (!!selectedAddress || provisionalDropLat != null || !!livePincode),
    staleTime: 60_000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  });

  /**
   * First-order / platform FREE_DELIVERY still available (eligible, min-cart locked,
   * or already on the bill). While true: hide GMitra Plus; if below min cart, show
   * "Add ₹X more to avail free delivery" under Total Bill.
   */
  const freeDeliveryProgress = useMemo(
    () =>
      resolveFreeDeliveryProgress({
        platformOffers: checkoutOffersQuery.data?.platformOffers,
        platformOffersIneligible: checkoutOffersQuery.data?.platformOffersIneligible,
        cartSubtotal: clientEligibleCheckoutSubtotal,
        freeDeliveryAlreadyOnBill: platformFreeDeliveryOnBill,
      }),
    [
      checkoutOffersQuery.data?.platformOffers,
      checkoutOffersQuery.data?.platformOffersIneligible,
      clientEligibleCheckoutSubtotal,
      platformFreeDeliveryOnBill,
    ]
  );

  // Keep next to freeDeliveryProgress — late binding + React Compiler/HMR caused
  // ReferenceError: Property 'showMembershipUpsell' doesn't exist (TDZ).
  const showMembershipUpsell = useMemo(
    () => showMembershipUpsellBase && !freeDeliveryProgress.offerAvailable,
    [showMembershipUpsellBase, freeDeliveryProgress.offerAvailable]
  );

  const showFreeDeliveryAddMoreRow =
    deliveryType === "delivery" &&
    freeDeliveryProgress.offerAvailable &&
    freeDeliveryProgress.gapInr > 0 &&
    freeDeliveryProgress.offer != null &&
    !platformFreeDeliveryOnBill;

  const freeDeliveryAddMoreCopy = showFreeDeliveryAddMoreRow
    ? formatAddMoreForFreeDelivery(freeDeliveryProgress.gapInr)
    : "";

  const freeDeliveryUnlockComp = useMemo(() => {
    if (!showFreeDeliveryAddMoreRow || !freeDeliveryProgress.offer || !merchantId) {
      return null;
    }
    // "You save" must be the delivery fee this order actually waives, so the live
    // quote wins over the offer's generic estimate (a FIXED ₹30 delivery discount
    // saves only ₹18 on an ₹18 fee). buildFreeDeliveryUnlockCompensation falls back
    // to the estimate on its own when the bill has not settled yet — passing
    // `estimate ?? quote` here inverted that and let the estimate override the quote.
    return buildFreeDeliveryUnlockCompensation({
      offer: freeDeliveryProgress.offer,
      gapInr: freeDeliveryProgress.gapInr,
      merchantId,
      deliverySavingsInr: Number(serverBill?.deliveryFeeQuotedInr ?? 0) || 0,
    });
  }, [
    showFreeDeliveryAddMoreRow,
    freeDeliveryProgress.offer,
    freeDeliveryProgress.gapInr,
    merchantId,
    serverBill?.deliveryFeeQuotedInr,
  ]);

  const openFreeDeliveryUnlockSheet = useCallback(() => {
    if (!freeDeliveryUnlockComp) return;
    setSelectedMissedOfferKey(freeDeliveryUnlockComp.key);
    setFreeDeliveryUnlockSheetVisible(true);
  }, [freeDeliveryUnlockComp]);

  useEffect(() => {
    if (!showFreeDeliveryAddMoreRow) setFreeDeliveryUnlockSheetVisible(false);
  }, [showFreeDeliveryAddMoreRow]);

  /**
   * Super Admin enable/disable bumps ruleset version in the database.
   * The bill query key does not include that version, so poll it and refetch
   * the open checkout as soon as it changes. D-2: only while checkout is the
   * visible screen of a foreground app; returning to checkout re-checks once.
   */
  const liveRulesetVersion = useQuery({
    queryKey: ["billing-ruleset-version"],
    queryFn: () => billingService.getRulesetVersion(),
    // Wait until cart lines can actually bill — otherwise this poll competes with
    // menu/offers while calculate is still gated off.
    enabled: canRequestBilling && billingItemsHaveResolvableIds && !paymentInProgress,
    staleTime: 30_000,
    gcTime: 60_000,
    // Admin ruleset bumps are rare; keep idle checkout quiet so calculate wins.
    refetchInterval: checkoutRulesetPollMs({
      paymentInProgress,
      screenFocused: checkoutScreenFocused,
    }),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const refetchRulesetVersionRef = useRef(liveRulesetVersion.refetch);
  refetchRulesetVersionRef.current = liveRulesetVersion.refetch;
  const rulesetQueryEnabled = canRequestBilling && billingItemsHaveResolvableIds && !paymentInProgress;
  const rulesetFocusSeenRef = useRef(false);
  useEffect(() => {
    // Back on checkout after another screen covered it: re-check once (D-2).
    if (!checkoutScreenFocused) return;
    if (!rulesetFocusSeenRef.current) {
      rulesetFocusSeenRef.current = true;
      return;
    }
    if (rulesetQueryEnabled && liveRulesetVersion.isStale) void refetchRulesetVersionRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on focus changes
  }, [checkoutScreenFocused]);

  const rulesetSeenRef = useRef<number | null>(null);
  const rulesetRefreshAttempts = useRef(0);
  useEffect(() => {
    const live = liveRulesetVersion.data;
    const billed = billingQuery.data?.rulesetVersion;
    if (live == null || live <= 0) return;
    if (rulesetSeenRef.current !== live) {
      rulesetSeenRef.current = live;
      rulesetRefreshAttempts.current = 0;
    }
    if (billed == null || live === billed) return;
    if (billingQuery.isFetching || rulesetRefreshAttempts.current >= 2) return;
    rulesetRefreshAttempts.current += 1;
    void Promise.all([billingQuery.refetch(), checkoutOffersQuery.refetch()]);
  }, [
    liveRulesetVersion.data,
    billingQuery.data?.rulesetVersion,
    billingQuery.isFetching,
    billingQuery.refetch,
    checkoutOffersQuery.refetch,
  ]);

  /**
   * Live eligible checkout base for APPLY lock / min-order.
   * Use the *lower* of client vs settled bill so Flash/Boost/strike lines never falsely unlock APPLY.
   */
  const cartSubtotalForOffersResolved = useMemo(() => {
    const client = Math.max(
      0,
      computeEligibleCheckoutSubtotal(items, itemOfferById, serverLineEligibilityById)
    );
    const fromBill = serverBill?.eligibleSubtotal;
    if (fromBill != null && Number.isFinite(fromBill) && fromBill >= 0) {
      return Math.min(client, Math.max(0, fromBill));
    }
    return Math.min(client, Math.max(0, cartSubtotalForOffers));
  }, [
    items,
    itemOfferById,
    serverLineEligibilityById,
    serverBill?.eligibleSubtotal,
    cartSubtotalForOffers,
  ]);

  /** Every line already has offer/strikethrough price — checkout coupons must stay locked. */
  const cartOnlyItemDealLines = useMemo(
    () => cartIsOnlyItemDealLines(items, itemOfferById, serverLineEligibilityById),
    [items, itemOfferById, serverLineEligibilityById]
  );

  /** At least one cart rupee can receive checkout coupons / platform cart offers. */
  const hasEligibleCheckoutOfferBase =
    !cartOnlyItemDealLines && cartSubtotalForOffersResolved > 0.005;

  const primaryCheckoutDiscount = useMemo(() => {
    if (cartLevelCheckoutPromoDiscounts.length === 0) return null;
    return [...cartLevelCheckoutPromoDiscounts].sort((a, b) => b.amount - a.amount)[0];
  }, [cartLevelCheckoutPromoDiscounts]);

  /** Coupon code from server auto-apply (no client pin) — for Applied badges / featured hide. */
  const serverAutoAppliedCouponCode = useMemo(() => {
    if (checkoutOfferUserPinned || forceNoAutoOffer) return null;
    for (const d of cartLevelCheckoutPromoDiscounts) {
      const code = d.meta?.code;
      if (typeof code === "string" && code.trim()) return code.trim();
      const couponId = d.meta?.couponId;
      if (typeof couponId === "number" && couponId > 0) {
        const fromLabel = String(d.label ?? "").replace(/^Coupon\s+/i, "").trim();
        if (fromLabel) return fromLabel;
      }
    }
    return null;
  }, [cartLevelCheckoutPromoDiscounts, checkoutOfferUserPinned, forceNoAutoOffer]);

  const effectiveAppliedCouponCode = appliedCouponCode ?? serverAutoAppliedCouponCode;

  const couponDiscountAmount = useMemo(() => {
    if (!effectiveAppliedCouponCode || !primaryCheckoutDiscount) return 0;
    const metaCode =
      typeof primaryCheckoutDiscount.meta?.code === "string"
        ? primaryCheckoutDiscount.meta.code.trim()
        : "";
    if (
      metaCode &&
      metaCode.toUpperCase() === effectiveAppliedCouponCode.toUpperCase()
    ) {
      return primaryCheckoutDiscount.amount;
    }
    if (
      !discountMatchesCoupon(
        primaryCheckoutDiscount.label,
        effectiveAppliedCouponCode,
        appliedCouponLabel
      )
    ) {
      return 0;
    }
    return primaryCheckoutDiscount.amount;
  }, [primaryCheckoutDiscount, effectiveAppliedCouponCode, appliedCouponLabel]);

  const itemDealSavingsTotal = useMemo(
    () => Object.values(itemDealSavingsByOfferId).reduce((sum, n) => sum + n, 0),
    [itemDealSavingsByOfferId]
  );

  /** List→selling gap when billing does not return a separate item-deal discount line. */
  const clientItemDealSavings = useMemo(() => {
    let sum = 0;
    for (const cartItem of items) {
      const baseId = cartItemBaseId(cartItem.menuItemId);
      const menuItem = merchant?.menu
        ? findMenuItemByCartBaseId(merchant.menu, baseId)
        : null;
      const catalogMrp = checkoutCatalogStrikeUnit(menuItem, cartItem, itemOfferById);
      const { strike, net } = cartLineStrikeNetTotals(
        { ...cartItem, catalogMrp },
        itemOfferById
      );
      if (strike != null && strike > net + 0.005) sum += strike - net;
    }
    return roundBillAmount(sum);
  }, [items, itemOfferById, merchant?.menu]);

  const appliedItemDealSavings = useMemo(
    () =>
      Math.max(merchantItemDiscountTotal, itemDealSavingsTotal, clientItemDealSavings),
    [merchantItemDiscountTotal, itemDealSavingsTotal, clientItemDealSavings]
  );

  /** Match on-screen bill discount rows + item Boost/Get-for savings (folded out of bill list).
   * Only applied discounts — never advertised membership upsell. Subscription free-delivery
   * rows are already inside billVisibleDiscounts (counted once). */
  const checkoutSavingsTotal = useMemo(
    () =>
      computeAppliedCheckoutSavings({
        billVisibleDiscounts,
        itemDealSavings: appliedItemDealSavings,
      }),
    [billVisibleDiscounts, appliedItemDealSavings]
  );

  const missedOffersFingerprint = useMemo(() => {
    if (!hasEligibleCheckoutOfferBase) return "";
    return listMissedOfferWalletCandidates(
      checkoutOffersQuery.data,
      cartSubtotalForOffersResolved
    )
      .map((c) => `${c.source}:${c.id}`)
      .join("|");
  }, [
    hasEligibleCheckoutOfferBase,
    checkoutOffersQuery.data,
    cartSubtotalForOffersResolved,
  ]);

  const missedOfferWalletComp = useMemo(() => {
    if (!hasEligibleCheckoutOfferBase) return null;
    return resolveMissedOfferWalletCompensation(
      checkoutOffersQuery.data,
      merchantId,
      cartSubtotalForOffersResolved,
      deliveryType,
      selectedMissedOfferKey
    );
  }, [
    hasEligibleCheckoutOfferBase,
    checkoutOffersQuery.data,
    merchantId,
    cartSubtotalForOffersResolved,
    deliveryType,
    selectedMissedOfferKey,
  ]);

  /**
   * Best eligible store cart / precision offer — auto-apply + hide GatiCash unlock card.
   * Any non-item SPECIAL OFFERS row (not coupon-gated) qualifies — not only conditionsMode=precision.
   */
  const eligibleStorePrecisionOffer = useMemo(() => {
    const offers = checkoutOffersQuery.data;
    if (!offers || !hasEligibleCheckoutOfferBase) return null;

    const isCartSheetOffer = (o: {
      displaySurface?: string | null;
      autoApply?: boolean;
      requiresCouponCode?: string | null;
    }) =>
      o.displaySurface !== "item" &&
      o.autoApply !== false &&
      !o.requiresCouponCode;

    const score = (o: { estimatedSavingsInr?: number | null }) => o.estimatedSavingsInr ?? 0;

    const fromEligible = (offers.merchantOffers ?? []).filter(isCartSheetOffer);
    if (fromEligible.length > 0) {
      // Prefer precision-tagged rows when several cart offers exist.
      const precisionFirst = [...fromEligible].sort((a, b) => {
        const ap = isMerchantPrecisionOfferBlockedFromGatiCash(a) ? 1 : 0;
        const bp = isMerchantPrecisionOfferBlockedFromGatiCash(b) ? 1 : 0;
        if (bp !== ap) return bp - ap;
        return score(b) - score(a);
      });
      return precisionFirst[0] ?? null;
    }

    const fetched = offers.fetchedCartSubtotal ?? cartSubtotalForOffersResolved;
    const liveReady = (offers.merchantOffersIneligible ?? [])
      .filter(isCartSheetOffer)
      .map((o) => {
        const gap = liveUnlockGapInr({
          reason: o.reason,
          lockReason: o.lockReason,
          minOrderAmount: o.minOrderAmount,
          cartSubtotal: cartSubtotalForOffersResolved,
          fetchedCartSubtotal: fetched,
        });
        return { o, gap };
      })
      .filter((x) => x.gap <= 0)
      .map((x) => x.o);
    if (liveReady.length === 0) return null;
    return [...liveReady].sort((a, b) => score(b) - score(a))[0] ?? null;
  }, [
    checkoutOffersQuery.data,
    hasEligibleCheckoutOfferBase,
    cartSubtotalForOffersResolved,
  ]);

  const hideGatiCashUnlockCard = Boolean(eligibleStorePrecisionOffer) && !missedOfferWalletPending;

  // Auto-apply of the best eligible merchant Precision / auto_apply coupon / platform
  // offer (promo_config.auto_apply) happens server-side (checkoutExclusiveOffer.ts)
  // whenever selectedMerchantOfferId / selectedPlatformOfferId / couponCode are unset.
  // The client never soft-selects those back into billingQuery params for the auto case.

  useEffect(() => {
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    setSelectedMissedOfferKey(null);
    setMissedOfferSheetVisible(false);
    missedOfferSheetPromptKeyRef.current = null;
    // Fingerprint churn (bill recalcs) must NOT re-arm auto-prompt after a dismiss.
  }, [missedOffersFingerprint]);

  // New merchant / new checkout surface — allow one fresh auto-prompt.
  useEffect(() => {
    missedOfferAutoPromptDismissedRef.current = false;
    missedOfferSheetPromptKeyRef.current = null;
    setMissedOfferSheetVisible(false);
    setFreeDeliveryUnlockSheetVisible(false);
  }, [merchantId]);

  const displayMissedOfferWalletComp = useMemo(() => {
    const pendingComp = pendingMissedOfferWalletRef.current;
    if (missedOfferWalletPending && pendingComp) {
      // The pending comp is frozen at tap time, but its savings drive the previewed
      // total (`missedOfferUnlockDiscount`). A delivery waiver is only ever worth the
      // fee on the *current* bill, so re-read the quote rather than discount a newer
      // bill by an older fee after an address / cart change.
      if (pendingComp.offerKind === "FREE_DELIVERY") {
        const quoted = Number(serverBill?.deliveryFeeQuotedInr ?? 0) || 0;
        if (quoted > 0.005 && Math.abs(quoted - pendingComp.offerSavingsInr) > 0.005) {
          return { ...pendingComp, offerSavingsInr: quoted };
        }
      }
      return pendingComp;
    }
    // Store precision eligible/applied → hide unlock card (change via offers sheet).
    if (hideGatiCashUnlockCard) return null;
    return missedOfferWalletComp;
  }, [
    missedOfferWalletPending,
    missedOfferWalletComp,
    hideGatiCashUnlockCard,
    serverBill?.deliveryFeeQuotedInr,
  ]);

  const missedOfferWalletPendingAmount = useMemo(() => {
    if (!missedOfferWalletPending || !displayMissedOfferWalletComp) return 0;
    return displayMissedOfferWalletComp.amountInr;
  }, [missedOfferWalletPending, displayMissedOfferWalletComp]);

  const openMissedOfferUnlockSheet = useCallback(() => {
    if (!hasEligibleCheckoutOfferBase) return;
    if (missedOfferWalletComp?.key) {
      setSelectedMissedOfferKey(missedOfferWalletComp.key);
    }
    // Manual open is always allowed — clears dismiss latch for this open only.
    missedOfferAutoPromptDismissedRef.current = false;
    setMissedOfferSheetVisible(true);
  }, [hasEligibleCheckoutOfferBase, missedOfferWalletComp?.key]);

  const dismissMissedOfferUnlockSheet = useCallback(() => {
    missedOfferAutoPromptDismissedRef.current = true;
    if (missedOffersFingerprint) {
      missedOfferSheetPromptKeyRef.current = missedOffersFingerprint;
    }
    setMissedOfferSheetVisible(false);
    setFreeDeliveryUnlockSheetVisible(false);
  }, [missedOffersFingerprint]);

  const handleMissedOfferAddMoreItems = useCallback(() => {
    missedOfferAutoPromptDismissedRef.current = true;
    setMissedOfferSheetVisible(false);
    setFreeDeliveryUnlockSheetVisible(false);
    if (merchantId) {
      router.push(`/home/merchant/${merchantId}` as never);
    } else {
      checkoutRouterBack(router, merchantId);
    }
  }, [merchantId, router]);

  const handleUnlockMissedOfferFromSheet = useCallback(
    (source: "platform" | "merchant", offerId: number) => {
      if (!merchantId || !hasEligibleCheckoutOfferBase) return;
      // Store precision offers cannot be unlocked with GatiCash.
      if (source === "merchant") {
        const row =
          checkoutOffersQuery.data?.merchantOffersIneligible?.find((o) => o.id === offerId) ??
          checkoutOffersQuery.data?.merchantOffers?.find((o) => o.id === offerId);
        if (row && isMerchantPrecisionOfferBlockedFromGatiCash(row)) return;
      }
      const key = missedOfferKeyForCandidate({ source, id: offerId }, merchantId);

      if (missedOfferWalletPending) {
        if (pendingMissedOfferWalletRef.current?.key === key) {
          setCouponSheetVisible(false);
          setMissedOfferSheetVisible(false);
          return;
        }
        if (!authSession) {
          Alert.alert("Sign in required", "Please sign in to add GatiCash for this offer.");
          return;
        }
        const nextComp = resolveMissedOfferWalletCompensation(
          checkoutOffersQuery.data,
          merchantId,
          cartSubtotalForOffersResolved,
          deliveryType,
          key
        );
        if (!nextComp) return;

        // One checkout promo at a time — drop coupon / platform / merchant (membership stays).
        setAppliedCouponCode(null);
        setAppliedCouponLabel(null);
        setSelectedPlatformOfferId(null);
        setSelectedMerchantOfferId(null);
        setForceNoAutoOffer(true);
        setCheckoutOfferUserPinned(false);
        pendingCouponCelebrationRef.current = null;
        setCouponCelebrationVisible(false);

        pendingMissedOfferWalletRef.current = nextComp;
        setSelectedMissedOfferKey(key);
        setMissedOfferWalletPending(true);
        setMissedOfferCelebration(nextComp);
        setCouponSheetVisible(false);
        setMissedOfferSheetVisible(false);
        return;
      }

      setSelectedMissedOfferKey(key);
      setCouponSheetVisible(false);
      setMissedOfferSheetVisible(true);
    },
    [
      merchantId,
      hasEligibleCheckoutOfferBase,
      missedOfferWalletPending,
      authSession,
      checkoutOffersQuery.data,
      cartSubtotalForOffersResolved,
      deliveryType,
    ]
  );

  const handleSelectMissedOfferWallet = useCallback(() => {
    if (!hasEligibleCheckoutOfferBase) return;
    const unlockTarget =
      freeDeliveryUnlockSheetVisible && freeDeliveryUnlockComp
        ? freeDeliveryUnlockComp
        : missedOfferWalletComp;
    if (!unlockTarget || missedOfferWalletPending) return;
    if (!authSession) {
      Alert.alert("Sign in required", "Please sign in to add GatiCash for this offer.");
      return;
    }
    // One checkout promo at a time — drop coupon / platform / merchant (membership stays).
    setAppliedCouponCode(null);
    setAppliedCouponLabel(null);
    setSelectedPlatformOfferId(null);
    setSelectedMerchantOfferId(null);
    setForceNoAutoOffer(true);
    setCheckoutOfferUserPinned(false);
    pendingCouponCelebrationRef.current = null;
    setCouponCelebrationVisible(false);

    pendingMissedOfferWalletRef.current = unlockTarget;
    setMissedOfferWalletPending(true);
    setSelectedMissedOfferKey(unlockTarget.key);
    setMissedOfferCelebration(unlockTarget);
    setMissedOfferSheetVisible(false);
    setFreeDeliveryUnlockSheetVisible(false);
  }, [
    hasEligibleCheckoutOfferBase,
    freeDeliveryUnlockSheetVisible,
    freeDeliveryUnlockComp,
    missedOfferWalletComp,
    missedOfferWalletPending,
    authSession,
  ]);

  const handleRemoveMissedOfferWallet = useCallback(() => {
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    setSelectedMissedOfferKey(null);
    setMissedOfferSheetVisible(false);
    setFreeDeliveryUnlockSheetVisible(false);
    setMissedOfferCelebration(null);
    setForceNoAutoOffer(false);
    setCheckoutOfferUserPinned(false);
  }, []);

  const fulfillPendingMissedOfferWallet = useCallback(async () => {
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    const { refreshCustomerWallet } = await import("@/lib/refreshCustomerWallet");
    void refreshCustomerWallet(queryClient);
  }, [queryClient]);

  const featuredCoupon = useMemo(() => {
    const list =
      checkoutOffersQuery.data?.coupons?.filter(
        (c) => c.code.toUpperCase() !== (effectiveAppliedCouponCode ?? "").toUpperCase()
      ) ?? [];
    return list[0] ?? null;
  }, [checkoutOffersQuery.data?.coupons, effectiveAppliedCouponCode]);

  const appliedPlatformOfferId = useMemo(() => {
    for (const d of cartLevelCheckoutPromoDiscounts) {
      const id = d.meta?.platformOfferId;
      if (typeof id === "number" && id > 0) return id;
    }
    // Optimistic only while a pinned selection awaits a bill that includes the discount.
    // Never treat selection alone as "applied" — that caused "Free Delivery applied" with ₹0 cut.
    if (
      checkoutOfferUserPinned &&
      selectedPlatformOfferId != null &&
      (billingQuery.isFetching || !serverBill)
    ) {
      return selectedPlatformOfferId;
    }
    return null;
  }, [
    cartLevelCheckoutPromoDiscounts,
    selectedPlatformOfferId,
    checkoutOfferUserPinned,
    billingQuery.isFetching,
    serverBill,
  ]);

  const appliedMerchantOfferId = useMemo(() => {
    for (const d of cartLevelCheckoutPromoDiscounts) {
      const id = d.meta?.merchantOfferId;
      if (typeof id === "number" && id > 0) return id;
    }
    return selectedMerchantOfferId;
  }, [cartLevelCheckoutPromoDiscounts, selectedMerchantOfferId]);

  const appliedDiscountRows = useMemo(
    () =>
      (primaryCheckoutDiscount ? [primaryCheckoutDiscount] : []).map((d) => ({
        label: resolveCheckoutDiscountDisplayLabel(d, checkoutOffersQuery.data),
        amount: d.amount,
        platformOfferId:
          typeof d.meta?.platformOfferId === "number" ? (d.meta.platformOfferId as number) : null,
        merchantOfferId:
          typeof d.meta?.merchantOfferId === "number" ? (d.meta.merchantOfferId as number) : null,
      })),
    [primaryCheckoutDiscount, checkoutOffersQuery.data]
  );

  const subscriptionBenefitRows = useMemo(
    () =>
      subscriptionBenefitDiscounts.map((d) => ({
        label: d.label,
        amount: d.amount,
      })),
    [subscriptionBenefitDiscounts]
  );

  const offersAppliedParts = useMemo(() => {
    const parts: { label: string; amount: number }[] = [];

    if (primaryCheckoutDiscount && primaryCheckoutDiscount.amount > 0.005) {
      parts.push({
        label: resolveCheckoutDiscountDisplayLabel(
          primaryCheckoutDiscount,
          checkoutOffersQuery.data
        ),
        amount: primaryCheckoutDiscount.amount,
      });
    }

    if (flashSaleSavingsTotal > 0.005) {
      parts.push({
        label: flashSaleBillLine?.label || "Flash Sale",
        amount: flashSaleSavingsTotal,
      });
    }

    const subLabel = subscriptionBenefitDiscounts[0]?.label;
    const subSave =
      membershipDeliverySavingsDisplay != null && membershipDeliverySavingsDisplay > 0.005
        ? membershipDeliverySavingsDisplay
        : subscriptionBenefitSavings;
    if (membershipFreeDeliveryOnBill && subSave > 0.005) {
      parts.push({
        label: friendlyCheckoutDiscountLabel(subLabel || "GMitra Plus"),
        amount: subSave,
      });
    }

    // Boost / BOGO / strikethrough item deals (exclude flash already listed above).
    const itemOnly = Math.max(0, appliedItemDealSavings - flashSaleSavingsTotal);
    if (itemOnly > 0.005) {
      parts.push({ label: "Item deals", amount: itemOnly });
    }

    return parts;
  }, [
    primaryCheckoutDiscount,
    checkoutOffersQuery.data,
    flashSaleSavingsTotal,
    flashSaleBillLine?.label,
    subscriptionBenefitDiscounts,
    membershipDeliverySavingsDisplay,
    subscriptionBenefitSavings,
    membershipFreeDeliveryOnBill,
    appliedItemDealSavings,
  ]);

  const offersAppliedHeadline = useMemo(() => {
    if (missedOfferWalletPending && displayMissedOfferWalletComp) {
      return `${friendlyCheckoutDiscountLabel(displayMissedOfferWalletComp.offerTitle)} unlocked`;
    }

    if (checkoutSavingsTotal > 0.005 && offersAppliedParts.length > 0) {
      const labels = offersAppliedParts.map((p) => p.label);
      const shown = labels.slice(0, 2);
      const more = labels.length > 2;
      return `You saved ₹${formatCheckoutSavingsRupees(checkoutSavingsTotal)} with ${shown.join(" + ")}${
        more ? " + more" : ""
      }`;
    }

    if (checkoutSavingsTotal > 0.005) {
      return `You saved ₹${formatCheckoutSavingsRupees(checkoutSavingsTotal)} on this order`;
    }

    if (!hasEligibleCheckoutOfferBase) {
      return "Checkout coupons is not eligible for this order";
    }

    if (appliedCouponCode) {
      if (!primaryCheckoutDiscount && (billingQuery.isFetching || !serverBill)) {
        return `Applying ${friendlyCheckoutDiscountLabel(appliedCouponLabel ?? appliedCouponCode)}…`;
      }
      if (!primaryCheckoutDiscount) {
        if (featuredCoupon) {
          return featuredCoupon.description || `Save more with '${featuredCoupon.code}'`;
        }
        return "Apply a coupon to save on this order";
      }
    }

    if (featuredCoupon) {
      return featuredCoupon.description || `Save more with '${featuredCoupon.code}'`;
    }

    return "Apply a coupon to save on this order";
  }, [
    missedOfferWalletPending,
    displayMissedOfferWalletComp,
    checkoutSavingsTotal,
    offersAppliedParts,
    hasEligibleCheckoutOfferBase,
    appliedCouponCode,
    appliedCouponLabel,
    primaryCheckoutDiscount,
    billingQuery.isFetching,
    serverBill,
    featuredCoupon,
  ]);

  const offersAppliedSubline = useMemo(() => {
    if (missedOfferWalletPending && displayMissedOfferWalletComp) {
      return `Saving ₹${formatCheckoutSavingsRupees(displayMissedOfferWalletComp.offerSavingsInr)} on this order · ₹${formatCheckoutSavingsRupees(displayMissedOfferWalletComp.amountInr)} to GatiCash after order`;
    }
    return null;
  }, [missedOfferWalletPending, displayMissedOfferWalletComp]);

  // Crackers fire only from user apply (applyCouponCode / applyPlatformOfferById /
  // applyMerchantOfferById). Do not fingerprint savings — quote refetch used to
  // remount this modal repeatedly.

  const hasMissedOfferUnlocked = Boolean(missedOfferWalletPending && displayMissedOfferWalletComp);

  const hasAppliedCheckoutPromo = Boolean(
    primaryCheckoutDiscount ||
      (appliedCouponCode && primaryCheckoutDiscount) ||
      appliedPlatformOfferId ||
      (appliedMerchantOfferId && primaryCheckoutDiscount)
  );

  const hasCheckoutOffersCatalog = useMemo(() => {
    const d = checkoutOffersQuery.data;
    if (!d) return false;
    const platformInelVisible = (d.platformOffersIneligible ?? []).filter((o) => {
      const reason = String(o.reason ?? "").toLowerCase();
      return (
        !reason.includes("not available at your delivery location") &&
        !reason.includes("not available for your account")
      );
    });
    return (
      (d.coupons?.length ?? 0) > 0 ||
      (d.merchantOffers?.length ?? 0) > 0 ||
      (d.platformOffers?.length ?? 0) > 0 ||
      (d.merchantOffersIneligible?.length ?? 0) > 0 ||
      platformInelVisible.length > 0
    );
  }, [checkoutOffersQuery.data]);

  /** Keep coupons row/sheet visible even when every line is already on an item deal (locked APPLY). */
  const showCheckoutCouponRow = useMemo(() => {
    if (items.length === 0) return false;
    if (
      hasAppliedCheckoutPromo ||
      hasMissedOfferUnlocked ||
      membershipFreeDeliveryOnBill ||
      flashSaleSavingsTotal > 0.005
    ) {
      return true;
    }
    if (checkoutOffersQuery.isLoading && !checkoutOffersQuery.data) return false;
    // Show locked catalog / empty-eligible state so users can open the sheet.
    return hasCheckoutOffersCatalog || !hasEligibleCheckoutOfferBase;
  }, [
    items.length,
    hasEligibleCheckoutOfferBase,
    hasAppliedCheckoutPromo,
    hasMissedOfferUnlocked,
    membershipFreeDeliveryOnBill,
    flashSaleSavingsTotal,
    checkoutOffersQuery.isLoading,
    checkoutOffersQuery.data,
    hasCheckoutOffersCatalog,
  ]);

  /**
   * Checkout-row APPLY is active only when at least one non-applied offer is currently eligible
   * (same bar as Coupons & offers sheet). Locked / min-order offers keep APPLY deactivated.
   */
  const hasEligibleApplyableOffer = useMemo(() => {
    if (!hasEligibleCheckoutOfferBase) return false;
    const d = checkoutOffersQuery.data;
    if (!d) return false;
    const eligibleCart = cartSubtotalForOffersResolved;
    const appliedPf = appliedPlatformOfferId;
    const appliedMo = appliedMerchantOfferId;
    const appliedCode = (effectiveAppliedCouponCode ?? "").toUpperCase();

    for (const o of d.platformOffers ?? []) {
      if (appliedPf === o.id) continue;
      if (String(o.offerKind ?? "").toUpperCase() === "FLASH_SALE") continue;
      const gap = resolveOfferMinOrderGap({ summary: o.summary }, eligibleCart);
      if (gap > 0) continue;
      return true;
    }
    for (const o of d.merchantOffers ?? []) {
      if (o.displaySurface === "item") continue;
      if (appliedMo === o.id) continue;
      const gap = resolveOfferMinOrderGap(
        { minOrderAmount: o.minOrderAmount, summary: o.summary },
        eligibleCart
      );
      if (gap > 0) continue;
      return true;
    }
    for (const c of d.coupons ?? []) {
      if (c.code.toUpperCase() === appliedCode) continue;
      const gap = resolveOfferMinOrderGap(
        { minOrderAmount: c.minOrderAmount, description: c.description },
        eligibleCart
      );
      if (gap > 0) continue;
      return true;
    }
    return false;
  }, [
    hasEligibleCheckoutOfferBase,
    checkoutOffersQuery.data,
    cartSubtotalForOffersResolved,
    appliedPlatformOfferId,
    appliedMerchantOfferId,
    effectiveAppliedCouponCode,
  ]);

  const hasCheckoutOfferSavings =
    hasAppliedCheckoutPromo ||
    subscriptionBenefitSavings > 0.005 ||
    hasMissedOfferUnlocked ||
    flashSaleSavingsTotal > 0.005;

  /**
   * Reconcile a USER-PINNED promo (set only by applyCouponCode/applyPlatformOfferById/
   * applyMerchantOfferById below) against the server bill. Auto mode never writes
   * selectedPlatformOfferId/selectedMerchantOfferId here — those stay null by
   * construction. Backend may auto-apply merchant Precision, auto_apply coupons, or
   * platform offers with promo_config.auto_apply === true. The applied-offer display
   * reads serverBill.discounts directly for auto cases.
   */
  useEffect(() => {
    if (!serverBill || billingQuery.isFetching) return;
    if (!hasEligibleCheckoutOfferBase) return;

    // GatiCash unlock is the active checkout promo — don't re-attach coupon/platform/merchant.
    if (missedOfferWalletPending) {
      if (appliedCouponCode) {
        setAppliedCouponCode(null);
        setAppliedCouponLabel(null);
      }
      if (selectedPlatformOfferId != null) setSelectedPlatformOfferId(null);
      if (selectedMerchantOfferId != null) setSelectedMerchantOfferId(null);
      setCheckoutOfferUserPinned(false);
      return;
    }

    if (!checkoutOfferUserPinned) return;

    // Never sync Boost/BOGO (item-surface) into selectedMerchantOfferId — that drops cart precision.
    const checkoutPromos = cartLevelCheckoutPromoDiscounts;
    const primary =
      checkoutPromos.length > 0 ? [...checkoutPromos].sort((a, b) => b.amount - a.amount)[0] : null;

    if (selectedPlatformOfferId != null) {
      const platformId =
        primary && typeof primary.meta?.platformOfferId === "number"
          ? (primary.meta.platformOfferId as number)
          : null;
      if (platformId != null) {
        if (selectedPlatformOfferId !== platformId) setSelectedPlatformOfferId(platformId);
        return;
      }
      // Bill settled without this platform discount — drop the pin (don't leave
      // "Applied" + red error forever because the offer is still listed).
      setSelectedPlatformOfferId(null);
      setAppliedCouponCode(null);
      setAppliedCouponLabel(null);
      setCheckoutOfferUserPinned(false);
      setCouponCelebrationVisible(false);
      pendingCouponCelebrationRef.current = null;
      const stillListed = (checkoutOffersQuery.data?.platformOffers ?? []).some(
        (o) => o.id === selectedPlatformOfferId
      );
      setCouponApplyError(
        stillListed
          ? "This offer could not be applied. Check minimum order or try another offer."
          : "Your platform offer is no longer available and was removed."
      );
      return;
    }

    if (selectedMerchantOfferId != null) {
      const merchantId =
        primary && typeof primary.meta?.merchantOfferId === "number"
          ? (primary.meta.merchantOfferId as number)
          : null;
      if (merchantId != null) {
        // Backend may have fallen back to a different eligible merchant offer — follow it.
        if (selectedMerchantOfferId !== merchantId) setSelectedMerchantOfferId(merchantId);
        if (appliedCouponCode) {
          setAppliedCouponCode(null);
          setAppliedCouponLabel(null);
        }
        return;
      }
      const stillListed = (checkoutOffersQuery.data?.merchantOffers ?? []).some(
        (o) => o.id === selectedMerchantOfferId
      );
      if (!stillListed && !checkoutOffersQuery.isFetching) {
        setSelectedMerchantOfferId(null);
        setCheckoutOfferUserPinned(false);
        pendingCouponCelebrationRef.current = null;
        setCouponApplyError("Your store offer is no longer available and was removed.");
      }
      return;
    }

    // Pinned coupon only (no platform/merchant id).
    if (appliedCouponCode) {
      const couponApplied = checkoutPromos.some((d) => !isSubscriptionBenefitDiscount(d));
      if (!couponApplied) {
        const listed = (checkoutOffersQuery.data?.coupons ?? []).find(
          (c) => c.code.toUpperCase() === appliedCouponCode.toUpperCase()
        );
        const minAmt = resolveOfferMinOrderAmount({
          minOrderAmount: listed?.minOrderAmount,
          description: listed?.description,
        });
        const gap = resolveOfferMinOrderGap(
          {
            minOrderAmount: listed?.minOrderAmount,
            description: listed?.description,
          },
          cartSubtotalForOffersResolved
        );
        let msg = "This coupon could not be applied on this order.";
        if (gap > 0 && minAmt != null) {
          msg = formatMinOrderLockReason(gap, minAmt);
        } else if (listed?.customerSegment === "NEW") {
          msg = "This coupon is for new customers only.";
        } else if (minAmt != null && minAmt > 0) {
          msg = `Minimum order value ₹${Math.round(minAmt)} required for this coupon.`;
        }
        setAppliedCouponCode(null);
        setAppliedCouponLabel(null);
        setCheckoutOfferUserPinned(false);
        setCouponCelebrationVisible(false);
        pendingCouponCelebrationRef.current = null;
        setCouponApplyError(msg);
      }
    }
  }, [
    serverBill,
    billingQuery.isFetching,
    billingQuery.dataUpdatedAt,
    hasEligibleCheckoutOfferBase,
    selectedPlatformOfferId,
    selectedMerchantOfferId,
    appliedCouponCode,
    checkoutOfferUserPinned,
    missedOfferWalletPending,
    cartLevelCheckoutPromoDiscounts,
    checkoutOffersQuery.data,
    checkoutOffersQuery.isFetching,
    cartSubtotalForOffersResolved,
  ]);

  /** Surface when a user-pinned platform/store promo did not land on this bill (transient). */
  useEffect(() => {
    if (!serverBill || billingQuery.isFetching) return;
    if (!checkoutOfferUserPinned) return;
    const checkoutPromos = cartLevelCheckoutPromoDiscounts;
    if (selectedPlatformOfferId != null) {
      const applied = checkoutPromos.some(
        (d) =>
          typeof d.meta?.platformOfferId === "number" &&
          d.meta.platformOfferId === selectedPlatformOfferId
      );
      // Reconcile effect clears the pin when apply fails; only show error while still pinned.
      if (!applied) {
        setCouponApplyError(
          "This offer could not be applied. Check minimum order or try another offer."
        );
      } else {
        setCouponApplyError(null);
      }
      return;
    }
    if (selectedMerchantOfferId != null) {
      const applied = checkoutPromos.some(
        (d) =>
          typeof d.meta?.merchantOfferId === "number" &&
          d.meta.merchantOfferId === selectedMerchantOfferId
      );
      setCouponApplyError(
        applied ? null : "This store offer could not be applied. Check eligibility or try another offer."
      );
    }
  }, [
    serverBill,
    billingQuery.isFetching,
    billingQuery.dataUpdatedAt,
    selectedPlatformOfferId,
    selectedMerchantOfferId,
    cartLevelCheckoutPromoDiscounts,
    checkoutOfferUserPinned,
  ]);

  const applyCouponCode = useCallback((code: string, label?: string) => {
    if (!hasEligibleCheckoutOfferBase) {
      setCouponApplyError("Checkout coupons is not eligible for this order");
      return;
    }
    const trimmed = code.trim();
    if (!trimmed) return;
    setCouponApplyError(null);
    const norm = (c: string | null | undefined) =>
      String(c ?? "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, "");
    const want = norm(trimmed);
    const eligibleCart = cartSubtotalForOffersResolved;
    // Match eligible first, then soft-locked (min-order) platform offers by coupon code.
    const platformHit =
      checkoutOffersQuery.data?.platformOffers.find((o) => norm(o.couponCode) === want) ??
      checkoutOffersQuery.data?.platformOffersIneligible?.find((o) => norm(o.couponCode) === want) ??
      null;
    if (platformHit) {
      const inEligibleList = (checkoutOffersQuery.data?.platformOffers ?? []).some(
        (o) => o.id === platformHit.id
      );
      const ineligible = (checkoutOffersQuery.data?.platformOffersIneligible ?? []).find(
        (o) => o.id === platformHit.id
      );
      const minAmt = resolveOfferMinOrderAmount({
        minCartAmount: ineligible?.minCartAmount,
        summary: platformHit.summary,
        reason: ineligible?.reason,
      });
      const gap = resolveOfferMinOrderGap(
        {
          minCartAmount: minAmt,
          summary: platformHit.summary,
          reason: ineligible?.reason,
        },
        eligibleCart
      );
      if (gap > 0) {
        setCouponApplyError(
          minAmt != null
            ? formatMinOrderLockReason(gap, minAmt)
            : "This offer is not eligible on this order yet."
        );
        return;
      }
      if (ineligible && !inEligibleList) {
        setCouponApplyError(ineligible.reason || "This offer is not eligible on this order yet.");
        return;
      }
      setSelectedMerchantOfferId(null);
      pendingMissedOfferWalletRef.current = null;
      setMissedOfferWalletPending(false);
      setSelectedMissedOfferKey(null);
      setMissedOfferCelebration(null);
      setForceNoAutoOffer(false);
      setCheckoutOfferUserPinned(true);
      setSelectedPlatformOfferId(platformHit.id);
      // Pin by platform id only — keep coupon code slot empty so sheet/Applied UI
      // wait for a real FREE_DELIVERY (or other) discount line on the bill.
      setAppliedCouponCode(null);
      setAppliedCouponLabel(platformHit.name ?? label ?? trimmed);
      setCouponCodeInput("");
      setCouponSheetVisible(false);
      pendingCouponCelebrationRef.current = null;
      setCouponCelebrationCode(platformHit.couponCode?.trim() || trimmed);
      setCouponCelebrationVisible(true);
      return;
    }

    const listed = checkoutOffersQuery.data?.coupons?.find(
      (c) => c.code.toUpperCase() === trimmed.toUpperCase()
    );
    const minAmt = resolveOfferMinOrderAmount({
      minOrderAmount: listed?.minOrderAmount,
      description: listed?.description,
    });
    const gap = resolveOfferMinOrderGap(
      {
        minOrderAmount: listed?.minOrderAmount,
        description: listed?.description,
      },
      eligibleCart
    );
    if (gap > 0 && minAmt != null) {
      setCouponApplyError(formatMinOrderLockReason(gap, minAmt));
      return;
    }

    // Replace any other checkout promo (platform / merchant / GatiCash unlock). Membership stays.
    setSelectedPlatformOfferId(null);
    setSelectedMerchantOfferId(null);
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    setSelectedMissedOfferKey(null);
    setMissedOfferCelebration(null);
    setForceNoAutoOffer(false);
    setCheckoutOfferUserPinned(true);
    setAppliedCouponCode(trimmed);
    setAppliedCouponLabel(label ?? trimmed);
    setCouponCodeInput("");
    setCouponSheetVisible(false);
    pendingCouponCelebrationRef.current = null;
    setCouponCelebrationCode(trimmed);
    setCouponCelebrationVisible(true);
  }, [
    hasEligibleCheckoutOfferBase,
    checkoutOffersQuery.data?.platformOffers,
    checkoutOffersQuery.data?.platformOffersIneligible,
    checkoutOffersQuery.data?.coupons,
    cartSubtotalForOffersResolved,
  ]);

  const applyPlatformOfferById = useCallback((offerId: number, name: string | null) => {
    if (!hasEligibleCheckoutOfferBase) {
      setCouponApplyError("Checkout coupons is not eligible for this order");
      setCouponSheetVisible(true);
      return;
    }
    const fromList =
      checkoutOffersQuery.data?.platformOffers.find((o) => o.id === offerId) ??
      checkoutOffersQuery.data?.platformOffersIneligible?.find((o) => o.id === offerId);
    if (!fromList) return;
    const inEligibleList = (checkoutOffersQuery.data?.platformOffers ?? []).some(
      (o) => o.id === offerId
    );
    const ineligible = (checkoutOffersQuery.data?.platformOffersIneligible ?? []).find(
      (o) => o.id === offerId
    );
    const minAmt = resolveOfferMinOrderAmount({
      minCartAmount: ineligible?.minCartAmount,
      summary: fromList.summary,
      reason: ineligible?.reason,
    });
    const gap = resolveOfferMinOrderGap(
      {
        minCartAmount: minAmt,
        summary: fromList.summary,
        reason: ineligible?.reason,
      },
      cartSubtotalForOffersResolved
    );
    // Hard block — never optimistic-pin an ineligible offer (that caused Applied → clear).
    if (gap > 0) {
      setCouponApplyError(
        minAmt != null
          ? formatMinOrderLockReason(gap, minAmt)
          : "This offer is not eligible on this order yet."
      );
      setCouponSheetVisible(true);
      return;
    }
    if (ineligible && !inEligibleList) {
      setCouponApplyError(ineligible.reason || "This offer is not eligible on this order yet.");
      setCouponSheetVisible(true);
      return;
    }
    const code = fromList.couponCode?.trim() || null;
    setAppliedCouponCode(null);
    setAppliedCouponLabel(name ?? fromList.name ?? code);
    setSelectedMerchantOfferId(null);
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    setSelectedMissedOfferKey(null);
    setMissedOfferCelebration(null);
    setSelectedPlatformOfferId(offerId);
    setForceNoAutoOffer(false);
    setCheckoutOfferUserPinned(true);
    setCouponApplyError(null);
    setCouponSheetVisible(false);
    pendingCouponCelebrationRef.current = null;
    setCouponCelebrationCode(code || name?.trim() || "Offer");
    setCouponCelebrationVisible(true);
  }, [
    hasEligibleCheckoutOfferBase,
    checkoutOffersQuery.data,
    cartSubtotalForOffersResolved,
  ]);

  const applyMerchantOfferById = useCallback((offerId: number, couponCode?: string | null) => {
    if (!hasEligibleCheckoutOfferBase) return;
    const fromList =
      checkoutOffersQuery.data?.merchantOffers.find((o) => o.id === offerId) ??
      checkoutOffersQuery.data?.merchantOffersIneligible?.find((o) => o.id === offerId);
    const gap = fromList
      ? resolveOfferMinOrderGap(
          {
            minOrderAmount: fromList.minOrderAmount,
            summary: fromList.summary,
            reason: (fromList as { reason?: string }).reason,
            lockReason: (fromList as { lockReason?: string }).lockReason,
          },
          cartSubtotalForOffersResolved
        )
      : 0;
    const minAmt = fromList
      ? resolveOfferMinOrderAmount({
          minOrderAmount: fromList.minOrderAmount,
          summary: fromList.summary,
        })
      : null;
    if (gap > 0 && minAmt != null) {
      setCouponApplyError(formatMinOrderLockReason(gap, minAmt));
      setCouponSheetVisible(true);
      return;
    }
    setSelectedPlatformOfferId(null);
    setAppliedCouponLabel(null);
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    setSelectedMissedOfferKey(null);
    setMissedOfferCelebration(null);
    setForceNoAutoOffer(false);
    setCheckoutOfferUserPinned(true);
    setSelectedMerchantOfferId(offerId);
    if (couponCode?.trim()) {
      setAppliedCouponCode(couponCode.trim());
    } else {
      setAppliedCouponCode(null);
    }
    setCouponSheetVisible(false);
    const offerTitle = fromList?.title ?? "Offer";
    pendingCouponCelebrationRef.current = null;
    setCouponCelebrationCode(offerTitle);
    setCouponCelebrationVisible(true);
  }, [hasEligibleCheckoutOfferBase, checkoutOffersQuery.data, cartSubtotalForOffersResolved]);

  const consumePendingCheckoutOffer = useCheckoutOfferStore((s) => s.consumePending);

  useEffect(() => {
    const pending = consumePendingCheckoutOffer();
    if (!pending) return;
    if (pending.type === "coupon" && pending.couponCode?.trim()) {
      applyCouponCode(pending.couponCode.trim(), pending.couponLabel ?? undefined);
    } else if (pending.type === "merchant" && pending.merchantOfferId != null) {
      applyMerchantOfferById(pending.merchantOfferId, pending.couponCode);
    } else if (pending.type === "platform" && pending.platformOfferId != null) {
      applyPlatformOfferById(pending.platformOfferId, null);
    }
  }, [consumePendingCheckoutOffer, applyCouponCode, applyMerchantOfferById, applyPlatformOfferById]);

  const hasAppliedCheckoutOffer = Boolean(
    appliedCouponCode || selectedPlatformOfferId || selectedMerchantOfferId
  );

  const couponAvailablePrompt = useCouponAvailablePrompt({
    offersData: checkoutOffersQuery.data,
    offersFetching: checkoutOffersQuery.isFetching,
    cartSubtotal: cartSubtotalForOffersResolved,
    hasAppliedOffer: hasAppliedCheckoutOffer,
    blocked:
      !hasEligibleCheckoutOfferBase ||
      !hasCheckoutOffersCatalog ||
      checkoutVariant === "sheet" ||
      couponSheetVisible ||
      couponCelebrationVisible ||
      missedOfferCelebration != null ||
      billSummarySheetVisible ||
      gmitraPlusSheetVisible,
  });

  const handleCouponAvailableApply = useCallback(
    (p: CouponAvailablePrompt) => {
      couponAvailablePrompt.dismiss(p.key);
      if (p.applyType === "coupon") {
        applyCouponCode(p.couponCode, p.description);
        return;
      }
      if (p.applyType === "merchant" && p.merchantOfferId != null) {
        applyMerchantOfferById(p.merchantOfferId, p.couponCode);
        return;
      }
      if (p.applyType === "platform" && p.platformOfferId != null) {
        applyPlatformOfferById(p.platformOfferId, null);
      }
    },
    [couponAvailablePrompt, applyCouponCode, applyMerchantOfferById, applyPlatformOfferById]
  );

  // Intentionally do not auto-close the coupons sheet when checkout offers are
  // ineligible — user must still open it to see Flash deals + locked APPLY rows.

  // Payment selector / Razorpay / QR / failure sheet must never be covered by the unlock sheet.
  const paymentFlowUiOpen =
    payMethodsVisible ||
    razorpayModalVisible ||
    upiQrVisible ||
    razorpayCreating ||
    paymentReturnBusy ||
    paymentFailureVisible;

  useEffect(() => {
    if (!paymentFlowUiOpen) return;
    setMissedOfferSheetVisible(false);
    setFreeDeliveryUnlockSheetVisible(false);
  }, [paymentFlowUiOpen]);

  useEffect(() => {
    if (!hasEligibleCheckoutOfferBase) {
      setMissedOfferSheetVisible(false);
      return;
    }
    // Precision eligible → no GatiCash unlock nudge (user can open offers sheet).
    if (hideGatiCashUnlockCard) {
      setMissedOfferSheetVisible(false);
      return;
    }
    if (!missedOffersFingerprint) {
      setMissedOfferSheetVisible(false);
      return;
    }
    if (
      paymentFlowUiOpen ||
      missedOfferWalletPending ||
      checkoutOffersQuery.isLoading ||
      billingQuery.isLoading ||
      couponSheetVisible ||
      couponAvailablePrompt.visible ||
      couponCelebrationVisible ||
      missedOfferCelebration != null
    ) {
      return;
    }
    // User already closed this sheet — only manual tap should reopen it.
    if (missedOfferAutoPromptDismissedRef.current) return;
    if (missedOfferSheetPromptKeyRef.current === missedOffersFingerprint) return;
    missedOfferSheetPromptKeyRef.current = missedOffersFingerprint;
    const timer = setTimeout(() => {
      if (missedOfferAutoPromptDismissedRef.current) return;
      setMissedOfferSheetVisible(true);
    }, 700);
    return () => clearTimeout(timer);
  }, [
    hasEligibleCheckoutOfferBase,
    hideGatiCashUnlockCard,
    missedOffersFingerprint,
    missedOfferWalletPending,
    checkoutOffersQuery.isLoading,
    billingQuery.isLoading,
    couponSheetVisible,
    couponAvailablePrompt.visible,
    couponCelebrationVisible,
    missedOfferCelebration,
    paymentFlowUiOpen,
  ]);

  const removeAllCheckoutOffers = useCallback(() => {
    setAppliedCouponCode(null);
    setAppliedCouponLabel(null);
    setSelectedPlatformOfferId(null);
    setSelectedMerchantOfferId(null);
    pendingMissedOfferWalletRef.current = null;
    setMissedOfferWalletPending(false);
    setSelectedMissedOfferKey(null);
    setMissedOfferCelebration(null);
    setForceNoAutoOffer(true);
    setCheckoutOfferUserPinned(false);
    setCouponCelebrationVisible(false);
  }, []);

  /** Drop checkout coupons / unlock when cart has no discount-eligible base. */
  useEffect(() => {
    if (hasEligibleCheckoutOfferBase) return;
    setMissedOfferSheetVisible(false);
    if (
      appliedCouponCode ||
      selectedPlatformOfferId != null ||
      selectedMerchantOfferId != null ||
      missedOfferWalletPending
    ) {
      removeAllCheckoutOffers();
    }
  }, [
    hasEligibleCheckoutOfferBase,
    appliedCouponCode,
    selectedPlatformOfferId,
    selectedMerchantOfferId,
    missedOfferWalletPending,
    removeAllCheckoutOffers,
  ]);

  const removeAppliedCoupon = useCallback(() => {
    setAppliedCouponCode(null);
    setAppliedCouponLabel(null);
    setCheckoutOfferUserPinned(false);
    // Opt out of server auto-apply so the same coupon does not immediately reattach.
    setForceNoAutoOffer(true);
    setCouponCelebrationVisible(false);
  }, []);

  const removeAppliedPlatformOffer = useCallback(() => {
    setSelectedPlatformOfferId(null);
    setAppliedCouponCode(null);
    setAppliedCouponLabel(null);
    setCheckoutOfferUserPinned(false);
    setForceNoAutoOffer(false);
    setCouponCelebrationVisible(false);
    setCouponApplyError(null);
  }, []);

  const removeAppliedMerchantOffer = useCallback(() => {
    setSelectedMerchantOfferId(null);
    setCheckoutOfferUserPinned(false);
    setForceNoAutoOffer(false);
  }, []);

  const showItemTotalStrike =
    (itemTotalNetOverride != null && itemTotalNetOverride > 0) || appliedItemDealSavings > 0.005;

  /** List price for Item total strike when deals are folded into the billed item total. */
  const itemTotalStrikeAmount = useMemo(() => {
    if (!serverBill) {
      return itemTotalNetOverride != null && appliedItemDealSavings > 0.005
        ? roundBillAmount(itemTotalNetOverride + appliedItemDealSavings)
        : null;
    }
    if (merchantItemDiscountTotal > 0.05) {
      return serverBill.itemTotal;
    }
    if (appliedItemDealSavings > 0.005) {
      return roundBillAmount(serverBill.itemTotal + appliedItemDealSavings);
    }
    if (itemTotalNetOverride != null && itemTotalNetOverride > 0.005) {
      // Pre-billing / Boost estimate: catalog list vs net override
      return roundBillAmount(itemTotalNetOverride + Math.max(0, clientItemDealSavings));
    }
    return null;
  }, [
    serverBill,
    merchantItemDiscountTotal,
    appliedItemDealSavings,
    itemTotalNetOverride,
    clientItemDealSavings,
  ]);

  const itemTotalNetForSheet = useMemo(() => {
    if (serverBill && merchantItemDiscountTotal > 0.05) {
      return Math.max(0, Math.round(serverBill.itemTotal - merchantItemDiscountTotal));
    }
    if (serverBill) return serverBill.itemTotal;
    return itemTotalNetOverride;
  }, [serverBill, merchantItemDiscountTotal, itemTotalNetOverride]);

  const deliveryFeeStrikeAmount = useMemo(() => {
    if (!serverBill || deliveryType !== "delivery") return null;
    const quoted = serverBill.deliveryFeeQuotedInr ?? 0;
    const current =
      serverBill.deliveryFee ??
      serverBill.components?.delivery?.taxable_value ??
      0;
    if (quoted > current + 0.005) return quoted;
    const waived = serverBill.deliveryFeeWaivedInr ?? 0;
    if (waived > 0.005 && current > 0.005) {
      return Math.round((current + waived) * 100) / 100;
    }
    if (serverBill.deliveryFee <= 0.005 && quoted > 0.005) return quoted;
    const orig = serverBill.components?.delivery?.original ?? 0;
    const curr = serverBill.components?.delivery?.taxable_value ?? serverBill.deliveryFee ?? 0;
    if (orig > curr + 0.005) return orig;
    if (quoted > curr + 0.005) return quoted;
    return null;
  }, [serverBill, deliveryType]);

  /** Single source of truth for membership delivery savings (applied or upsell preview). */
  const subscriptionDeliveryBenefitResolved = useMemo(() => {
    if (!serverBill || deliveryType !== "delivery") return null;
    return serverBill.subscriptionDeliveryBenefit ?? serverBill.subscriptionDeliveryBenefitEstimate ?? null;
  }, [serverBill, deliveryType]);

  /** Estimated delivery-fee savings with GMitra Plus — same amount in upsell + applied copy. */
  const gmitraPlusDeliverySave = membershipDeliverySavingsDisplay;

  const gmitraPlusMembershipDeliveryFee = useMemo(() => {
    const benefit = subscriptionDeliveryBenefitResolved;
    if (!benefit) return null;
    return Math.round(benefit.membershipDeliveryFeeInr);
  }, [subscriptionDeliveryBenefitResolved]);

  const showDeliveryFeeRow = useMemo(() => {
    if (deliveryType !== "delivery") return false;
    if (deliveryFeePending) return true;
    if (!serverBill) return false;
    return (
      (serverBill.components?.delivery?.taxable_value ?? 0) > 0.005 ||
      (deliveryFeeStrikeAmount ?? 0) > 0.005
    );
  }, [serverBill, deliveryType, deliveryFeeStrikeAmount, deliveryFeePending]);

  const billSubscriptionCharges = useMemo(
    () => pickSubscriptionBillCharges(serverBill?.charges),
    [serverBill?.charges]
  );

  const subscriptionDisplayMiscTotal = useMemo(
    () => subscriptionDisplayTotal(billSubscriptionCharges),
    [billSubscriptionCharges]
  );

  const deliveryFeeLabel = useMemo(() => {
    if (deliveryFeePending) return "Delivery fee";
    if (!serverBill) return "Delivery fee";
    const feeForLabel =
      deliveryFeeStrikeAmount ??
      serverBill.deliveryFee ??
      serverBill.components?.delivery?.taxable_value ??
      0;
    if (feeForLabel <= 0.005) return "Delivery fee";
    const found = (serverBill.charges ?? []).find(
      (c) =>
        c.kind === "charge" &&
        !c.hidden &&
        c.meta?.source !== "checkout_tipAmount" &&
        c.meta?.source !== "checkout_donationAmount" &&
        c.meta?.source !== "customer_subscription_delivery_waived_marker" &&
        c.label !== "__delivery_fee_waived_inr__" &&
        (Math.abs(c.amount - feeForLabel) < 0.05 ||
          Math.abs(c.amount - (serverBill.deliveryFeeQuotedInr ?? 0)) < 0.05)
    );
    const base = found?.label?.trim() || "Delivery fee";
    const km = uiDistanceKm;
    return km != null ? `${base} (${km.toFixed(1)} km)` : base;
  }, [serverBill, uiDistanceKm, deliveryFeeStrikeAmount, deliveryFeePending]);

  const showGmitraPlusAttachRow = deliveryType === "delivery" && showMembershipUpsell;

  const gmitraPlusPromoCopy = useMemo(
    () => {
      const addCopy =
        checkoutPlan && defaultPrice
          ? buildAddPlanCopy(checkoutPlan, defaultPrice)
          : `Join ${subscriptionPlanName}`;
      const freeDeliveryRadius = checkoutPlan?.maxFreeDeliveryRadiusKm ?? 7;
      const saveAmt = hasValidMembershipSaveAmount ? gmitraPlusDeliverySave : null;
      const payDelivery = hasValidMembershipSaveAmount ? gmitraPlusMembershipDeliveryFee : null;
      const partialNote =
        hasValidMembershipSaveAmount &&
        subscriptionDeliveryBenefitResolved?.isPartial &&
        freeDeliveryRadius > 0
          ? `${freeDeliveryRadius} km covered — pay only for extra distance`
          : null;
      const upsellSaveLine =
        saveAmt != null
          ? `Save ₹${formatCheckoutSavingsRupees(saveAmt)} on delivery with ${subscriptionPlanName}`
          : `Add ${subscriptionPlanName}`;
      const upsellPayLine =
        payDelivery != null && subscriptionDeliveryBenefitResolved?.isPartial
          ? `Pay only ₹${payDelivery} delivery after membership`
          : saveAmt != null
            ? `Unlock ₹${formatCheckoutSavingsRupees(saveAmt)} delivery savings`
            : `Add ${subscriptionPlanName}`;
      return {
        offersTitle: subscriptionOptIn
          ? saveAmt != null
            ? `${subscriptionPlanName} savings on this order`
            : `${subscriptionPlanName} added`
          : upsellSaveLine,
        offersSub: subscriptionOptIn
          ? subscriptionDeliveryBenefitResolved?.isPartial && saveAmt != null
            ? `${subscriptionPlanName}: ${freeDeliveryRadius} km free — you pay only for extra distance.`
            : saveAmt != null && saveAmt > 0
              ? `You're saving ₹${formatCheckoutSavingsRupees(saveAmt)} on delivery on this order.`
              : `${subscriptionPlanName} benefits apply on eligible deliveries.`
          : saveAmt != null && saveAmt > 0
            ? `${addCopy}. Apply to save ₹${formatCheckoutSavingsRupees(saveAmt)} on delivery.`
            : partialNote
              ? `${addCopy}. ${partialNote}`
              : addCopy,
        attachTitle: subscriptionOptIn
          ? saveAmt != null
            ? `${subscriptionPlanName} applied on this order`
            : `${subscriptionPlanName} added`
          : upsellPayLine,
        attachSub: subscriptionOptIn
          ? subscriptionDeliveryBenefitResolved?.isPartial && saveAmt != null
            ? `You save ₹${formatCheckoutSavingsRupees(saveAmt)} — delivery ₹${payDelivery ?? 0} for extra km + base fare`
            : saveAmt != null
              ? "Member benefits are included in your bill."
              : "Member benefits apply on eligible deliveries."
          : partialNote
            ? `${addCopy}. ${partialNote}`
            : addCopy,
        freeDeliveryNote: checkoutPlan?.freeDeliveryEnabled
          ? subscriptionDeliveryBenefitResolved?.isPartial && hasValidMembershipSaveAmount
            ? `${subscriptionPlanName} Free Delivery — ${freeDeliveryRadius} km covered`
            : `Free delivery within ${freeDeliveryRadius} km`
          : null,
        membershipSavingNote:
          saveAmt != null && saveAmt > 0
            ? subscriptionDeliveryBenefitResolved?.isPartial
              ? `Save ₹${formatCheckoutSavingsRupees(saveAmt)} on delivery (partial)`
              : `Save ₹${formatCheckoutSavingsRupees(saveAmt)} on delivery`
            : null,
      };
    },
    [
      subscriptionOptIn,
      membershipDeliverySavingsDisplay,
      gmitraPlusMembershipDeliveryFee,
      subscriptionDeliveryBenefitResolved,
      checkoutPlan,
      defaultPrice,
      subscriptionPlanName,
      hasValidMembershipSaveAmount,
      gmitraPlusDeliverySave,
    ]
  );

  const gstAndOtherBreakdown = useMemo(() => {
    if (!serverBill) return null;
    const comp = serverBill.components;
    if (!comp?.items || !comp.delivery || !comp.packaging || !comp.platform) return null;

    // Subscription row the bill renders outside (deduped checkout charge).
    const displayedMiscTotal = subscriptionDisplayMiscTotal;

    const total = computeGstAndOtherChargesTotal(serverBill, displayedMiscTotal);

    // Show ONLY the tax portion for each bucket — the base amounts are already
    // displayed as their own line on the bill, so duplicating them inflates
    // perceived charges and confuses the user.
    const lines: { key: string; label: string; amount: number; sub?: string }[] = [];
    const push = (key: string, label: string, amount: number, sub?: string) => {
      const a = roundBillAmount(amount);
      if (a > 0.005) lines.push({ key, label, amount: a, sub });
    };
    push(
      "food_gst",
      "GST on food",
      comp.items.gst,
      "Tax on the food subtotal after discounts."
    );
    push("delivery_gst", "GST on delivery fee", comp.delivery.gst);
    push("packaging_gst", "GST on packaging", comp.packaging.gst);
    push(
      "platform_gst",
      "GST on platform fee",
      comp.platform.gst,
      "Tax applied on the platform fee per billing rules."
    );
    push("surge_gst", "GST on surge fee", comp.surge?.gst ?? 0);
    push("small_order_gst", "GST on small-order fee", comp.small_order?.gst ?? 0);
    push("convenience_gst", "GST on convenience fee", comp.convenience?.gst ?? 0);
    if (comp.subscription) {
      push(
        "subscription_gst",
        "GST on subscription",
        comp.subscription.gst,
        "Tax on subscription add-ons (e.g. GMitra Plus)."
      );
    }

    const accounted = roundBillAmount(lines.reduce((s, l) => s + l.amount, 0));
    const remainder = roundBillAmount(total - accounted);
    if (remainder > 0.005) {
      lines.push({
        key: "other",
        label: "Other taxes & charges",
        amount: remainder,
        sub: "Any taxes or store-specific charges not split into a row above.",
      });
    }
    if (lines.length === 0 && total > 0.005) {
      lines.push({
        key: "aggregate",
        label: "Taxes & charges",
        amount: total,
      });
    }
    return { total: roundBillAmount(total), lines };
  }, [serverBill, subscriptionDisplayMiscTotal]);

  const missedOfferUnlockDiscount = useMemo(() => {
    if (!missedOfferWalletPending || !displayMissedOfferWalletComp) return 0;
    return displayMissedOfferWalletComp.offerSavingsInr;
  }, [missedOfferWalletPending, displayMissedOfferWalletComp]);

  const checkoutScrollBottomInset = useMemo(
    () =>
      footerBottomInset +
      CHECKOUT_SCROLL_FOOTER_BASE +
      CHECKOUT_SCROLL_BRANDING_CLEARANCE +
      CHECKOUT_SCROLL_GATICASH_BAR_EXTRA +
      (deliveryType === "delivery" && deliveryUnavailableAlert != null ? 44 : 0),
    [footerBottomInset, deliveryType, deliveryUnavailableAlert]
  );

  const liveCartValue = useMemo(
    () => roundBillAmount(effectiveCartValue(items, itemOfferById)),
    [items, itemOfferById]
  );

  /**
   * Snapshot at last SETTLED bill (fetch idle + cart debounce caught up).
   * Qty taps update `items` before `debouncedItems` / isFetching flip — never rewrite
   * the baseline in that window or TOTAL freezes on the stale server final.
   */
  const lastSettledBillRef = useRef<{
    items: CartItem[];
    preWalletAmount: number;
    cartValue: number;
    fixedFees: number;
    tip: number;
    donation: number;
    savingsTotal: number;
    freeDeliverySavings: number;
  } | null>(null);
  /** Address + delivery type + store coords — qty taps must not count as a new scope. */
  const billingDisplayScope = `${selectedAddress?.id ?? "none"}|${deliveryType}|${pickupLat ?? ""}|${pickupLon ?? ""}`;
  const lastSettledScopeRef = useRef<string | null>(null);

  const feeWithGst = (line?: { taxable_value?: number; gst?: number } | null) =>
    Math.max(0, line?.taxable_value ?? 0) + Math.max(0, line?.gst ?? 0);

  useEffect(() => {
    if (billFinalWithLiveGratitude == null || serverBill == null || billingQuery.isFetching) {
      return;
    }
    // Debounce not caught up — keep prior baseline for instant qty/add/remove.
    if (items !== debouncedItems) return;
    const tipAtSettle = serverBill.tipEnabled === false ? 0 : tipValue;
    const donationAtSettle = serverBill.donationEnabled === false ? 0 : donationValue;
    const c = serverBill.components;
    const freeDeliverySavings = billVisibleDiscounts.reduce(
      (s, d) => (isDeliverySpecificDiscount(d) ? s + (Number(d.amount) || 0) : s),
      0
    );
    lastSettledBillRef.current = {
      items,
      preWalletAmount: billFinalWithLiveGratitude,
      cartValue: liveCartValue,
      fixedFees: sumCheckoutFixedFeeComponents({
        packaging: feeWithGst(c?.packaging),
        platform: feeWithGst(c?.platform),
        delivery: feeWithGst(c?.delivery),
        surge: feeWithGst(c?.surge),
        smallOrder: feeWithGst(c?.small_order),
        convenience: feeWithGst(c?.convenience),
        subscription: feeWithGst(c?.subscription),
        tip: tipAtSettle,
        donation: donationAtSettle,
      }),
      tip: tipAtSettle,
      donation: donationAtSettle,
      savingsTotal: checkoutSavingsTotal,
      freeDeliverySavings,
    };
    lastSettledScopeRef.current = billingDisplayScope;
  }, [
    billFinalWithLiveGratitude,
    serverBill,
    billingQuery.isFetching,
    items,
    debouncedItems,
    liveCartValue,
    tipValue,
    donationValue,
    billingDisplayScope,
    billVisibleDiscounts,
    checkoutSavingsTotal,
  ]);

  /**
   * Pre-wallet payable shown everywhere (Total Bill, footer, GatiCash cap, Bill Summary).
   * While /billing/calculate is in flight, scale the last settled food share with cart
   * value instead of adding raw line deltas (that ignored First Bite / % offers and made
   * TOTAL ≠ Bill Summary "To pay", and left GatiCash capped on the stale final).
   */
  const displayPreWalletAmount = useMemo(() => {
    if (billFinalWithLiveGratitude == null) return null;
    const scopeChanged =
      lastSettledScopeRef.current != null &&
      lastSettledScopeRef.current !== billingDisplayScope;
    const stalePlaceholder = billingQuery.isPlaceholderData && scopeChanged;
    if (stalePlaceholder) return null;
    if (scopeChanged && billingQuery.isFetching) return null;

    const snapshot = lastSettledBillRef.current;
    if (!snapshot || snapshot.items === items) return billFinalWithLiveGratitude;
    if (Math.abs(liveCartValue - snapshot.cartValue) < 0.005) {
      return billFinalWithLiveGratitude;
    }
    const liveTip = serverBill?.tipEnabled === false ? 0 : tipValue;
    const liveDonation = serverBill?.donationEnabled === false ? 0 : donationValue;
    return estimateOptimisticPreWalletAmount({
      settledPreWallet: snapshot.preWalletAmount,
      settledCartValue: snapshot.cartValue,
      liveCartValue,
      settledFixedFees: snapshot.fixedFees,
      settledTip: snapshot.tip,
      settledDonation: snapshot.donation,
      liveTip,
      liveDonation,
    });
  }, [
    billFinalWithLiveGratitude,
    billingDisplayScope,
    billingQuery.isPlaceholderData,
    billingQuery.isFetching,
    items,
    liveCartValue,
    tipValue,
    donationValue,
    serverBill?.tipEnabled,
    serverBill?.donationEnabled,
  ]);

  const gatiCashMaxApply = useMemo(() => {
    if (displayPreWalletAmount == null || gatiCashAvailable <= 0.005) return 0;
    const base = roundBillAmount(displayPreWalletAmount - missedOfferUnlockDiscount);
    return Math.min(gatiCashAvailable, Math.max(0, base));
  }, [displayPreWalletAmount, gatiCashAvailable, missedOfferUnlockDiscount]);

  const gatiCashApplyAmount = useMemo(() => {
    if (!useGatiCashWallet || gatiCashMaxApply <= 0.005) return 0;
    return gatiCashMaxApply;
  }, [useGatiCashWallet, gatiCashMaxApply]);

  /**
   * Single display total for Total Bill, footer TOTAL, and Bill Summary "To pay".
   */
  const toPayAmount = useMemo(() => {
    if (displayPreWalletAmount == null || serverBill == null) return undefined;
    return computeCheckoutToPayAmount({
      finalAmount: displayPreWalletAmount,
      deliveryType,
      deliveryFeePending,
      pendingDeliveryFee: Math.max(
        0,
        serverBill.deliveryFee ?? serverBill.components?.delivery?.taxable_value ?? 0
      ),
      gatiCashApplyAmount,
      missedOfferUnlockDiscount,
      missedOfferWalletPendingAmount:
        missedOfferWalletPending && missedOfferWalletPendingAmount > 0.005
          ? missedOfferWalletPendingAmount
          : 0,
    });
  }, [
    displayPreWalletAmount,
    serverBill,
    deliveryType,
    deliveryFeePending,
    gatiCashApplyAmount,
    missedOfferUnlockDiscount,
    missedOfferWalletPending,
    missedOfferWalletPendingAmount,
  ]);

  /**
   * "You saved" banner + Total Bill pill — tracks qty instantly with the same
   * settle snapshot as toPay (free-delivery amount stays fixed; other savings scale).
   */
  const displayCheckoutSavings = useMemo(() => {
    const snapshot = lastSettledBillRef.current;
    if (!snapshot || snapshot.items === items) return checkoutSavingsTotal;
    if (Math.abs(liveCartValue - snapshot.cartValue) < 0.005) return checkoutSavingsTotal;
    return estimateOptimisticCheckoutSavings({
      settledSavingsTotal: snapshot.savingsTotal,
      settledFreeDeliverySavings: snapshot.freeDeliverySavings,
      settledCartValue: snapshot.cartValue,
      liveCartValue,
    });
  }, [checkoutSavingsTotal, items, liveCartValue, toPayAmount]);

  /** Coupon-row headline with the same instant savings figure as the bill. */
  const displayOffersAppliedHeadline = useMemo(() => {
    if (!(displayCheckoutSavings > 0.005) || !(checkoutSavingsTotal > 0.005)) {
      return offersAppliedHeadline;
    }
    const from = `You saved ₹${formatCheckoutSavingsRupees(checkoutSavingsTotal)}`;
    const to = `You saved ₹${formatCheckoutSavingsRupees(displayCheckoutSavings)}`;
    if (from === to) return offersAppliedHeadline;
    return offersAppliedHeadline.includes(from)
      ? offersAppliedHeadline.replace(from, to)
      : offersAppliedHeadline;
  }, [offersAppliedHeadline, displayCheckoutSavings, checkoutSavingsTotal]);

  const billVisibleLoggedRef = useRef(false);
  useEffect(() => {
    if (billVisibleLoggedRef.current || toPayAmount == null) return;
    billVisibleLoggedRef.current = true;
    checkoutPerfLog("bill:visible", perfNow() - perfMountStartRef.current);
  }, [toPayAmount]);

  const showPaymentFailedSheet = useCallback(
    (amountOverride?: number | null) => {
      const pendingId =
        razorpayOrderParams?.pendingId ?? simulatedPaymentOrder?.pendingId ?? null;
      const razorpayOrderId =
        razorpayOrderParams?.orderId ?? simulatedPaymentOrder?.orderId ?? null;
      // Instant push (not SMS) when checkout payment did not complete.
      if (pendingId && razorpayOrderId) {
        void paymentService
          .reportCheckoutPaymentFailed({
            pendingId,
            razorpayOrderId,
            reason: "Payment was not completed.",
          })
          .catch((e) => console.warn("[checkout] report payment failed", e));
      }
      idempotencyKeyRef.current = null;
      setRazorpayModalVisible(false);
      setRazorpayOrderParams(null);
      setSimulatedPaymentOrder(null);
      setPaymentReturnBusy(false);
      const payable =
        amountOverride != null && Number.isFinite(amountOverride) && amountOverride > 0.005
          ? amountOverride
          : typeof toPayAmount === "number" && toPayAmount > 0.005
            ? toPayAmount
            : gatiCashApplyAmount > 0.005
              ? gatiCashApplyAmount
              : null;
      // Keep unlock sheet closed so payment-failed is the only overlay (no double X).
      missedOfferAutoPromptDismissedRef.current = true;
      setMissedOfferSheetVisible(false);
      setFreeDeliveryUnlockSheetVisible(false);
      presentCheckoutPaymentFailure({
        amountInr: payable,
        methodLabel: gatiCashApplyAmount > 0.005 && (toPayAmount == null || toPayAmount <= 0.005)
          ? "GatiCash"
          : "UPI / Cards",
      });
    },
    [toPayAmount, gatiCashApplyAmount, razorpayOrderParams, simulatedPaymentOrder]
  );
  /** List price strike — only when payable is actually lower (hide when wallet top-up inflates total).
   * Also when GatiCash covers 100% (₹0 to-pay), strike the pre-wallet amount so CTA/Total Bill
   * explain why the bold total is zero.
   *
   * CRITICAL: tip + Feeding India are part of `finalAmount` / GatiCash. Strike must use
   * pre-wallet total (`toPay + gatiCash`), not `toPay + savings` alone — otherwise custom
   * tip/donation vanish from Total while still inflating the wallet row.
   */
  const gmStrikethroughTotal = useMemo(() => {
    if (toPayAmount == null) return null;
    return computeCheckoutStrikethroughTotal({
      toPayAmount,
      gatiCashApplyAmount,
      checkoutSavingsTotal: displayCheckoutSavings,
      missedOfferWalletPending,
      missedOfferWalletPendingAmount,
    });
  }, [
    toPayAmount,
    displayCheckoutSavings,
    gatiCashApplyAmount,
    missedOfferWalletPending,
    missedOfferWalletPendingAmount,
  ]);
  /** Smooth count animation for the grand total — shared by the "Total Bill" teaser and
   * the Place Order CTA so both numbers always read the same value at the same instant.
   * `ready` snaps the first real bill straight in instead of visibly counting up from
   * the 0 placeholder used before billingQuery resolves. */
  const billingReady = toPayAmount != null;

  /**
   * Bill stall guard.
   *
   * The skeleton is cleared only by a settled bill or by `billingQuery.isError`, but
   * the query can sit idle when `enabled` is false (menu PKs / coords not ready), or
   * open a fresh error-free cache entry after a key change. Bound the wait on the
   * *outcome* once billing is actually allowed to run — never start the stall clock
   * (or blame "connection") while calculate is still gated off locally.
   */
  const [billStalled, setBillStalled] = useState(false);
  const [billRetryNonce, setBillRetryNonce] = useState(0);
  const billingEnabled = canRequestBilling && billingItemsHaveResolvableIds;
  // Primitive fingerprint — object identity of billingCalculateKeyParams changes every render.
  const billingKeyFingerprint = JSON.stringify(
    buildBillingCalculateQueryKey(billingCalculateKeyParams)
  );
  useEffect(() => {
    if (toPayAmount != null) {
      setBillStalled(false);
      return;
    }
    if (!billingEnabled) {
      setBillStalled(false);
      return;
    }
    const timer = setTimeout(() => setBillStalled(true), CHECKOUT_BILL_STALL_MS);
    return () => clearTimeout(timer);
  }, [toPayAmount, billRetryNonce, billingEnabled, billingKeyFingerprint]);

  const merchantMenuLoading =
    !!merchantId && (merchant == null || !Array.isArray(merchant.menu) || merchant.menu.length === 0);
  const needsDeliveryAddressForBill =
    deliveryType === "delivery" &&
    selectedAddress == null &&
    (provisionalDropLat == null || provisionalDropLon == null);

  const billStatusMessage = useMemo(() => {
    if (toPayAmount == null && billStalled && billingQuery.isFetching) {
      return "Taking longer than usual. Tap retry.";
    }
    return getCheckoutBillStatusMessage({
      toPayAmount,
      canRequestBilling,
      billingItemsHaveResolvableIds,
      menuLoading: merchantMenuLoading,
      hasPickupCoords,
      needsDeliveryAddress: needsDeliveryAddressForBill,
      isFetching: billingQuery.isFetching,
      isError: billingQuery.isError && !isCanceledRequestError(billingQuery.error),
      error: billingQuery.error,
    });
  }, [
    toPayAmount,
    billStalled,
    canRequestBilling,
    billingItemsHaveResolvableIds,
    merchantMenuLoading,
    hasPickupCoords,
    needsDeliveryAddressForBill,
    billingQuery.isFetching,
    billingQuery.isError,
    billingQuery.error,
  ]);

  const billingHardError =
    billingQuery.isError && !isCanceledRequestError(billingQuery.error);
  /** Waiting on menu / address — show status, not a forever skeleton. */
  const billWaitingOnPrereq =
    toPayAmount == null &&
    !billingEnabled &&
    items.length > 0 &&
    !!merchantId &&
    (merchantMenuLoading || needsDeliveryAddressForBill || !hasPickupCoords);
  /** Bill is not coming on its own — show the status row + retry instead of a skeleton. */
  const billNeedsRetry =
    toPayAmount == null && (billStalled || billingHardError || billWaitingOnPrereq);

  const retryBillingCalculate = useCallback(() => {
    setBillStalled(false);
    setBillRetryNonce((n) => n + 1);
    // When menu PKs never resolved, refetch() is a no-op (enabled=false) — heal catalog first.
    if (merchantId && !billingItemsHaveResolvableIds) {
      void queryClient.invalidateQueries({ queryKey: ["merchant", merchantId] });
    }
    // Drop a zombie in-flight observer so retry isn't blocked by forever-isFetching.
    void queryClient.cancelQueries({ queryKey: ["billing-calculate"] });
    void billingQuery.refetch();
    void checkoutOffersQuery.refetch();
  }, [
    billingQuery.refetch,
    checkoutOffersQuery.refetch,
    merchantId,
    billingItemsHaveResolvableIds,
    queryClient,
  ]);

  // Auto-heal only after the in-service retry has already failed. Firing at 1.2s
  // stacked a second POST on a calculate the server was still finishing, which
  // is what showed up as Network Error + "still waiting".
  useEffect(() => {
    if (!billingHardError || toPayAmount != null || !billingEnabled) return;
    if (billingQuery.isFetching) return;
    if (isCanceledRequestError(billingQuery.error)) return;
    const t = setTimeout(() => {
      if (billingQuery.isFetching) return;
      void billingQuery.refetch();
    }, 4000);
    return () => clearTimeout(t);
  }, [
    billingHardError,
    toPayAmount,
    billingEnabled,
    billingQuery.error,
    billingQuery.isFetching,
    billingQuery.refetch,
    billingKeyFingerprint,
  ]);

  // Watchdog: if calculate hangs past the UI budget, mark stalled so the retry
  // row appears. Do NOT refetch here — the request is still in flight, and a
  // second POST was aborting/piling onto it and showing up as Network Error.
  useEffect(() => {
    if (!billingEnabled || toPayAmount != null || !billingQuery.isFetching) return;
    const t = setTimeout(() => {
      if (__DEV__) console.warn("[CHECKOUT] billing fetch watchdog — still waiting");
      setBillStalled(true);
    }, CHECKOUT_BILL_FETCH_WATCHDOG_MS);
    return () => clearTimeout(t);
  }, [
    billingEnabled,
    toPayAmount,
    billingQuery.isFetching,
    billingKeyFingerprint,
  ]);
  // The two animated totals used to be driven from here, which re-rendered this
  // entire component once per animation tick on every bill change. They now live
  // inside <AnimatedRupeeAmount>, so each tick re-renders only that leaf.
  /** Payable is fully covered by wallet — explain ₹0 on the Place Order CTA. */
  const fullyPaidByGatiCash =
    toPayAmount != null && toPayAmount <= 0.005 && gatiCashApplyAmount > 0.005;
  // PhonePe / GPay / QR use granular modes; card/wallet rows may be action "add"
  // but still open Razorpay Standard Checkout to pay.
  const hasValidPayment =
    selectedPayInstrument != null &&
    (selectedPayInstrument.action === "pay" ||
      selectedPayInstrument.method === "card" ||
      selectedPayInstrument.method === "wallet" ||
      selectedPayInstrument.method === "netbanking") &&
    isPayableCheckoutPaymentMethod(paymentMethod);
  /** Placeable only when the bill is settled for the selected address (not keepPreviousData). */
  const riderBlocksPlaceOrder =
    deliveryType === "delivery" && deliveryUnavailableAlert != null;
  const canPlaceOrder =
    !isStoreClosed &&
    items.length > 0 &&
    (deliveryType === "self_pickup" || hasDeliveryAddress) &&
    !!merchantId &&
    hasValidPayment &&
    serverBill != null &&
    billMatchesFulfillment &&
    billingQuery.isSuccess &&
    !billingQuery.isPlaceholderData &&
    (deliveryType === "self_pickup" || !isDeliveryOutOfRange) &&
    !riderBlocksPlaceOrder;

  const takeawayQuoteDrop =
    selectedAddress == null
      ? sessionCoords
        ? { lat: sessionCoords.latitude, lng: sessionCoords.longitude }
        : currentLocationCoords
          ? { lat: currentLocationCoords.latitude, lng: currentLocationCoords.longitude }
          : null
      : null;
  const { data: takeawayStoreQuote } = useStoreDeliveryQuote({
    storeId: merchantId,
    addressId: selectedAddress?.id ?? null,
    drop: takeawayQuoteDrop,
    enabled: !!merchantId && (selectedAddress != null || takeawayQuoteDrop != null),
  });
  /** Same store-quote distance the restaurant card prints. */
  const takeawayDistanceLabel = useMemo(() => {
    const listed = merchantId ? findMerchantSummaryInCache(queryClient, merchantId)?.distanceKm : null;
    const km = takeawayStoreQuote?.distance_km ?? listed ?? merchant?.distanceKm ?? null;
    const formatted = formatMerchantDistanceKm(km);
    return formatted ? formatted.replace(/\s+/g, " ").trim() : null;
  }, [takeawayStoreQuote?.distance_km, merchantId, queryClient, merchant?.distanceKm]);

  const baseOrderPayload = useMemo(() => {
    if (!merchantId) return null;
    if (deliveryType !== "self_pickup" && !selectedAddress) return null;
    const pickup =
      merchant &&
      merchant.latitude != null &&
      merchant.longitude != null &&
      (storeFullAddress ?? merchant.address ?? merchant.city)
        ? {
            pickupAddressRaw: (storeFullAddress ?? merchant.address ?? merchant.city ?? merchantName ?? "").trim() || "—",
            pickupLat: Number(merchant.latitude),
            pickupLon: Number(merchant.longitude),
          }
        : {};
    return {
      merchantId,
      items: itemsWithSnapshots,
      ...(selectedAddress && deliveryType !== "self_pickup"
        ? { addressId: String(selectedAddress.id) }
        : {}),
      paymentMethod,
      deliveryType,
      ...(tipValue > 0 && { tipAmount: tipValue }),
      ...(donationValue > 0 && { donationAmount: donationValue }),
      ...(appliedCouponCode && selectedPlatformOfferId == null && { couponCode: appliedCouponCode }),
      ...(selectedPlatformOfferId != null && { selectedPlatformOfferId }),
      ...(selectedMerchantOfferId != null && { selectedMerchantOfferId }),
      ...(forceNoAutoOffer && { forceNoAutoOffer: true }),
      ...(showSubscriptionPromo &&
        subscriptionOptIn &&
        checkoutPlan && {
          subscriptionOptIn: true,
          subscriptionPlanId: checkoutPlan.id,
          subscriptionBillingCycle,
        }),
      checkoutMetadata: {
        deliveryType,
        fulfillmentType: deliveryType === "self_pickup" ? "takeaway" : "delivery",
        ...(deliveryType === "self_pickup"
          ? {
              pickupInstructions: "Collect this order from the restaurant.",
              pickupAddress: (storeFullAddress ?? merchantName ?? "").trim() || null,
            }
          : {}),
        leaveAtDoor,
        receiverContactName: checkoutReceiverName.trim() || null,
        receiverContactMobile: checkoutReceiverMobile.trim() || null,
        deliveryInstructionsList: buildDeliveryInstructionsList({
          note: deliveryPartnerNote,
          leaveAtDoor,
          leaveWithGuard: instrLeaveWithGuard,
          avoidCalling: instrAvoidCalling,
          dontRingBell: instrDontRingBell,
          petAtHome: instrPetAtHome,
        }),
        ...(deliveryPartnerNote.trim() ? { deliveryInstructions: deliveryPartnerNote.trim() } : {}),
        ...(instrLeaveWithGuard ? { leaveWithGuard: true } : {}),
        ...(instrAvoidCalling ? { avoidCalling: true } : {}),
        ...(instrDontRingBell ? { dontRingBell: true } : {}),
        ...(instrPetAtHome ? { petAtHome: true } : {}),
        ...(restaurantNote.trim() ? { restaurantNote: restaurantNote.trim() } : {}),
        ...(skipCutlery ? { skipCutlery: true } : {}),
        ...(gatiCashApplyAmount > 0.005 ? { gatiCashAmount: gatiCashApplyAmount } : {}),
        ...(missedOfferWalletPending && displayMissedOfferWalletComp
          ? {
              missedOfferCompensation: {
                amountInr: displayMissedOfferWalletComp.amountInr,
                offerKey: displayMissedOfferWalletComp.key,
                offerId: displayMissedOfferWalletComp.offerId,
                offerSource: displayMissedOfferWalletComp.offerSource,
                offerKind: displayMissedOfferWalletComp.offerKind,
                offerTitle: displayMissedOfferWalletComp.offerTitle,
                discountInr: displayMissedOfferWalletComp.offerSavingsInr,
              },
            }
          : {}),
      },
      ...(gatiCashApplyAmount > 0.005 ? { gatiCashAmount: gatiCashApplyAmount } : {}),
      ...pickup,
    };
  }, [
    merchantId,
    itemsWithSnapshots,
    selectedAddress,
    paymentMethod,
    deliveryType,
    tipValue,
    donationValue,
    appliedCouponCode,
    selectedPlatformOfferId,
    selectedMerchantOfferId,
    forceNoAutoOffer,
    subscriptionOptIn,
    subscriptionBillingCycle,
    checkoutPlan,
    showSubscriptionPromo,
    leaveAtDoor,
    checkoutReceiverName,
    checkoutReceiverMobile,
    deliveryPartnerNote,
    instrLeaveWithGuard,
    instrAvoidCalling,
    instrDontRingBell,
    instrPetAtHome,
    restaurantNote,
    skipCutlery,
    gatiCashApplyAmount,
    missedOfferWalletPending,
    displayMissedOfferWalletComp,
    merchant,
    storeFullAddress,
    merchantName,
  ]);

  const seedTrackingOrderCache = useCallback(
    (orderId: string, status: string) => {
      if (!selectedAddress && deliveryType !== "self_pickup") return;
      const pickupAddress = (storeFullAddress ?? merchantName ?? "").trim();
      seedOrderDetailCache(queryClient, orderId, {
        orderId,
        status,
        createdAt: new Date().toISOString(),
        deliveryInstructionsList: buildDeliveryInstructionsList({
          note: deliveryPartnerNote,
          leaveAtDoor,
          leaveWithGuard: instrLeaveWithGuard,
          avoidCalling: instrAvoidCalling,
          dontRingBell: instrDontRingBell,
          petAtHome: instrPetAtHome,
        }),
        merchantInstructionsList: restaurantNote.trim() ? [restaurantNote.trim()] : [],
        deliveryAddress:
          deliveryType === "self_pickup" ? pickupAddress || undefined : selectedAddress?.fullAddress,
        deliveryAddressLabel:
          deliveryType === "self_pickup" ? "Pickup" : selectedAddress?.label,
        deliveryContactName: checkoutReceiverName.trim() || profileContactName || null,
        deliveryContactPhone: checkoutReceiverMobile.trim() || profileContactMobile || null,
        merchantName: merchantName ?? undefined,
        merchantPublicName: merchantName ?? null,
        merchantPublicStoreId: merchantId ?? null,
        // Seed tracking map from checkout snapshots until GET /orders/:id returns.
        deliveryLat:
          deliveryType === "self_pickup" ? Number(merchant?.latitude) : selectedAddress?.latitude,
        deliveryLng:
          deliveryType === "self_pickup" ? Number(merchant?.longitude) : selectedAddress?.longitude,
        ...(merchant?.latitude != null && merchant?.longitude != null
          ? {
              pickupLat: Number(merchant.latitude),
              pickupLng: Number(merchant.longitude),
            }
          : {}),
      });
    },
    [
      queryClient,
      selectedAddress,
      deliveryType,
      storeFullAddress,
      checkoutReceiverName,
      checkoutReceiverMobile,
      profileContactName,
      profileContactMobile,
      deliveryPartnerNote,
      leaveAtDoor,
      instrLeaveWithGuard,
      instrAvoidCalling,
      instrDontRingBell,
      instrPetAtHome,
      restaurantNote,
      merchantName,
      merchantId,
      merchant,
    ]
  );

  /**
   * After a successful place/finalize: navigate first, then hide sheet / clear cart.
   * Clearing the cart too early swaps checkout to "Cart is empty" and aborts navigation
   * (hard crash / blank screen right after place order).
   */
  const suppressEmptyCartUiRef = useRef(false);
  const goToOrderPlacedSuccess = useCallback(
    (orderId: string) => {
      const id = String(orderId ?? "").trim();
      if (!id) return;
      suppressEmptyCartUiRef.current = true;
      const { label: etaLabel, etaMaxMinutes } = checkoutDeliveryEtaRef.current;
      seedTrackingOrderCache(id, "ORDER_PLACED");
      setActiveOrder({
        orderId: id,
        status: "ORDER_PLACED",
        etaMinutes: etaMaxMinutes,
        storeId: merchantId ?? null,
        storeName: merchantName ?? null,
        placedAt: Date.now(),
        serviceType: "food",
        isSelfPickup: deliveryType === "self_pickup",
      });
      router.replace({
        pathname: "/orders/payment-success",
        params: {
          orderId: id,
          ...(merchantName ? { merchantName } : {}),
          ...(etaLabel ? { deliveryEtaLabel: etaLabel } : {}),
          ...(etaMaxMinutes > 0 ? { etaMinutes: String(etaMaxMinutes) } : {}),
        },
      });
      if (isCheckoutSheet) {
        void Promise.resolve().then(() => {
          useCheckoutSheetStore.getState().hide();
        });
      }
      void fulfillPendingMissedOfferWallet();
      InteractionManager.runAfterInteractions(() => {
        setTimeout(() => {
          clearCart();
          queryClient.invalidateQueries({ queryKey: ["my-orders"] });
        }, 500);
      });
    },
    [
      clearCart,
      deliveryType,
      fulfillPendingMissedOfferWallet,
      isCheckoutSheet,
      merchantId,
      merchantName,
      queryClient,
      router,
      seedTrackingOrderCache,
      setActiveOrder,
    ]
  );

  // [PERF][CHECKOUT] payment-init timing — create-order → Razorpay params ready (dev only).
  const perfPaymentStartRef = useRef<number | null>(null);
  useEffect(() => {
    if (razorpayCreating) {
      if (perfPaymentStartRef.current == null) {
        perfPaymentStartRef.current = perfNow();
        checkoutPerfLog("payment:createOrder:start");
      }
    } else if (perfPaymentStartRef.current != null) {
      checkoutPerfLog("payment:createOrder:end", perfNow() - perfPaymentStartRef.current);
      perfPaymentStartRef.current = null;
    }
  }, [razorpayCreating]);

  const finalizeArgsRef = useRef<{
    pendingId: string;
    result: RazorpayPaymentResult | null;
    attemptSeq?: number;
  } | null>(null);
  /** Blocks overlapping Place Order / retry while createPending or finalize is in flight. */
  const placeOrderInFlightRef = useRef(false);

  const finalizeOrder = useMutation({
    // `result: null` means GatiCash covered the whole bill, so no gateway payment exists to
    // verify. Both settlements share this mutation so success / recovery / failure handling
    // below stays identical for every payment shape.
    mutationFn: (args: {
      pendingId: string;
      result: RazorpayPaymentResult | null;
      attemptSeq?: number;
    }) => {
      finalizeArgsRef.current = args;
      if (!args.result) {
        return orderService.finalizeWalletOnlyOrderWithRetry(args.pendingId, {
          retries: 3,
          delayMs: 1500,
          signal: checkoutPlaceAbortRef.current?.signal,
        });
      }
      return orderService.finalizeOrderWithRetry(
        {
          pendingId: args.pendingId,
          razorpayOrderId: args.result.razorpayOrderId,
          razorpayPaymentId: args.result.razorpayPaymentId,
          razorpaySignature: args.result.razorpaySignature,
        },
        { retries: 3, delayMs: 1500 }
      );
    },
    onSuccess: (order) => {
      placeOrderInFlightRef.current = false;
      checkoutPendingIdRef.current = null;
      const recoveryPendingId = finalizeArgsRef.current?.pendingId ?? "";
      const attemptSeq = finalizeArgsRef.current?.attemptSeq;
      const userClosedSheet =
        attemptSeq != null && attemptSeq !== paymentUiAttemptSeqRef.current;
      finalizeArgsRef.current = null;
      if (userClosedSheet) {
        const closedOrderId = order?.orderId ?? (order as { order_id?: string })?.order_id;
        idempotencyKeyRef.current = null;
        void clearPendingCheckoutPayment();
        setPaymentStatusPhase(null);
        setPaymentSheetReady(false);
        setRazorpayCreating(false);
        if (closedOrderId) {
          void orderService
            .cancelFoodOrder(String(closedOrderId), {
              reasonCode: "CUSTOMER_CLOSED_CHECKOUT",
              reasonText: "Closed the placing-order sheet before confirming",
            })
            .catch((err) => {
              console.warn("[checkout] cancel after sheet close failed", err);
            });
        }
        return;
      }
      setRazorpayModalVisible(false);
      setRazorpayOrderParams(null);
      // Order placed successfully — any future "Place order" tap should start a
      // brand-new checkout attempt, not reuse the same key.
      idempotencyKeyRef.current = null;
      void clearPendingCheckoutPayment();
      const orderId = order?.orderId ?? (order as { order_id?: string })?.order_id;
      if (!orderId) {
        console.warn("[checkout] finalize success but no orderId in response", order);
        const { label: etaLabel } = checkoutDeliveryEtaRef.current;
        if (recoveryPendingId) {
          void persistPendingCheckoutPayment({
            pendingId: recoveryPendingId,
            idempotencyKey: idempotencyKeyRef.current ?? undefined,
            merchantName: merchantName ?? undefined,
            amount: typeof toPayAmount === "number" ? String(toPayAmount) : undefined,
            method: selectedPayInstrument?.label ?? "UPI / Cards",
            deliveryEtaLabel: etaLabel || undefined,
            paymentAttemptInitiated: true,
          });
        }
        router.replace({
          pathname: "/orders/payment-confirming",
          params: {
            pendingId: recoveryPendingId,
            merchantName: merchantName ?? "",
            message: "Payment was received. We are confirming your order now.",
            ...(etaLabel ? { deliveryEtaLabel: etaLabel } : {}),
          },
        });
        return;
      }
      goToOrderPlacedSuccess(String(orderId));
    },
    onError: (err: Error & { response?: { data?: { message?: string } }; code?: string; name?: string }) => {
      const closedAttempt =
        finalizeArgsRef.current?.attemptSeq != null &&
        finalizeArgsRef.current.attemptSeq !== paymentUiAttemptSeqRef.current;
      const aborted =
        closedAttempt ||
        err?.code === "ERR_CANCELED" ||
        err?.name === "CanceledError" ||
        err?.name === "AbortError";
      if (aborted) {
        placeOrderInFlightRef.current = false;
        finalizeArgsRef.current = null;
        setRazorpayCreating(false);
        setPaymentStatusPhase(null);
        setPaymentSheetReady(false);
        return;
      }
      placeOrderInFlightRef.current = false;
      setRazorpayModalVisible(false);
      setRazorpayOrderParams(null);
      const msg = err?.response?.data?.message ?? err?.message ?? "Order could not be confirmed.";
      const apiCode = (err as unknown as { response?: { data?: { error?: string } } })?.response?.data?.error;
      const networkErr = isNetworkError(err);
      const finalizeArgs = finalizeArgsRef.current;

      // A GatiCash-settled order has no gateway payment and no webhook, so nothing can
      // finalize it in the background — the "confirming payment" screen would poll forever.
      // Money only leaves the wallet once the order is created, so failing here means
      // nothing was charged and the customer can simply retry — unless a concurrent
      // attempt already finalized (then PENDING_ORDER_NOT_FOUND / expired is a false alarm).
      const walletSettled = finalizeArgs?.result === null;
      const pendingId = finalizeArgs?.pendingId ?? null;

      const recoverIfAlreadyPlaced = async (): Promise<boolean> => {
        if (!pendingId) return false;
        if (
          apiCode !== "PENDING_ORDER_NOT_FOUND" &&
          apiCode !== "PENDING_ORDER_EXPIRED" &&
          !networkErr
        ) {
          return false;
        }
        try {
          const status = await orderService.getPendingOrderStatus(pendingId);
          if (!status.finalized || !status.orderId) return false;
          const orderId = status.orderId;
          finalizeArgsRef.current = null;
          idempotencyKeyRef.current = null;
          void clearPendingCheckoutPayment();
          goToOrderPlacedSuccess(orderId);
          return true;
        } catch {
          return false;
        }
      };

      void (async () => {
        if (await recoverIfAlreadyPlaced()) return;

        const shouldDeferToRecovery =
          finalizeArgs != null &&
          !walletSettled &&
          (networkErr ||
            err?.response == null ||
            apiCode === "PAYMENT_PENDING_CONFIRMATION" ||
            apiCode === "PAYMENT_NOT_CAPTURED" ||
            String(msg).toLowerCase().includes("contact support") ||
            String(msg).toLowerCase().includes("could not be created"));

        if (shouldDeferToRecovery && finalizeArgs) {
          const { label: etaLabel } = checkoutDeliveryEtaRef.current;
          // Razorpay already returned a payment — keep resume token for cold-start.
          void persistPendingCheckoutPayment({
            pendingId: finalizeArgs.pendingId,
            idempotencyKey: idempotencyKeyRef.current ?? undefined,
            merchantName: merchantName ?? undefined,
            amount: typeof toPayAmount === "number" ? String(toPayAmount) : undefined,
            method: selectedPayInstrument?.label ?? "UPI / Cards",
            deliveryEtaLabel: etaLabel || undefined,
            paymentAttemptInitiated: true,
          });
          router.replace({
            pathname: "/orders/payment-confirming",
            params: {
              pendingId: finalizeArgs.pendingId,
              merchantName: merchantName ?? "",
              message: "Payment received. We are confirming your order in the background.",
              ...(etaLabel ? { deliveryEtaLabel: etaLabel } : {}),
            },
          });
          return;
        }

        // Wallet path: never show "failed" if we can't prove the debit did not happen —
        // PENDING_ORDER_NOT_FOUND after a race often means the order already landed.
        // recoverIfAlreadyPlaced already ran; remaining failures are safe to show.
        showPaymentFailedSheet();
      })();
    },
  });

  const abandonCheckoutPayment = useCallback(
    (pendingId?: string | null, idempotencyKey?: string | null) => {
      const id = pendingId?.trim() || "";
      const key = idempotencyKey?.trim() || "";
      if (!id && !key) return;
      void (async () => {
        const delays = [0, 1200, 3500];
        for (let i = 0; i < delays.length; i++) {
          if (delays[i] > 0) await new Promise((r) => setTimeout(r, delays[i]));
          try {
            await orderService.failCheckoutPending({
              pendingId: id || null,
              idempotencyKey: key || null,
            });
            return;
          } catch {
            // Create can commit after the first call. Keep retrying before leaving CREATED.
          }
        }
      })();
    },
    []
  );

  const runPlaceOrderFlow = useCallback(async () => {
    if (
      placeOrderInFlightRef.current ||
      !canPlaceOrder ||
      finalizeOrder.isPending ||
      razorpayCreating ||
      paymentReturnBusy
    ) {
      return;
    }
    if (!checkoutReceiverName.trim() || !checkoutReceiverMobile.trim()) {
      Alert.alert(
        "Contact details required",
        "Please add your name and mobile number before placing the order.",
        [{ text: "Add details", onPress: () => openReceiverSheet() }]
      );
      return;
    }
    // Rider / delivery gate: enforced by canPlaceOrder + riderBlocksPlaceOrder above
    // (and the Pay button disable). Background effect polls while blocked. Do NOT
    // await a fresh serviceability round-trip on every Pay tap — it delayed
    // pending/Razorpay creation without changing payment truth (wallet / Razorpay
    // / finalize still run only after this gate passes).
    if (hasValidPayment) {
      placeOrderInFlightRef.current = true;
      setRazorpayCreating(true);
      setPaymentSheetReady(false);
      openGatewayAfterProgressRef.current = false;
      const attemptSeq = ++paymentUiAttemptSeqRef.current;
      checkoutPlaceAbortRef.current?.abort();
      const placeAbort = new AbortController();
      checkoutPlaceAbortRef.current = placeAbort;
      // 100% GatiCash has nothing to confirm on a payment sheet — place straight away.
      if (!fullyPaidByGatiCash) {
        setPaymentStatusPhase("preparing");
      } else {
        setPaymentStatusPhase(null);
        setPaymentSheetReady(false);
      }
      let attemptKey: string | null = null;
      try {
        const payload = baseOrderPayload;
        if (!payload) {
          placeOrderInFlightRef.current = false;
          setRazorpayCreating(false);
          setPaymentStatusPhase(null);
          setPaymentSheetReady(false);
          return;
        }
        const paymentUiStillActive = () => attemptSeq === paymentUiAttemptSeqRef.current;
        // Stable Idempotency-Key: generated once per checkout attempt; reused on
        // retry. Cleared on success / cancel / address change. This guards the
        // backend /v1/orders/pending endpoint from producing duplicate pending
        // rows (and duplicate Razorpay orders) on double-tap or flaky retries.
        if (!idempotencyKeyRef.current) {
          idempotencyKeyRef.current = `chk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        }
        attemptKey = idempotencyKeyRef.current;
        const gatewayMethod = selectedPayInstrument
          ? orderPayloadPaymentMethod(selectedPayInstrument)
          : paymentMethod;
        const pending = await orderService.createPendingOrderWithRetry(
          {
            ...payload,
            paymentMethod: gatewayMethod,
            idempotencyKey: idempotencyKeyRef.current,
          },
          { signal: placeAbort.signal }
        );
        checkoutPendingIdRef.current = pending.pendingId;
        if (placeAbort.signal.aborted || !paymentUiStillActive()) {
          const abandonedId = pending.pendingId;
          checkoutPendingIdRef.current = null;
          abandonCheckoutPayment(abandonedId, attemptKey);
          placeOrderInFlightRef.current = false;
          setPaymentStatusPhase(null);
          setPaymentSheetReady(false);
          openGatewayAfterProgressRef.current = false;
          idempotencyKeyRef.current = null;
          void clearPendingCheckoutPayment();
          return;
        }
        const { label: etaLabel } = checkoutDeliveryEtaRef.current;
        const pendingSessionMeta = {
          pendingId: pending.pendingId,
          idempotencyKey: idempotencyKeyRef.current ?? undefined,
          merchantName: merchantName ?? undefined,
          amount: typeof toPayAmount === "number" ? String(toPayAmount) : undefined,
          method: selectedPayInstrument?.label ?? "UPI / Cards",
          deliveryEtaLabel: etaLabel || undefined,
          // Session context only — NOT a payment attempt. Cold-start will resume
          // Confirming only if paymentAttemptInitiated becomes true, or backend
          // already shows money in flight (paid / captured_unfinalized / …).
          paymentAttemptInitiated: false as const,
        };
        const pendingAttemptMeta = {
          ...pendingSessionMeta,
          paymentAttemptInitiated: true as const,
        };
        // GatiCash covered the whole bill: there is nothing to charge, so skip Razorpay
        // entirely and let the backend settle the order off the wallet ledger. Minting a
        // ₹0 gateway order is impossible and used to fail checkout outright.
        //
        // Never trust a ₹0 pending amount if the checkout UI still shows a payable —
        // that mismatch used to place the order with GatiCash only while PhonePe ₹7.93
        // was still on the CTA.
        if (pending.amount <= 0) {
          const uiPayablePaise =
            typeof toPayAmount === "number" && Number.isFinite(toPayAmount)
              ? Math.round(toPayAmount * 100)
              : null;
          if (uiPayablePaise != null && uiPayablePaise > 0) {
            console.warn("[checkout] refusing wallet-only finalize; UI still has payable", {
              pendingAmount: pending.amount,
              uiPayablePaise,
            });
            placeOrderInFlightRef.current = false;
            showPaymentFailedSheet(toPayAmount);
            return;
          }
          // ✕ on the placing sheet bumps paymentUiAttemptSeqRef. Do not settle
          // GatiCash after the customer already closed that sheet.
          if (!paymentUiStillActive()) {
            checkoutPendingIdRef.current = null;
            abandonCheckoutPayment(pending.pendingId, attemptKey);
            placeOrderInFlightRef.current = false;
            setPaymentStatusPhase(null);
            setPaymentSheetReady(false);
            openGatewayAfterProgressRef.current = false;
            idempotencyKeyRef.current = null;
            void clearPendingCheckoutPayment();
            return;
          }
          // Wallet settle is the payment attempt — safe to resume if the app dies mid-flight.
          void persistPendingCheckoutPayment(pendingAttemptMeta);
          // Lock stays until finalizeOrder onSuccess / onError.
          finalizeOrder.mutate({
            pendingId: pending.pendingId,
            result: null,
            attemptSeq,
          });
          return;
        }
        // Default "UPI, Cards & more" → null lock → full Razorpay (UPI + cards + more).
        // Specific picks (PhonePe / QR / Collect / card) lock the gateway accordingly.
        const methodLock = selectedPayInstrument
          ? toRazorpayCheckoutMethod(selectedPayInstrument)
          : null;
        const wantsQr =
          selectedPayInstrument?.id === "upi:qr" ||
          (methodLock?.method === "upi" && methodLock.upiFlow === "qr");
        setCheckoutMethod(methodLock);

        // Scan QR Code always mints a live Razorpay Orders API id + real upi_qr.
        // Never route this flow through the dummy simulated-payment sheet.
        const razorpayOrder = await paymentService.createRazorpayOrderWithRetry({
          amountPaise: pending.amount,
          receipt: pending.pendingId,
          pendingId: pending.pendingId,
          ...(wantsQr ? { purpose: "checkout_qr" as const } : {}),
        });
        const isDummyKey =
          razorpayOrder.keyId === "dummy_key" ||
          razorpayOrder.keyId === "dev_sim_key";

        if (wantsQr) {
          if (!paymentUiStillActive()) {
            checkoutPendingIdRef.current = null;
            abandonCheckoutPayment(pending.pendingId, attemptKey);
            placeOrderInFlightRef.current = false;
            return;
          }
          // Open QR sheet immediately (no InteractionManager wait) while the image loads.
          // Showing QR is NOT a payment attempt — Confirming only after capture.
          void persistPendingCheckoutPayment(pendingSessionMeta);
          setAwaitingGatewayUi(false);
          setRazorpayModalVisible(false);
          setSimulatedPaymentOrder(null);
          setRazorpayOrderParams({
            orderId: razorpayOrder.orderId,
            keyId: razorpayOrder.keyId,
            amount: razorpayOrder.amount,
            pendingId: pending.pendingId,
          });
          setUpiQrVisible(true);
          setUpiQrLoading(true);
          setUpiQrError(null);
          setUpiQrImageUrl(null);
          setUpiQrExpiresAt(null);
          setUpiQrAmountPaise(razorpayOrder.amount);
          // Sheet is visible — drop the Pay spinner / status sheet, but keep
          // placeOrderInFlightRef until QR mint finishes so a second Pay tap cannot
          // create a duplicate session.
          setRazorpayCreating(false);
          setPaymentStatusPhase(null);
          setPaymentSheetReady(false);
          setPaymentReturnBusy(false);
          openGatewayAfterProgressRef.current = false;
          if (isDummyKey || razorpayOrder.orderId.startsWith("dummy_")) {
            setUpiQrError(
              "Scan QR Code requires live Razorpay credentials. Configure the server and retry."
            );
            setUpiQrLoading(false);
          } else {
            try {
              const qr = await paymentService.createCheckoutQr({
                pendingId: pending.pendingId,
                razorpayOrderId: razorpayOrder.orderId,
                amountPaise: razorpayOrder.amount,
              });
              setUpiQrImageUrl(qr.imageUrl);
              setUpiQrExpiresAt(qr.expiresAt);
              setUpiQrAmountPaise(qr.amountPaise);
            } catch (qrErr) {
              console.warn("[checkout] checkout-qr failed", qrErr);
              const msg =
                (qrErr as { response?: { data?: { message?: string } } })?.response?.data
                  ?.message ||
                (qrErr as Error)?.message ||
                "Could not create Razorpay QR. Please try PhonePe / Google Pay, or retry.";
              setUpiQrError(msg);
            } finally {
              setUpiQrLoading(false);
            }
          }
        } else if (isDummyKey) {
          if (!paymentUiStillActive()) {
            checkoutPendingIdRef.current = null;
            abandonCheckoutPayment(pending.pendingId, attemptKey);
            placeOrderInFlightRef.current = false;
            return;
          }
          void persistPendingCheckoutPayment(pendingSessionMeta);
          setSimulatedPaymentOrder({
            orderId: razorpayOrder.orderId,
            amount: razorpayOrder.amount,
            pendingId: pending.pendingId,
          });
        } else {
          // User closed the status sheet with ✕ while mint was in flight — never reopen.
          if (!paymentUiStillActive()) {
            checkoutPendingIdRef.current = null;
            abandonCheckoutPayment(pending.pendingId, attemptKey);
            placeOrderInFlightRef.current = false;
            return;
          }
          // Crawl progress while waiting; when ready the sheet finishes → opens gateway.
          setRazorpayOrderParams({
            orderId: razorpayOrder.orderId,
            keyId: razorpayOrder.keyId,
            amount: razorpayOrder.amount,
            pendingId: pending.pendingId,
          });
          void persistPendingCheckoutPayment(
            methodLock?.upiApp ? pendingAttemptMeta : pendingSessionMeta
          );
          setPaymentStatusPhase(methodLock?.upiApp ? "opening_app" : "preparing");
          openGatewayAfterProgressRef.current = true;
          setPaymentSheetReady(true);
        }
        // Gateway UI owns the rest of the attempt — allow cancel / retry.
        placeOrderInFlightRef.current = false;
      } catch (e) {
        const aborted =
          placeAbort.signal.aborted ||
          (e as { code?: string; name?: string })?.code === "ERR_CANCELED" ||
          (e as { name?: string })?.name === "CanceledError" ||
          (e as { name?: string })?.name === "AbortError";
        placeOrderInFlightRef.current = false;
        if (aborted) {
          const abandonedId = checkoutPendingIdRef.current;
          checkoutPendingIdRef.current = null;
          abandonCheckoutPayment(abandonedId, attemptKey);
          setAwaitingGatewayUi(false);
          setPaymentStatusPhase(null);
          setPaymentSheetReady(false);
          openGatewayAfterProgressRef.current = false;
          idempotencyKeyRef.current = null;
          void clearPendingCheckoutPayment();
          return;
        }
        setAwaitingGatewayUi(false);
        setPaymentStatusPhase(null);
        setPaymentSheetReady(false);
        openGatewayAfterProgressRef.current = false;
        console.warn("Create pending or Razorpay order failed", e);
        const msg = (e as Error)?.message ?? "Could not start payment. Try again.";
        const errCode = (e as { response?: { data?: { code?: string; error?: string; message?: string } } })
          ?.response?.data;
        if (isFlashSaleCheckoutError(errCode as { code?: string; error?: string; message?: string })) {
          idempotencyKeyRef.current = null;
          Alert.alert("Flash Sale unavailable", flashSaleCheckoutMessage(errCode as { message?: string }), [
            { text: "OK" },
          ]);
          void queryClient.invalidateQueries({ queryKey: ["merchant"] });
          void billingQuery.refetch();
          return;
        }
        const offerChanged =
          errCode?.code === "CHECKOUT_OFFER_CHANGED" ||
          errCode?.error === "CHECKOUT_OFFER_CHANGED" ||
          errCode?.code === "INVALID_CHECKOUT_METADATA";
        if (offerChanged) {
          // The server re-checked the GatiCash unlock and it no longer applies (cart, offer
          // or limits changed). Drop it and show the fresh bill instead of a dead end.
          handleRemoveMissedOfferWallet();
          idempotencyKeyRef.current = null;
          void billingQuery.refetch();
          void checkoutOffersQuery.refetch();
          Alert.alert("Offer updated", msg, [{ text: "Review bill" }]);
          return;
        }
        const displayMsg = isNetworkError(e) ? getNetworkErrorMessage(e) : msg;
        Alert.alert("Checkout failed", displayMsg, [{ text: "OK" }]);
      } finally {
        setRazorpayCreating(false);
      }
    } else {
      // Every order goes through pending → payment → finalize. Without a payable
      // instrument there is nothing to place: ask for one (never a direct, unpaid order).
      setPayMethodsVisible(true);
    }
  }, [
    deliveryType,
    canPlaceOrder,
    baseOrderPayload,
    finalizeOrder,
    razorpayCreating,
    paymentReturnBusy,
    hasValidPayment,
    checkoutReceiverName,
    checkoutReceiverMobile,
    openReceiverSheet,
    toPayAmount,
    showPaymentFailedSheet,
    paymentMethod,
    merchantName,
    selectedPayInstrument,
    checkoutMethod,
    fullyPaidByGatiCash,
    abandonCheckoutPayment,
    handleRemoveMissedOfferWallet,
    billingQuery.refetch,
    checkoutOffersQuery.refetch,
    queryClient,
  ]);

  const handlePlaceOrderPress = useCallback(async () => {
    if (deliveryType === "self_pickup") {
      if (
        placeOrderInFlightRef.current ||
        !canPlaceOrder ||
        finalizeOrder.isPending ||
        razorpayCreating ||
        paymentReturnBusy
      ) {
        return;
      }
      setTakeawayConfirmVisible(true);
      return;
    }
    await runPlaceOrderFlow();
  }, [
    deliveryType,
    canPlaceOrder,
    finalizeOrder.isPending,
    razorpayCreating,
    paymentReturnBusy,
    runPlaceOrderFlow,
  ]);

  const handlePlaceOrderPressRef = useRef(handlePlaceOrderPress);
  handlePlaceOrderPressRef.current = handlePlaceOrderPress;
  const lastPaymentFailureRetryNonceRef = useRef(0);
  const lastPaymentFailureChooseMethodNonceRef = useRef(0);

  // Only react to a NEW retry tap — never re-fire when handlePlaceOrderPress identity changes
  // (that used to place a second order while the first already succeeded).
  useEffect(() => {
    if (paymentFailureRetryNonce < 1) return;
    if (paymentFailureRetryNonce === lastPaymentFailureRetryNonceRef.current) return;
    lastPaymentFailureRetryNonceRef.current = paymentFailureRetryNonce;
    void handlePlaceOrderPressRef.current();
  }, [paymentFailureRetryNonce]);

  /**
   * Hide place-order / confirming status sheet — once payment UI is up it must stay gone.
   * Declared before the effect below: its deps array reads this during render, so a later
   * `const` is a temporal-dead-zone ReferenceError ("used before its declaration").
   */
  const dismissPaymentStatusSheet = useCallback(() => {
    openGatewayAfterProgressRef.current = false;
    setAwaitingGatewayUi(false);
    setPaymentStatusPhase(null);
    setPaymentSheetReady(false);
    setPaymentReturnBusy(false);
  }, []);

  useEffect(() => {
    if (paymentFailureChooseMethodNonce < 1) return;
    if (paymentFailureChooseMethodNonce === lastPaymentFailureChooseMethodNonceRef.current) return;
    lastPaymentFailureChooseMethodNonceRef.current = paymentFailureChooseMethodNonce;
    dismissPaymentStatusSheet();
    setPayMethodsVisible(true);
  }, [paymentFailureChooseMethodNonce, dismissPaymentStatusSheet]);

  const handleRazorpaySuccess = useCallback(
    (result: RazorpayPaymentResult) => {
      setPaymentStatusPhase(null);
      const pendingId = razorpayOrderParams?.pendingId ?? simulatedPaymentOrder?.pendingId;
      if (pendingId) {
        const { label: etaLabel } = checkoutDeliveryEtaRef.current;
        // SDK success = genuine payment attempt — persist for cold-start recovery.
        void persistPendingCheckoutPayment({
          pendingId,
          idempotencyKey: idempotencyKeyRef.current ?? undefined,
          merchantName: merchantName ?? undefined,
          amount: typeof toPayAmount === "number" ? String(toPayAmount) : undefined,
          method: selectedPayInstrument?.label ?? "UPI / Cards",
          deliveryEtaLabel: etaLabel || undefined,
          paymentAttemptInitiated: true,
        });
        finalizeOrder.mutate({ pendingId, result });
      } else {
        // No checkout session to finalize against. Never create a second, separate order
        // from a payment: the server reconciles captured payments to their checkout.
        console.warn("[checkout] payment success without a pending checkout id");
        setRazorpayModalVisible(false);
        setRazorpayOrderParams(null);
        void queryClient.invalidateQueries({ queryKey: ["my-orders"] });
        Alert.alert(
          "Confirming your payment",
          "We received your payment and are confirming the order. It will appear in Orders shortly; if it doesn't, the amount is refunded automatically.",
          [{ text: "OK" }]
        );
      }
    },
    [
      finalizeOrder,
      merchantName,
      queryClient,
      razorpayOrderParams?.pendingId,
      selectedPayInstrument?.label,
      simulatedPaymentOrder?.pendingId,
      toPayAmount,
    ]
  );

  const handleRazorpayCancel = useCallback(() => {
    // Invalidate any in-flight mint / progress-complete so payment UI cannot auto-reopen.
    paymentUiAttemptSeqRef.current += 1;
    checkoutPlaceAbortRef.current?.abort();
    const abandonedId = checkoutPendingIdRef.current;
    const abandonedKey = idempotencyKeyRef.current;
    checkoutPendingIdRef.current = null;
    abandonCheckoutPayment(abandonedId, abandonedKey);
    openGatewayAfterProgressRef.current = false;
    setAwaitingGatewayUi(false);
    setRazorpayModalVisible(false);
    setRazorpayOrderParams(null);
    setPaymentReturnBusy(false);
    setPaymentStatusPhase(null);
    setPaymentSheetReady(false);
    setRazorpayCreating(false);
    placeOrderInFlightRef.current = false;
    // User backed out before paying — never resume into "Confirming payment".
    void clearPendingCheckoutPayment();
    // Let the user re-tap "Place order" with a fresh intent — most cancels mean
    // "I changed my mind" not "retry the same idempotent attempt".
    idempotencyKeyRef.current = null;
  }, [abandonCheckoutPayment]);

  const handlePaymentStatusProgressComplete = useCallback(() => {
    // Floating ✕ / cancel clears this — never open payment after user cancelled.
    if (!openGatewayAfterProgressRef.current) return;
    if (!idempotencyKeyRef.current) {
      openGatewayAfterProgressRef.current = false;
      setAwaitingGatewayUi(false);
      setPaymentStatusPhase(null);
      setPaymentSheetReady(false);
      setPaymentReturnBusy(false);
      setRazorpayModalVisible(false);
      return;
    }
    openGatewayAfterProgressRef.current = false;
    // Keep status sheet until Razorpay Standard Checkout paints.
    setAwaitingGatewayUi(true);
    setRazorpayModalVisible(true);
  }, []);

  const launchLockedUpiIntent = useCallback(async (): Promise<boolean> => {
    const params = razorpayOrderParams;
    const upiApp = checkoutMethod?.upiApp;
    if (!params?.orderId || !upiApp) return false;
    const contactRaw =
      checkoutReceiverMobile.trim() || profileContactMobile || "";
    const contact = contactRaw.replace(/\D/g, "").slice(-10);
    // Missing contact → let Razorpay checkout WebView handle pay (do not hard-fail).
    if (contact.length < 10) return false;
    setPaymentStatusPhase("opening_app");
    try {
      const intent = await paymentService.createUpiIntent({
        orderId: params.orderId,
        amountPaise: params.amount,
        contact,
        pendingId: params.pendingId,
      });
      const url = intent.intentUrl?.trim();
      if (!url) return false;
      return openUpiApp(url, upiApp);
    } catch (err) {
      console.warn("[checkout] createUpiIntent/openUpiApp failed", err);
      return false;
    }
  }, [
    checkoutMethod?.upiApp,
    checkoutReceiverMobile,
    profileContactMobile,
    razorpayOrderParams,
  ]);

  const handleUpiAppOpened = useCallback(async () => {
    const pendingId = razorpayOrderParams?.pendingId;
    const amount = typeof toPayAmount === "number" ? toPayAmount : null;
    setRazorpayModalVisible(false);
    setRazorpayOrderParams(null);
    if (!pendingId) {
      setPaymentStatusPhase(null);
      showPaymentFailedSheet(amount);
      return;
    }

    const { label: etaLabel } = checkoutDeliveryEtaRef.current;
    // Leaving to a UPI app is a genuine payment attempt — allow cold-start Confirming.
    void persistPendingCheckoutPayment({
      pendingId,
      idempotencyKey: idempotencyKeyRef.current ?? undefined,
      merchantName: merchantName ?? undefined,
      amount: amount != null ? String(amount) : undefined,
      method: selectedPayInstrument?.label ?? "UPI / Cards",
      deliveryEtaLabel: etaLabel || undefined,
      paymentAttemptInitiated: true,
    });

    setPaymentReturnBusy(true);
    setPaymentStatusPhase("confirming");
    try {
      const deadline = Date.now() + 14000;
      while (Date.now() < deadline) {
        const status = await orderService.getPendingOrderStatus(pendingId);
        if (status.finalized && status.orderId) {
          const orderId = status.orderId;
          goToOrderPlacedSuccess(orderId);
          return;
        }
        if (
          status.paymentState === "failed" ||
          status.paymentState === "refunded" ||
          status.paymentState === "refund_pending"
        ) {
          showPaymentFailedSheet(amount);
          return;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      router.replace({
        pathname: "/orders/payment-confirming",
        params: {
          pendingId,
          merchantName: merchantName ?? "",
          message: "We're confirming your payment. Keep this screen open.",
          amount: amount != null ? String(amount) : "",
          method: "UPI / Cards",
          ...(etaLabel ? { deliveryEtaLabel: etaLabel } : {}),
        },
      });
    } catch {
      showPaymentFailedSheet(amount);
    } finally {
      setPaymentReturnBusy(false);
      setPaymentStatusPhase(null);
    }
  }, [
    goToOrderPlacedSuccess,
    merchantName,
    razorpayOrderParams?.pendingId,
    router,
    selectedPayInstrument?.label,
    showPaymentFailedSheet,
    toPayAmount,
  ]);

  // When payment modal or simulated payment overlay is open, hardware back should close it, not leave checkout
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const paymentOverlayOpen = razorpayModalVisible || simulatedPaymentOrder != null;
    if (!paymentOverlayOpen) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (simulatedPaymentOrder != null) {
        setSimulatedPaymentOrder(null);
        return true;
      }
      if (razorpayModalVisible) {
        handleRazorpayCancel();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [razorpayModalVisible, simulatedPaymentOrder, handleRazorpayCancel]);

  const [simulatedSubmitting, setSimulatedSubmitting] = useState(false);

  const handleSimulatedPaymentComplete = useCallback(() => {
    if (!simulatedPaymentOrder || simulatedSubmitting) return;
    // Re-use the existing finalize pipeline — same signature, same backend
    // route. The backend recognises simulated_signature when PAYMENT_DUMMY_MODE
    // is on and short-circuits the gateway verification step. Every downstream
    // action (order row in orders_core, items, payments, ledger, push
    // notification to customer, realtime events to merchant + rider apps) runs
    // exactly as it would for a real Razorpay capture.
    setSimulatedSubmitting(true);
    handleRazorpaySuccess({
      razorpayOrderId: simulatedPaymentOrder.orderId,
      razorpayPaymentId: `sim_pay_${Date.now().toString(36)}`,
      razorpaySignature: "simulated_signature",
    });
    setSimulatedPaymentOrder(null);
    // setSimulatedSubmitting is reset when the finalize mutation settles below
  }, [simulatedPaymentOrder, simulatedSubmitting, handleRazorpaySuccess]);

  const handleSimulatedPaymentFail = useCallback(async () => {
    if (!simulatedPaymentOrder || simulatedSubmitting) return;
    setSimulatedSubmitting(true);
    const { pendingId, orderId, amount } = simulatedPaymentOrder;
    setSimulatedPaymentOrder(null);
    try {
      if (pendingId) {
        await paymentService.markDummyPaymentFailed({
          pendingId,
          razorpayOrderId: orderId,
          reason: "User chose Simulate Failure in dummy payment sheet.",
        });
      }
    } catch (e) {
      console.warn("[checkout] dummy fail call errored", e);
    } finally {
      idempotencyKeyRef.current = null;
      setSimulatedSubmitting(false);
      presentCheckoutPaymentFailure({
        amountInr: typeof amount === "number" ? amount / 100 : null,
        methodLabel: "UPI / Cards",
      });
    }
  }, [simulatedPaymentOrder, simulatedSubmitting]);

  const handleSimulatedPaymentCancel = useCallback(() => {
    if (simulatedSubmitting) return;
    setSimulatedPaymentOrder(null);
  }, [simulatedSubmitting]);

  // Reset the "submitting" flag once the overlay is closed AND the finalize
  // mutation has settled. Without this, a finalize error would leave the flag
  // stuck true and a second checkout attempt would render disabled buttons.
  useEffect(() => {
    if (
      simulatedSubmitting &&
      simulatedPaymentOrder == null &&
      !finalizeOrder.isPending
    ) {
      setSimulatedSubmitting(false);
    }
  }, [simulatedSubmitting, simulatedPaymentOrder, finalizeOrder.isPending]);

  const handleShareCheckout = useCallback(async () => {
    if (!merchantId) return;
    const storeName = merchant?.name ?? merchantName ?? "Restaurant";
    const url = buildMerchantShareUrl(merchantId);
    const itemNames = items.map((line) => line.name).filter(Boolean);
    const message = buildCheckoutShareMessage(storeName, url, itemNames);
    try {
      await Share.share({
        message,
        url,
        title: storeName,
      });
    } catch {
      // User dismissed share sheet.
    }
  }, [merchantId, merchant?.name, merchantName, items]);

  const itemsWithImage = useMemo(() => {
    if (!merchant?.menu) {
      return items.map((i) => ({
        ...i,
        imageUrl: null as string | null,
        checkoutSubtext: cartItemSubline(i) || null,
        catalogMrp: null as number | null,
      }));
    }
    return items.map((cartItem) => {
      const baseId = cartItemBaseId(cartItem.menuItemId);
      const menuItem = findMenuItemByCartBaseId(merchant.menu, baseId);
      return {
        ...cartItem,
        imageUrl: menuItem?.imageUrl ?? null,
        checkoutSubtext: cartItemSubline(cartItem) || null,
        catalogMrp: checkoutCatalogStrikeUnit(menuItem, cartItem, itemOfferById),
      };
    });
  }, [items, merchant?.menu, itemOfferById]);

  // Canonical delivery range — uses the SAME formula as the restaurant list
  // and merchant detail header so the customer sees the same number on every
  // screen for a given store + address.
  const checkoutWeatherCoords = useMemo(() => {
    if (selectedAddress?.latitude != null && selectedAddress?.longitude != null) {
      return { lat: selectedAddress.latitude, lng: selectedAddress.longitude };
    }
    if (sessionCoords?.latitude != null && sessionCoords?.longitude != null) {
      return { lat: sessionCoords.latitude, lng: sessionCoords.longitude };
    }
    return null;
  }, [selectedAddress?.latitude, selectedAddress?.longitude, sessionCoords?.latitude, sessionCoords?.longitude]);
  const { data: checkoutWeather } = useLocationWeather({
    lat: checkoutWeatherCoords?.lat,
    lng: checkoutWeatherCoords?.lng,
    area: selectedAddress?.label ?? undefined,
    city: selectedAddress?.city ?? undefined,
  });
  const checkoutDeliveryEta = useMemo(() => {
    const base = previewEtaRange({
      distanceKm: serverBill?.distanceKm ?? merchant?.distanceKm ?? null,
      prepMinutes: merchant?.avgPreparationTimeMinutes ?? null,
    });
    const adjusted = applyWeatherToEtaRange(
      base.etaMinMinutes,
      base.etaMaxMinutes,
      checkoutWeather?.etaDelayMinutes ?? 0
    );
    return {
      label: formatEtaRange(adjusted),
      etaMaxMinutes: adjusted.etaMaxMinutes,
    };
  }, [
    merchant?.avgPreparationTimeMinutes,
    merchant?.distanceKm,
    serverBill?.distanceKm,
    checkoutWeather?.etaDelayMinutes,
  ]);
  checkoutDeliveryEtaRef.current = checkoutDeliveryEta;
  const deliveryEta = checkoutDeliveryEta.label;
  const deliveryEtaImpactLabel = checkoutWeather?.etaImpactLabel ?? null;

  const partnerInstructionSummary = useMemo(() => {
    const bits: string[] = [];
    if (leaveAtDoor) bits.push("Leave at door");
    if (instrLeaveWithGuard) bits.push("Leave with guard");
    if (instrAvoidCalling) bits.push("Avoid calling");
    if (instrDontRingBell) bits.push("Don't ring bell");
    if (instrPetAtHome) bits.push("Pet at home");
    const t = deliveryPartnerNote.trim();
    if (t) bits.push(t.length > 36 ? `${t.slice(0, 36)}…` : t);
    return bits.join(" · ");
  }, [
    leaveAtDoor,
    instrLeaveWithGuard,
    instrAvoidCalling,
    instrDontRingBell,
    instrPetAtHome,
    deliveryPartnerNote,
  ]);

  const editingItem = useMemo((): import("@/services/merchant.service").MenuItem | null => {
    if (!editingCartItemId) return null;
    const cartLine = items.find((i) => i.lineId === editingCartItemId);
    if (!cartLine) return null;
    const baseId = cartItemBaseId(cartLine.menuItemId);
    const menuItem = findMenuItemByCartBaseId(merchant?.menu, baseId);
    return {
      id: menuItem?.id ?? baseId,
      menuItemId: menuItem?.menuItemId ?? (/^\d+$/.test(baseId) ? Number(baseId) : undefined),
      name: cartLine.name,
      price: cartLine.price,
      isVeg: cartLine.isVeg,
      imageUrl: menuItem?.imageUrl ?? cartLine.imageUrl ?? undefined,
      description: menuItem?.description,
      hasVariants: menuItem?.hasVariants ?? !!cartLine.variantId,
      hasAddons: menuItem?.hasAddons ?? (cartLine.addons?.length ?? 0) > 0,
      hasCustomizations:
        menuItem?.hasCustomizations ??
        !!(cartLine.variantId || cartLine.variantName || (cartLine.addons?.length ?? 0) > 0),
    };
  }, [editingCartItemId, items, merchant?.menu]);

  const editingCartSelection = useMemo(() => {
    if (!editingCartItemId) return null;
    const cartLine = items.find((i) => i.lineId === editingCartItemId);
    if (!cartLine) return null;
    return {
      variantId: cartLine.variantId ?? null,
      variantName: cartLine.variantName ?? null,
      addons: (cartLine.addons ?? []).map((a) => ({ addonId: a.addonId })),
      quantity: cartLine.quantity,
      specialInstructions: cartLine.specialInstructions ?? null,
    };
  }, [editingCartItemId, items]);

  const handleEditCartItem = useCallback(
    (cartLine: CartItem) => {
      if (!merchantId) return;
      const baseId = cartItemBaseId(cartLine.menuItemId);
      const menuItem = findMenuItemByCartBaseId(merchant?.menu, baseId);
      if (isCartItemCustomizable(cartLine, menuItem)) {
        const refItem = menuItem ?? {
          id: baseId,
          menuItemId: /^\d+$/.test(baseId) ? Number(baseId) : undefined,
          name: cartLine.name,
          price: cartLine.price,
          isVeg: cartLine.isVeg,
          hasVariants: !!cartLine.variantId,
          hasAddons: (cartLine.addons?.length ?? 0) > 0,
          hasCustomizations: !!(cartLine.variantId || cartLine.variantName || (cartLine.addons?.length ?? 0) > 0),
        };
        void prefetchMenuItemFullConfig(
          queryClient,
          merchantId,
          resolveFullConfigItemId(refItem)
        );
        setPendingCustomizationItem(null);
        setEditingCartItemId(cartLine.lineId);
        return;
      }
      router.push({
        pathname: "/home/merchant/[id]",
        params: {
          id: merchantId,
          focusItemId: menuItem?.id ?? (menuItem?.menuItemId != null ? String(menuItem.menuItemId) : baseId),
        },
      });
    },
    [merchantId, merchant?.menu, router]
  );

  const [mealUpsellTab, setMealUpsellTab] = useState("popular");

  const mealUpsellPool = useMemo(() => {
    const raw = merchant?.menu ?? (merchant as { menu_items?: import("@/services/merchant.service").MenuItem[] } | undefined)?.menu_items;
    const menu = Array.isArray(raw) ? raw : [];
    const normalized = menu
      .filter((m) => m && (m.id ?? (m as { item_id?: string }).item_id) && (m.name ?? (m as { item_name?: string }).item_name))
      .map((m) => {
        const rawImage =
          (m as { imageUrl?: string }).imageUrl ??
          (m as { item_image_url?: string }).item_image_url ??
          (m as { displayImage?: string }).displayImage;
        const imageUrl =
          typeof rawImage === "string" && rawImage.trim()
            ? toAbsoluteImageUrl(rawImage.trim()) ?? rawImage.trim()
            : undefined;
        const categoryName = String(
          (m as { categoryName?: string | null }).categoryName ??
            (m as { category?: string | null }).category ??
            (m as { category_name?: string | null }).category_name ??
            ""
        ).trim();
        const orderRaw =
          (m as { categoryDisplayOrder?: number | null }).categoryDisplayOrder ??
          (m as { category_display_order?: number | null }).category_display_order;
        const categoryDisplayOrder = Number.isFinite(Number(orderRaw)) ? Number(orderRaw) : 999;
        return {
          id: String((m as { id?: string }).id ?? (m as { item_id?: string }).item_id ?? ""),
          menuItemId: (m as { menuItemId?: number }).menuItemId,
          name: String((m as { name?: string }).name ?? (m as { item_name?: string }).item_name ?? ""),
          price: Number((m as { price?: number }).price ?? (m as { selling_price?: number }).selling_price ?? 0),
          isVeg: Boolean((m as { isVeg?: boolean }).isVeg ?? (m as { food_type?: string }).food_type?.toLowerCase().startsWith("veg")),
          foodType: (m as { foodType?: string }).foodType ?? (m as { food_type?: string }).food_type ?? null,
          imageUrl,
          isRecommended: (m as { isRecommended?: boolean }).isRecommended ?? (m as { is_recommended?: boolean }).is_recommended,
          isPopular: (m as { isPopular?: boolean }).isPopular ?? (m as { is_popular?: boolean }).is_popular,
          categoryName,
          categoryDisplayOrder,
          hasVariants: Boolean((m as { hasVariants?: boolean }).hasVariants ?? (m as { has_variants?: boolean }).has_variants),
          hasAddons: Boolean((m as { hasAddons?: boolean }).hasAddons ?? (m as { has_addons?: boolean }).has_addons),
          hasCustomizations: Boolean(
            (m as { hasCustomizations?: boolean }).hasCustomizations ??
              (m as { has_customizations?: boolean }).has_customizations
          ),
          description: (m as { description?: string }).description,
          inStock: (m as { inStock?: boolean }).inStock,
        };
      })
      .filter((m) => Boolean(m.imageUrl) && m.inStock !== false);
    const isAlreadyInCart = (m: (typeof normalized)[number]) => {
      const numId = m.menuItemId != null ? String(m.menuItemId) : null;
      return items.some(
        (i) =>
          i.menuItemId === m.id ||
          i.menuItemId?.startsWith?.(m.id + "_") ||
          (numId != null && (i.menuItemId === numId || i.menuItemId?.startsWith?.(numId + "_")))
      );
    };
    const rank = (m: (typeof normalized)[number]) =>
      (m.isRecommended ? 2 : 0) + (m.isPopular ? 1 : 0);
    return normalized
      .filter((m) => !isAlreadyInCart(m))
      .sort((a, b) => rank(b) - rank(a));
  }, [merchant, items]);

  const mealUpsellTabs = useMemo(() => {
    type MealItem = (typeof mealUpsellPool)[number];
    const dessertRe =
      /dessert|sweet|mithai|mishti|ice\s?cream|kulfi|falooda|cake|pastry|brownie|gulab|rasgulla|rasmalai|cham\s?cham|halwa|kheer|laddu|laddoo|barfi|burfi|pudding|waffle|cookie|jalebi|sandesh|chocolate|tiramisu|cheesecake|mousse|donut|doughnut|cupcake|payasam|modak|peda|shrikhand|basundi|phirni/;
    const sideRe =
      /\bsides?\b|bread|naan|roti|chapati|chapatti|paratha|kulcha|rumali|phulka|raita|salad|papad|accompaniment|\bdips?\b|fries/;
    const kindOf = (m: MealItem): "dessert" | "side" | "other" => {
      const hay = `${m.categoryName} ${m.name}`.toLowerCase();
      if (dessertRe.test(hay)) return "dessert";
      if (sideRe.test(hay)) return "side";
      return "other";
    };
    const byScore = (list: MealItem[]) =>
      [...list].sort((a, b) => {
        const aScore = (a.isRecommended ? 2 : 0) + (a.isPopular ? 1 : 0);
        const bScore = (b.isRecommended ? 2 : 0) + (b.isPopular ? 1 : 0);
        return bScore - aScore;
      });
    const flagged = mealUpsellPool.filter((m) => m.isPopular || m.isRecommended);
    const popularItems = byScore(flagged.length > 0 ? flagged : mealUpsellPool).slice(0, 10);
    const desserts = byScore(mealUpsellPool.filter((m) => kindOf(m) === "dessert")).slice(0, 10);
    const sides = byScore(mealUpsellPool.filter((m) => kindOf(m) === "side")).slice(0, 10);
    return [
      { id: "popular", label: "Popular", items: popularItems },
      { id: "desserts", label: "Desserts", items: desserts },
      { id: "sides", label: "Sides", items: sides },
    ];
  }, [mealUpsellPool]);

  const activeMealUpsellTabId = mealUpsellTabs.some((t) => t.id === mealUpsellTab)
    ? mealUpsellTab
    : (mealUpsellTabs[0]?.id ?? "popular");

  const completeYourMealItems =
    mealUpsellTabs.find((t) => t.id === activeMealUpsellTabId)?.items ?? [];

  // The options sheet opens here only for cart lines (warmed above) and these upsell
  // items, so warm just those rather than every customizable item in the menu.
  useEffect(() => {
    if (!merchantId || completeYourMealItems.length === 0) return;
    queueMenuItemFullConfigPrefetch(queryClient, merchantId, completeYourMealItems);
  }, [merchantId, completeYourMealItems, queryClient]);

  const handleUpsellItemPress = useCallback(
    (m: (typeof completeYourMealItems)[number]) => {
      if (!merchantId || !merchantName) return;
      const menuItem: MenuItem =
        findMenuItemByCartBaseId(merchant?.menu, m.id) ?? {
          id: m.id,
          menuItemId: m.menuItemId,
          name: m.name,
          price: m.price,
          isVeg: m.isVeg,
          imageUrl: m.imageUrl,
          description: m.description,
          hasVariants: m.hasVariants,
          hasAddons: m.hasAddons,
          hasCustomizations: m.hasCustomizations,
        };
      const needsCustomization = !!(menuItem.hasVariants || menuItem.hasAddons || menuItem.hasCustomizations);
      if (needsCustomization) {
        void prefetchMenuItemFullConfig(queryClient, merchantId, resolveFullConfigItemId(menuItem));
        setEditingCartItemId(null);
        setPendingCustomizationItem(menuItem);
        return;
      }
      useCartStore.getState().addItem(
        merchantId,
        merchantName,
        {
          menuItemId: String(m.menuItemId ?? m.id),
          name: m.name,
          price: m.price,
          isVeg: m.isVeg,
          imageUrl: m.imageUrl ?? null,
        },
        1,
        checkoutCartBannerUrl
      );
    },
    [merchantId, merchantName, merchant?.menu, queryClient, checkoutCartBannerUrl]
  );

  const customizationSheetItem = editingItem ?? pendingCustomizationItem;
  const customizationSheetVisible = !!editingCartItemId || !!pendingCustomizationItem;

  /**
   * Exactly ~3.5 cards visible: 3.5·chipW + 3·gaps ≤ track.
   * Floor chip width so the strip never clips early; gap slightly tight for small phones.
   */
  const upsellChipLayout = useMemo(() => {
    const scrollHPad = CHECKOUT_PAGE_H_MARGIN * 2;
    const sectionHPad = 16 * 2;
    const track = Math.max(220, windowWidth - scrollHPad - sectionHPad);
    const gap = 10;
    const chipW = Math.max(72, Math.floor((track - 3 * gap) / 3.5));
    const radius = 10;
    return { chipW, gap, radius };
  }, [windowWidth]);

  // Note: early-return moved BELOW the next `useMemo` because React requires
  // a stable number of hook calls per render. Returning before a useMemo
  // changed the hook count when the cart emptied → "fewer hooks than expected".
  const cartIsEmpty = !merchantId || items.length === 0;

  const showBillSkeleton = toPayAmount == null && !billNeedsRetry;

  const showDistanceBanner =
    isDeliveryOutOfRange ||
    (currentVsSelectedDistanceKm != null && currentVsSelectedDistanceKm > 1.5);

  const checkoutPageBg = isDiscoveryDark ? DiscoveryColors.bg : "#F2F2F2";
  const checkoutHeaderBg = isDiscoveryDark ? DiscoveryColors.bg : CHECKOUT_HEADER_BG;
  const checkoutText = isDiscoveryDark ? DiscoveryColors.text : "#1A1A1A";
  const checkoutMuted = isDiscoveryDark ? DiscoveryColors.textMuted : "#4B5563";
  const dCard = isDiscoveryDark ? styles.darkCard : null;
  const dText = isDiscoveryDark ? styles.darkText : null;
  const dMuted = isDiscoveryDark ? styles.darkMuted : null;
  const dIcon = isDiscoveryDark ? DiscoveryColors.textDim : GatiMitraColors.textSecondary;

  if (cartIsEmpty && !suppressEmptyCartUiRef.current) {
    return (
      <MerchantUiThemeProvider dark={isDiscoveryDark}>
      <View style={[styles.center, { paddingBottom: insets.bottom, backgroundColor: checkoutPageBg }]}>
        <CheckoutText style={[styles.emptyText, isDiscoveryDark && { color: DiscoveryColors.textMuted }]}>
          Cart is empty
        </CheckoutText>
        <TouchableOpacity onPress={handleCheckoutBack} style={styles.ctaSecondary}>
          <CheckoutText style={styles.ctaSecondaryText}>Back to cart</CheckoutText>
        </TouchableOpacity>
      </View>
      </MerchantUiThemeProvider>
    );
  }

  return (
    <MerchantUiThemeProvider dark={isDiscoveryDark}>
    <View style={[styles.container, { backgroundColor: checkoutPageBg }]}>
      {/* GatiMitra-style header: back · merchant name (top, small) + eta + address (with chevron) · share icon */}
      <View
        style={[
          styles.header,
          {
            paddingTop: checkoutHeaderTopPadding,
            backgroundColor: checkoutHeaderBg,
            borderBottomWidth: isDiscoveryDark ? 0 : StyleSheet.hairlineWidth,
            borderBottomColor: isDiscoveryDark ? "transparent" : "#E8E8E8",
            ...(isDiscoveryDark
              ? {
                  shadowColor: "transparent",
                  shadowOpacity: 0,
                  shadowRadius: 0,
                  elevation: 0,
                }
              : null),
          },
        ]}
      >
        <View style={styles.headerRow}>
          {isCheckoutSheet ? (
            <View style={styles.headerBack} />
          ) : (
            <TouchableOpacity onPress={handleCheckoutBack} style={styles.headerBack} hitSlop={12}>
              <Ionicons name="chevron-back" size={22} color={checkoutText} />
            </TouchableOpacity>
          )}
          <View style={styles.headerCenter}>
            <CheckoutText
              style={[
                styles.headerStoreName,
                { color: isDiscoveryDark ? DiscoveryColors.text : "#4B5563" },
              ]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.15}
            >
              {merchantName ?? storeFullAddress}
            </CheckoutText>
            <TouchableOpacity
              style={styles.headerAddressHit}
              onPress={deliveryType === "self_pickup" ? undefined : openCheckoutAddressSheet}
              activeOpacity={deliveryType === "self_pickup" ? 1 : 0.7}
              hitSlop={6}
              disabled={deliveryType === "self_pickup"}
            >
              <View style={styles.headerAddressRow}>
              <CheckoutText
                style={[styles.headerEtaText, isDiscoveryDark && { color: DiscoveryColors.text }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
              >
                <CheckoutText style={[styles.headerEtaStrong, isDiscoveryDark && { color: DiscoveryColors.teal }]}>
                  {deliveryEta}
                </CheckoutText>
                {deliveryType === "self_pickup" ? (
                  <>
                    <CheckoutText style={[styles.headerEtaSecondary, isDiscoveryDark && { color: DiscoveryColors.text }]}>
                      {takeawayDistanceLabel ? ` · Pickup · ${takeawayDistanceLabel}` : " · Pickup"}
                    </CheckoutText>
                    <CheckoutText style={[styles.headerAddressSep, isDiscoveryDark && { color: DiscoveryColors.textDim }]}>
                      {"  |  "}
                    </CheckoutText>
                    <CheckoutText
                      style={[
                        styles.headerFullAddressInline,
                        isDiscoveryDark && { color: DiscoveryColors.textMuted },
                      ]}
                      numberOfLines={1}
                    >
                      {(storeFullAddress ?? "").trim() || "Restaurant pickup"}
                    </CheckoutText>
                  </>
                ) : hasDeliveryAddress ? (
                  <>
                    <CheckoutText style={[styles.headerEtaSecondary, isDiscoveryDark && { color: DiscoveryColors.text }]}>
                      {" "}to {selectedAddress?.label?.toLowerCase() ?? "address"}
                    </CheckoutText>
                    <CheckoutText style={[styles.headerAddressSep, isDiscoveryDark && { color: DiscoveryColors.textDim }]}>
                      {"  |  "}
                    </CheckoutText>
                    <CheckoutText
                      style={[
                        styles.headerFullAddressInline,
                        isDiscoveryDark && { color: DiscoveryColors.textMuted },
                      ]}
                      numberOfLines={1}
                    >
                      {selectedAddress?.fullAddress ?? "Tap to choose address"}
                    </CheckoutText>
                  </>
                ) : (
                  <CheckoutText style={[styles.headerEtaSecondary, isDiscoveryDark && { color: DiscoveryColors.text }]}>
                    {" "}· Select delivery address
                  </CheckoutText>
                )}
              </CheckoutText>
              {deliveryType === "self_pickup" ? null : (
              <Ionicons
                name="chevron-down"
                size={14}
                color={isDiscoveryDark ? DiscoveryColors.text : "#888888"}
                style={styles.headerChevron}
              />
              )}
              </View>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            onPress={() => void handleShareCheckout()}
            style={styles.headerShareIconBtn}
            hitSlop={10}
            accessibilityLabel="Share restaurant"
          >
            <Ionicons name="share-social-outline" size={20} color={checkoutText} />
          </TouchableOpacity>
        </View>
      </View>

      {/* One-line distance banner — GatiMitra style ("Selected address is N km away from your location") */}
      {showDistanceBanner && (
        <Animated.View
          entering={FadeIn.duration(ANIM_DURATION)}
          style={[
            styles.distanceBannerOuter,
            { backgroundColor: checkoutPageBg },
            isDiscoveryDark && styles.darkDistanceBannerOuter,
          ]}
        >
          <View style={styles.distanceBannerNotch} />
          <View style={[styles.distanceBannerCompact, isDiscoveryDark && styles.darkDistanceBannerInner]}>
            <CheckoutText
              style={[
                styles.distanceBannerCompactText,
                isDiscoveryDark && styles.darkDistanceBannerText,
              ]}
              numberOfLines={2}
            >
              {isDeliveryOutOfRange
                ? "This address is outside the restaurant delivery zone. Choose another address to place your order."
                : `Selected address is ${(currentVsSelectedDistanceKm)?.toFixed(
                    (currentVsSelectedDistanceKm ?? 0) >= 10 ? 0 : 1
                  )} km away from your location`}
            </CheckoutText>
          </View>
        </Animated.View>
      )}

      {displayCheckoutSavings > 0.005 ? (
        <View style={[styles.checkoutSavingsTag, isDiscoveryDark && styles.darkSavingsTag]}>
          <CheckoutText style={[styles.checkoutSavingsTagText, isDiscoveryDark && styles.darkSavingsTagText]} bold>
            {`🥳 You saved ₹${formatCheckoutSavingsRupees(displayCheckoutSavings)} on this order`}
          </CheckoutText>
        </View>
      ) : null}

      <ScrollView
        ref={scrollRef}
        style={[styles.scroll, { backgroundColor: checkoutPageBg }]}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: showDistanceBanner ? 16 : 12,
            paddingBottom: checkoutScrollBottomInset,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Order summary card — diet icon + lines + mint stepper, utility pills */}
        <Animated.View entering={FadeInDown.duration(ANIM_DURATION)} style={styles.section}>
          <View style={[styles.checkoutFullBleedSection, dCard]}>
            <View style={styles.orderItemsPreview}>
              {itemsWithImage.map((item) => (
                <CheckoutCartLineRow
                  key={item.lineId}
                  item={item}
                  itemOfferById={itemOfferById}
                  serverLineEligibilityById={serverLineEligibilityById}
                  foodType={
                    findMenuItemByCartBaseId(merchant?.menu, cartItemBaseId(item.menuItemId))?.foodType
                  }
                  onEdit={handleEditCartItem}
                  onIncrement={handleIncrementCartLine}
                  onDecrement={handleDecrementCartLine}
                />
              ))}
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.checkoutActionRowScroll}
              contentContainerStyle={styles.checkoutActionRowContent}
            >
              <TouchableOpacity
                onPress={() => router.push({ pathname: "/home/merchant/[id]", params: { id: merchantId } })}
                style={[styles.checkoutActionPillHit, isDiscoveryDark && styles.darkPill]}
                activeOpacity={0.8}
              >
                <View style={styles.checkoutActionPill}>
                <CheckoutText bold numeric style={styles.checkoutActionPillPlus}>+</CheckoutText>
                <CheckoutText bold style={styles.checkoutActionPillTextMint}>Add more items</CheckoutText>
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.checkoutActionPillHit,
                  isDiscoveryDark && styles.darkPill,
                  restaurantNote.trim().length > 0 && styles.checkoutActionPillActive,
                ]}
                onPress={() => setRestaurantNoteModalVisible(true)}
                activeOpacity={0.8}
              >
                <View style={styles.checkoutActionPill}>
                <Ionicons name="document-text-outline" size={14} color={isDiscoveryDark ? DiscoveryColors.textMuted : CX.textSecondary} />
                <CheckoutText bold style={[styles.checkoutActionPillText, dMuted]} numberOfLines={1}>
                  Add a note for the restaurant
                </CheckoutText>
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.checkoutActionPillHit,
                  isDiscoveryDark && styles.darkPill,
                  skipCutlery && styles.checkoutActionPillActive,
                ]}
                onPress={() => setSkipCutlery((v) => !v)}
                activeOpacity={0.8}
              >
                <View style={styles.checkoutActionPill}>
                <Ionicons name="restaurant-outline" size={14} color={isDiscoveryDark ? DiscoveryColors.textMuted : CX.textSecondary} />
                <CheckoutText bold style={[styles.checkoutActionPillText, dMuted]} numberOfLines={1}>
                  {"Don't send cutlery"}
                </CheckoutText>
                </View>
              </TouchableOpacity>
            </ScrollView>
            {restaurantNote.trim().length > 0 ? (
              <RestaurantNoteMarquee
                note={`Note for restaurant: ${restaurantNote.trim()}`}
              />
            ) : null}
          </View>
        </Animated.View>

        {/* Complete your meal with — above coupons/subscription; ~3.5 cards visible; names wrap */}
        {mealUpsellPool.length > 0 ? (
          <Animated.View entering={FadeInDown.duration(ANIM_DURATION).delay(40)} style={styles.section}>
            <View style={[styles.checkoutFullBleedSection, dCard]}>
              <View style={styles.upsellSectionHeader}>
                <View style={[styles.upsellSectionIcon, isDiscoveryDark && styles.darkUpsellIcon]}>
                  <Ionicons name="grid-outline" size={14} color={isDiscoveryDark ? DiscoveryColors.textDim : "#9CA3AF"} />
                  <View style={styles.upsellSectionIconPlus}>
                    <Ionicons name="add" size={8} color={isDiscoveryDark ? DiscoveryColors.textDim : "#9CA3AF"} />
                  </View>
                </View>
                <CheckoutText style={[styles.upsellSectionTitle, dText]}>Complete your meal with</CheckoutText>
              </View>
              <MealUpsellTabTrack
                tabs={mealUpsellTabs}
                activeId={activeMealUpsellTabId}
                onChange={setMealUpsellTab}
                isDark={isDiscoveryDark}
              />
              <View style={styles.upsellScrollWrap}>
                {completeYourMealItems.length === 0 ? (
                  <View style={[styles.upsellEmpty, { height: upsellChipLayout.chipW + 44 }]}>
                    <CheckoutText style={[styles.upsellEmptyText, dMuted]}>Nothing to add here</CheckoutText>
                  </View>
                ) : (
                <ScrollView
                  key={activeMealUpsellTabId}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={[
                    styles.upsellScrollContent,
                    { gap: upsellChipLayout.gap, paddingRight: 16 },
                  ]}
                  style={[
                    styles.upsellScrollInner,
                    // Explicit height — never flex-grow into sheet leftover (whitespace gap).
                    { height: upsellChipLayout.chipW + 44 },
                  ]}
                >
                  {completeYourMealItems.map((m) => {
                    const { chipW, radius } = upsellChipLayout;
                    const diet = resolveItemDiet({ foodType: m.foodType, isVeg: m.isVeg });
                    return (
                      <Pressable
                        key={m.id}
                        onPress={() => handleUpsellItemPress(m)}
                        style={({ pressed }) => [
                          styles.upsellCard,
                          { width: chipW },
                          pressed && styles.upsellCardPressed,
                        ]}
                      >
                        <View
                          style={[
                            styles.upsellImageWrap,
                            { width: chipW, height: chipW, borderRadius: radius },
                          ]}
                        >
                          {m.imageUrl ? (
                            <Image
                              source={{ uri: displayImageUri(m.imageUrl, IMAGE_SLOT_PT.menuItem) }}
                              style={[styles.upsellImage, { borderRadius: radius }]}
                              contentFit="cover"
                              cachePolicy="memory-disk"
                            />
                          ) : (
                            <View
                              style={[
                                styles.upsellImagePlaceholder,
                                diet === "nonveg" && styles.nonVegBg,
                                { borderRadius: radius },
                              ]}
                            >
                              <Ionicons name="restaurant" size={20} color={GatiMitraColors.textSecondary} />
                            </View>
                          )}
                          <View
                            style={[
                              styles.upsellVegBadge,
                              diet === "nonveg" && styles.upsellNonVegBadge,
                              diet === "egg" && styles.upsellEggBadge,
                            ]}
                          >
                            {diet === "veg" ? (
                              <View style={styles.upsellVegDot} />
                            ) : diet === "egg" ? (
                              <View style={styles.upsellEggDot} />
                            ) : (
                              <View style={styles.upsellNonVegDot} />
                            )}
                          </View>
                          <View style={styles.upsellAddBtnOnImage} pointerEvents="none">
                            <Ionicons name="add" size={16} color="#FFFFFF" />
                          </View>
                        </View>
                        <CheckoutText style={[styles.upsellName, { width: chipW }, dText]} numberOfLines={2}>
                          {m.name}
                        </CheckoutText>
                      </Pressable>
                    );
                  })}
                </ScrollView>
                )}
              </View>
            </View>
          </Animated.View>
        ) : null}

        {/* Recently removed — after items/upsell, before coupons/payment */}
        {recentlyRemovedCount > 0 ? (
          <Animated.View entering={FadeInDown.duration(ANIM_DURATION).delay(45)} style={styles.section}>
            <View style={[styles.checkoutFullBleedSection, dCard, { paddingHorizontal: 0, paddingVertical: 0 }]}>
              <RecentlyRemovedSection
                merchantId={merchantId}
                menu={merchant?.menu}
                isDark={isDiscoveryDark}
              />
            </View>
          </Animated.View>
        ) : null}

        {/* Offers — blue banner, GMitra plus, applied savings, coupons */}
        {showMembershipUpsell || showCheckoutCouponRow ? (
        <Animated.View entering={FadeInDown.duration(ANIM_DURATION).delay(50)} style={styles.section}>
          <View style={[styles.offersCard, dCard]}>
            <LinearGradient
              colors={
                isDiscoveryDark
                  ? ["#134E4A", "#1A2E2C", "#1E1E1E"]
                  : ["#C8DCF2", "#EAF4FC", "#F5FAFF"]
              }
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
              style={styles.offersCardBanner}
            >
              <CheckoutText style={[styles.offersCardBannerTitle, isDiscoveryDark && styles.darkOffersBannerTitle]}>
                Save extra by applying coupons on every order
              </CheckoutText>
              <View style={styles.offersCardBannerIconGlow}>
                <View style={[styles.offersCardBannerIconOuter, isDiscoveryDark && styles.darkOffersIconOuter]}>
                  <View style={[styles.offersCardBannerIconBox, isDiscoveryDark && styles.darkOffersIconBox]}>
                    <CheckoutText
                      style={[
                        styles.offersCardBannerPct,
                        isDiscoveryDark && styles.darkOffersPct,
                      ]}
                    >
                      %
                    </CheckoutText>
                  </View>
                </View>
              </View>
            </LinearGradient>

            <View style={[styles.offersDottedSep, isDiscoveryDark && styles.darkDash]} />

            {showMembershipUpsell ? (
              <>
                <View style={styles.offersBodyRow}>
                  <MaterialCommunityIcons
                    name="crown-outline"
                    size={20}
                    color={subscriptionAccentColor}
                    style={styles.offersSubIcon}
                  />
                    <View style={styles.offersBodyTextCol}>
                      <CheckoutText style={[styles.offersSubLineBold, dText, styles.offersMemberTitleFlex]}>
                        {gmitraPlusPromoCopy.offersTitle}
                      </CheckoutText>
                      <CheckoutText style={[styles.offersSubLineMuted, dMuted]} numberOfLines={2}>
                        {gmitraPlusPromoCopy.offersSub}
                      </CheckoutText>
                    <TouchableOpacity
                      activeOpacity={0.7}
                      hitSlop={8}
                      onPress={() => setGmitraPlusSheetVisible(true)}
                    >
                      <CheckoutText style={[styles.offersLearnMore, { color: subscriptionAccentColor }]}>
                        Learn more {'>'}
                      </CheckoutText>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.offersApplyCol}>
                    {checkoutPlan?.isFeatured ? (
                      <View
                        style={[
                          styles.offersFeaturedBadge,
                          {
                            backgroundColor: subscriptionAttachTheme.softBg,
                            borderColor: subscriptionAttachTheme.border,
                          },
                        ]}
                      >
                        <CheckoutText style={[styles.offersFeaturedBadgeText, { color: subscriptionAccentColor }]}>
                          Featured plan
                        </CheckoutText>
                      </View>
                    ) : null}
                    <TouchableOpacity
                      style={[
                        styles.offersApplyOutline,
                        { borderColor: subscriptionAccentColor },
                        isDiscoveryDark && styles.darkApplyOutline,
                        subscriptionOptIn && {
                          backgroundColor: subscriptionAccentColor,
                          borderColor: subscriptionAccentColor,
                        },
                      ]}
                      onPress={() => setSubscriptionOptIn(!subscriptionOptIn)}
                      activeOpacity={0.85}
                    >
                      <CheckoutText
                        style={[
                          styles.offersApplyOutlineText,
                          { color: subscriptionAccentColor },
                          subscriptionOptIn && styles.offersApplyFilledText,
                        ]}
                      >
                        {subscriptionOptIn ? "ADDED" : hasValidMembershipSaveAmount ? "JOIN" : "ADD"}
                      </CheckoutText>
                    </TouchableOpacity>
                  </View>
                </View>
              </>
            ) : null}

            {showCheckoutCouponRow ? (
            <>
            {showMembershipUpsell ? (
              <View style={[styles.offersDottedSep, isDiscoveryDark && styles.darkDash]} />
            ) : null}
            <View style={styles.offersAppliedRow}>
              {checkoutSavingsTotal > 0.005 ||
              (hasEligibleCheckoutOfferBase &&
                (hasAppliedCheckoutPromo ||
                  hasMissedOfferUnlocked ||
                  membershipFreeDeliveryOnBill ||
                  flashSaleSavingsTotal > 0.005)) ? (
                <View style={styles.offersGreenTick}>
                  <Ionicons name="checkmark" size={14} color="#fff" />
                </View>
              ) : (
                <View style={styles.offersCouponIconCircle}>
                  <CheckoutText style={styles.offersCouponIconPct}>%</CheckoutText>
                </View>
              )}
              <View style={styles.offersBodyTextCol}>
                <CheckoutText style={[styles.offersAppliedHeadline, dText]} numberOfLines={2}>
                  {displayOffersAppliedHeadline}
                </CheckoutText>
                {offersAppliedSubline ? (
                  <CheckoutText
                    style={[
                      styles.offersSubLineMuted,
                      !hasEligibleCheckoutOfferBase ? styles.offersSubLineIneligible : dMuted,
                    ]}
                    numberOfLines={2}
                  >
                    {offersAppliedSubline}
                  </CheckoutText>
                ) : null}
                <Pressable
                  onPress={() => setCouponSheetVisible(true)}
                  hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel="View all coupons"
                >
                  <CheckoutText style={styles.offersLearnMore}>View all coupons ›</CheckoutText>
                </Pressable>
              </View>
              {hasEligibleCheckoutOfferBase && hasMissedOfferUnlocked ? (
                <TouchableOpacity onPress={handleRemoveMissedOfferWallet} hitSlop={8} activeOpacity={0.7}>
                  <CheckoutText style={styles.offersRemoveRed}>Remove</CheckoutText>
                </TouchableOpacity>
              ) : hasEligibleCheckoutOfferBase && hasAppliedCheckoutPromo ? (
                <TouchableOpacity onPress={removeAllCheckoutOffers} hitSlop={8} activeOpacity={0.7}>
                  <CheckoutText style={styles.offersRemoveRed}>Remove</CheckoutText>
                </TouchableOpacity>
              ) : !membershipFreeDeliveryOnBill ? (
                <TouchableOpacity
                  style={[
                    styles.offersApplyOutline,
                    isDiscoveryDark && styles.darkApplyOutline,
                    !hasEligibleApplyableOffer && styles.offersApplyOutlineDisabled,
                  ]}
                  onPress={() => {
                    if (hasEligibleApplyableOffer && featuredCoupon) {
                      setCouponCodeInput(featuredCoupon.code);
                    }
                    setCouponSheetVisible(true);
                  }}
                  activeOpacity={0.85}
                >
                  <CheckoutText
                    style={[
                      styles.offersApplyOutlineText,
                      !hasEligibleApplyableOffer && styles.offersApplyOutlineTextDisabled,
                    ]}
                  >
                    APPLY
                  </CheckoutText>
                </TouchableOpacity>
              ) : null}
            </View>
            </>
            ) : null}
          </View>
        </Animated.View>
        ) : null}



        {displayMissedOfferWalletComp && hasEligibleCheckoutOfferBase ? (
          <Animated.View entering={FadeInDown.duration(ANIM_DURATION).delay(50)} style={styles.section}>
            <CheckoutMissedOfferWalletCard
              offer={displayMissedOfferWalletComp}
              pending={missedOfferWalletPending}
              onPressAdd={openMissedOfferUnlockSheet}
              onPressRemove={handleRemoveMissedOfferWallet}
            />
          </Animated.View>
        ) : null}

        {/* Delivery + bill — GatiMitra-style single card: savings banner, dashed rules, ETA, address, bill, GMitra bubble */}
        <Animated.View entering={FadeInDown.duration(ANIM_DURATION).delay(60)} style={styles.section}>
          <View style={[styles.gmCheckoutCard, dCard]}>
            <View style={styles.gmCardPad}>
              <View style={styles.deliveryEtaRow}>
                <Ionicons name="flash" size={18} color={isDiscoveryDark ? DiscoveryColors.teal : GatiMitraColors.emerald} style={styles.gmEtaFlashIcon} />
                <View style={styles.gmEtaTextCol}>
                  <CheckoutText style={[styles.gmEtaLine, dText]}>
                    {deliveryType === "self_pickup" ? "Pickup in " : "Delivery in "}
                    <CheckoutText style={[styles.gmEtaBold, isDiscoveryDark && styles.darkTealText]}>{deliveryEta}</CheckoutText>
                  </CheckoutText>
                  {deliveryEtaImpactLabel ? (
                    <CheckoutText style={styles.weatherEtaImpact}>{deliveryEtaImpactLabel}</CheckoutText>
                  ) : null}
                  <CheckoutText style={[styles.gmScheduleLine, dMuted, isDiscoveryDark && styles.darkScheduleLine]} onPress={() => setScheduleSheetVisible(true)}>
                    Want this later? Schedule it
                  </CheckoutText>
                </View>
              </View>
            </View>

            <View style={[styles.gmCardDash, isDiscoveryDark && styles.darkDash]} />

            {deliveryType === "self_pickup" ? (
              <View style={styles.gmCardPad}>
                <View style={styles.gmMetaRow}>
                  <Ionicons
                    name="storefront-outline"
                    size={20}
                    color={dIcon}
                    style={styles.gmAddrIcon}
                  />
                  <View style={styles.gmMetaTextCol}>
                    <CheckoutText style={[styles.deliveryAddrLabel, dText]} numberOfLines={2}>
                      <CheckoutText style={[styles.deliveryAddrPre, dText]}>Pickup from </CheckoutText>
                      <CheckoutText style={[styles.deliveryAddrName, dText]}>
                        {merchantName ?? "the restaurant"}
                      </CheckoutText>
                    </CheckoutText>
                    <CheckoutText style={[styles.deliveryAddrSub, dMuted]} numberOfLines={3}>
                      {(storeFullAddress ?? "").trim() || "Restaurant pickup counter"}
                    </CheckoutText>
                    <CheckoutText style={[styles.deliveryAddrSub, dMuted]} numberOfLines={2}>
                      {takeawayDistanceLabel
                        ? `${takeawayDistanceLabel} from your current location`
                        : "Collect your order at the restaurant"}
                    </CheckoutText>
                  </View>
                </View>
              </View>
            ) : hasDeliveryAddress ? (
              <>
            <TouchableOpacity
              style={styles.gmCardPad}
              onPress={openCheckoutAddressSheet}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel="Change delivery address"
            >
              <View style={styles.gmMetaRow}>
              <Ionicons
                name="location-outline"
                size={20}
                color={dIcon}
                style={styles.gmAddrIcon}
              />
              <View style={styles.gmMetaTextCol}>
                <View style={styles.deliveryAddrTitleRow}>
                  <View style={styles.deliveryAddrTitleTextWrap}>
                    <CheckoutText style={[styles.deliveryAddrLabel, dText]} numberOfLines={2}>
                      <CheckoutText style={[styles.deliveryAddrPre, dText]}>Delivery at </CheckoutText>
                      <CheckoutText style={[styles.deliveryAddrName, dText]}>
                        {selectedAddress?.label ?? "—"}
                      </CheckoutText>
                    </CheckoutText>
                  </View>
                </View>
                <DeliveryAddressText
                  variant="checkout"
                  address={selectedAddress?.fullAddress}
                  emptyLabel="Tap to choose delivery address"
                  style={[styles.deliveryAddrSub, dMuted]}
                />
                {leaveAtDoor ? (
                  <View style={[styles.leaveAtDoorChip, styles.leaveAtDoorChipBelowAddr]}>
                    <Ionicons name="checkmark-circle" size={14} color={GatiMitraColors.emerald} />
                    <CheckoutText style={styles.leaveAtDoorChipText}>Leave at door</CheckoutText>
                  </View>
                ) : null}
              </View>
              <View style={[styles.gmMetaChevron, styles.gmMetaChevronTop]}>
                <Ionicons
                  name="chevron-forward"
                  size={CHECKOUT_META_CHEVRON_SIZE}
                  color={dIcon}
                />
              </View>
              </View>
            </TouchableOpacity>

            <View style={[styles.gmCardDash, isDiscoveryDark && styles.darkDash]} />

            <TouchableOpacity
              style={styles.gmCardPad}
              onPress={() => setInstructionSheetVisible(true)}
              activeOpacity={0.75}
            >
              <View style={styles.instructionPartnerRow}>
              <Ionicons name="chatbox-ellipses-outline" size={20} color={dIcon} />
              <View style={styles.instructionPartnerTextCol}>
                <CheckoutText style={[styles.instructionPartnerTitle, dText]}>Add instructions for delivery partner</CheckoutText>
                {partnerInstructionSummary ? (
                  <CheckoutText style={[styles.instructionPartnerSummary, dMuted]} numberOfLines={2}>
                    {partnerInstructionSummary}
                  </CheckoutText>
                ) : null}
              </View>
              <View style={styles.gmMetaChevron}>
                <Ionicons
                  name="chevron-forward"
                  size={CHECKOUT_META_CHEVRON_SIZE}
                  color={dIcon}
                />
              </View>
              </View>
            </TouchableOpacity>

            <View style={[styles.gmCardDash, isDiscoveryDark && styles.darkDash]} />
            <TouchableOpacity
              style={styles.gmCardPad}
              onPress={openReceiverSheet}
              activeOpacity={0.75}
              accessibilityLabel="Edit name and phone number"
              accessibilityHint="Shows your contact for this order. Tap to change."
            >
              <View style={styles.checkoutReceiverRow}>
              <Ionicons name="call-outline" size={20} color={dIcon} />
              <View style={styles.checkoutReceiverTextCol}>
                <CheckoutText style={[styles.checkoutReceiverText, dText]} numberOfLines={1}>
                  {checkoutReceiverSummary}
                </CheckoutText>
                {!hasCheckoutReceiverDetails ? (
                  <CheckoutText style={styles.checkoutReceiverHint} numberOfLines={1}>
                    Required before placing order
                  </CheckoutText>
                ) : null}
              </View>
              <View style={styles.gmMetaChevron}>
                <Ionicons
                  name="chevron-forward"
                  size={CHECKOUT_META_CHEVRON_SIZE}
                  color={dIcon}
                />
              </View>
              </View>
            </TouchableOpacity>

            <View style={[styles.gmCardDash, isDiscoveryDark && styles.darkDash]} />
              </>
            ) : null}

            <TouchableOpacity
              style={[styles.gmBillHeaderHit, showGmitraPlusAttachRow && styles.gmBillHeaderWithAttach]}
              onPress={() => setBillSummarySheetVisible(true)}
              activeOpacity={0.8}
            >
              <View style={styles.gmBillHeader}>
              <Ionicons name="receipt-outline" size={22} color={dIcon} />
              <View style={styles.gmBillHeaderContent}>
                <View style={styles.gmBillTopRow}>
                  <View style={styles.gmBillTitleCol}>
                    <CheckoutText style={[styles.gmBillTitle, dText]}>Total Bill</CheckoutText>
                    {fullyPaidByGatiCash ? (
                      <CheckoutText style={styles.gmBillGatiCashHint}>100% GatiCash used</CheckoutText>
                    ) : null}
                  </View>
                  {!showBillSkeleton ? (
                    <>
                      <View style={styles.gmBillPriceCluster}>
                        {gmStrikethroughTotal != null ? (
                          <AnimatedRupeeAmount
                            value={gmStrikethroughTotal}
                            ready={billingReady}
                            style={styles.gmBillStrike}
                          />
                        ) : null}
                        <AnimatedRupeeAmount
                          value={toPayAmount}
                          ready={billingReady}
                          style={[styles.gmBillFinal, dText]}
                        />
                        {displayCheckoutSavings > 0.005 ? (
                          <View style={[styles.gmSavedPill, isDiscoveryDark && styles.darkSavedPill]}>
                            <CheckoutText style={[styles.gmSavedPillText, isDiscoveryDark && styles.darkSavedPillText]}>
                              You saved ₹{formatCheckoutSavingsRupees(displayCheckoutSavings)}
                            </CheckoutText>
                          </View>
                        ) : null}
                      </View>
                      <View style={styles.gmMetaChevron}>
                        <Ionicons
                          name="chevron-forward"
                          size={CHECKOUT_META_CHEVRON_SIZE}
                          color={dIcon}
                        />
                      </View>
                    </>
                  ) : (
                    <GMSkeleton dark={isDiscoveryDark} style={{ width: 72, height: 18, borderRadius: 4 }} />
                  )}
                </View>
                <CheckoutText style={[styles.gmBillSub, dMuted]}>
                  {deliveryFeePending
                    ? "Incl. taxes · Select an address for the delivery fee"
                    : "Incl. taxes and charges"}
                </CheckoutText>
                {missedOfferWalletPending &&
                (missedOfferUnlockDiscount > 0.005 || missedOfferWalletPendingAmount > 0.005) ? (
                  <CheckoutText style={styles.gmBillPendingWallet}>
                    {missedOfferUnlockDiscount > 0.005
                      ? `− ₹${missedOfferUnlockDiscount.toFixed(2)} ${displayMissedOfferWalletComp?.offerTitle ?? "offer"} applied`
                      : ""}
                    {missedOfferUnlockDiscount > 0.005 && missedOfferWalletPendingAmount > 0.005
                      ? " · "
                      : ""}
                    {missedOfferWalletPendingAmount > 0.005
                      ? `+ ₹${missedOfferWalletPendingAmount.toFixed(2)} GatiCash wallet add`
                      : ""}
                  </CheckoutText>
                ) : null}
              </View>
              </View>
            </TouchableOpacity>

            {showBillSkeleton ? (
              <View style={[styles.billSkeletonWrap, styles.gmCardPadH]}>
                <GMSkeleton dark={isDiscoveryDark} style={styles.billSkeletonLine} />
                <GMSkeleton dark={isDiscoveryDark} style={styles.billSkeletonLastLine} />
              </View>
            ) : null}

            {billNeedsRetry ? (
              <View style={[styles.billErrorRow, styles.gmCardPadH]}>
                <Ionicons
                  name={
                    billingHardError || billStalled
                      ? "alert-circle-outline"
                      : billingQuery.isFetching || merchantMenuLoading
                        ? "time-outline"
                        : "information-circle-outline"
                  }
                  size={18}
                  color={
                    billingHardError || billStalled
                      ? isDiscoveryDark
                        ? "#FCA5A5"
                        : "#DC2626"
                      : isDiscoveryDark
                        ? "#93C5FD"
                        : "#2563EB"
                  }
                />
                <CheckoutText style={[styles.billErrorText, dMuted]} numberOfLines={2}>
                  {billStatusMessage ?? "We couldn't calculate your bill. Tap retry."}
                </CheckoutText>
                <TouchableOpacity
                  style={[styles.billErrorRetryBtn, isDiscoveryDark && styles.darkBillErrorRetryBtn]}
                  onPress={retryBillingCalculate}
                  // Keep RETRY tappable when stalled — forever-isFetching used to
                  // disable the only escape hatch and leave Place Order stuck.
                  disabled={billingQuery.isFetching && billingEnabled && !billStalled}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading your bill"
                >
                  {billingQuery.isFetching && billingEnabled && !billStalled ? (
                    <ActivityIndicator size="small" color={isDiscoveryDark ? "#FCA5A5" : "#DC2626"} />
                  ) : (
                    <CheckoutText style={[styles.billErrorRetryText, isDiscoveryDark && styles.darkBillErrorRetryText]}>
                      RETRY
                    </CheckoutText>
                  )}
                </TouchableOpacity>
              </View>
            ) : null}

            {showFreeDeliveryAddMoreRow && freeDeliveryAddMoreCopy ? (
              <View style={[styles.gmFreeDeliveryProgress, isDiscoveryDark && styles.darkGmFreeDeliveryProgress]}>
                <View style={styles.gmGoldPointerShell}>
                  <View style={[styles.gmGoldPointerBorder, { borderBottomColor: isDiscoveryDark ? "#3F3F46" : "#FBCFE8" }]} />
                  <View style={[styles.gmGoldPointerFill, { borderBottomColor: isDiscoveryDark ? "#2A1F24" : "#FDF2F8" }]} />
                </View>
                <Ionicons name="bicycle-outline" size={18} color={isDiscoveryDark ? "#F9A8D4" : "#DB2777"} />
                <CheckoutText
                  style={[styles.gmFreeDeliveryProgressText, isDiscoveryDark && styles.darkGmFreeDeliveryProgressText]}
                  numberOfLines={2}
                >
                  {freeDeliveryAddMoreCopy}
                </CheckoutText>
                <TouchableOpacity
                  style={[
                    styles.gmFreeDeliveryAddBtn,
                    isDiscoveryDark && styles.darkGmFreeDeliveryAddBtn,
                    !freeDeliveryUnlockComp && styles.gmFreeDeliveryAddBtnDisabled,
                  ]}
                  onPress={openFreeDeliveryUnlockSheet}
                  disabled={!freeDeliveryUnlockComp}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Add to unlock free delivery"
                >
                  <CheckoutText
                    style={[
                      styles.gmFreeDeliveryAddBtnText,
                      isDiscoveryDark && styles.darkGmFreeDeliveryAddBtnText,
                    ]}
                  >
                    ADD
                  </CheckoutText>
                </TouchableOpacity>
              </View>
            ) : showGmitraPlusAttachRow ? (
              <View style={[styles.gmGoldAttach, { backgroundColor: subscriptionAttachTheme.softBg }]}>
                <View style={styles.gmGoldPointerShell}>
                  <View style={[styles.gmGoldPointerBorder, { borderBottomColor: subscriptionAttachTheme.border }]} />
                  <View style={[styles.gmGoldPointerFill, { borderBottomColor: subscriptionAttachTheme.softBg }]} />
                </View>
                <View style={[styles.gmGoldCrownRing, { backgroundColor: subscriptionAttachTheme.accent }]}>
                  <MaterialCommunityIcons name="crown" size={16} color="#FFFFFF" />
                </View>
                <View style={styles.gmGoldTextCol}>
                  <CheckoutText style={[styles.gmGoldTitle, { color: subscriptionAttachTheme.accent }]}>
                    {gmitraPlusPromoCopy.attachTitle}
                  </CheckoutText>
                  <CheckoutText style={[styles.gmGoldSub, dMuted]} numberOfLines={2}>
                    {gmitraPlusPromoCopy.attachSub}
                  </CheckoutText>
                </View>
                <TouchableOpacity
                  style={[
                    styles.gmGoldAddBtn,
                    { borderColor: subscriptionAttachTheme.accent },
                    isDiscoveryDark && styles.darkApplyOutline,
                    subscriptionOptIn && { borderColor: subscriptionAttachTheme.accent, backgroundColor: subscriptionAttachTheme.accent },
                  ]}
                  onPress={() => setSubscriptionOptIn(!subscriptionOptIn)}
                  onLongPress={() => setGmitraPlusSheetVisible(true)}
                  activeOpacity={0.85}
                >
                  <CheckoutText
                    style={[
                      styles.gmGoldAddBtnText,
                      { color: subscriptionAttachTheme.accent },
                      subscriptionOptIn && styles.gmGoldAddBtnTextApplied,
                    ]}
                  >
                    {subscriptionOptIn ? "Added" : checkoutPlan?.ctaLabel ?? "Add Plus"}
                  </CheckoutText>
                </TouchableOpacity>
              </View>
            ) : null}
          </View>
        </Animated.View>

        {showCheckoutTip || showCheckoutDonation ? (
          <Animated.View entering={FadeInDown.duration(ANIM_DURATION).delay(100)} style={styles.sectionContrib}>
            <CheckoutGratitudeSections
              {...checkoutGratitudeProps}
              showTip={showCheckoutTip}
              showDonation={showCheckoutDonation}
            />
          </Animated.View>
        ) : null}

        {/* Cancellation policy — above footer */}
        <View style={styles.cancellationBlock}>
          <CheckoutText bold style={[styles.cancellationTitle, dMuted]}>CANCELLATION POLICY</CheckoutText>
          <CheckoutText bold style={[styles.cancellationText, dMuted]}>
            A 100% cancellation fee will be applied if you cancel the order after it is confirmed from your end.{" "}
            See our <LegalLink id="refund-cancellation-policy" style={isDiscoveryDark ? { color: DiscoveryColors.teal } : undefined} />.
          </CheckoutText>
        </View>

        {/* GatiMitra branding — end of content */}
        <BrandingFooter compact />
      </ScrollView>

      <CouponApplyCelebration
        visible={couponCelebrationVisible}
        couponCode={couponCelebrationCode}
        savedAmount={primaryCheckoutDiscount?.amount ?? couponDiscountAmount}
        onDismiss={() => setCouponCelebrationVisible(false)}
      />

      <MissedOfferWalletCelebration
        visible={missedOfferCelebration != null}
        offerTitle={missedOfferCelebration?.offerTitle ?? ""}
        offerSavingsInr={missedOfferCelebration?.offerSavingsInr ?? 0}
        walletAddInr={missedOfferCelebration?.amountInr ?? 0}
        onDismiss={() => setMissedOfferCelebration(null)}
      />

      <MissedOfferUnlockSheet
        visible={
          !paymentFlowUiOpen &&
          hasEligibleCheckoutOfferBase &&
          ((missedOfferSheetVisible && missedOfferWalletComp != null) ||
            (freeDeliveryUnlockSheetVisible && freeDeliveryUnlockComp != null))
        }
        offer={
          freeDeliveryUnlockSheetVisible && freeDeliveryUnlockComp
            ? freeDeliveryUnlockComp
            : missedOfferWalletComp
        }
        bottomInset={insets.bottom}
        pending={
          missedOfferWalletPending &&
          (freeDeliveryUnlockSheetVisible
            ? pendingMissedOfferWalletRef.current?.key === freeDeliveryUnlockComp?.key
            : true)
        }
        onClose={dismissMissedOfferUnlockSheet}
        onAddToWallet={handleSelectMissedOfferWallet}
        onRemoveFromWallet={handleRemoveMissedOfferWallet}
        onAddMoreItems={handleMissedOfferAddMoreItems}
      />

      <CouponAvailableBottomSheet
        visible={couponAvailablePrompt.visible}
        prompt={couponAvailablePrompt.prompt}
        bottomInset={insets.bottom}
        onClose={couponAvailablePrompt.dismiss}
        onApply={handleCouponAvailableApply}
      />

      <CheckoutOffersSheet
        visible={couponSheetVisible}
        onClose={() => setCouponSheetVisible(false)}
        bottomInset={insets.bottom}
        loading={false}
        error={checkoutOffersQuery.isError && !checkoutOffersQuery.data}
        data={checkoutOffersQuery.data}
        merchantId={merchantId}
        cartSubtotal={cartSubtotalForOffersResolved}
        checkoutOffersAllowed={hasEligibleCheckoutOfferBase}
        itemDealSavingsByOfferId={itemDealSavingsByOfferId}
        flashSaleSavingsByOfferId={flashSaleSavingsByOfferId}
        pendingMissedOfferKey={
          missedOfferWalletPending && displayMissedOfferWalletComp
            ? displayMissedOfferWalletComp.key
            : selectedMissedOfferKey
        }
        unlockedMissedOffer={
          missedOfferWalletPending && displayMissedOfferWalletComp
            ? {
                key: displayMissedOfferWalletComp.key,
                title: displayMissedOfferWalletComp.offerTitle,
                offerSavingsInr: displayMissedOfferWalletComp.offerSavingsInr,
                walletAddInr: displayMissedOfferWalletComp.amountInr,
              }
            : null
        }
        onUnlockWithGatiCash={handleUnlockMissedOfferFromSheet}
        onRemoveMissedOfferWallet={handleRemoveMissedOfferWallet}
        couponInput={couponCodeInput}
        onCouponInputChange={(t) => {
          setCouponCodeInput(t);
          setCouponApplyError(null);
        }}
        couponError={couponApplyError}
        appliedCouponCode={effectiveAppliedCouponCode}
        appliedPlatformOfferId={appliedPlatformOfferId}
        appliedMerchantOfferId={appliedMerchantOfferId}
        appliedDiscounts={appliedDiscountRows}
        subscriptionBenefits={subscriptionBenefitRows}
        onApplyCouponCode={(code, description) => {
          const trimmed = (code || couponCodeInput).trim();
          if (!trimmed) {
            setCouponApplyError("Enter a coupon code");
            return;
          }
          applyCouponCode(trimmed, description);
        }}
        onApplyPlatformOffer={applyPlatformOfferById}
        onApplyMerchantOffer={applyMerchantOfferById}
        onRemoveCoupon={removeAppliedCoupon}
        onRemovePlatformOffer={removeAppliedPlatformOffer}
        onRemoveMerchantOffer={removeAppliedMerchantOffer}
        onRemoveAllOffers={removeAllCheckoutOffers}
      />

      {/* Payment methods are selected inside Razorpay Standard Checkout. */}

      {/* Footer: Pay using + Place Order CTA. Delivery/takeaway sits on the GatiCash row. */}
      <View
        style={[
          styles.fixedBottom,
          {
            paddingBottom: footerBottomInset,
            backgroundColor: checkoutPageBg,
            borderTopColor: isDiscoveryDark ? DiscoveryColors.border : "#E5E7EB",
            ...(isDiscoveryDark ? { shadowOpacity: 0, elevation: 0 } : null),
          },
        ]}
      >
        <View
          style={[
            styles.gatiCashWalletBarWrap,
            isDiscoveryDark && { borderBottomColor: DiscoveryColors.border },
          ]}
        >
            {deliveryType === "delivery" && deliveryUnavailableAlert != null ? (
              <CheckoutRiderUnavailableBanner
                refreshing={riderAvailabilityRefreshing}
                onRefresh={() => {
                  void refreshRiderAvailability();
                }}
              />
            ) : null}
            <CheckoutGatiCashWalletBar
              balance={gatiCashAvailable}
              maxApplyAmount={gatiCashMaxApply}
              applyAmount={gatiCashApplyAmount}
              checked={useGatiCashWallet}
              onToggle={() => setUseGatiCashWallet((v) => !v)}
              loading={gatiCashBalanceQ.isLoading && authHydrated && !!authSession}
              trailing={
                <CheckoutDeliveryTypeToggle value={deliveryType} onChange={setDeliveryType} />
              }
            />
          </View>
        {needsDeliveryAddress ? (
          <Pressable
            onPress={openCheckoutAddressSheet}
            accessibilityRole="button"
            accessibilityLabel="Select address to continue ordering"
            style={({ pressed }) => [
              styles.ctaSolidPressable,
              styles.footerAddressCtaPressable,
              pressed && styles.ctaTouchPressed,
            ]}
          >
            <View style={[styles.ctaSolid, styles.footerAddressCta]} collapsable={false}>
              <CheckoutText style={styles.ctaSolidTitle} bold numberOfLines={1} maxFontSizeMultiplier={1.15}>
                Select Address to Continue Ordering
              </CheckoutText>
            </View>
          </Pressable>
        ) : (
          <View style={styles.footerRow}>
            <View style={styles.footerToggleCol}>
              <CheckoutPayUsingButton
                methodLabel={selectedPayInstrument?.label ?? null}
                onPress={() => {
                  // Explicit user action — the only path that opens Payment Options.
                  dismissPaymentStatusSheet();
                  setPayMethodsVisible(true);
                  if (
                    payMethodsCatalog.sections.length === 0 ||
                    payMethodsFailed ||
                    payMethodsLoading
                  ) {
                    void loadPayMethods();
                  }
                }}
                disabled={
                  needsDeliveryAddress ||
                  finalizeOrder.isPending ||
                  razorpayCreating ||
                  paymentReturnBusy
                }
              />
            </View>
            <View style={styles.footerCtaCol}>
            {isStoreClosed ? (
              <View style={[styles.ctaSolid, styles.ctaSolidMuted]} collapsable={false}>
                <CheckoutText style={styles.ctaSolidTitle} bold maxFontSizeMultiplier={1.15}>
                  Store closed
                </CheckoutText>
              </View>
            ) : items.length === 0 ? (
              <View style={[styles.ctaSolid, styles.ctaSolidMuted]} collapsable={false}>
                <CheckoutText style={styles.ctaSolidTitle} bold maxFontSizeMultiplier={1.15}>
                  Add items
                </CheckoutText>
              </View>
            ) : (
              <Pressable
                onPress={() => {
                  if (riderBlocksPlaceOrder) {
                    void refreshRiderAvailability();
                    return;
                  }
                  if (!canPlaceOrder) {
                    if (billNeedsRetry || (toPayAmount == null && !billingQuery.isFetching)) {
                      retryBillingCalculate();
                      return;
                    }
                    const reason =
                      deliveryType !== "self_pickup" && !hasDeliveryAddress
                      ? "Add a delivery address to place your order."
                      : deliveryType === "delivery" && isDeliveryOutOfRange
                        ? "This address is outside the restaurant delivery zone. Please choose another address."
                      : billingQuery.isLoading ||
                          billingQuery.isPlaceholderData ||
                          billingQuery.isFetching
                        ? "Updating your bill — try again in a moment."
                        : !serverBill
                          ? "Waiting for the bill to load."
                          : !billMatchesFulfillment
                            ? "Updating your bill for this address — try again in a moment."
                          : !hasValidPayment
                            ? "Select a payment method to continue."
                            : "Almost ready — try Place Order again in a moment.";
                    setAlmostThereModal({ title: "Almost there", message: reason });
                    return;
                  }
                  // Default instrument is already selected — do not auto-open Payment
                  // Options. Sheet opens only when the user taps PAY USING.
                  handlePlaceOrderPress();
                }}
                disabled={
                  riderBlocksPlaceOrder ||
                  (canPlaceOrder &&
                    (finalizeOrder.isPending ||
                      razorpayCreating ||
                      paymentReturnBusy))
                }
                accessibilityRole="button"
                accessibilityLabel={
                  riderBlocksPlaceOrder
                    ? "Place order unavailable — low rider availability"
                    : canPlaceOrder
                      ? "Place order"
                      : "Place order unavailable"
                }
                android_ripple={{
                  color: "rgba(255,255,255,0.35)",
                  foreground: true,
                  borderless: false,
                }}
                style={({ pressed }) => [
                  styles.ctaSolidPressable,
                  pressed && styles.ctaTouchPressed,
                ]}
              >
                {({ pressed }) => (
                <View
                  style={[
                    styles.ctaSolid,
                    riderBlocksPlaceOrder && styles.ctaSolidFaded,
                    !canPlaceOrder && !riderBlocksPlaceOrder && styles.ctaSolidWaiting,
                    pressed && styles.ctaSolidPressed,
                  ]}
                  collapsable={false}
                  pointerEvents="none"
                >
                  <View style={styles.ctaSolidLeft}>
                    <View style={styles.ctaSolidAmountRow}>
                      {showBillSkeleton ? (
                        <GMSkeleton
                          dark={false}
                          style={{ width: 52, height: 18, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.28)" }}
                        />
                      ) : (
                        <>
                      {gmStrikethroughTotal != null ? (
                        <AnimatedRupeeAmount
                          value={gmStrikethroughTotal}
                          ready={billingReady}
                          style={styles.ctaSolidStrike}
                          bold
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                        />
                      ) : null}
                      <AnimatedRupeeAmount
                        value={toPayAmount}
                        ready={billingReady}
                        style={styles.ctaSolidAmount}
                        bold
                        numberOfLines={1}
                        maxFontSizeMultiplier={1.15}
                      />
                        </>
                      )}
                    </View>
                    <View style={styles.ctaSolidTotalRow}>
                      <CheckoutText
                        style={styles.ctaSolidTotal}
                        bold
                        numberOfLines={1}
                        maxFontSizeMultiplier={1.15}
                      >
                        TOTAL
                      </CheckoutText>
                      {fullyPaidByGatiCash ? (
                        <CheckoutText
                          style={styles.ctaSolidGatiCashHint}
                          bold
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.15}
                        >
                          · 100% GatiCash
                        </CheckoutText>
                      ) : null}
                    </View>
                  </View>
                  <View style={styles.ctaSolidRight}>
                    {canPlaceOrder &&
                    !riderBlocksPlaceOrder &&
                    (finalizeOrder.isPending ||
                      razorpayCreating ||
                      paymentReturnBusy) ? (
                      <ActivityIndicator color="#FFFFFF" size="small" />
                    ) : (
                      <>
                        <View style={styles.ctaSolidRightRow}>
                          <CheckoutText
                            style={styles.ctaSolidTitle}
                            bold
                            numberOfLines={1}
                            maxFontSizeMultiplier={1.15}
                          >
                            Place Order
                          </CheckoutText>
                          {canPlaceOrder && !riderBlocksPlaceOrder ? (
                            <Ionicons name="chevron-forward" size={16} color="#FFFFFF" />
                          ) : null}
                        </View>
                        {!canPlaceOrder || riderBlocksPlaceOrder ? (
                          <CheckoutText style={styles.ctaSolidHint} bold numberOfLines={1} maxFontSizeMultiplier={1.15}>
                            {riderBlocksPlaceOrder
                              ? "Riders unavailable"
                              : deliveryType !== "self_pickup" && !hasDeliveryAddress
                              ? "Check address"
                              : deliveryType === "delivery" && isDeliveryOutOfRange
                                ? "Out of delivery zone"
                              : billNeedsRetry
                                ? "Tap to retry bill"
                                : toPayAmount == null
                                  ? "Loading bill…"
                                  : !billMatchesFulfillment
                                    ? "Updating bill…"
                                  : !hasValidPayment
                                    ? "Select payment"
                                    : "Tap to retry"}
                          </CheckoutText>
                        ) : null}
                      </>
                    )}
                  </View>
                </View>
                )}
              </Pressable>
            )}
            </View>
          </View>
        )}
        <LegalFooter
          prefix="By placing this order you agree to"
          docIds={["terms-of-service", "shipping-delivery-policy"]}
          style={styles.checkoutLegalFooter}
          compact
        />
      </View>

      {customizationSheetItem && merchantId && (
        <ItemCustomizationSheet
          visible={customizationSheetVisible}
          onClose={() => {
            setEditingCartItemId(null);
            setPendingCustomizationItem(null);
          }}
          storeId={merchantId}
          item={customizationSheetItem}
          merchantName={merchantName ?? ""}
          isStoreClosed={isStoreClosed}
          storeMenu={merchant?.menu}
          initialSelection={editingCartItemId ? editingCartSelection : null}
          itemOffer={
            itemOfferById.get(customizationSheetItem.id) ??
            (customizationSheetItem.menuItemId != null
              ? itemOfferById.get(String(customizationSheetItem.menuItemId))
              : undefined) ??
            itemOfferById.get(String(customizationSheetItem.id)) ??
            null
          }
          onAdd={(params) => {
            if (editingCartItemId) {
              replaceLine(
                editingCartItemId,
                {
                  menuItemId: params.menuItemId,
                  name: params.name,
                  price: params.price,
                  isVeg: params.isVeg,
                  basePrice: params.basePrice,
                  variantId: params.variantId,
                  variantName: params.variantName,
                  variantSizeValue: params.variantSizeValue,
                  variantSizeUnit: params.variantSizeUnit,
                  variantSizePreset: params.variantSizePreset,
                  addons: params.addons,
                  imageUrl: params.imageUrl ?? customizationSheetItem?.imageUrl ?? null,
                  specialInstructions: params.specialInstructions ?? null,
                },
                params.quantity
              );
            } else {
              useCartStore.getState().addItem(merchantId!, merchantName!, {
                menuItemId: params.menuItemId,
                name: params.name,
                price: params.price,
                isVeg: params.isVeg,
                basePrice: params.basePrice,
                variantId: params.variantId,
                variantName: params.variantName,
                variantSizeValue: params.variantSizeValue,
                variantSizeUnit: params.variantSizeUnit,
                variantSizePreset: params.variantSizePreset,
                addons: params.addons,
                imageUrl: params.imageUrl ?? customizationSheetItem?.imageUrl ?? null,
                specialInstructions: params.specialInstructions ?? null,
              }, params.quantity, checkoutCartBannerUrl);
            }
            setEditingCartItemId(null);
            setPendingCustomizationItem(null);
          }}
        />
      )}

      <Modal
        visible={restaurantNoteModalVisible}
        transparent
        animationType="slide"
        presentationStyle="overFullScreen"
        onRequestClose={() => setRestaurantNoteModalVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.noteSheetRoot}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={0}
        >
          <Pressable
            style={styles.noteSheetDim}
            onPress={() => setRestaurantNoteModalVisible(false)}
          />
          <View style={[styles.noteSheetCard, { paddingBottom: Math.max(insets.bottom, 16) + 8 }, isDiscoveryDark && styles.darkSheet]}>
            <View style={styles.noteSheetTitleRow}>
              <CheckoutText style={[styles.noteSheetTitle, dText]}>Add a note for the restaurant</CheckoutText>
              <TouchableOpacity
                onPress={() => setRestaurantNoteModalVisible(false)}
                hitSlop={12}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={26} color={isDiscoveryDark ? DiscoveryColors.text : "#111827"} />
              </TouchableOpacity>
            </View>
            <TextInput
              style={[styles.noteSheetInput, isDiscoveryDark && styles.darkInput]}
              value={restaurantNote}
              onChangeText={setRestaurantNote}
              placeholder="e.g. Note for the entire order"
              placeholderTextColor={isDiscoveryDark ? DiscoveryColors.textDim : "#9CA3AF"}
              multiline
              maxLength={280}
              textAlignVertical="top"
            />
            <CheckoutText style={[styles.noteSheetDisclaimer, dMuted]}>
              {`The restaurant will try its best to follow your requests. However, refunds or cancellations in this regard won't be possible.`}
            </CheckoutText>
            <View style={styles.noteSheetFooter}>
              <TouchableOpacity
                onPress={() => setRestaurantNote("")}
                style={styles.noteSheetClearBtn}
                hitSlop={8}
              >
                <CheckoutText style={styles.noteSheetClearText}>Clear</CheckoutText>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.noteSheetSaveBtn}
                onPress={() => setRestaurantNoteModalVisible(false)}
                activeOpacity={0.9}
              >
                <CheckoutText style={styles.noteSheetSaveBtnText}>Save</CheckoutText>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <StoreScheduleSheet
        visible={scheduleSheetVisible}
        onClose={() => setScheduleSheetVisible(false)}
      />

      <DeliveryPartnerInstructionSheet
        visible={instructionSheetVisible}
        onClose={() => setInstructionSheetVisible(false)}
        addressLine={
          selectedAddress
            ? `${selectedAddress.label ? `${selectedAddress.label} — ` : ""}${selectedAddress.fullAddress}`
            : currentLocationDisplay?.fullAddress ?? "Add a delivery address to continue"
        }
        initialInstructions={checkoutDeliveryInstructionSeed}
        onSave={saveDeliveryPartnerInstructions}
        dark={isDiscoveryDark}
      />

      <Modal
        visible={addressSheetVisible}
        transparent
        animationType="slide"
        presentationStyle="overFullScreen"
        onRequestClose={() => setAddressSheetVisible(false)}
      >
        <View style={styles.noteSheetRoot}>
          <Pressable style={styles.noteSheetDim} onPress={() => setAddressSheetVisible(false)} />
          <View
            style={[
              styles.noteSheetCard,
              styles.addressSelectSheetCard,
              isDiscoveryDark && styles.darkSheet,
              {
                paddingBottom: Math.max(insets.bottom, 4),
              },
            ]}
          >
            <View style={styles.addressSelectCloseWrap}>
              <Pressable
                style={styles.addressSelectCloseRing}
                onPress={() => setAddressSheetVisible(false)}
                hitSlop={14}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </Pressable>
            </View>
            <CheckoutText style={[styles.addressSelectSheetTitle, dText]}>Select an address</CheckoutText>

            <View style={[styles.addressSelectActionPanel, isDiscoveryDark && styles.darkElevatedPanel]}>
              <Pressable
                style={styles.addressSelectActionHit}
                onPress={() => {
                  void openCheckoutAddAddress({
                    router,
                    closeAddressSheet: () => setAddressSheetVisible(false),
                    hideCheckoutDrawer: isCheckoutSheet,
                    hideCartGate: true,
                  });
                }}
                android_ripple={{ color: "rgba(45, 181, 160, 0.12)" }}
              >
                <View style={styles.addressSelectActionRow}>
                <View style={styles.addressSelectActionLeft}>
                  <Ionicons name="add" size={22} color={CX.mint} />
                  <View style={styles.addressSelectActionTextCol}>
                    <CheckoutText style={[styles.addressSelectActionTitle, dText]}>Add Address</CheckoutText>
                    <CheckoutText style={[styles.addressSelectActionSub, dMuted]} numberOfLines={1}>
                      Search area or drop a pin on the map
                    </CheckoutText>
                  </View>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#9CA3AF" />
                </View>
              </Pressable>
            </View>

            <CheckoutText style={[styles.addressSelectSectionLabel, dMuted]}>SAVED ADDRESSES</CheckoutText>

            {addressesLoading ? (
              <View style={styles.addressSelectLoading}>
                <ActivityIndicator size="small" color={CX.mint} />
              </View>
            ) : addresses.length === 0 ? (
              <CheckoutText style={styles.addressSelectEmpty}>
                No saved addresses yet. Tap Add Address to save a delivery location.
              </CheckoutText>
            ) : (
              <ScrollView
                style={[
                  styles.addressSelectScroll,
                  { maxHeight: Math.min(420, Math.round(windowHeight * 0.55)) },
                ]}
                contentContainerStyle={styles.addressSelectScrollContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                bounces={false}
              >
                <View style={[styles.addressSelectActionPanel, styles.addressSelectActionPanelInScroll, isDiscoveryDark && styles.darkElevatedPanel]}>
                  {addresses.map((addr, index) => {
                    const busy = addressSheetBusyId === addr.id;
                    const quote = checkoutAddressServiceability[index]?.data;
                    const dist = formatCanonicalQuoteDistance(quote);
                    const title = addr.contactName?.trim() || addr.label || "Saved address";
                    const isOutOfDeliveryZone = isCheckoutSheetAddressOutOfZone(
                      quote,
                      merchant?.latitude,
                      merchant?.longitude,
                      addr
                    );
                    const isDeliverable = quote?.serviceable === true;
                    const isChecking = checkoutAddressServiceability[index]?.isPending === true;
                    // Out-of-zone rows are reference-only and never render a
                    // selected state, even if stale checkout state held this id.
                    const isSelected = selectedAddress?.id === addr.id && isDeliverable;
                    const showLabel =
                      addr.label?.trim() &&
                      addr.label.trim().toLowerCase() !== title.toLowerCase();
                    return (
                      <Pressable
                        key={addr.id}
                        style={[
                          styles.addressSelectActionHit,
                          isSelected && (isDiscoveryDark ? styles.darkRowSelected : styles.addressSelectActionRowSelected),
                          isOutOfDeliveryZone && (isDiscoveryDark ? styles.darkRowUnavailable : styles.addressSelectActionRowUnavailable),
                          index === addresses.length - 1 && styles.addressSelectActionRowLast,
                        ]}
                        onPress={() => {
                          if (isOutOfDeliveryZone) {
                            setOutOfZoneMessageVisible(true);
                            return;
                          }
                          if (isDeliverable) void selectAddressFromCheckoutSheet(addr);
                        }}
                        disabled={
                          addressSheetBusyId != null ||
                          (!isOutOfDeliveryZone && !isDeliverable)
                        }
                        accessibilityState={{ disabled: !isDeliverable }}
                        android_ripple={
                          isOutOfDeliveryZone
                            ? undefined
                            : { color: "rgba(45, 181, 160, 0.1)" }
                        }
                      >
                        <View style={styles.addressSelectActionRow}>
                        <View style={styles.addressSelectActionLeft}>
                          {busy ? (
                            <ActivityIndicator size="small" color={CX.mint} />
                          ) : (
                            <Ionicons
                              name={checkoutAddressRowIcon(addr.label, addr.contactName)}
                              size={22}
                              color={isOutOfDeliveryZone ? "#9CA3AF" : CX.mint}
                            />
                          )}
                          <View style={styles.addressSelectActionTextCol}>
                            {isOutOfDeliveryZone ? (
                              <View style={styles.addressSelectOutOfZonePill}>
                                <CheckoutText style={styles.addressSelectOutOfZonePillText}>
                                  Out of Delivery Zone
                                </CheckoutText>
                              </View>
                            ) : null}
                            <CheckoutText style={[styles.addressSelectActionTitle, dText]} numberOfLines={1}>
                              {title}
                            </CheckoutText>
                            {showLabel ? (
                              <CheckoutText style={styles.addressSelectActionLabel} numberOfLines={1}>
                                {addr.label}
                              </CheckoutText>
                            ) : null}
                            <DeliveryAddressText
                              variant="checkout"
                              address={addr.fullAddress}
                              style={[styles.addressSelectActionSub, dMuted]}
                            />
                            {dist !== "—" ? (
                              <CheckoutText style={styles.addressSelectActionDist}>{dist}</CheckoutText>
                            ) : null}
                          </View>
                        </View>
                        {isOutOfDeliveryZone ? null : isChecking ? (
                          <ActivityIndicator size="small" color="#9CA3AF" />
                        ) : isSelected ? (
                          <View style={styles.addressSelectSelectedPill}>
                            <CheckoutText style={styles.addressSelectSelectedPillText}>SELECTED</CheckoutText>
                          </View>
                        ) : isDeliverable ? (
                          <Ionicons name="chevron-forward" size={18} color="#9CA3AF" />
                        ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      <OutOfDeliveryZoneSheet
        visible={outOfZoneMessageVisible}
        onClose={() => setOutOfZoneMessageVisible(false)}
      />

      <Modal
        visible={receiverSheetVisible}
        transparent
        animationType="slide"
        presentationStyle="overFullScreen"
        onRequestClose={() => setReceiverSheetVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.noteSheetRoot}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={0}
        >
          <Pressable style={styles.noteSheetDim} onPress={() => setReceiverSheetVisible(false)} />
          <View style={[styles.noteSheetCard, styles.receiverSheetCard, { paddingBottom: Math.max(insets.bottom, 16) + 12 }, isDiscoveryDark && styles.darkSheet]}>
            <View style={styles.noteSheetTitleRow}>
              <CheckoutText style={[styles.noteSheetTitle, dText]}>Your contact for this order</CheckoutText>
              <TouchableOpacity
                onPress={() => setReceiverSheetVisible(false)}
                hitSlop={12}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={26} color={isDiscoveryDark ? DiscoveryColors.text : "#111827"} />
              </TouchableOpacity>
            </View>
            <DeliveryAddressText
              variant="checkout"
              address={
                selectedAddress
                  ? `${selectedAddress.label ? `${selectedAddress.label} — ` : ""}${selectedAddress.fullAddress}`
                  : ""
              }
              emptyLabel=""
              style={[styles.receiverSheetAddr, dMuted]}
            />
            <CheckoutText style={[styles.receiverFieldLabel, dMuted]}>Receiver&apos;s name</CheckoutText>
            <View style={[styles.receiverInputRow, isDiscoveryDark && styles.darkInput]}>
              <TextInput
                style={[styles.receiverTextInput, dText]}
                value={receiverDraftName}
                onChangeText={setReceiverDraftName}
                placeholder="Name on the order"
                placeholderTextColor="#9CA3AF"
                autoCapitalize="words"
              />
              {receiverDraftName.length > 0 ? (
                <Pressable onPress={() => setReceiverDraftName("")} hitSlop={8} style={styles.receiverInputIconBtn}>
                  <Ionicons name="close-circle" size={22} color="#9CA3AF" />
                </Pressable>
              ) : null}
              <Pressable onPress={() => void pickReceiverFromContacts()} style={styles.receiverInputIconBtn} hitSlop={8}>
                <Ionicons name="book-outline" size={22} color={CX.mint} />
              </Pressable>
            </View>
            <CheckoutText style={[styles.receiverFieldLabel, dMuted]}>Receiver&apos;s mobile number</CheckoutText>
            <View style={[styles.receiverInputRow, isDiscoveryDark && styles.darkInput]}>
              <TextInput
                style={[styles.receiverTextInput, dText]}
                value={receiverDraftMobile}
                onChangeText={setReceiverDraftMobile}
                placeholder="+91 9876543210"
                placeholderTextColor="#9CA3AF"
                keyboardType="phone-pad"
              />
              {receiverDraftMobile.length > 0 ? (
                <Pressable onPress={() => setReceiverDraftMobile("")} hitSlop={8} style={styles.receiverInputIconBtn}>
                  <Ionicons name="close-circle" size={22} color="#9CA3AF" />
                </Pressable>
              ) : null}
            </View>
            <TouchableOpacity
              activeOpacity={0.92}
              onPress={() => void saveReceiverDetails()}
            >
              <LinearGradient
                colors={[CX.mintGradient[0], CX.mintGradient[1]]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={styles.receiverSubmitBtn}
              >
                <CheckoutText style={styles.receiverSubmitBtnText}>Submit</CheckoutText>
              </LinearGradient>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={communityInitiativeSheetVisible}
        transparent
        animationType="slide"
        presentationStyle="overFullScreen"
        onRequestClose={() => setCommunityInitiativeSheetVisible(false)}
      >
        <View style={styles.noteSheetRoot}>
          <Pressable style={styles.noteSheetDim} onPress={() => setCommunityInitiativeSheetVisible(false)} />
          <View
            style={[
              styles.noteSheetCard,
              styles.addressSelectSheetCard,
              {
                paddingBottom: Math.max(insets.bottom, 16) + 12,
                maxHeight: Math.min(620, windowHeight * 0.88),
              },
            ]}
          >
            <View style={styles.addressSelectCloseWrap}>
              <Pressable
                style={styles.addressSelectCloseRing}
                onPress={() => setCommunityInitiativeSheetVisible(false)}
                hitSlop={14}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </Pressable>
            </View>
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.communitySheetScrollContent}
            >
              <LinearGradient
                colors={["#DBEAFE", "#EFF6FF", "#FFFFFF"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.communitySheetHero}
              >
                <View style={styles.communitySheetHeroRow}>
                  <View style={styles.communitySheetHeroText}>
                    <CheckoutText style={styles.communitySheetTitle}>GatiMitra Community Initiative</CheckoutText>
                    <CheckoutText style={styles.communitySheetSub}>
                      {"We're building a platform that not only delivers orders faster but also aims to create opportunities and support communities in the future."}
                    </CheckoutText>
                  </View>
                  <View style={styles.communitySheetHeroIcons}>
                    <View style={styles.communitySheetIconBubble}>
                      <Ionicons name="rocket-outline" size={22} color={CX.mintDark} />
                    </View>
                    <View style={styles.communitySheetIconBubble}>
                      <Ionicons name="people-outline" size={22} color={CX.mintDark} />
                    </View>
                    <View style={styles.communitySheetIconBubble}>
                      <Ionicons name="leaf-outline" size={22} color={CX.mintDark} />
                    </View>
                  </View>
                </View>
              </LinearGradient>
              <View style={styles.communityImpactDividerRow}>
                <View style={styles.communityImpactRule} />
                <CheckoutText style={styles.communityImpactDividerLabel}>OUR JOURNEY</CheckoutText>
                <View style={styles.communityImpactRule} />
              </View>
              <View style={styles.communityImpactRow}>
                <View style={styles.communityImpactCol}>
                  <CheckoutText style={styles.communityImpactEmoji}>🚀</CheckoutText>
                  <CheckoutText style={styles.communityImpactLabel}>Startup Phase</CheckoutText>
                </View>
                <View style={styles.communityImpactCol}>
                  <CheckoutText style={styles.communityImpactEmoji}>🤝</CheckoutText>
                  <CheckoutText style={styles.communityImpactLabel}>Community Driven</CheckoutText>
                </View>
                <View style={styles.communityImpactCol}>
                  <CheckoutText style={styles.communityImpactEmoji}>🌱</CheckoutText>
                  <CheckoutText style={styles.communityImpactLabel}>Growing Together</CheckoutText>
                </View>
              </View>
              <CheckoutText style={styles.communitySheetFinePrint}>
                {
                  "Optional donations at checkout support verified NGO meal programmes. We'll share more community programmes here as GatiMitra grows."
                }
              </CheckoutText>
            </ScrollView>
            <TouchableOpacity
              activeOpacity={0.92}
              onPress={() => setCommunityInitiativeSheetVisible(false)}
              style={styles.communitySheetCtaWrap}
            >
              <LinearGradient
                colors={[CX.mintGradient[0], CX.mintGradient[1]]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={styles.communitySheetCta}
              >
                <CheckoutText style={styles.communitySheetCtaText}>Continue Supporting</CheckoutText>
              </LinearGradient>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={gmitraPlusSheetVisible}
        transparent
        animationType="slide"
        presentationStyle="overFullScreen"
        onRequestClose={() => setGmitraPlusSheetVisible(false)}
      >
        <View style={styles.noteSheetRoot}>
          <Pressable style={styles.noteSheetDim} onPress={() => setGmitraPlusSheetVisible(false)} />
          <View style={[styles.noteSheetCard, { paddingBottom: Math.max(insets.bottom, 16) + 8 }, isDiscoveryDark && styles.darkSheet]}>
            <View style={styles.noteSheetTitleRow}>
              <CheckoutText style={[styles.noteSheetTitle, dText]}>{subscriptionPlanName}</CheckoutText>
              <TouchableOpacity
                onPress={() => setGmitraPlusSheetVisible(false)}
                hitSlop={12}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={26} color={isDiscoveryDark ? DiscoveryColors.text : "#111827"} />
              </TouchableOpacity>
            </View>
            <ScrollView
              style={styles.gmitraSheetScroll}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <CheckoutText style={[styles.gmitraSheetLead, dMuted]}>
                {checkoutPlan?.description ??
                  `${subscriptionPlanName} is a membership that helps you save on every order with better delivery pricing and exclusive offers.`}
              </CheckoutText>
              <CheckoutText style={[styles.gmitraSheetSectionTitle, dText]}>What you get</CheckoutText>
              {(checkoutPlan?.benefits ?? []).map((benefit) => (
                <CheckoutText key={benefit} style={[styles.gmitraSheetBullet, dMuted]}>
                  • {benefit}
                </CheckoutText>
              ))}
              {gmitraPlusPromoCopy.freeDeliveryNote ? (
                <CheckoutText style={[styles.gmitraSheetBullet, dMuted]}>• {gmitraPlusPromoCopy.freeDeliveryNote}</CheckoutText>
              ) : null}
              {defaultPrice ? (
                <CheckoutText style={[styles.gmitraSheetBullet, dMuted]}>
                  • {formatPlanPriceLine(defaultPrice)} (incl. GST)
                </CheckoutText>
              ) : null}
              <CheckoutText style={styles.gmitraSheetDisclaimer}>
                Benefits may vary by city, restaurant, and order value. Add {subscriptionPlanName} to this order with the
                button below, or tap APPLY next to Learn more on checkout.
              </CheckoutText>
            </ScrollView>
            <View style={styles.gmitraSheetFooterRow}>
              <TouchableOpacity
                style={styles.gmitraSheetSecondaryBtn}
                onPress={() => setGmitraPlusSheetVisible(false)}
                activeOpacity={0.85}
              >
                <CheckoutText style={styles.gmitraSheetSecondaryBtnText}>Got it</CheckoutText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.noteSheetSaveBtn,
                  styles.gmitraSheetPrimaryCta,
                  subscriptionOptIn && styles.gmitraSheetPrimaryCtaDisabled,
                ]}
                onPress={() => {
                  setSubscriptionOptIn(true);
                  setGmitraPlusSheetVisible(false);
                }}
                disabled={subscriptionOptIn}
                activeOpacity={0.9}
              >
                <CheckoutText style={styles.noteSheetSaveBtnText}>
                  {subscriptionOptIn ? "Already added" : checkoutPlan?.ctaLabel ?? `Add ${subscriptionPlanName}`}
                </CheckoutText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={gstBreakdownModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setGstBreakdownModalVisible(false)}
      >
        <View style={styles.gstModalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setGstBreakdownModalVisible(false)} />
          <View
            style={[
              styles.gstModalCard,
              isDiscoveryDark && {
                backgroundColor: DiscoveryColors.bg,
                shadowOpacity: 0,
                elevation: 0,
              },
            ]}
          >
            <View style={styles.gstModalHeader}>
              <CheckoutText style={[styles.gstModalTitle, dText]}>GST & other charges</CheckoutText>
              <Pressable
                onPress={() => setGstBreakdownModalVisible(false)}
                hitSlop={12}
                accessibilityRole="button"
              >
                <Ionicons name="close" size={24} color={isDiscoveryDark ? DiscoveryColors.textMuted : GatiMitraColors.textSecondary} />
              </Pressable>
            </View>
            <CheckoutText style={[styles.gstModalSubtitle, dMuted]}>
              Every GST and platform charge on this order, broken out one by one.
            </CheckoutText>
            <ScrollView style={styles.gstModalScroll} showsVerticalScrollIndicator={false}>
              {gstAndOtherBreakdown?.lines.map((row) => (
                <View key={row.key} style={styles.gstModalLine}>
                  <View style={styles.gstModalLineLeft}>
                    <CheckoutText style={[styles.gstModalLineLabel, dText]}>{row.label}</CheckoutText>
                    {row.sub ? <CheckoutText style={[styles.gstModalLineSub, dMuted]}>{row.sub}</CheckoutText> : null}
                  </View>
                  <CheckoutText style={[styles.gstModalLineValue, dText]}>₹{row.amount.toFixed(2)}</CheckoutText>
                </View>
              ))}
              <View style={[styles.gstModalDivider, isDiscoveryDark && { backgroundColor: DiscoveryColors.border }]} />
              <View style={styles.gstModalLine}>
                <CheckoutText style={[styles.gstModalTotalLabel, dText]}>Total</CheckoutText>
                <CheckoutText style={[styles.gstModalTotalValue, dText]}>
                  ₹{(gstAndOtherBreakdown?.total ?? 0).toFixed(2)}
                </CheckoutText>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <DonateWithBottomSheet
        visible={donateWithSheetVisible}
        value={donationScope}
        onClose={() => setDonateWithSheetVisible(false)}
        onSave={setDonationScope}
      />

      {/* Same toPayAmount as Total Bill / footer — never diverge mid qty change. */}
      <BillSummarySheet
        visible={billSummarySheetVisible}
        onClose={() => setBillSummarySheetVisible(false)}
        bottomInset={insets.bottom}
        maxHeight={billSummarySheetMaxHeight}
        serverBill={serverBill}
        billingError={billNeedsRetry}
        billingLoading={billingQuery.isFetching && serverBill == null}
        deliveryType={deliveryType}
        showDeliveryFeeRow={showDeliveryFeeRow}
        deliveryFeePending={deliveryFeePending}
        deliveryQuoteSettled={deliveryType !== "delivery" || billMatchesSelectedAddress}
        deliveryFeeStrikeAmount={deliveryFeeStrikeAmount}
        distanceKm={uiDistanceKm}
        subscriptionPlanName={subscriptionPlanName}
        billSubscriptionCharges={billSubscriptionCharges}
        gstAndOtherBreakdown={gstAndOtherBreakdown}
        onGstInfoPress={() => setGstBreakdownModalVisible(true)}
        visibleDiscounts={visibleDiscounts.map((d) => ({
          ...d,
          label: resolveCheckoutDiscountDisplayLabel(d, checkoutOffersQuery.data),
        }))}
        showItemTotalStrike={
          showItemTotalStrike &&
          itemTotalStrikeAmount != null &&
          itemTotalNetForSheet != null &&
          itemTotalStrikeAmount > itemTotalNetForSheet + 0.005
        }
        itemTotalNetOverride={itemTotalNetForSheet}
        itemTotalStrikeAmount={itemTotalStrikeAmount}
        youSavedAmount={checkoutSavingsTotal}
        flashSaleBillLine={flashSaleBillLine}
        gatiCashApplyAmount={gatiCashApplyAmount}
        missedOfferWalletPendingAmount={missedOfferWalletPendingAmount}
        missedOfferUnlockDiscount={missedOfferUnlockDiscount}
        missedOfferUnlockLabel={
          missedOfferWalletComp?.offerTitle
            ? `${missedOfferWalletComp.offerTitle} unlocked`
            : "Offer unlocked"
        }
        toPayAmount={toPayAmount ?? null}
        subscriptionDeliveryBenefitLive={subscriptionDeliveryBenefitResolved}
        {...checkoutGratitudeProps}
        showTip={showCheckoutTip}
        showDonation={showCheckoutDonation}
      />

      <CheckoutPaymentMethodsSheet
        visible={payMethodsVisible}
        onClose={() => {
          dismissPaymentStatusSheet();
          setPayMethodsVisible(false);
        }}
        billTotal={typeof toPayAmount === "number" ? toPayAmount : null}
        sections={payMethodsCatalog.sections}
        loading={payMethodsLoading}
        loadFailed={payMethodsFailed}
        onRetryLoad={() => {
          void loadPayMethods();
        }}
        selectedId={selectedPayInstrument?.id ?? null}
        onSelect={(item) => {
          // Manual change only — close sheet; user taps Place Order when ready.
          setSelectedPayInstrument(item);
          setPaymentMethod(orderPayloadPaymentMethod(item));
          setCheckoutMethod(toRazorpayCheckoutMethod(item));
          setPayMethodsVisible(false);
        }}
      />

      <RazorpayCheckoutModal
        visible={razorpayModalVisible && !!razorpayOrderParams}
        orderParams={razorpayOrderParams}
        checkoutMethod={checkoutMethod}
        prefill={{
          contact: checkoutReceiverMobile.trim() || profileContactMobile || null,
          name: checkoutReceiverName.trim() || profileContactName || null,
          email: (userProfile?.email ?? "").trim() || null,
        }}
        onSuccess={handleRazorpaySuccess}
        onCancel={handleRazorpayCancel}
        onFailure={() => {
          setAwaitingGatewayUi(false);
          setPaymentStatusPhase(null);
          setRazorpayModalVisible(false);
          showPaymentFailedSheet(typeof toPayAmount === "number" ? toPayAmount : null);
        }}
        onUpiAppOpened={handleUpiAppOpened}
        launchLockedUpiIntent={launchLockedUpiIntent}
        onNativeSheetOpening={() => {
          // Razorpay UI is on screen — safe to drop Magicpin status sheet.
          setAwaitingGatewayUi(false);
          dismissPaymentStatusSheet();
        }}
        checkServerStatus={async () => {
          const pid = razorpayOrderParams?.pendingId;
          if (!pid) return { finalized: false };
          const s = await orderService.getPendingOrderStatus(pid);
          return {
            finalized: Boolean(s.finalized && s.orderId),
            orderId: s.orderId ?? null,
            failed: s.paymentState === "failed" || s.paymentState === "refunded" || s.paymentState === "refund_pending",
          };
        }}
        onServerConfirmed={(orderId) => {
          setRazorpayModalVisible(false);
          setUpiQrVisible(false);
          setRazorpayOrderParams(null);
          setPaymentReturnBusy(false);
          setPaymentStatusPhase(null);
          goToOrderPlacedSuccess(orderId);
        }}
      />

      <CheckoutUpiQrPayModal
        visible={upiQrVisible}
        imageUrl={upiQrImageUrl}
        amountPaise={upiQrAmountPaise}
        expiresAt={upiQrExpiresAt}
        loading={upiQrLoading}
        error={upiQrError}
        onClose={() => {
          // Soft dismiss (✕ / back): stay on checkout. Confirming only after capture.
          const pendingId = razorpayOrderParams?.pendingId;
          const watchSeq = ++paymentUiAttemptSeqRef.current;
          setUpiQrVisible(false);
          setUpiQrExpiresAt(null);
          setUpiQrImageUrl(null);
          setUpiQrError(null);
          setUpiQrLoading(false);
          setRazorpayOrderParams(null);
          setRazorpayCreating(false);
          placeOrderInFlightRef.current = false;
          dismissPaymentStatusSheet();
          if (!pendingId) {
            void clearPendingCheckoutPayment();
            idempotencyKeyRef.current = null;
            return;
          }
          const { label: etaLabel } = checkoutDeliveryEtaRef.current;
          const amount = typeof toPayAmount === "number" ? toPayAmount : null;
          void persistPendingCheckoutPayment({
            pendingId,
            idempotencyKey: idempotencyKeyRef.current ?? undefined,
            merchantName: merchantName ?? undefined,
            amount: amount != null ? String(amount) : undefined,
            method: "Scan QR Code",
            deliveryEtaLabel: etaLabel || undefined,
            // QR opened ≠ paid. Cold-start / Confirming only if money is in flight.
            paymentAttemptInitiated: false,
          });
          // Silent watch: Confirming / success ONLY once server shows capture.
          void (async () => {
            for (let i = 0; i < 24; i++) {
              if (watchSeq !== paymentUiAttemptSeqRef.current) return;
              try {
                const status = await orderService.getPendingOrderStatus(pendingId);
                if (watchSeq !== paymentUiAttemptSeqRef.current) return;
                if (status.finalized && status.orderId) {
                  goToOrderPlacedSuccess(status.orderId);
                  return;
                }
                const state = String(status.paymentState ?? "").toLowerCase();
                if (
                  state === "paid" ||
                  state === "captured_unfinalized" ||
                  state === "finalized"
                ) {
                  void persistPendingCheckoutPayment({
                    pendingId,
                    idempotencyKey: idempotencyKeyRef.current ?? undefined,
                    merchantName: merchantName ?? undefined,
                    amount: amount != null ? String(amount) : undefined,
                    method: "Scan QR Code",
                    deliveryEtaLabel: etaLabel || undefined,
                    paymentAttemptInitiated: true,
                  });
                  router.replace({
                    pathname: "/orders/payment-confirming",
                    params: {
                      pendingId,
                      merchantName: merchantName ?? "",
                      message: "We're confirming your payment. Keep this screen open.",
                      amount: amount != null ? String(amount) : "",
                      method: "Scan QR Code",
                      ...(etaLabel ? { deliveryEtaLabel: etaLabel } : {}),
                    },
                  });
                  return;
                }
              } catch {
                /* keep watching */
              }
              await new Promise((r) => setTimeout(r, 2000));
            }
          })();
        }}
        onAbandon={() => {
          setUpiQrVisible(false);
          setUpiQrExpiresAt(null);
          setUpiQrImageUrl(null);
          setUpiQrError(null);
          setUpiQrLoading(false);
          void handleRazorpayCancel();
        }}
        onRetry={() => {
          if (!razorpayOrderParams?.pendingId || !razorpayOrderParams.orderId) return;
          if (
            razorpayOrderParams.keyId === "dummy_key" ||
            razorpayOrderParams.orderId.startsWith("dummy_")
          ) {
            setUpiQrError(
              "Scan QR Code requires live Razorpay credentials. Configure the server and retry."
            );
            return;
          }
          setUpiQrLoading(true);
          setUpiQrError(null);
          setUpiQrExpiresAt(null);
          void paymentService
            .createCheckoutQr({
              pendingId: razorpayOrderParams.pendingId,
              razorpayOrderId: razorpayOrderParams.orderId,
              amountPaise: razorpayOrderParams.amount,
            })
            .then((qr) => {
              setUpiQrImageUrl(qr.imageUrl);
              setUpiQrExpiresAt(qr.expiresAt);
              setUpiQrAmountPaise(qr.amountPaise);
            })
            .catch((e) => {
              const msg =
                (e as { response?: { data?: { message?: string } } })?.response?.data
                  ?.message ||
                (e as Error)?.message ||
                "Could not load Razorpay QR. Try again.";
              setUpiQrError(msg);
            })
            .finally(() => setUpiQrLoading(false));
        }}
        onPollStatus={async () => {
          const pid = razorpayOrderParams?.pendingId;
          if (!pid) return { finalized: false };
          const s = await orderService.getPendingOrderStatus(pid);
          const state = String(s.paymentState ?? "").toLowerCase();
          // Only treat hard terminal failures as failed — never while paid/finalizing.
          const failed =
            !s.finalized &&
            (state === "failed" || state === "refunded" || state === "refund_pending");
          return {
            finalized: Boolean(s.finalized && s.orderId),
            orderId: s.orderId ?? null,
            failed,
          };
        }}
        onPaid={(orderId) => {
          setUpiQrVisible(false);
          setUpiQrExpiresAt(null);
          setRazorpayOrderParams(null);
          setPaymentReturnBusy(false);
          goToOrderPlacedSuccess(orderId);
        }}
        onFailed={() => {
          // Server already marked failed (poll saw paymentState). Do not call
          // reportCheckoutPaymentFailed again — that path is for SDK cancel /
          // incomplete attempts and now also re-checks Razorpay before failing.
          setUpiQrVisible(false);
          setUpiQrExpiresAt(null);
          idempotencyKeyRef.current = null;
          setRazorpayOrderParams(null);
          setSimulatedPaymentOrder(null);
          setPaymentReturnBusy(false);
          missedOfferAutoPromptDismissedRef.current = true;
          setMissedOfferSheetVisible(false);
          setFreeDeliveryUnlockSheetVisible(false);
          const payable =
            typeof toPayAmount === "number" && toPayAmount > 0.005 ? toPayAmount : null;
          presentCheckoutPaymentFailure({
            amountInr: payable,
            methodLabel: "Scan QR Code",
          });
        }}
      />

      <CheckoutPaymentStatusSheet
        visible={
          !fullyPaidByGatiCash &&
          (paymentStatusPhase != null || paymentReturnBusy || awaitingGatewayUi) &&
          !payMethodsVisible &&
          !upiQrVisible &&
          // Hide only once Standard Checkout has painted (awaitingGatewayUi clears).
          !(razorpayModalVisible && !awaitingGatewayUi)
        }
        phase={
          paymentReturnBusy
            ? "confirming"
            : awaitingGatewayUi && checkoutMethod?.upiApp
              ? "opening_app"
              : paymentStatusPhase ?? "preparing"
        }
        ready={paymentSheetReady || paymentReturnBusy || awaitingGatewayUi}
        onProgressComplete={handlePaymentStatusProgressComplete}
        upiApp={
          fullyPaidByGatiCash
            ? null
            : checkoutMethod?.upiApp ?? selectedPayInstrument?.upiApp ?? null
        }
        paymentLogoKey={
          fullyPaidByGatiCash
            ? "wallet"
            : selectedPayInstrument?.logoKey ?? checkoutMethod?.upiApp ?? null
        }
        paymentMethodLabel={fullyPaidByGatiCash ? "GatiCash" : selectedPayInstrument?.label ?? null}
        amountInr={typeof toPayAmount === "number" ? toPayAmount : null}
        strikeAmountInr={
          fullyPaidByGatiCash && displayPreWalletAmount != null && displayPreWalletAmount > 0.005
            ? displayPreWalletAmount
            : fullyPaidByGatiCash && gatiCashApplyAmount > 0.005
              ? gatiCashApplyAmount
              : null
        }
        savedAmountInr={
          typeof displayCheckoutSavings === "number" && displayCheckoutSavings > 0.005
            ? displayCheckoutSavings
            : checkoutSavingsTotal > 0.005
              ? checkoutSavingsTotal
              : null
        }
        storeName={merchant?.name ?? merchantName}
        deliveryType={deliveryType}
        addressLine={
          deliveryType === "self_pickup"
            ? storeFullAddress
            : selectedAddress?.fullAddress ?? selectedAddress?.label ?? null
        }
        onCancel={handleRazorpayCancel}
      />

      <CheckoutTakeawayConfirmModal
        visible={takeawayConfirmVisible}
        distanceLabel={takeawayDistanceLabel}
        storeName={merchant?.name ?? merchantName ?? null}
        storeAddress={storeFullAddress ?? null}
        onCancel={() => setTakeawayConfirmVisible(false)}
        onContinue={() => {
          setTakeawayConfirmVisible(false);
          void runPlaceOrderFlow();
        }}
      />

      <CheckoutAlmostThereModal
        visible={almostThereModal != null}
        title={almostThereModal?.title ?? "Almost there"}
        message={almostThereModal?.message ?? ""}
        onDismiss={() => setAlmostThereModal(null)}
      />

      {/* Dummy / simulated payment sheet (backend has PAYMENT_DUMMY_MODE=true
          or no Razorpay creds in dev). Lets QA pick Success or Failure and
          drive the exact same downstream flow as a real Razorpay payment. */}
      {simulatedPaymentOrder && (
        <View style={styles.simulatedPaymentOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={simulatedSubmitting ? undefined : handleSimulatedPaymentCancel}
          />
          <Pressable onPress={() => {}} style={styles.simulatedPaymentCardWrap}>
            <Animated.View entering={FadeIn.duration(220)} style={styles.simulatedPaymentCard}>
              <View style={styles.simulatedPaymentIconWrap}>
                <Ionicons name="flask-outline" size={28} color={GatiMitraColors.emerald} />
              </View>
              <CheckoutText style={styles.simulatedPaymentTitle}>Test payment</CheckoutText>
              <View style={styles.simulatedPaymentDevBadge}>
                <CheckoutText style={styles.simulatedPaymentDevBadgeText}>Dummy mode</CheckoutText>
              </View>
              <CheckoutText style={styles.simulatedPaymentSubtitle}>
                Razorpay is bypassed. Pick an outcome to drive the rest of the order flow end-to-end (merchant, rider, notifications all fire on success).
              </CheckoutText>
              <View style={styles.simulatedAmountRow}>
                <CheckoutText style={styles.simulatedAmountLabel}>Amount to pay</CheckoutText>
                <CheckoutText style={styles.simulatedAmountValue}>₹{(simulatedPaymentOrder.amount / 100).toFixed(2)}</CheckoutText>
              </View>

              <TouchableOpacity
                style={[styles.simulatedConfirmBtn, simulatedSubmitting && styles.simulatedBtnDisabled]}
                onPress={handleSimulatedPaymentComplete}
                activeOpacity={0.85}
                disabled={simulatedSubmitting}
              >
                <View style={styles.simulatedConfirmBtnRow}>
                {simulatedSubmitting ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <>
                    <Ionicons name="checkmark-circle" size={18} color="#fff" style={{ marginRight: 8 }} />
                    <CheckoutText style={styles.simulatedConfirmBtnText}>Simulate Success</CheckoutText>
                  </>
                )}
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.simulatedFailBtn, simulatedSubmitting && styles.simulatedBtnDisabled]}
                onPress={handleSimulatedPaymentFail}
                activeOpacity={0.85}
                disabled={simulatedSubmitting}
              >
                <View style={styles.simulatedFailBtnRow}>
                <Ionicons name="close-circle" size={18} color="#dc2626" style={{ marginRight: 8 }} />
                <CheckoutText style={styles.simulatedFailBtnText}>Simulate Failure</CheckoutText>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.simulatedCancelBtn}
                onPress={handleSimulatedPaymentCancel}
                activeOpacity={0.85}
                disabled={simulatedSubmitting}
              >
                <CheckoutText style={styles.simulatedCancelBtnText}>Cancel</CheckoutText>
              </TouchableOpacity>
            </Animated.View>
          </Pressable>
        </View>
      )}
    </View>
    </MerchantUiThemeProvider>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F2F2F2" },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  emptyText: { fontSize: 16, color: GatiMitraColors.textSecondary },
  ctaSecondary: { marginTop: SPACING, paddingVertical: 12, paddingHorizontal: 24 },
  ctaSecondaryText: { fontSize: 16, fontWeight: "600", color: CX.mint },
  header: {
    backgroundColor: CHECKOUT_HEADER_BG,
    zIndex: 20,
    paddingHorizontal: CHECKOUT_PAGE_H_MARGIN,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#E8E8E8",
    flexGrow: 0,
    flexShrink: 0,
    ...GatiMitraColors.elevationShadow,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 2,
    flexGrow: 0,
  },
  headerBack: {
    alignSelf: "center",
    paddingVertical: 2,
    paddingHorizontal: 2,
    marginRight: 4,
    justifyContent: "center",
  },
  headerCenter: { flex: 1, minWidth: 0 },
  headerStoreName: {
    fontSize: 13,
    fontWeight: "500",
    color: "#4B5563",
    marginBottom: 4,
    lineHeight: 16,
    paddingBottom: 0,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  headerAddressHit: {
    minWidth: 0,
    marginTop: 0,
  },
  headerAddressRow: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
  },
  headerEtaText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 14,
    color: "#111111",
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  headerEtaStrong: {
    fontSize: 12,
    fontWeight: "700",
    color: "#278048",
    lineHeight: 14,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  headerEtaSecondary: {
    fontSize: 12,
    fontWeight: "700",
    color: "#111111",
    lineHeight: 14,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  headerAddressSep: {
    fontSize: 12,
    color: "#9CA3AF",
    fontWeight: "400",
    lineHeight: 14,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  headerFullAddressInline: {
    fontSize: 12,
    color: "#6B7280",
    fontWeight: "400",
    lineHeight: 14,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  headerChevron: { marginLeft: 2 },
  headerShareIconBtn: {
    alignSelf: "center",
    paddingVertical: 2,
    paddingHorizontal: 6,
    marginLeft: 2,
    justifyContent: "center",
  },
  /** Same height rhythm as distanceBannerCompact — below location warning. */
  checkoutSavingsTag: {
    width: "100%",
    marginBottom: 0,
    backgroundColor: "#EFF6FF",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: "#BFDBFE",
    borderBottomWidth: 1,
    borderBottomColor: "#BFDBFE",
    alignItems: "stretch",
    justifyContent: "center",
  },
  checkoutSavingsTagText: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 18,
    color: "#2563EB",
    textAlign: "center",
    width: "100%",
    flexShrink: 1,
  },
  distanceBannerOuter: {
    width: "100%",
    alignItems: "center",
    backgroundColor: "#F2F2F2",
  },
  distanceBannerNotch: {
    width: 0,
    height: 0,
    backgroundColor: "transparent",
    borderStyle: "solid",
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderBottomWidth: 8,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: "#FFF9E1",
    marginBottom: -1,
  },
  distanceBannerCompact: {
    width: "100%",
    backgroundColor: "#FFF9E1",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: "#E8D48B",
    borderBottomWidth: 1,
    borderBottomColor: "#E8D48B",
  },
  distanceBannerCompactText: {
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 15,
    color: "#6B4F1D",
    textAlign: "center",
  },
  savedBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFF9E1",
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: "#E8D48B",
    borderBottomWidth: 1,
    borderBottomColor: "#E8D48B",
    gap: 8,
  },
  savedBannerEmoji: { fontSize: 16 },
  savedBannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 15,
    color: "#6B4F1D",
  },
  // Offers card — vertical blue banner, white-rim % tile, GMitra plus, coupons
  offersCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#EFEFEF",
    ...GatiMitraColors.elevationShadow,
  },
  offersCardBanner: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 16,
    paddingHorizontal: 16,
    gap: 12,
  },
  offersCardBannerTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    color: "#2563EB",
    lineHeight: 19,
  },
  offersCardBannerIconGlow: {
    padding: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
    shadowColor: "transparent",
    shadowOpacity: 0,
    elevation: 0,
  },
  offersCardBannerIconOuter: {
    padding: 4,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.95)",
    shadowColor: "#93C5FD",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 3,
  },
  offersCardBannerIconBox: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: "#3B82F6",
    alignItems: "center",
    justifyContent: "center",
  },
  offersCardBannerPct: {
    color: "#FFFFFF",
    fontSize: 20,
    fontWeight: "800",
  },
  offersDottedSep: {
    marginHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#D1D5DB",
    borderStyle: Platform.OS === "ios" ? "dotted" : "dashed",
  },
  offersBodyRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    gap: 10,
  },
  offersAppliedRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingVertical: 14,
    paddingHorizontal: 16,
    gap: 12,
  },
  offersSubIcon: {},
  offersBodyTextCol: { flex: 1, minWidth: 0 },
  offersSubLineBold: {
    fontSize: 14,
    fontWeight: "700",
    color: "#111827",
  },
  offersSubLineMuted: {
    fontSize: 12,
    fontWeight: "400",
    color: "#6B7280",
    marginTop: 3,
  },
  offersSubLineIneligible: {
    color: "#DC2626",
    fontWeight: "600",
  },
  offersMemberSaveLine: {
    fontSize: 13,
    fontWeight: "700",
    marginTop: 6,
  },
  offersMemberTitleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  offersMemberTitleFlex: {
    flex: 1,
    minWidth: 0,
  },
  offersMemberSaveBadgeInline: {
    marginTop: 1,
    flexShrink: 0,
  },
  offersMemberSaveBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  offersMemberSaveBadgeText: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  offersLearnMore: {
    fontSize: 12,
    fontWeight: "600",
    color: CX.mint,
    marginTop: 6,
  },
  offersApplyCol: {
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    flexShrink: 0,
  },
  offersFeaturedBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  offersFeaturedBadgeText: {
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.2,
    textTransform: "uppercase",
  },
  offersApplyOutline: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: CX.mint,
    backgroundColor: "#FFFFFF",
  },
  offersApplyOutlineDisabled: {
    borderColor: "#D1D5DB",
    backgroundColor: "#F3F4F6",
  },
  offersApplyOutlineText: {
    fontSize: 11,
    fontWeight: "700",
    color: CX.mint,
    letterSpacing: 0.6,
  },
  offersApplyOutlineTextDisabled: {
    color: "#9CA3AF",
  },
  offersApplyFilled: {
    backgroundColor: CX.mint,
    borderColor: CX.mint,
  },
  offersApplyFilledText: {
    color: "#FFFFFF",
  },
  offersGreenTick: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "#22C55E",
    alignItems: "center",
    justifyContent: "center",
  },
  offersAppliedLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: "400",
    color: "#111827",
  },
  offersSavingsBlue: {
    fontSize: 14,
    fontWeight: "700",
    color: "#4A90E2",
  },
  offersRemoveRed: {
    fontSize: 13,
    fontWeight: "700",
    color: "#E23744",
    letterSpacing: 0.2,
    paddingTop: 2,
  },
  offersAppliedHeadline: {
    fontSize: 14,
    fontWeight: "700",
    color: "#111827",
    lineHeight: 19,
  },
  offersCouponHeadline: {
    fontSize: 14,
    fontWeight: "400",
    color: "#111827",
  },
  offersCouponIconCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: "#9CA3AF",
    alignItems: "center",
    justifyContent: "center",
  },
  offersCouponIconPct: {
    fontSize: 11,
    fontWeight: "700",
    color: "#9CA3AF",
  },
  // Contact (name + phone) row inside delivery card
  contactRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 4,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: GatiMitraColors.border,
    marginTop: 6,
  },
  contactRowText: { flex: 1, fontSize: 13, fontWeight: "600", color: GatiMitraColors.textPrimary },
  scroll: { flex: 1, backgroundColor: "#F2F2F2" },
  scrollContent: { paddingHorizontal: CHECKOUT_PAGE_H_MARGIN },
  section: { marginBottom: 8 },
  sectionContrib: { marginBottom: 12 },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: GatiMitraColors.textPrimary, marginBottom: 8 },
  sectionTitleSmall: {
    fontSize: 13,
    fontWeight: "700",
    color: GatiMitraColors.textSecondary,
    marginBottom: 8,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  checkoutFullBleedSection: {
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    overflow: "hidden",
  },
  orderItemsPreview: { gap: 12 },
  orderItemRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  orderItemDietWrap: {
    paddingTop: 2,
  },
  orderItemMid: { flex: 1, minWidth: 0, paddingRight: 8 },
  orderItemNameRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  /** Same dotted underline treatment as Bill Summary fee labels. */
  orderItemNameDashWrap: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    borderBottomWidth: 1,
    borderStyle: Platform.OS === "ios" ? "dotted" : "dashed",
    borderColor: "#94A3B8",
    paddingBottom: 1,
  },
  orderItemNameDashWrapDark: {
    borderColor: MerchantDarkPalette.textDim,
  },
  orderItemName: {
    fontSize: 15,
    fontWeight: "700",
    color: "#1C1C1C",
    lineHeight: 20,
    flexShrink: 1,
  },
  orderItemCustom: {
    fontSize: 12,
    fontWeight: "400",
    color: "#696969",
    marginTop: 2,
    lineHeight: 16,
  },
  orderItemCooking: {
    fontSize: 12,
    fontWeight: "600",
    color: "#B45309",
    marginTop: 2,
    lineHeight: 16,
  },
  orderItemEditHit: {
    marginTop: 4,
    alignSelf: "flex-start",
  },
  orderItemEditRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 0,
  },
  orderItemEditText: { fontSize: 12, fontWeight: "600", color: CX.mint },
  orderItemEditChevron: { marginLeft: -1, marginTop: 1 },
  orderItemBogoPill: {
    flexShrink: 0,
    backgroundColor: "#ECFDF5",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#86EFAC",
  },
  orderItemBogoPillText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#15803D",
    letterSpacing: 0.2,
  },
  orderItemIneligible: {
    marginTop: 6,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.3,
    color: "#9CA3AF",
    textTransform: "uppercase",
  },
  orderItemRightCol: {
    alignItems: "flex-end",
    flexShrink: 0,
    minWidth: 88,
  },
  orderItemStepperPill: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 88,
    height: 32,
    justifyContent: "space-between",
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: CX.mintBorder,
    backgroundColor: CX.mintSoft,
  },
  qtyBtnSmall: {
    minWidth: 24,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  qtyGlyph: {
    fontSize: 16,
    fontWeight: "500",
    color: CX.mint,
    lineHeight: 18,
    textAlign: "center",
  },
  qtyValueSmall: {
    fontSize: 13,
    fontWeight: "700",
    color: "#1C1C1C",
    minWidth: 20,
    textAlign: "center",
  },
  orderItemLinePrice: {
    fontSize: 13,
    fontWeight: "700",
    color: "#1C1C1C",
    marginTop: 8,
    textAlign: "right",
  },
  orderItemPriceCol: {
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  orderItemLinePriceStrike: {
    fontSize: 12,
    fontWeight: "600",
    color: "#9CA3AF",
    textDecorationLine: "line-through",
    textDecorationColor: "#9CA3AF",
    textAlign: "right",
  },
  orderItemLinePriceOffer: {
    fontSize: 13,
    fontWeight: "700",
    color: "#2563EB",
    textAlign: "right",
  },
  checkoutActionRowScroll: {
    marginTop: 14,
    marginHorizontal: -16,
  },
  checkoutActionRowContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  checkoutActionPillHit: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    backgroundColor: "#FFFFFF",
  },
  checkoutActionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  checkoutActionPillActive: {
    borderColor: CX.mintBorder,
    backgroundColor: CX.mintSoft,
  },
  checkoutActionPillPlus: {
    fontSize: 16,
    fontWeight: "800",
    color: CX.mint,
    lineHeight: 18,
  },
  checkoutActionPillTextMint: {
    fontSize: 13,
    fontWeight: "800",
    color: CX.mint,
  },
  checkoutActionPillText: {
    fontSize: 13,
    fontWeight: "800",
    color: "#444444",
    flexShrink: 0,
  },
  noteSheetRoot: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "transparent",
  },
  noteSheetDim: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
  },
  noteSheetCard: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 16,
    paddingTop: 14,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 16,
  },
  noteSheetTitleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 14,
  },
  noteSheetTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: "700",
    color: "#111827",
    lineHeight: 22,
  },
  noteSheetInput: {
    minHeight: 120,
    maxHeight: 180,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: "#111827",
    backgroundColor: "#FAFAFA",
  },
  noteSheetDisclaimer: {
    fontSize: 12,
    lineHeight: 17,
    color: "#6B7280",
    marginTop: 12,
  },
  noteSheetFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 20,
    paddingTop: 4,
  },
  noteSheetClearBtn: {
    paddingVertical: 12,
    paddingHorizontal: 8,
  },
  noteSheetClearText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#374151",
  },
  noteSheetSaveBtn: {
    minWidth: 120,
    paddingVertical: 12,
    paddingHorizontal: 28,
    borderRadius: 8,
    backgroundColor: CX.mint,
    alignItems: "center",
    justifyContent: "center",
  },
  noteSheetSaveBtnText: {
    fontSize: 16,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  gmitraSheetScroll: {
    maxHeight: 340,
    marginBottom: 16,
  },
  gmitraSheetLead: {
    fontSize: 14,
    lineHeight: 21,
    color: "#374151",
    marginBottom: 14,
  },
  gmitraSheetSectionTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: "#111827",
    marginBottom: 8,
  },
  gmitraSheetBullet: {
    fontSize: 14,
    lineHeight: 22,
    color: "#4B5563",
    marginBottom: 6,
  },
  gmitraSheetDisclaimer: {
    fontSize: 12,
    lineHeight: 17,
    color: "#9CA3AF",
    marginTop: 14,
  },
  gmitraSheetFooterRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
    marginTop: 4,
  },
  gmitraSheetSecondaryBtn: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 13,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: CX.mint,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  gmitraSheetSecondaryBtnText: {
    fontSize: 15,
    fontWeight: "700",
    color: CX.mint,
  },
  gmitraSheetPrimaryCta: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
  },
  gmitraSheetPrimaryCtaDisabled: {
    opacity: 0.55,
  },
  nonVegBg: { backgroundColor: "#FED7AA" },
  upsellSectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 12,
  },
  upsellSectionIcon: {
    width: 28,
    height: 28,
    borderRadius: 6,
    backgroundColor: "#F3F4F6",
    alignItems: "center",
    justifyContent: "center",
  },
  upsellSectionIconPlus: { position: "absolute", right: 2, bottom: 2 },
  upsellSectionTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    color: "#1C1C1C",
    letterSpacing: -0.2,
  },
  upsellTabScroll: {
    flexGrow: 0,
  },
  upsellTabTrackContent: {
    flexGrow: 1,
  },
  upsellTabTrack: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F1F2F4",
    borderRadius: 999,
    padding: 3,
    gap: 0,
    marginBottom: 12,
  },
  upsellTabTrackFill: {
    flex: 1,
  },
  upsellTabPill: {
    position: "absolute",
    top: 3,
    bottom: 3,
    borderRadius: 999,
    backgroundColor: "#FFFFFF",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  darkUpsellTabPill: {
    backgroundColor: "#3A3A3A",
  },
  upsellTab: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 999,
    minHeight: 32,
    zIndex: 1,
  },
  upsellTabFlex: {
    flex: 1,
    paddingHorizontal: 8,
  },
  upsellTabActive: {
    backgroundColor: "#FFFFFF",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 2,
  },
  upsellTabLabel: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "500",
    color: "#9AA0A6",
  },
  upsellTabLabelActive: {
    color: "#1C1C1C",
    fontWeight: "600",
  },
  upsellEmpty: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  upsellEmptyText: {
    fontSize: 13,
    fontWeight: "500",
    color: "#9AA0A6",
  },
  darkUpsellTabTrack: {
    backgroundColor: "#2A2A2A",
  },
  darkUpsellTabActive: {
    backgroundColor: "#3A3A3A",
  },
  darkUpsellTabLabel: {
    color: "#8B919A",
  },
  darkUpsellTabLabelActive: {
    color: "#F3F4F6",
  },
  upsellScrollWrap: {
    marginHorizontal: -16,
  },
  upsellScrollInner: { overflow: "visible" },
  upsellScrollContent: {
    paddingVertical: 0,
    paddingHorizontal: 16,
    flexGrow: 0,
    alignItems: "flex-start",
  },
  upsellCard: {
    flexShrink: 0,
    marginRight: 0,
    alignItems: "stretch",
    backgroundColor: "transparent",
    padding: 0,
    paddingBottom: 4,
    overflow: "visible",
  },
  upsellCardPressed: { opacity: 0.92 },
  upsellImageWrap: {
    position: "relative",
    backgroundColor: "#F3F4F6",
    overflow: "hidden",
  },
  upsellImage: { width: "100%", height: "100%", resizeMode: "cover", borderRadius: 0 },
  upsellImagePlaceholder: {
    width: "100%",
    height: "100%",
    backgroundColor: "#F3F4F6",
    alignItems: "center",
    justifyContent: "center",
  },
  upsellVegBadge: {
    position: "absolute",
    left: 6,
    bottom: 6,
    width: 15,
    height: 15,
    borderRadius: 3,
    backgroundColor: "#fff",
    borderWidth: 1.5,
    borderColor: "#22C55E",
    alignItems: "center",
    justifyContent: "center",
  },
  upsellNonVegBadge: { borderColor: "#8D4A2B" },
  upsellEggBadge: { borderColor: "#F59E0B" },
  upsellVegDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: "#22C55E" },
  upsellNonVegDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: "#8D4A2B" },
  upsellEggDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: "#F59E0B" },
  upsellAddBtnOnImage: {
    position: "absolute",
    right: 6,
    bottom: 6,
    width: 26,
    height: 26,
    borderRadius: 7,
    backgroundColor: "#111111",
    borderWidth: 2,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.45,
    shadowRadius: 3,
    elevation: 5,
  },
  upsellName: {
    alignSelf: "stretch",
    fontSize: 12,
    fontWeight: "500",
    color: "#1C1C1C",
    marginTop: 8,
    lineHeight: 16,
    textAlign: "left",
  },
  gmCheckoutCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#EFEFEF",
    ...GatiMitraColors.elevationShadow,
  },
  gmSavingsBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#EFF6FF",
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#DBEAFE",
  },
  gmSavingsBannerEmoji: { fontSize: 16 },
  gmSavingsBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: "#2563EB",
    lineHeight: 18,
  },
  gmCardPad: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 12 },
  gmCardPadH: { paddingHorizontal: 14 },
  gmCardDash: {
    marginHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#D1D5DB",
    borderStyle: Platform.OS === "ios" ? "dotted" : "dashed",
  },
  gmEtaLine: {
    fontSize: 14,
    color: GatiMitraColors.textPrimary,
    fontWeight: "500",
    lineHeight: 20,
  },
  gmEtaFlashIcon: { marginTop: 2 },
  gmEtaTextCol: { flex: 1, minWidth: 0 },
  gmEtaBold: { fontWeight: "800", color: GatiMitraColors.emerald },
  scheduledSummaryLine: {
    fontSize: 12,
    fontWeight: "600",
    color: CX.mintDark,
    marginTop: 5,
    lineHeight: 16,
  },
  gmScheduleLine: {
    fontSize: 12,
    fontWeight: "700",
    color: GatiMitraColors.textPrimary,
    marginTop: 6,
    lineHeight: 16,
    textDecorationLine: "underline",
    textDecorationStyle: "dashed",
    textDecorationColor: "#9CA3AF",
  },
  gmAddrBlock: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  gmMetaRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingTop: 12,
    paddingBottom: 12,
  },
  gmMetaTextCol: {
    flex: 1,
    minWidth: 0,
  },
  /** Fixed trailing slot so address / instructions / contact / bill chevrons share one column. */
  gmMetaChevron: {
    width: CHECKOUT_META_CHEVRON_SIZE,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  gmMetaChevronTop: {
    marginTop: 2,
  },
  deliveryAddrTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 4,
  },
  deliveryAddrTitleTextWrap: { flex: 1, minWidth: 0 },
  leaveAtDoorChipBelowAddr: { marginTop: 6, alignSelf: "flex-start" },
  gmAddrChevronHit: {
    justifyContent: "flex-start",
    alignItems: "center",
    alignSelf: "flex-start",
    paddingLeft: 4,
    paddingTop: 2,
  },
  gmAddrRowInner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  gmAddrIcon: {
    marginTop: 2,
  },
  deliveryAddrPre: { fontWeight: "500", color: GatiMitraColors.textPrimary },
  deliveryAddrName: { fontWeight: "800", color: GatiMitraColors.textPrimary },
  gmContactRow: {
    borderTopWidth: 0,
    marginTop: 0,
    marginBottom: 0,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  gmBillHeaderHit: {
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  gmBillHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  gmBillHeaderWithAttach: {
    paddingBottom: 8,
    borderBottomWidth: 0,
  },
  gmBillHeaderContent: { flex: 1, minWidth: 0 },
  gmBillTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  gmBillHeaderMid: { flex: 1, minWidth: 0 },
  gmBillTitleCol: { flex: 1, minWidth: 0 },
  gmBillTitle: { fontSize: 14, fontWeight: "700", color: GatiMitraColors.textPrimary },
  gmBillGatiCashHint: {
    marginTop: 2,
    fontSize: 11,
    fontWeight: "600",
    color: GatiMitraColors.splashMint,
  },
  gmBillSub: { fontSize: 11, color: GatiMitraColors.textSecondary, marginTop: 2 },
  gmBillPendingWallet: {
    fontSize: 11,
    fontWeight: "600",
    color: GatiMitraColors.splashMint,
    marginTop: 3,
  },
  gmBillHeaderRight: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  gmBillPriceCluster: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    justifyContent: "flex-end",
    flexShrink: 1,
  },
  gmBillStrike: {
    fontSize: 13,
    fontWeight: "600",
    color: "#9CA3AF",
    textDecorationLine: "line-through",
  },
  gmBillFinal: { fontSize: 16, fontWeight: "800", color: GatiMitraColors.textPrimary },
  gmSavedPill: {
    backgroundColor: "#DBEAFE",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  gmSavedPillText: { fontSize: 11, fontWeight: "700", color: "#2563EB" },
  gmGoldAttach: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: CX.mintSoft,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
  },
  gmFreeDeliveryProgress: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#FDF2F8",
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#FBCFE8",
  },
  darkGmFreeDeliveryProgress: {
    backgroundColor: "#2A1F24",
    borderTopColor: "#3F3F46",
  },
  gmFreeDeliveryProgressText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "700",
    color: "#9D174D",
    lineHeight: 18,
  },
  darkGmFreeDeliveryProgressText: {
    color: "#F9A8D4",
  },
  gmFreeDeliveryAddBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "#DB2777",
    backgroundColor: "#FFFFFF",
    minWidth: 64,
    alignItems: "center",
  },
  darkGmFreeDeliveryAddBtn: {
    borderColor: "#F9A8D4",
    backgroundColor: "#1C1216",
  },
  gmFreeDeliveryAddBtnDisabled: {
    opacity: 0.45,
  },
  gmFreeDeliveryAddBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#DB2777",
    letterSpacing: 0.3,
  },
  darkGmFreeDeliveryAddBtnText: {
    color: "#F9A8D4",
  },
  gmGoldPointerShell: {
    position: "absolute",
    top: -9,
    left: 16,
    width: 18,
    height: 10,
  },
  gmGoldPointerBorder: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    borderLeftWidth: 9,
    borderRightWidth: 9,
    borderBottomWidth: 10,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: CX.mintBorder,
  },
  gmGoldPointerFill: {
    position: "absolute",
    top: 1,
    left: 1,
    width: 0,
    height: 0,
    borderLeftWidth: 8,
    borderRightWidth: 8,
    borderBottomWidth: 9,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: CX.mintSoft,
  },
  gmGoldCrownRing: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: CX.mintDark,
    alignItems: "center",
    justifyContent: "center",
  },
  gmGoldTextCol: { flex: 1, minWidth: 0 },
  gmGoldTitle: { fontSize: 13, fontWeight: "800", color: CX.mintDark, lineHeight: 17 },
  gmGoldSub: { fontSize: 11, color: GatiMitraColors.textSecondary, marginTop: 2, lineHeight: 15 },
  gmGoldAddBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: CX.mint,
    backgroundColor: "#FFFFFF",
    minWidth: 72,
    alignItems: "center",
  },
  gmGoldAddBtnApplied: {
    borderColor: CX.mint,
    backgroundColor: CX.mint,
  },
  gmGoldAddBtnText: {
    fontSize: 11,
    fontWeight: "800",
    color: CX.mint,
    textAlign: "center",
  },
  gmGoldAddBtnTextApplied: {
    color: "#FFFFFF",
  },
  deliveryEtaRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  weatherEtaImpact: { fontSize: 11, color: GatiMitraColors.splashMint, fontWeight: "600", marginTop: 2 },
  deliveryEtaText: { fontSize: 14, fontWeight: "700", color: GatiMitraColors.emerald },
  scheduleRow: { flexDirection: "row", alignItems: "center", marginBottom: 8 },
  scheduleText: { flex: 1, fontSize: 12, color: GatiMitraColors.textSecondary },
  deliveryDivider: { height: 1, backgroundColor: GatiMitraColors.border, marginVertical: 8 },
  deliveryAddrRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 8,
    borderRadius: 12,
    marginHorizontal: -4,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  deliveryAddrRowPressed: {
    opacity: 0.92,
    backgroundColor: "rgba(20, 184, 166, 0.06)",
  },
  deliveryAddrTextWrap: { flex: 1, minWidth: 0, flexShrink: 1 },
  deliveryAddrLabel: { fontSize: 14, fontWeight: "400", color: GatiMitraColors.textPrimary },
  deliveryAddrSub: {
    fontSize: 12,
    color: GatiMitraColors.textSecondary,
    marginTop: 2,
    lineHeight: 17,
    flexShrink: 1,
  },
  leaveAtDoorChip: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  leaveAtDoorChipText: { fontSize: 11, color: GatiMitraColors.emerald, fontWeight: "600" },
  changeAddressCta: { fontSize: 12, color: CX.mint, marginTop: 2, fontWeight: "600" },
  leaveAtDoorRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  leaveAtDoorLabel: { fontSize: 14, color: GatiMitraColors.textPrimary },
  couponRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: GatiMitraColors.cardSurface,
    borderRadius: CARD_RADIUS,
    padding: SPACING,
    gap: 12,
    ...GatiMitraColors.elevationShadow,
  },
  couponRowText: { flex: 1, fontSize: 14, fontWeight: "600", color: GatiMitraColors.textPrimary },
  appliedCouponWrap: { flex: 1 },
  appliedCouponText: { fontSize: 14, fontWeight: "600", color: GatiMitraColors.emerald },
  billSummaryHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  billSummaryHeaderRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  billSummaryTotal: { fontSize: 16, fontWeight: "800", color: GatiMitraColors.textPrimary },
  billSummarySheetScroll: { paddingBottom: 24, paddingTop: 2 },
  billSheetSectionLabelWrap: { marginBottom: 10 },
  billSheetSectionLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: "#64748B",
    letterSpacing: 1.2,
  },
  billSheetItemTotalRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  billValueStrike: {
    fontSize: 13,
    fontWeight: "500",
    color: "#94A3B8",
    textDecorationLine: "line-through",
  },
  billSheetNetAfterDiscount: { fontSize: 15, fontWeight: "800", color: GatiMitraColors.textPrimary },
  billSheetToPayRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 14,
    marginTop: 2,
  },
  billSheetToPayLabel: { fontSize: 17, fontWeight: "800", color: "#0F172A" },
  billSheetToPayValue: { fontSize: 21, fontWeight: "800", color: "#0F172A" },
  billSheetSavingsBanner: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#E0F2FE",
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#BAE6FD",
  },
  billSheetSavingsEmoji: { fontSize: 18 },
  billSheetSavingsText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    color: "#0369A1",
    lineHeight: 20,
  },
  billSheetEmpty: {
    fontSize: 14,
    color: GatiMitraColors.textSecondary,
    lineHeight: 21,
    paddingVertical: 24,
    textAlign: "center",
  },
  billErrorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
  },
  billErrorText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: "#4B5563",
    lineHeight: 17,
  },
  billErrorRetryBtn: {
    minWidth: 68,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1.2,
    borderColor: "#DC2626",
    backgroundColor: "#FEF2F2",
  },
  darkBillErrorRetryBtn: {
    borderColor: "#FCA5A5",
    backgroundColor: "rgba(252, 165, 165, 0.12)",
  },
  billErrorRetryText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#DC2626",
    letterSpacing: 0.4,
  },
  darkBillErrorRetryText: { color: "#FCA5A5" },
  billSkeletonWrap: { gap: 12 },
  billSkeletonLine: { height: 18, borderRadius: 8 },
  billSkeletonLast: { width: "60%" },
  billSkeletonLastLine: { height: 18, borderRadius: 8, width: "60%" },
  billRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 6 },
  billRowLabelWithInfo: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  billLabel: { fontSize: 13, color: GatiMitraColors.textSecondary },
  gstModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    justifyContent: "center",
    paddingHorizontal: SPACING,
    position: "relative",
  },
  gstModalCard: {
    maxHeight: "78%",
    backgroundColor: "#fff",
    borderRadius: 16,
    padding: SPACING + 2,
    ...GatiMitraColors.elevationShadow,
  },
  gstModalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  gstModalTitle: { fontSize: 17, fontWeight: "800", color: GatiMitraColors.textPrimary, flex: 1 },
  gstModalSubtitle: { fontSize: 12, color: GatiMitraColors.textSecondary, marginTop: 6, marginBottom: 12 },
  gstModalScroll: { maxHeight: 360 },
  gstModalLine: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingVertical: 8,
    gap: 12,
  },
  gstModalLineLeft: { flex: 1, minWidth: 0 },
  gstModalLineLabel: { fontSize: 13, fontWeight: "600", color: GatiMitraColors.textPrimary },
  gstModalLineSub: { fontSize: 11, color: GatiMitraColors.textSecondary, marginTop: 4, lineHeight: 16 },
  gstModalLineValue: { fontSize: 13, fontWeight: "700", color: GatiMitraColors.textPrimary },
  gstModalDivider: { height: 1, backgroundColor: GatiMitraColors.border, marginVertical: 4 },
  gstModalTotalLabel: { fontSize: 14, fontWeight: "800", color: GatiMitraColors.textPrimary },
  gstModalTotalValue: { fontSize: 14, fontWeight: "800", color: GatiMitraColors.textPrimary },
  billValue: { fontSize: 13, color: GatiMitraColors.textPrimary },
  billValueBold: { fontWeight: "800", fontSize: 15 },
  billValueGreen: { color: GatiMitraColors.emerald, fontWeight: "600" },
  billDivider: { height: 1, backgroundColor: GatiMitraColors.border, marginVertical: 8 },
  /** Inline GST breakdown panel revealed when the user taps the "i" chip on a bill row. */
  billBreakdownPanel: {
    backgroundColor: "#F8FAFC",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: -2,
    marginBottom: 6,
    marginLeft: 12,
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  billBreakdownRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 3,
  },
  billBreakdownLabel: { fontSize: 12, color: GatiMitraColors.textSecondary },
  billBreakdownValue: { fontSize: 12, color: GatiMitraColors.textPrimary, fontWeight: "600" },
  billBreakdownTotalRow: {
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
  },
  billBreakdownTotalLabel: { fontSize: 12, fontWeight: "700", color: GatiMitraColors.textPrimary },
  billBreakdownTotalValue: { fontSize: 12, fontWeight: "800", color: GatiMitraColors.textPrimary },
  billBreakdownNote: {
    marginTop: 6,
    fontSize: 11,
    fontStyle: "italic",
    color: GatiMitraColors.textSecondary,
  },
  contributionTitle: { fontSize: 15, fontWeight: "700", color: GatiMitraColors.textPrimary },
  contributionSub: { fontSize: 12, color: GatiMitraColors.textSecondary, marginTop: 4 },
  donationRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  // GatiMitra-style compact donation / tip card (banner + horizontal pill row)
  donationCompactCard: {
    backgroundColor: "#fff",
    borderRadius: CARD_RADIUS,
    padding: 12,
    borderWidth: 1,
    borderColor: GatiMitraColors.border,
    overflow: "hidden",
  },
  donationCompactBanner: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#E0F2FE",
    borderRadius: 12,
    padding: 10,
    marginBottom: 10,
    marginHorizontal: -12,
    marginTop: -12,
    paddingHorizontal: 14,
  },
  donationCompactBannerTextWrap: { flex: 1, minWidth: 0 },
  donationCompactTitle: { fontSize: 13, fontWeight: "600", color: GatiMitraColors.textPrimary },
  donationCompactBrand: { fontSize: 15, fontWeight: "800", color: GatiMitraColors.textPrimary, marginTop: 2 },
  donationCompactIllustration: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
  },
  donationCompactSubtitle: {
    fontSize: 13,
    fontWeight: "600",
    color: GatiMitraColors.textPrimary,
    marginBottom: 8,
  },
  donationCompactPillRow: { flexDirection: "row", gap: 7, flexWrap: "wrap" },
  donationCompactPill: {
    flex: 1,
    minWidth: 60,
    paddingVertical: 9,
    paddingHorizontal: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: GatiMitraColors.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#fff",
    position: "relative",
  },
  donationCompactPillActive: {
    borderColor: CX.mint,
    backgroundColor: CX.mintSoft,
    borderWidth: 2,
  },
  donationCompactPillText: {
    fontSize: 13,
    fontWeight: "700",
    color: GatiMitraColors.textPrimary,
  },
  donationCompactPillTextActive: { color: CX.mint },
  tipSliderCard: {
    backgroundColor: "#fff",
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E8E8E8",
    shadowColor: "#0f172a",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  tipHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 4,
    marginBottom: 2,
  },
  tipHeaderTextCol: { flex: 1, minWidth: 0 },
  tipTitleRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  tipSliderHeading: { fontSize: 14, fontWeight: "800", color: "#111827" },
  tipSliderLead: { fontSize: 10, color: "#6B7280", marginTop: 1, lineHeight: 13 },
  tipSliderLeadBold: { fontSize: 10, color: "#374151", marginTop: 1, lineHeight: 13 },
  tipSliderLead100: { fontWeight: "800", color: "#111827" },
  tipHeroArt: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    marginTop: 0,
  },
  tipHeroArtCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#F0FDF4",
    borderWidth: 1,
    borderColor: "#DCFCE7",
    alignItems: "center",
    justifyContent: "center",
  },
  tipHeroHeartBadge: {
    position: "absolute",
    top: 0,
    right: 2,
    backgroundColor: "#fff",
    borderRadius: 6,
    padding: 1,
  },
  tipSparkleA: { position: "absolute", top: 0, right: 0 },
  tipSparkleB: { position: "absolute", bottom: 4, left: -2 },
  tipSelectedRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 4,
    marginBottom: 2,
  },
  tipSelectedLabel: { fontSize: 10, fontWeight: "600", color: "#6B7280" },
  tipSelectedBadge: {
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    minWidth: 44,
    alignItems: "center",
  },
  tipSelectedValue: { fontSize: 13, fontWeight: "800", color: CX.mintDark },
  tipSliderBlock: { marginTop: 0, marginBottom: 0 },
  tipSliderTrackMeasure: {
    width: "100%",
    minHeight: 28,
    justifyContent: "center",
    paddingVertical: 0,
  },
  tipSliderTrackPressable: {
    height: 28,
    width: "100%",
    justifyContent: "center",
    position: "relative",
  },
  tipSliderTrackBg: {
    height: 7,
    width: "100%",
    borderRadius: 4,
    backgroundColor: "#DCFCE7",
    overflow: "hidden",
    position: "relative",
  },
  tipSliderFill: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 4,
    backgroundColor: CX.mint,
  },
  tipSliderThumb: {
    position: "absolute",
    top: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "#FFFFFF",
    borderWidth: 2,
    borderColor: CX.mint,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 1,
    elevation: 2,
  },
  tipSliderLabelsRow: {
    position: "relative",
    width: "100%",
    height: 18,
    marginTop: 4,
  },
  tipSliderLabelHitAbs: {
    position: "absolute",
    top: 0,
    paddingVertical: 2,
    minWidth: 28,
    alignItems: "center",
  },
  tipSliderLabel: { fontSize: 11, fontWeight: "600", color: "#94A3B8", textAlign: "center" },
  tipSliderLabelActive: { color: CX.mintDark, fontWeight: "800" },
  donationMealBadge: {
    position: "absolute",
    top: -6,
    fontSize: 8,
    fontWeight: "800",
    color: "#fff",
    backgroundColor: CX.mint,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    overflow: "hidden",
    letterSpacing: 0.3,
  },
  feedingIndiaCard: {
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    backgroundColor: "#FFFFFF",
    shadowColor: "#0f172a",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  feedingIndiaHero: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    overflow: "hidden",
  },
  feedingIndiaHeroDecor: {
    ...StyleSheet.absoluteFillObject,
  },
  feedingWaveBlob: {
    position: "absolute",
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: "rgba(255,255,255,0.38)",
    top: -36,
    left: -48,
  },
  feedingWaveBlobB: {
    position: "absolute",
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: "rgba(255,255,255,0.22)",
    top: 8,
    right: -28,
  },
  feedingIndiaHeroTextWrap: { flex: 1, minWidth: 0, zIndex: 1, paddingRight: 6 },
  feedingIndiaTitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  feedingIndiaTitleTextBlock: { flex: 1, minWidth: 0 },
  feedingIndiaHeadline: { lineHeight: 20 },
  feedingIndiaJoin: { fontSize: 13, fontWeight: "600", color: "#1E293B" },
  feedingIndiaBrand: { fontSize: 14, fontWeight: "800", color: "#0F172A" },
  feedingIndiaHeart: { fontSize: 14, color: "#EF4444" },
  feedingIndiaInfoHit: { padding: 2, marginTop: -2 },
  feedingIndiaTagline: {
    fontSize: 11,
    fontWeight: "500",
    color: "#475569",
    marginTop: 4,
    lineHeight: 15,
  },
  feedingIndiaArt: {
    width: 72,
    height: 58,
    marginLeft: 0,
    marginTop: -2,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
    backgroundColor: "transparent",
  },
  feedingIndiaArtImage: {
    width: 68,
    height: 54,
    backgroundColor: "transparent",
  },
  feedingIndiaWhite: {
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
  },
  feedingIndiaDonateLineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 8,
  },
  feedingIndiaDonateLine: { fontSize: 13, fontWeight: "500", color: "#334155", flex: 1 },
  feedingIndiaDonateBold: { fontWeight: "800", color: "#0F172A" },
  feedingInrRowOuter: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
  },
  feedingInrPresetsGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  feedingInrPresetBox: {
    width: 48,
    height: 38,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  feedingInrPresetBoxActive: {
    borderColor: CX.mint,
    borderWidth: 2,
    backgroundColor: "#FFFFFF",
  },
  feedingInrPresetAmt: { fontSize: 13, fontWeight: "700", color: "#111827" },
  feedingInrCustomSlot: {
    flexShrink: 0,
    marginLeft: "auto",
  },
  feedingInrCustomTrigger: {
    minWidth: 76,
    height: 46,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  feedingInrCustomCompact: {
    height: 46,
    minWidth: 88,
    maxWidth: 104,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    backgroundColor: "#FFFFFF",
    justifyContent: "center",
  },
  feedingInrCustomCompactActive: {
    borderColor: CX.mint,
    borderWidth: 2,
  },
  feedingInrCustomInnerCompact: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 2,
  },
  feedingInrRupeeCompact: { fontSize: 14, fontWeight: "800", color: "#111827", paddingBottom: 2 },
  feedingInrInputUnderlineWrapCompact: {
    minWidth: 32,
    maxWidth: 52,
  },
  feedingInrCustomInputCompact: {
    fontSize: 14,
    fontWeight: "700",
    color: "#111827",
    paddingVertical: 0,
    paddingHorizontal: 0,
    margin: 0,
    textAlign: "center",
    minHeight: 20,
    ...Platform.select({ android: { paddingVertical: 0 } }),
  },
  feedingInrAmtActive: { color: CX.mintDark, fontWeight: "800" },
  feedingInrCustomUnderline: {
    height: 2,
    backgroundColor: CX.mint,
    borderRadius: 1,
    marginTop: 1,
  },
  feedingDonationConfirmRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
  },
  feedingDonationConfirmText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "500",
    color: "#111827",
  },
  feedingDonationClearText: {
    fontSize: 12,
    fontWeight: "700",
    color: CX.mint,
  },
  communitySheetScrollContent: {
    paddingBottom: 12,
  },
  communitySheetHero: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 14,
    marginBottom: 16,
  },
  communitySheetHeroRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  communitySheetHeroText: {
    flex: 1,
    minWidth: 0,
    paddingRight: 4,
  },
  communitySheetTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: "#0F172A",
    lineHeight: 24,
  },
  communitySheetSub: {
    marginTop: 8,
    fontSize: 13,
    fontWeight: "500",
    color: "#475569",
    lineHeight: 19,
  },
  communitySheetHeroIcons: {
    gap: 8,
    paddingTop: 2,
  },
  communitySheetIconBubble: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.95)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(45, 181, 160, 0.22)",
  },
  communityImpactDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 14,
  },
  communityImpactRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "#CBD5E1",
  },
  communityImpactDividerLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: "#64748B",
    letterSpacing: 1.2,
  },
  communityImpactRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 16,
  },
  communityImpactCol: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: 12,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  communityImpactEmoji: { fontSize: 22, marginBottom: 6 },
  communityImpactLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: "#334155",
    textAlign: "center",
    lineHeight: 15,
  },
  communitySheetFinePrint: {
    fontSize: 11,
    fontWeight: "500",
    color: "#94A3B8",
    lineHeight: 16,
  },
  communitySheetCtaWrap: {
    marginTop: 4,
  },
  communitySheetCta: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  communitySheetCtaText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#FFFFFF",
  },
  checkoutReceiverRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
  },
  checkoutReceiverTextCol: {
    flex: 1,
    minWidth: 0,
  },
  checkoutReceiverText: {
    fontSize: 14,
    fontWeight: "600",
    color: GatiMitraColors.textPrimary,
  },
  checkoutReceiverHint: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: "500",
    color: "#B45309",
  },
  receiverSheetCard: { paddingTop: 8 },
  receiverSheetAddr: {
    fontSize: 12,
    color: "#6B7280",
    lineHeight: 17,
    marginBottom: 16,
  },
  receiverFieldLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: "#64748B",
    marginBottom: 6,
  },
  receiverInputRow: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#E5E7EB",
    borderRadius: 10,
    paddingHorizontal: 10,
    marginBottom: 14,
    backgroundColor: "#FAFAFA",
  },
  receiverTextInput: {
    flex: 1,
    fontSize: 15,
    color: "#111827",
    paddingVertical: 12,
    minHeight: 48,
  },
  receiverInputIconBtn: { padding: 4 },
  receiverSubmitBtn: {
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  receiverSubmitBtnText: { fontSize: 16, fontWeight: "800", color: "#FFFFFF" },
  // Compact tip header (small icon + 2-line text — no big icon wrap, no "Choose amount" line)
  tipCompactHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  tipCompactHeaderTextWrap: { flex: 1, minWidth: 0 },
  tipCompactTitle: { fontSize: 14, fontWeight: "700", color: GatiMitraColors.textPrimary },
  tipCompactSub: { fontSize: 11, color: GatiMitraColors.textSecondary, marginTop: 1 },
  // "Add instructions for delivery partner" - underlined link chip (GatiMitra style)
  leaveAtDoorChipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 9,
  },
  leaveAtDoorChipRowText: {
    flex: 1,
    fontSize: 13,
    color: GatiMitraColors.textPrimary,
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
  },
  instructionPartnerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 10,
    paddingBottom: 12,
  },
  instructionPartnerTextCol: { flex: 1, minWidth: 0 },
  instructionPartnerTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: GatiMitraColors.textPrimary,
  },
  instructionPartnerSummary: {
    fontSize: 12,
    color: GatiMitraColors.textSecondary,
    marginTop: 3,
    lineHeight: 16,
  },
  scheduleSheetTitle: {
    fontSize: 17,
    fontWeight: "800",
    color: "#111827",
    marginBottom: 14,
  },
  scheduleTabRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    paddingBottom: 2,
    gap: 4,
  },
  scheduleTabHit: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    minWidth: 76,
    alignItems: "center",
  },
  scheduleTabLine1: { fontSize: 13, fontWeight: "600", color: "#9CA3AF" },
  scheduleTabLine1On: { fontSize: 13, fontWeight: "800", color: "#111827" },
  scheduleTabLine2: { fontSize: 11, fontWeight: "500", color: "#9CA3AF", marginTop: 2 },
  scheduleTabLine2On: { fontSize: 11, fontWeight: "600", color: "#4B5563" },
  scheduleTabUnderline: {
    alignSelf: "stretch",
    height: 3,
    borderRadius: 2,
    marginTop: 8,
  },
  scheduleTabUnderlineOn: { backgroundColor: CX.mint },
  scheduleTabUnderlineOff: { backgroundColor: "transparent" },
  scheduleSlotScroll: { maxHeight: 260, marginTop: 4 },
  scheduleSlotScrollContent: { paddingBottom: 12 },
  scheduleSlotRow: {
    paddingVertical: 13,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginBottom: 8,
    alignItems: "center",
  },
  scheduleSlotRowOn: { backgroundColor: "#F3F4F6" },
  scheduleSlotText: { fontSize: 15, fontWeight: "500", color: "#9CA3AF", textAlign: "center" },
  scheduleSlotTextOn: { fontSize: 15, fontWeight: "800", color: "#111827" },
  scheduleConfirmBtn: {
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
  },
  scheduleConfirmBtnText: { fontSize: 16, fontWeight: "800", color: "#FFFFFF" },
  instructionSheetCard: {
    maxHeight: 560,
  },
  instructionSheetCloseWrap: { alignItems: "center", marginBottom: 10 },
  instructionSheetCloseRing: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#111827",
    alignItems: "center",
    justifyContent: "center",
  },
  instructionSheetTitle: {
    fontSize: 17,
    fontWeight: "800",
    color: "#111827",
    marginBottom: 8,
  },
  instructionSheetAddr: {
    fontSize: 12,
    color: "#6B7280",
    lineHeight: 17,
    marginBottom: 12,
  },
  instructionNoteInput: {
    borderWidth: 1,
    borderColor: "#E5E7EB",
    borderRadius: 12,
    minHeight: 72,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#111827",
    marginBottom: 12,
  },
  instructionSheetScroll: { maxHeight: 320 },
  instructionVoiceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginBottom: 14,
    backgroundColor: "#FAFAFA",
  },
  instructionVoiceHint: {
    flex: 1,
    fontSize: 13,
    color: "#6B7280",
  },
  instructionVoiceHintDisabled: {
    flex: 1,
    fontSize: 13,
    color: "#9CA3AF",
  },
  instructionComingSoon: {
    fontSize: 10,
    fontWeight: "700",
    color: "#9CA3AF",
    backgroundColor: "#F3F4F6",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    overflow: "hidden",
  },
  instructionDisabledBlock: { opacity: 0.42 },
  instructionDisabledLabel: { opacity: 0.55 },
  instructionImageLabel: { fontSize: 11, color: "#9CA3AF", marginBottom: 6 },
  instructionImageDashed: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#D1D5DB",
    borderRadius: 12,
    paddingVertical: 18,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginBottom: 6,
  },
  instructionImageCta: { fontSize: 14, fontWeight: "700", color: CX.mint },
  instructionImageCtaDisabled: { fontSize: 14, fontWeight: "700", color: "#9CA3AF" },
  instructionImageHelp: { fontSize: 11, color: "#9CA3AF", marginBottom: 4, lineHeight: 15 },
  instrCheckLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#E5E7EB",
  },
  instrCheckLineLast: { borderBottomWidth: 0 },
  instrCheckLeft: { flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 0 },
  instrCheckLabel: { fontSize: 14, fontWeight: "500", color: "#111827", flex: 1 },
  instrCheckBox: {
    width: 24,
    height: 24,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: CX.mint,
    alignItems: "center",
    justifyContent: "center",
  },
  instrCheckBoxOn: { backgroundColor: CX.mint, borderColor: CX.mint },
  instructionSaveBtnFull: {
    marginTop: 12,
    backgroundColor: CX.mint,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  instructionSaveBtnFullText: { fontSize: 16, fontWeight: "800", color: "#FFFFFF" },
  addressSelectSheetCard: {
    paddingHorizontal: 18,
    paddingTop: 4,
  },
  addressSelectCloseWrap: {
    alignItems: "center",
    marginTop: -18,
    marginBottom: 14,
    zIndex: 4,
  },
  addressSelectCloseRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#111111",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 6,
  },
  addressSelectSheetTitle: {
    fontSize: 19,
    fontWeight: "800",
    color: "#111827",
    marginBottom: 14,
    letterSpacing: -0.3,
  },
  addressSelectActionPanel: {
    backgroundColor: "#FFFFFF",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    marginBottom: 10,
    overflow: "hidden",
  },
  addressSelectActionPanelInScroll: {
    marginBottom: 0,
  },
  addressSelectActionHit: {
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#E8ECF0",
  },
  addressSelectActionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  addressSelectActionRowLast: { borderBottomWidth: 0 },
  addressSelectActionRowSelected: {
    backgroundColor: "#F0FDFA",
  },
  addressSelectActionRowUnavailable: {
    backgroundColor: "#FAFAFA",
  },
  addressSelectActionLeft: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    flex: 1,
    minWidth: 0,
  },
  addressSelectActionTextCol: { flex: 1, minWidth: 0 },
  addressSelectActionTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#111827",
    lineHeight: 20,
  },
  addressSelectActionSub: {
    fontSize: 12,
    color: "#4B5563",
    marginTop: 4,
    lineHeight: 17,
  },
  addressSelectActionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "#9CA3AF",
    marginTop: 2,
    lineHeight: 14,
    textTransform: "uppercase",
    letterSpacing: 0.3,
  },
  addressSelectActionDist: {
    fontSize: 10,
    fontWeight: "600",
    color: "#9CA3AF",
    marginTop: 4,
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  addressSelectOutOfZonePill: {
    alignSelf: "flex-start",
    backgroundColor: "#FEE2E2",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#FECACA",
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginBottom: 5,
  },
  addressSelectOutOfZonePillText: {
    fontSize: 9,
    fontWeight: "800",
    color: "#DC2626",
    letterSpacing: 0.5,
  },
  addressSelectSelectedPill: {
    backgroundColor: CX.mint,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  addressSelectSelectedPillText: {
    fontSize: 9,
    fontWeight: "800",
    color: "#FFFFFF",
    letterSpacing: 0.4,
  },
  addressSelectSectionLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: "#8CA3C4",
    letterSpacing: 1.1,
    marginTop: 10,
    marginBottom: 8,
  },
  addressSelectLoading: { paddingVertical: 28, alignItems: "center" },
  addressSelectEmpty: {
    fontSize: 13,
    color: "#6B7280",
    lineHeight: 20,
    marginTop: 4,
    marginBottom: 8,
  },
  addressSelectScroll: { flexGrow: 0 },
  addressSelectScrollContent: { flexGrow: 0, paddingBottom: 0 },
  donationCard: {
    backgroundColor: GatiMitraColors.cardSurface,
    borderRadius: CARD_RADIUS,
    padding: 12,
    borderWidth: 1,
    borderColor: GatiMitraColors.border,
    borderLeftWidth: 4,
    borderLeftColor: GatiMitraColors.emerald,
    overflow: "hidden",
    ...GatiMitraColors.elevationShadow,
  },
  donationCardHeader: { flexDirection: "row", alignItems: "flex-start", marginBottom: 0 },
  donationIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: GatiMitraColors.mintSoft,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  donationCardTitleWrap: { flex: 1, minWidth: 0 },
  donationCardTitle: { fontSize: 15, fontWeight: "700", color: GatiMitraColors.textPrimary },
  donationCardSub: { fontSize: 12, color: GatiMitraColors.textSecondary, marginTop: 3 },
  donationBoxLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: GatiMitraColors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.4,
    marginTop: 12,
    marginBottom: 7,
  },
  donationSuggestRow: { flexDirection: "row", flexWrap: "wrap", gap: 9, marginTop: 0 },
  donationAmountBox: {
    minWidth: 54,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: "#F3F4F6",
    borderWidth: 2,
    borderColor: "#D1D5DB",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 2,
  },
  donationAmountBoxActive: {
    backgroundColor: GatiMitraColors.mintSoft,
    borderColor: CX.mint,
    borderWidth: 2,
  },
  donationAmountBoxText: { fontSize: 14, fontWeight: "700", color: GatiMitraColors.textPrimary },
  donationAmountBoxTextActive: { color: CX.mint, fontWeight: "800" },
  donationChip: {
    minWidth: 48,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: GatiMitraColors.softBackground,
    borderWidth: 1.5,
    borderColor: GatiMitraColors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  donationChipActive: { backgroundColor: GatiMitraColors.mintSoft, borderColor: CX.mint },
  donationChipText: { fontSize: 13, fontWeight: "600", color: GatiMitraColors.textPrimary },
  donationChipTextActive: { color: CX.mint, fontWeight: "700" },
  donationInputRow: { marginTop: 10 },
  donationInput: {
    borderWidth: 2,
    borderColor: GatiMitraColors.border,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontSize: 14,
    color: GatiMitraColors.textPrimary,
    backgroundColor: "#fff",
  },
  tipCard: {
    backgroundColor: GatiMitraColors.cardSurface,
    borderRadius: CARD_RADIUS,
    padding: 12,
    borderWidth: 1,
    borderColor: GatiMitraColors.border,
    borderLeftWidth: 4,
    borderLeftColor: GatiMitraColors.emerald,
    overflow: "hidden",
    ...GatiMitraColors.elevationShadow,
  },
  tipCardHeader: { flexDirection: "row", alignItems: "flex-start" },
  tipIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: GatiMitraColors.warningAmberBg,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  tipCardTitleWrap: { flex: 1, minWidth: 0 },
  tipCardTitle: { fontSize: 15, fontWeight: "700", color: GatiMitraColors.textPrimary },
  tipCardSub: { fontSize: 12, color: GatiMitraColors.textSecondary, marginTop: 3 },
  tipBoxLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: GatiMitraColors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.4,
    marginTop: 12,
    marginBottom: 7,
  },
  tipAmountBoxRow: { flexDirection: "row", flexWrap: "wrap", gap: 9 },
  tipAmountBox: {
    minWidth: 52,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: "#F3F4F6",
    borderWidth: 2,
    borderColor: "#D1D5DB",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 2,
  },
  tipAmountBoxActive: {
    backgroundColor: GatiMitraColors.warningAmberBg,
    borderColor: GatiMitraColors.warmOrange,
    borderWidth: 2,
  },
  tipAmountBoxText: { fontSize: 13, fontWeight: "700", color: GatiMitraColors.textPrimary },
  tipAmountBoxTextActive: { color: GatiMitraColors.warmOrange, fontWeight: "800" },
  tipChips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  tipChip: {
    minWidth: 48,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: GatiMitraColors.softBackground,
    borderWidth: 1.5,
    borderColor: GatiMitraColors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  tipChipPressed: { opacity: 0.9 },
  tipChipActive: { backgroundColor: CX.mint, borderColor: CX.mint },
  tipChipText: { fontSize: 13, fontWeight: "600", color: GatiMitraColors.textPrimary },
  tipChipTextActive: { color: "#fff" },
  customTipInput: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: GatiMitraColors.border,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    fontSize: 14,
    color: GatiMitraColors.textPrimary,
  },
  paymentSheetOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "flex-end",
    zIndex: 100,
  },
  paymentSheet: {
    backgroundColor: GatiMitraColors.cardSurface,
    borderTopLeftRadius: CARD_RADIUS,
    borderTopRightRadius: CARD_RADIUS,
    padding: SPACING,
    paddingTop: 18,
  },
  paymentSheetTitle: { fontSize: 17, fontWeight: "700", color: GatiMitraColors.textPrimary, marginBottom: 5 },
  paymentSheetSubtitle: { fontSize: 12, color: GatiMitraColors.textSecondary, marginBottom: SPACING },
  paymentOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: GatiMitraColors.border,
  },
  paymentOptionActive: { backgroundColor: GatiMitraColors.mintSoft },
  paymentOptionText: { fontSize: 15, fontWeight: "600", color: GatiMitraColors.textPrimary },
  simulatedPaymentSheet: { maxWidth: 320 },
  simulatedPaymentOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    alignItems: "center",
    zIndex: 100,
    paddingHorizontal: 20,
  },
  simulatedPaymentCardWrap: { width: "100%", maxWidth: 320 },
  simulatedPaymentCard: {
    backgroundColor: GatiMitraColors.cardSurface,
    borderRadius: 18,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 16,
    ...GatiMitraColors.elevationShadow,
    shadowRadius: 14,
    elevation: 5,
  },
  simulatedPaymentIconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: GatiMitraColors.mintSoft,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginBottom: 14,
  },
  simulatedPaymentTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: GatiMitraColors.textPrimary,
    textAlign: "center",
    marginBottom: 6,
  },
  simulatedPaymentDevBadge: {
    alignSelf: "center",
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: "rgba(0,0,0,0.06)",
    marginBottom: 10,
  },
  simulatedPaymentDevBadgeText: {
    fontSize: 11,
    fontWeight: "600",
    color: GatiMitraColors.textSecondary,
    letterSpacing: 0.3,
  },
  simulatedPaymentSubtitle: {
    fontSize: 13,
    color: GatiMitraColors.textSecondary,
    textAlign: "center",
    lineHeight: 18,
    marginBottom: SPACING * 1.5,
  },
  simulatedAmountRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: SPACING * 1.5,
    paddingVertical: 14,
    paddingHorizontal: 16,
    backgroundColor: GatiMitraColors.mintSoft,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(5, 150, 105, 0.12)",
  },
  simulatedAmountLabel: { fontSize: 14, color: GatiMitraColors.textSecondary, fontWeight: "500" },
  simulatedAmountValue: { fontSize: 20, fontWeight: "700", color: GatiMitraColors.textPrimary },
  simulatedConfirmBtn: {
    backgroundColor: CX.mint,
    paddingVertical: 14,
    borderRadius: 14,
    marginBottom: 8,
  },
  simulatedConfirmBtnRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  simulatedConfirmBtnText: { fontSize: 16, fontWeight: "700", color: "#fff" },
  simulatedFailBtn: {
    backgroundColor: "#FEF2F2",
    borderWidth: 1.5,
    borderColor: "#dc2626",
    paddingVertical: 14,
    borderRadius: 14,
    marginBottom: 4,
  },
  simulatedFailBtnRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  simulatedFailBtnText: { fontSize: 16, fontWeight: "700", color: "#dc2626" },
  simulatedBtnDisabled: { opacity: 0.55 },
  simulatedCancelBtn: { paddingVertical: 12, alignItems: "center" },
  simulatedCancelBtnText: { fontSize: 15, color: GatiMitraColors.textSecondary, fontWeight: "500" },
  gatiCashWalletBarWrap: {
    marginHorizontal: -CHECKOUT_PAGE_H_MARGIN,
    marginBottom: 0,
    borderBottomWidth: 0,
    overflow: "visible",
    zIndex: 60,
  },
  fixedBottom: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: CHECKOUT_PAGE_H_MARGIN,
    paddingTop: 6,
    backgroundColor: "#F2F2F2",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#E5E7EB",
    zIndex: 50,
    overflow: "visible",
    flexGrow: 0,
    ...GatiMitraColors.elevationShadow,
  },
  footerRow: {
    flexDirection: "row",
    flexWrap: "nowrap",
    alignItems: "center",
    width: "100%",
    marginTop: 6,
    flexGrow: 0,
  },
  footerToggleCol: {
    width: CHECKOUT_FOOTER_TOGGLE_WIDTH,
    maxWidth: CHECKOUT_FOOTER_TOGGLE_WIDTH,
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: CHECKOUT_FOOTER_TOGGLE_WIDTH,
    justifyContent: "center",
    alignSelf: "center",
  },
  footerCtaCol: {
    flex: 1,
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    marginLeft: CHECKOUT_FOOTER_GAP,
    paddingLeft: CHECKOUT_FOOTER_CTA_LEFT_INSET,
    justifyContent: "center",
    alignSelf: "center",
  },
  footerAddressCtaPressable: {
    marginTop: 8,
  },
  footerAddressCta: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  // Delivery / Takeaway segmented control (reference: white shell, light pink border, magenta active half)
  deliveryTypeToggle: {
    flexDirection: "row",
    alignItems: "stretch",
    width: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    borderWidth: 1,
    borderColor: DELIVERY_TOGGLE_BORDER,
    padding: 3,
    overflow: "hidden",
  },
  deliveryTypeSeg: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 6,
    paddingHorizontal: 1,
    borderRadius: 9,
    gap: 2,
    backgroundColor: "transparent",
    overflow: "hidden",
  },
  deliveryTypeSegActive: {
    backgroundColor: DELIVERY_TOGGLE_ACTIVE,
  },
  deliveryTypeSegText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#111111",
    letterSpacing: 0.1,
  },
  deliveryTypeSegTextActive: { color: "#FFFFFF" },
  footerPaymentCard: {
    width: 100,
    minWidth: 100,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: GatiMitraColors.mintSoft,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 8,
    gap: 6,
    borderWidth: 1,
    borderColor: "rgba(5, 150, 105, 0.15)",
  },
  footerPaymentIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.9)",
    alignItems: "center",
    justifyContent: "center",
  },
  footerPaymentTextWrap: { flex: 1, minWidth: 0 },
  footerPaySingleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexWrap: "nowrap",
  },
  footerPayLabel: { fontSize: 11, fontWeight: "600", color: GatiMitraColors.textPrimary, flexShrink: 1 },
  footerPayChevron: { flexShrink: 0 },
  /** Hit target only — paint lives on `ctaSolid` View. Height follows content on every device. */
  ctaSolidPressable: {
    width: "100%",
    alignSelf: "stretch",
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    overflow: "hidden",
    minHeight: 48,
    flexGrow: 0,
    flexShrink: 0,
  },
  ctaSolid: {
    width: "100%",
    minHeight: 48,
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    backgroundColor: CHECKOUT_CTA_GREEN,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 7,
    paddingHorizontal: 12,
    flexGrow: 0,
  },
  ctaSolidWaiting: {
    backgroundColor: CHECKOUT_CTA_GREEN_WAIT,
  },
  ctaSolidFaded: {
    backgroundColor: CHECKOUT_CTA_GREEN_MUTED,
    opacity: 0.55,
  },
  ctaSolidPressed: {
    backgroundColor: "#047857",
  },
  ctaSolidMuted: {
    backgroundColor: CHECKOUT_CTA_GREEN_MUTED,
    justifyContent: "center",
    alignItems: "center",
  },
  ctaSolidLeft: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  ctaSolidRight: {
    flexShrink: 0,
    marginLeft: 8,
    maxWidth: "55%",
    alignItems: "flex-end",
    justifyContent: "center",
  },
  ctaSolidRightRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  ctaSolidAmountRow: {
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "center",
    maxWidth: "100%",
  },
  ctaSolidStrike: {
    fontSize: 12,
    lineHeight: 15,
    fontFamily: "Lora_700Bold",
    color: "rgba(255,255,255,0.72)",
    textDecorationLine: "line-through",
    flexShrink: 1,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  ctaSolidAmount: {
    fontSize: 15,
    lineHeight: 18,
    fontFamily: "Lora_700Bold",
    color: "#FFFFFF",
    flexShrink: 1,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  ctaSolidTotalRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "nowrap",
    gap: 4,
    marginTop: 1,
    maxWidth: "100%",
  },
  ctaSolidTotal: {
    fontSize: 10,
    lineHeight: 13,
    fontFamily: "Lora_700Bold",
    color: "rgba(255,255,255,0.92)",
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  ctaSolidGatiCashHint: {
    fontSize: 9,
    lineHeight: 12,
    fontFamily: "Lora_700Bold",
    color: "rgba(255,255,255,0.88)",
    flexShrink: 1,
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  ctaSolidTitle: {
    fontSize: 13,
    lineHeight: 16,
    fontFamily: "Lora_700Bold",
    color: "#FFFFFF",
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  ctaSolidHint: {
    fontSize: 9,
    lineHeight: 12,
    fontFamily: "Lora_700Bold",
    color: "rgba(255,255,255,0.9)",
    marginTop: 1,
    textAlign: "right",
    ...Platform.select({ android: { includeFontPadding: false } }),
  },
  footerCtaPressable: {
    width: "100%",
    alignSelf: "stretch",
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    overflow: "hidden",
    minHeight: 50,
  },
  footerCtaSlot: {
    width: "100%",
    alignSelf: "stretch",
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    overflow: "hidden",
    minHeight: 50,
  },
  footerCtaSlotDisabled: {
    width: "100%",
    alignSelf: "stretch",
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    backgroundColor: CHECKOUT_CTA_GREEN_MUTED,
    justifyContent: "center",
    alignItems: "stretch",
    minHeight: 50,
    overflow: "hidden",
  },
  checkoutLegalFooter: { marginTop: 2, lineHeight: 15, fontSize: 11 },
  cancellationBlock: {
    marginTop: 8,
    marginBottom: 4,
    paddingVertical: 8,
    paddingHorizontal: 0,
  },
  cancellationTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: GatiMitraColors.textSecondary,
    letterSpacing: 0.4,
    marginBottom: 8,
  },
  cancellationText: {
    fontSize: 12,
    fontWeight: "600",
    color: GatiMitraColors.textSecondary,
    lineHeight: 18,
  },
  ctaDisabled: {
    paddingVertical: 16,
    borderRadius: CARD_RADIUS,
    backgroundColor: CHECKOUT_CTA_GREEN_MUTED,
    alignItems: "center",
  },
  ctaDisabledText: { fontSize: 15, fontFamily: "Lora_700Bold", color: "#FFFFFF", textAlign: "center" },
  ctaDisabledSplit: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 9,
    paddingHorizontal: 10,
    minHeight: 50,
  },
  ctaDisabledAmount: { fontSize: 14, fontFamily: "Lora_700Bold", color: "#FFFFFF" },
  ctaDisabledTotalLabel: { fontSize: 9, fontFamily: "Lora_700Bold", color: "rgba(255,255,255,0.92)", marginTop: 1 },
  ctaDisabledLabel: { fontSize: 12, fontFamily: "Lora_700Bold", color: "#FFFFFF" },
  ctaDisabledHint: { fontSize: 9, fontFamily: "Lora_700Bold", color: "rgba(255,255,255,0.92)", marginTop: 1, textAlign: "right" },
  ctaTouch: { borderRadius: CARD_RADIUS, overflow: "hidden", ...GatiMitraColors.cardShadowSoft },
  ctaTouchPressed: {
    opacity: 0.9,
    transform: [{ scale: 0.985 }],
  },
  ctaGradient: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: CHECKOUT_FOOTER_CTA_RADIUS,
    overflow: "hidden",
    minHeight: 50,
    backgroundColor: CHECKOUT_CTA_GREEN,
  },
  ctaLeftPart: { flex: 1, minWidth: 0, alignItems: "flex-start", justifyContent: "center" },
  ctaTotalAmount: { fontSize: 14, fontFamily: "Lora_700Bold", color: "#FFFFFF" },
  ctaTotalLabel: { fontSize: 9, fontFamily: "Lora_700Bold", color: "rgba(255,255,255,0.92)", marginTop: 1 },
  ctaRightPart: {
    flexShrink: 0,
    flexGrow: 0,
    marginLeft: 6,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  ctaRightPartDisabled: {
    flexShrink: 0,
    flexGrow: 0,
    marginLeft: 6,
    maxWidth: "48%",
    alignItems: "flex-end",
    justifyContent: "center",
  },
  ctaRightPartRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  ctaLabel: { fontSize: 12, fontFamily: "Lora_700Bold", color: "#FFFFFF" },
  ctaAmount: { fontSize: 15, fontFamily: "Lora_700Bold", color: "#FFFFFF" },
  couponModalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "flex-end",
  },
  couponModalContent: {
    backgroundColor: GatiMitraColors.cardSurface,
    borderTopLeftRadius: CARD_RADIUS,
    borderTopRightRadius: CARD_RADIUS,
    padding: SPACING,
    maxHeight: "70%",
  },
  couponModalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 14 },
  couponModalTitle: { fontSize: 17, fontWeight: "700", color: GatiMitraColors.textPrimary },
  couponApplyRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  couponCodeInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: GatiMitraColors.border,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontSize: 14,
    color: GatiMitraColors.textPrimary,
  },
  couponApplyBtn: {
    backgroundColor: CX.mint,
    paddingHorizontal: 18,
    borderRadius: 10,
    justifyContent: "center",
  },
  couponApplyBtnText: { fontSize: 14, fontWeight: "700", color: "#fff" },
  couponError: { fontSize: 12, color: GatiMitraColors.errorRed, marginBottom: 8 },
  couponSectionTitle: {
    fontSize: 11,
    fontWeight: "700",
    color: GatiMitraColors.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: 3,
  },
  couponSectionHint: { fontSize: 11, color: GatiMitraColors.textSecondary, marginBottom: 7, lineHeight: 15 },
  couponLoadingWrap: { paddingVertical: 24, alignItems: "center", gap: 10 },
  couponLoadingText: { fontSize: 13, color: GatiMitraColors.textSecondary },
  couponEmptyText: { fontSize: 14, color: GatiMitraColors.textSecondary, paddingVertical: 16, textAlign: "center" },
  couponList: { maxHeight: 280 },
  couponListItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: SPACING,
    borderBottomWidth: 1,
    borderBottomColor: GatiMitraColors.border,
  },
  couponListItemLeft: { flex: 1 },
  couponListCode: { fontSize: 15, fontWeight: "700", color: GatiMitraColors.textPrimary },
  couponListDesc: { fontSize: 13, color: GatiMitraColors.textSecondary, marginTop: 2 },
  darkCard: {
    backgroundColor: DiscoveryColors.card,
    borderColor: DiscoveryColors.border,
    shadowColor: "transparent",
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  darkText: { color: DiscoveryColors.text },
  darkMuted: { color: DiscoveryColors.textMuted },
  darkTealText: { color: DiscoveryColors.teal },
  darkDash: { borderBottomColor: DiscoveryColors.dashed },
  darkPill: {
    backgroundColor: DiscoveryColors.pill,
    borderColor: DiscoveryColors.border,
  },
  darkStepper: {
    backgroundColor: "rgba(45, 212, 191, 0.12)",
    borderColor: DiscoveryColors.teal,
  },
  darkBogoPill: {
    backgroundColor: "rgba(45, 212, 191, 0.16)",
    borderColor: DiscoveryColors.teal,
  },
  darkOffersBannerTitle: { color: DiscoveryColors.teal },
  darkOffersIconOuter: {
    backgroundColor: DiscoveryColors.card,
    borderColor: DiscoveryColors.border,
    shadowOpacity: 0,
    elevation: 0,
  },
  darkOffersIconBox: { backgroundColor: DiscoveryColors.teal },
  darkOffersPct: { color: "#111111" },
  darkApplyOutline: { backgroundColor: DiscoveryColors.card },
  darkSavedPill: { backgroundColor: "rgba(45, 212, 191, 0.16)" },
  darkSavedPillText: { color: DiscoveryColors.teal },
  darkScheduleLine: { textDecorationColor: DiscoveryColors.dashed },
  darkUpsellIcon: { backgroundColor: DiscoveryColors.search },
  darkToggle: {
    backgroundColor: DiscoveryColors.card,
    borderColor: DiscoveryColors.border,
  },
  darkToggleSegText: { color: DiscoveryColors.text },
  darkSheet: { backgroundColor: DiscoveryColors.card },
  darkInput: {
    backgroundColor: DiscoveryColors.search,
    borderColor: DiscoveryColors.border,
    color: DiscoveryColors.text,
  },
  darkElevatedPanel: {
    backgroundColor: DiscoveryColors.cardElevated,
    borderColor: DiscoveryColors.border,
  },
  darkRowSelected: { backgroundColor: "rgba(45, 212, 191, 0.12)" },
  darkRowUnavailable: { backgroundColor: DiscoveryColors.search },
  darkDistanceBannerOuter: { backgroundColor: DiscoveryColors.bg },
  darkDistanceBannerInner: {
    backgroundColor: "#2A2416",
    borderTopColor: "#5C4A1F",
    borderBottomColor: "#5C4A1F",
  },
  darkDistanceBannerText: { color: "#E8D48B" },
  darkSavingsTag: {
    backgroundColor: "rgba(45, 212, 191, 0.12)",
    borderTopColor: DiscoveryColors.border,
    borderBottomColor: DiscoveryColors.border,
  },
  darkSavingsTagText: { color: DiscoveryColors.teal },
});
