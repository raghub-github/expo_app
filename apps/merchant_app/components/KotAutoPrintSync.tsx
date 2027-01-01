import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAuth } from "@/context/AuthContext";
import { useOrdersContext } from "@/context/OrdersContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { claimKotAutoPrint, getStoreSettings } from "@/services/storeSettingsApi";
import { printOrderKot } from "@/lib/orderCardActions";
import { useMerchantPrintContext } from "@/hooks/useMerchantPrintContext";
import type { OrderRecord } from "@/hooks/useOrders";

const KITCHEN = new Set(["ACCEPTED", "PREPARING"]);
const SETTINGS_POLL_MS = 15_000;
/** A claim answered "try again" (no token yet, server busy, offline) is retried this often. */
const MAX_CLAIM_TRIES = 3;

function isKitchenOrder(order: OrderRecord): boolean {
  return KITCHEN.has(String(order.pipelineStatus ?? "").toUpperCase());
}

/**
 * Auto print KOT (Profile → Printer settings). While the app is open on screen and the
 * store's setting is on, every order accepted from now on gets its tickets (merchant and/or
 * kitchen, as the store chose) printed on this device, both in one system print window
 * (AirPrint on iOS, the Android print service).
 *
 * Each order prints on one device only: the server claims the print first
 * (claimKotAutoPrint). Another phone, a Partner Site tab or an earlier manual print makes
 * the claim fail, so nothing prints twice. Orders already in the kitchen when the app
 * opens are not printed, and none while the server KOT engine prints for the store.
 */
export function KotAutoPrintSync() {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  const { orders, loading } = useOrdersContext();
  const printContext = useMerchantPrintContext();
  const seenRef = useRef<Set<string>>(new Set());
  const triesRef = useRef<Map<string, number>>(new Map());
  const primedRef = useRef(false);
  const busyRef = useRef(false);
  const [enabled, setEnabled] = useState(false);
  const [settingsReady, setSettingsReady] = useState(false);
  const ticketsRef = useRef<("MERCHANT" | "KITCHEN")[]>(["MERCHANT", "KITCHEN"]);

  useEffect(() => {
    seenRef.current = new Set();
    triesRef.current = new Map();
    primedRef.current = false;
    setEnabled(false);
    setSettingsReady(false);
    if (!token || !selectedStore?.id) return;
    let cancelled = false;
    const load = () => {
      if (AppState.currentState !== "active") return;
      void getStoreSettings(selectedStore.id, token)
        .then((settings) => {
          if (cancelled) return;
          ticketsRef.current = [
            ...(settings.kot_merchant_ticket ? (["MERCHANT"] as const) : []),
            ...(settings.kot_kitchen_ticket ? (["KITCHEN"] as const) : []),
          ];
          setEnabled(settings.kot_auto_print === true);
          setSettingsReady(true);
        })
        .catch(() => {
          if (cancelled) return;
          setSettingsReady(true);
        });
    };
    load();
    const timer = setInterval(load, SETTINGS_POLL_MS);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") load();
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [token, selectedStore?.id]);

  useEffect(() => {
    if (!settingsReady || loading) return;
    const kitchen = orders.filter(isKitchenOrder);
    if (!primedRef.current || !enabled) {
      // Opening the app, or switching the setting back on, never prints the backlog.
      for (const order of kitchen) seenRef.current.add(order.id);
      primedRef.current = true;
      return;
    }
    if (!token || busyRef.current || AppState.currentState !== "active") return;
    const fresh = kitchen.filter((o) => !seenRef.current.has(o.id));
    if (fresh.length === 0) return;

    busyRef.current = true;
    void (async () => {
      try {
        for (const order of fresh) {
          const storeId = Number(order.merchantStoreId ?? selectedStore?.id);
          const coreId = Number(order.ordersCoreId);
          if (!Number.isInteger(storeId) || storeId < 1 || !Number.isInteger(coreId) || coreId < 1) {
            seenRef.current.add(order.id);
            continue;
          }
          const claim = await claimKotAutoPrint(storeId, coreId, token);
          if (!claim.claimed && claim.retry) {
            const tries = (triesRef.current.get(order.id) ?? 0) + 1;
            triesRef.current.set(order.id, tries);
            if (tries >= MAX_CLAIM_TRIES) seenRef.current.add(order.id);
            continue;
          }
          seenRef.current.add(order.id);
          triesRef.current.delete(order.id);
          if (claim.claimed) {
            await printOrderKot(order, printContext, { alreadyRecorded: true, tickets: ticketsRef.current });
          }
        }
      } finally {
        busyRef.current = false;
      }
    })();
  }, [orders, loading, enabled, settingsReady, printContext, token, selectedStore?.id]);

  return null;
}
