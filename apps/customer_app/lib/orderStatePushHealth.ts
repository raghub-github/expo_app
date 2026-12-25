/**
 * App-wide "is order-state push healthy?" flag (W10-01), written by the realtime hook and read by
 * the order screens to pick their poll cadence (lib/orderLiveCadence.ts).
 */
import { useEffect, useState } from "react";

let healthy = false;
const listeners = new Set<(v: boolean) => void>();

export function setOrderStatePushHealthy(next: boolean): void {
  if (healthy === next) return;
  healthy = next;
  for (const l of listeners) {
    try {
      l(healthy);
    } catch {
      /* ignore */
    }
  }
}

export function getOrderStatePushHealthy(): boolean {
  return healthy;
}

export function subscribeOrderStatePushHealthy(listener: (v: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOrderStatePushHealthy(): boolean {
  const [value, setValue] = useState(healthy);
  useEffect(() => {
    setValue(healthy);
    return subscribeOrderStatePushHealthy(setValue);
  }, []);
  return value;
}
