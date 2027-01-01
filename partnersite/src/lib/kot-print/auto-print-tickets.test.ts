import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeTicketToggles, ticketTogglesFromRow, ticketsToPrint } from './auto-print-tickets';

test('a store that never chose prints both tickets, merchant first', () => {
  const toggles = ticketTogglesFromRow(null);
  assert.deepEqual(toggles, { kot_merchant_ticket: true, kot_kitchen_ticket: true });
  assert.deepEqual(ticketsToPrint(toggles), ['MERCHANT', 'KITCHEN']);
  assert.deepEqual(ticketsToPrint({}), ['MERCHANT', 'KITCHEN']);
});

test('either ticket can be switched off alone', () => {
  assert.deepEqual(ticketsToPrint(ticketTogglesFromRow({ manager_ticket_enabled: false, kitchen_ticket_enabled: true })), ['KITCHEN']);
  assert.deepEqual(ticketsToPrint(ticketTogglesFromRow({ manager_ticket_enabled: true, kitchen_ticket_enabled: false })), ['MERCHANT']);
});

test('a save keeps the other ticket and never switches off both', () => {
  const both = { kot_merchant_ticket: true, kot_kitchen_ticket: true };
  assert.deepEqual(mergeTicketToggles(both, { kot_kitchen_ticket: false }), { kot_merchant_ticket: true, kot_kitchen_ticket: false });
  assert.equal(mergeTicketToggles({ kot_merchant_ticket: true, kot_kitchen_ticket: false }, { kot_merchant_ticket: false }), null);
});
