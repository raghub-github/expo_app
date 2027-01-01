/**
 * Posts a delivered order's rider earning lines (delivery, tip, dynamic
 * incentive) exactly once, in one transaction.
 *
 * Why this exists: the delivery credit used to check each reference and then
 * insert it as separate statements. Two callers at once (the delivery flow, a
 * retried request, the reconciler, an admin status change) could both pass the
 * check, and a failure half way left some lines posted and others not.
 *
 * Guarantees:
 *   - All lines for an order post together or not at all (one transaction; the
 *     ledger trigger moves the wallet inside it).
 *   - Callers for the same order are serialised by a transaction-scoped
 *     advisory lock, and every reference is re-checked under it. The partial
 *     unique index on wallet_ledger (rider_id, ref) for rider_earn:(delivery|tip)
 *     is the database backstop.
 *   - An order that an admin has already paid by hand (a pending or approved
 *     wallet credit request linked to the order) is not posted automatically,
 *     because that would pay the rider twice. The caller reports it for review.
 *
 * The ledger is the record: wallet_ledger rows are what make an order
 * "credited", never a flag in memory.
 */
import type { Sql, TransactionSql } from "postgres";
import { ledgerRowBelongsToOrder } from "./rider-ledger-order-match.js";

export type RiderOrderEarningComponent = "delivery" | "tip" | "dynamic_incentive";

export type RiderOrderEarningLine = {
  component: RiderOrderEarningComponent;
  ref: string;
  amount: number;
  description: string;
  metadata: Record<string, unknown>;
};

export type OrderLinkedManualCredits = {
  /** Requests still waiting for approval (approving one later would pay again). */
  pendingCount: number;
  approvedCount: number;
  /** Sum of approved requests (already in the wallet). */
  approvedTotal: number;
  /** Sum of pending requests (not yet in the wallet). */
  pendingTotal: number;
  ledgerRefs: string[];
};

export type PostRiderOrderEarningResult =
  | {
      status: "posted";
      /** Lines inserted by this call. */
      postedRefs: string[];
      /** Lines that were already in the ledger (idempotent repeat). */
      existingRefs: string[];
    }
  | { status: "manual_credit_exists"; manual: OrderLinkedManualCredits }
  /** A reference is taken by another order (reused internal number). Nothing was posted. */
  | { status: "ref_conflict"; ref: string; otherOrderIdText: string | null };

type Queryable = Sql | TransactionSql;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Advisory-lock key for one order's earning posting. */
export function riderOrderEarningLockKey(orderCoreId: number): string {
  return `rider_order_earning:${orderCoreId}`;
}

export function hasOrderLinkedManualCredit(m: OrderLinkedManualCredits): boolean {
  return m.pendingCount > 0 || m.approvedCount > 0;
}

/** Pending or approved wallet credit requests that name this order for this rider. */
export async function readOrderLinkedManualCredits(
  sql: Queryable,
  riderId: number,
  orderCoreId: number,
): Promise<OrderLinkedManualCredits> {
  const rows = await sql<Array<{ status: string; amount: string | number; approved_ledger_ref: string | null }>>`
    SELECT status, amount, approved_ledger_ref
    FROM wallet_credit_requests
    WHERE rider_id = ${riderId}
      AND order_id = ${orderCoreId}
      AND status IN ('pending', 'approved')
  `;
  const out: OrderLinkedManualCredits = {
    pendingCount: 0,
    approvedCount: 0,
    approvedTotal: 0,
    pendingTotal: 0,
    ledgerRefs: [],
  };
  for (const r of rows) {
    const amount = Number(r.amount);
    if (r.status === "approved") {
      out.approvedCount += 1;
      out.approvedTotal = round2(out.approvedTotal + (Number.isFinite(amount) ? amount : 0));
      if (r.approved_ledger_ref) out.ledgerRefs.push(r.approved_ledger_ref);
    } else {
      out.pendingCount += 1;
      out.pendingTotal = round2(out.pendingTotal + (Number.isFinite(amount) ? amount : 0));
    }
  }
  return out;
}

