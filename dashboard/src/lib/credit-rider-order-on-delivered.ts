import { getSql } from "@/lib/db/client";
import { isRiderEligibleForDeliveryWalletCredit } from "@/lib/rider-delivery-wallet-eligibility";

export type RiderOrderWalletServiceType = "food" | "parcel" | "person_ride";

export type CreditRiderOrderEarningInput = {
  ordersCoreId: number;
  riderId: number;
  orderType: RiderOrderWalletServiceType;
  deliveryFee?: number;
  tipAmount?: number;
  formattedOrderId?: string | null;
  orderIdText?: string | null;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseBillingAmount(snapshot: unknown, keys: string[]): number {
  if (snapshot == null || typeof snapshot !== "object") return 0;
  const obj = snapshot as Record<string, unknown>;
  for (const key of keys) {
    const n = Number(obj[key]);
    if (Number.isFinite(n) && n > 0) return round2(n);
  }
  return 0;
}

function riderPayoutHint(snapshot: unknown): number {
  if (snapshot == null || typeof snapshot !== "object") return 0;
  const snap = snapshot as Record<string, unknown>;
  const raw = snap.rider_payout_snapshot;
  if (raw == null || typeof raw !== "object") return 0;
  const obj = raw as Record<string, unknown>;
  const base = Math.max(0, Number(obj.baseEarning) || 0);
  const waiting = Math.max(0, Number(obj.waitingEarning) || 0);
  const surge = Math.max(0, Number(obj.surgeEarning) || 0);
  const composed = round2(base + waiting + surge);
  if (composed > 0) return composed;
  const total = Number(obj.totalEarning);
  return Number.isFinite(total) && total > 0 ? round2(total) : 0;
}

/** Rider payout is delivery fee — never order grand total. */
export function resolveRiderDeliveryFeeFromCore(row: {
  riderEarning: unknown;
  fareAmount: unknown;
  billingSnapshot?: unknown;
}): number {
  const direct = Number(row.riderEarning);
  if (Number.isFinite(direct) && direct > 0) return round2(direct);

  const fromGross = parseBillingAmount(row.billingSnapshot, [
    "delivery_fee_gross",
    "deliveryFeeGross",
  ]);
  if (fromGross > 0) return round2(fromGross);

  const fromBilling = parseBillingAmount(row.billingSnapshot, [
    "delivery_fee",
    "final_delivery_fee",
    "deliveryFee",
    "finalDeliveryFee",
  ]);
  // Avoid treating corrupted customer fee (overwritten with rider payout) as base.
  const payout = riderPayoutHint(row.billingSnapshot);
  if (
    fromBilling > 0 &&
    !(payout > 0 && Math.abs(fromBilling - payout) <= 0.51)
  ) {
    return round2(fromBilling);
  }

  if (payout > 0) return payout;

  const fare = Number(row.fareAmount);
  if (Number.isFinite(fare) && fare > 0) return round2(fare);

  return 0;
}

/** Rule amount-base DELIVERY_FARE: fare paid to the rider, not customer bill. */
export function resolveDeliveryFarePaidToRider(row: {
  riderEarning: unknown;
  fareAmount: unknown;
  billingSnapshot?: unknown;
}): number {
  const fromSnap = riderPayoutHint(row.billingSnapshot);
  if (fromSnap > 0) return fromSnap;
  return resolveRiderDeliveryFeeFromCore(row);
}

/** Rule amount-base COMPLETE_ORDER_VALUE: customer paid / CTC (cashin + GatiCash). */
export function resolveCompleteOrderValuePaidByCustomer(row: {
  grandTotal: unknown;
  billingSnapshot?: unknown;
}): number {
  const snap =
    row.billingSnapshot != null && typeof row.billingSnapshot === "object"
      ? (row.billingSnapshot as Record<string, unknown>)
      : typeof row.billingSnapshot === "string"
        ? (() => {
            try {
              const p = JSON.parse(row.billingSnapshot) as unknown;
              return p != null && typeof p === "object"
                ? (p as Record<string, unknown>)
                : null;
            } catch {
              return null;
            }
          })()
        : null;

  const gatiDirect =
    Math.max(0, Number(snap?.gati_cash_applied) || 0) ||
    Math.max(0, Number(snap?.gatiCashApplied) || 0) ||
    Math.max(0, Number(snap?.gati_cash_amount) || 0) ||
    Math.max(0, Number(snap?.gatiCashAmount) || 0);
  let gati = round2(gatiDirect);
  if (!(gati > 0.005) && snap) {
    const adj = snap.checkout_adjustments ?? snap.checkoutAdjustments;
    if (adj && typeof adj === "object") {
      const a = adj as Record<string, unknown>;
      gati = round2(
        Math.max(0, Number(a.gatiCashApplied) || Number(a.gati_cash_applied) || 0)
      );
    }
  }

  const netCore = Number(row.grandTotal);
  const netSnap = parseBillingAmount(snap, [
    "final_amount",
    "finalAmount",
    "customer_payable",
    "customerPayable",
    "payable_total",
    "payableTotal",
    "grand_total",
    "grandTotal",
  ]);
  const netPayable =
    Number.isFinite(netCore) && netCore > 0
      ? round2(netCore)
      : netSnap > 0
        ? netSnap
        : Number.isFinite(netCore) && netCore === 0
          ? 0
          : 0;

  const settlementCtc = round2(Math.max(0, netPayable) + Math.max(0, gati));
  const composed = snap
    ? round2(
        Math.max(0, Number(snap.item_total) || Number(snap.itemTotal) || 0) +
          Math.max(0, Number(snap.addon_total) || Number(snap.addonTotal) || 0) +
          Math.max(0, Number(snap.delivery_fee) || Number(snap.deliveryFee) || 0) +
          Math.max(0, Number(snap.platform_fee) || Number(snap.platformFee) || 0) +
          Math.max(0, Number(snap.packaging_fee) || Number(snap.packagingFee) || 0) +
          Math.max(0, Number(snap.surge_fee) || Number(snap.surgeFee) || 0) +
          Math.max(0, Number(snap.tax_total) || Number(snap.taxTotal) || 0) +
          Math.max(0, Number(snap.tip_amount) || Number(snap.tipAmount) || 0) -
          Math.max(0, Number(snap.discount_total) || Number(snap.discountTotal) || 0)
      )
    : 0;

  if (settlementCtc > 0.005) {
    const deliveryOnly = parseBillingAmount(snap, [
      "delivery_fee",
      "final_delivery_fee",
      "deliveryFee",
      "finalDeliveryFee",
      "delivery_fee_gross",
      "deliveryFeeGross",
    ]);
    if (
      composed > settlementCtc + 1 &&
      deliveryOnly > 0 &&
      Math.abs(settlementCtc - deliveryOnly) <= 1.01
    ) {
      return composed;
    }
    return settlementCtc;
  }
  if (composed > 0) return composed;
  return 0;
}

function deliveryRef(coreId: number): string {
  return `rider_earn:delivery:${coreId}`;
}

function tipRef(coreId: number): string {
  return `rider_earn:tip:${coreId}`;
}

async function ledgerRefExists(riderId: number, ref: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    SELECT 1 AS ok
    FROM wallet_ledger
    WHERE rider_id = ${riderId}
      AND ref = ${ref}
    LIMIT 1
  `;
  return rows.length > 0;
}

async function readWalletBalance(riderId: number): Promise<number> {
  const sql = getSql();
  await sql`
    INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at)
    VALUES (${riderId}, 0, NOW())
    ON CONFLICT (rider_id) DO NOTHING
  `;
  const rows = await sql`
    SELECT COALESCE(total_balance, 0) AS bal
    FROM rider_wallet
    WHERE rider_id = ${riderId}
    LIMIT 1
  `;
  return round2(Number((rows[0] as { bal?: unknown })?.bal ?? 0));
}

async function readLedgerEarningTotal(riderId: number, coreId: number): Promise<number> {
  const sql = getSql();
  const rows = await sql`
    SELECT COALESCE(SUM(amount::numeric), 0) AS total
    FROM wallet_ledger
    WHERE rider_id = ${riderId}
      AND ref IN (${deliveryRef(coreId)}, ${tipRef(coreId)})
  `;
  return round2(Number((rows[0] as { total?: unknown })?.total ?? 0));
}

async function syncRiderEarningOnOrderCore(coreId: number, total: number): Promise<void> {
  if (total <= 0) return;
  const sql = getSql();
  await sql`
    UPDATE orders_core
    SET
      rider_earning = ${total.toFixed(2)},
      updated_at = NOW()
    WHERE id = ${coreId}
      AND (rider_earning IS NULL OR rider_earning::numeric = 0)
  `;
}

async function touchRiderIncomeTimestamp(riderId: number): Promise<void> {
  const sql = getSql();
  try {
    await sql`
      UPDATE riders
      SET last_rider_income_at = NOW(), updated_at = NOW()
      WHERE id = ${riderId}
    `;
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "42703") throw err;
  }
}

async function insertEarning(input: {
  riderId: number;
  amount: number;
  balanceAfter: number;
  serviceType: RiderOrderWalletServiceType;
  ref: string;
  description: string;
  metadata: Record<string, unknown>;
}): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO wallet_ledger (
      rider_id,
      entry_type,
      amount,
      balance,
      service_type,
      ref,
      ref_type,
      description,
      metadata,
      performed_by_type
    ) VALUES (
      ${input.riderId},
      'earning',
      ${input.amount.toFixed(2)},
      ${input.balanceAfter.toFixed(2)},
      ${input.serviceType},
      ${input.ref},
      'order',
      ${input.description},
      ${JSON.stringify(input.metadata)}::jsonb,
      'system'
    )
  `;
}

