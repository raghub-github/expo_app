/**
 * Poll cadences for screens whose data also arrives another way (Phase 4, D-2 / D-4).
 * Pure: no React, no timers. `false` means "do not poll".
 */

/** Checkout: how often to re-check the billing ruleset version while checkout is idle. */
export const CHECKOUT_RULESET_POLL_MS = 60_000;

/**
 * D-2. The billing ruleset version is re-checked so an open checkout refreshes its bill
 * within a minute of a Super Admin fee change. The server recomputes the total when the
 * pending order is created but does not compare it with the total the customer saw,
 * so the check stays, but only while checkout is the visible screen. Covered by
 * another screen or mid-payment → no polling. Background is already covered by the
 * query's `refetchIntervalInBackground: false`. Returning to checkout re-checks once
 * (see the screen).
 */
export function checkoutRulesetPollMs(input: {
  paymentInProgress: boolean;
  screenFocused: boolean;
}): number | false {
  if (input.paymentInProgress || !input.screenFocused) return false;
  return CHECKOUT_RULESET_POLL_MS;
}

/** Support ticket chat: poll while realtime is down / connecting. */
export const SUPPORT_TICKET_POLL_MS = 4_000;
/** Support ticket chat: slow safety net while realtime is delivering. */
export const SUPPORT_TICKET_LIVE_POLL_MS = 30_000;

/**
 * D-4. While the ticket's realtime channel is subscribed, every new message or status
 * change triggers a refetch, so the 4 s poll only needs to be a 30 s safety net for a
 * missed event. Not subscribed (connecting, error, closed) → the original 4 s.
 */
export function supportTicketPollMs(realtimeLive: boolean): number {
  return realtimeLive ? SUPPORT_TICKET_LIVE_POLL_MS : SUPPORT_TICKET_POLL_MS;
}
