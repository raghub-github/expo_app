/**
 * Rider earning RECONCILER (safety net) for delivered FOOD orders.
 *
 * The delivery flow credits the rider without awaiting it (the OTP response
 * must not wait on money work). If that call was lost — deploy restart, pool
 * stall, a thrown error — nothing retried it, and food had no reconciler at all
 * (parcel has its own: postpaid-settlement-reconciler.ts).
 *
 * "Not credited" is derived from the ledger, never from a flag: a delivered
 * food order with a rider and no automatic earning line (rider_earn:delivery /
 * tip / dyn) is retried through creditRiderOrderEarningOnDelivered, which posts
 * once (transaction + per-order lock + unique index) or records why it did not
 * (payment_events, source 'rider_earning').
 *
 * Outcomes that retrying cannot change — no pay rule, an order already paid by
 * hand, an ineligible rider — are left alone for QUIET_HOURS after being
 * recorded, then looked at again (so a pay-rule fix is picked up on its own).
 * The reconciler never credits an order that has a manual credit linked to it.
 */
import type { Sql } from "postgres";
import { withLock } from "@gatimitra/redis";
import { getSql } from "../db/client.js";
import { recordReconcilerFailure, withRunDeadline } from "./reconciler-guard.js";
import {
  RIDER_EARNING_EVENT_SOURCE,
  RIDER_EARNING_QUIET_EVENTS,
} from "./rider-earning-exceptions.js";

const LOCK_KEY = "tick:rider-earning-reconciler";
const LOCK_TTL_MS = 110_000;
const INTERVAL_MS = 120_000;
const RUN_DEADLINE_MS = 100_000;
const FIRST_PASS_DELAY_MS = 45_000;

export const RIDER_EARNING_RECONCILER_DEFAULTS = {
  /** Give the inline credit time to finish before treating it as missed. */
  minAgeMinutes: 3,
  /** Look back this far for missed credits. */
  lookbackDays: 30,
  /** Wait this long before re-checking an order with a recorded non-retryable outcome. */
  quietHours: 6,
  limit: 25,
} as const;

export type UncreditedDeliveredOrder = {
  orderCoreId: number;
  riderId: number;
  orderIdText: string | null;
  formattedOrderId: string | null;
};

/**
 * Delivered food orders (rider assigned, not self-pickup) with no automatic
 * earning line in the ledger, oldest first, skipping orders that recorded a
 * non-retryable outcome within the quiet window.
 */
export async function findUncreditedDeliveredFoodOrders(
  sql: Sql,
  opts: Partial<typeof RIDER_EARNING_RECONCILER_DEFAULTS> = {}
): Promise<UncreditedDeliveredOrder[]> {
  const o = { ...RIDER_EARNING_RECONCILER_DEFAULTS, ...opts };
  const rows = await sql<
    Array<{ id: string | number; rider_id: number; order_id: string | null; formatted_order_id: string | null }>
  >`
    SELECT c.id, c.rider_id, c.order_id, c.formatted_order_id
    FROM orders_core c
    WHERE c.order_type = 'food'
      AND c.status = 'delivered'
      AND c.rider_id IS NOT NULL
      AND COALESCE(c.delivery_type, 'delivery') <> 'self_pickup'
      AND COALESCE(c.actual_delivery_time, c.updated_at) < now() - make_interval(mins => ${o.minAgeMinutes})
      AND COALESCE(c.actual_delivery_time, c.updated_at) > now() - make_interval(days => ${o.lookbackDays})
      AND NOT EXISTS (
        SELECT 1 FROM wallet_ledger l
        WHERE l.rider_id = c.rider_id
          AND l.ref IN ('rider_earn:delivery:' || c.id, 'rider_earn:tip:' || c.id, 'rider_earn:dyn:' || c.id)
          -- A row of an older order that used the same internal number is not this order's.
          AND (l.metadata->>'orderIdText' IS NULL
               OR l.metadata->>'orderIdText' = COALESCE(NULLIF(btrim(c.order_id), ''), l.metadata->>'orderIdText'))
      )
      AND NOT EXISTS (
        SELECT 1 FROM payment_events e
        WHERE e.source = ${RIDER_EARNING_EVENT_SOURCE}
          AND e.event_type = ANY(${RIDER_EARNING_QUIET_EVENTS as unknown as string[]}::text[])
          AND (e.payload->>'orderCoreId') = c.id::text
          AND e.created_at > now() - make_interval(hours => ${o.quietHours})
      )
    ORDER BY COALESCE(c.actual_delivery_time, c.updated_at)
    LIMIT ${o.limit}
  `;
  return rows.map((r) => ({
    orderCoreId: Number(r.id),
    riderId: Number(r.rider_id),
    orderIdText: r.order_id,
    formattedOrderId: r.formatted_order_id,
  }));
}

