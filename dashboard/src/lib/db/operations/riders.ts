/**
 * Database Operations for Riders
 * Handles all CRUD operations for rider and document management
 */

import { getDb } from "../client";
import { riders, riderDocuments, riderVehicles, riderAddresses, riderDocumentFiles, riderPaymentMethods, onboardingPayments } from "../schema";
import { eq, and, desc, inArray, isNull, ne, notInArray, sql, count } from "drizzle-orm";
import { getSystemUserById } from "./users";
import {
  areAllRequiredSidesApproved,
  buildSideVerificationPatch,
  isCompositeBaseType,
  isSideVerified,
  parseDisplayDocType,
  readSideVerification,
} from "@/lib/rider-document-side-verification";
import {
  applyRcManualReviewDecision,
  readRcDocumentVersion,
  resolveRcVerificationState,
} from "@/lib/rider-rc-verification-state";
import {
  buildManualApproveFields,
  buildManualRejectFields,
  CRITICAL_IDENTITY_DOC_TYPES,
  isCanonicallyVerified,
  logDocAggregate,
  logDocVerify,
  normalizeDocType,
} from "@/lib/rider-document-verification-pipeline";
import { syncDownstreamAfterDocumentChange } from "@/lib/rider-document-downstream-sync";
import {
  areVehicleDocsSubmitted,
  areVehicleDocsVerified,
  buildDashboardOnboardingProgress,
  isOnboardingDocSkipped,
  readVehicleSelectionMeta,
} from "@/lib/rider-vehicle-onboarding-docs";
import {
  isAadhaarDocType,
  readAadhaarDocumentName,
  resolveRiderNameFromVerifiedAadhaar,
} from "@/lib/rider-aadhaar-display-name";
import {
  computeOnboardingProgressPct,
  resolveLastAndNextProgressSteps,
} from "@/lib/rider-onboarding-stage-machine";

/**
 * Get rider by ID
 */
export async function getRiderById(id: number) {
  const db = getDb();
  
  const [rider] = await db
    .select()
    .from(riders)
    .where(eq(riders.id, id))
    .limit(1);
  
  return rider || null;
}

/**
 * Get all documents for a rider
 */
export async function getRiderDocuments(riderId: number) {
  const db = getDb();
  
  const documents = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.riderId, riderId))
    .orderBy(desc(riderDocuments.createdAt));
  
  return documents;
}

/**
 * Get all documents for a rider with verifier information
 */
export async function getRiderDocumentsWithVerifier(riderId: number) {
  const documents = await getRiderDocuments(riderId);
  
  // Fetch verifier information for each document
  const documentsWithVerifier = await Promise.all(
    documents.map(async (doc) => {
      let verifierName = null;
      if (doc.verifierUserId) {
        const verifier = await getSystemUserById(doc.verifierUserId);
        verifierName = verifier?.fullName || null;
      }
      return {
        ...doc,
        verifierName,
      };
    })
  );
  
  return documentsWithVerifier;
}

/**
 * Get active vehicle for a rider (if any)
 */
export async function getRiderActiveVehicle(riderId: number) {
  const db = getDb();
  const [vehicle] = await db
    .select()
    .from(riderVehicles)
    .where(and(eq(riderVehicles.riderId, riderId), eq(riderVehicles.isActive, true)))
    .limit(1);
  return vehicle || null;
}

/**
 * Get addresses for a rider (rider_addresses). Primary first, then by created_at.
 */
export async function getRiderAddresses(riderId: number) {
  const db = getDb();
  const rows = await db
    .select()
    .from(riderAddresses)
    .where(eq(riderAddresses.riderId, riderId))
    .orderBy(desc(riderAddresses.isPrimary), desc(riderAddresses.createdAt));
  return rows;
}

/**
 * Get document files by document IDs (for multi-file docs: front/back, etc.)
 */
export async function getRiderDocumentFilesByDocumentIds(documentIds: number[]) {
  if (documentIds.length === 0) return [];
  const db = getDb();
  return db
    .select()
    .from(riderDocumentFiles)
    .where(inArray(riderDocumentFiles.documentId, documentIds))
    .orderBy(riderDocumentFiles.documentId, riderDocumentFiles.sortOrder, riderDocumentFiles.id);
}

/**
 * Get payment methods for a rider (bank/UPI; exclude soft-deleted)
 */
export async function getRiderPaymentMethods(riderId: number) {
  const db = getDb();
  return db
    .select()
    .from(riderPaymentMethods)
    .where(and(eq(riderPaymentMethods.riderId, riderId), isNull(riderPaymentMethods.deletedAt)))
    .orderBy(desc(riderPaymentMethods.createdAt));
}

/**
 * Get rider with all documents (with files), active vehicle, addresses, and payment methods
 */
export async function getRiderWithDocuments(id: number) {
  const rider = await getRiderById(id);
  if (!rider) {
    return null;
  }

  const [documents, vehicle, addresses, paymentMethods] = await Promise.all([
    getRiderDocumentsWithVerifier(id),
    getRiderActiveVehicle(id),
    getRiderAddresses(id),
    getRiderPaymentMethods(id),
  ]);

  const docIds = documents.map((d) => d.id);
  const allFiles = await getRiderDocumentFilesByDocumentIds(docIds);
  const filesByDocId = new Map<number, typeof allFiles>();
  for (const f of allFiles) {
    const list = filesByDocId.get(f.documentId) || [];
    list.push(f);
    filesByDocId.set(f.documentId, list);
  }

  const documentsWithFiles = documents.map((doc) => ({
    ...doc,
    files: filesByDocId.get(doc.id) || [],
  }));

  return {
    rider,
    documents: documentsWithFiles,
    vehicle,
    addresses,
    paymentMethods,
  };
}

/**
 * Get document by ID
 */
export async function getRiderDocumentById(docId: number) {
  const db = getDb();
  
  const [document] = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.id, docId))
    .limit(1);
  
  return document || null;
}

/**
 * Update rider document
 */
export async function updateRiderDocument(
  docId: number,
  updates: {
    docNumber?: string | null;
    fileUrl?: string;
    r2Key?: string;
    metadata?: Record<string, any>;
  }
) {
  const db = getDb();
  
  const [updated] = await db
    .update(riderDocuments)
    .set({
      ...updates,
      ...(updates.metadata && { metadata: updates.metadata }),
    })
    .where(eq(riderDocuments.id, docId))
    .returning();
  
  return updated || null;
}

/**
 * Update rider KYC + onboarding stage in one DB round-trip (faster than two separate updates).
 * Prefer syncRiderOnboardingState / stage machine — do not use to jump unpaid riders to APPROVAL.
 */
export async function updateRiderKycAndStage(
  riderId: number,
  kycStatus: "APPROVED",
  stage: "PAYMENT" | "APPROVAL" | "KYC"
) {
  const db = getDb();
  const [updated] = await db
    .update(riders)
    .set({
      kycStatus: kycStatus as any,
      onboardingStage: stage as any,
      updatedAt: new Date(),
    })
    .where(eq(riders.id, riderId))
    .returning();
  return updated || null;
}

/**
 * Approve rider document (whole doc or one front/back side). Returns approved doc + final rider state.
 */
