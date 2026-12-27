/**
 * Who may use the ETA routes (/v1/eta/*).
 *
 *  - Internal callers (backend secret in `X-Internal-Secret` or `X-Internal-Token`: the Control
 *    Dashboard proxies, which require an Orders permission first, the partner site and the
 *    eta-worker): as requested.
 *  - A signed-in caller (Bearer token) on an order route (the order view, its timeline, recalc):
 *    the order must be one the caller may follow, by the same rules as the order channels of a
 *    ws ticket (`ticketOrderAccess`): customer, their own orders; rider, orders assigned to them
 *    or currently offered to them; merchant, orders of stores in their scope; other roles, none.
 *  - A signed-in caller on the audit routes (order history, drift analytics): refused; those
 *    are for internal callers.
 *  - A caller with neither: order reads are served while ETA_ANONYMOUS_READS is on, recalc while
 *    ETA_ANONYMOUS_RECALC is on (both default on, for app builds that send no token); the audit
 *    routes only while ETA_ANONYMOUS_AUDIT_READS is on (default off: only the Control Dashboard
 *    reads them, through its proxy with the internal secret).
 *
 * Switches ("off", "false" or "0" turns one off):
 *  - ETA_ANONYMOUS_READS (default on): anonymous GETs of the order routes are served.
 *  - ETA_ANONYMOUS_RECALC (default on): anonymous POST recalc is served.
 *  - ETA_ANONYMOUS_AUDIT_READS (default off; "on", "true" or "1" turns it on): anonymous GETs of
 *    the audit routes are served.
 *  - ETA_CALLER_ACCESS (default on): the signed-in rules above apply; off serves signed-in
 *    callers as requested.
 *
 * Refusals: 403 `forbidden` for a signed-in caller, 401 `authentication_required` for an
 * anonymous one. Every lookup fails closed.
 */
import { timingSafeEqual } from "node:crypto";
import type { Sql } from "postgres";
import type { AuthContext } from "../../plugins/auth.js";
import {
  ticketOrderAccess,
  type TicketOrderAccessDeps,
  type TicketOrderAccessSwitches,
} from "../auth/ws-ticket-order-access.js";

/** `order`: order view + timeline. `audit`: history + drift analytics. `recalc`: POST recalc. */
export type EtaRouteKind = "order" | "audit" | "recalc";

export type EtaAccessDecision =
  | { allowed: true; caller: "internal" | "anonymous" | "signed_in" }
  | { allowed: false; status: 401 | 403; error: "authentication_required" | "forbidden" };

function switchOn(name: string): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

/** Default off: only "on", "true" or "1" turns it on. */
function switchOnWhenSet(name: string): boolean {
  const v = (process.env[name] ?? "").trim().toLowerCase();
  return v === "on" || v === "true" || v === "1";
}

export const etaAccessSwitches = {
  anonymousReads: () => switchOn("ETA_ANONYMOUS_READS"),
  anonymousRecalc: () => switchOn("ETA_ANONYMOUS_RECALC"),
  anonymousAuditReads: () => switchOnWhenSet("ETA_ANONYMOUS_AUDIT_READS"),
  callerAccess: () => switchOn("ETA_CALLER_ACCESS"),
};

/** The ws-ticket role rules, always applied: ETA_CALLER_ACCESS is the single switch here. */
const ETA_ROLE_RULES_ON: TicketOrderAccessSwitches = {
  customer: () => true,
  rider: () => true,
  merchant: () => true,
  other: () => true,
};

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when either internal-secret header carries one of the configured backend secrets. */
export function etaInternalSecretMatches(
  headers: Record<string, string | string[] | undefined>,
  secrets: ReadonlyArray<string | undefined>,
): boolean {
  const candidates = secrets.map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean);
  if (candidates.length === 0) return false;
  for (const name of ["x-internal-secret", "x-internal-token"]) {
    const raw = headers[name];
    const given = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "";
    if (given && candidates.some((c) => sameSecret(given, c))) return true;
  }
  return false;
}

type Log = { warn: (obj: Record<string, unknown>, msg: string) => void };

export type EtaAccessDeps = {
  sql: Sql;
  offeredOrderRefs?: TicketOrderAccessDeps["offeredOrderRefs"];
  log?: Log;
};

/**
 * orders_core ids an ETA order ref names (GM… order id, formatted id or numeric id), with the
 * same match as resolveCanonicalOrderIdText, which the route handlers use. Every row it can name
 * is returned, so access is checked for whichever row a handler resolves.
 */
export async function resolveEtaOrderCoreIds(sql: Sql, orderRef: string): Promise<string[]> {
  const trimmed = String(orderRef ?? "").replace(/^#/, "").trim();
  if (!trimmed) return [];
  const rows = await sql<Array<{ id: string | number }>>`
    SELECT id
    FROM orders_core
    WHERE order_id = ${trimmed}
       OR formatted_order_id = ${trimmed}
       OR UPPER(TRIM(COALESCE(formatted_order_id, ''))) = UPPER(${trimmed})
       OR id::text = ${trimmed}
    LIMIT 5
  `;
  return [...new Set(rows.map((r) => String(r.id)))];
}

const FORBIDDEN: EtaAccessDecision = { allowed: false, status: 403, error: "forbidden" };
const AUTH_REQUIRED: EtaAccessDecision = { allowed: false, status: 401, error: "authentication_required" };

export async function decideEtaAccess(
  input: {
    route: EtaRouteKind;
    internal: boolean;
    auth: AuthContext | undefined;
    /** The `:orderIdText` param; null on routes without one. */
    orderRef: string | null;
  },
  deps: EtaAccessDeps,
): Promise<EtaAccessDecision> {
  if (input.internal) return { allowed: true, caller: "internal" };

  const auth = input.auth;
  if (!auth?.sub || !auth.role) {
    const on =
      input.route === "recalc"
        ? etaAccessSwitches.anonymousRecalc()
        : input.route === "audit"
          ? etaAccessSwitches.anonymousAuditReads()
          : etaAccessSwitches.anonymousReads();
    return on ? { allowed: true, caller: "anonymous" } : AUTH_REQUIRED;
  }

  if (!etaAccessSwitches.callerAccess()) return { allowed: true, caller: "signed_in" };
  if (input.route === "audit" || input.orderRef == null) return FORBIDDEN;

  let coreIds: string[];
  try {
    coreIds = await resolveEtaOrderCoreIds(deps.sql, input.orderRef);
  } catch (err) {
    deps.log?.warn({ err }, "eta_access_order_lookup_failed");
    return FORBIDDEN;
  }
  if (coreIds.length === 0) return FORBIDDEN;

  const access = await ticketOrderAccess(
    { auth, internal: false, orderIds: coreIds, riderIdText: "" },
    {
      sql: deps.sql,
      offeredOrderRefs: deps.offeredOrderRefs,
      log: deps.log,
      switches: ETA_ROLE_RULES_ON,
      logPrefix: "eta_access",
    },
  );
  return coreIds.every((id) => access.orderIds.includes(id)) ? { allowed: true, caller: "signed_in" } : FORBIDDEN;
}
