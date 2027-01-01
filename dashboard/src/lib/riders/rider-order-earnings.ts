/**
 * Resolve rider order fare/earning for dashboard when orders_core columns are empty.
 * Source of truth after delivery: wallet_ledger
 * (rider_earn:delivery:* / tip + ride|parcel_cash_settle:* COD debits + cancel pens).
 */

import { walletCreditRequests, walletLedger } from "@/lib/db/schema";
import type { getDb } from "@/lib/db/client";
import { and, eq, inArray, or, like, sql as dsql } from "drizzle-orm";
import { isRideRiderWalletCreditBlocked } from "@/lib/riders/ride-wallet-credit-pending";
import { resolveRiderPayoutTotalForDisplay } from "@/lib/riders/rider-payout-snapshot";
import {
  isLedgerCreditEntryType,
  resolveOrderWalletLedgerLabel,
} from "@/lib/riders/rider-ledger-display";
import { extractOrderCoreIdFromLedger } from "@/lib/riders/rider-ledger-resolve";
import { ledgerRowBelongsToOrder } from "@/lib/riders/ledger-order-match";
import { isOrderDeliveredForRiderWalletCredit } from "@/lib/riders/rider-wallet-credit-display";
import {
  extractGatiCashAppliedFromBilling,
  resolveCustomerCtcPaidAmount,
} from "@/lib/orders/customer-ctc";
import {
  resolveRiderOrderSettlement,
  type RiderEarningFailureEvent,
  type RiderOrderManualCreditItem,
  type RiderOrderSettlement,
} from "@/lib/riders/rider-order-settlement-status";

type Db = ReturnType<typeof getDb>;