export async function approveRiderDocument(
  docId: number,
  agentId: number,
  options?: {
    displayDocType?: string;
    expectedDocumentVersion?: number | null;
    electronicVerify?: {
      verifiedData: Record<string, unknown>;
      docNumber?: string | null;
      /** Full account number for bank_proof EV (not stored in doc_number). */
      bankAccount?: string | null;
      ifsc?: string | null;
      verificationId?: string | null;
      providerReference?: string | null;
      confidence?: number | null;
      provider?: string | null;
    };
  }
): Promise<{
  approved: Record<string, unknown>;
  riderState: { kycStatus: string; onboardingStage: string; status: string };
  displayDocType?: string;
  sideVerified?: boolean;
} | null> {
  const db = getDb();

  const [current] = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.id, docId))
    .limit(1);

  if (!current) return null;

  const parsed = parseDisplayDocType(options?.displayDocType);
  const isSideApproval =
    parsed &&
    parsed.side &&
    isCompositeBaseType(current.docType) &&
    parsed.baseType === current.docType;

  const ev = options?.electronicVerify;
  const verifiedData = ev?.verifiedData && typeof ev.verifiedData === "object" ? ev.verifiedData : null;
  const docTypeStr = String(current.docType);
  const isRcDoc = docTypeStr === "rc";
  const isDlDoc = docTypeStr === "dl" || docTypeStr.startsWith("dl_");
  const isBankDoc = docTypeStr === "bank_proof";
  const isAadhaarDoc =
    docTypeStr === "aadhaar" || docTypeStr.startsWith("aadhaar");

  // DL/PAN/Aadhaar: person name. RC: vehicle owner. Bank: name_at_bank.
  const holderName = verifiedData
    ? isRcDoc
      ? String(
          verifiedData.owner ||
            verifiedData.owner_name ||
            verifiedData.name ||
            verifiedData.holder_name ||
            "",
        ).trim()
      : isBankDoc
        ? String(
            verifiedData.name_at_bank ||
              verifiedData.name ||
              verifiedData.holder_name ||
              "",
          ).trim()
        : String(
            verifiedData.name ||
              verifiedData.holder_name ||
              verifiedData.registered_name ||
              verifiedData.full_name ||
              "",
          ).trim()
    : "";
  const dobRaw = verifiedData
    ? String(verifiedData.dob || verifiedData.date_of_birth || "").trim()
    : "";
  const dobIso = /^\d{4}-\d{2}-\d{2}/.test(dobRaw) ? dobRaw.slice(0, 10) : null;
  const projectedDocNumber = (() => {
    const fromEv = ev?.docNumber?.trim() || "";
    if (fromEv) {
      if (isBankDoc) {
        const digits = fromEv.replace(/\D/g, "");
        return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : fromEv;
      }
      return isRcDoc || isDlDoc
        ? fromEv.toUpperCase().replace(/[^A-Z0-9]/g, "")
        : fromEv;
    }
    if (!verifiedData) return current.docNumber ?? null;
    if (isRcDoc) {
      return String(verifiedData.reg_no || verifiedData.vehicle_number || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "") || current.docNumber;
    }
    if (isDlDoc) {
      return String(verifiedData.dl_number || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "") || current.docNumber;
    }
    if (isBankDoc) {
      const masked = String(
        verifiedData.account_number_masked || verifiedData.bankAccountMasked || "",
      ).trim();
      return masked || current.docNumber;
    }
    return current.docNumber ?? null;
  })();

  const normalizeRcPlate = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    const v = String(raw)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
    return v.length >= 4 ? v : null;
  };
  const previousRcPlate = isRcDoc ? normalizeRcPlate(current.docNumber) : null;
  const nextRcPlate = isRcDoc ? normalizeRcPlate(projectedDocNumber) : null;
  const isRcPlateReplace =
    Boolean(previousRcPlate) &&
    Boolean(nextRcPlate) &&
    previousRcPlate !== nextRcPlate;
  const pendingPlaceholderUrl = (() => {
    const url = String(current.fileUrl || "").trim().toLowerCase();
    return !url || url === "pending" || url === "n/a";
  })();

  const electronicPatch = ev
    ? {
        // Dashboard Cashfree electronic — same DB fields as app APP_VERIFIED path
        // (verified + auto_verified + requires_manual_review=false + doc_number).
        // Method stays CASHFREE_AUTO so UI can label "Dashboard electronic".
        verificationMethod: "CASHFREE_AUTO" as const,
        verificationStatus: "auto_verified" as const,
        requiresManualReview: false,
        docNumber: projectedDocNumber ?? null,
        extractedName: holderName || current.extractedName,
        extractedDob: isRcDoc || isBankDoc ? current.extractedDob : dobIso || current.extractedDob,
        lastVerificationId: ev.verificationId ?? current.lastVerificationId ?? null,
        lastProviderReference: ev.providerReference ?? current.lastProviderReference ?? null,
        // Wrong RC → new RC: drop old photo refs so UI / vehicle don't keep stale image.
        // Pending stub (no rider upload): mark electronic so the rider app treats the step done.
        ...(isRcPlateReplace || pendingPlaceholderUrl
          ? {
              fileUrl: "electronic_verified",
              r2Key: isRcPlateReplace ? (null as string | null) : current.r2Key,
            }
          : {}),
        extractedDataSummary: {
          verifiedData: verifiedData ?? {},
          provider: ev.provider ?? "cashfree",
          confidence: ev.confidence ?? null,
          method: "CASHFREE_AUTO",
          source: "rider_dashboard_electronic",
        },
        metadata: {
          ...(current.metadata && typeof current.metadata === "object"
            ? (current.metadata as Record<string, unknown>)
            : {}),
          digilockerVerified:
            docTypeStr === "aadhaar" || docTypeStr.startsWith("aadhaar"),
          cashfreeProvider: "cashfree",
          cashfreeVerifiedData: verifiedData ?? {},
          ...(docTypeStr === "pan" && projectedDocNumber
            ? {
                panNumber: String(projectedDocNumber)
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, ""),
              }
            : {}),
          ...(docTypeStr === "aadhaar" || docTypeStr.startsWith("aadhaar")
            ? {
                aadhaarNumber: String(projectedDocNumber || current.docNumber || "").replace(
                  /\D/g,
                  "",
                ),
              }
            : {}),
          ...(isDlDoc && projectedDocNumber
            ? {
                dlNumber: String(projectedDocNumber)
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, ""),
                identityDocument: true,
              }
            : {}),
          ...(isRcDoc && projectedDocNumber
            ? {
                rcNumber: String(projectedDocNumber)
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, ""),
                ...(holderName ? { rcOwnerName: holderName } : {}),
                vehicleVerificationOnly: true,
              }
            : {}),
          ...(isBankDoc
            ? {
                ...(projectedDocNumber
                  ? { bankAccountMasked: projectedDocNumber }
                  : {}),
                ...(holderName ? { bankHolderName: holderName } : {}),
                ...(ev?.ifsc
                  ? { ifsc: String(ev.ifsc).trim().toUpperCase() }
                  : {}),
                bankVerificationOnly: true,
              }
            : {}),
        },
      }
    : null;

  let approved: typeof current;

  if (isSideApproval && parsed!.side) {
    const side = parsed!.side;
    const files = await getRiderDocumentFilesByDocumentIds([docId]);
    const nextMetadata = buildSideVerificationPatch(current.metadata, side, {
      verified: true,
      verificationStatus: "approved",
      verifiedAt: new Date().toISOString(),
      verifierUserId: agentId,
      rejectedReason: null,
    });
    // Electronic verify is a whole-document result (Aadhaar/DL EV does not need a back photo).
    const allSidesApproved =
      Boolean(ev) || areAllRequiredSidesApproved(nextMetadata, files);
    const manualFields = buildManualApproveFields(agentId);

    const [updated] = await db
      .update(riderDocuments)
      .set({
        metadata: nextMetadata,
        verified: allSidesApproved,
        verificationStatus: allSidesApproved
          ? electronicPatch?.verificationStatus ?? "approved"
          : "pending",
        verifiedAt: allSidesApproved ? manualFields.verifiedAt : null,
        verifierUserId: allSidesApproved ? agentId : current.verifierUserId,
        verifiedBy: allSidesApproved ? agentId : current.verifiedBy,
        rejectedReason: allSidesApproved ? null : current.rejectedReason,
        requiresManualReview: allSidesApproved ? false : current.requiresManualReview,
        // Canonical manual method once the whole composite doc is complete (non-EV).
        ...(allSidesApproved && !electronicPatch
          ? { verificationMethod: "MANUAL_UPLOAD" as const }
          : {}),
        ...(allSidesApproved && electronicPatch ? electronicPatch : {}),
        updatedAt: new Date(),
      })
      .where(eq(riderDocuments.id, docId))
      .returning();

    if (!updated) return null;
    approved = updated;

    logDocVerify({
      event: "side_approve",
      riderId: approved.riderId,
      documentId: docId,
      documentType: options?.displayDocType || current.docType,
      oldStatus: current.verificationStatus,
      newStatus: approved.verificationStatus,
      verificationMethod: approved.verificationMethod,
      verifiedBy: agentId,
      allSidesApproved,
      electronic: Boolean(ev),
    });

    if (allSidesApproved && isAadhaarDoc) {
      const docType = String(current.docType);
      const riderPatch: {
        aadhaarNumber?: string;
        name?: string;
        dob?: string;
        updatedAt: Date;
      } = { updatedAt: new Date() };
      if (
        electronicPatch?.docNumber &&
        (docType === "aadhaar" || docType.startsWith("aadhaar"))
      ) {
        const digits = String(electronicPatch.docNumber).replace(/\D/g, "");
        if (digits.length === 12) riderPatch.aadhaarNumber = digits;
      }
      // Aadhaar is the sole source of truth for riders.name / dob.
      // PAN/DL EV must never overwrite profile name after Aadhaar.
      const aadhaarName = holderName || readAadhaarDocumentName(approved);
      if (aadhaarName) riderPatch.name = aadhaarName;
      const aadhaarDob =
        dobIso ||
        (approved.extractedDob ? String(approved.extractedDob).slice(0, 10) : null);
      if (aadhaarDob) riderPatch.dob = aadhaarDob;
      if (riderPatch.aadhaarNumber || riderPatch.name || riderPatch.dob) {
        await db.update(riders).set(riderPatch).where(eq(riders.id, approved.riderId));
      }
      if (electronicPatch) {
        const { maybeAutoVerifyRiderSelfie } = await import("@/lib/rider-selfie-auto-verify");
        await maybeAutoVerifyRiderSelfie(approved.riderId).catch(() => false);
      }
    } else if (allSidesApproved && electronicPatch) {
      const { maybeAutoVerifyRiderSelfie } = await import("@/lib/rider-selfie-auto-verify");
      await maybeAutoVerifyRiderSelfie(approved.riderId).catch(() => false);
    }

    if (allSidesApproved) {
      await syncDownstreamAfterDocumentChange({
        riderId: approved.riderId,
        doc: approved,
        agentId,
        action: "approve",
      });
    }

    const riderState = await recomputeRiderStateAfterDocChange(approved.riderId);
    return {
      approved,
      riderState,
      displayDocType: options?.displayDocType,
      sideVerified: true,
    };
  }

  // Whole-document approval (single-side docs or legacy flow)
  const currentMeta =
    current.metadata && typeof current.metadata === "object"
      ? (current.metadata as Record<string, unknown>)
      : {};
  const rcState = isRcDoc ? resolveRcVerificationState(current) : null;
  let rcManualMeta: Record<string, unknown> | null = null;
  if (isRcDoc && !electronicPatch) {
    if (rcState === "MANUAL_REVIEW_PENDING" || currentMeta.rcOwnerAadhaarMismatch === true) {
      const decision = applyRcManualReviewDecision({
        existing: current,
        action: "approve",
        agentId,
        expectedDocumentVersion: options?.expectedDocumentVersion,
      });
      if (!decision.ok) {
        throw new Error(`${decision.error}: ${decision.message}`);
      }
      rcManualMeta = decision.metadata;
    } else {
      rcManualMeta = {
        ...currentMeta,
        rcVerificationState: "MANUAL_VERIFIED",
        rcReviewedAt: new Date().toISOString(),
        rcReviewedBy: agentId,
        rcReviewMethod: "ADMIN_MANUAL",
        rcRejectionReason: null,
        documentVersion: readRcDocumentVersion(currentMeta),
        activeDocumentVersion: readRcDocumentVersion(currentMeta),
      };
    }
  }

  const manualFields = buildManualApproveFields(agentId);
  const [wholeApproved] = await db
    .update(riderDocuments)
    .set({
      verified: true,
      verificationStatus: electronicPatch?.verificationStatus ?? "approved",
      // Manual path always stores MANUAL_UPLOAD; electronic path overrides via patch.
      verificationMethod: electronicPatch
        ? electronicPatch.verificationMethod
        : "MANUAL_UPLOAD",
      verifiedAt: manualFields.verifiedAt,
      verifierUserId: agentId,
      verifiedBy: agentId,
      rejectedReason: null,
      requiresManualReview: false,
      ...(electronicPatch ?? {}),
      ...(rcManualMeta ? { metadata: rcManualMeta } : {}),
      updatedAt: new Date(),
    })
    .where(eq(riderDocuments.id, docId))
    .returning();

  if (!wholeApproved) return null;
  approved = wholeApproved;

  logDocVerify({
    event: "approve",
    riderId: approved.riderId,
    documentId: docId,
    documentType: current.docType,
    oldStatus: current.verificationStatus,
    newStatus: approved.verificationStatus,
    verificationMethod: approved.verificationMethod,
    verifiedBy: agentId,
    electronic: Boolean(ev),
  });

  // Mirror PAN number / Aadhaar identity onto rider profile.
  // Name + DOB: Aadhaar only — never overwrite from PAN/DL/RC (manual or electronic).
  if (electronicPatch) {
    const docType = String(current.docType);
    const riderPatch: {
      panNumber?: string;
      aadhaarNumber?: string;
      name?: string;
      dob?: string;
      updatedAt: Date;
    } = { updatedAt: new Date() };

    if (electronicPatch.docNumber && docType === "pan") {
      riderPatch.panNumber = String(electronicPatch.docNumber)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
    }
    if (electronicPatch.docNumber && (docType === "aadhaar" || docType.startsWith("aadhaar"))) {
      const digits = String(electronicPatch.docNumber).replace(/\D/g, "");
      if (digits.length === 12) riderPatch.aadhaarNumber = digits;
    }
    const aadhaarName = isAadhaarDoc
      ? holderName || readAadhaarDocumentName(approved)
      : "";
    const aadhaarDob =
      dobIso ||
      (approved.extractedDob ? String(approved.extractedDob).slice(0, 10) : null);
    if (isAadhaarDoc && aadhaarName) riderPatch.name = aadhaarName;
    if (isAadhaarDoc && aadhaarDob) riderPatch.dob = aadhaarDob;

    if (
      riderPatch.panNumber ||
      riderPatch.aadhaarNumber ||
      riderPatch.name ||
      riderPatch.dob
    ) {
      await db.update(riders).set(riderPatch).where(eq(riders.id, approved.riderId));
    }
  } else if (isAadhaarDoc) {
    const aadhaarName = holderName || readAadhaarDocumentName(approved);
    const aadhaarDob =
      dobIso ||
      (approved.extractedDob ? String(approved.extractedDob).slice(0, 10) : null);
    if (aadhaarName || aadhaarDob) {
      await db
        .update(riders)
        .set({
          ...(aadhaarName ? { name: aadhaarName } : {}),
          ...(aadhaarDob ? { dob: aadhaarDob } : {}),
          updatedAt: new Date(),
        })
        .where(eq(riders.id, approved.riderId));
    }
  }

  // Electronic RC approve → same rider_vehicles projection as rider-app onboarding.
  // Wrong plate → new plate: full vehicle replace + purge old RC photos from R2.
  if (electronicPatch && isRcDoc && verifiedData) {
    try {
      if (isRcPlateReplace) {
        try {
          const { riderDocumentFiles } = await import("@/lib/db/schema");
          const { eq } = await import("drizzle-orm");
          const { deleteDocument } = await import("@/lib/services/r2");
          const fileRows = await db
            .select({
              r2Key: riderDocumentFiles.r2Key,
            })
            .from(riderDocumentFiles)
            .where(eq(riderDocumentFiles.documentId, docId));
          const keys = new Set<string>();
          if (current.r2Key?.trim()) keys.add(current.r2Key.trim());
          for (const row of fileRows) {
            if (row.r2Key?.trim()) keys.add(row.r2Key.trim());
          }
          for (const key of keys) {
            try {
              await deleteDocument(key);
            } catch (r2Err) {
              console.warn(
                "[approveRiderDocument] R2 RC photo delete failed:",
                key,
                r2Err instanceof Error ? r2Err.message : r2Err,
              );
            }
          }
          await db
            .delete(riderDocumentFiles)
            .where(eq(riderDocumentFiles.documentId, docId));
        } catch (mediaErr) {
          console.warn(
            "[approveRiderDocument] RC media clear failed:",
            mediaErr instanceof Error ? mediaErr.message : mediaErr,
          );
        }
      }

      const { backendFetch } = await import("@/lib/notif-backend");
      const fileUrl = String(approved.fileUrl || "").trim();
      const rcDocumentUrl =
        isRcPlateReplace
          ? null
          : fileUrl &&
              fileUrl !== "electronic_verified" &&
              fileUrl !== "n/a" &&
              fileUrl !== "pending"
            ? fileUrl
            : null;
      await backendFetch("/v1/verification/project-rider-ev", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rider_id: approved.riderId,
          doc_kind: "vehicle_rc",
          verified_data: verifiedData,
          rc_document_url: rcDocumentUrl,
          previous_registration_number: previousRcPlate,
        }),
      });
    } catch (vehicleErr) {
      console.warn(
        "[approveRiderDocument] RC→rider_vehicles project failed:",
        vehicleErr instanceof Error ? vehicleErr.message : vehicleErr,
      );
    }
  } else if (rcManualMeta && isRcDoc) {
    try {
      const { backendFetch } = await import("@/lib/notif-backend");
      const summary =
        approved.extractedDataSummary && typeof approved.extractedDataSummary === "object"
          ? (approved.extractedDataSummary as Record<string, unknown>)
          : {};
      const cashfree =
        (summary.verifiedData && typeof summary.verifiedData === "object"
          ? (summary.verifiedData as Record<string, unknown>)
          : null) ||
        (rcManualMeta.cashfreeVerifiedData && typeof rcManualMeta.cashfreeVerifiedData === "object"
          ? (rcManualMeta.cashfreeVerifiedData as Record<string, unknown>)
          : null);
      if (cashfree) {
        const fileUrl = String(approved.fileUrl || "").trim();
        await backendFetch("/v1/verification/project-rider-ev", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            rider_id: approved.riderId,
            doc_kind: "vehicle_rc",
            verified_data: cashfree,
            rc_document_url:
              fileUrl &&
              fileUrl !== "electronic_verified" &&
              fileUrl !== "n/a" &&
              fileUrl !== "pending"
                ? fileUrl
                : null,
          }),
        });
      }
      await backendFetch("/v1/verification/notify-rider-rc-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rider_id: approved.riderId, approved: true }),
      });
    } catch (notifyErr) {
      console.warn(
        "[approveRiderDocument] RC manual-review follow-up failed:",
        notifyErr instanceof Error ? notifyErr.message : notifyErr,
      );
    }
  }

  // Electronic bank approve → upsert rider_payment_methods (payout destination).
  if (electronicPatch && isBankDoc && verifiedData) {
    try {
      const accountNumber = String(ev?.bankAccount || "")
        .replace(/\D/g, "");
      const ifsc = String(
        ev?.ifsc ||
          verifiedData.ifsc ||
          (current.metadata && typeof current.metadata === "object"
            ? (current.metadata as Record<string, unknown>).ifsc
            : "") ||
          "",
      )
        .trim()
        .toUpperCase();
      const bankName = String(
        verifiedData.bank_name ||
          (verifiedData.ifsc_details &&
          typeof verifiedData.ifsc_details === "object" &&
          !Array.isArray(verifiedData.ifsc_details)
            ? (verifiedData.ifsc_details as { bank?: string }).bank
            : "") ||
          "",
      ).trim();
      const branch = String(
        verifiedData.branch_name ||
          (verifiedData.ifsc_details &&
          typeof verifiedData.ifsc_details === "object" &&
          !Array.isArray(verifiedData.ifsc_details)
            ? (verifiedData.ifsc_details as { branch?: string }).branch
            : "") ||
          "",
      ).trim() || null;
      const holder =
        holderName ||
        String(verifiedData.name_at_bank || "").trim() ||
        "Account Holder";

      if (/^\d{9,18}$/.test(accountNumber) && /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
        const {
          encryptRiderAccountNumber,
        } = await import("@/lib/rider-bank-account-crypto");
        const { riderPaymentMethods } = await import("@/lib/db/schema");
        const { and, desc, eq, isNull } = await import("drizzle-orm");

        const [existingPm] = await db
          .select()
          .from(riderPaymentMethods)
          .where(
            and(
              eq(riderPaymentMethods.riderId, approved.riderId),
              eq(riderPaymentMethods.methodType, "bank"),
              isNull(riderPaymentMethods.deletedAt),
            ),
          )
          .orderBy(desc(riderPaymentMethods.createdAt))
          .limit(1);

        if (existingPm) {
          await db
            .update(riderPaymentMethods)
            .set({
              accountHolderName: holder,
              bankName: bankName || existingPm.bankName || "Bank",
              ifsc,
              branch,
              accountNumberEncrypted: encryptRiderAccountNumber(accountNumber),
              verificationStatus: "verified",
              verifiedAt: new Date(),
              proofDocumentId: approved.id,
              updatedAt: new Date(),
            })
            .where(eq(riderPaymentMethods.id, existingPm.id));
        } else {
          await db.insert(riderPaymentMethods).values({
            riderId: approved.riderId,
            methodType: "bank",
            accountHolderName: holder,
            bankName: bankName || "Bank",
            ifsc,
            branch,
            accountNumberEncrypted: encryptRiderAccountNumber(accountNumber),
            verificationStatus: "verified",
            verifiedAt: new Date(),
            proofDocumentId: approved.id,
          });
        }

        // Prefer electronic placeholder when no passbook image was uploaded.
        const fileUrl = String(approved.fileUrl || "").trim();
        if (
          !fileUrl ||
          fileUrl === "pending" ||
          fileUrl === "n/a" ||
          fileUrl === "electronic_verified"
        ) {
          await db
            .update(riderDocuments)
            .set({ fileUrl: "electronic_verified", updatedAt: new Date() })
            .where(eq(riderDocuments.id, approved.id));
        }
      }
    } catch (bankErr) {
      console.warn(
        "[approveRiderDocument] bank→payment_methods project failed:",
        bankErr instanceof Error ? bankErr.message : bankErr,
      );
    }
  }

  // Electronic Aadhaar/PAN → auto-verify selfie when already uploaded (same as app).
  if (electronicPatch) {
    const { maybeAutoVerifyRiderSelfie } = await import("@/lib/rider-selfie-auto-verify");
    await maybeAutoVerifyRiderSelfie(approved.riderId).catch(() => false);
  }

  // Same downstream projection for EVERY doc type (RC→vehicle, bank→PM, others no-op).
  await syncDownstreamAfterDocumentChange({
    riderId: approved.riderId,
    doc: approved,
    agentId,
    action: "approve",
  });

  const riderState = await recomputeRiderStateAfterDocChange(approved.riderId);
  return { approved, riderState };
}

