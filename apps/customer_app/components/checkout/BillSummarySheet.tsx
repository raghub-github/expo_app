/**
 * Zomato-style scrollable bill summary — bill rows, savings, gratitude tip, feeding India.
 * Presentation only; amounts and handlers come from checkout.
 */

import { useMemo, useState, type ReactNode } from "react";
import {
  View,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { CheckoutText } from "@/components/checkout/CheckoutText";
import { useAnimatedCount } from "@/hooks/useAnimatedCount";
import { Ionicons } from "@expo/vector-icons";
import Svg, { Path } from "react-native-svg";
import type { BillingLine, CalculateBillResponse } from "@/services/billing.service";
import { GatiMitraColors } from "@/constants/gatimitra";
import { MerchantDarkPalette, useMerchantUiDark } from "@/features/merchant-detail/merchantUiTheme";
import {
  CheckoutGratitudeSections,
  type CheckoutGratitudeSectionsProps,
} from "@/components/checkout/CheckoutGratitudeSections";
import {
  formatDeliveryDistanceKmLabel,
  formatDeliverySlabExplainSubtext,
} from "@/lib/deliverySlabBreakdown";
import {
  grandTotalWithoutUnconfirmedDelivery,
  isDeliverySpecificDiscount,
} from "@/lib/checkoutToPayAmount";
import {
  computeGrandToPayLeftover,
  computeUnlistedDiscountTotal,
  resolveBillSummaryToPay,
} from "@/lib/billSummaryToPay";
import { formatCheckoutSavingsRupees } from "@/lib/checkoutAppliedSavings";

const GM = GatiMitraColors;
/** Handling fee list price. The waived note sits beside the strike, not as ₹0. */
const HANDLING_FEE_LIST_INR = 10;
const BILL_DISCOUNT_COLOR = "#2563EB";
const SAVINGS_BANNER_BG = "#E0F2FE";
const SAVINGS_TEXT_COLOR = "#2563EB";
const SAVINGS_PLAN_GOLD = "#CB7F00";
const OKAY_COLOR = GM.emerald;
const SAVED_ZIG_H = 8;
const SAVED_ZIG_W = 14;

function SavingsZigzag({
  width,
  color,
  edge,
}: {
  width: number;
  color: string;
  edge: "top" | "bottom";
}) {
  const d = useMemo(() => {
    if (width <= 0) return "";
    const teeth = Math.max(1, Math.round(width / SAVED_ZIG_W));
    const tooth = width / teeth;
    if (edge === "bottom") {
      let path = "M0 0";
      for (let i = 0; i < teeth; i += 1) {
        const x = i * tooth;
        const mid = x + tooth / 2;
        const end = i === teeth - 1 ? width : x + tooth;
        path += ` L${mid} ${SAVED_ZIG_H} L${end} 0`;
      }
      path += ` L${width} 0 Z`;
      return path;
    }
    let path = `M0 ${SAVED_ZIG_H}`;
    for (let i = 0; i < teeth; i += 1) {
      const x = i * tooth;
      const mid = x + tooth / 2;
      const end = i === teeth - 1 ? width : x + tooth;
      path += ` L${mid} 0 L${end} ${SAVED_ZIG_H}`;
    }
    path += ` L${width} ${SAVED_ZIG_H} Z`;
    return path;
  }, [width, edge]);

  if (width <= 0) return null;
  return (
    <Svg width={width} height={SAVED_ZIG_H} style={edge === "top" ? styles.savedZigzagTop : styles.savedZigzagBottom}>
      <Path d={d} fill={color} />
    </Svg>
  );
}

function BillSavingsBanner({
  totalSaved,
  subscriptionWaived,
  planName,
  flashSaleSaved = 0,
}: {
  totalSaved: number;
  subscriptionWaived: number;
  planName: string;
  flashSaleSaved?: number;
}) {
  const dark = useMerchantUiDark();
  const [bannerWidth, setBannerWidth] = useState(0);
  const total = formatCheckoutSavingsRupees(totalSaved);
  const subWaivedNum = Math.round(subscriptionWaived * 100) / 100;
  const flashNum = Math.round(flashSaleSaved * 100) / 100;

  return (
    <View
      style={styles.savingsBannerOuter}
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0 && next !== bannerWidth) setBannerWidth(next);
      }}
    >
      <SavingsZigzag
        width={bannerWidth}
        color={dark ? "rgba(45, 212, 191, 0.16)" : SAVINGS_BANNER_BG}
        edge="top"
      />
      <View style={[styles.savingsBanner, dark && styles.savingsBannerDark]}>
        <CheckoutText style={[styles.savingsText, dark && styles.savingsTextDark]}>
          🥳 You saved ₹{total}
          {flashNum > 0.005 || subWaivedNum > 0.005 ? (
            <>
              , including
              {flashNum > 0.005
                ? ` ₹${formatCheckoutSavingsRupees(flashSaleSaved)} with Flash Sale`
                : null}
              {flashNum > 0.005 && subWaivedNum > 0.005 ? " + " : null}
              {subWaivedNum > 0.005 ? (
                <>
                  {flashNum > 0.005 ? null : " "}₹{formatCheckoutSavingsRupees(subscriptionWaived)}{" "}
                  with <CheckoutText style={styles.savingsBrand}>{planName}</CheckoutText>
                </>
              ) : null}
            </>
          ) : (
            " on this order"
          )}
        </CheckoutText>
      </View>
      <SavingsZigzag
        width={bannerWidth}
        color={dark ? "rgba(45, 212, 191, 0.16)" : SAVINGS_BANNER_BG}
        edge="bottom"
      />
    </View>
  );
}

function fmt(n: number): string {
  return `₹${n.toFixed(2)}`;
}

/** Smoothly tweened bill-row value — same amounts, but read as continuous motion instead
 * of an instant snap when the underlying quantity/offer/tax recalculates. */
function AnimatedBillValue({
  value,
  prefix = "",
  style,
}: {
  value: number;
  prefix?: string;
  style?: object;
}) {
  const dark = useMerchantUiDark();
  const animated = useAnimatedCount(value);
  return (
    <CheckoutText style={[styles.lineValue, dark && styles.textDark, style]}>
      {prefix}
      {fmt(animated)}
    </CheckoutText>
  );
}

/** Same tween, styled as a strike-through (list-price) amount. */
function AnimatedAsStrike({ value }: { value: number }) {
  const dark = useMerchantUiDark();
  const animated = useAnimatedCount(value);
  return <CheckoutText style={[styles.strikeValue, dark && styles.strikeDark]}>{fmt(animated)}</CheckoutText>;
}

