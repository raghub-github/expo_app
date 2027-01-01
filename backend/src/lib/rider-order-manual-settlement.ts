/**
 * How an order that an admin paid by hand is shown to the rider.
 *
 * When the engine did not post an order's earning and an approved wallet credit names the
 * order, the rider was paid by that credit. Without this, the rider app showed ₹0 for the
 * order while the wallet showed the credit. The rules match the dashboard's settlement
 * status (dashboard/src/lib/riders/rider-order-settlement-status.ts): expected is the
 * recorded payout, else the pay-rule amount the backend reported for the order; only
 * credits linked to this order count, net of any reversal (ref reverse_credit_req_<id>).
 *
 * The agent's reason is an internal note and is not sent to the rider.
 */
import type { Sql } from "postgres";
import { getSql } from "../db/client.js";
import { resolveAcceptedPayoutSnapshot } from "./rider-settlement-breakdown.js";

export type RiderOrderManualCreditDto = { ref: string; amount: number; creditedAt: string | null };

export type RiderOrderManualSettlementDto = {
  status: "manual_settled" | "partially_credited" | "manual_credit";
  /** What the order's earning should have been; null when it is not known. */
  expectedAmount: number | null;
  manualAmount: number;
  remainingAmount: number | null;
  /** Paid above the expected earning. */
  excessAmount: number;
  manualCredits: RiderOrderManualCreditDto[];
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function positive(n: unknown): number | null {
  const v = Number(n);
  return n != null && Number.isFinite(v) && v > 0 ? round2(v) : null;
}

export function buildRiderOrderManualSettlement(input: {
  recordedExpected: number | null;
  ruleExpected: number | null;
  credits: RiderOrderManualCreditDto[];
}): RiderOrderManualSettlementDto | null {
  const credits = input.credits.filter((c) => c.amount > 0);
  const manualAmount = round2(credits.reduce((sum, c) => sum + c.amount, 0));
  if (manualAmount <= 0) return null;
  const expected = positive(input.recordedExpected) ?? positive(input.ruleExpected);
  const remaining = expected == null ? null : round2(Math.max(0, expected - manualAmount));
  return {
    status: expected == null ? "manual_credit" : remaining! > 0.005 ? "partially_credited" : "manual_settled",
    expectedAmount: expected,
    manualAmount,
    remainingAmount: remaining,
    excessAmount: expected == null ? 0 : round2(Math.max(0, manualAmount - expected)),
    manualCredits: credits,
  };
}

/** Manual settlements for delivered orders, keyed by orders_core.id. Most orders have none. */
export async function loadRiderOrderManualSettlements(
  riderId: number,
  coreIds: number[],
  sql: Sql = getSql(),
): Promise<Map<number, RiderOrderManualSettlementDto>> {
  const out = new Map<number, RiderOrderManualSettlementDto>();
  const ids = coreIds.filter((id) => Number.isFinite(id) && id > 0);
  if (ids.length === 0) return out;
  const credits = await sql<
    Array<{ id: number; order_id: string | number; amount: string; reviewed_at: Date | string | null; reversed: string | null }>
  >`
    SELECT w.id, w.order_id, w.amount::text AS amount, w.reviewed_at,
      (SELECT SUM(ABS(l.amount))::text FROM wallet_ledger l
        WHERE l.rider_id = w.rider_id AND l.ref = 'reverse_credit_req_' || w.id) AS reversed
    FROM wallet_credit_requests w
    WHERE w.rider_id = ${riderId}
      AND w.status = 'approved'
      AND w.order_id = ANY(${ids}::bigint[])
    ORDER BY w.reviewed_at NULLS LAST, w.id
  `;
  if (credits.length === 0) return out;

  const byOrder = new Map<number, RiderOrderManualCreditDto[]>();
  for (const c of credits) {
    const coreId = Number(c.order_id);
    const net = round2(Number(c.amount) - Number(c.reversed ?? 0));
    const list = byOrder.get(coreId) ?? [];
    list.push({
      ref: `credit_req_${c.id}`,
      amount: Math.max(0, net),
      creditedAt: c.reviewed_at ? new Date(c.reviewed_at).toISOString() : null,
    });
    byOrder.set(coreId, list);
  }

  const orders = await sql<
    Array<{
      id: string | number;
      order_type: string | null;
      rider_earning: string | null;
      billing_snapshot: unknown;
      computed_earning: string | null;
    }>
  >`
    SELECT c.id, c.order_type::text AS order_type, c.rider_earning::text AS rider_earning, c.billing_snapshot,
      (SELECT e.payload->>'computedEarning' FROM payment_events e
        WHERE e.source = 'rider_earning'
          AND e.payload->>'orderCoreId' = c.id::text
          AND e.payload->>'riderId' = ${String(riderId)}
          AND e.payload->>'computedEarning' IS NOT NULL
        ORDER BY e.created_at DESC LIMIT 1) AS computed_earning
    FROM orders_core c
    WHERE c.id = ANY(${[...byOrder.keys()]}::bigint[])
      AND c.status = 'delivered'
  `;
  // Rides and parcels keep the accepted payout on their own row; food keeps it in the
  // billing snapshot. Only the tables these orders use are read.
  const idsOfType = (type: string) =>
    orders.filter((o) => o.order_type?.trim().toLowerCase() === type).map((o) => Number(o.id));
  const rideIds = idsOfType("person_ride");
  const parcelIds = idsOfType("parcel");
  type SnapshotRow = { order_id: string | number; accept_payout_snapshot: unknown };
  const snapshotRows: SnapshotRow[] = [
    ...(rideIds.length
      ? await sql<SnapshotRow[]>`
          SELECT order_id, accept_payout_snapshot FROM orders_ride WHERE order_id = ANY(${rideIds}::bigint[])`
      : []),
    ...(parcelIds.length
      ? await sql<SnapshotRow[]>`
          SELECT order_id, accept_payout_snapshot FROM orders_parcel WHERE order_id = ANY(${parcelIds}::bigint[])`
      : []),
  ];
  const acceptedByOrder = new Map(snapshotRows.map((r) => [Number(r.order_id), r.accept_payout_snapshot]));

  for (const o of orders) {
    const coreId = Number(o.id);
    const snap = resolveAcceptedPayoutSnapshot({
      billingSnapshot: o.billing_snapshot,
      acceptPayoutSnapshot: acceptedByOrder.get(coreId) ?? null,
    });
    const dto = buildRiderOrderManualSettlement({
      recordedExpected: positive(snap?.totalEarning) ?? positive(o.rider_earning),
      ruleExpected: positive(o.computed_earning),
      credits: byOrder.get(coreId) ?? [],
    });
    if (dto) out.set(coreId, dto);
  }
  return out;
}

/**
 * The rider's total for a hand-paid order is what the credits paid, so installed apps
 * agree with the wallet. An automatically paid order is left as it is.
 */
export function applyRiderOrderManualSettlement<
  T extends { totalEarning?: number; estimatedEarning: number; baseEarning?: number },
>(
  summary: T,
  manual: RiderOrderManualSettlementDto | null | undefined,
  automaticTotal: number | null | undefined,
): T & { manualSettlement?: RiderOrderManualSettlementDto } {
  if (!manual || (automaticTotal != null && automaticTotal > 0)) return summary;
  return {
    ...summary,
    baseEarning: manual.manualAmount,
    totalEarning: manual.manualAmount,
    estimatedEarning: manual.manualAmount,
    manualSettlement: manual,
  };
}