type RiderInsert = typeof riders.$inferInsert;

async function recomputeRiderStateAfterDocChange(riderId: number): Promise<{
  kycStatus: string;
  onboardingStage: string;
  status: string;
}> {
  const db = getDb();
  const rider = await getRiderById(riderId);
  const fallbackState = {
    kycStatus: (rider as any)?.kycStatus ?? "PENDING",
    onboardingStage: (rider as any)?.onboardingStage ?? "MOBILE_VERIFIED",
    status: (rider as any)?.status ?? "INACTIVE",
  };
  if (!rider) return fallbackState;

  await markVehicleDocsSubmittedIfAdminCompleted(riderId);

  const allDocs = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.riderId, riderId));

  const docIds = allDocs.map((d) => d.id);
  const allFiles = await getRiderDocumentFilesByDocumentIds(docIds);
  const filesByDocId = new Map<number, typeof allFiles>();
  for (const f of allFiles) {
    const list = filesByDocId.get(f.documentId) || [];
    list.push(f);
    filesByDocId.set(f.documentId, list);
  }

  const vehicles = await db
    .select()
    .from(riderVehicles)
    .where(eq(riderVehicles.riderId, riderId))
    .limit(1);

  const vehicle = vehicles[0];

  const identityVerified = checkIdentityDocsVerifiedFromList(allDocs, filesByDocId);
  const vehicleDocsVerified = checkVehicleDocsVerifiedFromList(allDocs, vehicle?.vehicleType, filesByDocId);
  const identitySubmitted = checkIdentityDocsSubmittedFromList(allDocs, filesByDocId);
  const vehicleReady = checkVehicleDocsSubmittedFromList(allDocs, vehicle?.vehicleType);
  const paymentCompleted = await checkOnboardingPaymentCompleted(riderId);

  const { resolveRiderOnboardingStageTransition } = await import(
    "@/lib/rider-onboarding-stage-machine"
  );
  const next = resolveRiderOnboardingStageTransition({
    currentStage: (rider as any).onboardingStage,
    currentKyc: (rider as any).kycStatus,
    currentStatus: (rider as any).status,
    identitySubmitted,
    identityVerified,
    vehicleReady,
    vehicleVerified: vehicleDocsVerified,
    paymentCompleted,
  });

  const panSkipOverride = Boolean((rider as { panSkipOverride?: boolean | null }).panSkipOverride);
  const aadhaarDoc = allDocs.find((d) => d.docType === "aadhaar" || d.docType === "aadhaar_front");
  const selfieDoc = allDocs.find((d) => d.docType === "selfie" || d.docType === "profile_photo");
  const panDoc = allDocs.find((d) => d.docType === "pan");
  const progress = buildDashboardOnboardingProgress({
    aadhaarVerified: Boolean(aadhaarDoc && isCanonicallyVerified(aadhaarDoc)),
    aadhaarPresent: Boolean(aadhaarDoc),
    selfieVerified: Boolean(selfieDoc && isCanonicallyVerified(selfieDoc)),
    selfiePresent: Boolean(selfieDoc),
    panVerified: Boolean(panDoc && isCanonicallyVerified(panDoc)),
    panPresent: Boolean(panDoc),
    panSkipOverride,
    vehicleReady,
    vehicleVerified: vehicleDocsVerified,
    paymentCompleted,
    onboardingStage: next.onboardingStage,
  });
  const { lastCompletedStep, nextRequiredStep } = resolveLastAndNextProgressSteps(progress);
  const onboardingProgressPct =
    next.onboardingStage === "ACTIVE" ? 100 : computeOnboardingProgressPct(progress);
  const persistedNextStep = next.onboardingStage === "ACTIVE" ? null : nextRequiredStep;
  const progressChanged =
    JSON.stringify((rider as { onboardingProgress?: unknown }).onboardingProgress ?? {}) !==
      JSON.stringify(progress) ||
    ((rider as { nextRequiredStep?: string | null }).nextRequiredStep ?? null) !== persistedNextStep ||
    Number((rider as { onboardingProgressPct?: number | null }).onboardingProgressPct ?? 0) !==
      onboardingProgressPct;

  if (next.changed || progressChanged) {
    await db
      .update(riders)
      .set({
        ...(next.changed
          ? {
              kycStatus: next.kycStatus as RiderInsert["kycStatus"],
              onboardingStage: next.onboardingStage as RiderInsert["onboardingStage"],
              status: next.status as RiderInsert["status"],
            }
          : {}),
        onboardingProgress: progress,
        lastCompletedStep,
        nextRequiredStep: persistedNextStep,
        onboardingProgressPct,
        updatedAt: new Date(),
      })
      .where(eq(riders.id, riderId));
  }

  logDocAggregate({
    riderId,
    identityVerified,
    vehicleVerified: vehicleDocsVerified,
    identitySubmitted,
    vehicleReady,
    paymentCompleted,
    aggregateStatus: next.kycStatus,
    onboardingStage: next.onboardingStage,
    status: next.status,
    changed: next.changed,
  });

  return {
    kycStatus: next.kycStatus,
    onboardingStage: next.onboardingStage,
    status: next.status,
  };
}

