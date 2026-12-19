/**
 * POST /api/area-manager/riders/register
 * Mobile step creates the rider (pending onboarding). Later steps update that row.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { requireAreaManagerApiAuth, requireRiderManager, type ResolvedAreaManager } from "@/lib/area-manager/auth";
import {
  assignRegisteredRiderManager,
  findRiderIdByMobile,
  registerRiderForAreaManager,
  getRiderByIdScoped,
  loadRiderOnboardingDraft,
  aadhaarDisplayRows,
  saveRiderAadhaarForAreaManager,
  saveRiderPanForAreaManager,
  saveRiderIdentityDocForAreaManager,
  loadLatestVehicleVerifiedData,
  vehicleDocDisplayRows,
  isRiderDocumentTaken,
  saveRiderProfileForAreaManager,
  saveRiderWorkLocationForAreaManager,
  removeRegisteredRiderSelfie,
  saveRegisteredRiderVehicle,
  saveRiderBankSkipForAreaManager,
  saveRiderBankForAreaManager,
  bankVerifyRows,
} from "@/lib/area-manager/queries";
import { logAreaManagerActivity } from "@/lib/area-manager/activity";
import { createIsolatedOtpClient } from "@/lib/supabase/isolated-otp-client";
import { apiErrorResponse } from "@/lib/api-errors";
import { backendFetch } from "@/lib/notif-backend";
import { createOrUpdateRiderDocumentFromAdmin } from "@/lib/rider-document-admin";
import { pickPanFetchedInfo } from "@/lib/merchant-doc-auto-verification";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const authResult = await requireAreaManagerApiAuth(async () => {
      const { data } = await supabase.auth.getUser();
      return data?.user ?? null;
    });
    if (authResult.error) return authResult.error;
    const denied = requireRiderManager(authResult.resolved);
    if (denied) return denied;
    const riderId = Number(request.nextUrl.searchParams.get("riderId"));
    if (!Number.isInteger(riderId) || riderId <= 0) {
      return NextResponse.json({ success: false, error: "Invalid rider id" }, { status: 400 });
    }
    const scopeId = authResult.resolved.isSuperAdmin ? null : authResult.resolved.areaManager.id;
    const draft = await loadRiderOnboardingDraft(riderId, scopeId);
    if (!draft) {
      return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
    }
    let dlCanSkip = false;
    let paymentServices: {
      eligibleServices: string[];
      blockedServices: Array<{ service: string; missingDocuments: string[]; reasons: string[] }>;
    } | null = null;
    try {
      const summary = await backendFetch("/v1/rider-eligibility/rider-summary", {
        method: "POST",
        body: JSON.stringify({ riderId }),
      });
      const body = summary.body as {
        documents?: Array<{ code?: string; canSkipDuringOnboarding?: boolean }>;
        onboarding?: {
          eligibleServices?: string[];
          blockedServices?: Array<{ service?: string; missingDocuments?: string[]; reasons?: string[] }>;
        };
      } | null;
      dlCanSkip = body?.documents?.some((doc) => doc.code === "DRIVING_LICENSE" && doc.canSkipDuringOnboarding === true) === true;
      const onboarding = body?.onboarding;
      if (onboarding) {
        paymentServices = {
          eligibleServices: (onboarding.eligibleServices ?? []).map(String),
          blockedServices: (onboarding.blockedServices ?? []).map((item) => ({
            service: String(item.service ?? ""),
            missingDocuments: (item.missingDocuments ?? []).map(String),
            reasons: (item.reasons ?? []).map(String),
          })),
        };
      }
    } catch {
      dlCanSkip = false;
    }
    return NextResponse.json({ success: true, data: { ...draft, dlCanSkip, paymentServices } });
  } catch (error) {
    console.error("[GET /api/area-manager/riders/register]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}

export async function POST(request: NextRequest) {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    return saveUploadedRiderDocument(request);
  }
  try {
    const supabase = await createServerSupabaseClient();
    const authResult = await requireAreaManagerApiAuth(async () => {
      const { data } = await supabase.auth.getUser();
      return data?.user ?? null;
    });
    if (authResult.error) return authResult.error;
    const denied = requireRiderManager(authResult.resolved);
    if (denied) return denied;

    const body = await request.json().catch(() => null);
    const step = typeof body?.step === "string" ? body.step : "mobile";
    const { resolved } = authResult;
    const scopeId = resolved.isSuperAdmin ? null : resolved.areaManager.id;

    if (step === "mobile") {
      const mobile = typeof body?.mobile === "string" ? body.mobile : "";
      const result = await registerRiderForAreaManager({
        mobile,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
      });
      if (!result.ok) {
        const duplicate = result.error.includes("already exists");
        return NextResponse.json(
          { success: false, error: result.error, code: duplicate ? "duplicate" : undefined },
          { status: duplicate ? 409 : 400 }
        );
      }
      await logAreaManagerActivity({
        actorId: resolved.systemUserId,
        action: "RIDER_REGISTERED",
        entityType: "rider",
        entityId: result.riderId,
      });
      return NextResponse.json({ success: true, data: { riderId: result.riderId } });
    }

    if (step === "claim-send" || step === "claim-verify") {
      if (!scopeId) {
        return NextResponse.json(
          { success: false, error: "Your area manager profile is not set up yet" },
          { status: 400 }
        );
      }
      const mobile = typeof body?.mobile === "string" ? body.mobile : "";
      const digits = mobile.replace(/\D/g, "");
      const ten = digits.length > 10 ? digits.slice(-10) : digits;
      if (!/^[6-9]\d{9}$/.test(ten)) {
        return NextResponse.json({ success: false, error: "Enter a valid 10-digit mobile number" }, { status: 400 });
      }
      const phone = `+91${ten}`;
      const anon = createIsolatedOtpClient();
      if (!anon) {
        return NextResponse.json({ success: false, error: "Server configuration error" }, { status: 500 });
      }
      if (step === "claim-send") {
        const { error } = await anon.auth.signInWithOtp({
          phone,
          options: { channel: "sms" },
        });
        if (error) {
          const msg = error.message || "Could not send the OTP to this mobile";
          return NextResponse.json(
            {
              success: false,
              error: /provider|sms|422|unprocessable|not configured/i.test(msg)
                ? "SMS is not configured. Configure an SMS provider in Supabase."
                : msg,
            },
            { status: 400 }
          );
        }
        return NextResponse.json({ success: true, data: { requestId: phone } });
      }
      const otp = typeof body?.otp === "string" ? body.otp.replace(/\s/g, "").trim() : "";
      if (otp.length < 6) {
        return NextResponse.json({ success: false, error: "Enter the verification code from SMS" }, { status: 400 });
      }
      const { error } = await anon.auth.verifyOtp({ phone, token: otp, type: "sms" });
      if (error) {
        const msg = error.message || "Invalid or expired code.";
        return NextResponse.json(
          {
            success: false,
            error:
              msg.includes("expired") || msg.includes("invalid")
                ? "The verification code has expired or is invalid. Request a new code."
                : msg,
          },
          { status: 400 }
        );
      }
      const existingRiderId = await findRiderIdByMobile(ten);
      if (!existingRiderId) {
        return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
      }
      const assigned = await assignRegisteredRiderManager({
        riderId: existingRiderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
      });
      if (!assigned.ok) {
        return NextResponse.json({ success: false, error: assigned.error }, { status: 400 });
      }
      await logAreaManagerActivity({
        actorId: resolved.systemUserId,
        action: "RIDER_ASSIGNED_TO_AREA_MANAGER",
        entityType: "rider",
        entityId: existingRiderId,
      });
      return NextResponse.json({ success: true, data: { riderId: existingRiderId } });
    }

    if (step === "check-aadhaar" || step === "check-pan" || step === "check-dl" || step === "check-rc") {
      const excludeId = Number(body?.riderId);
      const kind = step === "check-aadhaar" ? "aadhaar" : step === "check-pan" ? "pan" : step === "check-dl" ? "dl" : "rc";
      const value =
        kind === "aadhaar"
          ? String(body?.aadhaarNumber ?? "")
          : kind === "pan"
            ? String(body?.pan ?? "")
            : String(body?.number ?? "");
      const registered = await isRiderDocumentTaken({
        kind,
        value,
        excludeRiderId: Number.isInteger(excludeId) ? excludeId : null,
      });
      return NextResponse.json({ success: true, data: { registered } });
    }

    const riderId = Number(body?.riderId);
    if (!Number.isInteger(riderId) || riderId <= 0) {
      return NextResponse.json({ success: false, error: "Rider is not created yet" }, { status: 400 });
    }
    // Every step below acts on an existing rider: an area manager may only touch riders
    // assigned to them (super admin: any rider). Payment steps rely on this check.
    if (!(await getRiderByIdScoped(riderId, scopeId))) {
      return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
    }

    if (step === "location") {
      const stateId = typeof body?.stateId === "string" ? body.stateId.trim() : "";
      const districtId = typeof body?.districtId === "string" ? body.districtId.trim() : "";
      const result = await saveRiderWorkLocationForAreaManager({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        stateId,
        districtId,
      });
      if (!result.ok) {
        return NextResponse.json({ success: false, error: result.error }, { status: 400 });
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }

    if (step === "aadhaar-digilocker" || step === "aadhaar-poll" || step === "aadhaar") {
      const owned = await getRiderByIdScoped(riderId, scopeId);
      if (!owned) {
        return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
      }
      const digits = typeof body?.aadhaarNumber === "string" ? body.aadhaarNumber.replace(/\D/g, "") : "";
      if (step !== "aadhaar-poll" && !/^\d{12}$/.test(digits)) {
        return NextResponse.json({ success: false, error: "Enter a valid 12-digit Aadhaar number" }, { status: 400 });
      }
      if (step === "aadhaar-digilocker") {
        const started = await backendFetch("/v1/verification/submit/digilocker", {
          method: "POST",
          body: JSON.stringify({
            subject_type: "rider",
            subject_id: riderId,
            documents: ["AADHAAR"],
            redirect_url: "https://api.gatimitra.com/v1/onboarding/digilocker-return",
            user_flow: "signin",
          }),
        });
        const outcome = (started.body ?? {}) as {
          error?: string;
          detail?: string | null;
          status?: string;
          verified_data?: { url?: string };
        };
        if (started.status < 200 || started.status >= 300) {
          return NextResponse.json({
            success: true,
            data: {
              riderId,
              manual: true,
              error: outcome.detail || outcome.error || "Could not open DigiLocker",
            },
          });
        }
        if ((outcome as { kind?: string }).kind === "manual") {
          return NextResponse.json({ success: true, data: { riderId, manual: true } });
        }
        const url = String(outcome.verified_data?.url ?? "").trim();
        if (!url) {
          return NextResponse.json({
            success: true,
            data: { riderId, manual: true, error: outcome.detail || outcome.error || "DigiLocker link was not returned" },
          });
        }
        return NextResponse.json({ success: true, data: { riderId, url } });
      }
      if (step === "aadhaar-poll") {
        const polled = await backendFetch("/v1/verification/poll/digilocker", {
          method: "POST",
          body: JSON.stringify({ subject_type: "rider", subject_id: riderId }),
        });
        const result = (polled.body ?? {}) as {
          verified?: boolean;
          status?: string;
          verifiedData?: Record<string, unknown>;
          error?: string;
        };
        if (polled.status < 200 || polled.status >= 300) {
          return NextResponse.json(
            { success: false, error: result.error || "Could not check DigiLocker" },
            { status: 400 }
          );
        }
        const parsed = aadhaarDisplayRows(result.verifiedData);
        const fromProvider = String(
          result.verifiedData?.aadhaar_number_full ??
            result.verifiedData?.full_aadhaar ??
            result.verifiedData?.aadhaar_number ??
            result.verifiedData?.uid ??
            ""
        ).replace(/\D/g, "");
        const fromForm = typeof body?.aadhaarNumber === "string" ? body.aadhaarNumber.replace(/\D/g, "") : "";
        const fullDigits = /^\d{12}$/.test(fromProvider) ? fromProvider : fromForm;
        if (result.verified === true && /^\d{12}$/.test(fullDigits)) {
          await saveRiderAadhaarForAreaManager({
            riderId,
            areaManagerId: scopeId,
            createdBy: resolved.systemUserId,
            aadhaarNumber: fullDigits,
            fullName: parsed.name,
            dob: parsed.dob,
            verified: true,
            details: parsed.rows,
          });
        }
        return NextResponse.json({
          success: true,
          data: {
            riderId,
            verified: result.verified === true,
            status: result.status ?? "pending",
            name: parsed.name || null,
            dob: parsed.dob,
            details: parsed.rows,
          },
        });
      }
      const result = await saveRiderAadhaarForAreaManager({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        aadhaarNumber: digits,
        fullName: typeof body?.name === "string" ? body.name : null,
        dob: typeof body?.dob === "string" ? body.dob : null,
        verified: body?.verified === true,
      });
      if (!result.ok) {
        return NextResponse.json({ success: false, error: result.error }, { status: 400 });
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }

    if (step === "pan") {
      const owned = await getRiderByIdScoped(riderId, scopeId);
      if (!owned) {
        return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
      }
      const pan = typeof body?.pan === "string" ? body.pan.trim().toUpperCase() : "";
      const started = await backendFetch("/v1/verification/submit/pan", {
        method: "POST",
        body: JSON.stringify({
          subject_type: "rider",
          subject_id: riderId,
          pan,
          name: typeof body?.name === "string" && body.name.trim() ? body.name.trim() : owned.name || "",
        }),
      });
      const outcome = (started.body ?? {}) as {
        kind?: string;
        status?: string;
        error?: string;
        detail?: string | null;
        verified_data?: Record<string, unknown>;
      };
      if (started.status < 200 || started.status >= 300 || outcome.kind === "manual" || outcome.status !== "verified") {
        return NextResponse.json({
          success: true,
          data: {
            riderId,
            manual: true,
            error: outcome.detail || outcome.error || "PAN could not be verified electronically. Upload the PAN photo.",
          },
        });
      }
      const info = pickPanFetchedInfo(outcome.verified_data);
      const rows = [
        info.registered_name ? { label: "Name", value: info.registered_name } : null,
        info.father_name ? { label: "Father name", value: info.father_name } : null,
        info.type ? { label: "Type", value: info.type } : null,
        info.pan_status ? { label: "Status", value: info.pan_status } : null,
        { label: "PAN", value: pan },
      ].filter((row): row is { label: string; value: string } => Boolean(row));
      const saved = await saveRiderPanForAreaManager({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        panNumber: pan,
        holderName: info.registered_name,
        verified: true,
        details: rows,
      });
      if (!saved.ok) {
        return NextResponse.json({
          success: true,
          data: { riderId, manual: true, mismatch: true, panName: info.registered_name, error: saved.error },
        });
      }
      return NextResponse.json({
        success: true,
        data: { riderId, verified: true, name: info.registered_name, details: rows },
      });
    }

    if (step === "dl" || step === "rc") {
      const owned = await getRiderByIdScoped(riderId, scopeId);
      if (!owned) return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
      const number = String(body?.number ?? "").trim().toUpperCase();
      const path = step === "dl" ? "/v1/verification/submit/driving-licence" : "/v1/verification/submit/vehicle-rc";
      const payload =
        step === "dl"
          ? { subject_type: "rider", subject_id: riderId, dl_number: number, dob: String(body?.dob ?? owned.dob ?? "").slice(0, 10) }
          : { subject_type: "rider", subject_id: riderId, vehicle_number: number };
      const started = await backendFetch(path, { method: "POST", body: JSON.stringify(payload) });
      const outcome = (started.body ?? {}) as {
        kind?: string;
        status?: string;
        error?: string;
        detail?: string | null;
        verified_data?: Record<string, unknown>;
      };
      if (started.status < 200 || started.status >= 300 || outcome.kind === "manual" || outcome.status !== "verified") {
        return NextResponse.json({
          success: true,
          data: { riderId, manual: true, error: outcome.detail || outcome.error || "Could not verify electronically. Upload the photo." },
        });
      }
      const verifiedData =
        outcome.verified_data && typeof outcome.verified_data === "object" && Object.keys(outcome.verified_data).length > 0
          ? outcome.verified_data
          : await loadLatestVehicleVerifiedData(riderId, step);
      const saved = await saveRiderIdentityDocForAreaManager({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        docType: step,
        docNumber: number,
        verified: true,
        verifiedData,
      });
      if (!saved.ok) return NextResponse.json({ success: true, data: { riderId, manual: true, error: saved.error } });
      return NextResponse.json({
        success: true,
        data: { riderId, verified: true, details: vehicleDocDisplayRows(step, verifiedData) },
      });
    }

    if (step === "vehicle") {
      const category = typeof body?.vehicleCategoryCode === "string" ? body.vehicleCategoryCode : "";
      const saved = await saveRegisteredRiderVehicle({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        vehicleCategoryCode: category,
        vehicleChoice: typeof body?.vehicleChoice === "string" ? body.vehicleChoice : null,
        vehicleModelLabel: typeof body?.vehicleModelLabel === "string" ? body.vehicleModelLabel : undefined,
        onboardingFlow: typeof body?.onboardingFlow === "string" ? body.onboardingFlow : null,
        vehicleDocsStarted: body?.vehicleDocsStarted === true,
        skippedOnboardingDocs: Array.isArray(body?.skippedOnboardingDocs)
          ? body.skippedOnboardingDocs.map((code: unknown) => String(code ?? ""))
          : undefined,
        skippedByAreaManager: typeof body?.skippedByAreaManager === "string" ? body.skippedByAreaManager : null,
        clearVehicleChoice: body?.clearVehicleChoice === true,
      });
      if (!saved.ok) return NextResponse.json({ success: false, error: saved.error }, { status: 400 });
      if (typeof body?.skippedByAreaManager === "string" && body.skippedByAreaManager.trim()) {
        await logAreaManagerActivity({
          actorId: resolved.systemUserId,
          action: "RIDER_ONBOARDING_DOC_SKIPPED_BY_AREA_MANAGER",
          entityType: "rider",
          entityId: riderId,
        });
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }

    if (step === "selfie-remove") {
      const riderId = Number(body?.riderId);
      if (!Number.isInteger(riderId) || riderId <= 0) {
        return NextResponse.json({ success: false, error: "Invalid rider id" }, { status: 400 });
      }
      const removed = await removeRegisteredRiderSelfie(riderId, scopeId);
      if (!removed.ok) {
        return NextResponse.json({ success: false, error: removed.error }, { status: 404 });
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }

    if (step === "bank-verify" || step === "bank") {
      const owned = await getRiderByIdScoped(riderId, scopeId);
      if (!owned) return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
      if (body?.skipped === true) {
        const skipped = await saveRiderBankSkipForAreaManager({
          riderId,
          areaManagerId: scopeId,
          createdBy: resolved.systemUserId,
        });
        if (!skipped.ok) return NextResponse.json({ success: false, error: skipped.error }, { status: 400 });
        await logAreaManagerActivity({
          actorId: resolved.systemUserId,
          action: "RIDER_ONBOARDING_DOC_SKIPPED_BY_AREA_MANAGER",
          entityType: "rider",
          entityId: riderId,
        });
        return NextResponse.json({ success: true, data: { riderId, skipped: true } });
      }
      const accountNumber = String(body?.accountNumber ?? "").replace(/\D/g, "");
      const ifsc = String(body?.ifsc ?? "").trim().toUpperCase();
      const holder = String(body?.accountHolderName ?? owned.name ?? "").trim();
      if (step === "bank-verify") {
        const started = await backendFetch("/v1/verification/submit/bank", {
          method: "POST",
          body: JSON.stringify({
            subject_type: "rider",
            subject_id: riderId,
            bank_account: accountNumber,
            ifsc,
            name: holder,
          }),
        });
        const outcome = (started.body ?? {}) as {
          kind?: string;
          status?: string;
          error?: string;
          detail?: string | null;
          verified_data?: Record<string, unknown>;
        };
        if (started.status < 200 || started.status >= 300 || outcome.kind === "manual" || outcome.status !== "verified") {
          return NextResponse.json({
            success: true,
            data: {
              riderId,
              manual: true,
              error: outcome.detail || outcome.error || "Could not verify the bank account. Add the bank name to continue.",
            },
          });
        }
        const verifiedData = outcome.verified_data && typeof outcome.verified_data === "object" ? outcome.verified_data : {};
        const nameAtBank = String(verifiedData.name_at_bank ?? "").trim();
        const mismatch = Boolean(nameAtBank && owned.name && nameAtBank.toLowerCase() !== owned.name.trim().toLowerCase());
        return NextResponse.json({
          success: true,
          data: {
            riderId,
            verified: true,
            mismatch,
            bankName: typeof verifiedData.bank_name === "string" ? verifiedData.bank_name : "",
            branch: typeof verifiedData.branch_name === "string" ? verifiedData.branch_name : "",
            details: bankVerifyRows({ ...verifiedData, ifsc }, accountNumber),
            error: mismatch ? "Account holder name at bank does not match the Aadhaar name." : undefined,
          },
        });
      }
      const saved = await saveRiderBankForAreaManager({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        accountNumber,
        ifsc,
        accountHolderName: holder,
        bankName: typeof body?.bankName === "string" ? body.bankName : "Bank",
        branch: typeof body?.branch === "string" ? body.branch : null,
        providerVerified: body?.providerVerified === true,
      });
      if (!saved.ok) return NextResponse.json({ success: false, error: saved.error }, { status: 400 });
      return NextResponse.json({ success: true, data: { riderId, saved: true } });
    }

    if (step === "payment-checkout" || step === "payment-qr" || step === "payment-qr-status" || step === "payment-verify" || step === "payment-order-status") {
      const action =
        step === "payment-checkout"
          ? "checkout"
          : step === "payment-qr"
            ? "qr"
            : step === "payment-qr-status"
              ? "qr-status"
              : step === "payment-order-status"
                ? "order-status"
              : "verify";
      const started = await backendFetch("/v1/payment/onboarding/area-manager", {
        method: "POST",
        body: {
          action,
          riderId,
          qrId: typeof body?.qrId === "string" ? body.qrId : undefined,
          razorpayOrderId: typeof body?.razorpayOrderId === "string" ? body.razorpayOrderId : undefined,
          razorpayPaymentId: typeof body?.razorpayPaymentId === "string" ? body.razorpayPaymentId : undefined,
          razorpaySignature: typeof body?.razorpaySignature === "string" ? body.razorpaySignature : undefined,
        },
      });
      const payload = (started.body ?? {}) as { ok?: boolean; message?: string; error?: string };
      if (started.status < 200 || started.status >= 300 || payload.ok === false) {
        return NextResponse.json(
          { success: false, error: payload.message || payload.error || "Could not start the payment" },
          { status: started.status >= 400 ? started.status : 400 },
        );
      }
      return NextResponse.json({ success: true, data: payload });
    }

    if (step === "profile") {
      const result = await saveRiderProfileForAreaManager({
        riderId,
        areaManagerId: scopeId,
        createdBy: resolved.systemUserId,
        name: typeof body?.name === "string" ? body.name : "",
        city: typeof body?.city === "string" ? body.city : null,
        language: typeof body?.language === "string" ? body.language : "en",
      });
      if (!result.ok) {
        return NextResponse.json({ success: false, error: result.error }, { status: 400 });
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }

    if (step === "manager") {
      if (resolved.isSuperAdmin) {
        const areaManagerId = Number(body?.areaManagerId);
        if (!Number.isInteger(areaManagerId) || areaManagerId <= 0) {
          return NextResponse.json(
            { success: false, error: "Choose the area manager for this rider" },
            { status: 400 }
          );
        }
        const result = await assignRegisteredRiderManager({
          riderId,
          areaManagerId,
          createdBy: resolved.systemUserId,
        });
        if (!result.ok) {
          return NextResponse.json({ success: false, error: result.error }, { status: 400 });
        }
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }

    return NextResponse.json({ success: false, error: "Unknown registration step" }, { status: 400 });
  } catch (error) {
    console.error("[POST /api/area-manager/riders/register]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}

async function saveUploadedRiderDocument(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const authResult = await requireAreaManagerApiAuth(async () => {
      const { data } = await supabase.auth.getUser();
      return data?.user ?? null;
    });
    if (authResult.error) return authResult.error;
    const denied = requireRiderManager(authResult.resolved);
    if (denied) return denied;
    const form = await request.formData();
    const kind = String(form.get("kind") ?? "aadhaar");
      if (kind === "pan" || kind === "selfie" || kind === "dl" || kind === "rc" || kind === "rental_proof" || kind === "ev_proof" || kind === "ev_ownership_proof" || kind === "insurance" || kind === "other") {
      const riderId = Number(form.get("riderId"));
      const scopeId = authResult.resolved.isSuperAdmin ? null : authResult.resolved.areaManager.id;
      const owned = await getRiderByIdScoped(riderId, scopeId);
      if (!owned) return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
      const file = form.get("file");
      if (!(file instanceof File) || file.size === 0) {
        return NextResponse.json({ success: false, error: "Add the document photo" }, { status: 400 });
      }
      if (kind === "pan") {
        const pan = String(form.get("pan") ?? "");
        const saved = await saveRiderPanForAreaManager({
          riderId,
          areaManagerId: scopeId,
          createdBy: authResult.resolved.systemUserId,
          panNumber: pan,
          holderName: typeof form.get("name") === "string" ? String(form.get("name")) : owned.name,
          verified: false,
        });
        if (!saved.ok) return NextResponse.json({ success: false, error: saved.error }, { status: 400 });
        await createOrUpdateRiderDocumentFromAdmin({
          riderId,
          displayDocType: "pan",
          file,
          docNumber: pan,
        });
      } else if (kind === "dl" || kind === "rc") {
        const number = String(form.get("number") ?? "");
        const saved = await saveRiderIdentityDocForAreaManager({
          riderId,
          areaManagerId: scopeId,
          createdBy: authResult.resolved.systemUserId,
          docType: kind,
          docNumber: number,
          verified: false,
        });
        if (!saved.ok) return NextResponse.json({ success: false, error: saved.error }, { status: 400 });
        await createOrUpdateRiderDocumentFromAdmin({
          riderId,
          displayDocType: kind,
          file,
          docNumber: number,
        });
      } else if (kind === "selfie") {
        await createOrUpdateRiderDocumentFromAdmin({
          riderId,
          displayDocType: "selfie",
          file,
        });
      } else {
        const number = String(form.get("number") ?? "").trim();
        await createOrUpdateRiderDocumentFromAdmin({
          riderId,
          displayDocType: kind,
          file,
          docNumber: number || undefined,
        });
      }
      return NextResponse.json({ success: true, data: { riderId } });
    }
    return saveManualAadhaar(request, form, authResult.resolved);
  } catch (error) {
    console.error("[POST /api/area-manager/riders/register] upload", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}

async function saveManualAadhaar(
  _request: NextRequest,
  existingForm?: FormData,
  existingResolved?: ResolvedAreaManager
) {
  try {
    let resolved = existingResolved;
    const form = existingForm;
    if (!resolved || !form) {
      return NextResponse.json({ success: false, error: "Add front and back Aadhaar photos" }, { status: 400 });
    }
    const riderId = Number(form.get("riderId"));
    const scopeId = resolved.isSuperAdmin ? null : resolved.areaManager.id;
    const owned = await getRiderByIdScoped(riderId, scopeId);
    if (!owned) {
      return NextResponse.json({ success: false, error: "Rider not found" }, { status: 404 });
    }
    const front = form.get("front");
    const back = form.get("back");
    if (!(front instanceof File) || front.size === 0 || !(back instanceof File) || back.size === 0) {
      return NextResponse.json({ success: false, error: "Add front and back Aadhaar photos" }, { status: 400 });
    }
    const aadhaarNumber = String(form.get("aadhaarNumber") ?? "");
    const name = String(form.get("name") ?? "");
    const dob = String(form.get("dob") ?? "");
    await createOrUpdateRiderDocumentFromAdmin({
      riderId,
      displayDocType: "aadhaar_front",
      file: front,
      docNumber: aadhaarNumber,
    });
    await createOrUpdateRiderDocumentFromAdmin({
      riderId,
      displayDocType: "aadhaar_back",
      file: back,
      docNumber: aadhaarNumber,
    });
    const saved = await saveRiderAadhaarForAreaManager({
      riderId,
      areaManagerId: scopeId,
      createdBy: resolved.systemUserId,
      aadhaarNumber,
      fullName: name,
      dob,
      verified: false,
    });
    if (!saved.ok) {
      return NextResponse.json({ success: false, error: saved.error }, { status: 400 });
    }
    return NextResponse.json({ success: true, data: { riderId } });
  } catch (error) {
    console.error("[POST /api/area-manager/riders/register aadhaar-manual]", error);
    const { body, status } = apiErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
