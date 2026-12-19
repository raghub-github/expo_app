/**
 * Pure window checks for status-bar and system-nav spacing.
 * Kept free of react-native so unit tests can run under node:test.
 */

export function androidContentDrawsUnderStatusBar(input: {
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
  const status = Math.max(input.insetsTop, input.statusBarHeight, 24);
  // Full-screen window draws under the status bar.
  if (delta <= 2) return true;
  // Window starts below the status bar when the missing height includes it.
  const sitsBelowStatusBar =
    delta >= status - 2 &&
    (Math.abs(delta - status) <= 10 || delta >= status + 16);
  return !sitsBelowStatusBar;
}

export function androidWindowAlreadyClearsSystemNav(input: {
  platform: string;
  screenHeight: number;
  windowHeight: number;
  statusBarHeight: number;
}): boolean {
  if (input.platform !== "android") return false;
  const delta = Math.round(input.screenHeight - input.windowHeight);
  // Edge-to-edge windows match the screen and draw behind the system nav.
  if (delta <= 8) return false;
  const status = Math.max(0, input.statusBarHeight);
  const belowStatus = delta - status;
  if (belowStatus > 8 && belowStatus < 160) return true;
  // Gesture nav can be shorter than the status bar, so subtracting status hides it.
  // A window shorter by about the nav height already ends above Back/Home/Recents.
  if (delta >= 16 && delta <= 72 && Math.abs(delta - status) > 6) return true;
  return false;
}