/** Re-evaluate rider KYC/onboarding stage/status after docs or payment change. */
export async function syncRiderOnboardingState(riderId: number): Promise<{
  kycStatus: string;
  onboardingStage: string;
  status: string;
}> {
  return recomputeRiderStateAfterDocChange(riderId);
}

// Helper function to check identity docs from list
function isCompositeDocSideComplete(
  doc: { docType: string; verified?: boolean | null; metadata?: unknown },
  side: "front" | "back",
  filesByDocId: Map<number, { side?: string | null }[]>
): boolean {
  if (!isCompositeBaseType(doc.docType)) return false;
  if (doc.verified) return true;
  const files = filesByDocId.get((doc as any).id) ?? [];
  const hasSide = files.some((f) => (f.side || "").toLowerCase() === side);
  if (hasSide) {
    if (isSideVerified(doc.metadata, side)) return true;
    const sv = readSideVerification(doc.metadata);
    if (Object.keys(sv).length === 0 && doc.verified) return true;
    return false;
  }
  return Boolean(doc.verified);
}

function checkIdentityDocsVerifiedFromList(
  docs: any[],
  filesByDocId: Map<number, { side?: string | null }[]> = new Map()
): boolean {
  const aadhaarRow = docs.find((d) => d.docType === "aadhaar");
  let hasAadhaar = false;
  if (aadhaarRow) {
    hasAadhaar =
      isCompositeDocSideComplete(aadhaarRow, "front", filesByDocId) &&
      isCompositeDocSideComplete(aadhaarRow, "back", filesByDocId);
  } else {
    const hasAadhaarFront = docs.some(
      (d) => d.docType === "aadhaar_front" && isCanonicallyVerified(d),
    );
    const hasAadhaarBack = docs.some(
      (d) => d.docType === "aadhaar_back" && isCanonicallyVerified(d),
    );
    const hasAadhaarSingle = docs.some(
      (d) => d.docType === "aadhaar" && isCanonicallyVerified(d),
    );
    hasAadhaar = (hasAadhaarFront && hasAadhaarBack) || hasAadhaarSingle;
  }

  const hasSelfie = docs.some(
    (d) =>
      (d.docType === "selfie" || d.docType === "profile_photo") &&
      isCanonicallyVerified(d),
  );

  return hasAadhaar && hasSelfie && isPanIdentityRequirementMet(docs);
}