/**
 * Post the given lines for one delivered order. Lines with a non-positive amount
 * are ignored. Throws on database errors (nothing is posted in that case).
 */
export async function postRiderOrderEarningLines(
  sql: Sql,
  args: {
    riderId: number;
    orderCoreId: number;
    serviceType: "food" | "parcel" | "person_ride";
    lines: RiderOrderEarningLine[];
    /** Ref whose presence means the order's earning was already posted automatically. */
    deliveryRef: string;
    /** orders_core.order_id: a row that names another order is not this order's. */
    orderIdText?: string | null;
  },
): Promise<PostRiderOrderEarningResult> {
  const lines = args.lines
    .map((l) => ({ ...l, amount: round2(Number(l.amount)) }))
    .filter((l) => Number.isFinite(l.amount) && l.amount > 0);
  const refs = [...new Set(lines.map((l) => l.ref))];

  return sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', '8000', true)`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${riderOrderEarningLockKey(args.orderCoreId)}, 0))`;

    const checkRefs = [...new Set([...refs, args.deliveryRef])];
    const existingRows = await tx<Array<{ ref: string; order_id_text: string | null }>>`
      SELECT ref, metadata->>'orderIdText' AS order_id_text FROM wallet_ledger
      WHERE rider_id = ${args.riderId}
        AND ref IN ${tx(checkRefs)}
    `;
    // The unique index on the reference stops a second row, so an older order's row
    // blocks this one. Report it instead of calling this order "already posted".
    const taken = existingRows.find((r) => !ledgerRowBelongsToOrder(r.order_id_text, args.orderIdText));
    if (taken) {
      return { status: "ref_conflict", ref: taken.ref, otherOrderIdText: taken.order_id_text } as const;
    }
    const existing = new Set(existingRows.map((r) => r.ref));

    // Nothing posted automatically yet: an order-linked manual credit means an
    // admin already paid (or is about to pay) this order by hand.
    if (!existing.has(args.deliveryRef)) {
      const manual = await readOrderLinkedManualCredits(tx, args.riderId, args.orderCoreId);
      if (hasOrderLinkedManualCredit(manual)) {
        return { status: "manual_credit_exists", manual } as const;
      }
    }

    const toPost = lines.filter((l) => !existing.has(l.ref));
    if (toPost.length === 0) {
      return { status: "posted", postedRefs: [], existingRefs: refs.filter((r) => existing.has(r)) } as const;
    }

    await tx`
      INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at)
      VALUES (${args.riderId}, 0, NOW())
      ON CONFLICT (rider_id) DO NOTHING
    `;
    const [wallet] = await tx<Array<{ bal: string | number | null }>>`
      SELECT COALESCE(total_balance, 0) AS bal
      FROM rider_wallet
      WHERE rider_id = ${args.riderId}
      FOR UPDATE
    `;
    let balance = round2(Number(wallet?.bal ?? 0));

    for (const line of toPost) {
      // The trigger applies the credit; `balance` records the value after it.
      balance = round2(balance + line.amount);
      await tx`
        INSERT INTO wallet_ledger (
          rider_id, entry_type, amount, balance, service_type,
          ref, ref_type, description, metadata, performed_by_type
        ) VALUES (
          ${args.riderId}, 'earning', ${line.amount.toFixed(2)}, ${balance.toFixed(2)}, ${args.serviceType},
          ${line.ref}, 'order', ${line.description},
          ${JSON.stringify({ ...line.metadata, component: line.component })}::text::jsonb, 'system'
        )
      `;
    }

    return {
      status: "posted",
      postedRefs: toPost.map((l) => l.ref),
      existingRefs: refs.filter((r) => existing.has(r)),
    } as const;
  });
}
