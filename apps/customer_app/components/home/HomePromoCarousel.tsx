/**
 * Home promo carousel — reference-matched offer banner + live platform offers.
 */

import { useRef, useState, useCallback, useEffect, useLayoutEffect, useMemo } from "react";
import {
  View,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  NativeSyntheticEvent,
  NativeScrollEvent,
  Dimensions,
  type ImageSourcePropType,
} from "react-native";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import type { HomeBannerOffer } from "@/services/offers.service";
import { GatiMitraColors } from "@/constants/gatimitra";
import { toAbsoluteImageUrl } from "@/utils/mediaUrl";
import { formatRideOfferSubline } from "@/lib/ride-offers";
import { getAppAssetUrl, useAppAssetsStore } from "@/store/appAssetsStore";
import { CX } from "@/lib/appAssetKeys";
import { AppText } from "@/components/AppText";
import { navigateToMerchant } from "@/lib/navigateToMerchant";
import { navigatePrimaryTab } from "@/lib/navigatePrimaryTab";
import { requestFoodHomeFlashDealFilter } from "@/lib/foodHomePendingFilters";
import { NATURAL_HORIZONTAL_SCROLL_PROPS } from "@/lib/naturalScrollProps";
import { enqueueImagePrefetchFront } from "@/lib/prefetchQueue";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "@react-navigation/native";
import { HomePromoBannerSkeleton } from "@/components/home/HomeTabSkeletons";

const { width: SCREEN_W } = Dimensions.get("window");
const PAD = 16;
const CARD_W = SCREEN_W - PAD * 2;
const SLIDE_GAP = 12;
const DEFAULT_CARD_H = 136;
const FOOD_OFFER_ASSET_KEYS = [CX.home.promoOffer, CX.home.promoOffer2] as const;
const RIDE_OFFER_ASSET_KEYS = [CX.home.promoRideOffer1, CX.home.promoRideOffer2] as const;

function offerBannerArt(
  index: number,
  mode: "home" | "food" | "ride" = "home"
): ImageSourcePropType | null {
  const keys = mode === "ride" ? RIDE_OFFER_ASSET_KEYS : FOOD_OFFER_ASSET_KEYS;
  const key = keys[index % keys.length];
  const uri = getAppAssetUrl(key);
  return uri ? { uri } : null;
}
const PROMO_AUTO_MS = 5500;
const LIMITED_TIME_MAX_DAYS = 5;
/**
 * Hard cap on rendered slides. The home/food carousel previously mapped EVERY
 * platform+merchant offer into a mounted full-card <Image>, so a location with many
 * offers decoded a dozen+ banners at once (Glide CPU + texture-memory burst). Users
 * never swipe past the first few, so cap the set.
 */
const MAX_SLIDES = 8;
/**
 * Decode active + neighbors so the first swipe paints from disk cache.
 * Prefetch warms the full slide set; decode stays windowed for texture memory.
 */
const IMAGE_WINDOW = 3;

function daysUntilOfferExpiry(validTill: string | null | undefined): number | null {
  if (!validTill?.trim()) return null;
  const end = new Date(validTill);
  if (Number.isNaN(end.getTime())) return null;
  const ms = end.getTime() - Date.now();
  if (ms <= 0) return 0;
  return Math.ceil(ms / 86_400_000);
}

function shouldShowLimitedTimeBadge(validTill: string | null | undefined): boolean {
  const days = daysUntilOfferExpiry(validTill);
  return days != null && days <= LIMITED_TIME_MAX_DAYS;
}

const BADGE_BG = "#FFFFFF";
const BADGE_TEXT = "#15803D";
const DOT_ACTIVE = GatiMitraColors.splashMint;

type Slide = {
  id: string;
  kind: "merchant" | "platform";
  /** FLASH_SALE / offer_type from featured API — drives title + tap filter. */
  offerType: string | null;
  showLimitedBadge: boolean;
  title: string;
  sub: string;
  /** Coupon from DB — shown as "Use code: XXX" (reference promo layout). */
  couponCode: string | null;
  cta: string;
  storeId: string;
  /** Merchant custom banner from merchant_offers.offer_image_url; null → default GatiMitra art. */
  imageUrl: string | null;
};

