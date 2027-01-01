import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ulid } from "ulid";
import { getDb } from "../../db/client.js";
import { riders, riderDocuments, riderOnboardingVehicleTypes, riderOnboardingDocumentTypes, riderOnboardingVehicleCategories } from "../../db/schema.js";
import { eq, and, asc } from "drizzle-orm";
import { auth } from "../../plugins/auth.js";
import { deleteFromR2, extractKeyFromSignedUrl } from "../../services/r2/r2Service.js";
import { isRiderOwnedStorageKey } from "../../lib/rider-document-r2-keys.js";
import { isOwnRiderRequest } from "../../lib/rider-auth-binding.js";
import { buildRiderDigilockerReturnHtml } from "../../lib/rider-digilocker-return-html.js";
import type { RiderDigilockerReturnPageKind } from "../../lib/rider-digilocker-return-html.js";
import {
  isAadhaarAlreadyRegistered,
  normalizeAadhaarDigits,
} from "../../lib/rider-aadhaar-registration-check.js";
import { isPanAlreadyRegistered, normalizePan } from "../../lib/rider-pan-registration-check.js";
import { isDlAlreadyRegistered, normalizeDlNumber } from "../../lib/rider-dl-registration-check.js";
import { isRcAlreadyRegistered, normalizeRcNumber } from "../../lib/rider-rc-registration-check.js";
import {
  filterSkippableOnboardingDocs,
  loadVehicleDocRequirements,
  validateRequiredVehicleDocs,
} from "../../lib/rider-onboarding-vehicle-doc-rules.js";

function parseRiderIdFromAuthSub(sub: string | undefined | null): number | null {
  if (!sub) return null;
  const match = String(sub).match(/usr_(\d+)/);
  if (match) return parseInt(match[1]!, 10);
  const asNum = parseInt(String(sub), 10);
  return Number.isFinite(asNum) && asNum > 0 ? asNum : null;
}

/** Onboarding acts only for the signed-in rider (see rider-auth-binding.ts). */
const isOwnRider = isOwnRiderRequest;

function forbiddenRiderError(): Error {
  return Object.assign(new Error("Unable to access onboarding for this account."), { statusCode: 403 });
}

/** Prefer JWT rider; only accept body riderId when it matches the token (never trust foreign IDs). */
function resolveExcludeRiderId(
  authSub: string | undefined | null,
  bodyRiderId?: string,
): number | undefined {
  const fromAuth = parseRiderIdFromAuthSub(authSub);
  if (fromAuth != null) return fromAuth;
  if (!bodyRiderId) return undefined;
  const fromBody = parseInt(bodyRiderId, 10);
  return Number.isFinite(fromBody) && fromBody > 0 ? fromBody : undefined;
}

