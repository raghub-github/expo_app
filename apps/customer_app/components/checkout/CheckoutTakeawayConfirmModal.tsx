/**
 * Takeaway proceed confirm — compact pickup warning.
 * Cancel / Continue share one row at 50% each. Lora (copy) + Poppins (CTAs / distance).
 */

import { useMemo, useState } from "react";
import { Modal, Pressable, StyleSheet, View, Text, TouchableOpacity } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import { CheckoutText } from "@/components/checkout/CheckoutText";
import { MerchantDarkPalette, useMerchantUiDark } from "@/features/merchant-detail/merchantUiTheme";
import { StoreFonts } from "@/constants/storeTypography";

const ZIG_H = 6;
const ZIG_W = 22;

function CardZigzag({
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
    const teeth = Math.max(1, Math.ceil(width / ZIG_W));
    if (edge === "bottom") {
      let path = "M0 0";
      for (let i = 0; i < teeth; i += 1) {
        const x = i * ZIG_W;
        path += ` L${x + ZIG_W / 2} ${ZIG_H} L${Math.min(x + ZIG_W, width)} 0`;
      }
      path += ` L${width} 0 Z`;
      return path;
    }
    let path = `M0 ${ZIG_H}`;
    for (let i = 0; i < teeth; i += 1) {
      const x = i * ZIG_W;
      path += ` L${x + ZIG_W / 2} 0 L${Math.min(x + ZIG_W, width)} ${ZIG_H}`;
    }
    path += ` L${width} ${ZIG_H} Z`;
    return path;
  }, [width, edge]);

  if (width <= 0) return null;
  return (
    <Svg width={width} height={ZIG_H} style={edge === "top" ? styles.zigTop : styles.zigBottom}>
      <Path d={d} fill={color} />
    </Svg>
  );
}

type Props = {
  visible: boolean;
  /** Store-card distance, already formatted ("7.2 km"). */
  distanceLabel: string | null;
  storeName?: string | null;
  storeAddress?: string | null;
  onCancel: () => void;
  onContinue: () => void;
};