function BillInfoModal({
  visible,
  title,
  body,
  onClose,
}: {
  visible: boolean;
  title: string;
  body: string;
  onClose: () => void;
}) {
  const dark = useMerchantUiDark();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.infoBackdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.infoCard, dark && styles.cardDark]}>
          <CheckoutText style={[styles.infoTitle, dark && styles.textDark]}>{title}</CheckoutText>
          <CheckoutText style={[styles.infoBody, dark && styles.mutedDark]}>{body}</CheckoutText>
          <Pressable onPress={onClose} style={styles.infoOkBtn} hitSlop={8}>
            <CheckoutText style={[styles.infoOkText, dark && styles.okDark]}>OKAY</CheckoutText>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function BillLineRow({
  label,
  value,
  subtext,
  onLabelPress,
  valueNode,
  valueStyle,
  rowStyle,
  labelAccent,
  dashedUnderline = false,
  labelStyle,
}: {
  label: string;
  value?: string;
  subtext?: string;
  onLabelPress?: () => void;
  valueNode?: ReactNode;
  valueStyle?: object;
  labelStyle?: object;
  rowStyle?: StyleProp<ViewStyle>;
  labelAccent?: boolean;
  dashedUnderline?: boolean;
}) {
  const dark = useMerchantUiDark();
  const labelText = (
    <CheckoutText style={[dashedUnderline ? styles.dashedLabelText : styles.plainLabelText, dark && styles.textDark, labelAccent && (dark ? styles.discountLabelDark : styles.discountLabel), labelStyle]}>
      {label}
    </CheckoutText>
  );

  const labelBlock = dashedUnderline ? (
    <View style={[styles.dashedLabelWrap, dark && styles.dashedLabelWrapDark]}>{labelText}</View>
  ) : (
    labelText
  );

  return (
    <View style={[styles.lineRow, rowStyle]}>
      <View style={styles.lineLeft}>
        {onLabelPress ? (
          <Pressable onPress={onLabelPress} hitSlop={8} accessibilityRole="button">
            {labelBlock}
          </Pressable>
        ) : (
          labelBlock
        )}
        {subtext ? <CheckoutText style={[styles.lineSubtext, dark && styles.mutedDark]}>{subtext}</CheckoutText> : null}
      </View>
      {valueNode ?? <CheckoutText style={[styles.lineValue, dark && styles.textDark, valueStyle]}>{value}</CheckoutText>}
    </View>
  );
}

function DeliveryFeeValue({
  originalInr,
  currentInr,
}: {
  originalInr: number;
  currentInr: number;
}) {
  const dark = useMerchantUiDark();
  const animatedOriginal = useAnimatedCount(originalInr);
  const showStrike = originalInr > currentInr + 0.005 && originalInr > 0.005;
  if (showStrike) {
    return (
      <View style={styles.deliveryValueCluster}>
        <CheckoutText style={[styles.strikeValue, dark && styles.strikeDark]}>{fmt(animatedOriginal)}</CheckoutText>
        <CheckoutText style={styles.waivedValue}>{fmt(Math.max(0, currentInr))}</CheckoutText>
      </View>
    );
  }
  return <AnimatedBillValue value={currentInr} />;
}

function DeliveryFeeBreakdownModal({
  visible,
  onClose,
  planName,
  distanceKm,
  baseFeeInr,
  currentDeliveryInr,
  smallOrderInr,
  subscriptionWaivedInr,
  deliverySubtext,
  subscriptionDeliveryPartial,
  subscriptionCoveredRadiusKm,
}: {
  visible: boolean;
  onClose: () => void;
  planName: string;
  distanceKm: number | null;
  baseFeeInr: number;
  currentDeliveryInr: number;
  smallOrderInr: number;
  subscriptionWaivedInr: number;
  deliverySubtext?: string | null;
  subscriptionDeliveryPartial?: boolean;
  subscriptionCoveredRadiusKm?: number;
}) {
  const dark = useMerchantUiDark();
  const kmLabel = formatDeliveryDistanceKmLabel(distanceKm);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.infoBackdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.breakdownCard, dark && styles.cardDark]}>
          <View style={styles.breakdownLine}>
            <View style={styles.breakdownLineLeft}>
              <CheckoutText style={[styles.breakdownTitle, dark && styles.textDark]}>Base fee for {kmLabel}</CheckoutText>
              {deliverySubtext ? <CheckoutText style={[styles.breakdownSub, dark && styles.mutedDark]}>{deliverySubtext}</CheckoutText> : null}
            </View>
            <CheckoutText style={[styles.breakdownAmount, dark && styles.textDark]}>{fmt(baseFeeInr)}</CheckoutText>
          </View>

          {smallOrderInr > 0.005 ? (
            <>
              <View style={[styles.breakdownDivider, dark && styles.dividerDark]} />
              <View style={styles.breakdownLine}>
                <CheckoutText style={[styles.breakdownTitle, dark && styles.textDark]}>Small order fee</CheckoutText>
                <View style={styles.deliveryValueCluster}>
                  <CheckoutText style={[styles.strikeValue, dark && styles.strikeDark]}>{fmt(smallOrderInr)}</CheckoutText>
                  <CheckoutText style={styles.waivedValue}>{fmt(0)}</CheckoutText>
                </View>
              </View>
            </>
          ) : null}

          {subscriptionWaivedInr > 0.005 ? (
            <>
              <View style={[styles.breakdownDivider, dark && styles.dividerDark]} />
              <View style={styles.breakdownLine}>
                <CheckoutText style={[styles.breakdownTitle, styles.brandText]}>
                  {subscriptionDeliveryPartial && subscriptionCoveredRadiusKm != null
                    ? `${planName} free delivery (${subscriptionCoveredRadiusKm} km covered)`
                    : `Free delivery with ${planName}`}
                </CheckoutText>
                <CheckoutText style={[styles.breakdownAmount, styles.brandText]}>
                  − {fmt(subscriptionWaivedInr)}
                </CheckoutText>
              </View>
            </>
          ) : null}

          <View style={[styles.breakdownDivider, dark && styles.dividerDark]} />
          <View style={styles.breakdownLine}>
            <CheckoutText style={[styles.breakdownNetLabel, dark && styles.textDark]}>Delivery partner fee</CheckoutText>
            <CheckoutText style={[styles.breakdownNetAmount, dark && styles.textDark]}>{fmt(currentDeliveryInr)}</CheckoutText>
          </View>

          <Pressable onPress={onClose} style={styles.infoOkBtn} hitSlop={8}>
            <CheckoutText style={[styles.infoOkText, dark && styles.okDark]}>OKAY</CheckoutText>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

export type BillSummaryGratitudeProps = CheckoutGratitudeSectionsProps;