export async function onboardingRoutes(app: FastifyInstance) {
  await app.register(auth, { required: true });

  /**
   * GET /digilocker-return — public Cashfree DigiLocker browser callback.
   * Full path: GET /v1/onboarding/digilocker-return
   * Must use skipAuth (Cashfree has no rider JWT). Returns HTML, never JSON 404.
   */
  app.get(
    "/digilocker-return",
    {
      config: { skipAuth: true },
    },
    async (req, reply) => {
      const q = req.query as Record<string, string | string[] | undefined>;
      const rawVid = q.verification_id ?? q.verificationId;
      const verificationId = String(Array.isArray(rawVid) ? rawVid[0] : rawVid || "").trim();

      let kind: RiderDigilockerReturnPageKind = "pending";
      let status: string | null = null;

      try {
        if (verificationId) {
          const { lookupDigilockerReturnByVerificationId } = await import(
            "../verification/service.js"
          );
          const hit = await lookupDigilockerReturnByVerificationId(verificationId);
          if (!hit.known) {
            kind = "unknown";
            req.log.warn(
              { verificationId, path: req.url },
              "digilocker_return_unknown_verification_id",
            );
          } else {
            status = hit.status ?? null;
            if (status === "verified") kind = "success";
            else if (
              status === "failed" ||
              status === "rejected" ||
              status === "expired" ||
              status === "consent_denied"
            ) {
              kind = "failed";
            } else {
              kind = "pending";
            }
            req.log.info(
              {
                verificationId,
                status,
                kind,
                subjectType: hit.subjectType,
                documentKind: hit.documentKind,
                path: req.url,
              },
              "digilocker_return_callback",
            );
          }
        } else {
          req.log.info({ path: req.url }, "digilocker_return_callback_no_verification_id");
        }
      } catch (err) {
        req.log.error({ err, verificationId, path: req.url }, "digilocker_return_handler_error");
        kind = verificationId ? "unknown" : "pending";
      }

      return reply
        .code(200)
        .type("text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .send(
          buildRiderDigilockerReturnHtml({
            kind,
            verificationId: verificationId || null,
            status,
          }),
        );
    },
  );

  app.get(
    "/vehicle-types",
    {
      schema: {
        querystring: z.object({
          includeInactive: z.enum(["true", "false"]).optional(),
        }),
        response: {
          200: z.object({
            rows: z.array(
              z.object({
                id: z.number(),
                code: z.string(),
                categoryCode: z.string().nullable(),
                label: z.string(),
                hint: z.string().nullable(),
                icon: z.string().nullable(),
                sortOrder: z.number(),
                isActive: z.boolean(),
                onboardingFlow: z.enum(["dl_rc", "rental_ev", "payment"]),
                documentRequirements: z.record(z.string(), z.unknown()),
                infoMessage: z.string().nullable(),
                mapsToVehicleType: z.string().nullable(),
              })
            ),
          }),
        },
      },
    },
    async (req) => {
      const includeInactive =
        (req.query as { includeInactive?: string }).includeInactive === "true";
      const db = getDb();
      const rows = await db
        .select()
        .from(riderOnboardingVehicleTypes)
        .where(includeInactive ? undefined : eq(riderOnboardingVehicleTypes.isActive, true))
        .orderBy(
          asc(riderOnboardingVehicleTypes.sortOrder),
          asc(riderOnboardingVehicleTypes.id)
        );

      return {
        rows: rows.map((row) => ({
          id: row.id,
          code: row.code,
          categoryCode: row.categoryCode,
          label: row.label,
          hint: row.hint,
          icon: row.icon,
          sortOrder: row.sortOrder,
          isActive: row.isActive,
          onboardingFlow: row.onboardingFlow as "dl_rc" | "rental_ev" | "payment",
          documentRequirements:
            row.documentRequirements && typeof row.documentRequirements === "object"
              ? (row.documentRequirements as Record<string, unknown>)
              : {},
          infoMessage: row.infoMessage,
          mapsToVehicleType: row.mapsToVehicleType,
        })),
      };
    }
  );

  app.get(
    "/vehicle-categories",
    {
      schema: {
        querystring: z.object({
          includeInactive: z.enum(["true", "false"]).optional(),
        }),
        response: {
          200: z.object({
            rows: z.array(
              z.object({
                id: z.number(),
                code: z.string(),
                label: z.string(),
                hint: z.string().nullable(),
                icon: z.string().nullable(),
                wheelCount: z.number(),
                sortOrder: z.number(),
                isActive: z.boolean(),
              })
            ),
          }),
        },
      },
    },
    async (req) => {
      const includeInactive =
        (req.query as { includeInactive?: string }).includeInactive === "true";
      const db = getDb();
      const rows = await db
        .select()
        .from(riderOnboardingVehicleCategories)
        .where(
          includeInactive ? undefined : eq(riderOnboardingVehicleCategories.isActive, true)
        )
        .orderBy(
          asc(riderOnboardingVehicleCategories.sortOrder),
          asc(riderOnboardingVehicleCategories.id)
        );

      let categoryRows = rows;
      if (!includeInactive) {
        const activeVehicleRows = await db
          .select({ categoryCode: riderOnboardingVehicleTypes.categoryCode })
          .from(riderOnboardingVehicleTypes)
          .where(eq(riderOnboardingVehicleTypes.isActive, true));
        const codesWithActiveVehicles = new Set(
          activeVehicleRows
            .map((r) => r.categoryCode)
            .filter((code): code is string => Boolean(code))
        );
        categoryRows = rows.filter((row) => codesWithActiveVehicles.has(row.code));
      }

      return {
        rows: categoryRows.map((row) => ({
          id: row.id,
          code: row.code,
          label: row.label,
          hint: row.hint,
          icon: row.icon,
          wheelCount: row.wheelCount,
          sortOrder: row.sortOrder,
          isActive: row.isActive,
        })),
      };
    }
  );

  app.get(
    "/category-service-assignments",
    {
      // Platform config matrix — not rider-specific. Skip JWT/device-session DB
      // so a busy pool cannot hang this boot-critical call for 30s+.
      config: { skipAuth: true },
      schema: {
        response: {
          200: z.object({
            rows: z.array(
              z.object({
                categoryCode: z.string(),
                serviceType: z.enum(["food", "parcel", "person_ride"]),
                isAssigned: z.boolean(),
              })
            ),
            byCategory: z.record(z.string(), z.array(z.enum(["food", "parcel", "person_ride"]))),
            vehicleRows: z.array(
              z.object({
                vehicleTypeCode: z.string(),
                serviceType: z.enum(["food", "parcel", "person_ride"]),
                isAssigned: z.boolean(),
                mapsToVehicleType: z.string().nullable(),
                categoryCode: z.string().nullable(),
                vehicleLabel: z.string(),
              })
            ),
            byMapsToVehicleType: z.record(
              z.string(),
              z.array(z.enum(["food", "parcel", "person_ride"]))
            ),
          }),
        },
      },
    },
    async () => {
      const { listCategoryServiceAssignmentsForApp } = await import(
        "../../lib/rider-vehicle-category-service-assignments.js"
      );
      const { listVehicleTypeServiceAssignmentsForApp } = await import(
        "../../lib/rider-vehicle-type-service-assignments.js"
      );

      const FALLBACK_BY_CATEGORY: Record<string, Array<"food" | "parcel" | "person_ride">> = {
        "2_wheeler": ["food", "parcel", "person_ride"],
        "3_wheeler": ["parcel", "person_ride"],
        "4_wheeler_non_ac": ["person_ride"],
        "4_wheeler_ac": ["person_ride"],
        "4_wheeler": ["person_ride"],
      };

      const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`db_timeout_${ms}ms`)), ms);
          p.then(
            (v) => {
              clearTimeout(timer);
              resolve(v);
            },
            (e) => {
              clearTimeout(timer);
              reject(e);
            }
          );
        });

      let rows: Awaited<ReturnType<typeof listCategoryServiceAssignmentsForApp>> = [];
      let vehicleRows: Awaited<ReturnType<typeof listVehicleTypeServiceAssignmentsForApp>> = [];
      try {
        const settled = await Promise.allSettled([
          withTimeout(listCategoryServiceAssignmentsForApp(), 5_000),
          withTimeout(listVehicleTypeServiceAssignmentsForApp(), 5_000),
        ]);
        if (settled[0].status === "fulfilled") rows = settled[0].value;
        else console.warn("[category-service-assignments] category query failed", settled[0].reason);
        if (settled[1].status === "fulfilled") vehicleRows = settled[1].value;
        else console.warn("[category-service-assignments] vehicle query failed", settled[1].reason);
      } catch (err) {
        console.warn("[category-service-assignments] unexpected failure", err);
      }

      const byCategory: Record<string, Array<"food" | "parcel" | "person_ride">> = {};
      for (const row of rows) {
        if (!row.isAssigned) continue;
        if (!byCategory[row.categoryCode]) byCategory[row.categoryCode] = [];
        byCategory[row.categoryCode]!.push(row.serviceType);
      }
      const categoryAssigned = new Set(
        rows.filter((r) => r.isAssigned).map((r) => `${r.categoryCode}::${r.serviceType}`)
      );
      const byMapsToVehicleType: Record<string, Array<"food" | "parcel" | "person_ride">> = {};
      for (const row of vehicleRows) {
        if (!row.isAssigned || !row.mapsToVehicleType?.trim()) continue;
        const catKey = `${row.categoryCode}::${row.serviceType}`;
        if (!categoryAssigned.has(catKey)) continue;
        const mapsKey = row.mapsToVehicleType.trim().toLowerCase();
        const codeKey = row.vehicleTypeCode.trim().toLowerCase();
        for (const key of [mapsKey, codeKey]) {
          if (!key) continue;
          if (!byMapsToVehicleType[key]) byMapsToVehicleType[key] = [];
          if (!byMapsToVehicleType[key]!.includes(row.serviceType)) {
            byMapsToVehicleType[key]!.push(row.serviceType);
          }
        }
      }

      if (Object.keys(byCategory).length === 0) {
        return {
          rows: [],
          byCategory: FALLBACK_BY_CATEGORY,
          vehicleRows: [],
          byMapsToVehicleType: {},
        };
      }

      return { rows, byCategory, vehicleRows, byMapsToVehicleType };
    }
  );

  app.get(
    "/document-types",
    {
      schema: {
        querystring: z.object({
          includeInactive: z.enum(["true", "false"]).optional(),
          captureGroup: z.enum(["dl_rc", "rental_ev"]).optional(),
        }),
        response: {
          200: z.object({
            rows: z.array(
              z.object({
                id: z.number(),
                code: z.string(),
                label: z.string(),
                hint: z.string().nullable(),
                icon: z.string().nullable(),
                captureGroup: z.enum(["dl_rc", "rental_ev"]),
                requiresTextField: z.boolean(),
                textFieldLabel: z.string().nullable(),
                textFieldPlaceholder: z.string().nullable(),
                minTextLength: z.number(),
                sortOrder: z.number(),
                isActive: z.boolean(),
              })
            ),
          }),
        },
      },
    },
    async (req) => {
      const query = req.query as {
        includeInactive?: string;
        captureGroup?: "dl_rc" | "rental_ev";
      };
      const includeInactive = query.includeInactive === "true";
      const db = getDb();

      const conditions = [];
      if (!includeInactive) {
        conditions.push(eq(riderOnboardingDocumentTypes.isActive, true));
      }
      if (query.captureGroup) {
        conditions.push(eq(riderOnboardingDocumentTypes.captureGroup, query.captureGroup));
      }

      const rows = await db
        .select()
        .from(riderOnboardingDocumentTypes)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(
          asc(riderOnboardingDocumentTypes.captureGroup),
          asc(riderOnboardingDocumentTypes.sortOrder),
          asc(riderOnboardingDocumentTypes.id)
        );

      return {
        rows: rows.map((row) => ({
          id: row.id,
          code: row.code,
          label: row.label,
          hint: row.hint,
          icon: row.icon,
          captureGroup: row.captureGroup as "dl_rc" | "rental_ev",
          requiresTextField: row.requiresTextField,
          textFieldLabel: row.textFieldLabel,
          textFieldPlaceholder: row.textFieldPlaceholder,
          minTextLength: row.minTextLength,
          sortOrder: row.sortOrder,
          isActive: row.isActive,
        })),
      };
    }
  );

  app.post(
    "/check-aadhaar",
    {
      schema: {
        body: z.object({
          aadhaarNumber: z.string().min(1).max(20),
          riderId: z.string().optional(),
        }),
        // Extra rate-limit fields are optional — keep response schema loose.
        response: {
          200: z.object({ registered: z.boolean() }).passthrough(),
        },
      },
    },
    async (req) => {
      const { aadhaarNumber, riderId } = req.body as {
        aadhaarNumber: string;
        riderId?: string;
      };
      const digits = normalizeAadhaarDigits(aadhaarNumber);
      if (!digits) {
        return { registered: false };
      }
      const excludeId = resolveExcludeRiderId(req.auth?.sub, riderId);
      const registered = await isAadhaarAlreadyRegistered(digits, excludeId);
      // check-* must NOT attach Verify Instantly rate-limit fields — opening the
      // screen / typing a number must not consume or display a lock.
      return { registered };
    }
  );

  app.post(
    "/check-pan",
    {
      schema: {
        body: z.object({
          panNumber: z.string().min(1).max(15),
          riderId: z.string().optional(),
        }),
        response: {
          200: z.object({ registered: z.boolean() }).passthrough(),
        },
      },
    },
    async (req) => {
      const { panNumber, riderId } = req.body as {
        panNumber: string;
        riderId?: string;
      };
      const pan = normalizePan(panNumber);
      if (!pan) {
        return { registered: false };
      }
      const excludeId = resolveExcludeRiderId(req.auth?.sub, riderId);
      const registered = await isPanAlreadyRegistered(pan, excludeId);
      return { registered };
    }
  );

  app.post(
    "/check-dl",
    {
      schema: {
        body: z.object({
          dlNumber: z.string().min(1).max(32),
          riderId: z.string().optional(),
        }),
        response: {
          200: z.object({ registered: z.boolean() }).passthrough(),
        },
      },
    },
    async (req) => {
      const { dlNumber, riderId } = req.body as {
        dlNumber: string;
        riderId?: string;
      };
      const dl = normalizeDlNumber(dlNumber);
      if (!dl) {
        return { registered: false };
      }
      const excludeId = resolveExcludeRiderId(req.auth?.sub, riderId);
      const registered = await isDlAlreadyRegistered(dl, excludeId);
      return { registered };
    }
  );

  app.post(
    "/check-rc",
    {
      schema: {
        body: z.object({
          rcNumber: z.string().min(1).max(32),
          riderId: z.string().optional(),
        }),
        response: {
          200: z.object({ registered: z.boolean() }).passthrough(),
        },
      },
    },
    async (req) => {
      const { rcNumber, riderId } = req.body as {
        rcNumber: string;
        riderId?: string;
      };
      const rc = normalizeRcNumber(rcNumber);
      if (!rc) {
        return { registered: false };
      }
      const excludeId = resolveExcludeRiderId(req.auth?.sub, riderId);
      const registered = await isRcAlreadyRegistered(rc, excludeId);
      return { registered };
    }
  );

  // Save onboarding step progress
  app.post(
    "/save-step",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
          step: z.enum(["aadhaar_name", "dl_rc", "rental_ev", "pan_selfie", "location", "bank_account"]),
          data: z.object({
            aadhaarNumber: z.string().optional(),
            fullName: z.string().optional(),
            dob: z.string().optional(),
            fileUrl: z.string().optional(),
            verificationMethod: z.string().optional(),
            dlNumber: z.string().optional(),
            rcNumber: z.string().optional(),
            hasOwnVehicle: z.boolean().optional(),
            vehicleChoice: z.string().optional(),
            vehicleCategoryCode: z.string().optional(),
            /** Specific model name when catalog label lists multiple models (e.g. "Hyundai i10"). */
            vehicleModelLabel: z.string().optional(),
            /** Drop persisted vehicle type when category changed without a new type yet. */
            clearVehicleChoice: z.boolean().optional(),
            onboardingFlow: z.enum(["dl_rc", "rental_ev", "payment"]).optional(),
            submitVehicleDocs: z.boolean().optional(),
            /** Optional docs the rider skipped during vehicle onboarding. */
            skippedOnboardingDocs: z.array(z.string()).optional(),
            /** RC vehicle-type mismatch: switch catalog row to match RC, or re-enter RC. */
            rcVehicleMismatchResolution: z.enum(["switch", "resubmit"]).optional(),
            /** Bank step: rider skipped linking for now (add later from Earnings). */
            skipped: z.boolean().optional(),
            rentalProofSignedUrl: z.string().optional(),
            evProofSignedUrl: z.string().optional(),
            maxSpeedDeclaration: z.number().optional(),
            panNumber: z.string().optional(),
            selfieSignedUrl: z.string().optional(),
            lat: z.number().optional(),
            lon: z.number().optional(),
            city: z.string().optional(),
            state: z.string().optional(),
            pincode: z.string().optional(),
            address: z.string().optional(),
          }),
        }),
        response: {
          200: z.object({ success: z.boolean() }),
          400: z.object({
            error: z.string(),
            message: z.string(),
            missing: z.array(z.string()).optional(),
            invalidSkips: z.array(z.string()).optional(),
          }),
          403: z.object({
            error: z.string(),
            message: z.string(),
          }),
          409: z.object({
            error: z.string(),
            message: z.string(),
          }),
        },
      },
    },
    async (req, reply) => {
      const { riderId, step, data: stepData } = req.body as {
        riderId: string;
        step: string;
        data: Record<string, unknown>;
      };

      const db = getDb();

      // Convert riderId string to integer
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) {
        throw new Error("Invalid rider ID");
      }

      // Never allow writing into another rider's onboarding via a spoofed body.riderId.
      if (!isOwnRider(req.auth, riderIdInt)) {
        return reply.code(403).send({
          error: "forbidden",
          message: "Unable to update onboarding for this account.",
        });
      }

      // Verify rider exists
      const riderRows = await db.select().from(riders).where(eq(riders.id, riderIdInt)).limit(1);
      if (riderRows.length === 0) {
        throw new Error("Rider not found");
      }

      if (step === "aadhaar_name" && stepData.aadhaarNumber) {
        const digits = normalizeAadhaarDigits(String(stepData.aadhaarNumber));
        if (digits && (await isAadhaarAlreadyRegistered(digits, riderIdInt))) {
          return reply.code(409).send({
            error: "aadhaar_already_registered",
            message: "This Aadhaar is already associated with another account.",
          });
        }
      }

      if (step === "pan_selfie" && stepData.selfieSignedUrl) {
        const skipPan = Boolean(riderRows[0]?.panSkipOverride);
        // Admin PAN skip: selfie Continue must not be blocked.
        if (!skipPan) {
          const panDocs = await db
            .select({
              verified: riderDocuments.verified,
              verificationMethod: riderDocuments.verificationMethod,
              rejectedReason: riderDocuments.rejectedReason,
              metadata: riderDocuments.metadata,
              docNumber: riderDocuments.docNumber,
              fileUrl: riderDocuments.fileUrl,
              r2Key: riderDocuments.r2Key,
            })
            .from(riderDocuments)
            .where(
              and(eq(riderDocuments.riderId, riderIdInt), eq(riderDocuments.docType, "pan")),
            )
            .limit(1);
          const pan = panDocs[0];
          const meta =
            pan?.metadata && typeof pan.metadata === "object" && !Array.isArray(pan.metadata)
              ? (pan.metadata as Record<string, unknown>)
              : {};
          if (
            meta.aadhaarCrossCheckOk === false ||
            meta.panNameMismatch === true ||
            meta.crossCheckFailed === true
          ) {
            const method = String(pan?.verificationMethod || "").toUpperCase();
            const panOkNow =
              Boolean(pan?.verified) &&
              !pan?.rejectedReason &&
              (method === "APP_VERIFIED" ||
                method.startsWith("CASHFREE_") ||
                method === "RAZORPAY_BANK");
            // Stale mismatch after a successful re-verify should not block.
            if (!panOkNow) {
              return reply.code(403).send({
                error: "pan_name_mismatch",
                message:
                  "Authorized name should match the name on your Aadhaar. Please verify your PAN details or contact support.",
              });
            }
          }
          const method = String(pan?.verificationMethod || "").toUpperCase();
          const electronicallyOk =
            Boolean(pan?.verified) &&
            (method === "APP_VERIFIED" ||
              method.startsWith("CASHFREE_") ||
              method === "RAZORPAY_BANK");
          const adminOk = Boolean(pan?.verified) && !pan?.rejectedReason;
          const hasPanNumber = Boolean(
            String(pan?.docNumber || stepData.panNumber || "").trim(),
          );
          // Number already captured / pending admin review — do not block selfie next.
          const submittedOk = hasPanNumber && !pan?.rejectedReason;
          if (!electronicallyOk && !adminOk && !submittedOk) {
            return reply.code(403).send({
              error: "pan_required",
              message:
                "PAN verification is required before continuing. Contact GatiMitra Support if you need help.",
            });
          }
        }
      }

      if (step === "pan_selfie" && stepData.panNumber) {
        const pan = normalizePan(String(stepData.panNumber));
        if (pan && (await isPanAlreadyRegistered(pan, riderIdInt))) {
          return reply.code(409).send({
            error: "pan_already_registered",
            message: "This PAN is already associated with another account.",
          });
        }
      }

      if (step === "dl_rc") {
        if (stepData.dlNumber) {
          const dl = normalizeDlNumber(String(stepData.dlNumber));
          if (dl && (await isDlAlreadyRegistered(dl, riderIdInt))) {
            return reply.code(409).send({
              error: "dl_already_registered",
              message: "This driving licence is already associated with another account.",
            });
          }
        }
        if (stepData.rcNumber) {
          const rc = normalizeRcNumber(String(stepData.rcNumber));
          if (rc && (await isRcAlreadyRegistered(rc, riderIdInt))) {
            return reply.code(409).send({
              error: "rc_already_registered",
              message: "This registration certificate is already associated with another account.",
            });
          }
        }
      }

      // Advance onboarding only for document steps (not post-approval home location)
      if (step !== "location") {
        await db
          .update(riders)
          .set({
            onboardingStage: "KYC",
            updatedAt: new Date(),
          })
          .where(eq(riders.id, riderIdInt));
      }

      // Upsert rider documents based on step
      // Store document-specific data in metadata JSONB field
      if (step === "aadhaar_name") {
        const aadhaarDigits = stepData.aadhaarNumber
          ? normalizeAadhaarDigits(String(stepData.aadhaarNumber))
          : null;
        const aadhaarMasked = aadhaarDigits
          ? `${aadhaarDigits.slice(0, 4).replace(/\d/g, "X")}-${aadhaarDigits.slice(4, 8).replace(/\d/g, "X")}-${aadhaarDigits.slice(-4)}`
          : undefined;

        const digilockerVerified =
          stepData.verificationMethod === "cashfree_digilocker" ||
          stepData.verificationMethod === "cashfree_aadhaar_masking" ||
          String(stepData.fileUrl || "").includes("digilocker_verified") ||
          String(stepData.fileUrl || "").includes("aadhaar_masking_verified");

        let dobIso: string | undefined;
        if (typeof stepData.dob === "string" && stepData.dob.trim()) {
          const raw = stepData.dob.trim();
          const ymd = raw.match(/^(\d{4}-\d{2}-\d{2})/);
          if (ymd?.[1]) dobIso = ymd[1];
          else {
            const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
            if (dmy) {
              dobIso = `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
            }
          }
        }

        const riderUpdate: {
          name?: string;
          aadhaarNumber?: string;
          dob?: string;
          updatedAt: Date;
        } = { updatedAt: new Date() };

        if (typeof stepData.fullName === "string" && stepData.fullName.trim()) {
          riderUpdate.name = stepData.fullName.trim();
        }
        if (aadhaarDigits) {
          riderUpdate.aadhaarNumber = aadhaarDigits;
        }
        if (dobIso) {
          riderUpdate.dob = dobIso;
        }

        if (riderUpdate.name || riderUpdate.aadhaarNumber || riderUpdate.dob) {
          await db.update(riders).set(riderUpdate).where(eq(riders.id, riderIdInt));
        }

        // Check if document exists
        const existing = await db
          .select()
          .from(riderDocuments)
          .where(and(
            eq(riderDocuments.riderId, riderIdInt),
            eq(riderDocuments.docType, "aadhaar")
          ))
          .limit(1);

        const sideVerification = digilockerVerified
          ? {
              front: {
                verified: true,
                verificationStatus: "approved",
                verifiedAt: new Date().toISOString(),
              },
              back: {
                verified: true,
                verificationStatus: "approved",
                verifiedAt: new Date().toISOString(),
              },
            }
          : undefined;

        const metadata = {
          aadhaarMasked: aadhaarMasked,
          aadhaarNumber: aadhaarDigits || undefined,
          fullName: stepData.fullName as string | undefined,
          dob: dobIso,
          digilockerVerified: digilockerVerified || undefined,
          verificationMethod: stepData.verificationMethod as string | undefined,
          ...(sideVerification ? { sideVerification } : {}),
        };

        const docFields = {
          extractedName: stepData.fullName as string | undefined,
          extractedDob: dobIso || undefined,
          docNumber: aadhaarDigits || undefined,
          metadata,
          ...(digilockerVerified
            ? {
                verified: true,
                verificationStatus: "auto_verified" as const,
                verificationMethod: "APP_VERIFIED" as const,
                verifiedAt: new Date(),
                rejectedReason: null,
                requiresManualReview: false,
                fileUrl: (stepData.fileUrl as string) || "digilocker_verified",
              }
            : {}),
        };

        if (existing.length > 0) {
          await db
            .update(riderDocuments)
            .set({
              ...docFields,
              docNumber: aadhaarDigits || existing[0]!.docNumber,
            })
            .where(eq(riderDocuments.id, existing[0]!.id));
        } else {
          await db.insert(riderDocuments).values({
            riderId: riderIdInt,
            docType: "aadhaar",
            fileUrl: (stepData.fileUrl as string) || (digilockerVerified ? "digilocker_verified" : "pending"),
            docNumber: aadhaarDigits || null,
            extractedName: stepData.fullName as string | undefined,
            extractedDob: dobIso || null,
            metadata,
            ...(digilockerVerified
              ? {
                  verified: true,
                  verificationStatus: "auto_verified" as const,
                  verificationMethod: "APP_VERIFIED" as const,
                  verifiedAt: new Date(),
                  requiresManualReview: false,
                }
              : {}),
          });
        }
      } else if (step === "dl_rc") {
        const rcMismatchResolution =
          stepData.rcVehicleMismatchResolution === "switch" ||
          stepData.rcVehicleMismatchResolution === "resubmit"
            ? stepData.rcVehicleMismatchResolution
            : null;
        if (rcMismatchResolution === "resubmit") {
          const { clearRiderRcElectronicVerification } = await import(
            "../../lib/rider-rc-onboarding-vehicle-check.js"
          );
          await clearRiderRcElectronicVerification(riderIdInt);
        }

        const selectionMeta: Record<string, unknown> = {
          vehicleChoice:
            typeof stepData.vehicleChoice === "string" ? stepData.vehicleChoice : undefined,
          vehicleCategoryCode:
            typeof stepData.vehicleCategoryCode === "string"
              ? stepData.vehicleCategoryCode
              : undefined,
          // Store only the single chosen model name — never slash/comma-joined catalog labels.
          vehicleModelLabel: (() => {
            if (typeof stepData.vehicleModelLabel !== "string") return undefined;
            const raw = stepData.vehicleModelLabel.trim();
            if (!raw) return undefined;
            if (raw.includes(" / ")) return raw.split(" / ")[0]!.trim() || undefined;
            if (raw.includes(",")) {
              return raw.split(",")[0]!.trim().replace(/\.\.+$/, "").trim() || undefined;
            }
            return raw;
          })(),
          onboardingFlow:
            stepData.onboardingFlow === "dl_rc" ||
            stepData.onboardingFlow === "rental_ev" ||
            stepData.onboardingFlow === "payment"
              ? stepData.onboardingFlow
              : undefined,
          hasOwnVehicle:
            typeof stepData.hasOwnVehicle === "boolean" ? stepData.hasOwnVehicle : undefined,
          skippedOnboardingDocs: Array.isArray(stepData.skippedOnboardingDocs)
            ? stepData.skippedOnboardingDocs
                .map((c) => String(c || "").trim())
                .filter(Boolean)
            : undefined,
        };
        const clearVehicleChoice = stepData.clearVehicleChoice === true;
        const switchVehicleToMatchRc = rcMismatchResolution === "switch";

        const submitVehicleDocs = stepData.submitVehicleDocs === true;

        if (
          selectionMeta.vehicleChoice ||
          selectionMeta.vehicleCategoryCode ||
          selectionMeta.vehicleModelLabel ||
          selectionMeta.onboardingFlow ||
          selectionMeta.hasOwnVehicle !== undefined ||
          selectionMeta.skippedOnboardingDocs ||
          clearVehicleChoice ||
          submitVehicleDocs ||
          rcMismatchResolution
        ) {
          const existingSelection = await db
            .select()
            .from(riderDocuments)
            .where(
              and(
                eq(riderDocuments.riderId, riderIdInt),
                eq(riderDocuments.docType, "onboarding_vehicle_selection")
              )
            )
            .limit(1);

          const prevMeta =
            existingSelection[0]?.metadata &&
            typeof existingSelection[0].metadata === "object"
              ? (existingSelection[0].metadata as Record<string, unknown>)
              : {};
          const prevChoice =
            typeof prevMeta.vehicleChoice === "string" ? prevMeta.vehicleChoice.trim() : "";
          const nextChoice = clearVehicleChoice
            ? ""
            : typeof selectionMeta.vehicleChoice === "string"
              ? selectionMeta.vehicleChoice.trim()
              : prevChoice;
          const choiceChanged = Boolean(
            !clearVehicleChoice && nextChoice && prevChoice && nextChoice !== prevChoice,
          );
          const prevCategory =
            typeof prevMeta.vehicleCategoryCode === "string"
              ? prevMeta.vehicleCategoryCode.trim()
              : "";
          const nextCategory =
            typeof selectionMeta.vehicleCategoryCode === "string"
              ? selectionMeta.vehicleCategoryCode.trim()
              : prevCategory;
          const categoryChanged = Boolean(
            nextCategory && prevCategory && nextCategory !== prevCategory,
          );

          const requirementsForChoice = await loadVehicleDocRequirements(
            nextChoice || prevChoice,
          );

          // Vehicle change: keep verified RC payload for reuse/recheck, but drop
          // pending mismatch + recalculate optional-only skips. Proceed & Switch
          // must NOT clear Cashfree RC data.
          if ((choiceChanged || categoryChanged || clearVehicleChoice) && !switchVehicleToMatchRc) {
            const prevSkipped = Array.isArray(prevMeta.skippedOnboardingDocs)
              ? prevMeta.skippedOnboardingDocs.map((c) => String(c || "").trim()).filter(Boolean)
              : [];
            if (!Array.isArray(selectionMeta.skippedOnboardingDocs)) {
              selectionMeta.skippedOnboardingDocs = prevSkipped.filter((c) =>
                /^(bank_account|bank_proof)$/i.test(c),
              );
            }
            delete prevMeta.rcVehicleTypeMismatchPending;
            delete prevMeta.rcVehicleMismatchResolution;
          } else if (Array.isArray(selectionMeta.skippedOnboardingDocs)) {
            const prevSkipped = Array.isArray(prevMeta.skippedOnboardingDocs)
              ? prevMeta.skippedOnboardingDocs.map((c) => String(c || "").trim()).filter(Boolean)
              : [];
            const keepBank = prevSkipped.filter((c) =>
              /^(bank_account|bank_proof)$/i.test(c),
            );
            selectionMeta.skippedOnboardingDocs = Array.from(
              new Set([...(selectionMeta.skippedOnboardingDocs as string[]), ...keepBank]),
            );
          }

          const areaManagerSkipCodes = Object.keys({
            ...(prevMeta.areaManagerSkips && typeof prevMeta.areaManagerSkips === "object"
              ? (prevMeta.areaManagerSkips as Record<string, unknown>)
              : {}),
            ...(selectionMeta.areaManagerSkips && typeof selectionMeta.areaManagerSkips === "object"
              ? (selectionMeta.areaManagerSkips as Record<string, unknown>)
              : {}),
          }).filter(Boolean);
          if (Array.isArray(selectionMeta.skippedOnboardingDocs)) {
            // Soft-skips (geo/catalog) persist for onboarding payment. Always keep
            // them on submitVehicleDocs so Food can unlock while DL stays Later.
            // Area-manager skips stay even when this rider's geo would not allow Skip.
            const soft =
              submitVehicleDocs ||
              !(choiceChanged || categoryChanged || clearVehicleChoice) ||
              switchVehicleToMatchRc;
            selectionMeta.skippedOnboardingDocs = filterSkippableOnboardingDocs(
              requirementsForChoice,
              selectionMeta.skippedOnboardingDocs as string[],
              { allowOnboardingSoftSkips: soft, alwaysKeep: areaManagerSkipCodes },
            );
          }

          const mergedMeta: Record<string, unknown> = {
            ...prevMeta,
            ...Object.fromEntries(
              Object.entries(selectionMeta).filter(([, value]) => value !== undefined)
            ),
          };

          if (clearVehicleChoice) {
            delete mergedMeta.vehicleChoice;
            delete mergedMeta.vehicleModelLabel;
            delete mergedMeta.onboardingFlow;
            delete mergedMeta.vehicleDocsSubmittedFor;
            delete mergedMeta.vehicleDocsSubmittedAt;
          }

          if (rcMismatchResolution === "switch") {
            delete mergedMeta.rcVehicleTypeMismatchPending;
            mergedMeta.rcVehicleMismatchResolution = "switch";
            mergedMeta.rcVehicleMismatchResolvedAt = new Date().toISOString();
          } else if (rcMismatchResolution === "resubmit") {
            delete mergedMeta.rcVehicleTypeMismatchPending;
            mergedMeta.rcVehicleMismatchResolution = "resubmit";
            mergedMeta.rcVehicleMismatchResolvedAt = new Date().toISOString();
          }

          if (submitVehicleDocs && nextChoice) {
            if (
              mergedMeta.rcVehicleTypeMismatchPending &&
              typeof mergedMeta.rcVehicleTypeMismatchPending === "object"
            ) {
              return reply.code(409).send({
                error: "rc_vehicle_type_mismatch_pending",
                message:
                  "Resolve the vehicle type mismatch on your RC before continuing onboarding.",
              });
            }
            const riderDocs = await db
              .select()
              .from(riderDocuments)
              .where(eq(riderDocuments.riderId, riderIdInt));
            const skippedForValidate = Array.isArray(mergedMeta.skippedOnboardingDocs)
              ? (mergedMeta.skippedOnboardingDocs as string[])
              : [];
            const validation = validateRequiredVehicleDocs(
              requirementsForChoice,
              riderDocs,
              skippedForValidate,
              areaManagerSkipCodes,
            );
            if (!validation.ok) {
              return reply.code(400).send({
                error: "vehicle_docs_incomplete",
                message:
                  "Complete all required documents for this vehicle before continuing.",
                missing: validation.missing,
                invalidSkips: validation.invalidSkips,
              });
            }
            mergedMeta.vehicleDocsSubmittedFor = nextChoice;
            mergedMeta.vehicleDocsSubmittedAt = new Date().toISOString();
          } else if (choiceChanged || categoryChanged || clearVehicleChoice) {
            delete mergedMeta.vehicleDocsSubmittedFor;
            delete mergedMeta.vehicleDocsSubmittedAt;
          }

          if (existingSelection.length > 0) {
            await db
              .update(riderDocuments)
              .set({ metadata: mergedMeta })
              .where(eq(riderDocuments.id, existingSelection[0]!.id));
          } else {
            await db.insert(riderDocuments).values({
              riderId: riderIdInt,
              docType: "onboarding_vehicle_selection",
              fileUrl: "n/a",
              metadata: mergedMeta,
            });
          }
        }

        // Upsert DL document
        if (stepData.dlNumber) {
          const dlNormalized = normalizeDlNumber(String(stepData.dlNumber));
          const existingDl = await db
            .select()
            .from(riderDocuments)
            .where(and(
              eq(riderDocuments.riderId, riderIdInt),
              eq(riderDocuments.docType, "dl")
            ))
            .limit(1);

          const prevMeta =
            existingDl[0]?.metadata &&
            typeof existingDl[0].metadata === "object" &&
            !Array.isArray(existingDl[0].metadata)
              ? (existingDl[0].metadata as Record<string, unknown>)
              : {};
          // Merge — never wipe cashfreeVerifiedData from a prior Verify Instantly.
          const metadata: Record<string, unknown> = {
            ...prevMeta,
            dlNumber: dlNormalized || String(stepData.dlNumber),
          };

          if (existingDl.length > 0) {
            await db
              .update(riderDocuments)
              .set({
                docNumber: dlNormalized || existingDl[0]!.docNumber,
                metadata: metadata,
              })
              .where(eq(riderDocuments.id, existingDl[0]!.id));
          } else {
            await db.insert(riderDocuments).values({
              riderId: riderIdInt,
              docType: "dl",
              fileUrl: stepData.fileUrl as string || "pending",
              docNumber: dlNormalized || null,
              metadata: metadata,
            });
          }
        }

        // Upsert RC document
        if (stepData.rcNumber) {
          const rcNormalized = normalizeRcNumber(String(stepData.rcNumber));
          const existingRc = await db
            .select()
            .from(riderDocuments)
            .where(and(
              eq(riderDocuments.riderId, riderIdInt),
              eq(riderDocuments.docType, "rc")
            ))
            .limit(1);

          const prevMeta =
            existingRc[0]?.metadata &&
            typeof existingRc[0].metadata === "object" &&
            !Array.isArray(existingRc[0].metadata)
              ? (existingRc[0].metadata as Record<string, unknown>)
              : {};
          const nextRc = rcNormalized || String(stepData.rcNumber);
          const prevRcNorm = normalizeRcNumber(
            String(existingRc[0]?.docNumber || prevMeta.rcNumber || ""),
          );
          const plateChangedOnSave =
            Boolean(prevRcNorm) &&
            Boolean(rcNormalized) &&
            prevRcNorm !== rcNormalized;

          // Merge — never wipe cashfreeVerifiedData from a prior Verify Instantly.
          const metadata: Record<string, unknown> = {
            ...prevMeta,
            rcNumber: nextRc,
          };
          if (plateChangedOnSave) {
            // Continue with a different plate without re-verify must not keep
            // old Cashfree payload / owner as if it belonged to the new RC.
            delete metadata.cashfreeVerifiedData;
            delete metadata.rcOwnerName;
            delete metadata.cashfreeProvider;
          }

          if (existingRc.length > 0) {
            await db
              .update(riderDocuments)
              .set({
                docNumber: rcNormalized || existingRc[0]!.docNumber,
                metadata: metadata,
              })
              .where(eq(riderDocuments.id, existingRc[0]!.id));
          } else {
            await db.insert(riderDocuments).values({
              riderId: riderIdInt,
              docType: "rc",
              fileUrl: stepData.fileUrl as string || "pending",
              docNumber: rcNormalized || null,
              metadata: metadata,
            });
          }
        }
      } else if (step === "rental_ev") {
        const docCode =
          (typeof stepData.uploadedDocCode === "string" && stepData.uploadedDocCode.trim()) ||
          (stepData.rentalProofSignedUrl ? "rental_proof" : stepData.evProofSignedUrl ? "ev_proof" : null);
        const signedUrl =
          (typeof stepData.uploadedDocSignedUrl === "string" && stepData.uploadedDocSignedUrl.trim()) ||
          (stepData.rentalProofSignedUrl as string | undefined) ||
          (stepData.evProofSignedUrl as string | undefined);
        const oldKey = signedUrl ? extractKeyFromSignedUrl(signedUrl) : null;

        if (!docCode || !signedUrl) {
          throw new Error("Rental/EV document upload is required");
        }

        let oldSignedUrl: string | null = null;
        const existing = await db
          .select()
          .from(riderDocuments)
          .where(and(
            eq(riderDocuments.riderId, riderIdInt),
            eq(riderDocuments.docType, docCode as never)
          ))
          .limit(1);

        if (existing.length > 0) {
          oldSignedUrl = existing[0]!.fileUrl || null;
        }

        const metadata = {
          uploadedDocCode: docCode,
          uploadedDocSignedUrl: signedUrl,
          rentalProofSignedUrl: stepData.rentalProofSignedUrl as string | undefined,
          evProofSignedUrl: stepData.evProofSignedUrl as string | undefined,
          maxSpeedDeclaration: stepData.maxSpeedDeclaration as number | undefined,
        };

        try {
          if (existing.length > 0) {
            await db
              .update(riderDocuments)
              .set({
                fileUrl: signedUrl,
                metadata: metadata,
              })
              .where(eq(riderDocuments.id, existing[0]!.id));
          } else {
            await db.insert(riderDocuments).values({
              riderId: riderIdInt,
              docType: docCode as never,
              fileUrl: signedUrl,
              metadata: metadata,
            });
          }

          // If new file uploaded and old file exists, delete old file from R2
          if (
            oldSignedUrl &&
            oldKey &&
            oldKey !== extractKeyFromSignedUrl(signedUrl) &&
            isRiderOwnedStorageKey(riderIdInt, oldKey)
          ) {
            try {
              await deleteFromR2(oldKey);
            } catch (deleteError) {
              console.error("Failed to delete old R2 file (non-critical):", deleteError);
            }
          }
        } catch (dbError) {
          // Rollback: Delete new file from R2 if DB save failed
          if (signedUrl && oldKey && isRiderOwnedStorageKey(riderIdInt, oldKey)) {
            try {
              await deleteFromR2(oldKey);
            } catch (rollbackError) {
              console.error("Failed to rollback R2 upload:", rollbackError);
            }
          }
          throw dbError;
        }
      } else if (step === "pan_selfie") {
        const panPartial = stepData.panNumber
          ? `${stepData.panNumber.toString().slice(0, 5).replace(/./g, "X")}${stepData.panNumber.toString().slice(-5)}`
          : undefined;

        const riderPanUpdate: {
          panNumber?: string;
          selfieUrl?: string;
          updatedAt: Date;
        } = { updatedAt: new Date() };

        if (typeof stepData.panNumber === "string" && stepData.panNumber.trim()) {
          riderPanUpdate.panNumber = stepData.panNumber.trim().toUpperCase();
        }
        if (typeof stepData.selfieSignedUrl === "string" && stepData.selfieSignedUrl.trim()) {
          riderPanUpdate.selfieUrl = stepData.selfieSignedUrl.trim();
        }

        if (riderPanUpdate.panNumber || riderPanUpdate.selfieUrl) {
          await db.update(riders).set(riderPanUpdate).where(eq(riders.id, riderIdInt));
        }

        // Upsert PAN (no R2 involved)
        if (panPartial) {
          const panNormalized =
            typeof stepData.panNumber === "string"
              ? normalizePan(stepData.panNumber)
              : null;
          const existingPan = await db
            .select()
            .from(riderDocuments)
            .where(and(
              eq(riderDocuments.riderId, riderIdInt),
              eq(riderDocuments.docType, "pan")
            ))
            .limit(1);

          const metadata = {
            ...(existingPan[0]?.metadata &&
            typeof existingPan[0].metadata === "object" &&
            !Array.isArray(existingPan[0].metadata)
              ? (existingPan[0].metadata as Record<string, unknown>)
              : {}),
            panPartial: panPartial,
            panNumber: panNormalized || undefined,
          };

          if (existingPan.length > 0) {
            const prevUrl = String(existingPan[0]!.fileUrl || "").trim();
            const keepRealPhoto =
              Boolean(prevUrl) &&
              prevUrl !== "pending" &&
              !prevUrl.includes("cashfree_pan_verified") &&
              !prevUrl.includes("pan_number_submitted") &&
              !prevUrl.includes("electronic_verified");
            await db
              .update(riderDocuments)
              .set({
                docNumber: panNormalized || existingPan[0]!.docNumber,
                metadata: metadata,
                // Never downgrade a real manual PAN photo to a stub on selfie Continue.
                ...(keepRealPhoto
                  ? {}
                  : stepData.fileUrl
                    ? { fileUrl: String(stepData.fileUrl) }
                    : {}),
              })
              .where(eq(riderDocuments.id, existingPan[0]!.id));
          } else {
            await db.insert(riderDocuments).values({
              riderId: riderIdInt,
              docType: "pan",
              fileUrl: (stepData.fileUrl as string) || "pending",
              docNumber: panNormalized || null,
              metadata: metadata,
            });
          }
        }

        // Upsert Selfie (with R2 rollback)
        if (stepData.selfieSignedUrl) {
          const selfieSignedUrl = stepData.selfieSignedUrl as string;
          const selfieKey = extractKeyFromSignedUrl(selfieSignedUrl);

          let oldSelfieUrl: string | null = null;
          const existingSelfie = await db
            .select()
            .from(riderDocuments)
            .where(and(
              eq(riderDocuments.riderId, riderIdInt),
              eq(riderDocuments.docType, "selfie")
            ))
            .limit(1);

          if (existingSelfie.length > 0) {
            oldSelfieUrl = (existingSelfie[0]!.metadata as any)?.selfieSignedUrl || null;
          }

          const metadata = {
            selfieSignedUrl: selfieSignedUrl,
          };

          try {
            if (existingSelfie.length > 0) {
              await db
                .update(riderDocuments)
                .set({
                  fileUrl: selfieSignedUrl,
                  metadata: metadata,
                })
                .where(eq(riderDocuments.id, existingSelfie[0]!.id));
            } else {
              await db.insert(riderDocuments).values({
                riderId: riderIdInt,
                docType: "selfie",
                fileUrl: selfieSignedUrl,
                metadata: metadata,
              });
            }

            // Delete old selfie from R2 if different
            if (oldSelfieUrl) {
              const oldKey = extractKeyFromSignedUrl(oldSelfieUrl);
              if (oldKey && oldKey !== selfieKey && isRiderOwnedStorageKey(riderIdInt, oldKey)) {
                try {
                  await deleteFromR2(oldKey);
                } catch (deleteError) {
                  console.error("Failed to delete old selfie from R2 (non-critical):", deleteError);
                }
              }
            }
          } catch (dbError) {
            // Rollback: Delete new selfie from R2 if DB save failed
            if (selfieKey && isRiderOwnedStorageKey(riderIdInt, selfieKey)) {
              try {
                await deleteFromR2(selfieKey);
              } catch (rollbackError) {
                console.error("Failed to rollback R2 selfie upload:", rollbackError);
              }
            }
            throw dbError;
          }
        }

        try {
          const { maybeAutoVerifyRiderSelfie, autoVerifyUploadedRiderSelfie } = await import(
            "../../lib/rider-selfie-auto-verify.js"
          );
          // Prefer forced auto-verify after selfie upload; fall back to identity-gated path.
          const ok = await autoVerifyUploadedRiderSelfie(riderIdInt);
          if (!ok) await maybeAutoVerifyRiderSelfie(riderIdInt);
        } catch (selfieErr) {
          console.warn(
            "[save-step pan_selfie] selfie auto-verify failed:",
            (selfieErr as Error).message,
          );
        }
      } else if (step === "location") {
        // Update rider location data
        const updateData: {
          lat?: number;
          lon?: number;
          city?: string;
          state?: string;
          pincode?: string;
          address?: string;
          updatedAt: Date;
        } = {
          updatedAt: new Date(),
        };

        if (stepData.lat !== undefined && stepData.lat !== null) {
          updateData.lat = parseFloat(Number(stepData.lat).toFixed(8));
        }
        if (stepData.lon !== undefined && stepData.lon !== null) {
          updateData.lon = parseFloat(Number(stepData.lon).toFixed(8));
        }
        if (stepData.city !== undefined) {
          updateData.city = stepData.city as string;
        }
        if (stepData.state !== undefined) {
          updateData.state = stepData.state as string;
        }
        if (stepData.pincode !== undefined) {
          updateData.pincode = stepData.pincode as string;
        }
        if (stepData.address !== undefined) {
          updateData.address = stepData.address as string;
        }

        await db
          .update(riders)
          .set(updateData)
          .where(eq(riders.id, riderIdInt));
      } else if (step === "bank_account") {
        // Optional bank link: persist skip so app restart resumes at payment, not bank again.
        if (stepData.skipped === true) {
          const existingSelection = await db
            .select()
            .from(riderDocuments)
            .where(
              and(
                eq(riderDocuments.riderId, riderIdInt),
                eq(riderDocuments.docType, "onboarding_vehicle_selection"),
              ),
            )
            .limit(1);

          const prevMeta =
            existingSelection[0]?.metadata &&
            typeof existingSelection[0].metadata === "object"
              ? (existingSelection[0].metadata as Record<string, unknown>)
              : {};
          const prevSkipped = Array.isArray(prevMeta.skippedOnboardingDocs)
            ? prevMeta.skippedOnboardingDocs
                .map((c) => String(c || "").trim())
                .filter(Boolean)
            : [];
          const mergedSkipped = Array.from(
            new Set([...prevSkipped, "bank_account", "bank_proof"]),
          );
          const mergedMeta: Record<string, unknown> = {
            ...prevMeta,
            bankAccountOnboardingSkipped: true,
            bankAccountOnboardingSkippedAt: new Date().toISOString(),
            skippedOnboardingDocs: mergedSkipped,
          };

          if (existingSelection[0]) {
            await db
              .update(riderDocuments)
              .set({
                metadata: mergedMeta,
                updatedAt: new Date(),
              })
              .where(eq(riderDocuments.id, existingSelection[0].id));
          } else {
            await db.insert(riderDocuments).values({
              riderId: riderIdInt,
              docType: "onboarding_vehicle_selection",
              fileUrl: "n/a",
              metadata: mergedMeta,
              verified: false,
            });
          }
        }
      }

      // Fire-and-forget: kick off any auto verifications that this step
      // unlocked. Every policy starts on mode='manual' so this is a no-op
      // until admin flips a slot to auto/hybrid via the policy center.
      // Errors are logged, never thrown — /save-step still returns 200.
      void (async () => {
        try {
          const { triggerRiderOnboardingVerifications } = await import(
            "../verification/onboarding-hooks.js"
          );
          let dob =
            typeof stepData.dob === "string" ? stepData.dob.slice(0, 10) : undefined;
          if (
            (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) &&
            step === "dl_rc" &&
            typeof stepData.dlNumber === "string" &&
            stepData.dlNumber.trim()
          ) {
            const riderDob = String(riderRows[0]?.dob || "").slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(riderDob)) {
              dob = riderDob;
            } else {
              const { loadRiderAadhaarIdentity } = await import(
                "../../lib/rider-aadhaar-cross-check.js"
              );
              const identity = await loadRiderAadhaarIdentity(riderIdInt);
              const idDob = String(identity.dob || "").slice(0, 10);
              if (/^\d{4}-\d{2}-\d{2}$/.test(idDob)) dob = idDob;
            }
          }
          await triggerRiderOnboardingVerifications(
            {
              logger: req.log,
              riderId: riderIdInt,
              step: step as
                | "aadhaar_name" | "dl_rc" | "rental_ev" | "pan_selfie" | "location",
              // DL/RC step implies own-vehicle flow; avoid subject_filter misses.
              hasOwnVehicle:
                step === "dl_rc" ? true : stepData.hasOwnVehicle === true,
            },
            {
              aadhaarNumber: stepData.aadhaarNumber as string | undefined,
              fullName: stepData.fullName as string | undefined,
              panNumber: stepData.panNumber as string | undefined,
              dlNumber: stepData.dlNumber as string | undefined,
              rcNumber: stepData.rcNumber as string | undefined,
              dob,
            },
          );
        } catch (e) {
          req.log.warn({ err: (e as Error).message }, "rider_auto_verify_hook_failed");
        }
      })();

      return { success: true };
    },
  );

  // Submit complete onboarding
  app.post(
    "/submit",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
          data: z.object({
            aadhaarNumber: z.string(),
            fullName: z.string(),
            dlNumber: z.string().optional(),
            rcNumber: z.string().optional(),
            hasOwnVehicle: z.boolean(),
            rentalProofSignedUrl: z.string().optional(),
            evProofSignedUrl: z.string().optional(),
            maxSpeedDeclaration: z.number().optional(),
            panNumber: z.string(),
            selfieSignedUrl: z.string(),
            lat: z.number().optional(),
            lon: z.number().optional(),
            city: z.string().optional(),
            state: z.string().optional(),
            pincode: z.string().optional(),
            address: z.string().optional(),
          }),
        }),
        response: {
          200: z.object({
            riderId: z.string(),
            onboardingStatus: z.literal("in_progress"),
          }),
        },
      },
    },
    async (req) => {
      const { riderId, data } = req.body as {
        riderId: string;
        data: Record<string, unknown>;
      };

      const db = getDb();

      // Convert riderId string to integer
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) {
        throw new Error("Invalid rider ID");
      }
      if (!isOwnRider(req.auth, riderIdInt)) throw forbiddenRiderError();

      // Verify rider exists
      const riderRows = await db.select().from(riders).where(eq(riders.id, riderIdInt)).limit(1);
      if (riderRows.length === 0) {
        throw new Error("Rider not found");
      }

      // Update rider with name and set status to in_progress (awaiting payment)
      // After payment, it will move to pending_approval
      const updateData: {
        name: string;
        onboardingStage: "KYC";
        lat?: number;
        lon?: number;
        city?: string;
        state?: string;
        pincode?: string;
        address?: string;
        updatedAt: Date;
      } = {
        name: data.fullName as string,
        onboardingStage: "KYC",
        updatedAt: new Date(),
      };

      // Include location data if provided
      if (data.lat !== undefined && data.lat !== null) {
        updateData.lat = parseFloat(Number(data.lat).toFixed(8));
      }
      if (data.lon !== undefined && data.lon !== null) {
        updateData.lon = parseFloat(Number(data.lon).toFixed(8));
      }
      if (data.city !== undefined) {
        updateData.city = data.city as string;
      }
      if (data.state !== undefined) {
        updateData.state = data.state as string;
      }
      if (data.pincode !== undefined) {
        updateData.pincode = data.pincode as string;
      }
      if (data.address !== undefined) {
        updateData.address = data.address as string;
      }

      await db
        .update(riders)
        .set(updateData)
        .where(eq(riders.id, riderIdInt));

      // All documents should already be saved via save-step endpoints
      // This endpoint finalizes document submission
      // Next step: rider needs to complete payment

      return {
        riderId: riderIdInt.toString(),
        onboardingStatus: "in_progress" as const,
      };
    },
  );

  // Get rider onboarding fee config (amount, GST, copy)
  app.get(
    "/fee-config",
    {
      schema: {
        response: {
          200: z.object({
            standardOnboardingFee: z.string(),
            discountedOnboardingFee: z.string(),
            discountPercent: z.string(),
            gstPercent: z.string(),
            discountPeriodLabel: z.string(),
            headline: z.string(),
            subtitle: z.string(),
            feeLabel: z.string(),
            infoMessage: z.string(),
            alertNotice: z.string(),
            footerNote: z.string(),
            payButtonText: z.string().nullable(),
            subtotalPaise: z.number(),
            gstAmountPaise: z.number(),
            totalPaise: z.number(),
          }),
        },
      },
    },
    async () => {
      const { getRiderOnboardingCommissionConfig, computeRiderOnboardingCheckoutPaise } =
        await import("../../lib/rider-onboarding-commission-config.js");
      const config = await getRiderOnboardingCommissionConfig();
      const checkout = computeRiderOnboardingCheckoutPaise(config);
      return {
        standardOnboardingFee: config.standardOnboardingFee,
        discountedOnboardingFee: config.discountedOnboardingFee,
        discountPercent: config.discountPercent,
        gstPercent: config.gstPercent,
        discountPeriodLabel: config.discountPeriodLabel,
        headline: config.headline,
        subtitle: config.subtitle,
        feeLabel: config.feeLabel,
        infoMessage: config.infoMessage,
        alertNotice: config.alertNotice,
        footerNote: config.footerNote,
        payButtonText: config.payButtonText,
        subtotalPaise: checkout.subtotalPaise,
        gstAmountPaise: checkout.gstAmountPaise,
        totalPaise: checkout.totalPaise,
      };
    }
  );

  // Get rider status
  app.get(
    "/:riderId/status",
    {
      schema: {
        params: z.object({
          riderId: z.string(),
        }),
        response: {
          200: z.object({
            riderId: z.string(),
            onboardingStatus: z.string(),
            approvalStatus: z.string(),
          }),
        },
      },
    },
    async (req) => {
      const { riderId } = req.params as { riderId: string };

      // Convert riderId string to integer
      const riderIdInt = parseInt(riderId);
      if (isNaN(riderIdInt)) {
        throw new Error("Invalid rider ID");
      }
      if (!isOwnRider(req.auth, riderIdInt)) throw forbiddenRiderError();

      const { resolveRiderOnboardingStatusForApp } = await import(
        "../../lib/rider-onboarding-status.js"
      );
      const resolved = await resolveRiderOnboardingStatusForApp(riderIdInt);
      if (!resolved) {
        throw new Error("Rider not found");
      }

      return {
        riderId: resolved.rider.id.toString(),
        onboardingStatus: resolved.onboardingStatus,
        approvalStatus: resolved.approvalStatus,
      };
    },
  );

  /**
   * GET /electronic-verify-limits — legacy endpoint retained for older app builds.
   * Verify Instantly rate limiting has been removed; always returns an empty map
   * so clients never lock the button from attempt history.
   */
  app.get("/electronic-verify-limits", async () => {
    return { success: true, limits: {} as Record<string, unknown> };
  });

  /**
   * GET /verification-modes — per-document verification mode for RIDER
   * onboarding, straight from the super-admin Policy Center (incl. kill switches).
   *   manual  → classic photo-upload step
   *   auto    → Cashfree first; failure blocks (no upload)
   *   hybrid  → Cashfree first; failure falls back to photo upload
   *
   * Aliases: `aadhaar` mirrors `aadhaar_digilocker` for app convenience.
   */
  app.get("/verification-modes", async () => {
    try {
      const { resolveEffectivePolicy } = await import("../verification/policy/engine.js");
      const kinds = [
        "pan",
        "driving_licence",
        "vehicle_rc",
        "aadhaar_digilocker",
        "bank_account",
      ] as const;
      const modes: Record<string, string> = {};
      for (const documentKind of kinds) {
        const policy = await resolveEffectivePolicy({
          subjectType: "rider",
          documentKind,
        });
        modes[documentKind] = policy.mode;
      }
      // App-friendly alias used by Step 1 Aadhaar UI.
      modes.aadhaar = modes.aadhaar_digilocker ?? "manual";
      return { success: true, modes };
    } catch {
      // Degrade to manual — the app then shows the classic upload flow.
      return { success: true, modes: {} };
    }
  });

  /** GET /geo/states — selectable states for onboarding work location. */
  app.get("/geo/states", async () => {
    const { listOnboardingStates } = await import("../../lib/rider-onboarding-geo.js");
    const states = await listOnboardingStates();
    return { success: true, states };
  });

  /** GET /geo/regions?stateId= */
  app.get("/geo/regions", async (req, reply) => {
    const stateId = String((req.query as { stateId?: string }).stateId || "").trim();
    if (!stateId) return reply.code(400).send({ error: "stateId required" });
    const { listOnboardingRegions } = await import("../../lib/rider-onboarding-geo.js");
    const regions = await listOnboardingRegions(stateId);
    return { success: true, regions };
  });

  /** GET /geo/districts?stateId= | ?regionId= — prefer stateId for State→District UX. */
  app.get("/geo/districts", async (req, reply) => {
    const q = req.query as { regionId?: string; stateId?: string };
    const stateId = String(q.stateId || "").trim();
    const regionId = String(q.regionId || "").trim();
    const {
      listOnboardingDistricts,
      listOnboardingDistrictsByState,
    } = await import("../../lib/rider-onboarding-geo.js");
    if (stateId) {
      const districts = await listOnboardingDistrictsByState(stateId);
      return { success: true, districts };
    }
    if (regionId) {
      const districts = await listOnboardingDistricts(regionId);
      return { success: true, districts };
    }
    return reply.code(400).send({ error: "stateId or regionId required" });
  });

  /** POST /geo/resolve — match GPS/hints to State/Region/District hierarchy. */
  app.post(
    "/geo/resolve",
    {
      schema: {
        body: z.object({
          lat: z.number().optional().nullable(),
          lng: z.number().optional().nullable(),
          pincode: z.string().optional().nullable(),
          stateHint: z.string().optional().nullable(),
          districtHint: z.string().optional().nullable(),
          cityHint: z.string().optional().nullable(),
        }),
      },
    },
    async (req) => {
      const body = req.body as {
        lat?: number | null;
        lng?: number | null;
        pincode?: string | null;
        stateHint?: string | null;
        districtHint?: string | null;
        cityHint?: string | null;
      };
      const { resolveOnboardingWorkLocation } = await import("../../lib/rider-onboarding-geo.js");
      const resolved = await resolveOnboardingWorkLocation(body);
      return { success: true, location: resolved };
    },
  );

  /**
   * POST /work-location — persist confirmed State/Region/District (+ source).
   * Authoritative columns on riders; optional onboarding_work_location audit meta.
   */
  app.post(
    "/work-location",
    {
      schema: {
        body: z.object({
          riderId: z.string().optional(),
          lat: z.number().optional().nullable(),
          lon: z.number().optional().nullable(),
          city: z.string().optional().nullable(),
          state: z.string().min(1),
          region: z.string().optional().nullable(),
          district: z.string().optional().nullable(),
          pincode: z.string().optional().nullable(),
          address: z.string().optional().nullable(),
          stateId: z.string().uuid().optional().nullable(),
          regionId: z.string().uuid().optional().nullable(),
          districtId: z.string().uuid().optional().nullable(),
          locationSource: z.enum(["gps_auto", "manual_select", "manual_other"]),
          locationOtherState: z.string().optional().nullable(),
          locationOtherDistrict: z.string().optional().nullable(),
        }),
      },
    },
    async (req, reply) => {
      const body = req.body as {
        riderId?: string;
        lat?: number | null;
        lon?: number | null;
        city?: string | null;
        state: string;
        region?: string | null;
        district?: string | null;
        pincode?: string | null;
        address?: string | null;
        stateId?: string | null;
        regionId?: string | null;
        districtId?: string | null;
        locationSource: "gps_auto" | "manual_select" | "manual_other";
        locationOtherState?: string | null;
        locationOtherDistrict?: string | null;
      };

      const riderId =
        parseRiderIdFromAuthSub(req.auth?.sub) ??
        (body.riderId ? parseInt(body.riderId, 10) : NaN);
      if (!Number.isFinite(riderId) || riderId <= 0) {
        return reply.code(403).send({ error: "Invalid rider session" });
      }

      if (body.locationSource === "manual_other") {
        const otherState = String(body.locationOtherState || body.state || "").trim();
        const otherDistrict = String(body.locationOtherDistrict || body.district || "").trim();
        if (!otherState || !otherDistrict) {
          return reply.code(400).send({
            error: "Other location requires state and district names",
          });
        }
      } else if (!body.stateId && !String(body.state || "").trim()) {
        return reply.code(400).send({ error: "state required" });
      }

      // Hiring gate — never persist a NOT HIRING work location as confirmed.
      {
        const { resolveNamedWorkLocationIds } = await import("../../lib/rider-onboarding-geo.js");
        if (body.locationSource !== "manual_other") {
          const named = await resolveNamedWorkLocationIds({
            stateId: body.stateId,
            regionId: body.regionId,
            districtId: body.districtId,
            stateName: body.state,
            districtName: body.district,
            cityName: body.city,
          });
          body.stateId = named.stateId;
          body.regionId = named.regionId;
          body.districtId = named.districtId;
          if (named.stateName) body.state = named.stateName;
          if (named.districtName) body.district = named.districtName;
        }
        const { resolveRiderHiring } = await import("../../lib/rider-geo-hiring.js");
        const hiring = await resolveRiderHiring({
          stateId: body.stateId,
          regionId: body.regionId,
          districtId: body.districtId,
          manualOther: body.locationSource === "manual_other",
          stateName: body.state,
          regionName: body.region,
          districtName: body.district,
        });
        if (!hiring.hiringAllowed) {
          return reply.code(403).send({
            error: "NOT_HIRING",
            message: "Service not available at this location",
            hiring,
          });
        }
      }

      const db = getDb();
      const { saveRiderWorkingLocation } = await import(
        "../../lib/rider-working-location.js"
      );
      let updated: Awaited<ReturnType<typeof saveRiderWorkingLocation>> & { id?: number };
      try {
        updated = {
          ...(await saveRiderWorkingLocation({
            riderId,
            lat: body.lat,
            lon: body.lon,
            city: body.city,
            state: body.state,
            region: body.region,
            district: body.district,
            pincode: body.pincode,
            address: body.address,
            stateId: body.stateId,
            regionId: body.regionId,
            districtId: body.districtId,
            locationSource: body.locationSource,
            locationOtherState: body.locationOtherState,
            locationOtherDistrict: body.locationOtherDistrict,
            // First onboarding confirm seeds permanent registered address once.
            seedRegisteredIfEmpty: true,
          })),
          id: riderId,
        };
      } catch (err: any) {
        if (err?.statusCode === 404) {
          return reply.code(404).send({ error: "Rider not found" });
        }
        throw err;
      }

      // Audit meta (best-effort) — same pattern as onboarding_vehicle_selection.
      try {
        const existing = await db
          .select({ id: riderDocuments.id, metadata: riderDocuments.metadata })
          .from(riderDocuments)
          .where(
            and(
              eq(riderDocuments.riderId, riderId),
              eq(riderDocuments.docType, "onboarding_work_location"),
            ),
          )
          .limit(1);
        const meta = {
          locationSource: body.locationSource,
          state: body.state,
          region: body.region,
          district: body.district,
          stateId: body.stateId,
          regionId: body.regionId,
          districtId: body.districtId,
          locationOtherState: body.locationOtherState,
          locationOtherDistrict: body.locationOtherDistrict,
          lat: body.lat,
          lon: body.lon,
          pincode: body.pincode,
          confirmedAt: new Date().toISOString(),
        };
        if (existing[0]) {
          await db
            .update(riderDocuments)
            .set({ metadata: meta })
            .where(eq(riderDocuments.id, existing[0].id));
        } else {
          await db.insert(riderDocuments).values({
            riderId,
            docType: "onboarding_work_location",
            fileUrl: "n/a",
            metadata: meta,
          });
        }
      } catch {
        /* non-fatal */
      }

      return { success: true, location: updated };
    },
  );

  /**
   * GET /hiring-status — effective Hiring Rider status for State/Region/District.
   * Source of truth for rider app; never hardcode availability on client.
   */
  app.get("/hiring-status", async (req) => {
    const q = req.query as {
      riderId?: string;
      stateId?: string;
      regionId?: string;
      districtId?: string;
      state?: string;
      region?: string;
      district?: string;
      manualOther?: string;
    };

    const riderId =
      parseRiderIdFromAuthSub(req.auth?.sub) ??
      (q.riderId ? parseInt(q.riderId, 10) : NaN);

    let stateId = q.stateId?.trim() || null;
    let regionId = q.regionId?.trim() || null;
    let districtId = q.districtId?.trim() || null;
    let stateName = q.state?.trim() || null;
    let regionName = q.region?.trim() || null;
    let districtName = q.district?.trim() || null;
    let manualOther =
      q.manualOther === "1" || q.manualOther === "true" || q.manualOther === "yes";

    if (Number.isFinite(riderId) && riderId > 0 && !stateId && !districtId && !manualOther) {
      const db = getDb();
      const [row] = await db
        .select({
          stateId: riders.stateId,
          regionId: riders.regionId,
          districtId: riders.districtId,
          state: riders.state,
          region: riders.region,
          district: riders.district,
          locationSource: riders.locationSource,
        })
        .from(riders)
        .where(eq(riders.id, riderId))
        .limit(1);
      stateId = row?.stateId ?? null;
      regionId = row?.regionId ?? null;
      districtId = row?.districtId ?? null;
      stateName = stateName || row?.state || null;
      regionName = regionName || row?.region || null;
      districtName = districtName || row?.district || null;
      if (row?.locationSource === "manual_other") manualOther = true;
    }

    if (!manualOther) {
      const { resolveNamedWorkLocationIds } = await import("../../lib/rider-onboarding-geo.js");
      const named = await resolveNamedWorkLocationIds({
        stateId,
        regionId,
        districtId,
        stateName,
        districtName,
        cityName: districtName,
      });
      stateId = named.stateId;
      regionId = named.regionId;
      districtId = named.districtId;
      stateName = named.stateName || stateName;
      districtName = named.districtName || districtName;
    }

    const { resolveRiderHiring } = await import("../../lib/rider-geo-hiring.js");
    const hiring = await resolveRiderHiring({
      stateId,
      regionId,
      districtId,
      manualOther,
      stateName,
      regionName,
      districtName,
    });

    return {
      success: true,
      hiringAllowed: hiring.hiringAllowed,
      status: hiring.status,
      source: hiring.source,
      state: hiring.state,
      region: hiring.region,
      district: hiring.district,
      resolvedGeo: hiring.resolvedGeo,
      explicit: hiring.explicit,
    };
  });

  /**
   * GET /identity-methods — geo-scoped Aadhaar options ∩ global Policy Center mode.
   */
  app.get("/identity-methods", async (req) => {
    const q = req.query as {
      riderId?: string;
      stateId?: string;
      regionId?: string;
      districtId?: string;
    };
    const riderId =
      parseRiderIdFromAuthSub(req.auth?.sub) ??
      (q.riderId ? parseInt(q.riderId, 10) : NaN);

    let stateId = q.stateId?.trim() || null;
    let regionId = q.regionId?.trim() || null;
    let districtId = q.districtId?.trim() || null;

    if (Number.isFinite(riderId) && riderId > 0 && !stateId && !districtId) {
      const db = getDb();
      const [row] = await db
        .select({
          stateId: riders.stateId,
          regionId: riders.regionId,
          districtId: riders.districtId,
        })
        .from(riders)
        .where(eq(riders.id, riderId))
        .limit(1);
      stateId = row?.stateId ?? null;
      regionId = row?.regionId ?? null;
      districtId = row?.districtId ?? null;
    }

    let globalMode = "manual";
    try {
      const { resolveEffectivePolicy } = await import("../verification/policy/engine.js");
      const policy = await resolveEffectivePolicy({
        subjectType: "rider",
        documentKind: "aadhaar_digilocker",
      });
      globalMode = policy.mode;
    } catch {
      globalMode = "manual";
    }

    const {
      pickIdentityGeoAnchor,
      resolveRiderIdentityMethods,
    } = await import("../../lib/rider-geo-identity-methods.js");
    const anchor = pickIdentityGeoAnchor({ stateId, regionId, districtId });
    const resolved = await resolveRiderIdentityMethods({
      geoLevel: anchor?.level,
      geoRefId: anchor?.refId,
      globalMode,
    });

    return {
      success: true,
      ...resolved,
      methods: {
        digilocker: resolved.digilocker,
        aadhaarMasking: resolved.aadhaarMasking,
        manualUpload: resolved.manualUpload,
      },
    };
  });

  /**
   * POST /verify-document — interactive electronic verification for the rider
   * app's onboarding steps (PAN / DL / RC / Aadhaar DigiLocker).
   */
  app.post(
    "/verify-document",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
          docKind: z.enum(["pan", "driving_licence", "vehicle_rc", "aadhaar", "bank_account"]),
          aadhaarNumber: z.string().optional(),
          pan: z.string().optional(),
          name: z.string().optional(),
          dlNumber: z.string().optional(),
          dob: z.string().optional(),
          vehicleNumber: z.string().optional(),
          bankAccount: z.string().optional(),
          ifsc: z.string().optional(),
          redirectUrl: z.string().url().optional(),
        }),
      },
    },
    async (req, reply) => {
      const b = req.body as {
        riderId: string;
        docKind: "pan" | "driving_licence" | "vehicle_rc" | "aadhaar" | "bank_account";
        aadhaarNumber?: string;
        pan?: string;
        name?: string;
        dlNumber?: string;
        dob?: string;
        vehicleNumber?: string;
        bankAccount?: string;
        ifsc?: string;
        redirectUrl?: string;
      };
      const riderIdInt = parseInt(b.riderId, 10);
      if (!Number.isFinite(riderIdInt) || riderIdInt < 1) {
        return reply.code(400).send({ success: false, error: "invalid_rider_id" });
      }
      if (!isOwnRider(req.auth, riderIdInt)) {
        return reply.code(403).send({ success: false, error: "forbidden" });
      }

      const db = getDb();
      const riderRows = await db
        .select({ id: riders.id, name: riders.name, dob: riders.dob })
        .from(riders)
        .where(eq(riders.id, riderIdInt))
        .limit(1);
      if (riderRows.length === 0) {
        return reply.code(404).send({ success: false, error: "rider_not_found" });
      }
      const rider = riderRows[0]!;

      // Verify Instantly rate limiting removed — Cashfree runs unrestricted.
      // Legitimate Cashfree failures still use hybrid/manual fallback below.
      const sendVerifyResult = async (body: Record<string, unknown>) => {
        return reply.send({
          ...body,
          docKind: b.docKind,
        });
      };

      if (b.docKind === "aadhaar") {
        const digits = normalizeAadhaarDigits(b.aadhaarNumber);
        if (digits && (await isAadhaarAlreadyRegistered(digits, riderIdInt))) {
          return reply.code(409).send({
            success: false,
            error: "aadhaar_already_registered",
            message: "Aadhar Already Registered , Please try with Diff one .",
          });
        }
        // Enforce geo-scoped identity methods ∩ global policy.
        try {
          const [loc] = await db
            .select({
              stateId: riders.stateId,
              regionId: riders.regionId,
              districtId: riders.districtId,
            })
            .from(riders)
            .where(eq(riders.id, riderIdInt))
            .limit(1);
          let globalMode = "manual";
          try {
            const { resolveEffectivePolicy } = await import("../verification/policy/engine.js");
            const policy = await resolveEffectivePolicy({
              subjectType: "rider",
              documentKind: "aadhaar_digilocker",
            });
            globalMode = policy.mode;
          } catch {
            globalMode = "manual";
          }
          const {
            pickIdentityGeoAnchor,
            resolveRiderIdentityMethods,
          } = await import("../../lib/rider-geo-identity-methods.js");
          const anchor = pickIdentityGeoAnchor({
            stateId: loc?.stateId,
            regionId: loc?.regionId,
            districtId: loc?.districtId,
          });
          const methods = await resolveRiderIdentityMethods({
            geoLevel: anchor?.level,
            geoRefId: anchor?.refId,
            globalMode,
          });
          if (!methods.digilocker && !methods.aadhaarMasking) {
            return reply.code(403).send({
              success: false,
              error: "identity_method_not_allowed",
              message:
                "Electronic Aadhaar verification is not available for your work location. Please use photo upload.",
            });
          }
        } catch {
          /* fail-open to global policy */
        }
      } else if (b.docKind === "pan") {
        const pan = normalizePan(b.pan);
        if (pan && (await isPanAlreadyRegistered(pan, riderIdInt))) {
          return reply.code(409).send({
            success: false,
            error: "pan_already_registered",
            message: "PAN Already Registered , Please try with Diff one .",
          });
        }
      } else if (b.docKind === "driving_licence") {
        const dl = normalizeDlNumber(b.dlNumber);
        if (dl && (await isDlAlreadyRegistered(dl, riderIdInt))) {
          return reply.code(409).send({
            success: false,
            error: "dl_already_registered",
            message: "Driving License Already Registered , Please try with Diff one .",
          });
        }
      } else if (b.docKind === "vehicle_rc") {
        const rc = normalizeRcNumber(b.vehicleNumber);
        if (rc && (await isRcAlreadyRegistered(rc, riderIdInt))) {
          return reply.code(409).send({
            success: false,
            error: "rc_already_registered",
            message: "RC Already Registered , Please try with Diff one .",
          });
        }
      }

      const {
        submitPan,
        submitDrivingLicence,
        submitVehicleRc,
        submitBankAccount,
        submitDigilocker,
        resolveRiderDigilockerRedirectUrl,
      } = await import("../verification/service.js");
      const subject = {
        subjectType: "rider" as const,
        subjectId: riderIdInt,
        // Rider app: verify for UX only — project to rider_documents on Continue/save-step.
        deferProjection: true,
        // DL/RC policies may historically use has_own_vehicle filter; this step
        // only runs for own-vehicle bike onboarding, so always pass true.
        subjectFacts:
          b.docKind === "driving_licence" || b.docKind === "vehicle_rc"
            ? { has_own_vehicle: true }
            : undefined,
      };

      try {
        let outcome;
        if (b.docKind === "aadhaar") {
          // Cashfree DigiLocker (browser consent) — replaces Aadhaar Masking.
          const redirectUrl = resolveRiderDigilockerRedirectUrl(b.redirectUrl);
          outcome = await submitDigilocker({
            ...subject,
            documents: ["AADHAAR"],
            redirectUrl,
            userFlow: "signin",
          });
        } else if (b.docKind === "pan") {
          const pan = (b.pan ?? "").trim().toUpperCase();
          if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
            return reply.code(400).send({ success: false, error: "invalid_pan" });
          }
          const name = (b.name ?? rider.name ?? "").trim();
          if (name.length < 2) {
            return reply.code(400).send({ success: false, error: "name_required" });
          }
          outcome = await submitPan({ ...subject, pan, name });
        } else if (b.docKind === "driving_licence") {
          const dlNumber = (b.dlNumber ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
          let dob = (b.dob ?? rider.dob ?? "").toString().slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
            // Fallback: DOB captured on verified Aadhaar document during Step 1.
            const { loadRiderAadhaarIdentity } = await import(
              "../../lib/rider-aadhaar-cross-check.js"
            );
            const identity = await loadRiderAadhaarIdentity(riderIdInt);
            dob = String(identity.dob || "").slice(0, 10);
          }
          if (!/^[A-Z]{2}[0-9]{2}(19|20)[0-9]{2}[0-9]{7,8}$/.test(dlNumber)) {
            return reply.code(400).send({ success: false, error: "invalid_dl" });
          }
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
            return reply.code(400).send({
              success: false,
              error: "dob_required",
              hint: "YYYY-MM-DD",
              message:
                "Date of birth from Aadhaar is required to verify driving licence with Cashfree.",
            });
          }
          outcome = await submitDrivingLicence({ ...subject, dlNumber, dob });
        } else if (b.docKind === "bank_account") {
          const bankAccount = String(b.bankAccount ?? "").replace(/\D/g, "");
          const ifsc = String(b.ifsc ?? "")
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "");
          if (!/^\d{9,18}$/.test(bankAccount)) {
            return reply.code(400).send({ success: false, error: "invalid_bank_account" });
          }
          if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
            return reply.code(400).send({ success: false, error: "invalid_ifsc" });
          }
          const name = (b.name ?? rider.name ?? "").trim() || undefined;
          outcome = await submitBankAccount({
            ...subject,
            bankAccount,
            ifsc,
            name,
          });
        } else {
          const vehicleNumber = (b.vehicleNumber ?? "")
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "");
          if (vehicleNumber.length < 7) {
            return reply.code(400).send({ success: false, error: "invalid_vehicle_number" });
          }

          // Same already-verified RC after vehicle-type change: reuse Cashfree
          // payload (no new attempt) and re-check vs current Category/Type.
          {
            const [existingRc] = await db
              .select()
              .from(riderDocuments)
              .where(
                and(
                  eq(riderDocuments.riderId, riderIdInt),
                  eq(riderDocuments.docType, "rc"),
                ),
              )
              .limit(1);
            const existingMeta =
              existingRc?.metadata && typeof existingRc.metadata === "object"
                ? (existingRc.metadata as Record<string, unknown>)
                : {};
            const {
              extractReusableRcVerifiedData,
              evaluateRcOnboardingVehicleMatch,
              suggestOnboardingVehicleTypeFromRc,
              RC_INCOMPATIBLE_REUSE_MESSAGE,
            } = await import("../../lib/rider-rc-onboarding-vehicle-check.js");
            const reusable = extractReusableRcVerifiedData({
              docNumber: existingRc?.docNumber,
              metadata: existingMeta,
              requestedVehicleNumber: vehicleNumber,
            });
            if (reusable) {
              const {
                pickRcOwnerName,
                rcOwnerAadhaarNamesMatch,
              } = await import("../../lib/rider-rc-verification-state.js");
              const { loadRiderAadhaarIdentity } = await import(
                "../../lib/rider-aadhaar-cross-check.js"
              );
              const { readRiderOnboardingVehicleSelection } = await import(
                "../../lib/rider-onboarding-progress.js"
              );
              const verifiedData = reusable.verifiedData;
              const identity = await loadRiderAadhaarIdentity(riderIdInt);
              const ownerName = pickRcOwnerName(verifiedData);
              const namesMatch = rcOwnerAadhaarNamesMatch(ownerName, identity.name);
              const requirePhoto = !namesMatch;

              const selection = await readRiderOnboardingVehicleSelection(riderIdInt);
              let vehicleTypeLabel: string | null = null;
              let onboardingFlow: string | null = null;
              if (selection.vehicleChoice) {
                const [vRow] = await db
                  .select({
                    label: riderOnboardingVehicleTypes.label,
                    onboardingFlow: riderOnboardingVehicleTypes.onboardingFlow,
                  })
                  .from(riderOnboardingVehicleTypes)
                  .where(eq(riderOnboardingVehicleTypes.code, selection.vehicleChoice))
                  .limit(1);
                vehicleTypeLabel = vRow?.label ?? null;
                onboardingFlow = vRow?.onboardingFlow ?? null;
              }

              const vehicleMatch = evaluateRcOnboardingVehicleMatch({
                vehicleChoice: selection.vehicleChoice,
                vehicleCategoryCode: selection.vehicleCategoryCode,
                onboardingFlow,
                vehicleTypeLabel,
                verifiedData,
              });
              const vehicleTypeMismatch =
                vehicleMatch.rcSignalKnown && !vehicleMatch.match;
              const suggested = vehicleTypeMismatch
                ? await suggestOnboardingVehicleTypeFromRc(verifiedData)
                : null;

              if (vehicleTypeMismatch) {
                const selRow = await db
                  .select()
                  .from(riderDocuments)
                  .where(
                    and(
                      eq(riderDocuments.riderId, riderIdInt),
                      eq(riderDocuments.docType, "onboarding_vehicle_selection"),
                    ),
                  )
                  .limit(1);
                const prevSelMeta =
                  selRow[0]?.metadata && typeof selRow[0].metadata === "object"
                    ? (selRow[0]!.metadata as Record<string, unknown>)
                    : {};
                const nextSelMeta = {
                  ...prevSelMeta,
                  rcVehicleTypeMismatchPending: {
                    at: new Date().toISOString(),
                    rcLabel: vehicleMatch.rcLabel,
                    selectedLabel: vehicleMatch.selectedLabel,
                    suggested,
                    regNo: vehicleNumber,
                    reusedVerifiedRc: true,
                  },
                };
                if (selRow.length > 0) {
                  await db
                    .update(riderDocuments)
                    .set({ metadata: nextSelMeta })
                    .where(eq(riderDocuments.id, selRow[0]!.id));
                } else {
                  await db.insert(riderDocuments).values({
                    riderId: riderIdInt,
                    docType: "onboarding_vehicle_selection",
                    fileUrl: "n/a",
                    metadata: nextSelMeta,
                  });
                }
              }

              return sendVerifyResult({
                success: true,
                outcome: "verified",
                mode: "hybrid",
                reusedVerifiedRc: true,
                verifiedData: {
                  ...verifiedData,
                  onboardingVehicleMatch: {
                    match: vehicleMatch.match,
                    rcLabel: vehicleMatch.rcLabel,
                    selectedLabel: vehicleMatch.selectedLabel,
                    rcClass: vehicleMatch.rcClass,
                    selectedClass: vehicleMatch.selectedClass,
                    rcFuel: vehicleMatch.rcFuel,
                    checkedAt: new Date().toISOString(),
                    reused: true,
                  },
                },
                requirePhoto,
                photoHint: requirePhoto
                  ? "Verified successfully, but the authorized name doesn’t match. Please upload a clear image of your RC."
                  : undefined,
                vehicleTypeMismatch,
                vehicleMismatch: vehicleTypeMismatch
                  ? {
                      rcLabel: vehicleMatch.rcLabel,
                      selectedLabel: vehicleMatch.selectedLabel,
                      suggestedVehicleChoice: suggested?.vehicleChoice ?? null,
                      suggestedVehicleCategoryCode: suggested?.vehicleCategoryCode ?? null,
                      suggestedLabel: suggested?.label ?? null,
                      suggestedOnboardingFlow: suggested?.onboardingFlow ?? null,
                    }
                  : undefined,
                message: vehicleTypeMismatch ? RC_INCOMPATIBLE_REUSE_MESSAGE : undefined,
                error: vehicleTypeMismatch ? "rc_vehicle_type_incompatible" : undefined,
                // Do not allow blind re-verify of a known-incompatible plate.
                blockReverifySameRc: vehicleTypeMismatch,
                providerReference: null,
                verificationId: null,
              });
            }
          }

          outcome = await submitVehicleRc({ ...subject, vehicleNumber });
        }

        if (outcome.kind === "auto") {
          const status = outcome.result.status;
          // DigiLocker create → hand consent URL to the app (openAuthSessionAsync).
          if (
            b.docKind === "aadhaar" &&
            status === "provider_processing"
          ) {
            const url = String(
              (outcome.result.verifiedData as { url?: string } | undefined)?.url ?? ""
            ).trim();
            if (url) {
              return sendVerifyResult({
                success: true,
                outcome: "digilocker",
                mode: outcome.policy.mode,
                url,
                redirectUrl: resolveRiderDigilockerRedirectUrl(b.redirectUrl),
                verificationId: outcome.result.verificationId,
              });
            }
            return sendVerifyResult({
              success: true,
              outcome: "manual",
              mode: outcome.policy.mode,
              reason: "digilocker_no_url",
            });
          }
          if (status === "verified") {
            const verifiedData = (outcome.result.verifiedData ?? {}) as Record<
              string,
              unknown
            >;

            // PAN: hard mismatch vs Aadhaar (rider must use a matching PAN or Upload manually
            // after failure). DL: soft requirePhoto so a clear image can go to PENDING review.
            if (b.docKind === "pan" || b.docKind === "driving_licence") {
              const {
                crossCheckRiderDocument,
              } = await import("../../lib/rider-aadhaar-cross-check.js");
              const cross = await crossCheckRiderDocument({
                riderId: riderIdInt,
                docKind: b.docKind,
                verifiedData,
              });
              if (!cross.ok) {
                if (b.docKind === "pan") {
                  return sendVerifyResult({
                    success: true,
                    outcome: "mismatch",
                    mode: outcome.policy.mode,
                    allowManualUpload: true,
                    error:
                      cross.messages.join(". ") ||
                      "Auto Verification Failed – Data Mismatch",
                    mismatchReasons: cross.reasons,
                    mismatchMessages: cross.messages,
                    verifiedData: {
                      ...verifiedData,
                      crossCheck: {
                        ok: false,
                        reasons: cross.reasons,
                        messages: cross.messages,
                        aadhaar: cross.aadhaar,
                        extracted: cross.extracted,
                      },
                    },
                    providerReference: outcome.result.providerReference ?? null,
                    verificationId: outcome.result.verificationId,
                  });
                }
                return sendVerifyResult({
                  success: true,
                  outcome: "verified",
                  mode: outcome.policy.mode,
                  requirePhoto: true,
                  photoHint:
                    "Verified successfully, but the authorized name doesn’t match. Please upload a clear image of your driving licence.",
                  error:
                    cross.messages.join(". ") ||
                    "Authorized name does not match Aadhaar",
                  mismatchReasons: cross.reasons,
                  mismatchMessages: cross.messages,
                  verifiedData: {
                    ...verifiedData,
                    requirePhoto: true,
                    crossCheck: {
                      ok: false,
                      reasons: cross.reasons,
                      messages: cross.messages,
                      aadhaar: cross.aadhaar,
                      extracted: cross.extracted,
                    },
                  },
                  providerReference: outcome.result.providerReference ?? null,
                  verificationId: outcome.result.verificationId,
                });
              }
            }

            if (b.docKind === "bank_account") {
              const nameMatch = String(verifiedData.name_match_result ?? "")
                .trim()
                .toUpperCase();
              const scoreRaw = verifiedData.name_match_score;
              const score =
                typeof scoreRaw === "number"
                  ? scoreRaw
                  : typeof scoreRaw === "string"
                    ? Number(scoreRaw)
                    : null;
              const scorePct =
                score != null && Number.isFinite(score)
                  ? score > 1
                    ? score
                    : score * 100
                  : null;
              const softFail =
                nameMatch === "NO" ||
                nameMatch === "FALSE" ||
                nameMatch === "MISMATCH" ||
                (scorePct != null && scorePct < 70);
              const enriched = {
                ...verifiedData,
                bank_account: String(b.bankAccount ?? "").replace(/\D/g, ""),
                ifsc: String(b.ifsc ?? "")
                  .trim()
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, ""),
              };
              if (softFail) {
                return sendVerifyResult({
                  success: true,
                  outcome: "mismatch",
                  mode: "hybrid",
                  allowManualFallback: true,
                  allowManualUpload: true,
                  error:
                    "Account holder name at bank does not match your Aadhaar name. Please confirm details for manual review.",
                  mismatchMessages: [
                    "Name at bank does not match Aadhaar",
                    verifiedData.name_at_bank
                      ? `Bank name: ${String(verifiedData.name_at_bank)}`
                      : "",
                  ].filter(Boolean),
                  verifiedData: {
                    ...enriched,
                    nameMismatch: true,
                    requireManualReview: true,
                  },
                  providerReference: outcome.result.providerReference ?? null,
                  verificationId: outcome.result.verificationId,
                });
              }
              return sendVerifyResult({
                success: true,
                outcome: "verified",
                mode: outcome.policy.mode,
                verifiedData: enriched,
                providerReference: outcome.result.providerReference ?? null,
                verificationId: outcome.result.verificationId,
              });
            }

            // RC: Cashfree proves the vehicle; owner vs Aadhaar is a soft gate.
            // Name mismatch → still "verified" payload, but requirePhoto so the app
            // collects an RC image for PENDING_MANUAL_REVIEW (never auto-approve).
            if (b.docKind === "vehicle_rc") {
              const {
                pickRcOwnerName,
                rcOwnerAadhaarNamesMatch,
              } = await import("../../lib/rider-rc-verification-state.js");
              const { loadRiderAadhaarIdentity } = await import(
                "../../lib/rider-aadhaar-cross-check.js"
              );
              const {
                evaluateRcOnboardingVehicleMatch,
                suggestOnboardingVehicleTypeFromRc,
              } = await import("../../lib/rider-rc-onboarding-vehicle-check.js");
              const { readRiderOnboardingVehicleSelection } = await import(
                "../../lib/rider-onboarding-progress.js"
              );
              const identity = await loadRiderAadhaarIdentity(riderIdInt);
              const ownerName = pickRcOwnerName(verifiedData);
              const namesMatch = rcOwnerAadhaarNamesMatch(ownerName, identity.name);
              const requirePhoto = !namesMatch;

              const selection = await readRiderOnboardingVehicleSelection(riderIdInt);
              let vehicleTypeLabel: string | null = null;
              let onboardingFlow: string | null = null;
              if (selection.vehicleChoice) {
                const [vRow] = await db
                  .select({
                    label: riderOnboardingVehicleTypes.label,
                    onboardingFlow: riderOnboardingVehicleTypes.onboardingFlow,
                  })
                  .from(riderOnboardingVehicleTypes)
                  .where(eq(riderOnboardingVehicleTypes.code, selection.vehicleChoice))
                  .limit(1);
                vehicleTypeLabel = vRow?.label ?? null;
                onboardingFlow = vRow?.onboardingFlow ?? null;
              }

              const vehicleMatch = evaluateRcOnboardingVehicleMatch({
                vehicleChoice: selection.vehicleChoice,
                vehicleCategoryCode: selection.vehicleCategoryCode,
                onboardingFlow,
                vehicleTypeLabel,
                verifiedData,
              });
              const vehicleTypeMismatch =
                vehicleMatch.rcSignalKnown && !vehicleMatch.match;
              const suggested = vehicleTypeMismatch
                ? await suggestOnboardingVehicleTypeFromRc(verifiedData)
                : null;

              const enrichedVerifiedData = {
                ...verifiedData,
                onboardingVehicleMatch: {
                  match: vehicleMatch.match,
                  rcLabel: vehicleMatch.rcLabel,
                  selectedLabel: vehicleMatch.selectedLabel,
                  rcClass: vehicleMatch.rcClass,
                  selectedClass: vehicleMatch.selectedClass,
                  rcFuel: vehicleMatch.rcFuel,
                  checkedAt: new Date().toISOString(),
                },
              };

              if (vehicleTypeMismatch) {
                const selRow = await db
                  .select()
                  .from(riderDocuments)
                  .where(
                    and(
                      eq(riderDocuments.riderId, riderIdInt),
                      eq(riderDocuments.docType, "onboarding_vehicle_selection"),
                    ),
                  )
                  .limit(1);
                const prevSelMeta =
                  selRow[0]?.metadata && typeof selRow[0].metadata === "object"
                    ? (selRow[0]!.metadata as Record<string, unknown>)
                    : {};
                const nextSelMeta = {
                  ...prevSelMeta,
                  rcVehicleTypeMismatchPending: {
                    at: new Date().toISOString(),
                    rcLabel: vehicleMatch.rcLabel,
                    selectedLabel: vehicleMatch.selectedLabel,
                    suggested,
                    regNo: (b.vehicleNumber ?? "")
                      .trim()
                      .toUpperCase()
                      .replace(/[^A-Z0-9]/g, ""),
                  },
                };
                if (selRow.length > 0) {
                  await db
                    .update(riderDocuments)
                    .set({ metadata: nextSelMeta })
                    .where(eq(riderDocuments.id, selRow[0]!.id));
                } else {
                  await db.insert(riderDocuments).values({
                    riderId: riderIdInt,
                    docType: "onboarding_vehicle_selection",
                    fileUrl: "n/a",
                    metadata: nextSelMeta,
                  });
                }
              }

              return sendVerifyResult({
                success: true,
                outcome: "verified",
                mode: outcome.policy.mode,
                verifiedData: enrichedVerifiedData,
                requirePhoto,
                photoHint: requirePhoto
                  ? "Verified successfully, but the authorized name doesn’t match. Please upload a clear image of your RC."
                  : undefined,
                vehicleTypeMismatch,
                vehicleMismatch: vehicleTypeMismatch
                  ? {
                      rcLabel: vehicleMatch.rcLabel,
                      selectedLabel: vehicleMatch.selectedLabel,
                      suggestedVehicleChoice: suggested?.vehicleChoice ?? null,
                      suggestedVehicleCategoryCode: suggested?.vehicleCategoryCode ?? null,
                      suggestedLabel: suggested?.label ?? null,
                      suggestedOnboardingFlow: suggested?.onboardingFlow ?? null,
                    }
                  : undefined,
                providerReference: outcome.result.providerReference ?? null,
                verificationId: outcome.result.verificationId,
              });
            }

            return sendVerifyResult({
              success: true,
              outcome: "verified",
              mode: outcome.policy.mode,
              verifiedData,
            });
          }
          if (status === "manual_review" || status === "provider_processing") {
            return sendVerifyResult({ success: true, outcome: "manual", mode: outcome.policy.mode });
          }
          const raw =
            outcome.result.rawResponse && typeof outcome.result.rawResponse === "object"
              ? (outcome.result.rawResponse as Record<string, unknown>)
              : {};
          const cashfreeStatus = String(raw.status ?? raw.rc_status ?? "").trim();
          const cashfreeMessage =
            typeof raw.message === "string"
              ? raw.message.trim()
              : typeof raw.error === "string"
                ? raw.error.trim()
                : "";
          const failError =
            outcome.result.statusReason?.trim() ||
            cashfreeMessage ||
            (cashfreeStatus
              ? `Cashfree status: ${cashfreeStatus}`
              : null) ||
            "Document could not be verified.";
          // Invalid document number → no manual escape for RC (user must fix the number).
          // Provider/temporary failures → allow manual upload fallback on every doc.
          const invalidDocNumber =
            /invalid|not[_ ]?found|no[_ ]?record|does not exist/i.test(failError) ||
            /invalid|not_found|failed_at_source/i.test(String(outcome.result.status || ""));
          const allowManualUpload =
            b.docKind === "vehicle_rc" ? !invalidDocNumber : true;
          return sendVerifyResult({
            success: true,
            outcome: "failed",
            mode: allowManualUpload ? "hybrid" : outcome.policy.mode,
            allowManualUpload,
            error: failError,
            reason: outcome.result.status,
            providerStatus: cashfreeStatus || null,
            providerMessage: cashfreeMessage || null,
            verificationId: outcome.result.verificationId ?? null,
            providerReference: outcome.result.providerReference ?? null,
            httpStatus: outcome.result.httpStatus ?? null,
            cashfreeHint:
              "Cashfree API records appear under Secure ID → Driving License / Vehicle RC → All tab (not Batch). Batch is only CSV uploads.",
          });
        }

        const reason = outcome.reason;
        if (reason.startsWith("provider_error") || reason === "provider_not_configured") {
          const detail =
            typeof outcome.detail === "string" && outcome.detail.trim()
              ? outcome.detail.trim()
              : null;
          const insufficient =
            reason.includes("insufficient_balance") ||
            /insufficient\s*balance/i.test(detail ?? "");
          // Operational Cashfree wallet issues are expected — don't spam ERROR.
          if (insufficient || reason === "provider_not_configured") {
            req.log?.warn?.(
              { reason, detail },
              "rider_verify_document_provider_unavailable",
            );
          } else {
            req.log?.error?.(
              { reason, detail },
              "rider_verify_document_provider_failure",
            );
          }
          return sendVerifyResult({
            success: true,
            outcome: "failed",
            // Force hybrid UI so every doc (incl. auto policy) can fall back to manual upload
            // when Cashfree is down / misconfigured.
            mode: "hybrid",
            allowManualUpload: true,
            reason,
            error: insufficient
              ? "Electronic verification is temporarily unavailable. Please upload a clear photo for manual review."
              : detail
                ? `Electronic verification failed: ${detail}`
                : reason === "provider_not_configured"
                  ? "Electronic verification is not configured for this document. Please upload a clear photo for manual review."
                  : "Electronic verification is temporarily unavailable. Please try again or upload a photo for manual review.",
            cashfreeHint:
              "If Cashfree was reached, check Secure ID → All tab (not Batch). Batch only lists CSV file uploads.",
          });
        }
        // Genuine policy manual — classic upload flow.
        return sendVerifyResult({ success: true, outcome: "manual", mode: outcome.policy.mode });
      } catch (e) {
        req.log?.error?.({ err: e }, "rider_verify_document_failed");
        return reply.code(500).send({ success: false, error: "internal_error" });
      }
    },
  );

  /**
   * POST /poll-aadhaar-digilocker — after DigiLocker browser consent, poll Cashfree
   * until verified / failed so the rider app can complete Step 1.
   */
  app.post(
    "/poll-aadhaar-digilocker",
    {
      schema: {
        body: z.object({
          riderId: z.string(),
        }),
      },
    },
    async (req, reply) => {
      const b = req.body as { riderId: string };
      const riderIdInt = parseInt(b.riderId, 10);
      if (!Number.isFinite(riderIdInt) || riderIdInt < 1) {
        return reply.code(400).send({ success: false, error: "invalid_rider_id" });
      }
      if (!isOwnRider(req.auth, riderIdInt)) {
        return reply.code(403).send({ success: false, error: "forbidden" });
      }
      try {
        const { pollDigilockerForSubject } = await import("../verification/service.js");
        const result = await pollDigilockerForSubject({
          subjectType: "rider",
          subjectId: riderIdInt,
        });
        if (result.verified) {
          return reply.send({
            success: true,
            outcome: "verified",
            verifiedData: result.verifiedData ?? {},
            status: result.status,
          });
        }
        if (
          result.status === "failed" ||
          result.status === "rejected" ||
          result.status === "expired" ||
          result.status === "consent_denied" ||
          result.status === "duplicate"
        ) {
          return reply.send({
            success: true,
            outcome: "failed",
            status: result.status,
            error: result.statusReason ?? "DigiLocker verification did not complete.",
          });
        }
        return reply.send({
          success: true,
          outcome: "pending",
          status: result.status,
        });
      } catch (e) {
        req.log?.error?.({ err: e }, "rider_poll_aadhaar_digilocker_failed");
        return reply.code(500).send({ success: false, error: "internal_error" });
      }
    },
  );
}
