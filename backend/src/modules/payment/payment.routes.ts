import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ulid } from "ulid";
import { getDb } from "../../db/client.js";
import { riders, onboardingPayments, paymentWebhookEvents, pendingOrders } from "../../db/schema.js";
import { eq, desc, and, or, sql } from "drizzle-orm";
import { auth } from "../../plugins/auth.js";
import { ensureRiderOnboardingStageForPayment } from "../../lib/rider-onboarding-progress.js";
import { notifyCustomerPaymentSettled } from "../../lib/customer-payment-settled-notify.js";
import { resolveCustomerPkForRequest } from "../../lib/customer-auth.js";
import {
  createRazorpayOrder,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
  resolveRazorpayWebhookSignedBody,
  getPaymentDetails,
  fetchRazorpayAccountMethods,
  createRazorpayUpiIntent,
  createRazorpayQrCode,
  closeRazorpayQrCode,
} from "../../services/payment/razorpayService.js";
import {
  defaultCheckoutPayMethods,
  mapRazorpayMethodsPayload,
  summarizeRazorpayMethodsPayload,
} from "../../lib/razorpay-payment-methods.js";
import { getEnv } from "../../config/env.js";
import {
  markPendingOrderPaymentStarted,
  finalizePendingOrderFromWebhook,
  markPendingOrderFailedFromWebhook,
  applyRefundWebhook,
  logPaymentEvent,
} from "../orders/order.placement.service.js";

