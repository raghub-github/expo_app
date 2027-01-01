/**
 * Which tickets an order prints: the merchant ticket and/or the kitchen ticket.
 *
 * One store-wide choice (store_print_settings), shared by "Auto Print KOT" on the Partner Site
 * and the Merchant App and by the printing engine. A store without a row prints both.
 */
import type { Sql } from "postgres";

export type TicketToggles = { merchantTicket: boolean; kitchenTicket: boolean };

export async function readTicketToggles(sql: Sql, storeId: number): Promise<TicketToggles> {
  const [row] = await sql`
    SELECT manager_ticket_enabled, kitchen_ticket_enabled FROM store_print_settings WHERE store_id = ${storeId}`;
  return {
    merchantTicket: row?.manager_ticket_enabled !== false,
    kitchenTicket: row?.kitchen_ticket_enabled !== false,
  };
}

/**
 * Save the fields given, keep the others. Returns null when that would leave the store
 * with no ticket at all (the table refuses it, also when two devices save at once).
 */
export async function saveTicketToggles(
  sql: Sql,
  storeId: number,
  patch: Partial<TicketToggles>,
  updatedBy: string
): Promise<TicketToggles | null> {
  const merchant = patch.merchantTicket ?? null;
  const kitchen = patch.kitchenTicket ?? null;
  const current = await readTicketToggles(sql, storeId);
  if (!(merchant ?? current.merchantTicket) && !(kitchen ?? current.kitchenTicket)) return null;
  try {
    await sql`
      INSERT INTO store_print_settings (store_id, updated_by) VALUES (${storeId}, ${updatedBy})
      ON CONFLICT (store_id) DO NOTHING`;
    const [row] = await sql`
      UPDATE store_print_settings SET
        manager_ticket_enabled = COALESCE(${merchant}::boolean, manager_ticket_enabled),
        kitchen_ticket_enabled = COALESCE(${kitchen}::boolean, kitchen_ticket_enabled),
        updated_by = ${updatedBy}, updated_at = now()
      WHERE store_id = ${storeId}
      RETURNING manager_ticket_enabled, kitchen_ticket_enabled`;
    return { merchantTicket: row?.manager_ticket_enabled === true, kitchenTicket: row?.kitchen_ticket_enabled === true };
  } catch (err) {
    if ((err as { code?: string }).code === "23514") return null;
    throw err;
  }
}
