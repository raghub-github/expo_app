/**
 * Which tickets "Auto Print KOT" prints for an order. Stored once per store
 * (store_print_settings), so the Partner Site, the Merchant App and the printing engine agree.
 * Same rule as backend/src/modules/kot-print/ticket-toggles.ts: nothing saved = both tickets.
 */

export type TicketToggles = { kot_merchant_ticket: boolean; kot_kitchen_ticket: boolean };

type PrintSettingsRow = { manager_ticket_enabled?: boolean | null; kitchen_ticket_enabled?: boolean | null };

export function ticketTogglesFromRow(row: PrintSettingsRow | null | undefined): TicketToggles {
  return {
    kot_merchant_ticket: row?.manager_ticket_enabled !== false,
    kot_kitchen_ticket: row?.kitchen_ticket_enabled !== false,
  };
}

/** The choice after a save, or null when it would switch off both tickets. */
export function mergeTicketToggles(current: TicketToggles, patch: Partial<TicketToggles>): TicketToggles | null {
  const next = {
    kot_merchant_ticket: patch.kot_merchant_ticket ?? current.kot_merchant_ticket,
    kot_kitchen_ticket: patch.kot_kitchen_ticket ?? current.kot_kitchen_ticket,
  };
  return next.kot_merchant_ticket || next.kot_kitchen_ticket ? next : null;
}

export function ticketsToPrint(settings: Partial<TicketToggles>): Array<'MERCHANT' | 'KITCHEN'> {
  const tickets: Array<'MERCHANT' | 'KITCHEN'> = [];
  if (settings.kot_merchant_ticket !== false) tickets.push('MERCHANT');
  if (settings.kot_kitchen_ticket !== false) tickets.push('KITCHEN');
  return tickets;
}