function hasSubmittedDocFile(doc: { fileUrl?: string | null } | undefined): boolean {
  const url = String(doc?.fileUrl || "").trim().toLowerCase();
  return Boolean(url) && url !== "pending" && url !== "n/a";
}

function isDashboardCompletedDoc(doc: {
  verified?: boolean | null;
  verificationMethod?: string | null;
  verificationStatus?: string | null;
  fileUrl?: string | null;
} | undefined): boolean {
  if (!doc) return false;
  if (isCanonicallyVerified(doc)) return true;
  const method = String(doc.verificationMethod || "").toUpperCase();
  if (
    method === "APP_VERIFIED" ||
    method.startsWith("CASHFREE_") ||
    method === "RAZORPAY_BANK"
  ) {
    return true;
  }
  const url = String(doc.fileUrl || "").toLowerCase();
  return url.includes("electronic_verified") || url.includes("digilocker_verified");
}

/**
 * When admin finishes DL+RC (or rental) on the dashboard, mark the same
 * vehicle-submit flag the rider app writes on Continue — so payment is reachable.
 */
async function markVehicleDocsSubmittedIfAdminCompleted(riderId: number): Promise<void> {
  const db = getDb();
  const docs = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.riderId, riderId));

  const dl = docs.find((d) => d.docType === "dl");
  const rc = docs.find((d) => d.docType === "rc");
  const rental = docs.find((d) => d.docType === "rental_proof" || d.docType === "ev_proof");
  const { skipped, flow } = readVehicleSelectionMeta(docs);
  const dlDone = isOnboardingDocSkipped(skipped, "dl") || isDashboardCompletedDoc(dl);
  const rcDone = isOnboardingDocSkipped(skipped, "rc") || isDashboardCompletedDoc(rc);
  const adminVehicleDone =
    flow === "payment" ||
    (flow === "rental_ev"
      ? isDashboardCompletedDoc(rental)
      : (dlDone && rcDone) || isDashboardCompletedDoc(rental));
  if (!adminVehicleDone) return;

  const selection = docs.find((d) => d.docType === "onboarding_vehicle_selection");
  const prevMeta =
    selection?.metadata && typeof selection.metadata === "object"
      ? ({ ...(selection.metadata as Record<string, unknown>) } as Record<string, unknown>)
      : {};
  const choice =
    typeof prevMeta.vehicleChoice === "string" ? prevMeta.vehicleChoice.trim() : "";
  if (!choice) return;

  if (
    prevMeta.vehicleDocsSubmittedFor === choice &&
    typeof prevMeta.vehicleDocsSubmittedAt === "string" &&
    prevMeta.vehicleDocsSubmittedAt
  ) {
    return;
  }

  const nextMeta = {
    ...prevMeta,
    vehicleDocsSubmittedFor: choice,
    vehicleDocsSubmittedAt: new Date().toISOString(),
    submittedFromDashboard: true,
  };

  if (selection) {
    await db
      .update(riderDocuments)
      .set({ metadata: nextMeta, updatedAt: new Date() })
      .where(eq(riderDocuments.id, selection.id));
  }
}

/** Identity docs present enough to continue (verified or awaiting review). */
function checkIdentityDocsSubmittedFromList(
  docs: any[],
  filesByDocId: Map<number, { side?: string | null }[]> = new Map()
): boolean {
  const aadhaarRow = docs.find((d) => d.docType === "aadhaar");
  let aadhaarOk = false;
  if (aadhaarRow) {
    const files = filesByDocId.get(aadhaarRow.id) ?? [];
    const hasFront = files.some((f) => (f.side || "").toLowerCase() === "front");
    const hasBack = files.some((f) => (f.side || "").toLowerCase() === "back");
    aadhaarOk =
      Boolean(aadhaarRow.verified) ||
      isDashboardCompletedDoc(aadhaarRow) ||
      hasSubmittedDocFile(aadhaarRow) ||
      (hasFront && hasBack);
  } else {
    aadhaarOk =
      docs.some((d) => d.docType === "aadhaar_front" && hasSubmittedDocFile(d)) &&
      docs.some((d) => d.docType === "aadhaar_back" && hasSubmittedDocFile(d));
  }

  const selfie = docs.find((d) => d.docType === "selfie");
  const selfieOk = hasSubmittedDocFile(selfie) || Boolean(selfie?.verified);

  const pan = docs.find((d) => d.docType === "pan");
  const panOk = !pan || hasSubmittedDocFile(pan) || Boolean(pan.verified);

  return aadhaarOk && selfieOk && panOk;
}

/**
 * Vehicle docs submitted for payment (presence + explicit submit when metadata exists).
 */
function checkVehicleDocsSubmittedFromList(docs: any[], _vehicleType?: string): boolean {
  return areVehicleDocsSubmitted(docs);
}

function isPanIdentityRequirementMet(
  docs: Array<{
    docType: string;
    verified?: boolean | null;
    verificationStatus?: string | null;
  }>
): boolean {
  const panDoc = docs.find((d) => d.docType === "pan");
  if (!panDoc) return true;
  return isCanonicallyVerified(panDoc);
}

// Helper function to check vehicle docs from list
function checkVehicleDocsVerifiedFromList(
  docs: any[],
  vehicleType?: string,
  filesByDocId: Map<number, { side?: string | null }[]> = new Map()
): boolean {
  return areVehicleDocsVerified(docs, vehicleType, (dlRow) =>
    isCompositeDocSideComplete(dlRow, "front", filesByDocId) &&
    isCompositeDocSideComplete(dlRow, "back", filesByDocId),
  );
}

/**
 * Reject rider document (whole doc or one front/back side).
 * Uses the same aggregate + downstream pipeline as approve for EVERY doc type.
 */
