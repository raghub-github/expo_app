import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHECKOUT_RULESET_POLL_MS,
  SUPPORT_TICKET_LIVE_POLL_MS,
  SUPPORT_TICKET_POLL_MS,
  checkoutRulesetPollMs,
  supportTicketPollMs,
} from "./screenPollCadence";

test("D-2: checkout re-checks the ruleset only while it is the visible screen and idle", () => {
  assert.equal(CHECKOUT_RULESET_POLL_MS, 60_000);
  assert.equal(checkoutRulesetPollMs({ paymentInProgress: false, screenFocused: true }), 60_000);
  assert.equal(checkoutRulesetPollMs({ paymentInProgress: false, screenFocused: false }), false);
  assert.equal(checkoutRulesetPollMs({ paymentInProgress: true, screenFocused: true }), false);
  assert.equal(checkoutRulesetPollMs({ paymentInProgress: true, screenFocused: false }), false);
});

test("D-4: ticket chat polls every 4 s until realtime is live, then a 30 s safety net", () => {
  assert.equal(SUPPORT_TICKET_POLL_MS, 4_000);
  assert.equal(SUPPORT_TICKET_LIVE_POLL_MS, 30_000);
  assert.equal(supportTicketPollMs(false), 4_000);
  assert.equal(supportTicketPollMs(true), 30_000);
});
