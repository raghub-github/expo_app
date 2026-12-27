/**
 * Order channels a ws ticket may carry. The ws-gateway subscribes a socket to exactly the
 * channels in its ticket, so this module decides who receives an order's live events.
 *
 *  - customer: the customer's own orders (orders_core.customer_id).
 *  - rider: orders assigned to the rider (orders_core.rider_id or orders_food.rider_id) or
 *    currently offered to them (the pending-offer list, as GET /v1/rider/orders/pending-offers);
 *    the `rider:` channel only for the rider's own id.
 *  - merchant: orders of stores the merchant may open: stores of the signed-in parent, and for
 *    managers and staff only their own store (merchant staff RBAC, `storeInMerchantScope`).
 *  - internal callers (backend secret; the Control Dashboard proxy requires an Orders permission
 *    before it asks): as requested.
 *  - any other role: none.
 *
 * Kill switches, all on by default; `off` turns that role's check off:
 * WS_TICKET_ORDER_OWNERSHIP (customer), WS_TICKET_RIDER_ORDER_ACCESS (rider orders and the rider
 * channel), WS_TICKET_MERCHANT_ORDER_ACCESS, WS_TICKET_OTHER_ROLE_ORDER_ACCESS.
 *
 * Every lookup fails closed: if it errors, the ticket carries none of the ids it was checking.
 */
import type { Sql } from "postgres";
import type { AuthContext } from "../../plugins/auth.js";
import { storeInMerchantScope } from "../merchant-partner/merchant-staff-access.js";

export type TicketOrderRef = { id: string | number; order_id: string | null; formatted_order_id: string | null };

type Log = { warn: (obj: Record<string, unknown>, msg: string) => void };