export async function rejectRiderDocument(
  docId: number,
  agentId: number,
  reason: string,
  options?: { displayDocType?: string; expectedDocumentVersion?: number | null }
): Promise<{
  rejected: Record<string, unknown>;
  riderState: { kycStatus: string; onboardingStage: string; status: string };
  displayDocType?: string;
  sideRejected?: boolean;
} | null> {
  const db = getDb();

  const [current] = await db
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.id, docId))
    .limit(1);

  if (!current) return null;

  const parsed = parseDisplayDocType(options?.displayDocType);
  const isSideRejection =
    parsed &&
    parsed.side &&
    isCompositeBaseType(current.docType) &&
    parsed.baseType === current.docType;

  let rejected: typeof current;

  if (isSideRejection && parsed!.side) {
    const side = parsed!.side;
    const nextMetadata = buildSideVerificationPatch(current.metadata, side, {
      verified: false,
      verificationStatus: "rejected",
      verifiedAt: null,
      verifierUserId: agentId,
      rejectedReason: reason,
    });

    const [updated] = await db
      .update(riderDocuments)
      .set({
        metadata: nextMetadata,
        verified: false,
        verificationStatus: "pending",
        verifiedAt: null,
        verifierUserId: agentId,
        verifiedBy: agentId,
        rejectedReason: reason,
        requiresManualReview: true,
        updatedAt: new Date(),
      })
      .where(eq(riderDocuments.id, docId))
      .returning();

    rejected = updated!;
  } else {
    const currentMeta =
      current.metadata && typeof current.metadata === "object"
        ? (current.metadata as Record<string, unknown>)
        : {};
    let rcRejectMeta: Record<string, unknown> | null = null;
    if (String(current.docType) === "rc") {
      const decision = applyRcManualReviewDecision({
        existing: current,
        action: "reject",
        agentId,
        expectedDocumentVersion: options?.expectedDocumentVersion,
        rejectionReason: reason,
      });
      if (!decision.ok && decision.error === "DOCUMENT_VERSION_STALE") {
        throw new Error(`${decision.error}: ${decision.message}`);
      }
      rcRejectMeta = decision.ok
        ? decision.metadata
        : {
            ...currentMeta,
            rcVerificationState: "MANUAL_REJECTED",
            rcReviewedAt: new Date().toISOString(),
            rcReviewedBy: agentId,
            rcReviewMethod: "ADMIN_MANUAL",
            rcRejectionReason: reason,
            documentVersion: readRcDocumentVersion(currentMeta),
            activeDocumentVersion: readRcDocumentVersion(currentMeta),
          };
    }
    const rejectFields = buildManualRejectFields(agentId, reason);
    const [wholeRejected] = await db
      .update(riderDocuments)
      .set({
        ...rejectFields,
        ...(rcRejectMeta ? { metadata: rcRejectMeta } : {}),
      })
      .where(eq(riderDocuments.id, docId))
      .returning();

    rejected = wholeRejected!;
  }

  if (!rejected) return null;

  logDocVerify({
    event: isSideRejection ? "side_reject" : "reject",
    riderId: rejected.riderId,
    documentId: docId,
    documentType: options?.displayDocType || current.docType,
    oldStatus: current.verificationStatus,
    newStatus: rejected.verificationStatus,
    verificationMethod: rejected.verificationMethod,
    verifiedBy: agentId,
  });

  await syncDownstreamAfterDocumentChange({
    riderId: rejected.riderId,
    doc: rejected,
    agentId,
    action: "reject",
    rejectionReason: reason,
  });

  if (String(rejected.docType) === "rc") {
    try {
      const { backendFetch } = await import("@/lib/notif-backend");
      await backendFetch("/v1/verification/notify-rider-rc-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rider_id: rejected.riderId, approved: false }),
      });
    } catch (notifyErr) {
      console.warn(
        "[rejectRiderDocument] RC notify failed:",
        notifyErr instanceof Error ? notifyErr.message : notifyErr,
      );
    }
  }

  let riderState = await recomputeRiderStateAfterDocChange(rejected.riderId);

  // Critical identity / DL rejects: hard-flag KYC REJECTED for non-ACTIVE riders
  // (stage machine alone may leave PENDING when identity incomplete).
  const displayType = normalizeDocType(options?.displayDocType || rejected.docType);
  const isCritical =
    CRITICAL_IDENTITY_DOC_TYPES.has(normalizeDocType(rejected.docType)) ||
    CRITICAL_IDENTITY_DOC_TYPES.has(displayType);
  if (isCritical && riderState.status !== "ACTIVE" && riderState.status !== "BLOCKED") {
    await db
      .update(riders)
      .set({
        kycStatus: "REJECTED" as any,
        updatedAt: new Date(),
      })
      .where(eq(riders.id, rejected.riderId));
    riderState = { ...riderState, kycStatus: "REJECTED" };
  }

  return {
    rejected,
    riderState,
    displayDocType: options?.displayDocType,
    sideRejected: Boolean(isSideRejection),
  };
}

/**
 * Update rider KYC status
 */
export async function updateRiderKycStatus(
  riderId: number,
  kycStatus: "PENDING" | "REJECTED" | "APPROVED" | "REVIEW"
) {
  const db = getDb();
  
  const [updated] = await db
    .update(riders)
    .set({
      kycStatus: kycStatus as any,
      updatedAt: new Date(),
    })
    .where(eq(riders.id, riderId))
    .returning();
  
  return updated || null;
}

/**
 * Update rider onboarding stage
 */
export async function updateRiderOnboardingStage(
  riderId: number,
  stage: "MOBILE_VERIFIED" | "KYC" | "PAYMENT" | "APPROVAL" | "ACTIVE"
) {
  const db = getDb();
  
  const updateData: any = {
    onboardingStage: stage as any,
    updatedAt: new Date(),
  };
  
  // If moving to ACTIVE, also update rider status to ACTIVE
  if (stage === "ACTIVE") {
    updateData.status = "ACTIVE" as any;
  }
  
  const [updated] = await db
    .update(riders)
    .set(updateData)
    .where(eq(riders.id, riderId))
    .returning();
  
  return updated || null;
}

/**
 * Check if onboarding payment is completed
 */
export async function checkOnboardingPaymentCompleted(riderId: number): Promise<boolean> {
  const db = getDb();
  
  const [payment] = await db
    .select()
    .from(onboardingPayments)
    .where(eq(onboardingPayments.riderId, riderId))
    .orderBy(desc(onboardingPayments.createdAt))
    .limit(1);
  
  return payment?.status === 'completed';
}

/**
 * Check if identity documents only are verified (aadhaar + selfie; PAN optional).
 * Used to set onboarding_stage = KYC and kyc_status = APPROVED when identity docs are done
 * but vehicle docs are not yet verified.
 */
export async function checkIdentityDocumentsVerified(riderId: number): Promise<boolean> {
  const documents = await getRiderDocuments(riderId);
  const verifiedTypes = new Set(
    documents.filter((d) => isCanonicallyVerified(d)).map((d) => d.docType),
  );
  const hasAadhaar =
    verifiedTypes.has("aadhaar") ||
    (verifiedTypes.has("aadhaar_front") && verifiedTypes.has("aadhaar_back"));
  const hasSelfie = verifiedTypes.has("selfie") || verifiedTypes.has("profile_photo");
  return hasAadhaar && hasSelfie;
}

/**
 * Check if all required documents are verified for a rider
 * Enhanced to handle EV/Petrol vehicle scenarios and make PAN optional
 * 
 * @param riderId - Rider ID
 * @param vehicleChoice - Optional: 'EV' or 'Petrol' (if not provided, will try to infer from documents)
 * @returns boolean - true if all required documents are verified
 */
export async function checkAllRequiredDocumentsVerified(
  riderId: number, 
  vehicleChoice?: 'EV' | 'Petrol'
): Promise<boolean> {
  const documents = await getRiderDocuments(riderId);
  const rider = await getRiderById(riderId);

  // Determine vehicle choice if not provided
  let vehicleType = vehicleChoice;

  // 1) Prefer explicit rider.vehicleChoice if present ('EV' or 'Petrol')
  if (!vehicleType && rider && typeof (rider as any).vehicleChoice === 'string') {
    const choice = ((rider as any).vehicleChoice as string).toUpperCase();
    if (choice === 'EV' || choice === 'PETROL') {
      vehicleType = choice as 'EV' | 'Petrol';
    }
  }

  // 2) If still unknown, infer from verified documents
  if (!vehicleType) {
    const hasRcOrDl = documents.some(
      (doc) =>
        (doc.docType === "rc" || doc.docType === "dl") && isCanonicallyVerified(doc),
    );
    const hasRentalOrEvProof = documents.some(
      (doc) =>
        (doc.docType === "rental_proof" ||
          doc.docType === "ev_proof" ||
          doc.docType === "ev_ownership_proof") &&
        isCanonicallyVerified(doc),
    );

    if (hasRentalOrEvProof && !hasRcOrDl) {
      vehicleType = "EV";
    } else if (hasRcOrDl) {
      vehicleType = "Petrol";
    }
  }

  // Canonical verified = verified flag OR approved/auto_verified status (any method).
  const allVerifiedDocs = documents.filter((doc) => isCanonicallyVerified(doc));
  const verifiedTypes = new Set(allVerifiedDocs.map((doc) => doc.docType));

  const hasAadhaar =
    verifiedTypes.has("aadhaar") ||
    (verifiedTypes.has("aadhaar_front") && verifiedTypes.has("aadhaar_back"));
  const hasSelfie = verifiedTypes.has("selfie") || verifiedTypes.has("profile_photo");
  if (!hasAadhaar || !hasSelfie) {
    return false;
  }

  if (vehicleType === "EV") {
    const hasRcAndDl =
      verifiedTypes.has("rc") &&
      (verifiedTypes.has("dl") ||
        (verifiedTypes.has("dl_front") && verifiedTypes.has("dl_back")));
    const hasRentalOrEvProof =
      verifiedTypes.has("rental_proof") ||
      verifiedTypes.has("ev_proof") ||
      verifiedTypes.has("ev_ownership_proof");
    return hasRcAndDl || hasRentalOrEvProof;
  }

  const hasRc = verifiedTypes.has("rc");
  const hasDl =
    verifiedTypes.has("dl") ||
    (verifiedTypes.has("dl_front") && verifiedTypes.has("dl_back"));
  return hasRc && hasDl;
}

/**
 * Check if onboarding is complete (documents + payment + approval).
 * Optional rider param avoids an extra getRiderById when caller already has current rider.
 */
