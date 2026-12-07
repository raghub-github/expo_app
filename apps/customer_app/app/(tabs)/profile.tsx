/**
 * Profile tab — GatiMitra-style account card with GMitra Plus subscription strip.
 */

import { useCallback, useMemo, useState, useEffect, useRef } from "react";
import { AppText } from "@/components/AppText";

import { View, ScrollView, TouchableOpacity, StyleSheet, Alert, Pressable, ActivityIndicator, Animated } from "react-native";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { useAppSafeAreaInsets } from "@/hooks/useAppSafeAreaInsets";
import { useIsFocused } from "@react-navigation/native";
import { useFocusEffect, useRouter } from "expo-router";
import { markWalletEntrySource } from "@/store/walletChromeStore";
import { StatusBar } from "expo-status-bar";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BrandingFooter } from "@/components/BrandingFooter";
import { shareReferralCode } from "@/lib/referralShare";
import { presentReferralCopy } from "@/lib/referralCopy";
import { isCustomProfileUploadUrl, markAvatarUriPrefetched, resolveStoredProfileAvatarUri } from "@/lib/emailAvatar";
import { getNameInitials } from "@/lib/nameInitials";
import { useProfile } from "@/hooks/useProfile";
import { useCurrentSubscription, useCheckoutSubscriptionPlan } from "@/hooks/useCustomerSubscription";
import {
  formatPlanPriceLine,
  formatSubscriptionExpiryCountdown,
  startCustomerSubscriptionCheckout,
  verifyCustomerSubscriptionCheckout,
} from "@/services/subscription.service";
import { RazorpayCheckoutModal, type RazorpayPaymentResult } from "@/components/RazorpayCheckoutModal";
import { GmitraPlusMembershipSheet } from "@/components/profile/GmitraPlusMembershipSheet";
import { MembershipActiveSheet } from "@/components/profile/MembershipActiveSheet";
import { ProfilePhotoSourceSheet } from "@/components/profile/ProfilePhotoSourceSheet";
import { ProfilePhotoViewerSheet } from "@/components/profile/ProfilePhotoViewerSheet";
import { ProfileSocialIconsRow } from "@/components/profile/ProfileSocialIconsRow";
import { applyLightScreenStatusBarChrome } from "@/lib/applyHomeStatusBar";
import { STATUS_BAR_TO_HEADER_GAP, resolveCustomerBottomNavHeight } from "@/constants/layout";
import { profileService, type UserProfile } from "@/services/profile.service";
import { referralService } from "@/services/referral.service";
import { invalidateProfileCache, PROFILE_QUERY_KEY, writeCachedProfile } from "@/lib/profileCache";
import { CURRENT_SUBSCRIPTION_QUERY_KEY } from "@/lib/subscriptionCache";
import { formatMembershipExpiryRow } from "@/lib/subscriptionExpiry";
import { useTabScreenDebug } from "@/lib/tabNavDebug";

import { GatiMitraColors } from "@/constants/gatimitra";

