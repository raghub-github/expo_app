import type { Sql } from "postgres";
import { orderBelongsToStore } from "./merchant-kot-print-audit.js";

/**
 * "Auto Print KOT" (merchant_store_settings.kot_auto_print) for the Merchant App.
 *
 * Before a device prints an accepted order's kitchen ticket by itself it asks the server
 * for the print. Exactly one caller per order gets it: the order's pickup-token print
 * counter moves 0 → 1 in one conditional UPDATE, so another phone, a Partner Site tab or
 * an earlier manual print makes every other claim fail.
 *
 * Same rules as partnersite/src/lib/kot-print/auto-print-claim.ts (Partner Site). Keep
 * them in step:
 * - the store's setting must be on;
 * - not while the server KOT engine serves the store (it prints those orders itself);
 * - only ACCEPTED / PREPARING orders, never cancelled, within 30 minutes of acceptance.
 */

export const KOT_AUTO_PRINT_WINDOW_MS = 30 * 60_000;
/** gm_kot_enqueue_auto_job() treats a sweep older than this as "engine off" (0678). */
export const KOT_ENGINE_HEARTBEAT_MS = 10 * 60_000;

const KITCHEN_STATUSES = new Set(["ACCEPTED", "PREPARING"]);

export type KotEngineState = {
  last_sweep_at?: string | Date | null;
  store_ids?: Array<number | string> | null;
} | null;

export type AutoPrintOrderFacts = {
  order_status?: string | null;
  cancelled_at?: string | Date | null;
  accepted_at?: string | Date | null;
  created_at?: string | Date | null;
};

export type AutoPrintRefusal =
  | "auto_print_off"
  | "engine_active"
  | "order_not_found"
  | "order_not_in_kitchen"
  | "order_too_old"
  | "already_printed"
  | "no_token";

export type AutoPrintClaim =
  | { claimed: true; kotNumber: string | null }
  | { claimed: false; reason: AutoPrintRefusal };

function toMs(v: string | Date | null | undefined): number | null {
  if (v == null) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

/** Same test as gm_kot_enqueue_auto_job(): a fresh sweep that serves this store. */
export function kotEngineServesStore(state: KotEngineState, storeId: number, nowMs: number): boolean {
  if (!state) return false;
  const sweep = toMs(state.last_sweep_at ?? null);
  if (sweep == null || sweep <= nowMs - KOT_ENGINE_HEARTBEAT_MS) return false;
  if (state.store_ids == null) return true; // NULL = every store
  return state.store_ids.some((id) => Number(id) === storeId);
}

export function autoPrintOrderRefusal(order: AutoPrintOrderFacts | null | undefined, nowMs: number): AutoPrintRefusal | null {
  if (!order) return "order_not_in_kitchen";
  const status = String(order.order_status ?? "").trim().toUpperCase();
  if (!KITCHEN_STATUSES.has(status) || order.cancelled_at) return "order_not_in_kitchen";
  const since = toMs(order.accepted_at ?? null) ?? toMs(order.created_at ?? null);
  if (since == null || nowMs - since > KOT_AUTO_PRINT_WINDOW_MS) return "order_too_old";
  return null;
}

/**
 * The atomic part: claim the first print of `orderCoreId` for `storeId` and record it in
 * order_kot_print_events, in one transaction. Nothing is written for another store's order.
 */
export async function claimKotPrintToken(
  sql: Sql,
  input: { storeId: number; orderCoreId: number; printedBy: string; printChannel: string }
): Promise<AutoPrintClaim> {
  const { storeId, orderCoreId } = input;
  if (!(await orderBelongsToStore(sql, storeId, orderCoreId))) {
    return { claimed: false, reason: "order_not_found" };
  }
  const won = await sql.begin(async (tx) => {
    const rows = await tx<{ id: number; kot_number: string | null; kot_version: number | null }[]>`
      UPDATE order_pickup_tokens
      SET kot_print_count = 1,
          last_kot_printed_at = now(),
          updated_at = now()
      WHERE order_id = ${orderCoreId}
        AND kot_print_count = 0
      RETURNING id, kot_number, kot_version
    `;
    const tok = rows[0];
    if (!tok) return null;
    await tx`
      INSERT INTO order_kot_print_events (
        order_id, store_id, token_id, kot_number, printed_by, print_channel, kot_version
      )
      VALUES (
        ${orderCoreId}, ${storeId}, ${tok.id}, ${tok.kot_number ?? null},
        ${input.printedBy.slice(0, 64)}, ${input.printChannel.slice(0, 64)},
        ${Number(tok.kot_version ?? 1) || 1}
      )
    `;
    return tok;
  });
  if (won) return { claimed: true, kotNumber: won.kot_number ?? null };
  const existing = await sql`SELECT 1 FROM order_pickup_tokens WHERE order_id = ${orderCoreId} LIMIT 1`;
  return { claimed: false, reason: existing.length > 0 ? "already_printed" : "no_token" };
}

async function readEngineState(sql: Sql): Promise<KotEngineState> {
  try {
    const rows = await sql<{ last_sweep_at: Date | string | null; store_ids: Array<number | string> | null }[]>`
      SELECT last_sweep_at, store_ids FROM kot_print_engine_state LIMIT 1
    `;
    return rows[0] ?? null;
  } catch (err) {
    // No engine table = no engine. Any other error fails the claim (no print) instead of
    // risking a second copy next to the engine's.
    if ((err as { code?: string })?.code === "42P01") return null;
    throw err;
  }
}

/** Full check for the Merchant App route. The caller has verified store access. */
export async function claimMerchantKotAutoPrint(
  sql: Sql,
  input: {
    storeId: number;
    orderCoreId: number;
    printedBy?: string;
    nowMs?: number;
    /** Mints a missing pickup token (ensureMerchantKotPrintFields); injected for tests. */
    ensureToken?: (storeId: number, orderCoreId: number) => Promise<unknown>;
  }
): Promise<AutoPrintClaim> {
  const { storeId, orderCoreId } = input;
  const nowMs = input.nowMs ?? Date.now();

  const settings = await sql<{ kot_auto_print: boolean | null }[]>`
    SELECT kot_auto_print FROM merchant_store_settings WHERE store_id = ${storeId} LIMIT 1
  `;
  if (settings[0]?.kot_auto_print !== true) return { claimed: false, reason: "auto_print_off" };

  if (kotEngineServesStore(await readEngineState(sql), storeId, nowMs)) {
    return { claimed: false, reason: "engine_active" };
  }

  const food = await sql<AutoPrintOrderFacts[]>`
    SELECT order_status, cancelled_at, accepted_at, created_at
    FROM orders_food
    WHERE order_id = ${orderCoreId} AND merchant_store_id = ${storeId}
    ORDER BY id DESC
    LIMIT 1
  `;
  if (food.length === 0) return { claimed: false, reason: "order_not_found" };
  const refusal = autoPrintOrderRefusal(food[0], nowMs);
  if (refusal) return { claimed: false, reason: refusal };

  const claimInput = {
    storeId,
    orderCoreId,
    printedBy: input.printedBy ?? "merchant_app_auto",
    printChannel: "auto_app",
  };
  const first = await claimKotPrintToken(sql, claimInput);
  if (first.claimed || first.reason !== "no_token" || !input.ensureToken) return first;
  await input.ensureToken(storeId, orderCoreId);
  return claimKotPrintToken(sql, claimInput);
}