export async function checkOnboardingComplete(
  riderId: number,
  riderOverride?: { kycStatus: string; onboardingStage: string; status?: string } | null
): Promise<{ isComplete: boolean; missingSteps: string[] }> {
  const rider = riderOverride ?? (await getRiderById(riderId));
  if (!rider) {
    return { isComplete: false, missingSteps: ['Rider not found'] };
  }

  const missingSteps: string[] = [];

  const documentsVerified = await checkAllRequiredDocumentsVerified(riderId);
  if (!documentsVerified) missingSteps.push('Documents not verified');

  const paymentCompleted = await checkOnboardingPaymentCompleted(riderId);
  if (!paymentCompleted) missingSteps.push('Payment not completed');

  if (rider.kycStatus !== 'APPROVED') missingSteps.push('KYC not approved');
  if (rider.onboardingStage !== 'APPROVAL' && rider.onboardingStage !== 'ACTIVE') {
    missingSteps.push('Onboarding stage not in APPROVAL/ACTIVE');
  }
  // Approval queue requires payment — never treat unpaid APPROVAL as complete.
  if (
    (rider.onboardingStage === "APPROVAL" || rider.onboardingStage === "ACTIVE") &&
    !paymentCompleted
  ) {
    missingSteps.push("Payment not completed");
  }

  return { isComplete: missingSteps.length === 0, missingSteps };
}

/**
 * Admin approval queue eligibility: paid + identity/vehicle submitted.
 * Unpaid riders must never appear as pending approval.
 */
export async function isRiderEligibleForApprovalQueue(riderId: number): Promise<boolean> {
  const rider = await getRiderById(riderId);
  if (!rider) return false;
  if (rider.status === "ACTIVE") return false;

  const paymentCompleted = await checkOnboardingPaymentCompleted(riderId);
  if (!paymentCompleted) return false;

  const allDocs = await getDb()
    .select()
    .from(riderDocuments)
    .where(eq(riderDocuments.riderId, riderId));
  const docIds = allDocs.map((d) => d.id);
  const allFiles = await getRiderDocumentFilesByDocumentIds(docIds);
  const filesByDocId = new Map<number, typeof allFiles>();
  for (const f of allFiles) {
    const list = filesByDocId.get(f.documentId) || [];
    list.push(f);
    filesByDocId.set(f.documentId, list);
  }

  const identitySubmitted = checkIdentityDocsSubmittedFromList(allDocs, filesByDocId);
  const vehicleReady = checkVehicleDocsSubmittedFromList(allDocs);

  const { isEligibleForApprovalQueue } = await import("@/lib/rider-onboarding-stage-machine");
  return isEligibleForApprovalQueue({
    paymentCompleted,
    identitySubmitted,
    vehicleReady,
    onboardingStage: rider.onboardingStage,
  });
}

export type PendingOnboardingRider = {
  id: number;
  name: string | null;
  mobile: string;
  countryCode: string;
  city: string | null;
  state: string | null;
  status: string;
  onboardingStage: string;
  kycStatus: string;
  nextRequiredStep: string | null;
  onboardingProgressPct: number;
  createdAt: string | null;
  updatedAt: string | null;
};

/**
 * Re-run the normal doc-change recompute for riders parked in APPROVAL, so a paid rider whose
 * required docs are all verified is not left waiting for another admin action. Uses the same
 * verified-docs rule as an admin approval (a skipped DL is not verified). Bounded because it
 * runs on the pending-onboarding page load.
 */
async function healPaidRidersStuckInApproval(): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({ id: riders.id })
    .from(riders)
    .where(
      and(
        isNull(riders.deletedAt),
        eq(riders.onboardingStage, "APPROVAL"),
        notInArray(riders.status, ["BLOCKED", "BANNED", "ACTIVE"]),
      ),
    )
    .limit(100);
  for (const row of rows) {
    await recomputeRiderStateAfterDocChange(row.id).catch(() => undefined);
  }
}

function blankRiderName(value: string | null | undefined): boolean {
  return !String(value || "").trim();
}

async function persistRiderNameIfBlank(riderId: number, name: string): Promise<void> {
  const clean = String(name || "").replace(/\s+/g, " ").trim();
  if (clean.length < 2) return;
  const db = getDb();
  await db
    .update(riders)
    .set({ name: clean, updatedAt: new Date() })
    .where(
      and(
        eq(riders.id, riderId),
        sql`(${riders.name} IS NULL OR btrim(${riders.name}) = '')`,
      ),
    );
}

async function loadRiderAadhaarNameDocs(riderIds: number[]) {
  if (riderIds.length === 0) return [];
  const db = getDb();
  return db
    .select({
      riderId: riderDocuments.riderId,
      docType: riderDocuments.docType,
      verified: riderDocuments.verified,
      verificationStatus: riderDocuments.verificationStatus,
      extractedName: riderDocuments.extractedName,
      metadata: riderDocuments.metadata,
      extractedDataSummary: riderDocuments.extractedDataSummary,
    })
    .from(riderDocuments)
    .where(inArray(riderDocuments.riderId, riderIds));
}

async function readVerifiedDigilockerName(riderId: number): Promise<string> {
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT e.details
    FROM verification_requests vr
    JOIN verification_events e ON e.request_id = vr.id
    WHERE vr.subject_type = 'rider'
      AND vr.subject_id = ${riderId}
      AND vr.document_kind::text = 'aadhaar_digilocker'
      AND vr.status::text = 'verified'
    ORDER BY e.created_at DESC
    LIMIT 12
  `);
  const events = rows as unknown as Array<{ details?: unknown }>;
  for (const event of Array.isArray(events) ? events : []) {
    const details =
      event.details && typeof event.details === "object" && !Array.isArray(event.details)
        ? (event.details as Record<string, unknown>)
        : {};
    const verifiedData =
      details.verifiedData && typeof details.verifiedData === "object"
        ? (details.verifiedData as Record<string, unknown>)
        : details;
    const name = readAadhaarDocumentName({
      extractedName: null,
      metadata: verifiedData,
      extractedDataSummary: { verifiedData },
    });
    if (name) return name;
  }
  return "";
}

async function pollPendingDigilockerForRider(riderId: number): Promise<void> {
  try {
    const { backendFetch } = await import("@/lib/notif-backend");
    await backendFetch("/v1/verification/poll/digilocker", {
      method: "POST",
      body: { subject_type: "rider", subject_id: riderId },
    });
  } catch {
    /* List still renders if DigiLocker poll is unavailable. */
  }
}

async function latestDigilockerStillProcessing(riderId: number): Promise<boolean> {
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT status::text AS status
    FROM verification_requests
    WHERE subject_type = 'rider'
      AND subject_id = ${riderId}
      AND document_kind::text = 'aadhaar_digilocker'
    ORDER BY created_at DESC
    LIMIT 1
  `);
  const list = rows as unknown as Array<{ status?: string }>;
  const status = String(list?.[0]?.status || "").toLowerCase();
  return status === "provider_processing" || status === "initiated";
}

/**
 * When Aadhaar is verified, copy the Aadhaar name onto riders.name so the
 * pending-onboarding list and profile can show it.
 */
export async function healRiderNameFromVerifiedAadhaar(
  riderId: number,
  options?: { pollDigilocker?: boolean },
): Promise<string | null> {
  const db = getDb();
  const [rider] = await db
    .select({ id: riders.id, name: riders.name })
    .from(riders)
    .where(eq(riders.id, riderId))
    .limit(1);
  if (!rider) return null;
  if (!blankRiderName(rider.name)) return String(rider.name).trim();

  const docs = await loadRiderAadhaarNameDocs([riderId]);
  let name =
    resolveRiderNameFromVerifiedAadhaar({
      profileName: null,
      documents: docs.filter((doc) => isAadhaarDocType(String(doc.docType))),
    }) || (await readVerifiedDigilockerName(riderId));

  if (!name && options?.pollDigilocker !== false) {
    if (await latestDigilockerStillProcessing(riderId)) {
      await pollPendingDigilockerForRider(riderId);
      const docsAfter = await loadRiderAadhaarNameDocs([riderId]);
      name =
        resolveRiderNameFromVerifiedAadhaar({
          profileName: null,
          documents: docsAfter.filter((doc) => isAadhaarDocType(String(doc.docType))),
        }) || (await readVerifiedDigilockerName(riderId));
    }
  }

  if (name) await persistRiderNameIfBlank(riderId, name);
  return name || null;
}

async function healBlankPendingOnboardingNames(): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({ id: riders.id, name: riders.name })
    .from(riders)
    .where(
      and(
        isNull(riders.deletedAt),
        ne(riders.onboardingStage, "ACTIVE"),
        notInArray(riders.status, ["BLOCKED", "BANNED"]),
        sql`(${riders.name} IS NULL OR btrim(${riders.name}) = '')`,
      ),
    );

  const blankIds = rows.map((row) => row.id);
  if (blankIds.length === 0) return;

  const docs = await loadRiderAadhaarNameDocs(blankIds);
  const docsByRider = new Map<number, typeof docs>();
  for (const doc of docs) {
    const list = docsByRider.get(doc.riderId) || [];
    list.push(doc);
    docsByRider.set(doc.riderId, list);
  }

  const stillBlank: number[] = [];
  for (const riderId of blankIds) {
    const name = resolveRiderNameFromVerifiedAadhaar({
      profileName: null,
      documents: (docsByRider.get(riderId) || []).filter((doc) =>
        isAadhaarDocType(String(doc.docType)),
      ),
    });
    if (name) {
      await persistRiderNameIfBlank(riderId, name);
    } else {
      stillBlank.push(riderId);
    }
  }

  if (stillBlank.length === 0) return;

  const eventNames = await readVerifiedDigilockerNames(stillBlank);
  const unresolved: number[] = [];
  for (const riderId of stillBlank) {
    const fromEvent = eventNames.get(riderId) || "";
    if (fromEvent) {
      await persistRiderNameIfBlank(riderId, fromEvent);
    } else {
      unresolved.push(riderId);
    }
  }

  // DigiLocker can finish after the rider leaves the app. Poll a small batch
  // so a verified Aadhaar name is fetched onto the pending list.
  const processingIds = await ridersWithDigilockerStillProcessing(unresolved);
  await Promise.all(
    processingIds.slice(0, 8).map((riderId) =>
      healRiderNameFromVerifiedAadhaar(riderId, { pollDigilocker: true }),
    ),
  );
}