export function CheckoutTakeawayConfirmModal({
  visible,
  distanceLabel,
  storeName,
  storeAddress,
  onCancel,
  onContinue,
}: Props) {
  const dark = useMerchantUiDark();
  const [cardWidth, setCardWidth] = useState(0);
  const cardColor = dark ? MerchantDarkPalette.card : "#FFFFFF";
  const topBarColor = dark ? "#3A3F47" : "#E5E7EB";
  const name = storeName?.trim() || "";
  const address = storeAddress?.trim() || "";
  const showAddress = address.length > 0 && address !== name;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      presentationStyle="overFullScreen"
      onRequestClose={onCancel}
    >
      <View style={styles.root}>
        <Pressable
          style={[styles.backdrop, dark && styles.backdropDark]}
          onPress={onCancel}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
        />

        <View
          style={styles.sheet}
          accessibilityRole="alert"
          onLayout={(event) => {
            const next = Math.round(event.nativeEvent.layout.width);
            if (next > 0 && next !== cardWidth) setCardWidth(next);
          }}
        >
          <CardZigzag width={cardWidth} color={topBarColor} edge="top" />
          <View style={[styles.topBar, dark && styles.topBarDark, { backgroundColor: topBarColor }]}>
            <View style={styles.topBarLeft}>
              <Ionicons name="walk" size={22} color={dark ? "#F9FAFB" : "#111827"} />
              <CheckoutText bold style={[styles.badgeText, dark && styles.badgeTextDark]}>
                Self pickup
              </CheckoutText>
            </View>
            <View style={[styles.iconWrap, dark && styles.iconWrapDark]}>
              <Ionicons name="bag-handle" size={26} color={dark ? "#F9FAFB" : "#111827"} />
            </View>
          </View>
          <View style={[styles.card, dark && styles.cardDark, { backgroundColor: cardColor }]}>
          {name ? (
            <Text style={[styles.storeName, dark && styles.storeNameDark]}>{name}</Text>
          ) : null}
          {showAddress ? (
            <Text style={[styles.storeAddress, dark && styles.storeAddressDark]}>{address}</Text>
          ) : null}

          <Text style={[styles.message, dark && styles.messageDark, !name && styles.messageFirst]}>
            Visit the outlet to collect your order
            {distanceLabel ? (
              <Text style={[styles.location, dark && styles.locationDark]}>
                {" · "}
                {distanceLabel} away
              </Text>
            ) : null}
            .
          </Text>

          <View style={styles.actions}>
            <TouchableOpacity
              activeOpacity={0.75}
              onPress={onCancel}
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              style={[styles.btn, styles.cancelBtn, dark && styles.cancelBtnDark]}
            >
              <Text style={[styles.cancelLabel, dark && styles.cancelLabelDark]}>Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.88}
              onPress={onContinue}
              accessibilityRole="button"
              accessibilityLabel="Continue with takeaway"
              style={[styles.btn, styles.continueBtn]}
            >
              <Text style={styles.continueLabel}>Continue</Text>
            </TouchableOpacity>
          </View>
          </View>
          <CardZigzag width={cardWidth} color={cardColor} edge="bottom" />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
  },
  backdropDark: {
    backgroundColor: "rgba(0, 0, 0, 0.72)",
  },
  sheet: {
    width: "100%",
    maxWidth: 420,
    zIndex: 2,
  },
  zigTop: {
    marginBottom: -1,
  },
  zigBottom: {
    marginTop: -1,
  },
  card: {
    width: "100%",
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 34,
    borderTopWidth: 0,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "#E5E7EB",
    shadowOpacity: 0,
    elevation: 0,
  },
  cardDark: {
    backgroundColor: MerchantDarkPalette.card,
    borderColor: MerchantDarkPalette.border,
  },
  topBar: {
    width: "100%",
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 16,
    paddingRight: 12,
    backgroundColor: "#E5E7EB",
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    borderWidth: 1,
    borderTopWidth: 0,
    borderBottomWidth: 0,
    borderColor: "#D1D5DB",
    marginBottom: -1,
    zIndex: 2,
  },
  topBarDark: {
    backgroundColor: "rgba(255,255,255,0.08)",
    borderColor: MerchantDarkPalette.border,
  },
  topBarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
    paddingRight: 12,
  },
  iconWrap: {
    width: 46,
    height: 46,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#F3F4F6",
    borderWidth: 1,
    borderColor: "#E5E7EB",
  },
  iconWrapDark: {
    backgroundColor: "rgba(255,255,255,0.08)",
    borderColor: MerchantDarkPalette.border,
  },
  badgeText: {
    fontSize: 18,
    lineHeight: 24,
    color: "#111827",
  },
  badgeTextDark: {
    color: "#F3F4F6",
  },
  storeName: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: 1.6,
    fontFamily: StoreFonts.loraBold,
    color: "#6B7280",
    textTransform: "uppercase",
  },
  storeNameDark: {
    color: "#6B7280",
  },
  storeAddress: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: StoreFonts.loraRegular,
    color: "#4B5563",
  },
  storeAddressDark: {
    color: "#6B7280",
  },
  message: {
    marginTop: 16,
    fontSize: 15,
    lineHeight: 22,
    fontFamily: StoreFonts.loraBold,
    color: "#111827",
  },
  messageFirst: {
    marginTop: 4,
  },
  messageDark: {
    color: MerchantDarkPalette.textMuted,
  },
  location: {
    fontFamily: StoreFonts.poppinsBold,
    color: "#111827",
  },
  locationDark: {
    color: "#86EFAC",
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    gap: 10,
    marginTop: 24,
  },
  btn: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 48,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  cancelBtn: {
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  cancelBtnDark: {
    backgroundColor: "rgba(255,255,255,0.08)",
    borderColor: MerchantDarkPalette.border,
  },
  continueBtn: {
    backgroundColor: "#0E6B36",
  },
  cancelLabel: {
    fontSize: 15,
    fontFamily: StoreFonts.poppinsBold,
    color: "#111827",
  },
  cancelLabelDark: {
    color: MerchantDarkPalette.textMuted,
  },
  continueLabel: {
    fontSize: 16,
    fontFamily: StoreFonts.poppinsBold,
    color: "#FFFFFF",
  },
});
