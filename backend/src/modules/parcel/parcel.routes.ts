/**
 * Customer parcel quote + place routes — geo slab fares and order placement.
 */

import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { auth } from "../../plugins/auth.js";
import { getDb } from "../../db/client.js";
import { quoteParcelVehicleFareBatch } from "./parcelQuote.service.js";
import {
  DEFAULT_PARCEL_SEARCH_TIMEOUT_SEC,
  placeParcelOrder,
  cancelParcelOrder,
} from "./parcelPlacement.service.js";
import { resolveCustomerPkFromSub } from "../rides/ride.placement.service.js";
import {
  computeBillForParcel,
  resolveParcelBillingGeo,
} from "../billing/parcelBilling.service.js";
import type { ParcelFareQuoteResult } from "./parcelQuote.service.js";
import { resolveQuoteTripKm } from "../distance/authoritative-trip-distance.js";

const vehicleSchema = z.enum(["2_wheeler", "3_wheeler", "4_wheeler_non_ac"]);

const batchBodySchema = z
  .object({
  pickupLat: z.coerce.number(),
  pickupLng: z.coerce.number(),
  /** Drop point — app builds that send it get a server-routed fare (same as booking). */
  dropLat: z.coerce.number().optional(),
  dropLng: z.coerce.number().optional(),
  /** The app's own route km — a hint when drop is sent; the only distance for older builds. */
  tripKm: z.coerce.number().nonnegative().max(10_000).optional(),
  pickupPincode: z.string().optional().nullable(),
  pickupState: z.string().optional().nullable(),
  vehicleTypes: z.array(vehicleSchema).optional(),
  /** Cash / online — used for payment-mode billing charge rules. */
  paymentMode: z.enum(["cash", "cod", "online"]).optional().nullable(),
  })
  .refine((b) => (b.dropLat != null && b.dropLng != null) || b.tripKm != null, {
    message: "Drop location or trip distance is required",
    path: ["tripKm"],
  });

/** Per-IP cap on the public fare quote (it may route the trip); headroom for carrier-grade NAT. */
const QUOTE_RATE_LIMIT = { max: 240, timeWindow: "1 minute" } as const;

const placeBodySchema = z.object({
  pickupAddress: z.string().min(1),
  pickupLabel: z.string().optional().nullable(),
  pickupLat: z.coerce.number(),
  pickupLng: z.coerce.number(),
  dropAddress: z.string().min(1),
  dropLabel: z.string().optional().nullable(),
  dropLat: z.coerce.number(),
  dropLng: z.coerce.number(),
  vehicleCategory: vehicleSchema,
  estimatedFare: z.coerce.number().positive(),
  /** App builds that quote on the server route: reject if the charge would exceed the shown fare. */
  strictFareCheck: z.boolean().optional(),
  tripKm: z.coerce.number().nonnegative().optional().nullable(),
  payAt: z.enum(["pickup", "drop"]).optional(),
  receiverName: z.string().min(1),
  receiverMobile: z.string().min(10),
  paymentMethod: z.enum(["cash", "cod", "online"]).optional(),
  couponCode: z.string().optional().nullable(),
  selectedPlatformOfferId: z.coerce.number().int().positive().optional().nullable(),
  forceNoAutoOffer: z.boolean().optional(),
  offerSnapshot: z.record(z.string(), z.unknown()).optional().nullable(),
  appliedOfferDiscount: z.coerce.number().nonnegative().optional().nullable(),
  weightKg: z.coerce.number().positive().optional().nullable(),
  lengthCm: z.coerce.number().positive().optional().nullable(),
  widthCm: z.coerce.number().positive().optional().nullable(),
  heightCm: z.coerce.number().positive().optional().nullable(),
});

const cancelBodySchema = z.object({
  reasonCode: z.string().optional(),
  reasonText: z.string().optional().nullable(),
  cancelMode: z.enum(["manual", "auto", "timeout"]).optional(),
});