/**
 * Credit rider wallet when an order is delivered.
 * Writes to wallet_ledger (trigger syncs rider_wallet). Idempotent via ref keys.
 */
export async function creditRiderOrderEarningOnDelivered(
  input: CreditRiderOrderEarningInput
): Promise<{
  credited: boolean;
  deliveryCredited: boolean;
  tipCredited: boolean;
  error?: string;
}> {
  const coreId = Number(input.ordersCoreId);
  const riderId = Number(input.riderId);
  if (!Number.isFinite(coreId) || coreId <= 0 || !Number.isFinite(riderId) || riderId <= 0) {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "invalid_input" };
  }

  const eligibility = await isRiderEligibleForDeliveryWalletCredit(coreId, riderId);
  if (!eligibility.eligible) {
    return {
      credited: false,
      deliveryCredited: false,
      tipCredited: false,
      error: eligibility.error,
    };
  }

  const sql = getSql();

  // Post-paid Ride and Parcel settle in the backend settlement engine
  // (backend/src/lib/postpaid-settlement.ts), which nets the rider's earning
  // against any cash they collected. Crediting the full earning here as well paid
  // every cash job twice. A settled ride is final; a delivered, paid parcel is
  // settled by the backend's parcel-settlement reconciler within minutes.
  if (input.orderType === "parcel") {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "postpaid_settlement_ssot" };
  }
  // Food rider pay comes from the backend payout engine (rider_leg_pricing pre/post
  // slabs + surge/waiting + tip), never from the customer's delivery fee. Crediting
  // the customer fee here paid the wrong amount under the same ledger reference and
  // blocked the correct posting. The backend's rider-earning reconciler posts food
  // orders delivered from the dashboard within minutes, or records why it could not.
  if (input.orderType === "food") {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "backend_engine_ssot" };
  }
  if (input.orderType === "person_ride") {
    const settled = await sql`SELECT settlement_id FROM orders_ride WHERE order_id = ${coreId} LIMIT 1`;
    if ((settled[0] as { settlement_id?: string | null } | undefined)?.settlement_id) {
      return { credited: false, deliveryCredited: false, tipCredited: false, error: "ride_settlement_ssot" };
    }
  }

  let deliveryFee = input.deliveryFee;
  let tipAmount = input.tipAmount;
  let orderIdText = input.orderIdText?.trim() || null;
  let displayId = input.formattedOrderId?.trim() || null;

  const rows = await sql`
    SELECT
      c.order_id,
      c.formatted_order_id,
      c.rider_earning,
      c.fare_amount,
      c.tip_amount,
      c.billing_snapshot
    FROM orders_core c
    WHERE c.id = ${coreId}
    LIMIT 1
  `;
  const row = rows[0] as {
    order_id?: string | null;
    formatted_order_id?: string | null;
    rider_earning?: unknown;
    fare_amount?: unknown;
    tip_amount?: unknown;
    billing_snapshot?: unknown;
  } | undefined;

  if (!row) {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "order_not_found" };
  }

  orderIdText = orderIdText || row.order_id?.trim() || String(coreId);
  displayId = displayId || row.formatted_order_id?.trim() || orderIdText;

  if (deliveryFee == null) {
    deliveryFee = resolveRiderDeliveryFeeFromCore({
      riderEarning: row.rider_earning,
      fareAmount: row.fare_amount,
      billingSnapshot: row.billing_snapshot,
    });
  }
  if (tipAmount == null) {
    const tip = Number(row.tip_amount);
    tipAmount = Number.isFinite(tip) && tip > 0 ? round2(tip) : 0;
  }

  deliveryFee = round2(Math.max(0, Number(deliveryFee ?? 0)));
  tipAmount = round2(Math.max(0, Number(tipAmount ?? 0)));
  displayId = displayId || orderIdText || String(coreId);

  const serviceType = input.orderType;
  const baseMeta = {
    ordersCoreId: coreId,
    orderIdText,
    displayId,
    serviceType,
    source: "order_delivered",
  };

  let deliveryCredited = false;
  let tipCredited = false;

  if (deliveryFee <= 0 && tipAmount <= 0) {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "zero_earning" };
  }

  try {
    if (deliveryFee > 0) {
      const ref = deliveryRef(coreId);
      if (!(await ledgerRefExists(riderId, ref))) {
        const balanceAfter = round2((await readWalletBalance(riderId)) + deliveryFee);
        await insertEarning({
          riderId,
          amount: deliveryFee,
          balanceAfter,
          serviceType,
          ref,
          description: `Delivery earning — Order #${displayId}`,
          metadata: { ...baseMeta, component: "delivery" },
        });
      }
      deliveryCredited = true;
    }

    if (tipAmount > 0) {
      const ref = tipRef(coreId);
      if (!(await ledgerRefExists(riderId, ref))) {
        const balanceAfter = round2((await readWalletBalance(riderId)) + tipAmount);
        await insertEarning({
          riderId,
          amount: tipAmount,
          balanceAfter,
          serviceType,
          ref,
          description: `Customer tip — Order #${displayId}`,
          metadata: { ...baseMeta, component: "tip" },
        });
      }
      tipCredited = true;
    }

    const totalRiderEarning = round2(deliveryFee + tipAmount);
    const ledgerTotal = await readLedgerEarningTotal(riderId, coreId);
    const earningToSync = ledgerTotal > 0 ? ledgerTotal : totalRiderEarning;
    if (earningToSync > 0) {
      await syncRiderEarningOnOrderCore(coreId, earningToSync);
    }

    if (deliveryCredited || tipCredited) {
      await touchRiderIncomeTimestamp(riderId);
    }

    return { credited: true, deliveryCredited, tipCredited };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unique|duplicate/i.test(msg)) {
      return { credited: true, deliveryCredited: true, tipCredited: tipAmount > 0 };
    }
    console.warn("[creditRiderOrderEarningOnDelivered]", coreId, msg);
    return { credited: false, deliveryCredited, tipCredited, error: msg };
  }
}
