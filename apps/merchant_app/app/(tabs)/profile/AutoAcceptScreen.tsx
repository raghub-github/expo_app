import { useCallback, useEffect, useState } from "react";
import { AppText as Text } from "@/components/AppText";
import { ActivityIndicator, ScrollView, StyleSheet, Switch, View } from "react-native";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { GatiMitraMerchant, H_PADDING } from "@/constants/theme";
import { getStoreSettings, updateStoreSettings } from "@/services/storeSettingsApi";
import { syncAcceptanceTimeout } from "@/services/ordersApi";

export default function AutoAcceptScreen() {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);

  const load = useCallback(async () => {
    if (!token || !selectedStore?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const s = await getStoreSettings(selectedStore.id, token);
      setEnabled(s.auto_accept_orders);
    } catch {
      setEnabled(false);
    } finally {
      setLoading(false);
    }
  }, [token, selectedStore?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const onToggleAccept = async (next: boolean) => {
    if (!token || !selectedStore?.id) return;
    setEnabled(next);
    setSaving(true);
    try {
      const saved = await updateStoreSettings(selectedStore.id, { auto_accept_orders: next }, token);
      setEnabled(saved.auto_accept_orders);
      if (saved.auto_accept_orders) {
        void syncAcceptanceTimeout(selectedStore.id, token).catch(() => {});
      }
    } catch {
      setEnabled(!next);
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
              <Text style={styles.rowLabel}>Auto accept new orders</Text>
              <Switch
                value={enabled}
                onValueChange={(v) => void onToggleAccept(v)}
                disabled={saving}
                trackColor={{ false: "#E5E7EB", true: GatiMitraMerchant.primary }}
              />
            </View>
            <Text style={styles.hint}>
              {enabled
                ? "New orders are accepted automatically while this is on, including when the app is closed."
                : "Auto accept is off — tap Accept on each new order."}
            </Text>
          </View>
          {saving ? <Text style={styles.hint}>Saving…</Text> : null}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: GatiMitraMerchant.background },
  content: { padding: H_PADDING, paddingBottom: 32 },
  card: {
    marginTop: 20,
    padding: 16,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: GatiMitraMerchant.border,
  },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  rowLabel: { fontSize: 16, fontWeight: "600", color: GatiMitraMerchant.textPrimary, flex: 1, paddingRight: 12 },
  hint: { marginTop: 10, fontSize: 13, color: GatiMitraMerchant.textSecondary },
});