/** Cap extra billing so the list always returns slab fares quickly (match ride). */
const QUOTE_BATCH_BILLING_BUDGET_MS = 2800;

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const parcelRoutes: FastifyPluginAsync = async (app) => {
  // Public like /v1/rides/quote-batch — book UI must show fares without auth races.
  app.post("/quote-batch", { config: { rateLimit: QUOTE_RATE_LIMIT } }, async (req, reply) => {
    const validated = batchBodySchema.safeParse(req.body);
    if (!validated.success) {
      return reply.status(400).send({
        error: "Validation failed",
        details: validated.error.flatten(),
      });
    }

    let tripKm: number;
    let kmSource: string;
    const v = validated.data;
    if (v.dropLat != null && v.dropLng != null) {
      const routed = await resolveQuoteTripKm({
        pickup: { lat: v.pickupLat, lng: v.pickupLng },
        drop: { lat: v.dropLat, lng: v.dropLng },
        stops: [],
        clientKm: v.tripKm ?? null,
      });
      if (!routed.ok) {
        return reply.status(routed.statusCode).send({ error: routed.message, code: routed.code });
      }
      tripKm = routed.km;
      kmSource = routed.source;
    } else {
      // Older builds send only pickup + km: display-only; booking re-routes the trip.
      tripKm = v.tripKm as number;
      kmSource = "client_legacy";
    }
    const parsed = { data: { ...v, tripKm } };

    try {
      const { quotes } = await quoteParcelVehicleFareBatch(parsed.data);

      // Enrich with PARCEL billing when possible, but never block the book list
      // on slow fee/tax pipelines — slab fare is enough to unlock booking UX.
      try {
        const db = getDb();
        let resolvedGeo: Awaited<ReturnType<typeof resolveParcelBillingGeo>> | undefined;
        try {
          resolvedGeo = await Promise.race([
            resolveParcelBillingGeo({
              pickupLat: parsed.data.pickupLat,
              pickupLng: parsed.data.pickupLng,
              pickupPincode: parsed.data.pickupPincode,
              pickupState: parsed.data.pickupState,
            }),
            delayMs(QUOTE_BATCH_BILLING_BUDGET_MS).then(() => undefined),
          ]);
        } catch {
          resolvedGeo = undefined;
        }

        const eligible: Array<[string, Extract<ParcelFareQuoteResult, { ok: true }>]> = [];
        for (const [code, q] of Object.entries(quotes)) {
          if (q && q.ok === true && q.eligible && q.finalFare > 0) {
            eligible.push([code, q]);
          }
        }

        const billOne = async (
          code: string,
          q: Extract<ParcelFareQuoteResult, { ok: true }>
        ) => {
          const slabFare = q.finalFare;
          try {
            const billRes = await computeBillForParcel(db, {
              customerId: 0,
              parcelFare: slabFare,
              distanceKm: parsed.data.tripKm,
              pickupLat: parsed.data.pickupLat,
              pickupLng: parsed.data.pickupLng,
              pickupPincode: parsed.data.pickupPincode,
              pickupState: parsed.data.pickupState,
              vehicleType: code,
              paymentMode: parsed.data.paymentMode ?? null,
              forceNoAutoOffer: true,
              resolvedGeo,
            });
            if (!billRes.ok) return;
            const b = billRes.billing;
            const payable = Math.max(0, Math.round(Number(b.final_amount) * 100) / 100);
            if (!(payable > 0)) return;
            quotes[code] = {
              ...q,
              finalFare: payable,
              slabFare,
              bookingFee: Math.max(0, Number(b.platform_fee) || 0),
              platformFee: Math.max(0, Number(b.platform_fee) || 0),
              convenienceFee: Math.max(0, Number(b.convenience_fee) || 0),
              surgeFee: Math.max(0, Number(b.surge_fee) || 0),
              smallOrderFee: Math.max(0, Number(b.small_order_fee) || 0),
              miscFee: Math.max(0, Number(b.misc_fee) || 0),
              taxTotal: Math.max(0, Number(b.tax_total) || 0),
              discountTotal: Math.max(0, Number(b.discount_total) || 0),
            };
          } catch {
            // Keep slab fare.
          }
        };

        const billingWave = (async () => {
          await Promise.all(eligible.map(([code, q]) => billOne(code, q)));
        })();
        await Promise.race([billingWave, delayMs(QUOTE_BATCH_BILLING_BUDGET_MS)]);
      } catch (billErr) {
        req.log.warn({ err: billErr }, "parcel quote-batch billing enrich skipped");
      }

      const summary = Object.fromEntries(
        Object.entries(quotes).map(([code, q]) => [
          code,
          q && q.ok === true
            ? { eligible: q.eligible, finalFare: q.finalFare, geo: q.pricingGeoLevel }
            : { ok: false, code: q && "code" in q ? q.code : "unknown" },
        ])
      );
      req.log.info(
        { tripKm: parsed.data.tripKm, kmSource, paymentMode: parsed.data.paymentMode ?? null, summary },
        "parcel quote-batch ok"
      );
      return reply.send({ ok: true, quotes });
    } catch (e) {
      req.log.error({ err: e }, "parcel quote-batch failed");
      return reply.status(500).send({
        error: e instanceof Error ? e.message : "Quote failed",
        code: "PARCEL_QUOTE_FAILED",
      });
    }
  });

  await app.register(async function authedParcelRoutes(sub) {
    await sub.register(auth, { required: true });

    sub.post("/", async (req, reply) => {
      const subAuth = req.auth?.sub;
      const role = req.auth?.role;
      if (!subAuth || role !== "customer") {
        return reply.status(403).send({ error: "Customer only" });
      }

      const customerPk = await resolveCustomerPkFromSub(subAuth);
      if (customerPk == null) {
        return reply.status(403).send({ error: "Customer not found" });
      }

      const parsed = placeBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: "Validation failed",
          details: parsed.error.flatten(),
        });
      }

      try {
        const result = await placeParcelOrder({
          customerPk,
          ...parsed.data,
          payAt: parsed.data.payAt ?? "pickup",
          paymentMethod: parsed.data.paymentMethod ?? "cash",
          couponCode: parsed.data.couponCode ?? null,
          selectedPlatformOfferId: parsed.data.selectedPlatformOfferId ?? null,
          forceNoAutoOffer: parsed.data.forceNoAutoOffer === true,
          offerSnapshot: parsed.data.offerSnapshot ?? null,
          appliedOfferDiscount: parsed.data.appliedOfferDiscount ?? null,
        });
        return reply.send({
          ...result,
          searchTimeoutSec: result.searchTimeoutSec ?? DEFAULT_PARCEL_SEARCH_TIMEOUT_SEC,
        });
      } catch (e) {
        const err = e as Error & {
          statusCode?: number;
          code?: string;
          cause?: { code?: string; detail?: string; message?: string; constraint?: string };
        };
        const cause = err.cause;
        const pgCode = cause?.code || err.code;
        const isUnique =
          pgCode === "23505" ||
          /duplicate key|unique constraint/i.test(String(cause?.message || err.message));
        const status = err.statusCode ?? (isUnique ? 409 : 500);
        // Intentional rejections carry a readable message; unexpected failures (DB, etc.)
        // keep their details in the server log only.
        const message = isUnique
          ? "Could not place parcel — please try again"
          : err.statusCode != null
            ? err.message || "Failed to place parcel order"
            : "Could not place the parcel order. Please try again.";
        req.log.error(
          { err: e, pgCode, constraint: cause?.constraint, detail: cause?.detail },
          "parcel place failed"
        );
        return reply.status(status as 400).send({
          error: isUnique ? "ORDER_ID_CONFLICT" : err.statusCode != null ? message : "PARCEL_PLACE_FAILED",
          message,
          code: isUnique ? "ORDER_ID_CONFLICT" : err.statusCode != null ? err.code : "PARCEL_PLACE_FAILED",
        });
      }
    });

    sub.post("/:id/cancel", async (req, reply) => {
      const subAuth = req.auth?.sub;
      const role = req.auth?.role;
      if (!subAuth || role !== "customer") {
        return reply.status(403).send({ error: "Customer only" });
      }
      const customerPk = await resolveCustomerPkFromSub(subAuth);
      if (customerPk == null) {
        return reply.status(403).send({ error: "Customer not found" });
      }

      const { id } = req.params as { id: string };
      const parsed = cancelBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({
          error: "Validation failed",
          details: parsed.error.flatten(),
        });
      }

      try {
        const result = await cancelParcelOrder({
          customerPk,
          orderRef: id,
          reasonCode: parsed.data.reasonCode,
          reasonText: parsed.data.reasonText,
          cancelMode: parsed.data.cancelMode ?? "manual",
          cancelledByType: parsed.data.cancelMode === "timeout" ? "system" : "customer",
        });
        return reply.send(result);
      } catch (e) {
        const err = e as Error & { statusCode?: number; code?: string };
        const status = err.statusCode ?? 500;
        req.log.error({ err: e }, "parcel cancel failed");
        return reply.status(status as 400).send({
          error: err.code || err.message || "Failed to cancel parcel order",
          message: err.message || "Failed to cancel parcel order",
          code: err.code,
        });
      }
    });
  });
};
