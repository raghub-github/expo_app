/**
 * Server-side resolution of the checkout "missed offer" unlock.
 *
 * The customer is short of an offer's minimum cart value. Checkout offers to unlock the
 * offer anyway: the shortfall is added to the payable amount and credited to the
 * customer's GatiCash wallet after the order, and the offer's saving is taken off this
 * order.
 *
 * The client only says WHICH offer it wants to unlock. The shortfall (wallet add) and the
 * saving (discount) are worked out here from the server's own offer evaluation of the
 * real cart. Client-sent amounts are used only to detect a stale checkout screen: they can
 * never raise the discount or lower the wallet add.
 *
 * All money arithmetic is done in integer paise.
 */
import { z } from "zod";

/** Largest GatiCash top-up a single unlock may add (₹). Existing business rule. */
export const MAX_MISSED_OFFER_WALLET_ADD_INR = 500;
/** Slack for rupee rounding between the checkout screen and the server (₹). */
export const MISSED_OFFER_TOLERANCE_INR = 1;
/** Fairness rule shared with the app: show "add ₹X & save ₹Y" only when Y ≥ X − 20. */
export const MISSED_OFFER_FAIRNESS_GAP_INR = 20;

const finiteNonNegative = z
  .number()
  .finite()
  .nonnegative()
  .max(10_000_000);

/** What the app sends for an unlock. Extra keys are ignored. */
export const missedOfferRequestSchema = z.object({
  offerKey: z.string().trim().min(1).max(200),
  offerId: z.coerce.number().int().positive(),
  offerSource: z.enum(["platform", "merchant"]),
  offerKind: z.string().max(64).optional().nullable(),
  offerTitle: z.string().max(200).optional().nullable(),
  /** Shortfall the screen showed. Only used to detect a stale screen. */
  amountInr: finiteNonNegative.optional().nullable(),
  /** Saving the screen showed. Only used to detect a stale screen. */
  discountInr: finiteNonNegative.optional().nullable(),
});

export type MissedOfferRequest = z.infer<typeof missedOfferRequestSchema>;

/** Money-bearing checkout metadata fields. Every other metadata key is passed through. */
export const checkoutFinancialMetadataSchema = z
  .object({
    gatiCashAmount: z.union([finiteNonNegative, z.null()]).optional(),
    missedOfferCompensation: z.unknown().optional(),
  })
  .passthrough();

export type ParsedFinancialMetadata =
  | {
      ok: true;
      metadata: Record<string, unknown>;
      missedOffer: MissedOfferRequest | null;
    }
  | { ok: false; code: "INVALID_CHECKOUT_METADATA"; message: string };

/**
 * Validate the money-bearing fields of checkout metadata.
 * `missedOfferCompensation: null` / absent means no unlock requested.
 */
export function parseCheckoutFinancialMetadata(raw: unknown): ParsedFinancialMetadata {
  if (raw == null) return { ok: true, metadata: {}, missedOffer: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      code: "INVALID_CHECKOUT_METADATA",
      message: "Checkout details are invalid. Please review your order and try again.",
    };
  }
  const base = checkoutFinancialMetadataSchema.safeParse(raw);
  if (!base.success) {
    return {
      ok: false,
      code: "INVALID_CHECKOUT_METADATA",
      message: "Checkout details are invalid. Please review your order and try again.",
    };
  }
  const metadata = { ...(base.data as Record<string, unknown>) };
  const comp = metadata.missedOfferCompensation;
  if (comp == null) {
    delete metadata.missedOfferCompensation;
    return { ok: true, metadata, missedOffer: null };
  }
  const parsed = missedOfferRequestSchema.safeParse(comp);
  if (!parsed.success) {
    return {
      ok: false,
      code: "INVALID_CHECKOUT_METADATA",
      message: "This offer can no longer be unlocked. Please review your bill.",
    };
  }
  return { ok: true, metadata, missedOffer: parsed.data };
}

export function toPaise(inr: number): number {
  return Math.round(inr * 100);
}

export function fromPaise(paise: number): number {
  return paise / 100;
}

/** Same rule as the app's unlock card (isGatiCashUnlockCardVisible). */
export function isFairGatiCashUnlockPaise(addPaise: number, savePaise: number): boolean {
  if (!(addPaise > 0) || !(savePaise > 0)) return false;
  if (savePaise >= addPaise) return true;
  return addPaise - savePaise <= MISSED_OFFER_FAIRNESS_GAP_INR * 100;
}

/**
 * Store precision / cart checkout offers can never be unlocked with GatiCash — only
 * platform min-cart offers and store Boost/BOGO/free-delivery offers can.
 * Mirrors the app's isMerchantPrecisionOfferBlockedFromGatiCash.
 */
export function isMerchantPrecisionOfferBlockedFromGatiCash(o: {
  conditionsMode?: string | null;
  displaySurface?: string | null;
  offerType?: string | null;
  title?: string | null;
  summary?: string | null;
}): boolean {
  const mode = String(o.conditionsMode ?? "")
    .toLowerCase()
    .trim();
  if (mode === "precision") return true;
  if (mode === "boost" || mode === "bogo") return false;

  const ot = String(o.offerType ?? "")
    .toUpperCase()
    .replace(/[-\s]+/g, "_");
  if (ot === "CART_PERCENTAGE" || ot === "CART_FLAT" || ot === "PRECISION") return true;
  if (ot === "BOGO" || ot === "BUY_X_GET_Y" || ot === "BUY_N_GET_M" || ot === "BOOST") {
    return false;
  }
  if (ot === "FREE_DELIVERY") return false;

  const surface = String(o.displaySurface ?? "").toLowerCase();
  if (
    surface === "sheet" &&
    (ot === "PERCENTAGE" || ot === "FLAT" || ot === "COUPON" || ot === "")
  ) {
    return true;
  }

  const text = `${o.title ?? ""} ${o.summary ?? ""}`.toLowerCase();
  if (/\bprecision\b/.test(text)) return true;

  return false;
}