export type BillSummarySheetProps = {
  visible: boolean;
  onClose: () => void;
  bottomInset: number;
  maxHeight: number;
  serverBill: CalculateBillResponse | null;
  billingError: boolean;
  billingLoading: boolean;
  deliveryType: "delivery" | "self_pickup";
  showDeliveryFeeRow: boolean;
  /** When true, show Delivery Fee as pending (before address selection). */
  deliveryFeePending?: boolean;
  /**
   * True only when the bill on screen was calculated for the current address
   * (or for takeaway). A placeholder from the previous address is not settled.
   */
  deliveryQuoteSettled?: boolean;
  deliveryFeeStrikeAmount: number | null;
  distanceKm: number | null;
  subscriptionPlanName: string;
  billSubscriptionCharges: BillingLine[];
  gstAndOtherBreakdown: { total: number; lines: { key: string; label: string; amount: number; sub?: string }[] } | null;
  onGstInfoPress: () => void;
  visibleDiscounts: BillingLine[];
  showItemTotalStrike: boolean;
  /** When set with showItemTotalStrike, Item total nets to this (merchant Boost only). */
  itemTotalNetOverride?: number | null;
  /** Explicit list/strike amount for Item total (preferred over serverBill.itemTotal). */
  itemTotalStrikeAmount?: number | null;
  /** Applied savings for banner + "You saved" row (item deals + bill discounts). */
  youSavedAmount?: number;
  /**
   * FLASH_SALE subsidy already in Item total — show as an explanatory line (does not
   * reduce To pay again).
   */
  flashSaleBillLine?: { label: string; amount: number } | null;
  /** GatiCash wallet applied on checkout (INR). */
  gatiCashApplyAmount?: number;
  /** Missed-offer GatiCash credit selected for after order (INR, informational only). */
  missedOfferWalletPendingAmount?: number;
  /** Unlocked missed-offer discount on this order (INR). */
  missedOfferUnlockDiscount?: number;
  missedOfferUnlockLabel?: string;
  /**
   * Payable from checkout (Total Bill / Place Order). Used when it matches the
   * settled server bill; a divergent optimistic overlay is ignored so Grand Total
   * − discounts still equals To pay (no fabricated "Other savings").
   */
  toPayAmount?: number | null;
  /** Live membership delivery benefit (applied or checkout estimate) — updates before bill refetch settles. */
  subscriptionDeliveryBenefitLive?: CalculateBillResponse["subscriptionDeliveryBenefit"] | null;
} & CheckoutGratitudeSectionsProps;