const GREEN = GatiMitraColors.primaryMint;
const GREEN_DARK = "#15803D";
const TEXT = "#111827";
const MUTED = "#6B7280";
const BORDER = "#E5E7EB";
const PAGE_BG = "#F3F4F6";
function MembershipExpirySlider({
  dateLabel,
  daysLabel,
  expired,
}: {
  dateLabel: string;
  daysLabel: string | null;
  expired: boolean;
}) {
  const slides = expired || !daysLabel || daysLabel === dateLabel ? [dateLabel] : [dateLabel, daysLabel];
  const [index, setIndex] = useState(0);
  const translateY = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const slideKey = slides.join("|");

  useEffect(() => {
    setIndex(0);
    translateY.setValue(0);
    opacity.setValue(1);
    if (slides.length < 2) return;
    const timer = setInterval(() => {
      Animated.parallel([
        Animated.timing(translateY, { toValue: -22, duration: 520, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0, duration: 420, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (!finished) return;
        setIndex((current) => (current + 1) % slides.length);
        translateY.setValue(22);
        Animated.parallel([
          Animated.timing(translateY, { toValue: 0, duration: 620, useNativeDriver: true }),
          Animated.timing(opacity, { toValue: 1, duration: 480, useNativeDriver: true }),
        ]).start();
      });
    }, 30_000);
    return () => clearInterval(timer);
  }, [opacity, slideKey, slides.length, translateY]);

  return (
    <View style={styles.plusStripCountdown}>
      <View style={styles.plusStripSlideWindow}>
        <Animated.View style={{ transform: [{ translateY }], opacity }}>
          <AppText
            style={[styles.plusStripCountdownTime, expired && styles.plusStripCountdownExpired]}
            numberOfLines={1}
          >
            {slides[index] ?? slides[0]}
          </AppText>
        </Animated.View>
      </View>
    </View>
  );
}

const GOLD = "#F59E0B";
const GOLD_SOFT = "#FEF3C7";

type MenuItem = {
  id: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  path: string | null;
  badge?: string;
};

export default function ProfileScreen() {
  useTabScreenDebug("profile");
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useAppSafeAreaInsets();
  const isFocused = useIsFocused();
  /** Solid status-bar pad — content scrolls below icons, never under them. */
  const statusBarPad = insets.top;
  const profileContentTopPad = STATUS_BAR_TO_HEADER_GAP + 6;
  const { data: profile } = useProfile();
  const { data: subscriptionStatus, isFetched: subscriptionFetched } = useCurrentSubscription(true);
  const { checkoutPlan, defaultPrice } = useCheckoutSubscriptionPlan();
  const payableInr = defaultPrice
    ? Math.max(0, Math.round(defaultPrice.totalAmount > 0 ? defaultPrice.totalAmount : defaultPrice.amount))
    : null;
  const plusHighlightPrice = payableInr != null ? `₹${payableInr}` : null;
  const plusCtaSubtitle =
    defaultPrice && payableInr != null
      ? `₹${payableInr} for 1 ${defaultPrice.cycleLabel}`
      : defaultPrice
        ? formatPlanPriceLine(defaultPrice)
        : null;

  // Light Profile page → dark status icons. Home re-applies white on focus.
  useFocusEffect(
    useCallback(() => {
      applyLightScreenStatusBarChrome(PAGE_BG);
      void queryClient.invalidateQueries({ queryKey: ["referral", "config", "customer"] });
      // Respect staleTime — invalidate-on-every-focus forced a /subscription/current
      // round trip even when the profile tab was revisited within a minute.
      void queryClient.refetchQueries({
        queryKey: CURRENT_SUBSCRIPTION_QUERY_KEY,
        type: "active",
        stale: true,
      });
      void queryClient.invalidateQueries({ queryKey: PROFILE_QUERY_KEY });
    }, [queryClient])
  );

  const displayName = profile?.full_name?.trim() || t("common.customer");
  const initials = useMemo(() => getNameInitials(displayName), [displayName]);
  const email = profile?.email?.trim() || null;
  const lifetimeSavingsDisplay = useMemo(() => {
    const amount = profile?.lifetime_savings_inr ?? 0;
    const rounded = Math.round(Math.max(0, amount));
    return rounded.toLocaleString("en-IN");
  }, [profile?.lifetime_savings_inr]);
  const referralCode = profile?.referral_code ?? null;
  const { data: referralConfig } = useQuery({
    queryKey: ["referral", "config", "customer"],
    queryFn: () => referralService.getConfig(),
    staleTime: 5 * 60_000,
  });
  const showReferralUi = referralConfig?.referralEnabled === true;
  const referralCopy = presentReferralCopy({
    audience: "customer",
    referralEnabled: referralConfig?.referralEnabled,
    rewardEnabled: referralConfig?.rewardEnabled,
    rewardsPaused: referralConfig?.rewardSummary?.rewardsPaused,
    currency: referralConfig?.currency,
    minOrderAmount: referralConfig?.minOrderAmount,
    requireKyc: referralConfig?.requireKyc,
    firstOrderOnly: referralConfig?.firstOrderOnly,
    milestones: referralConfig?.milestones,
  });
  const customerId = profile?.customer_id ?? profile?.user_id ?? null;
  const isEmailVerified = profile?.is_email_verified ?? false;
  const profileImageUrl = profile?.profile_image_url?.trim() || null;
  const hasCustomUpload = isCustomProfileUploadUrl(profileImageUrl);
  const avatarCandidates = useMemo(() => {
    const abs = resolveStoredProfileAvatarUri(profileImageUrl);
    return abs ? [abs] : [];
  }, [profileImageUrl]);
  const [avatarIndex, setAvatarIndex] = useState(0);
  const [membershipSheetVisible, setMembershipSheetVisible] = useState(false);
  const [membershipActiveSheet, setMembershipActiveSheet] = useState<{
    planName: string;
    expiryLine: string | null;
  } | null>(null);
  const [membershipPaying, setMembershipPaying] = useState(false);
  const [razorpayVisible, setRazorpayVisible] = useState(false);
  const [razorpayParams, setRazorpayParams] = useState<{
    orderId: string;
    keyId: string;
    amount: number;
  } | null>(null);
  const membershipPayRef = useRef<{
    planId: number;
    billingCycle: "weekly" | "monthly" | "yearly";
  } | null>(null);
  const [photoSourceSheetVisible, setPhotoSourceSheetVisible] = useState(false);
  const [photoViewerVisible, setPhotoViewerVisible] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const avatarUri = avatarCandidates[avatarIndex] ?? null;
  const showAvatarImage = !!avatarUri;
  const subscriptionActive = subscriptionFetched
    ? subscriptionStatus?.active === true
    : profile?.gmitra_plus_active ?? false;
  const subscriptionRecord = subscriptionStatus?.subscription ?? null;
  const subscriptionExpired = useMemo(() => {
    if (subscriptionActive || !subscriptionRecord) return false;
    const status = subscriptionRecord.status?.trim().toLowerCase() ?? "";
    if (status === "expired" || status === "cancelled" || status === "canceled" || status === "refunded") {
      return true;
    }
    const endMs = Date.parse(subscriptionRecord.expiresAt ?? "");
    return Number.isFinite(endMs) && endMs <= Date.now();
  }, [subscriptionActive, subscriptionRecord]);
  const subscriptionPlanName =
    (subscriptionActive || subscriptionExpired
      ? subscriptionRecord?.planName || subscriptionStatus?.plan?.planName
      : checkoutPlan?.planName || checkoutPlan?.name) || "GMitra Plus";
  const membershipExpiryIso =
    subscriptionActive || subscriptionExpired
      ? subscriptionRecord?.expiresAt?.trim() || null
      : null;
  const [expiryNow, setExpiryNow] = useState(() => new Date());
  useEffect(() => {
    if (!subscriptionActive || !membershipExpiryIso) return;
    const id = setInterval(() => setExpiryNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, [subscriptionActive, membershipExpiryIso]);
  const membershipExpiryRow = useMemo(() => {
    if (!subscriptionActive && !subscriptionExpired) return null;
    return formatMembershipExpiryRow(membershipExpiryIso, expiryNow, subscriptionExpired);
  }, [subscriptionActive, subscriptionExpired, membershipExpiryIso, expiryNow]);
  const membershipExpiryCountdown = useMemo(() => {
    if (!subscriptionActive) return null;
    return formatSubscriptionExpiryCountdown(membershipExpiryIso);
  }, [subscriptionActive, membershipExpiryIso]);

  useEffect(() => {
    setAvatarIndex(0);
  }, [avatarCandidates]);

  const handleAvatarError = useCallback(() => {
    setAvatarIndex((current) => {
      if (current + 1 < avatarCandidates.length) return current + 1;
      return current;
    });
  }, [avatarCandidates.length]);

  const pickProfilePhoto = useCallback(
    async (source: "camera" | "library") => {
      try {
        const perm =
          source === "camera"
            ? await ImagePicker.requestCameraPermissionsAsync()
            : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          Alert.alert("Permission needed", "Allow access to update your profile photo.");
          return;
        }

        const res =
          source === "camera"
            ? await ImagePicker.launchCameraAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                allowsEditing: true,
                aspect: [1, 1],
                quality: 0.85,
              })
            : await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                allowsEditing: true,
                aspect: [1, 1],
                quality: 0.85,
              });

        if (res.canceled || !res.assets?.[0]?.uri) return;

        const asset = res.assets[0];
        const name = asset.fileName ?? `profile-${Date.now()}.jpg`;
        const mimeType = asset.mimeType ?? "image/jpeg";

        setUploadingPhoto(true);
        const { profile_image_url } = await profileService.uploadProfileImage({
          uri: asset.uri,
          name,
          mimeType,
        });

        queryClient.setQueryData<UserProfile>(PROFILE_QUERY_KEY, (prev) => {
          if (!prev || typeof prev !== "object") return prev;
          const next = { ...prev, profile_image_url };
          void writeCachedProfile(next);
          return next;
        });
        setAvatarIndex(0);
        void invalidateProfileCache(queryClient);
      } catch (err) {
        Alert.alert(
          "Upload failed",
          err instanceof Error ? err.message : "Could not upload profile photo. Try again."
        );
      } finally {
        setUploadingPhoto(false);
      }
    },
    [queryClient]
  );

  const handleChangePhoto = useCallback(() => {
    if (uploadingPhoto) return;
    setPhotoSourceSheetVisible(true);
  }, [uploadingPhoto]);

  const handleAvatarPress = useCallback(() => {
    if (uploadingPhoto) return;
    if (showAvatarImage) {
      setPhotoViewerVisible(true);
      return;
    }
    setPhotoSourceSheetVisible(true);
  }, [uploadingPhoto, showAvatarImage]);

  const copyToClipboard = useCallback(async (text: string, label: string) => {
    if (!text) return;
    try {
      await Clipboard.setStringAsync(text);
      Alert.alert("Copied", `${label} copied to clipboard`);
    } catch {
      Alert.alert("Error", "Could not copy");
    }
  }, []);

  const subscriptionBenefits = useMemo(() => {
    const planBenefits = subscriptionStatus?.plan?.benefits;
    if (planBenefits?.length) return planBenefits;
    if (checkoutPlan?.benefits?.length) return checkoutPlan.benefits;
    if (subscriptionActive) {
      return ["Your membership benefits apply automatically on eligible orders."];
    }
    return [];
  }, [subscriptionStatus?.plan?.benefits, checkoutPlan?.benefits, subscriptionActive]);

  const freeDeliveryNote = useMemo(() => {
    const freeDeliveryRadius = subscriptionStatus?.plan?.maxFreeDeliveryRadiusKm;
    if (!subscriptionStatus?.plan?.freeDeliveryEnabled || freeDeliveryRadius == null) return null;
    return `Free delivery within ${freeDeliveryRadius} km on eligible orders.`;
  }, [
    subscriptionStatus?.plan?.freeDeliveryEnabled,
    subscriptionStatus?.plan?.maxFreeDeliveryRadiusKm,
  ]);

  const handleSubscriptionPress = useCallback(() => {
    setMembershipSheetVisible(true);
  }, []);

  const paymentErrorMessage = (error: unknown, fallback: string) => {
    const data = (error as { response?: { data?: { error?: string; message?: string } } })?.response?.data;
    return data?.error || data?.message || (error instanceof Error ? error.message : fallback);
  };

  const openMembershipActiveSheet = useCallback(
    (planName: string) => {
      const fresh = queryClient.getQueryData<{ subscription?: { expiresAt?: string | null } | null }>(
        CURRENT_SUBSCRIPTION_QUERY_KEY
      );
      setMembershipSheetVisible(false);
      setMembershipActiveSheet({
        planName,
        expiryLine: formatSubscriptionExpiryCountdown(fresh?.subscription?.expiresAt),
      });
    },
    [queryClient]
  );

  const confirmMembershipPayment = useCallback(
    async (result: RazorpayPaymentResult) => {
      const pending = membershipPayRef.current;
      if (!pending) return;
      setMembershipPaying(true);
      try {
        await verifyCustomerSubscriptionCheckout({
          planId: pending.planId,
          billingCycle: pending.billingCycle,
          razorpayOrderId: result.razorpayOrderId,
          razorpayPaymentId: result.razorpayPaymentId,
          razorpaySignature: result.razorpaySignature,
        });
        membershipPayRef.current = null;
        setRazorpayVisible(false);
        setRazorpayParams(null);
        await queryClient.refetchQueries({ queryKey: CURRENT_SUBSCRIPTION_QUERY_KEY });
        await queryClient.invalidateQueries({ queryKey: PROFILE_QUERY_KEY });
        openMembershipActiveSheet(subscriptionPlanName);
      } catch (error) {
        // Razorpay already reported success, so the money is captured. The
        // webhook / reconciler activates the membership from the server side —
        // never tell the customer it failed (they would pay a second time).
        membershipPayRef.current = null;
        setRazorpayVisible(false);
        setRazorpayParams(null);
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status === 400) {
          Alert.alert(
            "Payment not applied",
            paymentErrorMessage(error, "This payment could not be applied to your membership.")
          );
        } else {
          Alert.alert(
            "Payment received",
            "We're confirming your membership. It will activate automatically in a few minutes, so there's no need to pay again."
          );
          setTimeout(() => {
            void queryClient.invalidateQueries({ queryKey: CURRENT_SUBSCRIPTION_QUERY_KEY });
            void queryClient.invalidateQueries({ queryKey: PROFILE_QUERY_KEY });
          }, 60_000);
        }
      } finally {
        setMembershipPaying(false);
      }
    },
    [openMembershipActiveSheet, queryClient, subscriptionPlanName]
  );

  const handleJoinMembership = useCallback(async () => {
    if (subscriptionActive || membershipPaying) return;
    const planId = checkoutPlan?.id;
    const cycle = defaultPrice?.billingCycle;
    const billingCycle = cycle === "weekly" || cycle === "monthly" || cycle === "yearly" ? cycle : null;
    if (!planId || !billingCycle) {
      Alert.alert("Membership unavailable", "No membership plan is available to buy right now.");
      return;
    }
    setMembershipPaying(true);
    try {
      const order = await startCustomerSubscriptionCheckout({ planId, billingCycle });
      if (order.skipPayment) {
        setMembershipSheetVisible(false);
        await queryClient.refetchQueries({ queryKey: CURRENT_SUBSCRIPTION_QUERY_KEY });
        await queryClient.invalidateQueries({ queryKey: PROFILE_QUERY_KEY });
        openMembershipActiveSheet(order.planName || subscriptionPlanName);
        return;
      }
      if (!order.orderId || !order.keyId || order.amount == null) {
        throw new Error("Payment could not be started");
      }
      membershipPayRef.current = { planId, billingCycle };
      const dummy =
        order.keyId === "dummy_key" ||
        order.keyId === "dev_sim_key" ||
        order.orderId.startsWith("dummy_");
      if (dummy) {
        setMembershipSheetVisible(false);
        await confirmMembershipPayment({
          razorpayOrderId: order.orderId,
          razorpayPaymentId: `dummy_pay_${Date.now()}`,
          razorpaySignature: "simulated_signature",
        });
        return;
      }
      setMembershipSheetVisible(false);
      setRazorpayParams({
        orderId: order.orderId,
        keyId: order.keyId,
        amount: order.amount,
      });
      // Let the membership sheet finish closing before Razorpay presents.
      await new Promise((resolve) => setTimeout(resolve, 350));
      setRazorpayVisible(true);
    } catch (error) {
      membershipPayRef.current = null;
      Alert.alert("Payment unavailable", paymentErrorMessage(error, "Could not start membership payment."));
    } finally {
      setMembershipPaying(false);
    }
  }, [
    checkoutPlan?.id,
    confirmMembershipPayment,
    defaultPrice?.billingCycle,
    membershipPaying,
    openMembershipActiveSheet,
    queryClient,
    subscriptionActive,
    subscriptionPlanName,
  ]);

  const handleReferNow = useCallback(() => {
    void shareReferralCode(referralCode, displayName, null, referralCopy);
  }, [referralCode, displayName, referralCopy]);

  const addressParts = [
    profile?.address_line1,
    profile?.address_line2,
    [profile?.city, profile?.state, profile?.pincode].filter(Boolean).join(", "),
    profile?.country,
  ].filter(Boolean);
  const addressLine = addressParts.length > 0 ? addressParts.join(", ") : null;

  const menuItems: MenuItem[] = [
    { id: "transactions", label: t("profile.transactions"), icon: "wallet-outline", path: "/wallet" },
    { id: "support", label: t("profile.support"), icon: "chatbubble-ellipses-outline", path: "/support" },
    ...(showReferralUi
      ? [{ id: "rewards", label: t("profile.rewardsAndReferrals"), icon: "gift-outline" as const, path: "/profile/referrals", badge: "New" }]
      : []),
    { id: "addresses", label: t("profile.savedAddresses"), icon: "location-outline", path: "/profile/addresses" },
    { id: "collections", label: t("profile.yourCollections"), icon: "bookmark-outline", path: "/profile/collections" },
    { id: "settings", label: t("profile.settings"), icon: "settings-outline", path: "/profile/settings" },
    { id: "help", label: "Help & Support", icon: "help-buoy-outline", path: "/profile/help" },
    { id: "legal", label: "Legal & Policies", icon: "shield-checkmark-outline", path: "/profile/legal" },
    { id: "about", label: "About", icon: "information-circle-outline", path: "/profile/about" },
    ...( !isEmailVerified && profile?.email
      ? [{ id: "verify", label: t("profile.verifyEmail"), icon: "mail-outline" as const, path: "/profile/verify-email", badge: "!" }]
      : []),
  ];

  return (
    <View style={[styles.screen, { paddingTop: statusBarPad }]}>
      {/* Only while focused — otherwise this dark StatusBar fights Home's light icons. */}
      {isFocused ? <StatusBar style="dark" backgroundColor={PAGE_BG} /> : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: profileContentTopPad,
            paddingBottom: resolveCustomerBottomNavHeight(insets.bottom) + 16,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Profile card — GatiMitra-style with subscription strip */}
        <View style={styles.profileCard}>
          {isEmailVerified ? (
            <View style={styles.verifiedRibbon}>
              <Ionicons name="checkmark-circle" size={13} color="#fff" />
              <AppText style={styles.verifiedRibbonText}>Verified</AppText>
            </View>
          ) : null}
          <View style={styles.profileCardBody}>
            <View style={styles.identityRow}>
              <View style={styles.avatarWrap}>
                <Pressable
                  style={styles.avatar}
                  onPress={handleAvatarPress}
                  disabled={uploadingPhoto}
                  accessibilityRole="button"
                  accessibilityLabel={showAvatarImage ? "View profile photo" : "Change profile photo"}
                >
                  {showAvatarImage ? (
                    <Image
                      source={{ uri: avatarUri }}
                      style={styles.avatarImage}
                      contentFit="cover"
                      transition={0}
                      priority="high"
                      cachePolicy="memory-disk"
                      onLoad={() => markAvatarUriPrefetched(avatarUri)}
                      onError={handleAvatarError}
                    />
                  ) : (
                    <AppText style={styles.avatarText}>{initials}</AppText>
                  )}
                </Pressable>
                <Pressable
                  style={styles.avatarCameraBadge}
                  onPress={handleChangePhoto}
                  disabled={uploadingPhoto}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Change profile photo"
                >
                  {uploadingPhoto ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Ionicons name="camera" size={11} color="#fff" />
                  )}
                </Pressable>
                {isEmailVerified && !showAvatarImage ? (
                  <View style={styles.avatarVerifiedDot}>
                    <Ionicons name="checkmark" size={9} color="#fff" />
                  </View>
                ) : null}
              </View>
              <View style={styles.identityBody}>
                <AppText style={styles.userName} numberOfLines={1}>{displayName}</AppText>
                {email ? (
                  <AppText style={styles.userEmail} numberOfLines={1}>{email}</AppText>
                ) : (
                  <AppText style={styles.userEmail}>Add email in profile</AppText>
                )}
                <Pressable style={styles.editLink} onPress={() => router.push("/profile/edit")}>
                  <AppText style={styles.editLinkText}>{t("profile.editProfile")}</AppText>
                  <Ionicons name="chevron-forward" size={14} color={GREEN} />
                </Pressable>
              </View>
            </View>
          </View>

          <TouchableOpacity
            style={styles.plusStrip}
            activeOpacity={0.88}
            onPress={handleSubscriptionPress}
          >
            <View style={styles.plusCrownRing}>
              <MaterialCommunityIcons name="crown" size={16} color={GOLD} />
            </View>
            <View style={styles.plusStripCopy}>
              <AppText style={styles.plusStripText} numberOfLines={1}>
                {subscriptionActive
                  ? `${subscriptionPlanName} Active`
                  : subscriptionExpired
                    ? subscriptionPlanName
                    : `Join ${subscriptionPlanName}`}
              </AppText>
            </View>
            {membershipExpiryRow ? (
              <MembershipExpirySlider
                dateLabel={membershipExpiryRow.primary}
                daysLabel={membershipExpiryRow.secondary}
                expired={membershipExpiryRow.expired}
              />
            ) : null}
            <Ionicons name="chevron-forward" size={18} color={MUTED} />
          </TouchableOpacity>
        </View>

        <ProfileSocialIconsRow />

        {/* Lifetime savings */}
        <View style={styles.savingsCard}>
          <View style={styles.savingsRow}>
            <View style={styles.savingsIconWrap}>
              <Ionicons name="sparkles-outline" size={18} color={GREEN_DARK} />
            </View>
            <AppText style={styles.savingsLabel} numberOfLines={1}>
              {t("profile.lifetimeSavings")}
            </AppText>
            <AppText style={styles.savingsValue} numberOfLines={1}>
              ₹{lifetimeSavingsDisplay}
            </AppText>
          </View>
        </View>

        {/* Customer / Referral IDs */}
        {(customerId || (showReferralUi && referralCode)) ? (
          <View style={styles.idCard}>
            {customerId ? (
              <TouchableOpacity style={styles.idRow} onPress={() => copyToClipboard(customerId, "Customer ID")}>
                <AppText style={styles.idLabel}>{t("profile.customerId")}</AppText>
                <View style={styles.idValueRow}>
                  <AppText style={styles.idValue}>{customerId}</AppText>
                  <Ionicons name="copy-outline" size={15} color={MUTED} />
                </View>
              </TouchableOpacity>
            ) : null}
            {customerId && showReferralUi && referralCode ? <View style={styles.idDivider} /> : null}
            {showReferralUi && referralCode ? (
              <TouchableOpacity style={styles.idRow} onPress={() => copyToClipboard(referralCode, t("profile.referralId"))}>
                <AppText style={styles.idLabel}>{t("profile.referralId")}</AppText>
                <View style={styles.idValueRow}>
                  <AppText style={styles.idValue}>{referralCode}</AppText>
                  <Ionicons name="copy-outline" size={15} color={MUTED} />
                </View>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {/* Address */}
        <TouchableOpacity style={styles.addressRow} activeOpacity={0.8} onPress={() => router.push("/profile/addresses")}>
          <View style={styles.addressIconWrap}>
            <Ionicons name="location-outline" size={18} color={GREEN} />
          </View>
          <View style={styles.addressCopy}>
            <AppText style={styles.addressTitle}>{addressLine ? "Delivery address" : "Add delivery address"}</AppText>
            <AppText style={styles.addressSub} numberOfLines={2}>
              {addressLine ?? "Save your home or work for faster checkout"}
            </AppText>
          </View>
          <Ionicons name="chevron-forward" size={18} color="#9CA3AF" />
        </TouchableOpacity>

        {/* Menu list */}
        <View style={styles.menuCard}>
          {menuItems.map((item, index) => (
            <TouchableOpacity
              key={item.id}
              style={[styles.menuRow, index < menuItems.length - 1 && styles.menuRowBorder]}
              onPress={() => {
                if (!item.path) return;
                if (item.path === "/wallet") markWalletEntrySource("default");
                router.push(item.path as never);
              }}
              activeOpacity={0.75}
            >
              <Ionicons name={item.icon} size={20} color={TEXT} />
              <AppText style={styles.menuLabel}>{item.label}</AppText>
              {item.badge ? (
                <View style={styles.menuBadge}>
                  <AppText style={styles.menuBadgeText}>{item.badge}</AppText>
                </View>
              ) : null}
              <Ionicons name="chevron-forward" size={17} color="#C4C4C4" />
            </TouchableOpacity>
          ))}
        </View>

        {showReferralUi ? (
          <View style={styles.referCard}>
            <AppText style={styles.referTitle}>{referralCopy.title}</AppText>
            <AppText style={styles.referSub}>{referralCopy.subtitle}</AppText>
            <TouchableOpacity style={styles.referBtn} activeOpacity={0.9} onPress={handleReferNow}>
              <AppText style={styles.referBtnText}>{t("profile.referNow")}</AppText>
              <Ionicons name="arrow-forward" size={16} color="#fff" />
            </TouchableOpacity>
          </View>
        ) : null}

        <BrandingFooter />
      </ScrollView>

      <MembershipActiveSheet
        visible={membershipActiveSheet != null}
        planName={membershipActiveSheet?.planName ?? subscriptionPlanName}
        expiryLine={membershipActiveSheet?.expiryLine}
        onClose={() => setMembershipActiveSheet(null)}
      />

      <GmitraPlusMembershipSheet
        visible={membershipSheetVisible}
        onClose={() => setMembershipSheetVisible(false)}
        active={subscriptionActive}
        expired={subscriptionExpired}
        planName={subscriptionPlanName}
        benefits={subscriptionBenefits}
        freeDeliveryNote={freeDeliveryNote}
        expiryCountdown={membershipExpiryCountdown}
        highlightPrice={plusHighlightPrice}
        ctaSubtitle={plusCtaSubtitle}
        headline={
          subscriptionActive
            ? null
            : subscriptionStatus?.plan?.headline || checkoutPlan?.headline
        }
        description={
          subscriptionActive
            ? null
            : subscriptionStatus?.plan?.description?.trim() ||
              checkoutPlan?.description?.trim() ||
              null
        }
        joining={membershipPaying}
        onJoin={() => {
          void handleJoinMembership();
        }}
      />

      <RazorpayCheckoutModal
        visible={razorpayVisible && razorpayParams != null}
        orderParams={razorpayParams}
        description={`${subscriptionPlanName} membership`}
        prefill={{
          contact: profile?.mobile_number ?? null,
          email: profile?.email ?? null,
          name: profile?.full_name ?? null,
        }}
        themeColor={GREEN}
        onSuccess={(result) => {
          void confirmMembershipPayment(result);
        }}
        onCancel={() => {
          setRazorpayVisible(false);
          setRazorpayParams(null);
          membershipPayRef.current = null;
        }}
        onFailure={() => {
          setRazorpayVisible(false);
          setRazorpayParams(null);
          membershipPayRef.current = null;
          Alert.alert("Payment failed", "Membership payment was not completed.");
        }}
      />

      <ProfilePhotoSourceSheet
        visible={photoSourceSheetVisible}
        hasPhoto={hasCustomUpload && showAvatarImage}
        onClose={() => setPhotoSourceSheetVisible(false)}
        onPickCamera={() => void pickProfilePhoto("camera")}
        onPickGallery={() => void pickProfilePhoto("library")}
        onViewPhoto={() => setPhotoViewerVisible(true)}
      />

      <ProfilePhotoViewerSheet
        visible={photoViewerVisible}
        imageUri={avatarUri}
        onClose={() => setPhotoViewerVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: PAGE_BG },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 16 },
  profileCard: {
    backgroundColor: "#fff",
    borderRadius: 16,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: BORDER,
  },
  profileCardBody: { padding: 16, paddingBottom: 14 },
  identityRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  avatarWrap: {
    width: 68,
    height: 68,
    position: "relative",
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#ECFDF5",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#BBF7D0",
    overflow: "hidden",
    marginTop: 2,
    marginLeft: 2,
  },
  avatarImage: { width: 64, height: 64, borderRadius: 32 },
  avatarVerifiedDot: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: GREEN,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
    zIndex: 3,
  },
  avatarCameraBadge: {
    position: "absolute",
    bottom: 0,
    left: 0,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: GREEN_DARK,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
    zIndex: 3,
  },
  avatarText: { fontSize: 22, fontWeight: "800", color: GREEN_DARK },
  identityBody: { flex: 1 },
  userName: { fontSize: 18, fontWeight: "800", color: TEXT, letterSpacing: -0.2 },
  userEmail: { fontSize: 13, color: MUTED, flexShrink: 1, marginTop: 2 },
  verifiedRibbon: {
    position: "absolute",
    top: 0,
    right: 0,
    zIndex: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: GREEN,
    paddingLeft: 14,
    paddingRight: 12,
    paddingVertical: 7,
    borderBottomLeftRadius: 18,
  },
  verifiedRibbonText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  editLink: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: 6 },
  editLinkText: { fontSize: 13, fontWeight: "700", color: GREEN },
  plusStrip: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: PAGE_BG,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: BORDER,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  plusStripCopy: { flex: 1, minWidth: 0 },
  plusCrownRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: GOLD_SOFT,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#FDE68A",
  },
  plusStripText: {
    fontSize: 14,
    fontWeight: "700",
    color: GREEN_DARK,
    letterSpacing: 0.1,
  },
  plusStripCountdown: {
    alignItems: "flex-end",
    justifyContent: "center",
    flexShrink: 0,
    maxWidth: 124,
  },
  plusStripSlideWindow: {
    height: 22,
    overflow: "hidden",
    alignItems: "flex-end",
    justifyContent: "center",
  },
  plusStripCountdownTime: {
    fontSize: 14,
    fontWeight: "800",
    color: GREEN_DARK,
  },
  plusStripCountdownExpired: {
    color: "#B91C1C",
  },
  plusStripCountdownDate: {
    marginTop: 1,
    fontSize: 11,
    fontWeight: "600",
    color: MUTED,
  },
  savingsCard: {
    marginTop: 12,
    backgroundColor: "#fff",
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderWidth: 1,
    borderColor: BORDER,
  },
  savingsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  savingsIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#ECFDF5",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  savingsLabel: {
    flex: 1,
    fontSize: 13,
    color: MUTED,
    fontWeight: "600",
  },
  savingsValue: {
    fontSize: 18,
    fontWeight: "800",
    color: GREEN_DARK,
    flexShrink: 0,
    marginLeft: 8,
  },
  idCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    marginTop: 12,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: "hidden",
  },
  idRow: { paddingHorizontal: 14, paddingVertical: 12 },
  idDivider: { height: StyleSheet.hairlineWidth, backgroundColor: BORDER, marginHorizontal: 14 },
  idLabel: {
    fontSize: 10,
    fontWeight: "700",
    color: MUTED,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  idValueRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  idValue: { flex: 1, fontSize: 14, fontWeight: "700", color: TEXT },
  addressRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 14,
    padding: 14,
    marginTop: 12,
    borderWidth: 1,
    borderColor: BORDER,
    gap: 12,
  },
  addressIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#ECFDF5",
    alignItems: "center",
    justifyContent: "center",
  },
  addressCopy: { flex: 1 },
  addressTitle: { fontSize: 14, fontWeight: "700", color: TEXT },
  addressSub: { fontSize: 12, color: MUTED, marginTop: 3, lineHeight: 17 },
  menuCard: {
    backgroundColor: "#fff",
    borderRadius: 14,
    marginTop: 12,
    borderWidth: 1,
    borderColor: BORDER,
    overflow: "hidden",
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 15,
    paddingHorizontal: 14,
    gap: 12,
  },
  menuRowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BORDER },
  menuLabel: { flex: 1, fontSize: 15, fontWeight: "600", color: TEXT },
  menuBadge: {
    backgroundColor: "#FEE2E2",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    marginRight: 4,
  },
  menuBadgeText: { fontSize: 10, fontWeight: "800", color: "#DC2626" },
  referCard: {
    marginTop: 12,
    backgroundColor: GREEN_DARK,
    borderRadius: 14,
    padding: 16,
  },
  referTitle: { fontSize: 16, fontWeight: "800", color: "#fff" },
  referSub: { fontSize: 12, color: "rgba(255,255,255,0.8)", marginTop: 4, lineHeight: 17 },
  referBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "rgba(255,255,255,0.18)",
    marginTop: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.25)",
  },
  referBtnText: { fontSize: 14, fontWeight: "700", color: "#fff" },
});