/**
 * The server's own view of one offer for the current cart, produced by the checkout
 * offer listing (same data the app's unlock card was built from).
 */
export type MissedOfferProbe =
  | {
      found: true;
      source: "platform" | "merchant";
      offerId: number;
      offerKind: string;
      title: string;
      /** True when the offer passes every gate except its minimum cart value. */
      lockedOnlyByMinCart: boolean;
      /** Why it is not unlockable, when lockedOnlyByMinCart is false. */
      blockedReason: string | null;
      /** Rupees short of the minimum cart (ceil), measured on the offer's own base. */
      shortfallInr: number;
      /** Server saving estimate for this cart (same estimate the offers sheet shows). */
      estimatedSavingsInr: number | null;
      /** FREE_DELIVERY only: delivery cut the offer gives on the quoted fee. */
      deliveryCutInr: number | null;
    }
  | { found: false; source: "platform" | "merchant"; offerId: number };

export type ServerMissedOfferCompensation = {
  amountInr: number;
  discountInr: number;
  offerKey: string;
  offerId: number;
  offerSource: "platform" | "merchant";
  offerKind: string;
  offerTitle: string;
  /** Marks values computed by the server (stored in pending checkout metadata). */
  serverVerified: true;
};

export type ResolveMissedOfferResult =
  | { ok: true; compensation: ServerMissedOfferCompensation }
  | { ok: false; code: "CHECKOUT_OFFER_CHANGED"; reason: string; message: string };

const CHANGED_MESSAGE =
  "This offer has changed or is no longer available. Please review your bill and try again.";

function reject(reason: string): ResolveMissedOfferResult {
  return { ok: false, code: "CHECKOUT_OFFER_CHANGED", reason, message: CHANGED_MESSAGE };
}

/**
 * Decide the unlock's wallet add and discount from the server probe.
 *
 * - wallet add = min(server shortfall, ₹500); the client may not send less than that.
 * - discount = the server saving; a client value lower than it is kept (never pay more
 *   than the screen promised), a value more than ₹1 above it is rejected as stale.
 */
export function resolveServerMissedOfferCompensation(args: {
  request: MissedOfferRequest;
  probe: MissedOfferProbe;
  isSelfPickup: boolean;
}): ResolveMissedOfferResult {
  const { request, probe, isSelfPickup } = args;
  if (isSelfPickup) return reject("self_pickup");
  if (!probe.found) return reject("offer_not_found");
  if (probe.source !== request.offerSource || probe.offerId !== request.offerId) {
    return reject("offer_mismatch");
  }
  if (!probe.lockedOnlyByMinCart) return reject(probe.blockedReason ?? "not_unlockable");

  const shortfallPaise = Math.ceil(Math.max(0, probe.shortfallInr)) * 100;
  if (shortfallPaise <= 0) return reject("not_locked_by_min_cart");
  const walletAddPaise = Math.min(shortfallPaise, MAX_MISSED_OFFER_WALLET_ADD_INR * 100);

  const kind = String(probe.offerKind ?? "").toUpperCase();
  let serverSavePaise: number;
  if (kind === "FREE_DELIVERY") {
    if (probe.deliveryCutInr == null || !(probe.deliveryCutInr > 0)) {
      return reject("no_delivery_fee_to_waive");
    }
    serverSavePaise = toPaise(probe.deliveryCutInr);
  } else {
    if (probe.estimatedSavingsInr == null || !(probe.estimatedSavingsInr > 0)) {
      return reject("no_saving");
    }
    serverSavePaise = toPaise(probe.estimatedSavingsInr);
  }
  if (!(serverSavePaise > 0)) return reject("no_saving");
  if (!isFairGatiCashUnlockPaise(walletAddPaise, serverSavePaise)) return reject("unfair_unlock");

  const tolerancePaise = MISSED_OFFER_TOLERANCE_INR * 100;

  // Wallet add: the client may not top up less than the real shortfall.
  if (request.amountInr != null) {
    const clientAddPaise = toPaise(request.amountInr);
    if (clientAddPaise + tolerancePaise < walletAddPaise) return reject("wallet_add_too_low");
  }

  // Discount: never above the server saving.
  let discountPaise = serverSavePaise;
  if (request.discountInr != null) {
    const clientSavePaise = toPaise(request.discountInr);
    if (clientSavePaise > serverSavePaise + tolerancePaise) return reject("discount_too_high");
    if (clientSavePaise > 0) discountPaise = Math.min(clientSavePaise, serverSavePaise);
  }

  return {
    ok: true,
    compensation: {
      amountInr: fromPaise(walletAddPaise),
      discountInr: fromPaise(discountPaise),
      offerKey: request.offerKey,
      offerId: probe.offerId,
      offerSource: probe.source,
      offerKind: kind || "DISCOUNT",
      offerTitle: (probe.title || request.offerTitle || "Offer").slice(0, 200),
      serverVerified: true,
    },
  };
}