const DEFAULT_FALLBACK_SLIDES: Slide[] = [
  {
    id: "fallback-1",
    kind: "merchant",
    offerType: null,
    showLimitedBadge: false,
    title: "Offers for you",
    sub: "Explore deals near you",
    couponCode: null,
    cta: "Explore now",
    storeId: "",
    imageUrl: null,
  },
  {
    id: "fallback-2",
    kind: "merchant",
    offerType: null,
    showLimitedBadge: false,
    title: "Flat deals nearby",
    sub: "Explore restaurants on GatiMitra",
    couponCode: null,
    cta: "Explore now",
    storeId: "",
    imageUrl: null,
  },
];

function pickOffersForCarousel(
  offers: HomeBannerOffer[],
  mode: "home" | "food" | "ride"
): HomeBannerOffer[] {
  const merchant = offers.filter((o) => o.kind === "merchant");
  const platform = offers.filter((o) => o.kind === "platform");

  if (mode === "ride") {
    return platform.slice(0, MAX_SLIDES);
  }

  if (mode === "food") {
    return merchant.slice(0, MAX_SLIDES);
  }

  // Home tab: platform + nearby store offers (API order: platform first, then merchant).
  if (platform.length > 0 || merchant.length > 0) {
    return [...platform, ...merchant].slice(0, MAX_SLIDES);
  }
  return offers.slice(0, MAX_SLIDES);
}

function slideBackgroundSource(
  slide: Slide,
  index: number,
  imageFailed: boolean,
  mode: "home" | "food" | "ride"
): ImageSourcePropType | null {
  const useMerchantUpload =
    slide.kind === "merchant" && !!slide.imageUrl && !imageFailed;
  if (useMerchantUpload) return { uri: slide.imageUrl! };
  return offerBannerArt(index, mode);
}

function hasCustomMerchantBanner(slide: Slide, imageFailed: boolean): boolean {
  return slide.kind === "merchant" && !!slide.imageUrl && !imageFailed;
}

function isFlashSaleOffer(offer: HomeBannerOffer): boolean {
  const type = String(offer.offer_type ?? "").toUpperCase();
  if (type === "FLASH_SALE" || type.includes("FLASH")) return true;
  const title = String(offer.title ?? "");
  return /flash\s*sale|flat\s*deals\s*@/i.test(title);
}

function parseTitle(title: string, offer: HomeBannerOffer): string {
  const raw = (title ?? "").trim();
  if (!raw) return "Offers for you";

  const type = String(offer.offer_type ?? "").toUpperCase();
  const pct = offer.discount_percentage;
  const val = offer.discount_value;

  // Flash Sale / "Flat DEALS @ ₹9" — never append a trailing "Off".
  if (isFlashSaleOffer(offer) || /deals\s*@/i.test(raw)) {
    return raw.replace(/\s+OFF\s*$/i, "").trim() || raw;
  }

  if (type === "FREE_DELIVERY" || /free delivery/i.test(raw)) return "Free Delivery";
  if (/\bOFF\b/i.test(raw)) return raw;
  if (pct != null && pct > 0) return `Flat ${Math.round(pct)}% OFF`;
  if (val != null && val > 0) return `Flat ₹${Math.round(val)} OFF`;
  if (/%\s*OFF/i.test(raw)) {
    const pctMatch = raw.match(/(\d+)\s*%\s*OFF/i);
    if (pctMatch) return `Flat ${pctMatch[1]}% OFF`;
    return raw;
  }
  if (/₹\s*\d/.test(raw)) {
    const amount = raw.replace(/\s*OFF\s*$/i, "").trim();
    return amount.toLowerCase().includes("flat") ? `${amount} OFF` : `Flat ${amount} OFF`;
  }
  if (/^flat\s/i.test(raw)) return raw;
  return raw;
}