export function BillSummarySheet({
  visible,
  onClose,
  bottomInset,
  maxHeight,
  serverBill,
  billingError,
  billingLoading,
  deliveryType,
  showDeliveryFeeRow,
  deliveryFeePending = false,
  deliveryQuoteSettled = true,
  deliveryFeeStrikeAmount,
  distanceKm,
  subscriptionPlanName,
  billSubscriptionCharges,
  gstAndOtherBreakdown,
  onGstInfoPress,
  visibleDiscounts,
  showItemTotalStrike,
  itemTotalNetOverride = null,
  itemTotalStrikeAmount = null,
  youSavedAmount = 0,
  flashSaleBillLine = null,
  gatiCashApplyAmount = 0,
  missedOfferWalletPendingAmount = 0,
  missedOfferUnlockDiscount = 0,
  missedOfferUnlockLabel = "Offer unlocked",
  toPayAmount: toPayAmountProp = null,
  subscriptionDeliveryBenefitLive = null,
  tipValue,
  onTipSelect,
  tipCustomMode,
  onTipCustomMode,
  tipCustomInput,
  onTipCustomInputChange,
  donationEnabled,
  donationPreset,
  donationAmount,
  onDonationPresetPress,
  onDonationClear,
  onDonationAmountChange,
  onFeedingInfoPress,
  onDonateEveryOrderPress,
  donationScope = "every_order",
  showTip = true,
  showDonation = true,
}: BillSummarySheetProps) {
  const dark = useMerchantUiDark();
  const [deliveryBreakdownOpen, setDeliveryBreakdownOpen] = useState(false);
  const [infoModal, setInfoModal] = useState<null | "packaging" | "platform">(null);
  /** No saved address, or the bill still belongs to a previous address. */
  const deliveryUnconfirmed =
    deliveryType === "delivery" && (deliveryFeePending || !deliveryQuoteSettled);

  const subscriptionWaivedInr = useMemo(() => {
    if (subscriptionDeliveryBenefitLive?.waivedInr != null && subscriptionDeliveryBenefitLive.waivedInr > 0.005) {
      return subscriptionDeliveryBenefitLive.waivedInr;
    }
    if (!serverBill) return 0;
    const fromBenefit = serverBill.subscriptionDeliveryBenefit?.waivedInr;
    if (fromBenefit != null && fromBenefit > 0.005) return fromBenefit;
    const fromEstimate = serverBill.subscriptionDeliveryBenefitEstimate?.waivedInr;
    if (fromEstimate != null && fromEstimate > 0.005) return fromEstimate;
    const fromApi = serverBill.deliveryFeeWaivedInr ?? 0;
    if (fromApi > 0.005) return fromApi;
    const disc = (serverBill.discounts ?? []).find(
      (d) => !d.hidden && d.meta?.source === "customer_subscription_free_delivery"
    );
    return disc?.amount ?? 0;
  }, [serverBill, subscriptionDeliveryBenefitLive]);

  const deliverySubtext = useMemo(() => {
    if (!serverBill) return null;
    if (serverBill.deliveryFeeExplainSubtext?.trim()) {
      return serverBill.deliveryFeeExplainSubtext.trim();
    }
    return formatDeliverySlabExplainSubtext({
      pricingEngine: serverBill.deliveryPricingEngine,
      slabQuote: serverBill.deliverySlabQuote ?? null,
    });
  }, [serverBill]);

  /**
   * BOGO is an item-level pricing rule — the free-unit benefit is already reflected in the
   * struck-through Item Total. It must NOT also appear as a separate "Buy One Get One"
   * discount row, so it is folded out of the rows and out of the Grand Total below. Scoped
   * strictly to BOGO (identified by the offer type/mode the billing engine stamps on every
   * discount row via offerDiscountMeta) — boost/precision/coupon/platform are untouched.
   */
  const isBogoDiscountRow = (d: { meta?: Record<string, unknown> | null }): boolean => {
    const meta = d.meta ?? {};
    const t = String(meta.offerType ?? "").toUpperCase().replace(/[-\s]+/g, "_");
    if (t === "BOGO" || t === "BUY_X_GET_Y" || t === "BUY_N_GET_M") return true;
    return String(meta.conditionsMode ?? "").toLowerCase() === "bogo";
  };

  const bogoDiscountTotal = useMemo(
    () =>
      visibleDiscounts.reduce(
        (s, d) => (isBogoDiscountRow(d) ? s + (Number(d.amount) || 0) : s),
        0
      ),
    [visibleDiscounts]
  );

  /** Prefer live gratitude UI values so sheet updates before billing refetch settles. */
  const tipLineAmount = useMemo(() => {
    if (tipValue > 0.005) return Math.round(tipValue * 100) / 100;
    const fromBill = serverBill?.tipAmount ?? 0;
    return fromBill > 0.005 ? Math.round(fromBill * 100) / 100 : 0;
  }, [tipValue, serverBill?.tipAmount]);

  const donationLineAmount = useMemo(() => {
    let live = 0;
    if (donationEnabled) {
      if (donationPreset != null && donationPreset !== "custom") live = Number(donationPreset);
      else if (donationPreset === "custom") {
        const n = parseFloat(String(donationAmount).replace(/[^\d.]/g, ""));
        live = Number.isFinite(n) ? Math.max(0, n) : 0;
      }
    }
    if (live > 0.005) return Math.round(live * 100) / 100;
    const fromBill = serverBill?.donationAmount ?? 0;
    return fromBill > 0.005 ? Math.round(fromBill * 100) / 100 : 0;
  }, [donationEnabled, donationPreset, donationAmount, serverBill?.donationAmount]);

  /**
   * Pre-discount food + fees + tip + Feeding India donation.
   * Tip/donation are subtracted out of `finalAmount` first (server may lag), then live
   * gratitude amounts are added so Grand Total always matches the selected tip/donation.
   */
  const grandTotalBeforeDiscounts = useMemo(() => {
    if (!serverBill) return 0;
    const foodAndFeesPreDiscount =
      serverBill.finalAmount -
      (serverBill.tipAmount ?? 0) -
      (serverBill.donationAmount ?? 0) +
      serverBill.discountTotal -
      bogoDiscountTotal;
    return Math.round((foodAndFeesPreDiscount + tipLineAmount + donationLineAmount) * 100) / 100;
  }, [serverBill, bogoDiscountTotal, tipLineAmount, donationLineAmount]);

  const discountRows = useMemo(() => {
    if (!serverBill) return [];
    // Show every discount that sits between Grand Total and To pay (item deals + cart/precision + coupons).
    // Item total strike is informational; GT is pre-discount so these rows must close the gap.
    // BOGO excluded — it's reflected in the Item Total, not shown as a separate row.
    return visibleDiscounts
      .filter((d) => d.amount > 0.005 && !isBogoDiscountRow(d))
      .filter((d) => !(deliveryUnconfirmed && isDeliverySpecificDiscount(d)))
      .map((d) => ({
        ...d,
        label: String(d.label ?? "").trim() || "Offer discount",
      }));
  }, [serverBill, visibleDiscounts, deliveryUnconfirmed]);

  /**
   * Real engine savings in `discountTotal` not already shown as a named row.
   * Never used to bridge Grand Total vs an optimistic To pay mismatch.
   */
  const discountRowsGap = useMemo(() => {
    if (!serverBill) return 0;
    const listed = discountRows.reduce((s, d) => s + (d.amount ?? 0), 0);
    const suppressedDeliveryDiscount =
      deliveryUnconfirmed
        ? (serverBill.discounts ?? []).reduce(
            (s, d) => (d.amount > 0.005 && isDeliverySpecificDiscount(d) ? s + d.amount : s),
            0
          )
        : 0;
    return computeUnlistedDiscountTotal({
      discountTotal: serverBill.discountTotal,
      listedDiscountAmount: listed,
      bogoDiscountTotal,
      suppressedDeliveryDiscount,
      missedOfferUnlockDiscount:
        missedOfferUnlockDiscount > 0.005 ? missedOfferUnlockDiscount : 0,
    });
  }, [serverBill, discountRows, bogoDiscountTotal, missedOfferUnlockDiscount, deliveryUnconfirmed]);

  const showSavingsBanner = youSavedAmount > 0.005 || (serverBill != null && serverBill.discountTotal > 0.005);
  const savingsBannerTotal =
    youSavedAmount > 0.005 ? youSavedAmount : serverBill?.discountTotal ?? 0;

  const itemTotalStrikeValue =
    itemTotalStrikeAmount != null && itemTotalStrikeAmount > 0.005
      ? itemTotalStrikeAmount
      : serverBill?.itemTotal ?? 0;
  const itemTotalNetValue =
    itemTotalNetOverride ?? serverBill?.itemsNetAfterDiscounts ?? serverBill?.itemTotal ?? 0;

  const deliveryOriginalInr = (() => {
    if (deliveryFeeStrikeAmount != null && deliveryFeeStrikeAmount > 0.005) {
      return deliveryFeeStrikeAmount;
    }
    const quoted = serverBill?.deliveryFeeQuotedInr ?? 0;
    const gstOrig = serverBill?.components?.delivery?.original ?? 0;
    const current = serverBill?.components?.delivery?.taxable_value ?? 0;
    const inactiveDelivery =
      current <= 0.005 ? (serverBill?.inactiveFeeQuotes?.delivery ?? 0) : 0;
    // Prefer the higher pre-discount figure so platform FREE_DELIVERY strikethrough works.
    const gross = Math.max(quoted, gstOrig, inactiveDelivery);
    if (gross > current + 0.005) return gross;
    return quoted > 0.005 ? quoted : current;
  })();
  const deliveryCurrentInr = serverBill?.components.delivery.taxable_value ?? 0;
  const smallOrderInr = serverBill?.components.small_order.taxable_value ?? 0;

  const subscriptionDeliveryBenefitApplied = useMemo(() => {
    if (subscriptionDeliveryBenefitLive) return subscriptionDeliveryBenefitLive;
    if (!serverBill || deliveryType !== "delivery") return null;
    return (
      serverBill.subscriptionDeliveryBenefit ??
      serverBill.subscriptionDeliveryBenefitEstimate ??
      null
    );
  }, [serverBill, deliveryType, subscriptionDeliveryBenefitLive]);

  const deliveryPartnerFeeLabel = useMemo(() => {
    if (distanceKm != null && Number.isFinite(distanceKm) && distanceKm > 0) {
      return `Delivery partner fee for ${formatDeliveryDistanceKmLabel(distanceKm)}`;
    }
    return "Delivery partner fee";
  }, [distanceKm]);

  const membershipBenefitRow = useMemo(() => {
    if (deliveryType !== "delivery" || deliveryUnconfirmed) return null;
    const benefit = subscriptionDeliveryBenefitApplied;
    const waived = subscriptionWaivedInr;
    const plan = subscriptionPlanName?.trim() || "Membership";

    if (benefit?.isPartial && benefit.coveredRadiusKm != null && benefit.coveredRadiusKm > 0) {
      const dist = distanceKm;
      const beyondCovered = dist != null && dist > benefit.coveredRadiusKm + 0.001;
      if (beyondCovered || deliveryCurrentInr > 0.005 || waived > 0.005) {
        return {
          label: `Free with ${plan} up to ${benefit.coveredRadiusKm} km`,
          waived: waived > 0.005 ? waived : null,
        };
      }
    }

    if (waived > 0.005) {
      return {
        label: benefit?.isPartial
          ? `${plan} free delivery (${benefit.coveredRadiusKm} km covered)`
          : `Free delivery with ${plan}`,
        waived,
      };
    }

    if (benefit?.applied) {
      return {
        label: `Free delivery with ${plan}`,
        waived: null,
      };
    }

    return null;
  }, [
    deliveryType,
    deliveryUnconfirmed,
    subscriptionDeliveryBenefitApplied,
    subscriptionWaivedInr,
    subscriptionPlanName,
    distanceKm,
    deliveryCurrentInr,
  ]);

  const walletDeduction =
    gatiCashApplyAmount > 0.005 ? Math.round(gatiCashApplyAmount * 100) / 100 : 0;
  const pendingWalletCredit =
    missedOfferWalletPendingAmount > 0.005
      ? Math.round(missedOfferWalletPendingAmount * 100) / 100
      : 0;
  const missedOfferDiscount =
    missedOfferUnlockDiscount > 0.005
      ? Math.round(missedOfferUnlockDiscount * 100) / 100
      : 0;
  const pendingDeliveryFee = Math.max(
    0,
    serverBill?.deliveryFee ?? serverBill?.components.delivery.taxable_value ?? 0
  );
  const suppressedDeliveryDiscount =
    deliveryUnconfirmed && serverBill
      ? (serverBill.discounts ?? []).reduce(
          (s, d) => (d.amount > 0.005 && isDeliverySpecificDiscount(d) ? s + d.amount : s),
          0
        )
      : 0;
  const grandTotalShown = grandTotalWithoutUnconfirmedDelivery({
    grandTotalBeforeDiscounts,
    deliveryFeePending: deliveryUnconfirmed,
    deliveryType,
    pendingDeliveryFee,
    deliverySpecificDiscount: suppressedDeliveryDiscount,
  });
  /**
   * Authoritative To pay for this sheet. A divergent optimistic checkout prop is
   * ignored so we never invent "Other savings" (e.g. ₹20.18) to bridge footer lag.
   */
  const { toPayDisplay, ignoredDivergentProp } =
    serverBill != null && !deliveryUnconfirmed
      ? resolveBillSummaryToPay({
          serverFinalAmount: serverBill.finalAmount,
          tipAmountServer: serverBill.tipAmount ?? 0,
          donationAmountServer: serverBill.donationAmount ?? 0,
          tipAmountLive: tipLineAmount,
          donationAmountLive: donationLineAmount,
          deliveryType,
          deliveryFeePending: deliveryUnconfirmed,
          pendingDeliveryFee,
          gatiCashApplyAmount: walletDeduction,
          missedOfferUnlockDiscount: missedOfferDiscount,
          missedOfferWalletPendingAmount: pendingWalletCredit,
          toPayAmountProp,
        })
      : {
          toPayDisplay:
            toPayAmountProp != null && Number.isFinite(toPayAmountProp)
              ? Math.max(0, Math.round(toPayAmountProp * 100) / 100)
              : 0,
          ignoredDivergentProp: false,
        };
  const fullyPaidByGatiCash = toPayDisplay <= 0.005 && walletDeduction > 0.005;

  const listedPayDeductions =
    Math.round(
      (discountRows.reduce((s, d) => s + (d.amount ?? 0), 0) +
        discountRowsGap +
        walletDeduction +
        missedOfferDiscount -
        pendingWalletCredit) *
        100
    ) / 100;
  const grandToPayLeftover = computeGrandToPayLeftover({
    grandTotalShown,
    toPayDisplay,
    listedPayDeductions,
  });
  /**
   * Never fabricate a discount ("Other savings") for leftover math.
   * Only surface a non-discount "Bill updating" hint when To pay is briefly ahead
   * of the settled breakdown (should be rare once divergent props are ignored).
   */
  const payGapReasons: {
    key: string;
    label: string;
    subtext: string;
    amount: number;
    /** When true, amount is added toward To pay (prefix "+ "). */
    isAdd?: boolean;
  }[] = [];
  if (!deliveryUnconfirmed && !ignoredDivergentProp && grandToPayLeftover < -0.05) {
    payGapReasons.push({
      key: "pay-ahead-gap",
      label: "Bill updating",
      subtext: "Cart changed — refreshing breakdown",
      amount: Math.round(Math.abs(grandToPayLeftover) * 100) / 100,
      isAdd: true,
    });
  }
  const packagingInr = serverBill?.components.packaging.taxable_value ?? 0;
  const inactiveQuotes = serverBill?.inactiveFeeQuotes;
  const packagingQuote = packagingInr <= 0.005 ? (inactiveQuotes?.packaging ?? 0) : 0;
  const platformInr = serverBill?.components.platform.taxable_value ?? 0;
  const platformQuote = platformInr <= 0.005 ? (inactiveQuotes?.platform ?? 0) : 0;
  const surgeInr = serverBill?.components.surge.taxable_value ?? 0;
  const surgeQuote = surgeInr <= 0.005 ? (inactiveQuotes?.surge ?? 0) : 0;
  const smallOrderQuote =
    smallOrderInr <= 0.005 ? (inactiveQuotes?.smallOrder ?? 0) : 0;
  const convenienceInr = serverBill?.components.convenience.taxable_value ?? 0;
  const convenienceQuote =
    convenienceInr <= 0.005 ? (inactiveQuotes?.convenience ?? 0) : 0;
  const miscFeeQuote = inactiveQuotes?.fee ?? 0;

  return (
    <>
      <Modal
        visible={visible}
        transparent
        animationType="slide"
        presentationStyle="overFullScreen"
        onRequestClose={onClose}
      >
        <View style={styles.root}>
          <Pressable style={styles.dim} onPress={onClose} />
          <View style={[styles.card, dark && styles.cardDark, { maxHeight, paddingBottom: Math.max(bottomInset, 12) + 8 }]}>
            <View style={styles.closeWrap}>
              <Pressable style={styles.closeRing} onPress={onClose} hitSlop={14} accessibilityLabel="Close">
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.scrollContent}
              bounces
            >
              <CheckoutText style={[styles.sheetTitle, dark && styles.textDark]}>Bill Summary</CheckoutText>

              {serverBill ? (
                <>
                  <BillLineRow
                    label="Item total"
                    valueNode={
                      showItemTotalStrike && itemTotalStrikeValue > itemTotalNetValue + 0.005 ? (
                        <View style={styles.deliveryValueCluster}>
                          <AnimatedAsStrike value={itemTotalStrikeValue} />
                          <AnimatedBillValue value={itemTotalNetValue} />
                        </View>
                      ) : (
                        <AnimatedBillValue value={serverBill.itemTotal} />
                      )
                    }
                  />

                  {flashSaleBillLine != null && flashSaleBillLine.amount > 0.005 ? (
                    <BillLineRow
                      label={flashSaleBillLine.label}
                      rowStyle={styles.membershipBenefitRow}
                      labelStyle={styles.membershipBenefitLabel}
                      valueNode={
                        <CheckoutText style={styles.waivedValue}>
                          − {fmt(flashSaleBillLine.amount)}
                        </CheckoutText>
                      }
                    />
                  ) : null}

                  {serverBill.addonTotal > 0.005 ? (
                    <BillLineRow label="Add-ons" value={fmt(serverBill.addonTotal)} />
                  ) : null}

                  {packagingInr > 0.005 ? (
                    <BillLineRow
                      label="Restaurant packaging charges"
                      value={fmt(packagingInr)}
                      subtext="This is decided & charged by the restaurant"
                      dashedUnderline
                      onLabelPress={() => setInfoModal("packaging")}
                    />
                  ) : packagingQuote > 0.005 ? (
                    <BillLineRow
                      label="Restaurant packaging charges"
                      valueNode={<DeliveryFeeValue originalInr={packagingQuote} currentInr={0} />}
                      subtext="This is decided & charged by the restaurant"
                      dashedUnderline
                      onLabelPress={() => setInfoModal("packaging")}
                    />
                  ) : (
                    <BillLineRow
                      label="Restaurant packaging charges"
                      valueNode={
                        <CheckoutText style={[styles.lineValue, styles.noteValue, dark && styles.textDark]}>
                          Nope, that's not fair.
                        </CheckoutText>
                      }
                      dashedUnderline
                      onLabelPress={() => setInfoModal("packaging")}
                    />
                  )}

                  {showDeliveryFeeRow ? (
                    deliveryUnconfirmed ? (
                      <BillLineRow
                        label="Delivery fee"
                        valueNode={
                          <CheckoutText
                            style={[styles.lineValue, styles.noteValue, dark && styles.textDark]}
                            numberOfLines={2}
                          >
                            {deliveryFeePending
                              ? "Select delivery address to calculate"
                              : "Calculating delivery fee…"}
                          </CheckoutText>
                        }
                      />
                    ) : (
                    <>
                      <BillLineRow
                        label={deliveryPartnerFeeLabel}
                        dashedUnderline
                        onLabelPress={() => setDeliveryBreakdownOpen(true)}
                        valueNode={
                          <DeliveryFeeValue
                            originalInr={deliveryOriginalInr}
                            currentInr={deliveryCurrentInr}
                          />
                        }
                      />
                      {membershipBenefitRow ? (
                        <BillLineRow
                          label={membershipBenefitRow.label}
                          rowStyle={styles.membershipBenefitRow}
                          labelStyle={styles.membershipBenefitLabel}
                          valueNode={
                            membershipBenefitRow.waived != null ? (
                              <CheckoutText style={styles.waivedValue}>
                                − {fmt(membershipBenefitRow.waived)}
                              </CheckoutText>
                            ) : undefined
                          }
                        />
                      ) : null}
                    </>
                    )
                  ) : null}

                  {platformInr > 0.005 ? (
                    <BillLineRow
                      label="Platform fee"
                      value={fmt(platformInr)}
                      dashedUnderline
                      onLabelPress={() => setInfoModal("platform")}
                    />
                  ) : platformQuote > 0.005 ? (
                    <BillLineRow
                      label="Platform fee"
                      valueNode={<DeliveryFeeValue originalInr={platformQuote} currentInr={0} />}
                      dashedUnderline
                      onLabelPress={() => setInfoModal("platform")}
                    />
                  ) : null}

                  <View style={styles.handlingRow}>
                    <CheckoutText
                      style={[styles.plainLabelText, dark && styles.textDark]}
                      numberOfLines={1}
                    >
                      Handling fee
                    </CheckoutText>
                    <Text numberOfLines={1} style={styles.handlingValueLine}>
                      <Text style={[styles.strikeValue, dark && styles.strikeDark]}>
                        {fmt(HANDLING_FEE_LIST_INR)}
                      </Text>
                      <Text style={styles.handlingNote}>{"  seriously 🤔"}</Text>
                    </Text>
                  </View>

                  {surgeInr > 0.005 ? (
                    <BillLineRow label="Surge fee" value={fmt(surgeInr)} />
                  ) : surgeQuote > 0.005 ? (
                    <BillLineRow
                      label="Surge fee"
                      valueNode={<DeliveryFeeValue originalInr={surgeQuote} currentInr={0} />}
                    />
                  ) : null}

                  {smallOrderInr > 0.005 && deliveryType === "delivery" ? (
                    <BillLineRow
                      label="Small order fee"
                      value={fmt(smallOrderInr)}
                    />
                  ) : smallOrderQuote > 0.005 && deliveryType === "delivery" ? (
                    <BillLineRow
                      label="Small order fee"
                      valueNode={<DeliveryFeeValue originalInr={smallOrderQuote} currentInr={0} />}
                    />
                  ) : null}

                  {convenienceInr > 0.005 ? (
                    <BillLineRow label="Convenience fee" value={fmt(convenienceInr)} />
                  ) : convenienceQuote > 0.005 ? (
                    <BillLineRow
                      label="Convenience fee"
                      valueNode={<DeliveryFeeValue originalInr={convenienceQuote} currentInr={0} />}
                    />
                  ) : null}

                  {miscFeeQuote > 0.005 ? (
                    <BillLineRow
                      label="Fee"
                      valueNode={<DeliveryFeeValue originalInr={miscFeeQuote} currentInr={0} />}
                    />
                  ) : null}

                  {billSubscriptionCharges.map((c, idx) => (
                    <BillLineRow key={`sub-${c.ruleId ?? c.meta?.planId ?? idx}`} label={c.label} value={fmt(c.amount)} />
                  ))}

                  {gstAndOtherBreakdown != null && gstAndOtherBreakdown.total > 0.005 ? (
                    <BillLineRow
                      label="GST (govt. taxes)"
                      valueNode={<AnimatedBillValue value={gstAndOtherBreakdown.total} />}
                      dashedUnderline
                      onLabelPress={onGstInfoPress}
                    />
                  ) : null}

                  {tipLineAmount > 0.005 ? (
                    <BillLineRow
                      label="Delivery tip"
                      valueNode={<AnimatedBillValue value={tipLineAmount} />}
                    />
                  ) : null}

                  {donationLineAmount > 0.005 ? (
                    <BillLineRow
                      label="Feeding India"
                      valueNode={<AnimatedBillValue value={donationLineAmount} />}
                    />
                  ) : null}

                  <View style={[styles.sectionDivider, dark && styles.dividerDark]} />
                  <BillLineRow
                    label="Grand Total"
                    valueNode={
                      <AnimatedBillValue value={grandTotalShown} style={styles.grandTotalValue} />
                    }
                  />

                  {discountRows.map((d, idx) => (
                    <BillLineRow
                      key={`disc-${d.ruleId ?? idx}-${d.label}`}
                      label={d.label}
                      valueNode={<AnimatedBillValue value={d.amount} prefix="- " style={[styles.discountValue, dark && styles.discountValueDark]} />}
                      labelAccent
                      rowStyle={styles.discountRow}
                    />
                  ))}

                  {discountRowsGap > 0.005 ? (
                    <BillLineRow
                      label="Other discounts"
                      subtext="Applied offers not listed above"
                      valueNode={
                        <AnimatedBillValue value={discountRowsGap} prefix="- " style={[styles.discountValue, dark && styles.discountValueDark]} />
                      }
                      labelAccent
                      rowStyle={styles.discountRow}
                    />
                  ) : null}

                  {walletDeduction > 0.005 ? (
                    <BillLineRow
                      label="Using GatiCash"
                      valueNode={
                        <AnimatedBillValue
                          value={walletDeduction}
                          prefix="- "
                          style={styles.walletDiscountValue}
                        />
                      }
                      labelAccent
                      rowStyle={styles.discountRow}
                    />
                  ) : null}

                  {missedOfferDiscount > 0.005 ? (
                    <BillLineRow
                      label={missedOfferUnlockLabel}
                      valueNode={
                        <AnimatedBillValue value={missedOfferDiscount} prefix="- " style={[styles.discountValue, dark && styles.discountValueDark]} />
                      }
                      labelAccent
                      rowStyle={styles.discountRow}
                    />
                  ) : null}

                  {pendingWalletCredit > 0.005 ? (
                    <BillLineRow
                      label="Add to GatiCash wallet"
                      valueNode={
                        <AnimatedBillValue
                          value={pendingWalletCredit}
                          prefix="+ "
                          style={styles.pendingWalletValue}
                        />
                      }
                      rowStyle={styles.pendingWalletRow}
                    />
                  ) : null}

                  {payGapReasons.map((reason) => (
                    <BillLineRow
                      key={reason.key}
                      label={reason.label}
                      subtext={reason.subtext}
                      valueNode={
                        <AnimatedBillValue
                          value={reason.amount}
                          prefix={reason.isAdd ? "+ " : "- "}
                          style={
                            reason.isAdd
                              ? [styles.pendingWalletValue]
                              : [styles.discountValue, dark && styles.discountValueDark]
                          }
                        />
                      }
                      labelAccent={!reason.isAdd}
                      rowStyle={reason.isAdd ? styles.pendingWalletRow : styles.discountRow}
                    />
                  ))}

                  <View style={styles.toPayRow}>
                    <View style={styles.toPayLabelCol}>
                      <CheckoutText style={[styles.toPayLabel, dark && styles.textDark]}>To pay</CheckoutText>
                      {fullyPaidByGatiCash ? (
                        <CheckoutText style={styles.toPayGatiCashHint}>100% GatiCash used</CheckoutText>
                      ) : deliveryUnconfirmed ? (
                        <CheckoutText style={styles.toPayPendingHint}>
                          {deliveryFeePending
                            ? "Delivery fee not included yet"
                            : "Updating delivery fee…"}
                        </CheckoutText>
                      ) : null}
                    </View>
                    {walletDeduction > 0.005 && toPayDisplay + walletDeduction > toPayDisplay + 0.005 ? (
                      <View style={styles.deliveryValueCluster}>
                        <AnimatedAsStrike value={Math.round((toPayDisplay + walletDeduction) * 100) / 100} />
                        <AnimatedBillValue value={toPayDisplay} style={[styles.toPayValue, dark && styles.textDark]} />
                      </View>
                    ) : (
                      <AnimatedBillValue value={toPayDisplay} style={[styles.toPayValue, dark && styles.textDark]} />
                    )}
                  </View>

                  {showSavingsBanner ? (
                    <BillSavingsBanner
                      totalSaved={savingsBannerTotal}
                      subscriptionWaived={subscriptionWaivedInr}
                      planName={subscriptionPlanName}
                      flashSaleSaved={flashSaleBillLine?.amount ?? 0}
                    />
                  ) : null}

                  <CheckoutGratitudeSections
                    tipValue={tipValue}
                    onTipSelect={onTipSelect}
                    tipCustomMode={tipCustomMode}
                    onTipCustomMode={onTipCustomMode}
                    tipCustomInput={tipCustomInput}
                    onTipCustomInputChange={onTipCustomInputChange}
                    donationEnabled={donationEnabled}
                    donationPreset={donationPreset}
                    donationAmount={donationAmount}
                    onDonationPresetPress={onDonationPresetPress}
                    onDonationClear={onDonationClear}
                    onDonationAmountChange={onDonationAmountChange}
                    onFeedingInfoPress={onFeedingInfoPress}
                    onDonateEveryOrderPress={onDonateEveryOrderPress}
                    donationScope={donationScope}
                    sectionOrder="tip-first"
                    showTip={showTip}
                    showDonation={showDonation}
                  />
                </>
              ) : (
                <CheckoutText style={styles.emptyText}>
                  {billingError
                    ? "Could not load bill from server. Check your connection and try again."
                    : "Calculating bill on server…"}
                </CheckoutText>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <BillInfoModal
        visible={infoModal === "packaging"}
        title="Restaurant packaging charges"
        body="GatiMitra has no role to play in packaging charges. These are set by the restaurants."
        onClose={() => setInfoModal(null)}
      />
      <BillInfoModal
        visible={infoModal === "platform"}
        title="Platform Fee"
        body="This small fee helps us pay the bills so that we can keep GatiMitra running."
        onClose={() => setInfoModal(null)}
      />

      <DeliveryFeeBreakdownModal
        visible={deliveryBreakdownOpen}
        onClose={() => setDeliveryBreakdownOpen(false)}
        planName={subscriptionPlanName}
        distanceKm={distanceKm}
        baseFeeInr={deliveryOriginalInr}
        currentDeliveryInr={deliveryCurrentInr}
        smallOrderInr={smallOrderInr}
        subscriptionWaivedInr={subscriptionWaivedInr}
        deliverySubtext={deliverySubtext}
        subscriptionDeliveryPartial={subscriptionDeliveryBenefitApplied?.isPartial === true}
        subscriptionCoveredRadiusKm={subscriptionDeliveryBenefitApplied?.coveredRadiusKm}
      />
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end" },
  dim: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(15, 23, 42, 0.5)" },
  card: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 0,
    paddingTop: 0,
    width: "100%",
  },
  closeWrap: { alignItems: "center", marginTop: -22, marginBottom: 10, zIndex: 4 },
  closeRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#111111",
    alignItems: "center",
    justifyContent: "center",
    elevation: 6,
  },
  scrollContent: { paddingBottom: 28, paddingHorizontal: 18 },
  sheetTitle: {
    fontSize: 20,
    fontWeight: "800",
    color: "#111827",
    marginBottom: 12,
    letterSpacing: -0.3,
  },
  lineRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingVertical: 8,
    gap: 12,
  },
  lineLeft: { flex: 1, minWidth: 0 },
  dashedLabelWrap: {
    alignSelf: "flex-start",
    borderBottomWidth: 1,
    borderStyle: "dashed",
    borderColor: "#94A3B8",
    paddingBottom: 1,
  },
  dashedLabelText: { fontSize: 14, fontWeight: "600", color: "#111827" },
  plainLabelText: { fontSize: 14, fontWeight: "600", color: "#111827" },
  lineSubtext: { fontSize: 11, color: GM.textSecondary, marginTop: 4, lineHeight: 15, maxWidth: 260 },
  membershipBenefitRow: { paddingTop: 0, paddingBottom: 6 },
  membershipBenefitLabel: { fontSize: 12, fontWeight: "500", color: "#6B7280" },
  lineValue: { fontSize: 14, fontWeight: "600", color: "#111827", flexShrink: 0 },
  noteValue: { flexShrink: 1, maxWidth: 168, textAlign: "right" },
  handlingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    gap: 8,
  },
  handlingValueLine: { flexShrink: 0, textAlign: "right" },
  handlingNote: { fontSize: 13, fontWeight: "600", color: "#6B7280" },
  deliveryValueCluster: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  strikeValue: {
    fontSize: 14,
    fontWeight: "500",
    color: "#94A3B8",
    textDecorationLine: "line-through",
    textDecorationColor: "#94A3B8",
  },
  waivedValue: { fontSize: 14, fontWeight: "700", color: GM.emerald },
  sectionDivider: { height: StyleSheet.hairlineWidth, backgroundColor: "#E5E7EB", marginVertical: 8 },
  grandTotalValue: { fontSize: 15, fontWeight: "800" },
  discountRow: { paddingVertical: 6 },
  discountLabel: { color: BILL_DISCOUNT_COLOR, fontWeight: "600" },
  discountValue: { color: BILL_DISCOUNT_COLOR, fontWeight: "700" },
  walletDiscountValue: { color: GM.splashMint, fontWeight: "700" },
  pendingWalletRow: { paddingVertical: 6 },
  pendingWalletValue: { color: "#0F766E", fontWeight: "700" },
  toPayRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingTop: 8,
    paddingBottom: 4,
  },
  toPayLabelCol: { flexShrink: 1, paddingRight: 12 },
  toPayLabel: { fontSize: 17, fontWeight: "800", color: "#111827" },
  toPayGatiCashHint: {
    marginTop: 2,
    fontSize: 12,
    fontWeight: "600",
    color: GM.splashMint,
  },
  toPayPendingHint: {
    marginTop: 2,
    fontSize: 11,
    fontWeight: "600",
    color: "#6B7280",
  },
  toPayValue: { fontSize: 20, fontWeight: "800", color: "#111827" },
  savingsBannerOuter: { marginTop: 16, marginHorizontal: -18, alignSelf: "stretch" },
  savedZigzagTop: { marginBottom: -1 },
  savedZigzagBottom: { marginTop: -1 },
  savingsBanner: {
    backgroundColor: SAVINGS_BANNER_BG,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  savingsText: {
    fontSize: 13,
    fontWeight: "600",
    color: SAVINGS_TEXT_COLOR,
    lineHeight: 19,
    textAlign: "center",
  },
  savingsBrand: { fontWeight: "800", color: SAVINGS_PLAN_GOLD },
  brandText: { color: GM.emerald, fontWeight: "700" },
  emptyText: {
    fontSize: 14,
    color: GM.textSecondary,
    lineHeight: 21,
    paddingVertical: 24,
    textAlign: "center",
  },
  infoBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.45)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 28,
  },
  infoCard: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#fff",
    borderRadius: 16,
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 12,
  },
  infoTitle: { fontSize: 17, fontWeight: "800", color: "#111827", marginBottom: 12 },
  infoBody: { fontSize: 14, color: "#4B5563", lineHeight: 21, marginBottom: 8 },
  infoOkBtn: { alignItems: "center", paddingVertical: 14 },
  infoOkText: { fontSize: 15, fontWeight: "800", color: OKAY_COLOR, letterSpacing: 0.5 },
  breakdownCard: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: "#fff",
    borderRadius: 16,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 8,
  },
  breakdownLine: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 4,
  },
  breakdownLineLeft: { flex: 1, minWidth: 0 },
  breakdownTitle: { fontSize: 15, fontWeight: "700", color: "#111827" },
  breakdownSub: { fontSize: 12, color: GM.textSecondary, marginTop: 4, lineHeight: 16 },
  breakdownAmount: { fontSize: 15, fontWeight: "700", color: "#111827", flexShrink: 0 },
  breakdownDivider: { height: StyleSheet.hairlineWidth, backgroundColor: "#E5E7EB", marginVertical: 12 },
  breakdownNetLabel: { fontSize: 15, fontWeight: "800", color: "#111827" },
  breakdownNetAmount: { fontSize: 16, fontWeight: "800", color: "#111827" },
  cardDark: { backgroundColor: MerchantDarkPalette.card },
  textDark: { color: MerchantDarkPalette.text },
  mutedDark: { color: MerchantDarkPalette.textMuted },
  dividerDark: { backgroundColor: MerchantDarkPalette.border },
  strikeDark: { color: MerchantDarkPalette.textMuted },
  dashedLabelWrapDark: { borderColor: MerchantDarkPalette.textDim },
  okDark: { color: MerchantDarkPalette.accent },
  discountLabelDark: { color: MerchantDarkPalette.accent, fontWeight: "600" },
  discountValueDark: { color: MerchantDarkPalette.accent, fontWeight: "700" },
  savingsBannerDark: { backgroundColor: "rgba(45, 212, 191, 0.16)" },
  savingsTextDark: { color: MerchantDarkPalette.accent },
});
