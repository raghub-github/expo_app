import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@/components/AppText";
import {
  describeManualSettlement,
  type RiderManualSettlement,
} from "@/src/lib/rider-manual-settlement";
import { POPPINS_BOLD, POPPINS_SEMIBOLD, LORA_REGULAR } from "@/src/theme/headerFonts";

/** Order detail: expected earning (struck), what the wallet received by hand, what is due. */
export function RiderManualSettlementCard({
  settlement,
  t,
  formatTime,
}: {
  settlement: RiderManualSettlement | null | undefined;
  t: (key: string, fallback: string) => string;
  formatTime: (iso: string) => string;
}) {
  const v = describeManualSettlement(settlement, t, formatTime);
  if (!v) return null;
  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <AppText style={styles.title}>{t("orders.manualSettlement.title", "Wallet credit for this order")}</AppText>
        <AppText style={styles.status}>{v.statusLabel}</AppText>
      </View>
      {v.expected ? (
        <View style={styles.row}>
          <AppText style={styles.label}>{t("orders.manualSettlement.expected", "Expected earning")}</AppText>
          <AppText style={styles.struck}>{v.expected}</AppText>
        </View>
      ) : null}
      {v.credits.map((c) => (
        <View key={c.key} style={styles.row}>
          <View style={styles.creditCol}>
            <AppText style={styles.label}>{t("orders.manualSettlement.manual", "Manual credit")}</AppText>
            <AppText style={styles.detail}>{c.detail}</AppText>
          </View>
          <AppText style={styles.credit}>{c.amount}</AppText>
        </View>
      ))}
      {v.balance ? (
        <View style={[styles.row, styles.total]}>
          <AppText style={styles.label}>{t("orders.manualSettlement.total", "Total paid")} {v.paid}</AppText>
          <AppText style={v.balance.tone === "due" ? styles.due : styles.settled}>{v.balance.text}</AppText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6 },
  title: { flex: 1, fontFamily: POPPINS_BOLD, fontSize: 14, color: "#0F172A" },
  status: { fontFamily: POPPINS_SEMIBOLD, fontSize: 11, color: "#0369A1" },
  row: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12, paddingVertical: 4 },
  creditCol: { flex: 1 },
  label: { flexShrink: 1, fontFamily: LORA_REGULAR, fontSize: 13, color: "#334155" },
  detail: { fontFamily: LORA_REGULAR, fontSize: 11, color: "#64748B", marginTop: 1 },
  struck: {
    fontFamily: POPPINS_SEMIBOLD,
    fontSize: 13,
    color: "#94A3B8",
    textDecorationLine: "line-through",
  },
  credit: { fontFamily: POPPINS_BOLD, fontSize: 14, color: "#137243" },
  total: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#E2E8F0", marginTop: 4, paddingTop: 8 },
  due: { fontFamily: POPPINS_BOLD, fontSize: 13, color: "#B45309" },
  settled: { fontFamily: POPPINS_BOLD, fontSize: 13, color: "#137243" },
});