function buildSubline(offer: HomeBannerOffer, mode: "home" | "food" | "ride"): string {
  if (mode === "ride") {
    return formatRideOfferSubline(offer.sub, {
      minFare: offer.min_order_amount,
      maxDiscount: offer.max_discount_amount,
      discountValue: offer.discount_value,
      discountPercentage: offer.discount_percentage,
      promoType: offer.promo_type,
      maxKm: offer.max_km,
      firstNCompleted: offer.first_n_completed,
    });
  }

  const trimmed = offer.sub?.trim();
  if (!trimmed) {
    if (offer.min_order_amount != null && offer.min_order_amount > 0) {
      return `on orders above ₹${Math.round(offer.min_order_amount)}`;
    }
    return "Get deals on your first order";
  }
  const primary = trimmed.split(" · ")[0]?.trim();
  return primary || trimmed;
}

function offerToSlide(offer: HomeBannerOffer, mode: "home" | "food" | "ride"): Slide {
  const rawImage =
    offer.kind === "merchant" ? offer.offer_image_url?.trim() || null : null;
  const imageUrl = rawImage ? toAbsoluteImageUrl(rawImage) ?? rawImage : null;
  const couponCode = offer.coupon_code?.trim() || null;
  return {
    id: offer.id,
    kind: offer.kind,
    offerType: offer.offer_type?.trim() || null,
    showLimitedBadge: shouldShowLimitedTimeBadge(offer.valid_till),
    title: parseTitle(offer.title, offer),
    sub: buildSubline(offer, mode),
    couponCode,
    cta: mode === "ride" ? "Book now" : "Explore now",
    storeId: offer.store_id?.trim() ?? "",
    imageUrl,
  };
}

type PromoSlideCardProps = {
  slide: Slide;
  index: number;
  cardHeight: number;
  mode: "home" | "food" | "ride";
  /** Decode the background image only for slides near the active one (memory/CPU guard). */
  decodeImage: boolean;
  onPress: (slide: Slide) => void;
};

