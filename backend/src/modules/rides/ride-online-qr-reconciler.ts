/**
 * Online-QR payment RECONCILER (safety net for missed webhooks).
 *
 * Happy path: `qr_code.credited` webhook → finalize*OnlineQrPayment /
 * finalizePendingOrderFromWebhook (food checkout QR).
 * This poller closes the gap when the webhook is missed/delayed: fetch Razorpay
 * QR payments and finalize via the same idempotent finalizers
 * (food checkout / ride / parcel).
 */
import { withLock } from "@gatimitra/redis";
import { getSql } from "../../db/client.js";
import { getEnv } from "../../config/env.js";
import { fetchRazorpayQrPayments } from "../../services/payment/razorpayService.js";
import { finalizeRideOnlineQrPayment } from "./ride-online-qr.service.js";
import { finalizeParcelOnlineQrPayment } from "../parcel/parcel-online-qr.service.js";
import { tryRecoverFoodCheckoutQrPayment } from "../payment/food-checkout-qr-recover.js";
import { recordReconcilerFailure, withRunDeadline } from "../../lib/reconciler-guard.js";

const LOCK_KEY = "tick:ride-online-qr-reconciler";
const LOCK_TTL_MS = 55_000;
const DEFAULT_INTERVAL_MS = 60_000;
/** A run that has not finished by now is abandoned so the next tick can run. */
const RUN_DEADLINE_MS = 50_000;
let timer: NodeJS.Timeout | null = null;
let running = false;

type OpenQrRow = {
  transaction_id: string;
  amount: string | number;
  gateway_response: Record<string, unknown> | null;
};

/** One reconcile pass: finalize any INITIATED QR whose Razorpay side is already captured. */
export async function reconcileOpenRideQrPaymentsOnce(): Promise<{
  finalized: number;
  checked: number;
}> {
  const env = getEnv();
  if (env.PAYMENT_DUMMY_MODE || !env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return { finalized: 0, checked: 0 };
  }
  const sql = getSql();
  const rows = (await sql`
    SELECT transaction_id, amount, gateway_response
    FROM orders_core_payments
    WHERE payment_method = 'upi_qr'
      AND payment_gateway = 'razorpay'
      AND payment_status = 'INITIATED'
      AND created_at > now() - interval '6 hours'
    ORDER BY created_at DESC
    LIMIT 50
  `) as unknown as OpenQrRow[];

  let finalized = 0;
  for (const r of rows) {
    const qrId = String(r.transaction_id ?? "").trim();
    if (!qrId) continue;
    try {
      const source = String(
        ((r.gateway_response ?? {}) as { source?: string }).source ?? ""
      );

      // Food checkout Scan QR — finalize pending_orders (not ride/parcel).
      if (source === "food_checkout_qr") {
        const foodRes = await tryRecoverFoodCheckoutQrPayment({
          qrId,
          gw: (r.gateway_response ?? {}) as {
            source?: string;
            pendingId?: string;
            razorpayOrderId?: string;
            amountPaise?: number;
          },
          via: "online_qr_reconciler",
        });
        if (foodRes.status === "finalized") {
          finalized += 1;
          console.info(
            `[online-qr-reconciler] finalized missed food checkout QR ${qrId} (pending ${foodRes.pendingId})`
          );
        }
        continue;
      }

      const payments = await fetchRazorpayQrPayments(qrId);
      const captured = payments.find((p) => p.status === "captured");
      if (!captured) continue;
      const isParcel = source === "parcel_online_qr";
      const res = isParcel
        ? await finalizeParcelOnlineQrPayment({
            qrId,
            razorpayPaymentId: captured.id || null,
            amountPaise: captured.amount,
            currency: "INR",
            paymentStatus: "captured",
          })
        : await finalizeRideOnlineQrPayment({
            qrId,
            razorpayPaymentId: captured.id || null,
            amountPaise: captured.amount,
          });
      if (!res.alreadyDone) {
        finalized += 1;
        console.info(
          `[online-qr-reconciler] finalized missed webhook for QR ${qrId} (${isParcel ? "parcel" : "ride"} ${res.orderId})`
        );
      }
    } catch (err) {
      console.warn(
        `[online-qr-reconciler] check failed for QR ${qrId}:`,
        (err as Error).message
      );
      await recordReconcilerFailure({
        eventType: "ONLINE_QR_RECONCILE_FAILED",
        orderId: null,
        message: (err as Error)?.message ?? String(err),
        payload: { qrId },
      });
    }
  }
  return { finalized, checked: rows.length };
}

async function pollOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await withRunDeadline("online-qr-reconciler", RUN_DEADLINE_MS, () => withLock(LOCK_KEY, LOCK_TTL_MS, async () => {
      const { finalized } = await reconcileOpenRideQrPaymentsOnce();
      if (finalized > 0) {
        console.info(
          `[online-qr-reconciler] finalized ${finalized} missed QR payment(s)`
        );
      }
      // Paid rides whose settlement did not post (crash / DB blip after the
      // payment committed), and late-capture refunds that failed the first time.
      const { reconcileUnsettledRidesOnce, retryLateCaptureRefundsOnce } = await import(
        "../../lib/ride-settlement-recovery.js"
      );
      try {
        const rides = await reconcileUnsettledRidesOnce();
        if (rides.settled > 0) {
          console.info(`[online-qr-reconciler] settled ${rides.settled} unsettled paid ride(s)`);
        }
      } catch (e) {
        console.warn("[online-qr-reconciler] ride settlement recovery failed", (e as Error).message);
      }
      try {
        const refunds = await retryLateCaptureRefundsOnce();
        if (refunds.refunded > 0) {
          console.info(`[online-qr-reconciler] refunded ${refunds.refunded} late QR capture(s)`);
        }
      } catch (e) {
        console.warn("[online-qr-reconciler] late-capture refund retry failed", (e as Error).message);
      }
    }, { fallback: "skip" }));
  } catch (err) {
    await recordReconcilerFailure({
      eventType: "ONLINE_QR_RECONCILER_RUN_FAILED",
      orderId: null,
      message: (err as Error)?.message ?? String(err),
    });
    throw err;
  } finally {
    running = false;
  }
}

export async function startRideOnlineQrReconciler(): Promise<void> {
  if (timer) return;
  const env = getEnv();
  if (env.PAYMENT_DUMMY_MODE || !env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return;
  }
  void pollOnce().catch((e) =>
    console.warn("[online-qr-reconciler] initial pass error", (e as Error).message)
  );
  timer = setInterval(() => {
    void pollOnce().catch((e) =>
      console.warn("[online-qr-reconciler] poll error", (e as Error).message)
    );
  }, DEFAULT_INTERVAL_MS);
  if (timer.unref) timer.unref();
}

export function stopRideOnlineQrReconciler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
