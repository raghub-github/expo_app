import { useCallback, useEffect, useState } from "react";
import { AppText as Text } from "@/components/AppText";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { GatiMitraMerchant, H_PADDING } from "@/constants/theme";
import { getStoreSettings, updateStoreSettings } from "@/services/storeSettingsApi";
import { KotPrintingSection } from "@/components/kotPrint/KotPrintingSection";

type WidthOption = 58 | 80;

export default function PrinterSettingsScreen() {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [widthMm, setWidthMm] = useState<WidthOption>(80);
  const [kotAutoPrint, setKotAutoPrint] = useState(false);
  const [tickets, setTickets] = useState({ kot_merchant_ticket: true, kot_kitchen_ticket: true });

  const load = useCallback(async () => {
    if (!token || !selectedStore?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const s = await getStoreSettings(selectedStore.id, token);
      setWidthMm(s.thermal_printer_width_mm === 58 ? 58 : 80);
      setKotAutoPrint(s.kot_auto_print === true);
      setTickets({ kot_merchant_ticket: s.kot_merchant_ticket, kot_kitchen_ticket: s.kot_kitchen_ticket });
    } catch {
      setWidthMm(80);
    } finally {
      setLoading(false);
    }
  }, [token, selectedStore?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (next: WidthOption) => {
    if (!token || !selectedStore?.id || saving) return;
    setWidthMm(next);
    setSaving(true);
    try {
      await updateStoreSettings(
        selectedStore.id,
        { thermal_printer_width_mm: next },
        token
      );
    } catch {
      void load();
    } finally {
      setSaving(false);
    }
  };

  const saveKotAutoPrint = async (next: boolean) => {
    if (!token || !selectedStore?.id || saving) return;
    setKotAutoPrint(next);
    setSaving(true);
    try {
      const saved = await updateStoreSettings(selectedStore.id, { kot_auto_print: next }, token);
      setKotAutoPrint(saved.kot_auto_print);
    } catch {
      setKotAutoPrint(!next);
      void load();
    } finally {
      setSaving(false);
    }
  };

  const saveTicket = async (key: keyof typeof tickets, next: boolean) => {
    if (!token || !selectedStore?.id || saving) return;
    setTickets((t) => ({ ...t, [key]: next }));
    setSaving(true);
    try {
      const saved = await updateStoreSettings(selectedStore.id, { [key]: next }, token);
      setTickets({ kot_merchant_ticket: saved.kot_merchant_ticket, kot_kitchen_ticket: saved.kot_kitchen_ticket });
    } catch {
      void load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {loading ? (
        <ActivityIndicator color={GatiMitraMerchant.primary} style={{ marginTop: 24 }} />
      ) : (
        <>
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>Auto print KOT</Text>
              <Text style={styles.rowHint}>Print an order&apos;s tickets when it is accepted</Text>
            </View>
            <Switch
              value={kotAutoPrint}
              disabled={saving}
              onValueChange={(v) => void saveKotAutoPrint(v)}
              trackColor={{ false: "#E5E7EB", true: GatiMitraMerchant.primary }}
            />
          </View>
          {kotAutoPrint ? (
            <Text style={styles.note}>
              Prints on this phone while the app is open on screen. Each order prints once, even when the store is
              open on several devices. The phone&apos;s print window opens for each order: choose the printer there. If you
              close it without printing, print again from the order.
            </Text>
          ) : null}
          <View style={styles.divider} />
          <TicketRow
            label="Merchant ticket"
            hint="Your usual order ticket, with customer and pickup details"
            value={tickets.kot_merchant_ticket}
            disabled={saving || (tickets.kot_merchant_ticket && !tickets.kot_kitchen_ticket)}
            onChange={(v) => void saveTicket("kot_merchant_ticket", v)}
          />
          <View style={styles.divider} />
          <TicketRow
            label="Kitchen ticket"
            hint="Items, add-ons and cooking notes only. No customer details, payment or prices"
            value={tickets.kot_kitchen_ticket}
            disabled={saving || (tickets.kot_kitchen_ticket && !tickets.kot_merchant_ticket)}
            onChange={(v) => void saveTicket("kot_kitchen_ticket", v)}
          />
        </View>
        <Text style={styles.sectionLabel}>Paper width</Text>
        <View style={styles.cardTight}>
          <OptionRow
            label="58mm"
            hint="Compact roll — narrower layout"
            selected={widthMm === 58}
            disabled={saving}
            onPress={() => void save(58)}
          />
          <View style={styles.divider} />
          <OptionRow
            label="80mm (default)"
            hint="Standard thermal printer"
            selected={widthMm === 80}
            disabled={saving}
            onPress={() => void save(80)}
          />
          {saving ? <Text style={styles.hint}>Saving…</Text> : null}
        </View>
        </>
      )}
      {!loading && token && selectedStore?.id ? (
        <KotPrintingSection storeId={selectedStore.id} token={token} storePaperWidthMm={widthMm} />
      ) : null}
    </ScrollView>
  );
}

function TicketRow({
  label,
  hint,
  value,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowHint}>{hint}</Text>
      </View>
      <Switch
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        accessibilityLabel={label}
        trackColor={{ false: "#E5E7EB", true: GatiMitraMerchant.primary }}
      />
    </View>
  );
}

function OptionRow({
  label,
  hint,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  hint: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.row, pressed && !disabled && { opacity: 0.85 }]}
    >
      <View style={styles.radioOuter}>{selected ? <View style={styles.radioInner} /> : null}</View>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowHint}>{hint}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: GatiMitraMerchant.background },
  content: { padding: H_PADDING, paddingBottom: 32 },
  title: { fontSize: 22, fontWeight: "800", color: GatiMitraMerchant.textPrimary },
  sub: { marginTop: 8, fontSize: 14, lineHeight: 20, color: GatiMitraMerchant.textSecondary },
  card: {
    marginTop: 20,
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
    overflow: "hidden",
  },
  cardTight: {
    marginTop: 8,
    backgroundColor: "#fff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
    overflow: "hidden",
  },
  sectionLabel: {
    marginTop: 20,
    fontSize: 13,
    fontWeight: "700",
    color: GatiMitraMerchant.textSecondary,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  note: {
    paddingHorizontal: 16,
    paddingBottom: 14,
    marginTop: -4,
    fontSize: 12,
    lineHeight: 17,
    color: GatiMitraMerchant.textTertiary,
  },
  row: { flexDirection: "row", alignItems: "center", padding: 16, gap: 12 },
  radioOuter: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: GatiMitraMerchant.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  radioInner: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: GatiMitraMerchant.primary,
  },
  rowText: { flex: 1 },
  rowLabel: { fontSize: 16, fontWeight: "700", color: GatiMitraMerchant.textPrimary },
  rowHint: { marginTop: 2, fontSize: 13, color: GatiMitraMerchant.textSecondary },
  divider: { height: 1, backgroundColor: GatiMitraMerchant.border, marginHorizontal: 16 },
  hint: { padding: 12, fontSize: 12, color: GatiMitraMerchant.textTertiary, textAlign: "center" },
});
