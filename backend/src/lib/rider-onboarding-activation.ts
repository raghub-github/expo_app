import { getDb } from "../db/client.js";
import {
  onboardingPayments,
  riderDocumentFiles,
  riderDocuments,
  riderVehicles,
  riders,
} from "../db/schema.js";
import { and, eq, inArray } from "drizzle-orm";
import {
  checkIdentityDocsVerified,
  decideRiderActivation,
  readVehicleChoiceFromDocs,
  strictVehicleDocsVerified,
} from "./rider-activation-rules.js";

async function checkOnboardingPaymentCompleted(riderId: number): Promise<boolean> {
  const db = getDb();
  const [payment] = await db
    .select({ id: onboardingPayments.id })
    .from(onboardingPayments)
    .where(and(eq(onboardingPayments.riderId, riderId), eq(onboardingPayments.status, "completed")))
    .limit(1);

  return Boolean(payment);
}

/** Activate rider when identity + vehicle docs are verified and onboarding fee is paid. */
export async function tryActivateRiderIfEligible(riderId: number): Promise<boolean> {
  const db = getDb();

  const [rider] = await db.select().from(riders).where(eq(riders.id, riderId)).limit(1);
  if (!rider) return false;
  if (rider.status === "BLOCKED" || rider.status === "BANNED") {
    return false;
  }

  const { riderHasManualOnboardingVerificationPending, ensureOnboardingVerificationPendingTicket } =
    await import("./onboarding-verification-pending-ticket.js");
  const manualPending = await riderHasManualOnboardingVerificationPending(riderId);

  // Already live with only secondary-vehicle / skipped pending docs → stay ACTIVE.
  // Wrongly activated while first-vehicle onboarding docs still need review → demote.
  if (rider.status === "ACTIVE" || rider.onboardingStage === "ACTIVE") {
    if (!manualPending) return true;

    const paymentCompleted = await checkOnboardingPaymentCompleted(riderId);
    await db
      .update(riders)
      .set({
        status: "INACTIVE",
        onboardingStage: paymentCompleted ? "APPROVAL" : "PAYMENT",
        kycStatus: "REVIEW",
        updatedAt: new Date(),
      })
      .where(eq(riders.id, riderId));
    if (paymentCompleted) {
      await ensureOnboardingVerificationPendingTicket(riderId).catch(() => undefined);
    }
    return false;
  }

  const allDocs = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.riderId, riderId));

  const docIds = allDocs.map((d) => d.id);
  const allFiles =
    docIds.length > 0
      ? await db
          .select({
            documentId: riderDocumentFiles.documentId,
            side: riderDocumentFiles.side,
          })
          .from(riderDocumentFiles)
          .where(inArray(riderDocumentFiles.documentId, docIds))
      : [];

  const filesByDocId = new Map<number, { side?: string | null }[]>();
  for (const f of allFiles) {
    const list = filesByDocId.get(f.documentId) ?? [];
    list.push({ side: f.side });
    filesByDocId.set(f.documentId, list);
  }

  const [vehicle] = await db
    .select()
    .from(riderVehicles)
    .where(eq(riderVehicles.riderId, riderId))
    .limit(1);

  // Every mandatory document must be VERIFIED before a rider goes live (rider-activation-rules.ts):
  // identity, a driving licence, an RC or rental proof, EV / rental proof for EVs and every document
  // the vehicle type's catalog entry requires. An onboarding soft-skip ("DL later") is not verified.
  const identityVerified = checkIdentityDocsVerified(allDocs, filesByDocId);
  const vehicleChoice = readVehicleChoiceFromDocs(allDocs);
  let requiredDocs: string[] | null = null;
  try {
    const { readRequiredDocsForVehicleChoice } = await import("./rider-onboarding-progress.js");
    requiredDocs = await readRequiredDocsForVehicleChoice(vehicleChoice ?? vehicle?.vehicleType ?? null);
  } catch {
    requiredDocs = null; // catalog unreadable: the long-standing DL + RC/rental (+EV) rule still applies
  }
  const vehicleDocsVerified = strictVehicleDocsVerified({
    docs: allDocs,
    filesByDocId,
    vehicleType: [vehicle?.vehicleType, vehicleChoice].filter(Boolean).join(" ") || null,
    requiredDocs,
  });

  // RIDER_ELIGIBILITY_MODE=enforce adds the service-eligibility gate on top of the document rule
  // (it never replaces it). Infra errors leave the gate unevaluated; the document rule still holds.
  let enforceEligibility = false;
  let eligibilityGate: boolean | null = null;
  if (identityVerified && vehicleDocsVerified) {
    try {
      const { eligibilityEnforcementMode, resolveRiderAllServiceEligibilityAtLocation } = await import(
        "../modules/rider-eligibility/riderEligibility.service.js"
      );
      enforceEligibility = eligibilityEnforcementMode() === "enforce";
      if (enforceEligibility) {
        const { allowOnboardingWithZeroEligibility } = await import(
          "../modules/rider-eligibility/onboardingEligibility.service.js"
        );
        const [loc] = await db
          .select({ state: riders.state, pincode: riders.pincode, lat: riders.lat, lon: riders.lon })
          .from(riders)
          .where(eq(riders.id, riderId))
          .limit(1);
        const { services } = await resolveRiderAllServiceEligibilityAtLocation({
          riderId,
          lat: loc?.lat ?? null,
          lng: loc?.lon ?? null,
          pincode: loc?.pincode ?? null,
          state: loc?.state ?? null,
        });
        const eligibleCount = Object.values(services).filter((s) => s.eligible).length;
        eligibilityGate = eligibleCount > 0 || allowOnboardingWithZeroEligibility();
      }
    } catch {
      eligibilityGate = null;
    }
  }

  const paymentCompleted = await checkOnboardingPaymentCompleted(riderId);
  const decision = decideRiderActivation({
    status: rider.status,
    identityVerified,
    vehicleDocsVerified,
    enforceEligibility,
    eligibilityGate,
    manualReviewPending: manualPending,
    paymentCompleted,
  });

  if (decision.action === "none") return false;

  // Manual first-vehicle / KYC doc review must finish before KYC APPROVED + ACTIVE.
  if (decision.action === "manual_review") {
    await db
      .update(riders)
      .set({
        status: "INACTIVE",
        onboardingStage: decision.onboardingStage,
        kycStatus: "REVIEW",
        updatedAt: new Date(),
      })
      .where(eq(riders.id, riderId));
    if (paymentCompleted) {
      await ensureOnboardingVerificationPendingTicket(riderId).catch(() => undefined);
    }
    return false;
  }

  if (decision.action === "await_payment") {
    await db
      .update(riders)
      .set({
        // Docs verified but unpaid — not fully approved for go-live yet.
        kycStatus: "REVIEW",
        onboardingStage: "PAYMENT",
        status: "INACTIVE",
        updatedAt: new Date(),
      })
      .where(eq(riders.id, riderId));

    void import("../modules/referral/referral.engine.js")
      .then(({ evaluateRiderReferralOnKycApproved }) =>
        evaluateRiderReferralOnKycApproved({ riderId }),
      )
      .catch(() => undefined);

    return false;
  }

  await db
    .update(riders)
    .set({
      kycStatus: "APPROVED",
      onboardingStage: "ACTIVE",
      status: "ACTIVE",
      updatedAt: new Date(),
    })
    .where(eq(riders.id, riderId));

  void import("../modules/referral/referral.engine.js")
    .then(({ evaluateRiderReferralOnKycApproved }) =>
      evaluateRiderReferralOnKycApproved({ riderId }),
    )
    .catch((err) =>
      console.warn("[tryActivateRiderIfEligible] referral kyc hook failed", (err as Error).message),
    );

  return true;
}
