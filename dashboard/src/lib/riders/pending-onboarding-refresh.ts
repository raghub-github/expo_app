export const PENDING_ONBOARDING_REFRESH_EVENT = "gm-rider-pending-onboarding-refresh";

/** Tell the riders sidebar to reload the Pending Onboarding badge. */
export function notifyPendingOnboardingChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(PENDING_ONBOARDING_REFRESH_EVENT));
}
