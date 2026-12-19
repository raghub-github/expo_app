import { AppText as Text } from "@/components/AppText";
import { View, StyleSheet } from "react-native";
import { formatOrderIdDisplay } from "@/components/order/orderFormatters";

type Props = {
  formattedOrderId?: string | null;
  fallbackCoreId: number;
  fallbackFoodId?: number;
  /** Incoming modal hero */
  size?: "md" | "lg";
  /** Show leading # (Partner Site cards) */
  showHash?: boolean;
};

/** Last 4 always larger than prefix, and grow left → right. */
const LAST4_SIZES_MD = [18, 20, 22, 25];
const LAST4_SIZES_LG = [22, 24, 27, 30];

/** Bold order id with letter-spacing; orange last 4 grow in size. */
export function FormattedOrderId({
  formattedOrderId,
  fallbackCoreId,
  fallbackFoodId,
  size = "lg",
  showHash = false,
}: Props) {
  const display = formatOrderIdDisplay(formattedOrderId, fallbackCoreId, fallbackFoodId);
  const isLg = size === "lg";
  const last4Sizes = isLg ? LAST4_SIZES_LG : LAST4_SIZES_MD;
  const prefixStyle = isLg ? styles.prefixLg : styles.prefixMd;

  if (display.length > 4) {
    const prefix = display.slice(0, -4);
    const last4 = display.slice(-4);
    return (
      <View style={[styles.row, isLg ? styles.rowLg : styles.rowMd]}>
        {showHash ? (
          <Text bold variant="sans" style={[styles.hash, prefixStyle]}>
            #
          </Text>
        ) : null}
        <Text bold variant="sans" style={[styles.prefix, prefixStyle]}>
          {prefix}
        </Text>
        <View style={styles.last4Row}>
          {last4.split("").map((digit, idx) => {
            const fontSize = last4Sizes[idx] ?? last4Sizes[last4Sizes.length - 1]!;
            return (
              <Text
                key={`${digit}-${idx}`}
                bold
                variant="sans"
                style={[
                  styles.last4Digit,
                  {
                    fontSize,
                    lineHeight: fontSize + 2,
                    marginLeft: idx === 0 ? 4 : 2,
                  },
                ]}
              >
                {digit}
              </Text>
            );
          })}
        </View>
      </View>
    );
  }

  const fallback = display || "ORDER";
  return (
    <View style={styles.row}>
      {showHash && display ? (
        <Text bold variant="sans" style={[styles.hash, prefixStyle]}>
          #
        </Text>
      ) : null}
      <Text bold variant="sans" style={[styles.fallback, prefixStyle]}>
        {fallback}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "baseline",
    flexShrink: 1,
    flexWrap: "wrap",
  },
  rowLg: { gap: 2 },
  rowMd: { gap: 1 },
  hash: {
    color: "#111827",
    letterSpacing: 1.4,
    marginRight: 3,
  },
  prefix: {
    color: "#111827",
    letterSpacing: 1.4,
  },
  prefixLg: { fontSize: 18, lineHeight: 26 },
  prefixMd: { fontSize: 15, lineHeight: 22 },
  last4Row: {
    flexDirection: "row",
    alignItems: "baseline",
  },
  last4Digit: {
    color: "#EA580C",
    letterSpacing: 1,
  },
  fallback: {
    color: "#111827",
    letterSpacing: 1.4,
  },
});