export type EnrichableRiderOrder = {
  id: number;
  /** orders_core.order_id ("GM…"), never reused; tells apart rows of a reused core id. */
  orderId?: string | null;
  /** The rider the order ended up with (orders_core.rider_id). */
  riderId?: number | null;
  orderType?: string;
  status?: string;
  fareAmount?: string | number | null;
  riderEarning?: string | number | null;
  grandTotal?: string | number | null;
  itemTotal?: string | number | null;
  foodItemsTotalValue?: string | number | null;
  tipAmount?: string | number | null;
  billingSnapshot?: unknown;
  acceptPayoutSnapshot?: unknown;
  assignmentRiderEarning?: string | number | null;
  assignmentTipAmount?: string | number | null;
  paymentStatus?: string | null;
  adminRiderPaymentClearedAt?: Date | string | null;
  walletCredited?: boolean;
  /** True when net wallet_ledger impact for this order is a debit (e.g. cancel penalty). */
  walletDebited?: boolean;
  /** True when at least one wallet_ledger row is linked to this order. */
  hasLedgerEntry?: boolean;
  earningCreditPending?: boolean;
  /** Rider-app-aligned ledger title (e.g. Cash Parcel · Platform Share). */
  walletLedgerTitle?: string | null;
  /** Short reason for agents (why credit/debit happened). */
  walletLedgerReason?: string | null;
  actualDeliveryTime?: Date | string | null;
  updatedAt?: Date | string | null;
  /** Per-order earning settlement (status, credited, remaining, refs, failure reason). */
  earningSettlement?: RiderOrderSettlement;
  [key: string]: unknown;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseBillingAmount(snapshot: unknown, keys: string[]): number {
  if (snapshot == null || typeof snapshot !== "object") return 0;
  const obj = snapshot as Record<string, unknown>;
  for (const key of keys) {
    const n = Number(obj[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  // Nested gst_totals / totals (food billing pipeline).
  for (const nestKey of ["gst_totals", "gstTotals", "totals", "bill", "summary"]) {
    const nest = obj[nestKey];
    if (nest == null || typeof nest !== "object") continue;
    const nested = nest as Record<string, unknown>;
    for (const key of keys) {
      const n = Number(nested[key]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

type RiderEarningFieldsInput = {
  riderEarning?: string | number | null;
  fareAmount?: string | number | null;
  grandTotal?: string | number | null;
  tipAmount?: string | number | null;
  billingSnapshot?: unknown;
  acceptPayoutSnapshot?: unknown;
  assignmentRiderEarning?: string | number | null;
  assignmentTipAmount?: string | number | null;
};

/**
 * Where an order's expected rider earning came from.
 * "recorded" = the payout engine's own record (accept snapshot, assignment or
 * orders_core.rider_earning). "customer_fee_estimate" / "fare_estimate" = the
 * customer's delivery fee or fare, which is NOT rider pay (rider pay is the
 * leg-slab engine) and must not be shown as the rider's earning.
 */
export type RiderEarningSource = "recorded" | "customer_fee_estimate" | "fare_estimate" | "none";

export function resolveRiderEarningWithSource(
  input: RiderEarningFieldsInput
): { amount: number; source: RiderEarningSource } {
  const snapTotal = resolveRiderPayoutTotalForDisplay({
    billingSnapshot: input.billingSnapshot,
    acceptPayoutSnapshot: input.acceptPayoutSnapshot,
  });
  if (snapTotal != null && snapTotal > 0) return { amount: snapTotal, source: "recorded" };

  const assignmentBase = Number(input.assignmentRiderEarning);
  const assignmentTip = Number(input.assignmentTipAmount);
  if (Number.isFinite(assignmentBase) && assignmentBase > 0) {
    const tip =
      Number.isFinite(assignmentTip) && assignmentTip > 0 ? assignmentTip : 0;
    return { amount: round2(assignmentBase + tip), source: "recorded" };
  }

  const direct = Number(input.riderEarning);
  if (Number.isFinite(direct) && direct > 0) return { amount: round2(direct), source: "recorded" };

  const deliveryFeeGross = parseBillingAmount(input.billingSnapshot, [
    "delivery_fee_gross",
    "deliveryFeeGross",
  ]);
  const deliveryFeeNet = parseBillingAmount(input.billingSnapshot, [
    "delivery_fee",
    "final_delivery_fee",
    "deliveryFee",
    "finalDeliveryFee",
  ]);
  // Prefer gross (rider base). Never treat rider-overwritten net as earnings fallback
  // when rider_payout_snapshot already exists (snapshot path above should have hit).
  const deliveryFee = deliveryFeeGross > 0 ? deliveryFeeGross : deliveryFeeNet;
  const tipFromColumn = Number(input.tipAmount);
  const tipFromBilling = parseBillingAmount(input.billingSnapshot, [
    "tip_amount",
    "tipAmount",
  ]);
  const tip =
    Number.isFinite(tipFromColumn) && tipFromColumn > 0
      ? tipFromColumn
      : tipFromBilling;

  if (deliveryFee > 0 || tip > 0) {
    return { amount: round2(deliveryFee + tip), source: "customer_fee_estimate" };
  }

  const fare = Number(input.fareAmount);
  if (Number.isFinite(fare) && fare > 0) {
    return { amount: round2(fare + (tip > 0 ? tip : 0)), source: "fare_estimate" };
  }

  return { amount: 0, source: "none" };
}

/** Legacy amount-only form (any source, estimates included). */
export function resolveRiderEarningFromOrderFields(input: RiderEarningFieldsInput): number {
  return resolveRiderEarningWithSource(input).amount;
}

/**
 * Rider Orders "ORDER VALUE" = customer CTC — same SSOT as order Payment details
 * (`order-payment-detail.ts` → `resolveCustomerCtcPaidAmount`).
 *
 * netPayable = orders_core.grand_total ?? billing.final_amount
 * gati      = billing / checkout_metadata only (never invent from item totals)
 * CTC        = cashin + GatiCash
 */
export function resolveOrderFareAmount(input: {
  fareAmount?: string | number | null;
  grandTotal?: string | number | null;
  itemTotal?: string | number | null;
  foodItemsTotalValue?: string | number | null;
  billingSnapshot?: unknown;
  checkoutMetadata?: unknown;
  /** Trusted GatiCash only (billing already applied). Ignored when it would double-count net. */
  gatiCashUsed?: string | number | null;
}): string | number | null {
  const snapshot =
    typeof input.billingSnapshot === "string"
      ? (() => {
          try {
            return JSON.parse(input.billingSnapshot) as unknown;
          } catch {
            return null;
          }
        })()
      : input.billingSnapshot;
  const billing =
    snapshot != null && typeof snapshot === "object"
      ? (snapshot as Record<string, unknown>)
      : null;
  const checkoutMeta =
    input.checkoutMetadata != null && typeof input.checkoutMetadata === "object"
      ? (input.checkoutMetadata as Record<string, unknown>)
      : null;

  // Same precedence as order-payment-detail: grand_total ?? billing.final_amount
  const netFromCore =
    input.grandTotal != null && Number.isFinite(Number(input.grandTotal))
      ? Number(input.grandTotal)
      : NaN;
  const netFromBilling = parseBillingAmount(billing, [
    "final_amount",
    "finalAmount",
  ]);
  const netPayable =
    Number.isFinite(netFromCore) && netFromCore > 0
      ? netFromCore
      : netFromBilling > 0
        ? netFromBilling
        : Number.isFinite(netFromCore) && netFromCore === 0
          ? 0
          : null;

  // Prefer billing Gati (matches Payment details when wallet icon is ₹0).
  // Do not prefer external/pending values that equal the full payable — that
  // double-counts CTC (e.g. 27.07 + 27.07 = 54.14).
  const gatiFromBilling = extractGatiCashAppliedFromBilling(billing, checkoutMeta);
  const gatiExplicit = Number(input.gatiCashUsed);
  let gati = gatiFromBilling;
  if (
    gati <= 0.005 &&
    Number.isFinite(gatiExplicit) &&
    gatiExplicit > 0.005
  ) {
    const net = netPayable ?? 0;
    // Only accept external gati when it looks like a wallet slice, not a copy of CTC.
    if (!(net > 0.005 && Math.abs(gatiExplicit - net) <= 0.05)) {
      gati = round2(gatiExplicit);
    }
  }

  const { ctc } = resolveCustomerCtcPaidAmount({
    netPayable,
    gatiCashUsed: gati > 0.005 ? gati : null,
    // Do not use item/food totals as capturedAmount — that diverges from Payment details.
    capturedAmount: null,
  });

  if (ctc > 0.005) return round2(ctc);

  // Person-ride / legacy: fare when core totals are empty.
  if (input.fareAmount != null && Number(input.fareAmount) > 0) {
    return round2(Number(input.fareAmount));
  }
  return null;
}

function ledgerRefPrefix(coreId: number) {
  return [
    `rider_earn:delivery:${coreId}`,
    `rider_earn:tip:${coreId}`,
    // Surge / waiting component the backend engine posts separately.
    `rider_earn:dyn:${coreId}`,
    // COD / cash platform-share (C > R) — must mark Credit/Debit as Debit.
    `ride_cash_settle:${coreId}`,
    `parcel_cash_settle:${coreId}`,
  ];
}

export async function enrichRiderOrdersWithEarnings<T extends EnrichableRiderOrder>(
  db: Db,
  riderId: number,
  orders: T[],
): Promise<T[]> {
  if (orders.length === 0) return orders;

  const orderIds = orders.map((o) => o.id).filter((id) => Number.isFinite(id));
  const earnRefs = orderIds.flatMap((id) => ledgerRefPrefix(id));
  const refMatchers = [] as Array<ReturnType<typeof inArray> | ReturnType<typeof like>>;
  if (earnRefs.length > 0) {
    refMatchers.push(inArray(walletLedger.ref, earnRefs));
  }
  for (const id of orderIds) {
    refMatchers.push(like(walletLedger.ref, `rider_cancel_pen:${id}:%`));
  }

  const ledgerEntries =
    refMatchers.length === 0
      ? []
      : await db
          .select({
            ref: walletLedger.ref,
            amount: walletLedger.amount,
            entryType: walletLedger.entryType,
            metadata: walletLedger.metadata,
            createdAt: walletLedger.createdAt,
          })
          .from(walletLedger)
          .where(
            and(
              eq(walletLedger.riderId, riderId),
              or(...refMatchers),
            ),
          );

  /** Signed net ledger impact per order (credits +, debits −). */
  const ledgerNetByCoreId = new Map<number, number>();
  const ledgerHitByCoreId = new Set<number>();
  const ledgerEntriesByCoreId = new Map<
    number,
    Array<{ entryType: string; ref: string | null }>
  >();
  const ledgerLatestAtByCoreId = new Map<number, string>();
  const orderTextByCoreId = new Map(orders.map((o) => [o.id, o.orderId ?? null] as const));
  for (const entry of ledgerEntries) {
    const meta =
      entry.metadata != null && typeof entry.metadata === "object"
        ? (entry.metadata as Record<string, unknown>)
        : null;
    const coreId = extractOrderCoreIdFromLedger(entry.ref, meta);
    if (coreId == null || !Number.isFinite(coreId)) continue;
    // A row of an older order that used the same core id is not this order's money.
    if (!ledgerRowBelongsToOrder(meta, orderTextByCoreId.get(coreId))) continue;
    const amount = Math.abs(Number(entry.amount));
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const entryType = String(entry.entryType ?? "");
    const signed = isLedgerCreditEntryType(entryType) ? amount : -amount;
    ledgerHitByCoreId.add(coreId);
    ledgerNetByCoreId.set(coreId, round2((ledgerNetByCoreId.get(coreId) ?? 0) + signed));
    const list = ledgerEntriesByCoreId.get(coreId) ?? [];
    list.push({ entryType, ref: entry.ref ?? null });
    ledgerEntriesByCoreId.set(coreId, list);
    const at = toIsoOrNull(entry.createdAt);
    const prev = ledgerLatestAtByCoreId.get(coreId);
    if (at && (!prev || at > prev)) ledgerLatestAtByCoreId.set(coreId, at);
  }

  const manualByCoreId = await loadOrderLinkedManualCredits(db, riderId, orderIds);
  const failureByCoreId = await loadLatestRiderEarningExceptions(db, riderId, orderIds);
  const now = new Date();

  return orders.map((order) => {
    const hasLedgerEntry = ledgerHitByCoreId.has(order.id);
    const ledgerNet = hasLedgerEntry ? (ledgerNetByCoreId.get(order.id) ?? 0) : null;
    const ledgerLabel = resolveOrderWalletLedgerLabel({
      orderType: order.orderType,
      ledgerNet,
      entries: ledgerEntriesByCoreId.get(order.id) ?? [],
    });
    const delivered = isOrderDeliveredForRiderWalletCredit(order);
    // Same gate as delivery credit engine: never surface Credit before delivered.
    const walletCredited = delivered && ledgerNet != null && ledgerNet > 0;
    const walletDebited = ledgerNet != null && ledgerNet < 0;
    const expected = resolveRiderEarningWithSource({
      riderEarning: order.riderEarning,
      fareAmount: order.fareAmount,
      grandTotal: order.grandTotal,
      tipAmount: order.tipAmount,
      billingSnapshot: order.billingSnapshot,
      acceptPayoutSnapshot: order.acceptPayoutSnapshot,
      assignmentRiderEarning: order.assignmentRiderEarning,
      assignmentTipAmount: order.assignmentTipAmount,
    });
    const expectedEarning = expected.amount;
    const recordedExpected = expected.source === "recorded" && expected.amount > 0 ? expected.amount : null;
    const ridePaymentBlocked =
      !hasLedgerEntry &&
      isRideRiderWalletCreditBlocked({
        orderType: order.orderType,
        status: order.status,
        paymentStatus: order.paymentStatus,
        adminRiderPaymentClearedAt: order.adminRiderPaymentClearedAt,
      });
    const statusKey = String(order.status ?? "").trim().toLowerCase();
    const isTerminalNoPayout =
      statusKey === "cancelled" || statusKey === "failed";
    /** Waiting on wallet credit (ride payment hold, delivered, or active with known payout). */
    const earningCreditPending =
      !walletCredited &&
      !walletDebited &&
      !isTerminalNoPayout &&
      (ridePaymentBlocked ||
        delivered ||
        expectedEarning > 0 ||
        (ledgerNet != null && ledgerNet > 0 && !delivered));

    const manual = manualByCoreId.get(order.id);
    // Listed here because this rider was once assigned, but another rider carried it: with
    // no money for this rider there is nothing missing either.
    const carriedByOther =
      order.riderId != null && Number(order.riderId) !== riderId && !hasLedgerEntry && !manual;
    const earningSettlement = resolveRiderOrderSettlement({
      delivered: delivered && !carriedByOther,
      terminalNoPayout: isTerminalNoPayout || carriedByOther,
      automaticNet: ledgerNet,
      automaticCreditedAt: ledgerLatestAtByCoreId.get(order.id) ?? null,
      automaticRefs: (ledgerEntriesByCoreId.get(order.id) ?? [])
        .map((e) => e.ref)
        .filter((r): r is string => typeof r === "string" && r.length > 0),
      manualApproved: manual?.approvedTotal ?? 0,
      manualApprovedAt: manual?.approvedAt ?? null,
      manualRefs: manual?.refs ?? [],
      manualPending: manual?.pendingTotal ?? 0,
      manualItems: manual?.items ?? [],
      expectedAmount: recordedExpected,
      deliveredAt: delivered
        ? toIsoOrNull(order.actualDeliveryTime) ?? toIsoOrNull(order.updatedAt)
        : null,
      now,
      ridePaymentBlocked,
      failureEvent: failureByCoreId.get(order.id) ?? null,
    });

    // Credited/debited ledger net when allowed; otherwise the payout the engine
    // recorded for the order (pending UI). The customer's delivery fee / fare is
    // never shown as the rider's earning. Order-linked manual credits are reported
    // separately (earningSettlement.manualAmount; the UI's "extra" badge), so they
    // are not folded in here — the riders page adds the two together.
    const displayEarning =
      walletCredited || walletDebited
        ? Math.abs(ledgerNet ?? 0)
        : recordedExpected != null
          ? recordedExpected
          : 0;

    return {
      ...order,
      riderEarning: displayEarning > 0 ? displayEarning : order.riderEarning,
      fareAmount: resolveOrderFareAmount({
        fareAmount: order.fareAmount,
        grandTotal: order.grandTotal,
        itemTotal: order.itemTotal,
        foodItemsTotalValue: order.foodItemsTotalValue,
        billingSnapshot: order.billingSnapshot,
        checkoutMetadata: order.checkoutMetadata,
      }),
      walletCredited,
      walletDebited,
      hasLedgerEntry,
      earningCreditPending,
      walletLedgerTitle: ledgerLabel?.title ?? null,
      walletLedgerReason: ledgerLabel?.reason ?? null,
      earningSettlement,
    };
  });
}

function toIsoOrNull(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

type OrderLinkedManual = {
  approvedTotal: number;
  pendingTotal: number;
  approvedAt: string | null;
  refs: string[];
  items: RiderOrderManualCreditItem[];
};

/**
 * Credit requests an agent linked to these orders (pending or approved).
 * A request without an order is a general adjustment and settles no order.
 */
async function loadOrderLinkedManualCredits(
  db: Db,
  riderId: number,
  orderIds: number[]
): Promise<Map<number, OrderLinkedManual>> {
  const out = new Map<number, OrderLinkedManual>();
  if (orderIds.length === 0) return out;
  const rows = await db
    .select({
      id: walletCreditRequests.id,
      orderId: walletCreditRequests.orderId,
      amount: walletCreditRequests.amount,
      status: walletCreditRequests.status,
      reason: walletCreditRequests.reason,
      requestedAt: walletCreditRequests.requestedAt,
      reviewedAt: walletCreditRequests.reviewedAt,
    })
    .from(walletCreditRequests)
    .where(
      and(
        eq(walletCreditRequests.riderId, riderId),
        inArray(walletCreditRequests.orderId, orderIds),
        inArray(walletCreditRequests.status, ["pending", "approved"])
      )
    );
  const reversedByRequestId = await loadManualCreditReversals(
    db,
    riderId,
    rows.filter((r) => r.status === "approved").map((r) => r.id)
  );
  for (const r of rows) {
    if (r.orderId == null) continue;
    const amount = Number(r.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const cur =
      out.get(r.orderId) ?? { approvedTotal: 0, pendingTotal: 0, approvedAt: null, refs: [], items: [] };
    const ref = `credit_req_${r.id}`;
    if (r.status === "approved") {
      const reversedAmount = Math.min(round2(amount), reversedByRequestId.get(r.id) ?? 0);
      cur.approvedTotal = round2(cur.approvedTotal + amount - reversedAmount);
      cur.refs.push(ref);
      const at = toIsoOrNull(r.reviewedAt);
      if (at && (!cur.approvedAt || at > cur.approvedAt)) cur.approvedAt = at;
      cur.items.push({
        ref,
        amount: round2(amount),
        status: "approved",
        reason: r.reason ?? null,
        at,
        ...(reversedAmount > 0 ? { reversedAmount } : {}),
      });
    } else {
      cur.pendingTotal = round2(cur.pendingTotal + amount);
      cur.items.push({
        ref,
        amount: round2(amount),
        status: "pending",
        reason: r.reason ?? null,
        at: toIsoOrNull(r.requestedAt),
      });
    }
    out.set(r.orderId, cur);
  }
  for (const v of out.values()) v.items.sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
  return out;
}

/**
 * Amount taken back from approved credit requests: a manual_deduct ledger row whose
 * reference is reverse_credit_req_<request id>. Without it a reversed credit would still
 * count as money the rider received for the order.
 */
async function loadManualCreditReversals(
  db: Db,
  riderId: number,
  requestIds: number[]
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (requestIds.length === 0) return out;
  const refs = requestIds.map((id) => `reverse_credit_req_${id}`);
  const rows = await db
    .select({ ref: walletLedger.ref, amount: walletLedger.amount })
    .from(walletLedger)
    .where(and(eq(walletLedger.riderId, riderId), inArray(walletLedger.ref, refs)));
  for (const r of rows) {
    const id = Number(String(r.ref ?? "").replace("reverse_credit_req_", ""));
    const amount = Math.abs(Number(r.amount));
    if (!Number.isFinite(id) || !Number.isFinite(amount)) continue;
    out.set(id, round2((out.get(id) ?? 0) + amount));
  }
  return out;
}

/**
 * Latest rider-earning exception the backend recorded per order (payment_events,
 * source 'rider_earning'). Fails open: a read problem only hides the reason.
 */
async function loadLatestRiderEarningExceptions(
  db: Db,
  riderId: number,
  orderIds: number[]
): Promise<Map<number, RiderEarningFailureEvent>> {
  const out = new Map<number, RiderEarningFailureEvent>();
  if (orderIds.length === 0) return out;
  try {
    const ids = orderIds.map((id) => String(id));
    const result = await db.execute(dsql`
      SELECT DISTINCT ON (payload->>'orderCoreId')
        payload->>'orderCoreId' AS order_core_id,
        payload->>'computedEarning' AS computed_earning,
        event_type,
        failure_message,
        created_at
      FROM payment_events
      WHERE source = 'rider_earning'
        AND payload->>'riderId' = ${String(riderId)}
        AND payload->>'orderCoreId' IN (${dsql.join(ids.map((id) => dsql`${id}`), dsql`, `)})
      ORDER BY payload->>'orderCoreId', created_at DESC
    `);
    const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as Array<
      Record<string, unknown>
    >;
    for (const r of rows) {
      const coreId = Number(r.order_core_id);
      if (!Number.isFinite(coreId)) continue;
      const computed = r.computed_earning != null ? Number(r.computed_earning) : NaN;
      out.set(coreId, {
        eventType: String(r.event_type ?? ""),
        message: r.failure_message != null ? String(r.failure_message) : null,
        at: toIsoOrNull(r.created_at),
        computedEarning: Number.isFinite(computed) ? computed : null,
      });
    }
  } catch (err) {
    console.warn("[rider-order-earnings] could not read earning exceptions", (err as Error)?.message ?? err);
  }
  return out;
}