function PromoSlideCard({ slide, index, cardHeight, mode, decodeImage, onPress }: PromoSlideCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const customBanner = hasCustomMerchantBanner(slide, imageFailed);
  const bgSource = slideBackgroundSource(slide, index, imageFailed, mode);
  useAppAssetsStore((s) => s.assets);

  useEffect(() => {
    setImageFailed(false);
  }, [slide.id, slide.imageUrl, index]);

  const content = (
    <>
      {!customBanner ? (
        <LinearGradient
          colors={["rgba(6, 64, 42, 0.55)", "rgba(6, 64, 42, 0.16)", "transparent"]}
          locations={[0, 0.42, 0.72]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : (
        <LinearGradient
          colors={["rgba(0,0,0,0.28)", "rgba(0,0,0,0.08)", "transparent"]}
          locations={[0, 0.5, 1]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      )}

      <View style={styles.promoTextCol}>
        {/* Title + sub sit higher; Use code stays pinned near the bottom. */}
        <View style={styles.promoTextTop}>
          {slide.showLimitedBadge ? (
            <View style={styles.promoLimitedBadge}>
              <AppText style={styles.promoLimitedText}>LIMITED TIME</AppText>
            </View>
          ) : null}

          <AppText bold style={styles.promoTitle} numberOfLines={2}>
            {slide.title}
          </AppText>

          {slide.sub ? (
            <AppText bold style={styles.promoSub} numberOfLines={2}>
              {slide.sub}
            </AppText>
          ) : null}
        </View>

        {slide.couponCode ? (
          <AppText bold style={styles.promoCodeLine} numberOfLines={1}>
            Use code: {slide.couponCode}
          </AppText>
        ) : (
          <AppText bold style={styles.promoCodeLine} numberOfLines={1}>
            {slide.cta}
          </AppText>
        )}
      </View>
    </>
  );

  return (
    <TouchableOpacity
      style={[styles.promoCardOuter, { width: CARD_W, height: cardHeight }]}
      activeOpacity={0.92}
      onPress={() => onPress(slide)}
    >
      <View style={[styles.promoCard, { height: cardHeight }]}>
        {/* Soft mint base — image paints on top instantly (no skeleton flash). */}
        <View style={[styles.promoBgFallback, { height: cardHeight }]} />
        {bgSource && decodeImage ? (
          <Image
            source={bgSource}
            style={[styles.promoBgImage, { height: cardHeight }]}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={0}
            // First slides: high priority so disk-cache hits paint with the card.
            priority={index <= 1 ? "high" : "normal"}
            recyclingKey={slide.id}
            // Same URI as placeholder → expo-image can paint from memory/disk immediately.
            placeholder={
              typeof bgSource === "object" && "uri" in bgSource && bgSource.uri
                ? { uri: bgSource.uri }
                : undefined
            }
            placeholderContentFit="cover"
            onError={() => setImageFailed(true)}
          />
        ) : null}
        {content}
      </View>
    </TouchableOpacity>
  );
}

type Props = {
  offers?: HomeBannerOffer[];
  cardHeight?: number;
  /** Home: platform + store offers. Food listing: store offers only. Ride: platform ride offers. */
  mode?: "home" | "food" | "ride";
  /** When no live offers, show default GatiMitra art banners (food page). */
  showDefaultWhenEmpty?: boolean;
  /**
   * When true and no offers yet, paint a shimmer card matching promo size
   * (Zomato-style progressive Home). Cached/live offers skip the skeleton.
   */
  skeletonWhileLoading?: boolean;
};

export function HomePromoCarousel({
  offers = [],
  cardHeight = DEFAULT_CARD_H,
  mode = "home",
  showDefaultWhenEmpty = false,
  skeletonWhileLoading = false,
}: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const scrollRef = useRef<ScrollView>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const userScrollingRef = useRef(false);
  useAppAssetsStore((s) => s.assets);
  const isScreenFocused = useIsFocused();

  const slides: Slide[] = useMemo(() => {
    const picked = pickOffersForCarousel(offers, mode);
    if (picked.length > 0) return picked.map((offer) => offerToSlide(offer, mode));
    // Hold empty while Home paints a matching skeleton — avoid fallback flash.
    if (skeletonWhileLoading) return [];
    // Prefer default art banners over a loading skeleton so home never flashes grey.
    if (showDefaultWhenEmpty || mode === "home") return DEFAULT_FALLBACK_SLIDES;
    return [];
  }, [offers, mode, showDefaultWhenEmpty, skeletonWhileLoading]);

  useEffect(() => {
    setActiveIndex(0);
    scrollRef.current?.scrollTo({ x: 0, animated: false });
  }, [slides.length]);

  // Front-of-queue warm: CMS fallback art + every slide banner before first paint.
  useLayoutEffect(() => {
    const uris: string[] = [];
    const artKeys = mode === "ride" ? RIDE_OFFER_ASSET_KEYS : FOOD_OFFER_ASSET_KEYS;
    for (const key of artKeys) {
      const uri = getAppAssetUrl(key);
      if (uri) uris.push(uri);
    }
    for (const slide of slides) {
      if (slide.imageUrl) uris.push(slide.imageUrl);
    }
    if (uris.length === 0) return;
    enqueueImagePrefetchFront(uris, uris.length);
  }, [slides, mode]);

  useEffect(() => {
    if (!isScreenFocused) return;
    if (slides.length < 2) return;
    const timer = setInterval(() => {
      if (userScrollingRef.current) return;
      setActiveIndex((prev) => {
        const next = (prev + 1) % slides.length;
        scrollRef.current?.scrollTo({
          x: next * (CARD_W + SLIDE_GAP),
          animated: true,
        });
        return next;
      });
    }, PROMO_AUTO_MS);
    return () => clearInterval(timer);
  }, [slides.length, isScreenFocused]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const x = e.nativeEvent.contentOffset.x;
      const idx = Math.round(x / (CARD_W + SLIDE_GAP));
      const next = Math.max(0, Math.min(idx, slides.length - 1));
      // Skip no-op index updates so fling doesn't re-render every frame.
      setActiveIndex((prev) => (prev === next ? prev : next));
    },
    [slides.length]
  );

  const handlePress = useCallback(
    (slide: Slide) => {
      if (mode === "ride") {
        router.push("/home/service/ride" as never);
        return;
      }
      const isFlash =
        String(slide.offerType ?? "").toUpperCase() === "FLASH_SALE" ||
        /flash/i.test(String(slide.offerType ?? "")) ||
        /flash\s*sale|flat\s*deals\s*@/i.test(slide.title);
      if (isFlash) {
        requestFoodHomeFlashDealFilter();
        navigatePrimaryTab("food", "HomePromoCarousel:flashDeal", router);
        return;
      }
      if (slide.storeId) {
        navigateToMerchant(router, queryClient, slide.storeId);
        return;
      }
      navigatePrimaryTab("food", "HomePromoCarousel", router);
    },
    [router, queryClient, mode]
  );

  if (slides.length === 0) {
    if (skeletonWhileLoading) {
      return (
        <HomePromoBannerSkeleton cardHeight={cardHeight} reason="awaiting_offers_or_force" />
      );
    }
    return <View style={[styles.wrap, { minHeight: cardHeight + 20 }]} />;
  }

  return (
    <View style={[styles.wrap, { minHeight: cardHeight + 20 }]}>
      <ScrollView
        ref={scrollRef}
        {...NATURAL_HORIZONTAL_SCROLL_PROPS}
        // Vertical parent owns up/down; this rail only claims clear horizontal drags.
        directionalLockEnabled
        scrollEnabled={slides.length > 1}
        onScrollBeginDrag={() => {
          userScrollingRef.current = true;
        }}
        onMomentumScrollEnd={() => {
          userScrollingRef.current = false;
        }}
        onScrollEndDrag={(e) => {
          const vx = e.nativeEvent.velocity?.x ?? 0;
          if (Math.abs(vx) < 0.12) userScrollingRef.current = false;
        }}
        onScroll={onScroll}
        scrollEventThrottle={32}
        contentContainerStyle={styles.scrollContent}
      >
        {slides.map((slide, index) => (
          <PromoSlideCard
            key={slide.id}
            slide={slide}
            index={index}
            cardHeight={cardHeight}
            mode={mode}
            decodeImage={Math.abs(index - activeIndex) <= IMAGE_WINDOW}
            onPress={handlePress}
          />
        ))}
      </ScrollView>

      <View style={styles.dotsRow}>
        {slides.map((s, i) => (
          <View
            key={s.id}
            style={[styles.dot, i === activeIndex ? styles.dotActive : styles.dotInactive]}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: PAD,
    marginBottom: 12,
  },
  scrollContent: {
    gap: SLIDE_GAP,
    paddingTop: 4,
  },
  promoCardOuter: {
    borderRadius: 22,
    backgroundColor: "#12804E",
    shadowColor: "#0B3D2A",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 12,
    elevation: 4,
  },
  promoCard: {
    borderRadius: 22,
    overflow: "hidden",
    backgroundColor: "#12804E",
    justifyContent: "center",
  },
  promoBgImage: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 22,
    width: "100%",
  },
  promoBgFallback: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 22,
    backgroundColor: "#12804E",
  },
  promoTextCol: {
    flex: 1,
    maxWidth: "64%",
    paddingLeft: 18,
    paddingRight: 10,
    paddingTop: 12,
    paddingBottom: 14,
    justifyContent: "space-between",
    zIndex: 2,
  },
  promoTextTop: {
    paddingTop: 2,
  },
  promoLimitedBadge: {
    alignSelf: "flex-start",
    backgroundColor: BADGE_BG,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    marginTop: -4,
    marginBottom: 5,
  },
  promoLimitedText: {
    fontSize: 8,
    fontWeight: "800",
    color: BADGE_TEXT,
    letterSpacing: 0.55,
    textTransform: "uppercase",
  },
  promoTitle: {
    fontSize: 26,
    color: "#FFFFFF",
    letterSpacing: -0.4,
    lineHeight: 30,
    marginBottom: 4,
    includeFontPadding: false,
  },
  promoSub: {
    fontSize: 16,
    color: "#FFFFFF",
    lineHeight: 22,
    marginBottom: 0,
    includeFontPadding: false,
  },
  /** Bottom line — stays low; whole "Use code: …" is bold. */
  promoCodeLine: {
    fontSize: 13,
    color: "#FFFFFF",
    lineHeight: 18,
    marginTop: 8,
    includeFontPadding: false,
  },
  dotsRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dotActive: {
    backgroundColor: DOT_ACTIVE,
    width: 16,
  },
  dotInactive: {
    backgroundColor: "rgba(28, 36, 48, 0.22)",
  },
});
