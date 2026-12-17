import { haversineMeters, type LatLng } from "@gatimitra/map-tracking-engine";

/**
 * Finds the address for a map pin: one question per pin, newest pin wins.
 *
 * A pin with no answer (open land, dead zone, outage) is asked again a fixed number of times on
 * a timer and then left alone until it moves. The map settling again on the same pin is never a
 * reason to ask, so a screen that changes height while loading cannot start a lookup loop.
 */

export const PIN_SAME_SPOT_M = 25;
const DEBOUNCE_MS = 250;
const RETRY_DELAYS_MS = [1_500, 5_000];

type TimerId = ReturnType<typeof setTimeout>;

export type PinAddressLookupOptions<T> = {
  lookup: (latitude: number, longitude: number) => Promise<T>;
  isUnresolved: (result: T) => boolean;
  /** True from the first question about a pin until its first answer. Quiet retries do not set it. */
  onBusy: (busy: boolean) => void;
  onResolved: (result: T, pin: LatLng) => void;
  /** No answer for this pin yet. A retry may still resolve it. */
  onUnresolved: (pin: LatLng) => void;
  sameSpotMeters?: number;
  debounceMs?: number;
  retryDelaysMs?: number[];
  setTimer?: (fn: () => void, ms: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
};

export type PinAddressLookup = {
  /** The address on screen already belongs to this pin. */
  seed(pin: LatLng): void;
  /** The map settled here. Safe to call as often as the map likes. */
  settle(pin: LatLng, opts?: { immediate?: boolean }): void;
  /** True when the address on screen is for this pin. */
  matches(pin: LatLng): boolean;
  dispose(): void;
};

export function createPinAddressLookup<T>(options: PinAddressLookupOptions<T>): PinAddressLookup {
  const {
    lookup,
    isUnresolved,
    onBusy,
    onResolved,
    onUnresolved,
    sameSpotMeters = PIN_SAME_SPOT_M,
    debounceMs = DEBOUNCE_MS,
    retryDelaysMs = RETRY_DELAYS_MS,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
  } = options;

  /** Last pin that got an address. */
  let resolved: LatLng | null = null;
  /** False once the screen was told another pin has no address. */
  let resolvedIsShown = false;
  /** Pin being asked about, or already given up on. */
  let asked: LatLng | null = null;
  let seq = 0;
  let timer: TimerId | null = null;
  let busy = false;
  let disposed = false;

  const near = (a: LatLng | null, b: LatLng) =>
    a != null && haversineMeters(a.latitude, a.longitude, b.latitude, b.longitude) < sameSpotMeters;

  const setBusy = (next: boolean) => {
    if (busy === next) return;
    busy = next;
    onBusy(next);
  };

  const cancelPending = () => {
    seq += 1;
    if (timer != null) clearTimer(timer);
    timer = null;
  };

  const schedule = (pin: LatLng, attempt: number, delayMs: number) => {
    const mine = seq;
    timer = setTimer(() => {
      timer = null;
      void ask(pin, attempt, mine);
    }, delayMs);
  };

  const ask = async (pin: LatLng, attempt: number, mine: number) => {
    if (disposed || mine !== seq) return;
    if (attempt === 0) setBusy(true);
    let result: T | null = null;
    try {
      result = await lookup(pin.latitude, pin.longitude);
    } catch {
      result = null;
    }
    if (disposed || mine !== seq) return;
    if (result != null && !isUnresolved(result)) {
      resolved = pin;
      resolvedIsShown = true;
      asked = null;
      onResolved(result, pin);
      setBusy(false);
      return;
    }
    if (attempt === 0) {
      resolvedIsShown = false;
      onUnresolved(pin);
    }
    setBusy(false);
    const retryIn = retryDelaysMs[attempt];
    if (retryIn != null) schedule(pin, attempt + 1, retryIn);
  };

  return {
    seed(pin) {
      cancelPending();
      resolved = { ...pin };
      resolvedIsShown = true;
      asked = null;
      setBusy(false);
    },

    settle(pin, opts) {
      if (disposed) return;
      if (asked == null && near(resolved, pin)) return;
      if (near(asked, pin)) return;
      cancelPending();
      if (resolvedIsShown && near(resolved, pin)) {
        // Dragged away and back before the other pin got an answer.
        asked = null;
        setBusy(false);
        return;
      }
      asked = { ...pin };
      schedule(asked, 0, opts?.immediate ? 0 : debounceMs);
    },

    matches: (pin) => asked == null && near(resolved, pin),

    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