export type CreditFn = (input: {
  ordersCoreId: number;
  riderId: number;
  orderType: "food";
  orderIdText?: string | null;
  formattedOrderId?: string | null;
}) => Promise<{ credited: boolean; error?: string }>;

async function defaultCredit(input: Parameters<CreditFn>[0]) {
  const { creditRiderOrderEarningOnDelivered } = await import("./credit-rider-order-on-delivered.js");
  return creditRiderOrderEarningOnDelivered(input);
}

export async function reconcileUncreditedFoodEarningsOnce(
  opts: { sql?: Sql; credit?: CreditFn } & Partial<typeof RIDER_EARNING_RECONCILER_DEFAULTS> = {}
): Promise<{ checked: number; credited: number; notCredited: Record<string, number> }> {
  const sql = opts.sql ?? getSql();
  const credit = opts.credit ?? defaultCredit;
  const candidates = await findUncreditedDeliveredFoodOrders(sql, opts);
  const notCredited: Record<string, number> = {};
  let credited = 0;
  for (const c of candidates) {
    // The credit function records its own outcome (posted, or a rider_earning
    // event saying why not) and never throws.
    const res = await credit({
      ordersCoreId: c.orderCoreId,
      riderId: c.riderId,
      orderType: "food",
      orderIdText: c.orderIdText,
      formattedOrderId: c.formattedOrderId,
    });
    if (res.credited) credited += 1;
    else {
      const key = res.error ?? "unknown";
      notCredited[key] = (notCredited[key] ?? 0) + 1;
    }
  }
  return { checked: candidates.length, credited, notCredited };
}

let timer: NodeJS.Timeout | null = null;
let running = false;

/**
 * Hourly proof of life. A pass that finds nothing logs nothing, so without this a
 * stopped reconciler and an idle one look the same in the logs.
 */
const HEARTBEAT_EVERY_MS = 60 * 60 * 1000;
const heartbeat = { runs: 0, checked: 0, credited: 0, lastLogAt: Date.now() };

function noteRun(checked: number, credited: number): void {
  heartbeat.runs += 1;
  heartbeat.checked += checked;
  heartbeat.credited += credited;
  const now = Date.now();
  if (now - heartbeat.lastLogAt < HEARTBEAT_EVERY_MS) return;
  console.info(
    `[rider-earning-reconciler] heartbeat: ${heartbeat.runs} runs, ${heartbeat.checked} checked, ${heartbeat.credited} credited in the last ${Math.round((now - heartbeat.lastLogAt) / 60000)} min`
  );
  heartbeat.runs = 0;
  heartbeat.checked = 0;
  heartbeat.credited = 0;
  heartbeat.lastLogAt = now;
}

async function pollOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await withRunDeadline("rider-earning-reconciler", RUN_DEADLINE_MS, () =>
      withLock(
        LOCK_KEY,
        LOCK_TTL_MS,
        async () => {
          const r = await reconcileUncreditedFoodEarningsOnce();
          noteRun(r.checked, r.credited);
          if (r.checked > 0) {
            console.info(
              `[rider-earning-reconciler] checked ${r.checked}, credited ${r.credited}, not credited ${JSON.stringify(r.notCredited)}`
            );
          }
        },
        { fallback: "skip" }
      )
    );
  } catch (err) {
    await recordReconcilerFailure({
      eventType: "RIDER_EARNING_RECONCILER_RUN_FAILED",
      orderId: null,
      message: (err as Error)?.message ?? String(err),
    });
    throw err;
  } finally {
    running = false;
  }
}

export async function startRiderEarningReconciler(): Promise<void> {
  if (timer) return;
  const first = setTimeout(() => {
    void pollOnce().catch((e) =>
      console.warn("[rider-earning-reconciler] first pass error", (e as Error).message)
    );
  }, FIRST_PASS_DELAY_MS);
  if (first.unref) first.unref();
  timer = setInterval(() => {
    void pollOnce().catch((e) =>
      console.warn("[rider-earning-reconciler] poll error", (e as Error).message)
    );
  }, INTERVAL_MS);
  if (timer.unref) timer.unref();
}

export function stopRiderEarningReconciler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
