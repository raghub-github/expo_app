/**
 * Manual "Check payment status" control for a finished ride whose fare is still open.
 *
 * The order screen checks automatically on a bounded schedule (3 s → 10 s → 30 s, then it
 * stops after 30 min; see lib/orderLiveCadence). Once it has stopped, this row explains that
 * and lets the customer check again, which also restarts the automatic schedule.
 */

import { ActivityIndicator, StyleSheet, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { AppText } from "@/components/AppText";
import { GatiMitraColors } from "@/constants/gatimitra";

export type RideFareStatusCheckState = {
  onCheck: () => void;
  checking: boolean;
  /** Automatic checking has stopped; only a manual check (or leaving and returning) resumes it. */
  autoPaused: boolean;
};

type Props = RideFareStatusCheckState & {
  /** `online`: the customer pays in the app / by QR. `cash`: the captain confirms the cash. */
  variant: "online" | "cash";
};

export function RideFareStatusCheck({ onCheck, checking, autoPaused, variant }: Props) {
  const hint =
    variant === "cash"
      ? "We stopped checking automatically. Once your captain confirms the cash, tap below to update."
      : "We stopped checking automatically. If you have already paid, tap below to update.";
  return (
    <View style={styles.wrap}>
      {autoPaused ? <AppText style={styles.hint}>{hint}</AppText> : null}
      <TouchableOpacity
        style={[styles.btn, checking && styles.btnBusy]}
        onPress={onCheck}
        disabled={checking}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel="Check payment status"
        accessibilityState={{ disabled: checking, busy: checking }}
      >
        {checking ? (
          <ActivityIndicator size="small" color={GatiMitraColors.deepMintStart} />
        ) : (
          <Ionicons name="refresh" size={16} color={GatiMitraColors.deepMintStart} />
        )}
        <AppText style={styles.btnText}>{checking ? "Checking…" : "Check payment status"}</AppText>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 14, alignItems: "center", gap: 8 },
  hint: {
    fontSize: 13,
    lineHeight: 18,
    color: GatiMitraColors.textSecondary,
    textAlign: "center",
    paddingHorizontal: 8,
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: GatiMitraColors.deepMintStart,
    backgroundColor: "#FFFFFF",
  },
  btnBusy: { opacity: 0.7 },
  btnText: { fontSize: 14, fontWeight: "700", color: GatiMitraColors.deepMintStart },
});
