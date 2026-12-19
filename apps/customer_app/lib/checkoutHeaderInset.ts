/** Kept local so unit tests can run without loading react-native. Matches constants/layout. */
const DEFAULT_STATUS_BAR_HEIGHT = 24;
const STATUS_BAR_TO_HEADER_GAP = 8;

/**
 * Whether checkout content is drawn underneath the status bar.
 *
 * On Android versions before 15, a non-translucent status bar keeps the window
 * below the status bar. Adding `insets.top` again leaves a large empty band.
 * Android 15+ (API 35) draws edge-to-edge, so the header must clear the status bar.
 * A shorter window whose missing height is only the nav bar still overlays the status bar.
 */
export function checkoutContentDrawsUnderStatusBar(input: {
  platform: string;
  apiLevel: number;
  screenHeight: number;
  windowHeight: number;
  insetsTop: number;
  statusBarHeight: number;
}): boolean {
  if (input.platform !== "android") return true;
  if (input.apiLevel >= 35) return true;
  const delta = Math.round(input.screenHeight - input.windowHeight);
  const status = Math.max(input.insetsTop, input.statusBarHeight, DEFAULT_STATUS_BAR_HEIGHT);
  if (delta <= 2) return true;
  if (delta < status - 2) return true;
  return false;
}

/** Top padding for the checkout header so the status-bar gap stays compact on every device. */
export function resolveCheckoutHeaderTopPadding(options: {
  insetsTop: number;
  isSheet: boolean;
  platform: string;
  apiLevel: number;
  screenHeight: number;
  windowHeight: number;
  statusBarHeight: number;
}): number {
  // The checkout drawer sits below the status bar, so it only needs a small inset.
  if (options.isSheet) return 10;

  const drawsUnder = checkoutContentDrawsUnderStatusBar({
    platform: options.platform,
    apiLevel: options.apiLevel,
    screenHeight: options.screenHeight,
    windowHeight: options.windowHeight,
    insetsTop: options.insetsTop,
    statusBarHeight: options.statusBarHeight,
  });

  if (!drawsUnder) return STATUS_BAR_TO_HEADER_GAP;

  const top =
    options.insetsTop > 0
      ? options.insetsTop
      : options.platform === "android" || options.platform === "ios"
        ? DEFAULT_STATUS_BAR_HEIGHT
        : 0;
  return top + STATUS_BAR_TO_HEADER_GAP;
}