/** Order ids a ticket may carry: upper-case letters, digits and '-' (the gateway's channel pattern). */
export function normalizeTicketOrderIds(orderIds: readonly unknown[] | undefined): string[] {
  const out: string[] = [];
  for (const id of orderIds ?? []) {
    const normalized = String(id ?? "").trim().toUpperCase();
    if (/^[A-Z0-9-]{4,32}$/.test(normalized) && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

/**
 * Keep only the requested ids that name one of `refs` (by order id, formatted id or numeric core
 * id). Pure: `refs` comes from one query scoped to the caller.
 */
export function filterOwnedTicketOrderIds(requested: readonly string[], refs: ReadonlyArray<TicketOrderRef>): string[] {
  const allowed = new Set<string>();
  for (const row of refs) {
    allowed.add(String(row.id));
    if (row.order_id) allowed.add(String(row.order_id).trim().toUpperCase());
    if (row.formatted_order_id) allowed.add(String(row.formatted_order_id).trim().toUpperCase());
  }
  return requested.filter((id) => allowed.has(id));
}

function switchOn(name: string): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

export type TicketOrderAccessSwitches = {
  customer: () => boolean;
  rider: () => boolean;
  merchant: () => boolean;
  other: () => boolean;
};

export const ticketOrderAccessSwitches: TicketOrderAccessSwitches = {
  customer: () => switchOn("WS_TICKET_ORDER_OWNERSHIP"),
  rider: () => switchOn("WS_TICKET_RIDER_ORDER_ACCESS"),
  merchant: () => switchOn("WS_TICKET_MERCHANT_ORDER_ACCESS"),
  other: () => switchOn("WS_TICKET_OTHER_ROLE_ORDER_ACCESS"),
};

/** The rider id in a rider session subject (`usr_<id>`), as the rider app derives it. */
export function riderIdTextFromSub(sub: string | undefined): string | null {
  const m = /usr_(\d+)/.exec(String(sub ?? ""));
  return m?.[1] ?? null;
}

function idFilters(ids: readonly string[]) {
  const numeric = ids.filter((id) => /^[0-9]{1,15}$/.test(id)).map((id) => Number(id));
  return { text: [...ids], numeric };
}

export async function resolveCustomerPk(sql: Sql, auth: AuthContext): Promise<number | null> {
  const fromAuth = auth.customerPk;
  if (typeof fromAuth === "number" && Number.isSafeInteger(fromAuth) && fromAuth > 0) return fromAuth;
  if (!auth.sub) return null;
  const rows = await sql<Array<{ id: string | number }>>`
    SELECT id FROM customers WHERE customer_id = ${auth.sub} LIMIT 1`;
  const pk = rows[0] ? Number(rows[0].id) : NaN;
  return Number.isSafeInteger(pk) && pk > 0 ? pk : null;
}

export async function customerOrderRefs(sql: Sql, customerPk: number, ids: readonly string[]): Promise<TicketOrderRef[]> {
  if (ids.length === 0) return [];
  const { text, numeric } = idFilters(ids);
  return sql<TicketOrderRef[]>`
    SELECT id, order_id, formatted_order_id FROM orders_core
    WHERE customer_id = ${customerPk}
      AND (order_id = ANY(${text}::text[])
           OR formatted_order_id = ANY(${text}::text[])
           OR id = ANY(${numeric}::bigint[]))`;
}

export async function riderAssignedOrderRefs(sql: Sql, riderId: number, ids: readonly string[]): Promise<TicketOrderRef[]> {
  if (ids.length === 0) return [];
  const { text, numeric } = idFilters(ids);
  return sql<TicketOrderRef[]>`
    SELECT oc.id, oc.order_id, oc.formatted_order_id FROM orders_core oc
    WHERE (oc.order_id = ANY(${text}::text[])
           OR oc.formatted_order_id = ANY(${text}::text[])
           OR oc.id = ANY(${numeric}::bigint[]))
      AND (oc.rider_id = ${riderId}
           OR EXISTS (SELECT 1 FROM orders_food f WHERE f.order_id = oc.id AND f.rider_id = ${riderId}))`;
}

/** Orders currently offered to the rider: the same list as GET /v1/rider/orders/pending-offers. */
export async function riderOfferedOrderRefs(riderId: number): Promise<TicketOrderRef[]> {
  const { listPendingDispatchPoolOrdersForRider } = await import("../../lib/order-assignment-engine.js");
  const rows = await listPendingDispatchPoolOrdersForRider(riderId);
  return rows.map((r) => ({ id: r.orderCoreId, order_id: r.orderId, formatted_order_id: r.formattedOrderId }));
}

/**
 * Orders of stores the merchant may open: the store belongs to the signed-in parent and is not
 * deleted (as the merchant-partner store routes check), and `storeInMerchantScope` (managers and
 * staff: their own store only).
 */
export async function merchantOrderRefs(sql: Sql, auth: AuthContext, ids: readonly string[]): Promise<TicketOrderRef[]> {
  if (ids.length === 0 || !auth.sub) return [];
  const { text, numeric } = idFilters(ids);
  const rows = await sql<Array<TicketOrderRef & { store_id: string | number }>>`
    SELECT oc.id, oc.order_id, oc.formatted_order_id, ms.id AS store_id
    FROM orders_core oc
    LEFT JOIN orders_food f ON f.order_id = oc.id
    JOIN merchant_stores ms ON ms.id = COALESCE(f.merchant_store_id, oc.merchant_store_id)
    JOIN merchant_parents mp ON mp.id = ms.parent_id
    WHERE mp.parent_merchant_id = ${auth.sub}
      AND ms.deleted_at IS NULL
      AND (oc.order_id = ANY(${text}::text[])
           OR oc.formatted_order_id = ANY(${text}::text[])
           OR oc.id = ANY(${numeric}::bigint[]))`;
  return rows.filter((r) => storeInMerchantScope(auth, Number(r.store_id)));
}

export type TicketOrderAccessDeps = {
  sql: Sql;
  offeredOrderRefs?: (riderId: number) => Promise<TicketOrderRef[]>;
  log?: Log;
  /** Per-role switches; defaults to the WS_TICKET_* switches. Other callers pass their own. */
  switches?: TicketOrderAccessSwitches;
  /** Prefix of the fail-closed log messages (default `ws_ticket`). */
  logPrefix?: string;
};

export type TicketOrderAccess = {
  /** Requested ids the ticket may carry (`order:<id>` channels). */
  orderIds: string[];
  /** Whether the requested `rider:<id>` channel may be added (role rider only). */
  riderChannel: boolean;
};

async function failClosed<T>(
  deps: Pick<TicketOrderAccessDeps, "log" | "logPrefix">,
  what: string,
  fn: () => Promise<T[]>,
): Promise<T[]> {
  try {
    return await fn();
  } catch (err) {
    deps.log?.warn({ err }, `${deps.logPrefix ?? "ws_ticket"}_${what}_failed`);
    return [];
  }
}

/**
 * Applies the rules above to one ticket request. `orderIds` must already be normalised
 * (`normalizeTicketOrderIds`); `riderIdText` is the requested rider channel id ("" for none).
 */
export async function ticketOrderAccess(
  input: { auth: AuthContext; internal: boolean; orderIds: readonly string[]; riderIdText: string },
  deps: TicketOrderAccessDeps,
): Promise<TicketOrderAccess> {
  const { auth, internal, riderIdText } = input;
  const requested = [...input.orderIds];
  const role = auth.role || "customer";
  const riderChannelRequested = role === "rider" && /^[0-9]+$/.test(riderIdText);
  const switches = deps.switches ?? ticketOrderAccessSwitches;
  if (internal) return { orderIds: requested, riderChannel: riderChannelRequested };

  if (role === "customer") {
    if (!switches.customer()) return { orderIds: requested, riderChannel: false };
    if (requested.length === 0) return { orderIds: [], riderChannel: false };
    const pkRows = await failClosed(deps, "customer_lookup", async () => {
      const pk = await resolveCustomerPk(deps.sql, auth);
      return pk == null ? [] : [pk];
    });
    const customerPk = pkRows[0];
    if (customerPk == null) return { orderIds: [], riderChannel: false };
    const refs = await failClosed(deps, "order_ownership", () => customerOrderRefs(deps.sql, customerPk, requested));
    return { orderIds: filterOwnedTicketOrderIds(requested, refs), riderChannel: false };
  }

  if (role === "rider") {
    if (!switches.rider()) return { orderIds: requested, riderChannel: riderChannelRequested };
    const own = riderIdTextFromSub(auth.sub);
    const riderChannel = riderChannelRequested && own != null && riderIdText === own;
    const riderId = own != null ? Number(own) : NaN;
    if (requested.length === 0 || !Number.isSafeInteger(riderId) || riderId <= 0) {
      return { orderIds: [], riderChannel };
    }
    const assigned = filterOwnedTicketOrderIds(
      requested,
      await failClosed(deps, "rider_assigned_orders", () => riderAssignedOrderRefs(deps.sql, riderId, requested)),
    );
    const rest = requested.filter((id) => !assigned.includes(id));
    const offered =
      rest.length === 0
        ? []
        : filterOwnedTicketOrderIds(
            rest,
            await failClosed(deps, "rider_offered_orders", () =>
              (deps.offeredOrderRefs ?? riderOfferedOrderRefs)(riderId),
            ),
          );
    return { orderIds: requested.filter((id) => assigned.includes(id) || offered.includes(id)), riderChannel };
  }

  if (role === "merchant") {
    if (!switches.merchant()) return { orderIds: requested, riderChannel: false };
    if (requested.length === 0) return { orderIds: [], riderChannel: false };
    const refs = await failClosed(deps, "merchant_store_orders", () => merchantOrderRefs(deps.sql, auth, requested));
    return { orderIds: filterOwnedTicketOrderIds(requested, refs), riderChannel: false };
  }

  if (!switches.other()) return { orderIds: requested, riderChannel: false };
  return { orderIds: [], riderChannel: false };
}
