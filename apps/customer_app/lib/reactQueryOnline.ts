/**
 * D-6: tell React Query when the device goes offline / comes back online.
 *
 * Without this React Query always believes it is online on React Native, so
 * `refetchOnReconnect` never fires: screens that went stale while the network was down
 * stayed stale until something else refetched them. Wiring NetInfo makes stale on-screen
 * queries refetch when the connection returns.
 *
 * Pausing is deliberately NOT turned on: the QueryClient defaults use networkMode
 * "always" for queries and mutations (lib/queryClient.ts), so an offline fetch still runs
 * and fails into the screen's existing error state, and a payment mutation is never held
 * waiting for the network. Only queries that explicitly choose another networkMode change.
 */

export type NetInfoLikeState = {
  isConnected: boolean | null;
  isInternetReachable?: boolean | null;
};

/** Online unless NetInfo positively says there is no connection / no internet. */
export function isNetInfoOnline(state: NetInfoLikeState | null | undefined): boolean {
  if (!state) return true;
  return state.isConnected !== false && state.isInternetReachable !== false;
}

type OnlineManagerLike = {
  setEventListener: (setup: (setOnline: (online: boolean) => void) => (() => void) | undefined) => void;
};
type AddNetInfoListener = (listener: (state: NetInfoLikeState) => void) => () => void;

/** Wire `onlineManager` to a NetInfo listener. Returns false when NetInfo is unavailable. */
export function wireOnlineManager(onlineManager: OnlineManagerLike, addListener: AddNetInfoListener | null): boolean {
  if (!addListener) return false;
  onlineManager.setEventListener((setOnline) => addListener((state) => setOnline(isNetInfoOnline(state))));
  return true;
}

/** App entry: NetInfo from the native module, if present (missing in Expo Go web / tests). */
export function wireReactQueryOnlineManagerToNetInfo(onlineManager: OnlineManagerLike): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const NetInfo = require("@react-native-community/netinfo") as { addEventListener?: AddNetInfoListener };
    const add = NetInfo?.addEventListener;
    return wireOnlineManager(onlineManager, typeof add === "function" ? add.bind(NetInfo) : null);
  } catch {
    return false;
  }
}