async function readVerifiedDigilockerNames(riderIds: number[]): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  if (riderIds.length === 0) return names;
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT vr.subject_id AS rider_id, e.details
    FROM verification_requests vr
    JOIN verification_events e ON e.request_id = vr.id
    WHERE vr.subject_type = 'rider'
      AND vr.subject_id IN (${sql.join(
        riderIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      AND vr.document_kind::text = 'aadhaar_digilocker'
      AND vr.status::text = 'verified'
    ORDER BY e.created_at DESC
  `);
  const events = rows as unknown as Array<{ rider_id?: number; details?: unknown }>;
  for (const event of Array.isArray(events) ? events : []) {
    const riderId = Number(event.rider_id);
    if (!Number.isFinite(riderId) || names.has(riderId)) continue;
    const details =
      event.details && typeof event.details === "object" && !Array.isArray(event.details)
        ? (event.details as Record<string, unknown>)
        : {};
    const verifiedData =
      details.verifiedData && typeof details.verifiedData === "object"
        ? (details.verifiedData as Record<string, unknown>)
        : details;
    const name = readAadhaarDocumentName({
      extractedName: null,
      metadata: verifiedData,
      extractedDataSummary: { verifiedData },
    });
    if (name) names.set(riderId, name);
  }
  return names;
}

async function ridersWithDigilockerStillProcessing(riderIds: number[]): Promise<number[]> {
  if (riderIds.length === 0) return [];
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (subject_id) subject_id, status::text AS status
    FROM verification_requests
    WHERE subject_type = 'rider'
      AND subject_id IN (${sql.join(
        riderIds.map((id) => sql`${id}`),
        sql`, `,
      )})
      AND document_kind::text = 'aadhaar_digilocker'
    ORDER BY subject_id, created_at DESC
  `);
  const list = rows as unknown as Array<{ subject_id?: number; status?: string }>;
  return (Array.isArray(list) ? list : [])
    .filter((row) => {
      const status = String(row.status || "").toLowerCase();
      return status === "provider_processing" || status === "initiated";
    })
    .map((row) => Number(row.subject_id))
    .filter((id) => Number.isFinite(id) && id > 0);
}

/**
 * Riders who have not finished onboarding (stage ≠ ACTIVE).
 * Used by control-dashboard "Pending Onboarding" so ops can call and unblock them.
 */
export async function listRidersPendingOnboarding(options?: {
  limit?: number;
  offset?: number;
  stage?: string | null;
  search?: string | null;
}): Promise<{ riders: PendingOnboardingRider[]; total: number }> {
  const db = getDb();
  const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
  const offset = Math.max(0, options?.offset ?? 0);
  const stageFilter = (options?.stage || "").trim().toUpperCase();
  const search = (options?.search || "").trim();

  // Sidebar badge uses limit=1; only heal on the full pending-onboarding page.
  if (limit > 1 || search) {
    await healPaidRidersStuckInApproval();
    await healBlankPendingOnboardingNames();
  }

  const conditions = [
    isNull(riders.deletedAt),
    ne(riders.onboardingStage, "ACTIVE" as any),
    notInArray(riders.status, ["BLOCKED", "BANNED"] as any),
  ];

  if (
    stageFilter &&
    stageFilter !== "ACTIVE" &&
    ["MOBILE_VERIFIED", "KYC", "PAYMENT", "APPROVAL"].includes(stageFilter)
  ) {
    conditions.push(eq(riders.onboardingStage, stageFilter as any));
  }

  if (search) {
    const digits = search.replace(/\D/g, "");
    const gmrMatch = /^GMR(\d+)$/i.exec(search);
    if (gmrMatch) {
      conditions.push(eq(riders.id, Number(gmrMatch[1])));
    } else if (/^\d+$/.test(search) && digits.length <= 6) {
      conditions.push(eq(riders.id, Number(search)));
    } else if (digits.length >= 8) {
      conditions.push(sql`${riders.mobile} LIKE ${"%" + digits.slice(-10)}`);
    } else {
      conditions.push(
        sql`(
          COALESCE(${riders.name}, '') ILIKE ${"%" + search + "%"}
          OR ${riders.mobile} ILIKE ${"%" + search + "%"}
          OR EXISTS (
            SELECT 1
            FROM rider_documents d
            WHERE d.rider_id = ${riders.id}
              AND d.doc_type::text LIKE 'aadhaar%'
              AND (
                d.verified = true
                OR d.verification_status::text IN ('approved', 'auto_verified')
              )
              AND COALESCE(d.extracted_name, '') ILIKE ${"%" + search + "%"}
          )
        )`
      );
    }
  }

  const whereClause = and(...conditions);

  const [totalRow] = await db
    .select({ total: count() })
    .from(riders)
    .where(whereClause);

  const rows = await db
    .select({
      id: riders.id,
      name: riders.name,
      mobile: riders.mobile,
      countryCode: riders.countryCode,
      city: riders.city,
      state: riders.state,
      status: riders.status,
      onboardingStage: riders.onboardingStage,
      kycStatus: riders.kycStatus,
      nextRequiredStep: riders.nextRequiredStep,
      onboardingProgressPct: riders.onboardingProgressPct,
      createdAt: riders.createdAt,
      updatedAt: riders.updatedAt,
    })
    .from(riders)
    .where(whereClause)
    .orderBy(desc(riders.updatedAt), desc(riders.id))
    .limit(limit)
    .offset(offset);

  return {
    total: Number(totalRow?.total ?? 0),
    riders: rows.map((r) => ({
      id: r.id,
      name: r.name ?? null,
      mobile: String(r.mobile ?? ""),
      countryCode: String(r.countryCode ?? "+91"),
      city: r.city ?? null,
      state: r.state ?? null,
      status: String(r.status ?? ""),
      onboardingStage: String(r.onboardingStage ?? ""),
      kycStatus: String(r.kycStatus ?? ""),
      nextRequiredStep: r.nextRequiredStep ?? null,
      onboardingProgressPct: Number(r.onboardingProgressPct ?? 0),
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
      updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
    })),
  };
}

/**
 * Riders in the admin Pending Approval queue: stage APPROVAL + completed onboarding payment.
 * Never include unpaid APPROVAL rows (should be healed by migration / recompute).
 */
export async function listRidersPendingApproval(limit = 100): Promise<
  Array<{
    id: number;
    name: string | null;
    mobile: string;
    onboardingStage: string;
    kycStatus: string;
    status: string;
  }>
> {
  const db = getDb();
  const rows = await db.execute(sql`
    SELECT
      r.id,
      r.name,
      r.mobile,
      r.onboarding_stage AS "onboardingStage",
      r.kyc_status AS "kycStatus",
      r.status
    FROM riders r
    WHERE r.onboarding_stage = 'APPROVAL'
      AND r.status NOT IN ('ACTIVE', 'BLOCKED', 'BANNED')
      AND EXISTS (
        SELECT 1
        FROM onboarding_payments p
        WHERE p.rider_id = r.id
          AND LOWER(TRIM(p.status)) = 'completed'
      )
    ORDER BY r.id DESC
    LIMIT ${limit}
  `);
  const result = rows as unknown as Array<Record<string, unknown>>;
  const candidates = (Array.isArray(result) ? result : []).map((row) => ({
    id: Number(row.id),
    name: (row.name as string | null) ?? null,
    mobile: String(row.mobile ?? ""),
    onboardingStage: String(row.onboardingStage ?? row.onboarding_stage ?? ""),
    kycStatus: String(row.kycStatus ?? row.kyc_status ?? ""),
    status: String(row.status ?? ""),
  }));

  const eligible: typeof candidates = [];
  for (const rider of candidates) {
    if (await isRiderEligibleForApprovalQueue(rider.id)) {
      eligible.push(rider);
    }
  }
  return eligible;
}

/**
 * Get latest document of a specific type for a rider
 */
export async function getLatestDocumentByType(
  riderId: number,
  docType: string
) {
  const db = getDb();
  
  const [document] = await db
    .select()
    .from(riderDocuments)
    .where(
      and(
        eq(riderDocuments.riderId, riderId),
        eq(riderDocuments.docType, docType as any)
      )
    )
    .orderBy(desc(riderDocuments.createdAt))
    .limit(1);
  
  return document || null;
}
