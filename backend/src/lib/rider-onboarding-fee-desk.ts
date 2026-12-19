import { timingSafeEqual } from "node:crypto";
import { ulid } from "ulid";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { onboardingPayments } from "../db/schema.js";
import { getEnv } from "../config/env.js";
import { ensureRiderOnboardingStageForPayment } from "./rider-onboarding-progress.js";
import { finalizeOnboardingPaymentFromWebhook } from "./rider-onboarding-payment.service.js";
import {
  createRazorpayOrder,
  createRazorpayQrCode,
  fetchRazorpayQrPayments,
  getPaymentDetails,
  verifyRazorpaySignature,
} from "../services/payment/razorpayService.js";
import { logPaymentEvent } from "../modules/orders/order.placement.service.js";

function sameSecret(given: string, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Server-to-server only (dashboard fee desk). Fails closed when no secret is configured. */
export function internalFeeSecretOk(header: string | undefined): boolean {
  const value = String(header ?? "");
  return (
    sameSecret(value, process.env.INTERNAL_API_TOKEN) ||
    sameSecret(value, process.env.BACKEND_SCHEDULE_TICK_SECRET)
  );
}

async function feeCheckout(riderId: number) {
  const ready = await ensureRiderOnboardingStageForPayment(riderId);
  if (!ready.ready) {
    return { ok: false as const, status: 409, error: ready.error ?? "documents_required", message: ready.message ?? "Please complete document submission first" };
  }
  const db = getDb();
  const existing = await db
    .select({ id: onboardingPayments.id })
    .from(onboardingPayments)
    .where(and(eq(onboardingPayments.riderId, riderId), eq(onboardingPayments.status, "completed")))
    .limit(1);
  if (existing.length > 0) {
    return { ok: false as const, status: 409, error: "payment_completed", message: "Payment already completed" };
  }

  const { getRiderOnboardingCommissionConfig, computeRiderOnboardingCheckoutPaise } = await import(
    "./rider-onboarding-commission-config.js"
  );
  const commission = await getRiderOnboardingCommissionConfig();
  const checkout = computeRiderOnboardingCheckoutPaise(commission);
  const order = await createRazorpayOrder({
    amount: checkout.totalPaise,
    currency: "INR",
    receipt: `onboarding_${riderId}_${Date.now()}`,
    notes: { rider_id: String(riderId), type: "onboarding_fee" },
  });

  await db
    .update(onboardingPayments)
    .set({ status: "failed", updatedAt: new Date() })
    .where(and(eq(onboardingPayments.riderId, riderId), eq(onboardingPayments.status, "pending")));

  const refId = `rpay_${ulid()}`;
  await db.insert(onboardingPayments).values({
    riderId,
    amount: (checkout.totalPaise / 100).toString(),
    subtotalPaise: checkout.subtotalPaise,
    gstPercentApplied: String(checkout.gstPercentApplied),
    gstAmountPaise: checkout.gstAmountPaise,
    provider: "razorpay",
    refId,
    paymentId: order.id,
    status: "pending",
    metadata: {
      currency: order.currency,
      razorpayOrderId: order.id,
      standardAmountPaise: checkout.standardAmountPaise,
      discountedAmountPaise: checkout.subtotalPaise,
      gstPercentApplied: checkout.gstPercentApplied,
      gstAmountPaise: checkout.gstAmountPaise,
      collectedBy: "area_manager",
    },
  });

  await logPaymentEvent(db, {
    eventType: "ONBOARDING_PAYMENT_INITIATED",
    source: "area_manager",
    razorpayOrderId: order.id,
    payload: { riderId, refId, totalPaise: checkout.totalPaise },
  });

  return {
    ok: true as const,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    key: getEnv().RAZORPAY_KEY_ID || "",
  };
}

export async function startAreaManagerOnboardingCheckout(riderId: number) {
  return feeCheckout(riderId);
}

export async function startAreaManagerOnboardingQr(riderId: number) {
  const ready = await ensureRiderOnboardingStageForPayment(riderId);
  if (!ready.ready) {
    return { ok: false as const, status: 409, error: ready.error ?? "documents_required", message: ready.message ?? "Please complete document submission first" };
  }
  const db = getDb();
  const existing = await db
    .select({ id: onboardingPayments.id })
    .from(onboardingPayments)
    .where(and(eq(onboardingPayments.riderId, riderId), eq(onboardingPayments.status, "completed")))
    .limit(1);
  if (existing.length > 0) {
    return { ok: false as const, status: 409, error: "payment_completed", message: "Payment already completed" };
  }

  const { getRiderOnboardingCommissionConfig, computeRiderOnboardingCheckoutPaise } = await import(
    "./rider-onboarding-commission-config.js"
  );
  const commission = await getRiderOnboardingCommissionConfig();
  const checkout = computeRiderOnboardingCheckoutPaise(commission);
  const closeBy = Math.floor(Date.now() / 1000) + 30 * 60;
  const qr = await createRazorpayQrCode({
    amountPaise: checkout.totalPaise,
    name: "GatiMitra fee",
    description: "Rider onboarding fee",
    closeBy,
    notes: { rider_id: String(riderId), type: "onboarding_fee" },
  });

  await db
    .update(onboardingPayments)
    .set({ status: "failed", updatedAt: new Date() })
    .where(and(eq(onboardingPayments.riderId, riderId), eq(onboardingPayments.status, "pending")));

  await db.insert(onboardingPayments).values({
    riderId,
    amount: (checkout.totalPaise / 100).toString(),
    subtotalPaise: checkout.subtotalPaise,
    gstPercentApplied: String(checkout.gstPercentApplied),
    gstAmountPaise: checkout.gstAmountPaise,
    provider: "razorpay",
    refId: `rqr_${ulid()}`,
    paymentId: qr.id,
    status: "pending",
    metadata: {
      razorpayOrderId: qr.id,
      razorpayQrId: qr.id,
      qrImageUrl: qr.image_url,
      collectedBy: "area_manager_qr",
      gstAmountPaise: checkout.gstAmountPaise,
    },
  });

  return {
    ok: true as const,
    qrId: qr.id,
    imageUrl: qr.image_url,
    amountPaise: checkout.totalPaise,
  };
}

export async function verifyAreaManagerOnboardingCheckout(args: {
  riderId: number;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}) {
  if (!verifyRazorpaySignature(args.razorpayOrderId, args.razorpayPaymentId, args.razorpaySignature)) {
    return { ok: false as const, status: 400, error: "invalid_signature", message: "Payment could not be verified" };
  }
  const details = await getPaymentDetails(args.razorpayPaymentId);
  if (details.status !== "captured" && details.status !== "authorized") {
    return { ok: false as const, status: 400, error: "not_captured", message: "Payment was not completed" };
  }
  const result = await finalizeOnboardingPaymentFromWebhook({
    razorpayOrderId: args.razorpayOrderId,
    razorpayPaymentId: args.razorpayPaymentId,
    amountPaise: Number(details.amount),
    notes: { rider_id: String(args.riderId), method: details.method || "razorpay" },
    source: "area_manager",
  });
  if (!result.ok) {
    return { ok: false as const, status: 400, error: result.code, message: result.message };
  }
  return { ok: true as const, paid: true };
}

export async function pollAreaManagerOnboardingOrder(riderId: number, orderId: string) {
  const id = orderId.trim();
  if (!id) return { ok: false as const, status: 400, error: "missing_order", message: "Payment order is missing" };
  const { default: Razorpay } = await import("razorpay");
  const env = getEnv();
  const client = new Razorpay({ key_id: env.RAZORPAY_KEY_ID || "", key_secret: env.RAZORPAY_KEY_SECRET || "" });
  const listed = (await client.orders.fetchPayments(id)) as { items?: Array<{ id?: string; status?: string; amount?: number; method?: string }> };
  const captured = (listed.items ?? []).find((item) => item.status === "captured" || item.status === "authorized");
  if (!captured?.id) return { ok: true as const, paid: false };
  const result = await finalizeOnboardingPaymentFromWebhook({
    razorpayOrderId: id,
    razorpayPaymentId: captured.id,
    amountPaise: Number(captured.amount),
    notes: { rider_id: String(riderId), method: captured.method || "razorpay" },
    source: "area_manager",
  });
  if (!result.ok) {
    return { ok: false as const, status: 400, error: result.code, message: result.message };
  }
  return { ok: true as const, paid: true };
}

export async function pollAreaManagerOnboardingQr(riderId: number, qrId: string) {
  const payments = await fetchRazorpayQrPayments(qrId);
  const captured = payments.find((item) => item.status === "captured");
  if (!captured) return { ok: true as const, paid: false };
  const result = await finalizeOnboardingPaymentFromWebhook({
    razorpayOrderId: qrId,
    razorpayPaymentId: captured.id,
    amountPaise: captured.amount,
    notes: { rider_id: String(riderId), method: "upi_qr" },
    source: "area_manager_qr",
  });
  if (!result.ok) {
    return { ok: false as const, status: 400, error: result.code, message: result.message };
  }
  return { ok: true as const, paid: true };
}