export async function paymentRoutes(app: FastifyInstance) {
  /**
   * Razorpay webhook ingress. Verifies the HMAC signature, dedups on the
   * event id, then routes by event type:
   *
   *   - payment.captured / order.paid  → finalize pending order (idempotent)
   *   - payment.failed                 → mark pending order as FAILED fast,
   *                                      so the customer screen flips in
   *                                      seconds instead of waiting the full
   *                                      TTL for the reconciler.
   *   - refund.created                 → mark refund_pending
   *   - refund.processed               → mark refunded
   *   - refund.failed                  → mark refund_failed for ops to retry
   *   - anything else                  → acknowledged + logged, no-op.
   *
   * We ALWAYS return 200 after signature verification (even for no-ops) so
   * Razorpay doesn't retry forever. Dedup is best-effort: if it fails we
   * still let the downstream idempotency checks prevent double-processing.
   */
  app.post(
    "/razorpay/webhook",
    {
      config: {
        rateLimit: false,
        // Razorpay authenticates via X-Razorpay-Signature HMAC (verified in the
        // handler). It has no JWT to present. The auth plugin honors this flag
        // and returns immediately — see backend/src/plugins/auth.ts.
        skipAuth: true,
        // Razorpay signs the raw bytes — capture them (fastify-raw-body, opt-in
        // per route). See resolveRazorpayWebhookSignedBody for why the parsed
        // body cannot be re-serialised for the HMAC.
        rawBody: true,
      },
    },
    async (req, reply) => {
      // Full lifecycle observability: log start → signature → dedup → handler → result,
      // each entry timestamped to `payment_events`. Lets ops trace a single webhook
      // through every state transition without having to grep server logs.
      const startedAtMs = Date.now();
      const signature = String(req.headers["x-razorpay-signature"] ?? "");
      const payloadObject = (req.body ?? {}) as Record<string, unknown>;
      const payload = resolveRazorpayWebhookSignedBody(
        (req as { rawBody?: unknown }).rawBody,
        payloadObject
      );
      const event = String(payloadObject.event ?? "");
      const headerEventId = String(req.headers["x-razorpay-event-id"] ?? "");
      const bodyEventId = String(payloadObject.id ?? "");
      const eventId = headerEventId || bodyEventId;
      const db = getDb();

      // 1. WEBHOOK_RECEIVED — first sign of life, before any validation.
      await logPaymentEvent(db, {
        eventType: "WEBHOOK_RECEIVED",
        source: "webhook",
        payload: { event, eventId, signaturePresent: signature.length > 0, timestamp: startedAtMs },
      });

      if (!signature) {
        await logPaymentEvent(db, {
          eventType: "WEBHOOK_REJECTED_MISSING_SIGNATURE",
          source: "webhook",
          payload: { event, eventId, durationMs: Date.now() - startedAtMs },
        });
        return reply.status(400).send({ error: "missing_signature" });
      }
      if (!verifyRazorpayWebhookSignature(payload, signature)) {
        await logPaymentEvent(db, {
          eventType: "WEBHOOK_REJECTED_INVALID_SIGNATURE",
          source: "webhook",
          payload: { event, eventId, durationMs: Date.now() - startedAtMs },
        });
        return reply.status(400).send({ error: "invalid_signature" });
      }

      // 2. WEBHOOK_VERIFIED — HMAC passed. From here on the payload is trusted.
      await logPaymentEvent(db, {
        eventType: "WEBHOOK_VERIFIED",
        source: "webhook",
        payload: { event, eventId, durationMs: Date.now() - startedAtMs },
      });

      // 3. Dedup against payment_webhook_events.event_id (UNIQUE constraint).
      // Razorpay re-delivers webhooks aggressively (every 5min for 24h) until 200,
      // so this is critical to prevent double-finalization of orders.
      if (eventId) {
        try {
          await db.insert(paymentWebhookEvents).values({
            eventId,
            provider: "razorpay",
            eventType: event || "unknown",
            signature,
            payload: payloadObject,
          });
        } catch (err) {
          // unique violation → we have seen this event id before. drizzle ≥0.44 wraps
          // driver errors (DrizzleQueryError) with the Postgres error as `cause` —
          // reading only err.code never matched, so every redelivery was re-run
          // (prod: 72 WEBHOOK_DEDUP_INSERT_FAILED, 0 WEBHOOK_DUPLICATE).
          const code =
            (err as { code?: string })?.code ??
            (err as { cause?: { code?: string } })?.cause?.code;
          if (code === "23505") {
            // Razorpay only redelivers after a non-2xx (or a timeout). If the first
            // attempt never finished (processed_at still NULL) this is the retry we
            // asked for with a 5xx — process it again; every handler is idempotent.
            // Acking it as a duplicate would drop the payment until the reconciler.
            let alreadyProcessed = true;
            try {
              const [prior] = await db
                .select({ processedAt: paymentWebhookEvents.processedAt })
                .from(paymentWebhookEvents)
                .where(eq(paymentWebhookEvents.eventId, eventId))
                .limit(1);
              alreadyProcessed = prior?.processedAt != null;
            } catch {
              alreadyProcessed = true;
            }
            if (alreadyProcessed) {
              await logPaymentEvent(db, {
                eventType: "WEBHOOK_DUPLICATE",
                source: "webhook",
                payload: { event, eventId, durationMs: Date.now() - startedAtMs },
              });
              return reply.send({ ok: true, duplicate: true });
            }
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_REDELIVERY_REPROCESS",
              source: "webhook",
              payload: { event, eventId, durationMs: Date.now() - startedAtMs },
            });
          } else {
            // any other storage error → log and continue; don't block the business
            // logic just because audit insert failed.
            req.log.warn({ err }, "payment_webhook_events insert failed");
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_DEDUP_INSERT_FAILED",
              source: "webhook",
              failureMessage: (err as Error)?.message ?? "unknown",
              payload: { event, eventId, durationMs: Date.now() - startedAtMs },
            });
          }
        }
      }

      const payloadEnvelope = payloadObject.payload as Record<string, unknown> | undefined;

      const extractEntity = (key: "payment" | "refund") => {
        const node = payloadEnvelope?.[key] as Record<string, unknown> | undefined;
        return (node?.entity as Record<string, unknown> | undefined) ?? node;
      };

      // 4. WEBHOOK_DISPATCH — about to invoke the type-specific handler.
      await logPaymentEvent(db, {
        eventType: "WEBHOOK_DISPATCH",
        source: "webhook",
        payload: { event, eventId, durationMs: Date.now() - startedAtMs },
      });

      try {
        // Rider-presented ride QR was paid → finalize the online ride settlement.
        // Backend-authoritative: the client never confirms this payment.
        if (event === "qr_code.credited") {
          const qrNode = payloadEnvelope?.qr_code as Record<string, unknown> | undefined;
          const qrEntity = (qrNode?.entity as Record<string, unknown> | undefined) ?? qrNode;
          const paymentEntity = extractEntity("payment");
          const qrId = String(qrEntity?.id ?? "");
          const razorpayPaymentId = paymentEntity?.id ? String(paymentEntity.id) : null;
          const amountPaise = Number(paymentEntity?.amount ?? qrEntity?.payment_amount ?? 0);
          const currency = paymentEntity?.currency
            ? String(paymentEntity.currency)
            : "INR";
          const paymentStatus = paymentEntity?.status
            ? String(paymentEntity.status)
            : "captured";
          if (!qrId) {
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_REJECTED_INVALID_PAYLOAD",
              source: "webhook",
              payload: { event, eventId, reason: "missing qr id", durationMs: Date.now() - startedAtMs },
            });
            return reply.status(400).send({ error: "invalid_payload" });
          }
          try {
            // Route by payment row source — food checkout / parcel / ride online QR.
            const { ordersCorePayments } = await import("../../db/schema.js");
            const { eq } = await import("drizzle-orm");
            const [payLookup] = await db
              .select({ gatewayResponse: ordersCorePayments.gatewayResponse })
              .from(ordersCorePayments)
              .where(eq(ordersCorePayments.transactionId, qrId))
              .limit(1);
            const gw = (payLookup?.gatewayResponse ?? {}) as {
              source?: string;
              pendingId?: string;
              razorpayOrderId?: string;
              amountPaise?: number;
            };
            const source = String(gw.source ?? "");
            const notes =
              (qrEntity?.notes as Record<string, unknown> | undefined) ??
              (paymentEntity?.notes as Record<string, unknown> | undefined) ??
              {};
            const foodPendingId = String(
              gw.pendingId ?? notes.pending_id ?? notes.pendingId ?? ""
            ).trim();
            const foodRazorpayOrderId = String(
              gw.razorpayOrderId ?? notes.razorpay_order_id ?? notes.order_id ?? ""
            ).trim();
            const isFoodCheckoutQr =
              source === "food_checkout_qr" || String(notes.source ?? "") === "food_checkout_qr";

            if (isFoodCheckoutQr && foodPendingId && foodRazorpayOrderId && razorpayPaymentId) {
              const expectedPaise = Number(gw.amountPaise ?? 0);
              if (expectedPaise > 0 && amountPaise > 0 && Math.abs(expectedPaise - amountPaise) > 1) {
                await logPaymentEvent(db, {
                  eventType: "WEBHOOK_REJECTED_INVALID_PAYLOAD",
                  source: "webhook",
                  razorpayPaymentId,
                  payload: {
                    event,
                    eventId,
                    handler: "food_checkout_qr",
                    reason: "amount_mismatch",
                    expectedPaise,
                    amountPaise,
                  },
                });
                return reply.send({ ok: false, error: "amount_mismatch" });
              }
              // Stamp granular mode for Transactions MODE column.
              try {
                await db
                  .update(pendingOrders)
                  .set({ paymentMethod: "upi_qr", updatedAt: new Date() })
                  .where(eq(pendingOrders.pendingId, foodPendingId));
              } catch {
                /* non-fatal */
              }
              const result = await finalizePendingOrderFromWebhook(db, {
                razorpayOrderId: foodRazorpayOrderId,
                razorpayPaymentId,
                paymentMethod: "upi_qr",
                pendingIdHint: foodPendingId,
                gatewayPayload: {
                  verifiedBy: "razorpay_qr_webhook",
                  event,
                  qrId,
                  pendingId: foodPendingId,
                },
              });
              try {
                await closeRazorpayQrCode(qrId);
              } catch {
                /* best-effort close after credit */
              }
              await markWebhookProcessed(db, eventId);
              await logPaymentEvent(db, {
                eventType: "WEBHOOK_HANDLED_OK",
                source: "webhook",
                razorpayPaymentId,
                razorpayOrderId: foodRazorpayOrderId,
                payload: {
                  event,
                  eventId,
                  handler: "food_checkout_qr",
                  finalizedOk: result.ok,
                  finalizeCode: result.code ?? null,
                  amountPaise,
                  durationMs: Date.now() - startedAtMs,
                },
              });
              if (result.ok) {
                notifyCustomerPaymentSettled({
                  razorpayOrderId: foodRazorpayOrderId,
                  status: "SUCCESS",
                });
              }
              return reply.send({ ok: result.ok, handler: "food_checkout_qr" });
            }

            const isParcelQr = source === "parcel_online_qr";
            const res = isParcelQr
              ? await (
                  await import("../parcel/parcel-online-qr.service.js")
                ).finalizeParcelOnlineQrPayment({
                  qrId,
                  razorpayPaymentId,
                  amountPaise,
                  currency,
                  paymentStatus,
                })
              : await (
                  await import("../rides/ride-online-qr.service.js")
                ).finalizeRideOnlineQrPayment({ qrId, razorpayPaymentId, amountPaise });
            const handler = isParcelQr ? "parcel_online_qr" : "ride_online_qr";
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_HANDLED_OK",
              source: "webhook",
              razorpayPaymentId: razorpayPaymentId ?? undefined,
              payload: {
                event,
                eventId,
                handler,
                orderId: res.orderId,
                alreadyDone: res.alreadyDone,
                amountPaise,
                currency,
                durationMs: Date.now() - startedAtMs,
              },
            });
          } catch (err) {
            const failStatus = Number((err as { statusCode?: number })?.statusCode ?? 500);
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayPaymentId: razorpayPaymentId ?? undefined,
              failureMessage: (err as Error)?.message ?? "unknown",
              payload: {
                event,
                eventId,
                handler: "online_qr",
                failStatus,
                durationMs: Date.now() - startedAtMs,
              },
            });
            if (failStatus >= 500) {
              // Transient (DB / gateway): 5xx so Razorpay redelivers — the redelivery
              // is reprocessed (processed_at is still NULL); the reconciler also retries.
              throw err;
            }
            // Deterministic rejection (unknown QR, amount mismatch): ack, keep the audit.
            await markWebhookProcessed(db, eventId);
            return reply.send({ ok: false, handler: "online_qr", error: (err as Error)?.message ?? "rejected" });
          }
          return reply.send({ ok: true });
        }

        // QR closed (paid / expired / on_demand) — mark mapping if still INITIATED and unpaid.
        if (event === "qr_code.closed" || event === "qr_code.created") {
          const qrNode = payloadEnvelope?.qr_code as Record<string, unknown> | undefined;
          const qrEntity = (qrNode?.entity as Record<string, unknown> | undefined) ?? qrNode;
          const qrId = String(qrEntity?.id ?? "");
          if (qrId && event === "qr_code.closed") {
            try {
              const { ordersCorePayments } = await import("../../db/schema.js");
              const { eq, and } = await import("drizzle-orm");
              const [payLookup] = await db
                .select({
                  id: ordersCorePayments.id,
                  paymentStatus: ordersCorePayments.paymentStatus,
                  gatewayResponse: ordersCorePayments.gatewayResponse,
                })
                .from(ordersCorePayments)
                .where(eq(ordersCorePayments.transactionId, qrId))
                .limit(1);
              if (
                payLookup?.id &&
                String(payLookup.paymentStatus ?? "").toUpperCase() === "INITIATED"
              ) {
                const closeReason = String(qrEntity?.close_reason ?? "");
                // If closed because paid, reconciler/credited path owns finalization.
                if (closeReason !== "paid") {
                  await db
                    .update(ordersCorePayments)
                    .set({
                      paymentStatus: "EXPIRED",
                      gatewayResponse: {
                        ...((payLookup.gatewayResponse ?? {}) as Record<string, unknown>),
                        qrStatus: "closed",
                        closeReason,
                        paymentStatus: "EXPIRED",
                      },
                    })
                    .where(
                      and(
                        eq(ordersCorePayments.id, payLookup.id),
                        eq(ordersCorePayments.paymentStatus, "INITIATED")
                      )
                    );
                }
              }
            } catch (err) {
              req.log.warn({ err }, "qr_code.closed handler failed");
            }
          }
          await markWebhookProcessed(db, eventId);
          await logPaymentEvent(db, {
            eventType: "WEBHOOK_HANDLED_OK",
            source: "webhook",
            payload: { event, eventId, qrId, durationMs: Date.now() - startedAtMs },
          });
          return reply.send({ ok: true });
        }

        if (event === "payment.captured" || event === "order.paid") {
          const paymentEntity = extractEntity("payment");
          let razorpayOrderId = String(paymentEntity?.order_id ?? "").trim();
          const razorpayPaymentId = String(paymentEntity?.id ?? "").trim();
          const notes = (paymentEntity?.notes ?? {}) as Record<string, unknown>;
          // Scan-QR UPI payments frequently omit order_id; notes carry the checkout link.
          const notesPendingId = String(
            notes.pending_id ?? notes.pendingId ?? ""
          ).trim();
          const notesOrderId = String(
            notes.razorpay_order_id ?? notes.order_id ?? notes.razorpayOrderId ?? ""
          ).trim();
          const notesSource = String(notes.source ?? "").trim();
          if (!razorpayOrderId && notesOrderId) razorpayOrderId = notesOrderId;

          if (!razorpayPaymentId) {
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_REJECTED_INVALID_PAYLOAD",
              source: "webhook",
              payload: { event, eventId, reason: "missing payment id", durationMs: Date.now() - startedAtMs },
            });
            return reply.status(400).send({ error: "invalid_payload" });
          }

          // Food checkout QR: payment.captured without order_id → finalize via notes / QR recover.
          if (
            !razorpayOrderId &&
            (notesSource === "food_checkout_qr" || notesPendingId)
          ) {
            try {
              const { tryRecoverFoodCheckoutQrForPending } = await import(
                "./food-checkout-qr-recover.js"
              );
              let recovered = await tryRecoverFoodCheckoutQrForPending({
                pendingId: notesPendingId || null,
                razorpayOrderId: notesOrderId || null,
                via: "payment_captured_webhook_no_order_id",
              });
              if (
                recovered.status !== "finalized" &&
                recovered.status !== "already_finalized" &&
                notesPendingId
              ) {
                // Payment is already captured per webhook — finalize even if QR
                // payments API lag; never invent a fake Razorpay order id.
                const direct = await finalizePendingOrderFromWebhook(db, {
                  razorpayOrderId: notesOrderId,
                  razorpayPaymentId,
                  paymentMethod: String(paymentEntity?.method ?? "upi"),
                  pendingIdHint: notesPendingId,
                  gatewayPayload: {
                    verifiedBy: "payment_captured_qr_notes",
                    event,
                    pendingId: notesPendingId,
                  },
                });
                if (direct.ok) {
                  recovered = {
                    status: "finalized",
                    pendingId: notesPendingId,
                    paymentId: razorpayPaymentId,
                  };
                }
              }
              await markWebhookProcessed(db, eventId);
              await logPaymentEvent(db, {
                eventType:
                  recovered.status === "finalized" || recovered.status === "already_finalized"
                    ? "WEBHOOK_HANDLED_OK"
                    : "WEBHOOK_HANDLER_FAILED",
                source: "webhook",
                razorpayPaymentId,
                razorpayOrderId: notesOrderId || undefined,
                payload: {
                  event,
                  eventId,
                  handler: "food_checkout_qr_payment_captured",
                  recovered: recovered.status,
                  notesPendingId: notesPendingId || null,
                  durationMs: Date.now() - startedAtMs,
                },
              });
              if (recovered.status === "finalized" || recovered.status === "already_finalized") {
                if (notesOrderId) {
                  notifyCustomerPaymentSettled({
                    razorpayOrderId: notesOrderId,
                    status: "SUCCESS",
                  });
                }
              }
              return reply.send({
                ok:
                  recovered.status === "finalized" ||
                  recovered.status === "already_finalized",
                handler: "food_checkout_qr_payment_captured",
              });
            } catch (err) {
              await logPaymentEvent(db, {
                eventType: "WEBHOOK_HANDLER_FAILED",
                source: "webhook",
                razorpayPaymentId,
                failureMessage: (err as Error)?.message ?? "unknown",
                payload: { event, eventId, handler: "food_checkout_qr_payment_captured" },
              });
              return reply.send({ ok: false, handler: "food_checkout_qr_payment_captured" });
            }
          }

          // Rider-presented ride / parcel QR. Razorpay sends payment.captured within
          // seconds of the scan (qr_code.credited is not always subscribed) with no
          // order_id — only the QR's notes (orderRef + purpose). Finalize right here
          // so both apps update immediately instead of waiting for the reconciler.
          const qrPurpose = String(notes.purpose ?? "").trim();
          if (!razorpayOrderId && (qrPurpose === "ride_fare_collect" || qrPurpose === "parcel_fare_collect")) {
            const { finalizeQrFromCapturedPaymentWebhook } = await import("../../lib/online-qr-capture.js");
            try {
              const res = await finalizeQrFromCapturedPaymentWebhook({
                orderRef: String(notes.orderRef ?? ""),
                purpose: qrPurpose,
                razorpayPaymentId,
              });
              await markWebhookProcessed(db, eventId);
              await logPaymentEvent(db, {
                eventType: "WEBHOOK_HANDLED_OK",
                source: "webhook",
                razorpayPaymentId,
                orderId: res.orderId,
                payload: {
                  event,
                  eventId,
                  handler: "online_qr_payment_captured",
                  qrId: res.qrId,
                  service: res.source,
                  alreadyDone: res.alreadyDone,
                  durationMs: Date.now() - startedAtMs,
                },
              });
              return reply.send({ ok: true, handler: "online_qr_payment_captured" });
            } catch (err) {
              const failStatus = Number((err as { statusCode?: number })?.statusCode ?? 500);
              await logPaymentEvent(db, {
                eventType: "WEBHOOK_HANDLER_FAILED",
                source: "webhook",
                razorpayPaymentId,
                failureMessage: (err as Error)?.message ?? "unknown",
                payload: {
                  event,
                  eventId,
                  handler: "online_qr_payment_captured",
                  orderRef: String(notes.orderRef ?? ""),
                  failStatus,
                  durationMs: Date.now() - startedAtMs,
                },
              });
              if (failStatus >= 500) throw err; // Razorpay redelivers; reconciler retries
              await markWebhookProcessed(db, eventId);
              return reply.send({ ok: false, handler: "online_qr_payment_captured" });
            }
          }

          if (!razorpayOrderId) {
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_REJECTED_INVALID_PAYLOAD",
              source: "webhook",
              payload: {
                event,
                eventId,
                reason: "missing order_id",
                notesSource: notesSource || null,
                durationMs: Date.now() - startedAtMs,
              },
            });
            return reply.status(400).send({ error: "invalid_payload" });
          }

          // Merchant-subscription safety net — when the order was created for a
          // merchant plan (notes.merchant_store_pk is set by createMerchantSubscription
          // PaymentOrder), route to the merchant-sub activation. This covers the
          // "app crashed / phone died between capture and verify-payment" case
          // where the client never confirms the payment. Idempotent — a no-op
          // if the client already called verify-payment.
          if (notes && (notes.merchant_store_pk ?? notes.merchantStorePk)) {
            const { activateMerchantSubscriptionFromWebhook } = await import(
              "../merchant-partner/merchant-subscription.service.js"
            );
            const activation = await activateMerchantSubscriptionFromWebhook({
              razorpayOrderId,
              razorpayPaymentId,
              notes,
            });
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: activation.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayOrderId,
              razorpayPaymentId,
              payload: {
                event,
                eventId,
                handler: "merchant_subscription",
                ok: activation.ok,
                subscriptionId: activation.ok ? activation.subscriptionId : null,
                idempotent: activation.ok ? activation.idempotent : null,
                errorCode: activation.ok ? null : activation.code,
                errorMessage: activation.ok ? null : activation.message,
                durationMs: Date.now() - startedAtMs,
              },
            });
            // ALWAYS 200 so Razorpay stops retrying — the error is logged for ops.
            return reply.send({ ok: activation.ok, handler: "merchant_subscription" });
          }

          // Rider negative-wallet settlement safety net — orders created with
          // notes.type = "rider_negative_wallet_recovery". Covers "app died / lost
          // network between capture and verify-payment": the money is captured but
          // the client never confirmed. Idempotent with the client verify path
          // (shared wallet-row-locked settle keyed on razorpay_payment_id).
          if (notes && String(notes.type ?? "") === "rider_negative_wallet_recovery") {
            const { finalizeRiderWalletPaymentFromWebhook } = await import(
              "../../lib/rider-penalty-payment.service.js"
            );
            const settle = await finalizeRiderWalletPaymentFromWebhook({
              razorpayOrderId,
              razorpayPaymentId,
              amountPaise: Number(paymentEntity?.amount ?? 0) || undefined,
              notes,
            });
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: settle.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayOrderId,
              razorpayPaymentId,
              payload: {
                event,
                eventId,
                handler: "rider_negative_wallet",
                ok: settle.ok,
                idempotent: settle.ok ? settle.idempotent : null,
                creditedAmount: settle.ok ? settle.creditedAmount : null,
                errorCode: settle.ok ? null : settle.error,
                durationMs: Date.now() - startedAtMs,
              },
            });
            // ALWAYS 200 so Razorpay stops retrying — the error is logged for ops.
            return reply.send({ ok: settle.ok, handler: "rider_negative_wallet" });
          }

          // Rider onboarding-fee safety net — orders created with
          // notes.type = "onboarding_fee". Covers "app died / lost network
          // between capture and /onboarding/verify": the fee is captured but the
          // client never confirmed. Idempotent with the client verify path
          // (shared status='completed' guard keyed on the onboarding row).
          if (notes && String(notes.type ?? "") === "onboarding_fee") {
            const { finalizeOnboardingPaymentFromWebhook } = await import(
              "../../lib/rider-onboarding-payment.service.js"
            );
            const ob = await finalizeOnboardingPaymentFromWebhook({
              razorpayOrderId,
              razorpayPaymentId,
              amountPaise: Number(paymentEntity?.amount ?? 0) || undefined,
              notes: { ...notes, method: paymentEntity?.method },
              source: "webhook",
            });
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: ob.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayOrderId,
              razorpayPaymentId,
              payload: {
                event,
                eventId,
                handler: "rider_onboarding",
                ok: ob.ok,
                idempotent: ob.ok ? ob.idempotent : null,
                activated: ob.ok ? ob.activated : null,
                errorCode: ob.ok ? null : ob.code,
                durationMs: Date.now() - startedAtMs,
              },
            });
            // ALWAYS 200 so Razorpay stops retrying — the error is logged for ops.
            return reply.send({ ok: ob.ok, handler: "rider_onboarding" });
          }

          // GatiCash wallet top-up safety net — notes.purpose = "wallet_topup".
          // Credits the wallet server-side via the same idempotent RPC the client
          // /wallet/topup/confirm uses, when that callback was lost.
          if (notes && String(notes.purpose ?? "") === "wallet_topup") {
            const { settleWalletTopupFromGateway } = await import(
              "../../lib/wallet-topup-payment.service.js"
            );
            const wt = await settleWalletTopupFromGateway({
              razorpayOrderId,
              razorpayPaymentId,
              source: "webhook",
            });
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: wt.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayOrderId,
              razorpayPaymentId,
              payload: {
                event,
                eventId,
                handler: "wallet_topup",
                ok: wt.ok,
                idempotent: wt.ok ? wt.idempotent : null,
                errorCode: wt.ok ? null : wt.code,
                durationMs: Date.now() - startedAtMs,
              },
            });
            return reply.send({ ok: wt.ok, handler: "wallet_topup" });
          }

          // Notes-anchored flows (customer subscription, rider subscription,
          // rider subscription dues) — previously client-verify-only. One generic
          // dispatch validates the captured amount against the anchor, then calls
          // the flow's own idempotent verify. Covers "app died before verify".
          {
            const anchoredType = String(notes?.type ?? "");
            const { isAnchoredPaymentType, handleAnchoredPaymentCaptured } = await import(
              "../../lib/payment/anchored-payment-recovery.js"
            );
            if (isAnchoredPaymentType(anchoredType)) {
              const ap = await handleAnchoredPaymentCaptured({
                notesType: anchoredType,
                razorpayOrderId,
                razorpayPaymentId,
                capturedPaise: Number(paymentEntity?.amount ?? 0) || undefined,
                notes: (notes ?? {}) as Record<string, unknown>,
                source: "webhook",
              });
              await markWebhookProcessed(db, eventId);
              await logPaymentEvent(db, {
                eventType: ap.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
                source: "webhook",
                razorpayOrderId,
                razorpayPaymentId,
                payload: {
                  event,
                  eventId,
                  handler: anchoredType,
                  ok: ap.ok,
                  errorCode: ap.ok ? null : ap.code,
                  durationMs: Date.now() - startedAtMs,
                },
              });
              return reply.send({ ok: ap.ok, handler: anchoredType });
            }
          }

          // Direct-online person-ride fare safety net — orders created with
          // notes.purpose = "ride_fare". Covers "app died between capture and the
          // ride-fare-payment callback". Idempotent with the client callback +
          // reconciler (shared canonical finalizer, order row-locked).
          if (notes && String(notes.purpose ?? "") === "ride_fare") {
            const { finalizeRideFarePaymentFromWebhook } = await import(
              "../rides/ride-payment.service.js"
            );
            const rf = await finalizeRideFarePaymentFromWebhook({
              razorpayOrderId,
              razorpayPaymentId,
              amountPaise: Number(paymentEntity?.amount ?? 0) || undefined,
              notes,
              source: "webhook",
            });
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: rf.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayOrderId,
              razorpayPaymentId,
              payload: {
                event,
                eventId,
                handler: "ride_fare",
                ok: rf.ok,
                idempotent: rf.ok ? rf.idempotent : null,
                errorCode: rf.ok ? null : rf.code,
                durationMs: Date.now() - startedAtMs,
              },
            });
            // ALWAYS 200 so Razorpay stops retrying — errors are logged for ops.
            return reply.send({ ok: rf.ok, handler: "ride_fare" });
          }

          // In-app parcel fare — same safety net as ride_fare for a capture whose
          // client callback never arrived.
          if (notes && String(notes.purpose ?? "") === "parcel_fare") {
            const { finalizeParcelFarePaymentFromWebhook } = await import(
              "../parcel/parcel-fare-payment.service.js"
            );
            const pf = await finalizeParcelFarePaymentFromWebhook({
              razorpayOrderId,
              razorpayPaymentId,
              notes,
              source: "webhook",
            });
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: pf.ok ? "WEBHOOK_HANDLED_OK" : "WEBHOOK_HANDLER_FAILED",
              source: "webhook",
              razorpayOrderId,
              razorpayPaymentId,
              payload: {
                event,
                eventId,
                handler: "parcel_fare",
                ok: pf.ok,
                idempotent: pf.ok ? pf.idempotent : null,
                errorCode: pf.ok ? null : pf.code,
                durationMs: Date.now() - startedAtMs,
              },
            });
            return reply.send({ ok: pf.ok, handler: "parcel_fare" });
          }

          let result = await finalizePendingOrderFromWebhook(db, {
            razorpayOrderId,
            razorpayPaymentId,
            paymentMethod: String(paymentEntity?.method ?? "online"),
            pendingIdHint: notesPendingId || null,
            gatewayPayload: {
              verifiedBy: "razorpay_webhook",
              event,
              payload: payloadObject,
              pendingId: notesPendingId || undefined,
            },
          });
          // Safety net: Scan-QR capture may land on the QR entity while Orders
          // API truth is empty — recover via QR payments list.
          if (!result.ok && (notesSource === "food_checkout_qr" || notesPendingId)) {
            try {
              const { tryRecoverFoodCheckoutQrForPending } = await import(
                "./food-checkout-qr-recover.js"
              );
              const recovered = await tryRecoverFoodCheckoutQrForPending({
                pendingId: notesPendingId || null,
                razorpayOrderId,
                via: "payment_captured_fallback_qr_recover",
              });
              if (
                recovered.status === "finalized" ||
                recovered.status === "already_finalized"
              ) {
                result = { ok: true };
              }
            } catch {
              /* keep original result */
            }
          }
          await markWebhookProcessed(db, eventId);
          await logPaymentEvent(db, {
            eventType: "WEBHOOK_HANDLED_OK",
            source: "webhook",
            razorpayOrderId,
            razorpayPaymentId,
            payload: { event, eventId, finalizedOk: result.ok, finalizeCode: result.code ?? null, durationMs: Date.now() - startedAtMs },
          });
          if (result.ok) {
            notifyCustomerPaymentSettled({
              razorpayOrderId,
              status: "SUCCESS",
            });
          }
          return reply.send({ ok: result.ok });
        }

        if (event === "payment.failed") {
          const paymentEntity = extractEntity("payment");
          const razorpayOrderId = String(paymentEntity?.order_id ?? "");
          const razorpayPaymentId = String(paymentEntity?.id ?? "") || null;
          const failureCode = String(paymentEntity?.error_code ?? "PAYMENT_FAILED");
          const failureMessage = String(
            paymentEntity?.error_description ??
              paymentEntity?.error_reason ??
              "Payment failed at gateway."
          );
          const failedNotes = (paymentEntity?.notes ?? {}) as Record<string, unknown>;
          const failedPurpose = String(failedNotes.purpose ?? "").trim();
          if (!razorpayOrderId && (failedPurpose === "ride_fare_collect" || failedPurpose === "parcel_fare_collect")) {
            // A failed scan on a rider QR: the QR stays open, the customer can retry;
            // the rider app sees "failed" from the status check. Ack (no 24 h retries).
            await markWebhookProcessed(db, eventId);
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_HANDLED_OK",
              source: "webhook",
              razorpayPaymentId: razorpayPaymentId ?? undefined,
              orderId: String(failedNotes.orderRef ?? "") || undefined,
              failureCode,
              failureMessage,
              payload: { event, eventId, handler: "online_qr_payment_failed", durationMs: Date.now() - startedAtMs },
            });
            return reply.send({ ok: true, handler: "online_qr_payment_failed" });
          }
          if (!razorpayOrderId) {
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_REJECTED_INVALID_PAYLOAD",
              source: "webhook",
              payload: { event, eventId, reason: "missing order_id", durationMs: Date.now() - startedAtMs },
            });
            return reply.status(400).send({ error: "invalid_payload" });
          }

          // A failed attempt must not wipe a Scan-QR capture on the same order.
          try {
            const { tryRecoverFoodCheckoutQrForPending } = await import(
              "./food-checkout-qr-recover.js"
            );
            const qrRecover = await tryRecoverFoodCheckoutQrForPending({
              razorpayOrderId,
              via: "payment_failed_webhook",
            });
            if (qrRecover.status === "finalized" || qrRecover.status === "already_finalized") {
              await markWebhookProcessed(db, eventId);
              await logPaymentEvent(db, {
                eventType: "WEBHOOK_FAILED_IGNORED_QR_CAPTURED",
                source: "webhook",
                razorpayOrderId,
                razorpayPaymentId,
                payload: { event, eventId, qrRecover: qrRecover.status },
              });
              return reply.send({ ok: true, ignored: "qr_captured" });
            }
          } catch {
            /* continue to fail path */
          }

          await markPendingOrderFailedFromWebhook(db, {
            razorpayOrderId,
            razorpayPaymentId,
            failureCode,
            failureMessage,
            gatewayPayload: { verifiedBy: "razorpay_webhook", event, payload: payloadObject },
          });
          await markWebhookProcessed(db, eventId);
          await logPaymentEvent(db, {
            eventType: "WEBHOOK_HANDLED_OK",
            source: "webhook",
            razorpayOrderId,
            razorpayPaymentId,
            failureCode,
            failureMessage,
            payload: { event, eventId, durationMs: Date.now() - startedAtMs },
          });
          // Instant customer push (pending_orders — order not yet in orders_core).
          notifyCustomerPaymentSettled({
            razorpayOrderId,
            status: "FAILED",
            reason: failureMessage,
          });
          return reply.send({ ok: true });
        }

        if (event === "refund.created" || event === "refund.processed" || event === "refund.failed") {
          const refundEntity = extractEntity("refund");
          const razorpayPaymentId = String(refundEntity?.payment_id ?? "");
          const refundId = String(refundEntity?.id ?? "");
          const refundStatus = refundEntity?.status != null ? String(refundEntity.status) : null;
          if (!razorpayPaymentId || !refundId) {
            await logPaymentEvent(db, {
              eventType: "WEBHOOK_REJECTED_INVALID_PAYLOAD",
              source: "webhook",
              payload: { event, eventId, reason: "missing refund payment_id or id", durationMs: Date.now() - startedAtMs },
            });
            return reply.status(400).send({ error: "invalid_payload" });
          }
          await applyRefundWebhook(db, {
            eventType: event,
            razorpayPaymentId,
            refundId,
            refundStatus,
            gatewayPayload: { verifiedBy: "razorpay_webhook", event, payload: payloadObject },
          });

          // Ride / parcel paid online and already settled: the rider has been paid,
          // so flag the settlement for an admin adjustment instead of reversing it.
          if (event === "refund.processed") {
            try {
              const { flagSettlementsForRefund } = await import(
                "../../lib/postpaid-settlement-posting.js"
              );
              await flagSettlementsForRefund({
                razorpayPaymentId,
                refundId,
                amountPaise: Number.isFinite(Number(refundEntity?.amount))
                  ? Number(refundEntity?.amount)
                  : null,
              });
            } catch (err) {
              console.warn(
                "[razorpay webhook] settlement refund flag failed:",
                (err as Error)?.message ?? err
              );
            }
          }

          // Onboarding-fee refund reflection: match by razorpay payment id
          // against onboarding_payments.payment_id (set at verify). Keeps the
          // rider onboarding payment status in sync whether the refund was
          // triggered by our admin action or directly in the Razorpay dashboard.
          try {
            const obRows = await db
              .select()
              .from(onboardingPayments)
              .where(eq(onboardingPayments.paymentId, razorpayPaymentId))
              .limit(1);
            const ob = obRows[0];
            if (ob) {
              const meta = (ob.metadata ?? {}) as Record<string, unknown>;
              const totalPaise = Math.round(Number(ob.amount) * 100);
              const refundedPaise = Number(refundEntity?.amount ?? 0);
              const isPartial = refundedPaise > 0 && refundedPaise < totalPaise;
              // onboarding_payments.status has no "partially_refunded" — mark
              // "refunded" and record the partial flag/amount in metadata.
              const nextStatus =
                event === "refund.processed" ? "refunded" : ob.status;
              await db
                .update(onboardingPayments)
                .set({
                  status: nextStatus,
                  updatedAt: new Date(),
                  metadata: {
                    ...meta,
                    refundId,
                    refundStatus,
                    refundedAmountPaise: refundedPaise || meta.refundedAmountPaise,
                    refundPartial: isPartial,
                    refundEvent: event,
                    refundUpdatedAt: new Date().toISOString(),
                  },
                })
                .where(eq(onboardingPayments.id, ob.id));
              await logPaymentEvent(db, {
                eventType:
                  event === "refund.processed"
                    ? "ONBOARDING_REFUND_PROCESSED"
                    : event === "refund.failed"
                      ? "ONBOARDING_REFUND_FAILED"
                      : "ONBOARDING_REFUND_CREATED",
                source: "webhook",
                razorpayPaymentId,
                payload: { refundId, refundStatus, riderId: ob.riderId, refundedPaise, ts: Date.now() },
              });
            }
          } catch (err) {
            req.log.warn({ err }, "onboarding refund webhook reflection failed");
          }

          // Also try the merchant-subscription refund handler — idempotent and
          // scoped (matches by payment_gateway_id in subscription_payments). If
          // this refund was for a customer order, this is a no-op (matched=false).
          // Only run the confirmation on "processed" — created/failed do not
          // mean money has moved yet.
          let merchantSubMatched = false;
          if (event === "refund.processed") {
            try {
              const { handleMerchantSubscriptionRefundWebhook } = await import(
                "../merchant-partner/merchant-subscription.service.js"
              );
              const r = await handleMerchantSubscriptionRefundWebhook({
                razorpayPaymentId,
                razorpayRefundId: refundId,
              });
              merchantSubMatched = r.matched;
            } catch (err) {
              // Don't block the customer-order refund path if the merchant-sub
              // handler blows up — log and continue.
              req.log.warn({ err }, "merchant subscription refund webhook handler failed");
            }
          }

          await markWebhookProcessed(db, eventId);
          await logPaymentEvent(db, {
            eventType: "WEBHOOK_HANDLED_OK",
            source: "webhook",
            razorpayPaymentId,
            payload: { event, eventId, refundId, refundStatus, merchantSubMatched, durationMs: Date.now() - startedAtMs },
          });
          return reply.send({ ok: true, merchantSubMatched });
        }

        // Unhandled event type: ack + keep for audit.
        await logPaymentEvent(db, {
          eventType: "WEBHOOK_UNHANDLED",
          source: "webhook",
          payload: { event, eventId, payload: payloadObject, durationMs: Date.now() - startedAtMs },
        });
        await markWebhookProcessed(db, eventId);
        return reply.send({ ok: true, ignored: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : "webhook_processing_failed";
        req.log.error({ err: error, event, eventId }, "razorpay webhook processing failed");
        if (eventId) {
          try {
            await db
              .update(paymentWebhookEvents)
              .set({ processingError: message })
              .where(eq(paymentWebhookEvents.eventId, eventId));
          } catch {
            // ignore; we already logged upstream
          }
        }
        await logPaymentEvent(db, {
          eventType: "WEBHOOK_HANDLER_ERROR",
          source: "webhook",
          failureMessage: message,
          payload: { event, eventId, durationMs: Date.now() - startedAtMs },
        });
        // Respond 500 so Razorpay retries (transient failures should recover).
        return reply.status(500).send({ ok: false, error: message });
      }
    }
  );

  // Helper: flip `processed_at` so ops can tell what we actually processed.
  async function markWebhookProcessed(db: ReturnType<typeof getDb>, eventId: string | null | undefined) {
    if (!eventId) return;
    try {
      await db
        .update(paymentWebhookEvents)
        .set({ processedAt: new Date() })
        .where(eq(paymentWebhookEvents.eventId, eventId));
    } catch {
      /* best-effort */
    }
  }

  await app.register(auth, { required: true });

  // Create Razorpay order for food/checkout (amount in paise). Returns orderId + key for client checkout.
  app.post(
    "/create-order",
    {
      schema: {
        // nonnegative, not positive: a fully GatiCash-covered order legitimately has 0 to
        // charge. Zod rejecting it produced an opaque `internal_error` at checkout, so the
        // handler now answers with an actionable code instead.
        body: z.object({
          amount: z.number().int().nonnegative(), // in paise (₹100 = 10000)
          currency: z.string().max(4).optional().default("INR"),
          receipt: z.string().max(64).optional(),
          pendingId: z.string().max(100).optional(),
          // Direct-online person-ride fare: the backend computes the authoritative
          // amount + durably anchors the attempt (RIDE_FARE_PAYMENT_INITIATED) so a
          // captured fare is recoverable if the client callback is lost.
          purpose: z.enum(["ride_fare", "parcel_fare", "checkout_qr"]).optional(),
          businessOrderId: z.string().max(64).optional(),
          /** parcel_fare only: GatiCash the customer applies; the gateway charges the rest. */
          gatiCashAmount: z.number().nonnegative().optional(),
        }),
        response: {
          200: z.object({
            orderId: z.string(),
            keyId: z.string(),
            amount: z.number(),
            currency: z.string(),
          }),
          400: z.object({ error: z.string(), message: z.string() }),
          503: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const { amount, currency, receipt, pendingId, purpose, businessOrderId, gatiCashAmount } =
        req.body as {
          amount: number;
          currency?: string;
          receipt?: string;
          pendingId?: string;
          purpose?: "ride_fare" | "parcel_fare" | "checkout_qr";
          businessOrderId?: string;
          gatiCashAmount?: number;
        };
      const env = getEnv();

      // Direct-online person-ride fare: delegate to the ride service, which
      // computes the authoritative payable, mints the gateway order with
      // deterministic notes, and writes the RIDE_FARE_PAYMENT_INITIATED anchor.
      if (purpose === "ride_fare") {
        const customerSub = req.auth?.sub;
        if (!customerSub || req.auth?.role !== "customer") {
          return reply.status(400).send({ error: "CUSTOMER_REQUIRED", message: "Customer account required." });
        }
        if (!businessOrderId) {
          return reply.status(400).send({ error: "ORDER_REQUIRED", message: "businessOrderId is required for ride_fare." });
        }
        const { createRideFarePaymentOrder } = await import("../rides/ride-payment.service.js");
        const res = await createRideFarePaymentOrder({ customerSub, orderRef: businessOrderId });
        if (!res.ok) {
          return reply.status((res.statusCode as 400) ?? 400).send({ error: res.code, message: res.message });
        }
        return { orderId: res.orderId, keyId: res.keyId, amount: res.amount, currency: res.currency };
      }

      // In-app parcel fare: server-computed amount + PARCEL_FARE_PAYMENT_INITIATED anchor.
      if (purpose === "parcel_fare") {
        const customerSub = req.auth?.sub;
        if (!customerSub || req.auth?.role !== "customer") {
          return reply.status(400).send({ error: "CUSTOMER_REQUIRED", message: "Customer account required." });
        }
        if (!businessOrderId) {
          return reply.status(400).send({ error: "ORDER_REQUIRED", message: "businessOrderId is required for parcel_fare." });
        }
        const { createParcelFarePaymentOrder } = await import("../parcel/parcel-fare-payment.service.js");
        const res = await createParcelFarePaymentOrder({
          customerSub,
          orderRef: businessOrderId,
          gatiCashAmount,
        });
        if (!res.ok) {
          return reply.status((res.statusCode as 400) ?? 400).send({ error: res.code, message: res.message });
        }
        return { orderId: res.orderId, keyId: res.keyId, amount: res.amount, currency: res.currency };
      }

      // Nothing to charge — there is no gateway order to mint. The client should place this
      // order through POST /v1/orders/finalize-wallet, which settles it off the wallet ledger.
      if (amount <= 0) {
        return reply.status(400).send({
          error: "ZERO_PAYABLE_NO_GATEWAY_ORDER",
          message:
            "Nothing left to pay on this order. It settles from your GatiCash balance — no online payment needed.",
        });
      }

      // Scan QR Code always needs a real Razorpay Orders API id so webhook
      // finalize can bind qr_code.credited → pending_orders. Never mint dummy_*.
      const requireLiveGateway = purpose === "checkout_qr";
      const hasRazorpayKeys = Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
      if (requireLiveGateway && !hasRazorpayKeys) {
        return reply.status(503).send({
          error: "RAZORPAY_NOT_CONFIGURED",
          message: "Scan QR Code requires Razorpay API credentials on the server.",
        });
      }

      // Dummy mode: bypass Razorpay entirely. Returns synthetic order/key IDs
      // that the customer app recognizes (keyId starting with "dummy_") and
      // renders the Simulate Success / Failure sheet. The pending row still
      // gets razorpayOrderId set so the existing finalize flow + reconciler
      // continue to work unchanged. Skipped for checkout_qr (real QR only).
      const dummyModeActive =
        !requireLiveGateway &&
        (env.PAYMENT_DUMMY_MODE || !hasRazorpayKeys);

      if (dummyModeActive) {
        if (!env.PAYMENT_DUMMY_MODE && env.NODE_ENV !== "development") {
          // In production without PAYMENT_DUMMY_MODE, missing Razorpay keys is fatal.
          throw new Error("Razorpay is not configured");
        }
        const orderId = `dummy_${ulid()}`;
        if (pendingId) {
          await markPendingOrderPaymentStarted(getDb(), {
            pendingId,
            razorpayOrderId: orderId,
          });
        }
        return {
          orderId,
          keyId: "dummy_key",
          amount,
          currency: currency ?? "INR",
        };
      }

      const order = await createRazorpayOrder({
        amount,
        currency: currency ?? "INR",
        receipt: receipt ?? pendingId ?? `food_${Date.now()}`,
        notes: pendingId
          ? {
              pending_id: pendingId,
              ...(requireLiveGateway ? { source: "food_checkout_qr" } : {}),
            }
          : requireLiveGateway
            ? { source: "food_checkout_qr" }
            : {},
      });
      if (pendingId) {
        await markPendingOrderPaymentStarted(getDb(), {
          pendingId,
          razorpayOrderId: order.id,
        });
      }
      return {
        orderId: order.id,
        keyId: env.RAZORPAY_KEY_ID!,
        amount: order.amount,
        currency: order.currency,
      };
    }
  );

  const payMethodItemSchema = z.object({
    id: z.string(),
    label: z.string(),
    method: z.enum(["upi", "card", "wallet", "netbanking"]),
    action: z.enum(["pay", "add"]),
    logoKey: z.string(),
    upiApp: z.string().optional(),
    wallet: z.string().optional(),
    upiFlow: z.enum(["intent", "qr", "collect"]).optional(),
  });

  /**
   * Enabled Razorpay methods for this account (UPI apps, cards, wallets).
   * Dummy / missing keys return the same curated India catalog the checkout
   * sheet uses in local PAYMENT_DUMMY_MODE.
   */
  app.get(
    "/methods",
    {
      schema: {
        response: {
          200: z.object({
            dummy: z.boolean(),
            sections: z.array(
              z.object({
                id: z.string(),
                title: z.string(),
                items: z.array(payMethodItemSchema),
              })
            ),
          }),
        },
      },
    },
    async () => {
      const env = getEnv();
      const dummyModeActive =
        env.PAYMENT_DUMMY_MODE ||
        !env.RAZORPAY_KEY_ID ||
        !env.RAZORPAY_KEY_SECRET;

      if (dummyModeActive) {
        return defaultCheckoutPayMethods(true);
      }

      try {
        const raw = await fetchRazorpayAccountMethods();
        const mapped = mapRazorpayMethodsPayload(raw, false);
        app.log.info(
          {
            razorpay: summarizeRazorpayMethodsPayload(raw),
            sections: mapped.sections.map((s) => ({
              id: s.id,
              items: s.items.map((i) => i.id),
            })),
          },
          "razorpay methods mapped for checkout sheet"
        );
        return mapped;
      } catch (err) {
        app.log.warn({ err }, "Razorpay methods fetch failed");
        return { dummy: false, sections: [] };
      }
    }
  );

  /**
   * Food checkout — Scan QR Code (REAL Razorpay only).
   * Mobile Standard Checkout hides UPI QR under ~485px width, so we mint a
   * Razorpay upi_qr via POST /v1/payments/qr_codes and return the gateway
   * `image_url`. Settlement is webhook-only (`qr_code.credited` →
   * finalizePendingOrderFromWebhook). Never mint local/dummy QR images.
   *
   * Auth: JWT is required by `await app.register(auth, { required: true })`
   * above. Do not pass the `auth` plugin itself as `preHandler` (it is a
   * Fastify plugin, not a hook handler). Customer role is re-checked here.
   */
  app.post(
    "/checkout-qr",
    {
      schema: {
        body: z.object({
          pendingId: z.string().min(1).max(100),
          razorpayOrderId: z.string().min(1).max(80),
          amountPaise: z.number().int().positive(),
        }),
        response: {
          200: z.object({
            qrId: z.string(),
            imageUrl: z.string().url(),
            expiresAt: z.number().int(),
            amountPaise: z.number().int(),
            currency: z.literal("INR"),
            status: z.string(),
          }),
          400: z.object({ error: z.string(), message: z.string() }),
          401: z.object({ error: z.string(), message: z.string() }),
          403: z.object({ error: z.string(), message: z.string() }),
          502: z.object({ error: z.string(), message: z.string() }),
          503: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const env = getEnv();
      if (!req.auth?.sub || req.auth.role !== "customer") {
        return reply.status(401).send({
          error: "UNAUTHORIZED",
          message: "Sign in to pay with Scan QR Code.",
        });
      }
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
        return reply.status(503).send({
          error: "RAZORPAY_NOT_CONFIGURED",
          message: "Scan QR Code requires Razorpay API credentials on the server.",
        });
      }

      const customerPk = await resolveCustomerPkForRequest(req.auth, req);
      if (customerPk === null) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: "Sign in to pay.",
        });
      }

      const { pendingId, razorpayOrderId, amountPaise } = req.body as {
        pendingId: string;
        razorpayOrderId: string;
        amountPaise: number;
      };

      if (
        razorpayOrderId.startsWith("dummy_") ||
        razorpayOrderId.startsWith("order_dummy")
      ) {
        return reply.status(400).send({
          error: "LIVE_ORDER_REQUIRED",
          message: "Scan QR Code needs a live Razorpay order. Retry checkout.",
        });
      }

      const db = getDb();
      const [pending] = await db
        .select({
          pendingId: pendingOrders.pendingId,
          customerId: pendingOrders.customerId,
          grandTotal: pendingOrders.grandTotal,
          gatiCashApplied: pendingOrders.gatiCashApplied,
          razorpayOrderId: pendingOrders.razorpayOrderId,
          paymentState: pendingOrders.paymentState,
          finalizedOrderId: pendingOrders.finalizedOrderId,
        })
        .from(pendingOrders)
        .where(
          and(eq(pendingOrders.pendingId, pendingId), eq(pendingOrders.customerId, customerPk))
        )
        .limit(1);

      if (!pending) {
        return reply.status(400).send({
          error: "PENDING_NOT_FOUND",
          message: "Checkout session expired. Please try again.",
        });
      }
      if (pending.finalizedOrderId || String(pending.paymentState ?? "").toUpperCase() === "PAID") {
        return reply.status(400).send({
          error: "ALREADY_PAID",
          message: "This order is already paid.",
        });
      }

      const grand = Number(pending.grandTotal ?? 0);
      const gati = Number(pending.gatiCashApplied ?? 0);
      const pendingPaise = Math.round(Math.max(0, grand - gati) * 100);
      if (pendingPaise > 0 && Math.abs(pendingPaise - amountPaise) > 1) {
        return reply.status(400).send({
          error: "AMOUNT_MISMATCH",
          message: "Payment amount no longer matches your bill.",
        });
      }
      if (
        pending.razorpayOrderId &&
        String(pending.razorpayOrderId) !== razorpayOrderId
      ) {
        return reply.status(400).send({
          error: "ORDER_MISMATCH",
          message: "Payment session mismatch. Please retry checkout.",
        });
      }

      const closeBy = Math.floor(Date.now() / 1000) + 15 * 60;
      let qr: Awaited<ReturnType<typeof createRazorpayQrCode>>;
      try {
        qr = await createRazorpayQrCode({
          amountPaise,
          name: "GatiMitra",
          description: `Food order ${pendingId}`,
          closeBy,
          notes: {
            source: "food_checkout_qr",
            pending_id: pendingId,
            razorpay_order_id: razorpayOrderId,
            customer_id: String(customerPk),
          },
        });
      } catch (err) {
        const rawStatus = Number((err as { statusCode?: number })?.statusCode ?? 502);
        const code = String((err as { code?: string })?.code ?? "QR_CREATE_FAILED");
        const message =
          rawStatus === 400
            ? ((err as Error)?.message || "Could not create QR for this amount.")
            : "Razorpay could not create a QR Code. Please try again or use another UPI method.";
        const statusCode: 400 | 502 | 503 =
          rawStatus === 400 ? 400 : rawStatus === 401 || rawStatus === 403 || rawStatus === 503 ? 503 : 502;
        console.warn(
          "[checkout-qr] Razorpay create failed",
          JSON.stringify({ pendingId, amountPaise, code, statusCode, rawStatus })
        );
        return reply.status(statusCode).send({
          error: code,
          message,
        });
      }

      const imageUrl = String(qr.image_url ?? "").trim();
      if (!qr.id || !imageUrl || !/^https?:\/\//i.test(imageUrl)) {
        return reply.status(502).send({
          error: "QR_INVALID_RESPONSE",
          message: "Razorpay returned an incomplete QR Code. Please retry.",
        });
      }

      const expiresAt =
        typeof qr.close_by === "number" && qr.close_by > 0 ? qr.close_by : closeBy;

      // orderId stays null until finalize — FK points at orders_core, not pending_id.
      const { ordersCorePayments } = await import("../../db/schema.js");
      await db.insert(ordersCorePayments).values({
        orderId: null,
        paymentGateway: "razorpay",
        paymentMethod: "upi_qr",
        transactionId: qr.id,
        amount: String((amountPaise / 100).toFixed(2)),
        currency: "INR",
        paymentStatus: "INITIATED",
        gatewayResponse: {
          source: "food_checkout_qr",
          qrId: qr.id,
          imageUrl,
          pendingId,
          razorpayOrderId,
          amountPaise,
          currency: "INR",
          closeBy: expiresAt,
          usage: qr.usage,
          status: qr.status,
          paymentAmount: qr.payment_amount,
        },
      });

      // Transactions MODE column reads pending_orders.payment_method.
      try {
        await db
          .update(pendingOrders)
          .set({ paymentMethod: "upi_qr", updatedAt: new Date() })
          .where(eq(pendingOrders.pendingId, pendingId));
      } catch {
        /* non-fatal */
      }

      return {
        qrId: qr.id,
        imageUrl,
        expiresAt,
        amountPaise: Number(qr.payment_amount ?? amountPaise),
        currency: "INR" as const,
        status: String(qr.status ?? "active"),
      };
    }
  );

  /**
   * Mint a UPI Intent URL for an existing Razorpay order so the customer app
   * can open PhonePe / GPay / Paytm via upi:// (Expo Go cannot use the native SDK).
   */
  app.post(
    "/upi-intent",
    {
      schema: {
        body: z.object({
          orderId: z.string().min(1).max(80),
          amountPaise: z.number().int().positive(),
          contact: z.string().min(10).max(20),
          email: z.string().email().max(120).optional(),
          pendingId: z.string().max(100).optional(),
        }),
        response: {
          200: z.object({
            intentUrl: z.string().nullable(),
            paymentId: z.string().nullable(),
          }),
          400: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const env = getEnv();
      const dummyModeActive =
        env.PAYMENT_DUMMY_MODE ||
        !env.RAZORPAY_KEY_ID ||
        !env.RAZORPAY_KEY_SECRET;
      if (dummyModeActive) {
        return reply.status(400).send({
          error: "DUMMY_MODE",
          message: "UPI intent is not used in dummy payment mode.",
        });
      }

      const { orderId, amountPaise, contact, email, pendingId } = req.body as {
        orderId: string;
        amountPaise: number;
        contact: string;
        email?: string;
        pendingId?: string;
      };

      const digits = String(contact).replace(/\D/g, "");
      const phone = digits.length >= 10 ? digits.slice(-10) : digits;
      if (phone.length < 10) {
        return reply.status(400).send({
          error: "INVALID_CONTACT",
          message: "A 10-digit mobile number is required to open UPI.",
        });
      }

      const forwarded = (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim();
      const rawIp = (forwarded || req.ip || "").replace(/^::ffff:/, "");
      const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(rawIp) ? rawIp : "127.0.0.1";
      const userAgent =
        typeof req.headers["user-agent"] === "string" && req.headers["user-agent"].length > 0
          ? req.headers["user-agent"]
          : "GatiMitra-Customer/1.0";

      try {
        const created = await createRazorpayUpiIntent({
          orderId,
          amountPaise,
          contact: phone,
          email: email && email.includes("@") ? email : "orders@gatimitra.app",
          ip,
          userAgent,
          notes: pendingId ? { pending_id: pendingId } : {},
        });
        return { intentUrl: created.intentUrl, paymentId: created.paymentId };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not start UPI payment.";
        req.log.warn({ err, orderId }, "Razorpay UPI intent create failed");
        if (/requested url was not found/i.test(message) || /not found on the server/i.test(message)) {
          return { intentUrl: null, paymentId: null };
        }
        return reply.status(400).send({
          error: "UPI_INTENT_FAILED",
          message,
        });
      }
    }
  );

  /**
   * Dummy-mode failure endpoint — the customer app calls this when the user
   * taps "Simulate Failure" in the dummy payment sheet. Marks the pending
   * order as FAILED via the same path used by the real payment.failed webhook,
   * so the reconciler / refund flow / activeOrder unlock logic all behave
   * identically to a real Razorpay failure.
   *
   * Guarded — only works when PAYMENT_DUMMY_MODE is enabled.
   */
  app.post(
    "/dummy/fail",
    {
      schema: {
        body: z.object({
          pendingId: z.string().min(1),
          razorpayOrderId: z.string().min(1),
          reason: z.string().max(200).optional(),
        }),
        response: {
          200: z.object({
            ok: z.boolean(),
            code: z.string().optional(),
            message: z.string().optional(),
          }),
        },
      },
    },
    async (req, reply) => {
      const env = getEnv();
      if (!env.PAYMENT_DUMMY_MODE && env.NODE_ENV !== "development") {
        return reply.send({
          ok: false,
          code: "DUMMY_MODE_DISABLED",
          message: "Dummy payment failure is not enabled.",
        });
      }

      const { pendingId, razorpayOrderId, reason } = req.body as {
        pendingId: string;
        razorpayOrderId: string;
        reason?: string;
      };

      const db = getDb();
      await markPendingOrderFailedFromWebhook(db, {
        razorpayOrderId,
        razorpayPaymentId: null,
        failureCode: "DUMMY_USER_DECLINED",
        failureMessage: reason || "User chose Simulate Failure in dummy payment.",
        gatewayPayload: {
          verifiedBy: "dummy_mode",
          pendingId,
          razorpayOrderId,
          ts: new Date().toISOString(),
        },
      });

      await logPaymentEvent(db, {
        eventType: "DUMMY_PAYMENT_FAILED",
        source: "client",
        pendingId,
        razorpayOrderId,
        failureCode: "DUMMY_USER_DECLINED",
        failureMessage: reason || "User chose Simulate Failure.",
        payload: { ts: Date.now() },
      });

      notifyCustomerPaymentSettled({
        razorpayOrderId,
        status: "FAILED",
        reason: reason || "Payment was not completed.",
      });

      return reply.send({ ok: true });
    }
  );

  /**
   * Client-reported checkout payment failure (Razorpay payment.failed / incomplete).
   * Marks pending_orders failed and sends instant CUSTOMER_PAYMENT_FAILED push.
   * Idempotent with the webhook path via the same notification idempotency key.
   */
  app.post(
    "/checkout/fail",
    {
      schema: {
        body: z.object({
          pendingId: z.string().min(1),
          razorpayOrderId: z.string().min(1),
          reason: z.string().max(200).optional(),
        }),
        response: {
          200: z.object({
            ok: z.boolean(),
            code: z.string().optional(),
            message: z.string().optional(),
          }),
          403: z.object({ error: z.string(), message: z.string() }),
          404: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const customerPk = await resolveCustomerPkForRequest(req.auth!, req);
      if (customerPk === null) {
        return reply.status(403).send({
          error: "CUSTOMER_REQUIRED",
          message: "Customer account required.",
        });
      }

      const { pendingId, razorpayOrderId, reason } = req.body as {
        pendingId: string;
        razorpayOrderId: string;
        reason?: string;
      };

      const db = getDb();
      const [pending] = await db
        .select({
          pendingId: pendingOrders.pendingId,
          customerId: pendingOrders.customerId,
          razorpayOrderId: pendingOrders.razorpayOrderId,
        })
        .from(pendingOrders)
        .where(and(eq(pendingOrders.pendingId, pendingId), eq(pendingOrders.customerId, customerPk)))
        .limit(1);

      if (!pending) {
        return reply.status(404).send({
          error: "PENDING_ORDER_NOT_FOUND",
          message: "Checkout payment not found.",
        });
      }

      if (pending.razorpayOrderId && pending.razorpayOrderId !== razorpayOrderId) {
        return reply.status(403).send({
          error: "RAZORPAY_ORDER_MISMATCH",
          message: "Payment order does not match this checkout.",
        });
      }

      const orderId = pending.razorpayOrderId || razorpayOrderId;

      // Never trust the client alone — Scan QR / UPI may have already captured
      // at Razorpay while the app timed out or lost the callback.
      try {
        const { tryRecoverFoodCheckoutQrForPending } = await import(
          "./food-checkout-qr-recover.js"
        );
        const qrRecover = await tryRecoverFoodCheckoutQrForPending({
          pendingId,
          razorpayOrderId: orderId,
          via: "client_checkout_fail",
        });
        if (qrRecover.status === "finalized" || qrRecover.status === "already_finalized") {
          await logPaymentEvent(db, {
            eventType: "CLIENT_FAIL_IGNORED_QR_CAPTURED",
            source: "client",
            pendingId,
            razorpayOrderId: orderId,
            payload: { qrRecover: qrRecover.status, ts: Date.now() },
          });
          return reply.send({
            ok: true,
            code: "ALREADY_PAID",
            message: "Payment was captured at Razorpay.",
          });
        }
      } catch {
        /* fall through to order-level gateway check */
      }

      try {
        const { resolveGatewayTruth } = await import("../../lib/payment/gateway-truth.js");
        const [pendingAmt] = await db
          .select({
            grandTotal: pendingOrders.grandTotal,
            gatiCashApplied: pendingOrders.gatiCashApplied,
            finalizedOrderId: pendingOrders.finalizedOrderId,
            paymentState: pendingOrders.paymentState,
          })
          .from(pendingOrders)
          .where(eq(pendingOrders.pendingId, pendingId))
          .limit(1);
        if (pendingAmt?.finalizedOrderId) {
          return reply.send({
            ok: true,
            code: "ALREADY_PAID",
            message: "Payment already confirmed.",
          });
        }
        const expectedPaise = Math.round(
          Math.max(
            0,
            Number(pendingAmt?.grandTotal ?? 0) - Number(pendingAmt?.gatiCashApplied ?? 0)
          ) * 100
        );
        const truth = await resolveGatewayTruth({ orderId, expectedPaise });
        if (truth.state === "CAPTURED") {
          const result = await finalizePendingOrderFromWebhook(db, {
            razorpayOrderId: orderId,
            razorpayPaymentId: truth.paymentId,
            paymentMethod: "online",
            gatewayPayload: {
              verifiedBy: "client_checkout_fail_gateway_truth",
              pendingId,
            },
          });
          if (result.ok) {
            notifyCustomerPaymentSettled({
              razorpayOrderId: orderId,
              status: "SUCCESS",
            });
          }
          await logPaymentEvent(db, {
            eventType: "CLIENT_FAIL_IGNORED_GATEWAY_CAPTURED",
            source: "client",
            pendingId,
            razorpayOrderId: orderId,
            razorpayPaymentId: truth.paymentId,
            payload: { ts: Date.now() },
          });
          return reply.send({
            ok: true,
            code: "ALREADY_PAID",
            message: "Payment was captured at Razorpay.",
          });
        }
        if (truth.state === "PENDING" || truth.state === "UNREACHABLE") {
          await logPaymentEvent(db, {
            eventType: "CLIENT_FAIL_DEFERRED_GATEWAY_UNCERTAIN",
            source: "client",
            pendingId,
            razorpayOrderId: orderId,
            payload: { truth: truth.state, ts: Date.now() },
          });
          // Do not mark failed while money may still settle / gateway is down.
          return reply.send({
            ok: true,
            code: "PAYMENT_PENDING",
            message: "Payment status is still being confirmed.",
          });
        }
      } catch {
        /* if verification throws, fall through to legacy fail path */
      }

      const failureMessage = reason || "Payment was not completed.";
      await markPendingOrderFailedFromWebhook(db, {
        razorpayOrderId: orderId,
        razorpayPaymentId: null,
        failureCode: "CLIENT_PAYMENT_INCOMPLETE",
        failureMessage,
        gatewayPayload: {
          verifiedBy: "client_checkout_fail",
          pendingId,
          razorpayOrderId,
          ts: new Date().toISOString(),
        },
      });

      await logPaymentEvent(db, {
        eventType: "CLIENT_PAYMENT_FAILED",
        source: "client",
        pendingId,
        razorpayOrderId: orderId,
        failureCode: "CLIENT_PAYMENT_INCOMPLETE",
        failureMessage,
        payload: { ts: Date.now() },
      });

      notifyCustomerPaymentSettled({
        razorpayOrderId: orderId,
        status: "FAILED",
        reason: failureMessage,
      });

      return reply.send({ ok: true });
    }
  );

  // Create payment order for onboarding fee
  app.post(
    "/onboarding/create-order",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
        }),
        response: {
          200: z.object({
            orderId: z.string(),
            amount: z.number(),
            subtotalPaise: z.number(),
            gstAmountPaise: z.number(),
            gstPercentApplied: z.number(),
            currency: z.string(),
            key: z.string(),
            paymentId: z.string(),
          }),
        },
      },
    },
    async (req, reply) => {
      const { riderId } = req.body as { riderId: string };
      const db = getDb();
      const env = getEnv();

      const riderIdInt = parseInt(riderId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rep = reply as any;
      if (isNaN(riderIdInt)) {
        return rep.code(400).send({ error: "invalid_rider_id", message: "Invalid rider ID" });
      }

      const riderRows = await db.select().from(riders).where(eq(riders.id, riderIdInt)).limit(1);
      if (riderRows.length === 0) {
        return rep.code(404).send({ error: "rider_not_found", message: "Rider not found" });
      }

      const rider = riderRows[0]!;

      const paymentReady = await ensureRiderOnboardingStageForPayment(riderIdInt);
      if (!paymentReady.ready) {
        return rep.code(409).send({
          error: paymentReady.error ?? "documents_required",
          message: paymentReady.message ?? "Please complete document submission first",
        });
      }

      if (rider.onboardingStage === "ACTIVE") {
        return rep.code(409).send({ error: "already_active", message: "Rider already approved" });
      }

      const existingPayment = await db
        .select()
        .from(onboardingPayments)
        .where(
          and(
            eq(onboardingPayments.riderId, riderIdInt),
            eq(onboardingPayments.status, "completed"),
          ),
        )
        .limit(1);

      if (existingPayment.length > 0) {
        return rep.code(409).send({ error: "payment_completed", message: "Payment already completed" });
      }

      const { getRiderOnboardingCommissionConfig, computeRiderOnboardingCheckoutPaise } =
        await import("../../lib/rider-onboarding-commission-config.js");
      const commission = await getRiderOnboardingCommissionConfig();
      const { subtotalPaise, gstPercentApplied, gstAmountPaise, totalPaise, standardAmountPaise } =
        computeRiderOnboardingCheckoutPaise(commission);

      const order = await createRazorpayOrder({
        amount: totalPaise,
        currency: "INR",
        receipt: `onboarding_${riderId}_${Date.now()}`,
        notes: {
          rider_id: riderId,
          type: "onboarding_fee",
        },
      });

      // Supersede stale pending attempts so verify always matches the latest order.
      await db
        .update(onboardingPayments)
        .set({ status: "failed", updatedAt: new Date() })
        .where(
          and(
            eq(onboardingPayments.riderId, riderIdInt),
            eq(onboardingPayments.status, "pending"),
          ),
        );

      const refId = `rpay_${ulid()}`;
      await db.insert(onboardingPayments).values({
        riderId: riderIdInt,
        amount: (totalPaise / 100).toString(),
        subtotalPaise,
        gstPercentApplied: String(gstPercentApplied),
        gstAmountPaise,
        provider: "razorpay",
        refId: refId,
        paymentId: order.id,
        status: "pending",
        metadata: {
          currency: order.currency,
          razorpayOrderId: order.id,
          standardAmountPaise,
          discountedAmountPaise: subtotalPaise,
          gstPercentApplied,
          gstAmountPaise,
        },
      });

      await logPaymentEvent(db, {
        eventType: "ONBOARDING_PAYMENT_INITIATED",
        source: "client",
        razorpayOrderId: order.id,
        payload: { riderId, refId, totalPaise, subtotalPaise, gstAmountPaise },
      });

      return {
        orderId: order.id,
        amount: order.amount,
        subtotalPaise,
        gstAmountPaise,
        gstPercentApplied,
        currency: order.currency,
        key: env.RAZORPAY_KEY_ID || "",
        paymentId: refId,
      };
    },
  );

  // Verify payment and update status
  app.post(
    "/onboarding/verify",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
          razorpayOrderId: z.string(),
          razorpayPaymentId: z.string(),
          razorpaySignature: z.string(),
        }),
        response: {
          200: z.object({
            success: z.boolean(),
            paymentId: z.string(),
            /** True when identity + vehicle docs already satisfied activation. */
            activated: z.boolean().optional(),
          }),
        },
      },
    },
    async (req) => {
      const { riderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body as {
        riderId: string;
        razorpayOrderId: string;
        razorpayPaymentId: string;
        razorpaySignature: string;
      };

      const db = getDb();

      // Verify signature
      const isValid = verifyRazorpaySignature(razorpayOrderId, razorpayPaymentId, razorpaySignature);
      if (!isValid) {
        throw new Error("Invalid payment signature");
      }

      // Convert riderId string to integer
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) {
        throw new Error("Invalid rider ID");
      }

      const paymentRows = await db
        .select()
        .from(onboardingPayments)
        .where(
          and(
            eq(onboardingPayments.riderId, riderIdInt),
            or(
              eq(onboardingPayments.paymentId, razorpayOrderId),
              sql`${onboardingPayments.metadata}->>'razorpayOrderId' = ${razorpayOrderId}`,
            ),
          ),
        )
        .orderBy(desc(onboardingPayments.createdAt))
        .limit(1);

      if (paymentRows.length === 0) {
        throw new Error("Payment record not found");
      }

      const payment = paymentRows[0]!;
      const metadata = (payment.metadata ?? {}) as Record<string, unknown>;

      const readActivated = async (): Promise<boolean> => {
        const [row] = await db
          .select({ status: riders.status, onboardingStage: riders.onboardingStage })
          .from(riders)
          .where(eq(riders.id, riderIdInt))
          .limit(1);
        return (
          row?.status === "ACTIVE" ||
          String(row?.onboardingStage || "").toUpperCase() === "ACTIVE"
        );
      };

      if (payment.status === "completed") {
        const { ensureOnboardingVerificationPendingTicket } = await import(
          "../../lib/onboarding-verification-pending-ticket.js"
        );
        const ticketResult = await ensureOnboardingVerificationPendingTicket(riderIdInt);
        req.log.info(
          { riderId: riderIdInt, ticketResult },
          "onboarding verification pending ticket ensure (already completed payment)",
        );
        const { tryActivateRiderIfEligible } = await import("../../lib/rider-onboarding-activation.js");
        await tryActivateRiderIfEligible(riderIdInt);
        const activated = await readActivated();
        await ensureOnboardingVerificationPendingTicket(riderIdInt);
        return {
          success: true,
          paymentId: String(payment.id),
          activated,
        };
      }

      if (payment.status === "failed") {
        throw new Error("Payment order expired. Please start payment again.");
      }

      // For simulated payments in development, skip Razorpay API call
      const env = await import("../../config/env.js").then((m) => m.getEnv());
      let paymentStatus = "captured";
      let paymentMethod = "simulated";

      if (env.NODE_ENV !== "development" || razorpaySignature !== "simulated_signature") {
        // Get payment details from Razorpay
        try {
          const paymentDetails = await getPaymentDetails(razorpayPaymentId);
          paymentStatus = paymentDetails.status;
          paymentMethod = paymentDetails.method || "unknown";
        } catch (error) {
          // If payment fetch fails, mark as failed
          paymentStatus = "failed";
        }
      }

      // Update payment status
      await db
        .update(onboardingPayments)
        .set({
          paymentId: razorpayPaymentId,
          status: paymentStatus === "captured" ? "completed" : "failed",
          updatedAt: new Date(),
          metadata: {
            ...metadata,
            razorpayPaymentId: razorpayPaymentId,
            paymentMethod: paymentMethod,
            verifiedAt: new Date().toISOString(),
          },
        })
        .where(eq(onboardingPayments.id, payment.id));

      // If payment successful, move rider to approval queue, create verification
      // ticket instantly, then activate when docs are already verified.
      let activated = false;
      if (paymentStatus === "captured") {
        await db
          .update(riders)
          .set({
            onboardingStage: "APPROVAL",
            updatedAt: new Date(),
          })
          .where(eq(riders.id, riderIdInt));

        const { ensureOnboardingVerificationPendingTicket } = await import(
          "../../lib/onboarding-verification-pending-ticket.js"
        );
        // Instant ticket as soon as payment completes while docs may still need review.
        const ticketResult = await ensureOnboardingVerificationPendingTicket(riderIdInt);
        req.log.info(
          { riderId: riderIdInt, ticketResult },
          "onboarding verification pending ticket ensure after payment",
        );

        const { tryActivateRiderIfEligible } = await import("../../lib/rider-onboarding-activation.js");
        activated = await tryActivateRiderIfEligible(riderIdInt);
        // Activation may demote / leave manual docs pending — ensure again.
        await ensureOnboardingVerificationPendingTicket(riderIdInt);
      }

      await logPaymentEvent(db, {
        eventType:
          paymentStatus === "captured"
            ? "ONBOARDING_PAYMENT_SUCCESS"
            : "ONBOARDING_PAYMENT_FAILED",
        source: "client",
        razorpayOrderId,
        razorpayPaymentId,
        payload: { riderId, paymentMethod, paymentStatus, dbPaymentId: String(payment.id) },
      });

      return {
        success: paymentStatus === "captured",
        paymentId: String(payment.id),
        activated,
      };
    },
  );

  // Record a failed / abandoned onboarding payment attempt (client-reported on
  // Razorpay cancel or gateway error). Keeps the lifecycle auditable: marks the
  // still-pending row FAILED and appends a payment_events entry. Never touches a
  // completed/refunded row. Best-effort — the client fires this and forgets.
  app.post(
    "/onboarding/attempt",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
          razorpayOrderId: z.string(),
          status: z.literal("failed"),
          reason: z.string().max(300).optional(),
        }),
        response: {
          200: z.object({ ok: z.boolean() }),
        },
      },
    },
    async (req) => {
      const { riderId, razorpayOrderId, reason } = req.body as {
        riderId: string;
        razorpayOrderId: string;
        status: "failed";
        reason?: string;
      };
      const db = getDb();
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) return { ok: false };

      await db
        .update(onboardingPayments)
        .set({ status: "failed", updatedAt: new Date() })
        .where(
          and(
            eq(onboardingPayments.riderId, riderIdInt),
            eq(onboardingPayments.status, "pending"),
            or(
              eq(onboardingPayments.paymentId, razorpayOrderId),
              sql`${onboardingPayments.metadata}->>'razorpayOrderId' = ${razorpayOrderId}`,
            ),
          ),
        );

      await logPaymentEvent(db, {
        eventType: "ONBOARDING_PAYMENT_ATTEMPT_FAILED",
        source: "client",
        razorpayOrderId,
        failureMessage: reason ?? "cancelled",
        payload: { riderId, reason: reason ?? "cancelled", ts: Date.now() },
      });

      return { ok: true };
    },
  );

  // Get payment status
  app.get(
    "/onboarding/:riderId/status",
    {
      schema: {
        params: z.object({
          riderId: z.string(),
        }),
        response: {
          200: z.object({
            hasPayment: z.boolean(),
            status: z.string().optional(),
            amount: z.number().optional(),
          }),
        },
      },
    },
    async (req) => {
      const { riderId } = req.params as { riderId: string };
      const db = getDb();

      // Convert riderId string to integer
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) {
        throw new Error("Invalid rider ID");
      }

      const completedRows = await db
        .select()
        .from(onboardingPayments)
        .where(and(eq(onboardingPayments.riderId, riderIdInt), eq(onboardingPayments.status, "completed")))
        .orderBy(desc(onboardingPayments.createdAt))
        .limit(1);
      const paymentRows = completedRows.length
        ? completedRows
        : await db
            .select()
            .from(onboardingPayments)
            .where(eq(onboardingPayments.riderId, riderIdInt))
            .orderBy(desc(onboardingPayments.createdAt))
            .limit(1);

      if (paymentRows.length === 0) {
        return { hasPayment: false };
      }

      const payment = paymentRows[0]!;
      return {
        hasPayment: true,
        status: payment.status,
        amount: parseFloat(payment.amount) * 100, // Convert rupees to paise
      };
    },
  );

  // Full onboarding payment details for the rider profile "Payment details"
  // page. Returns the latest onboarding payment with breakdown + refund info.
  app.get(
    "/onboarding/:riderId/details",
    {
      schema: {
        params: z.object({ riderId: z.string() }),
        response: {
          200: z.object({
            hasPayment: z.boolean(),
            status: z.string().optional(),
            provider: z.string().optional(),
            refId: z.string().optional(),
            amountPaise: z.number().optional(),
            subtotalPaise: z.number().nullable().optional(),
            gstAmountPaise: z.number().nullable().optional(),
            gstPercentApplied: z.number().nullable().optional(),
            razorpayOrderId: z.string().nullable().optional(),
            razorpayPaymentId: z.string().nullable().optional(),
            paidAt: z.string().nullable().optional(),
            refund: z
              .object({
                status: z.string().nullable(),
                refundId: z.string().nullable(),
                amountPaise: z.number().nullable(),
                partial: z.boolean(),
                at: z.string().nullable(),
              })
              .nullable()
              .optional(),
            createdAt: z.string().optional(),
            updatedAt: z.string().optional(),
          }),
        },
      },
    },
    async (req) => {
      const { riderId } = req.params as { riderId: string };
      const db = getDb();
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) {
        throw new Error("Invalid rider ID");
      }

      const completedRows = await db
        .select()
        .from(onboardingPayments)
        .where(and(eq(onboardingPayments.riderId, riderIdInt), eq(onboardingPayments.status, "completed")))
        .orderBy(desc(onboardingPayments.createdAt))
        .limit(1);
      const rows = completedRows.length
        ? completedRows
        : await db
            .select()
            .from(onboardingPayments)
            .where(eq(onboardingPayments.riderId, riderIdInt))
            .orderBy(desc(onboardingPayments.createdAt))
            .limit(1);

      if (rows.length === 0) {
        return { hasPayment: false };
      }

      const p = rows[0]!;
      const meta = (p.metadata ?? {}) as Record<string, unknown>;
      const asStr = (v: unknown): string | null =>
        typeof v === "string" && v.length > 0 ? v : null;
      const asNum = (v: unknown): number | null =>
        typeof v === "number" && Number.isFinite(v) ? v : null;

      const hasRefund = p.status === "refunded" || meta.refundId != null;

      return {
        hasPayment: true,
        status: p.status,
        provider: p.provider,
        refId: p.refId,
        amountPaise: Math.round(Number(p.amount) * 100),
        subtotalPaise: p.subtotalPaise ?? null,
        gstAmountPaise: p.gstAmountPaise ?? null,
        gstPercentApplied: p.gstPercentApplied != null ? Number(p.gstPercentApplied) : null,
        razorpayOrderId: asStr(meta.razorpayOrderId),
        razorpayPaymentId:
          asStr(meta.razorpayPaymentId) ?? (p.status === "completed" ? p.paymentId : null),
        paidAt: asStr(meta.verifiedAt),
        refund: hasRefund
          ? {
              status: asStr(meta.refundStatus),
              refundId: asStr(meta.refundId),
              amountPaise: asNum(meta.refundedAmountPaise),
              partial: meta.refundPartial === true,
              at: asStr(meta.refundUpdatedAt),
            }
          : null,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
      };
    },
  );

  app.post(
    "/onboarding/area-manager",
    {
      config: { skipAuth: true },
      schema: {
        body: z.object({
          action: z.enum(["checkout", "qr", "qr-status", "verify", "order-status"]),
          riderId: z.number().int().positive(),
          qrId: z.string().optional(),
          razorpayOrderId: z.string().optional(),
          razorpayPaymentId: z.string().optional(),
          razorpaySignature: z.string().optional(),
        }),
      },
    },
    async (req, reply) => {
      const { internalFeeSecretOk, startAreaManagerOnboardingCheckout, startAreaManagerOnboardingQr, verifyAreaManagerOnboardingCheckout, pollAreaManagerOnboardingQr, pollAreaManagerOnboardingOrder } =
        await import("../../lib/rider-onboarding-fee-desk.js");
      if (!internalFeeSecretOk(String(req.headers["x-internal-secret"] ?? ""))) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      const body = req.body as {
        action: "checkout" | "qr" | "qr-status" | "verify" | "order-status";
        riderId: number;
        qrId?: string;
        razorpayOrderId?: string;
        razorpayPaymentId?: string;
        razorpaySignature?: string;
      };
      try {
        const result =
          body.action === "checkout"
            ? await startAreaManagerOnboardingCheckout(body.riderId)
            : body.action === "qr"
              ? await startAreaManagerOnboardingQr(body.riderId)
              : body.action === "qr-status"
                ? await pollAreaManagerOnboardingQr(body.riderId, String(body.qrId ?? ""))
                : body.action === "order-status"
                  ? await pollAreaManagerOnboardingOrder(body.riderId, String(body.razorpayOrderId ?? ""))
                : await verifyAreaManagerOnboardingCheckout({
                    riderId: body.riderId,
                    razorpayOrderId: String(body.razorpayOrderId ?? ""),
                    razorpayPaymentId: String(body.razorpayPaymentId ?? ""),
                    razorpaySignature: String(body.razorpaySignature ?? ""),
                  });
        if (result.ok === false) return reply.code(result.status).send(result);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not start the payment";
        return reply.code(502).send({ ok: false, error: "payment_failed", message });
      }
    },
  );
}

