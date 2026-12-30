import { useEffect } from "react";
import { useAuth } from "@/context/AuthContext";
import { useSelectedStore } from "@/context/SelectedStoreContext";
import { kotPrintAgent } from "@/lib/kotPrint/printAgent";

/**
 * Keeps the KOT print agent pointed at the signed-in store. The agent does nothing on devices that
 * do not host a printer, and nothing at all while the backend has the engine switched off.
 */
export function KotPrintAgentHost() {
  const { token } = useAuth();
  const { selectedStore } = useSelectedStore();
  const storeId = selectedStore?.id ?? null;

  useEffect(() => {
    kotPrintAgent.configure(storeId, token ?? null);
  }, [storeId, token]);

  useEffect(() => () => kotPrintAgent.stop(), []);
  return null;
}
