"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bike, Camera, Car, Plus, RefreshCw, Snowflake, Trash2, Truck, Upload, X, Zap } from "lucide-react";
import { navigateDigilockerPopup, openDigilockerLoadingPopup } from "@/components/onboarding/DigilockerConsentSheet";

type ManagerOption = {
  id: number;
  fullName: string | null;
  city: string | null;
  managerType: string;
  systemUserId: string | null;
  primaryRole: string | null;
};

type WorkLocationNode = {
  id: string;
  name: string;
  hiringAllowed: boolean;
  regionId?: string | null;
  regionName?: string | null;
};

function hiringStatusLabel(allowed: boolean) {
  return allowed ? "Hiring" : "Not hiring";
}

const AADHAAR_TAKEN = "Aadhar Already Registered , Please try with Diff one .";
const PAN_TAKEN = "PAN Already Registered , Please try with Diff one .";
const UNDER_AGE = "Delivery partners must be 18 years or older. Please check the date of birth.";
const RC_NAME_MISMATCH = "Verified successfully, but the authorized name doesn’t match. Please upload a clear image of your RC.";
const DL_NAME_MISMATCH = "Verified successfully, but the authorized name doesn’t match. Please upload a clear image of your driving licence.";

function normalizePersonName(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ");
}

function maskedPersonNameFits(masked: string, full: string) {
  if (!masked.includes("*")) return false;
  const left = masked.trim().toUpperCase().replace(/\s+/g, " ").split(" ");
  const right = full.trim().toUpperCase().replace(/\s+/g, " ").split(" ");
  if (left.length !== right.length) return false;
  return left.every((part, index) => {
    const target = right[index] ?? "";
    if (part.length !== target.length) return false;
    for (let i = 0; i < part.length; i += 1) {
      if (part[i] !== "*" && part[i] !== target[i]) return false;
    }
    return true;
  });
}

function rcOwnerMatchesAadhaar(owner: string, aadhaarName: string) {
  const rawOwner = owner.trim();
  const rawAadhaar = aadhaarName.trim();
  if (!rawOwner || !rawAadhaar) return true;
  const ownerLetters = rawOwner.toLowerCase().replace(/[^a-z]/g, "");
  const aadhaarLetters = rawAadhaar.toLowerCase().replace(/[^a-z]/g, "");
  if (ownerLetters.length >= 3 && ownerLetters === aadhaarLetters) return true;
  if (maskedPersonNameFits(rawOwner, rawAadhaar) || maskedPersonNameFits(rawAadhaar, rawOwner)) return true;
  const left = normalizePersonName(rawOwner);
  const right = normalizePersonName(rawAadhaar);
  if (!left || !right) return true;
  if (left === right) return true;
  if (left.includes(right) || right.includes(left)) return true;
  const leftTokens = new Set(left.split(" ").filter((part) => part.length > 1));
  const rightTokens = new Set(right.split(" ").filter((part) => part.length > 1));
  if (leftTokens.size === 0 || rightTokens.size === 0) return false;
  let overlap = 0;
  for (const part of leftTokens) {
    if (rightTokens.has(part)) overlap += 1;
  }
  return overlap / Math.max(leftTokens.size, rightTokens.size) >= 0.7;
}

function riderAgeYears(value: string): number | null {
  const raw = value.trim();
  const iso =
    raw.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ??
    (() => {
      const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
      return dmy ? `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}` : null;
    })();
  if (!iso) return null;
  const born = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(born.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - born.getFullYear();
  const monthDiff = today.getMonth() - born.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < born.getDate())) age -= 1;
  return age;
}

function AadhaarStep({
  aadhaar,
  aadhaarName,
  aadhaarDobInput,
  aadhaarVerified,
  aadhaarDetails,
  aadhaarWaiting,
  aadhaarPhase,
  aadhaarOptions,
  saving,
  onAadhaarChange,
  onNameChange,
  onDobChange,
  onFrontChange,
  onBackChange,
  onVerify,
  aadhaarTaken,
  underAge,
}: {
  aadhaar: string;
  aadhaarName: string;
  aadhaarDobInput: string;
  aadhaarVerified: boolean;
  aadhaarDetails: Array<{ label: string; value: string }>;
  aadhaarWaiting: boolean;
  aadhaarPhase: "idle" | "failed" | "manual" | "verified";
  aadhaarOptions: {
    digilocker: boolean;
    aadhaarMasking: boolean;
    manualUpload: boolean;
    mode: "manual" | "auto" | "hybrid" | "disabled";
  } | null;
  saving: boolean;
  onAadhaarChange: (value: string) => void;
  onNameChange: (value: string) => void;
  onDobChange: (value: string) => void;
  onFrontChange: (file: File | null) => void;
  onBackChange: (file: File | null) => void;
  onVerify: () => void;
  aadhaarTaken: boolean;
  underAge: boolean;
}) {
  const mode = aadhaarOptions?.mode ?? "hybrid";
  const allowElectronic = aadhaarOptions == null ? true : aadhaarOptions.digilocker || aadhaarOptions.aadhaarMasking;
  const allowManual = aadhaarOptions == null ? true : aadhaarOptions.manualUpload;
  const verifiedNow = aadhaarVerified && (aadhaar.replace(/\D/g, "").length === 12 || aadhaarDetails.length > 0);
  const showDigilocker = allowElectronic && mode !== "manual" && mode !== "disabled" && !verifiedNow;
  const showManual =
    allowManual &&
    (mode === "manual" ||
      !allowElectronic ||
      aadhaarPhase === "failed" ||
      aadhaarPhase === "manual");
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-6 text-gray-600">
        {verifiedNow
          ? "This Aadhaar was verified with DigiLocker."
          : showDigilocker && showManual
            ? "DigiLocker is unavailable. Upload the Aadhaar, same as the rider app."
            : showDigilocker
              ? "Verify with DigiLocker, the same option active for this location."
              : showManual
                ? "Upload the Aadhaar. Electronic verification is off for this location."
                : "Aadhaar verification is turned off for this location."}
      </p>
      <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
        Aadhaar Number
        <input
          inputMode="numeric"
          autoComplete="off"
          placeholder="Enter 12-digit Aadhaar"
          value={aadhaar}
          readOnly={verifiedNow}
          onChange={(event) => onAadhaarChange(event.target.value)}
          className={`w-full rounded-xl border bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:ring-2 ${aadhaarTaken ? "border-red-400 focus:border-red-500 focus:ring-red-500/25" : "border-gray-300 focus:border-purple-500 focus:ring-purple-500/25"}`}
        />
      </label>
      {aadhaarTaken ? <p className="text-sm font-medium text-red-700">{AADHAAR_TAKEN}</p> : null}
      {underAge ? (
        <div className="rounded-lg bg-red-50 px-3 py-3">
          <p className="text-sm font-semibold text-red-800">Not eligible — minimum age is 18</p>
          <p className="mt-1 text-sm leading-5 text-red-700">{UNDER_AGE}</p>
        </div>
      ) : null}
      {showDigilocker ? (
        <button
          type="button"
          disabled={saving || aadhaarTaken || underAge || aadhaar.replace(/\D/g, "").length !== 12}
          onClick={onVerify}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#22a745] px-4 py-3 text-sm font-semibold text-white hover:bg-[#1b8a38] disabled:opacity-60"
        >
          <Zap className="h-4 w-4" />
          {aadhaarWaiting ? "Waiting for DigiLocker…" : "Verify with DigiLocker"}
        </button>
      ) : null}
      {verifiedNow ? (
        <div className="rounded-lg bg-emerald-50 px-3 py-3">
          <p className="text-sm font-medium text-emerald-800">Aadhaar verified</p>
          {aadhaarDetails.length > 0 ? (
            <dl className="mt-3 flex flex-col gap-2">
              {aadhaarDetails.map((row) => (
                <div key={row.label}>
                  <dt className="text-xs font-semibold uppercase tracking-wide text-emerald-700">{row.label}</dt>
                  <dd className="text-sm text-gray-900">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}
      {showManual ? (
        <div className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3">
          <p className="text-sm font-semibold text-gray-800">Upload Aadhaar</p>
          <label className="flex flex-col gap-1 text-sm font-semibold text-gray-800">
            Full name as on Aadhaar
            <input
              value={aadhaarName}
              onChange={(event) => onNameChange(event.target.value)}
              className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold text-gray-800">
            Date of birth
            <input
              type="date"
              value={aadhaarDobInput}
              onChange={(event) => onDobChange(event.target.value)}
              className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold text-gray-800">
            Front photo
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => onFrontChange(event.target.files?.[0] ?? null)} />
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold text-gray-800">
            Back photo
            <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => onBackChange(event.target.files?.[0] ?? null)} />
          </label>
        </div>
      ) : null}
    </div>
  );
}

function HiringBadge({ allowed }: { allowed: boolean }) {
  return (
    <span
      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide ${
        allowed ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-600"
      }`}
    >
      {allowed ? "HIRING" : "NOT HIRING"}
    </span>
  );
}

function regionLabel(name: string | null | undefined) {
  const value = (name ?? "").trim();
  if (!value) return null;
  if (/^(na|n\/a|n\.a\.?|none|null|nil|-|—|–|not\s*available|not\s*applicable|divreportingcircle)$/i.test(value)) {
    return null;
  }
  return value;
}

const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "hi", label: "हिंदी" },
  { code: "mr", label: "मराठी" },
  { code: "ta", label: "தமிழ்" },
  { code: "te", label: "తెలుగు" },
  { code: "kn", label: "ಕನ್ನಡ" },
  { code: "gu", label: "ગુજરાતી" },
  { code: "bn", label: "বাংলা" },
  { code: "ml", label: "മലയാളം" },
  { code: "pa", label: "ਪੰਜਾਬੀ" },
];

function managerOptionLabel(manager: ManagerOption) {
  const code = manager.systemUserId?.trim() || `AM ${manager.id}`;
  const name = manager.fullName?.trim() || "Unnamed";
  const role =
    (manager.primaryRole ?? "").toUpperCase() === "SUPER_ADMIN"
      ? "Super Admin"
      : manager.managerType === "RIDER"
        ? "Rider"
        : "Merchant";
  return [code, name, role, manager.city?.trim()].filter(Boolean).join(" · ");
}

function rupeesFromPaise(paise: number) {
  const value = paise / 100;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

const PAYMENT_SERVICE_ORDER = ["food", "parcel", "person_ride"] as const;
const PAYMENT_SERVICE_LABEL: Record<string, string> = {
  food: "Food",
  parcel: "Parcel",
  person_ride: "Person Ride",
};

function paymentServiceDetail(blocked: { service: string; missingDocuments: string[]; reasons: string[] }): string {
  const label = PAYMENT_SERVICE_LABEL[blocked.service] ?? blocked.service;
  const reasons = blocked.reasons.map((item) => item.trim()).filter(Boolean);
  const docReason = reasons.find((item) => /driving\s*licen[cs]e|\bDL\b|registration certificate|\bRC\b|document|verif/i.test(item));
  if (docReason) return docReason;
  if (blocked.missingDocuments.length > 0) {
    const docs = blocked.missingDocuments
      .map((code) => (code === "DRIVING_LICENSE" ? "Driving Licence" : code === "REGISTRATION_CERTIFICATE" ? "Registration Certificate" : code.replaceAll("_", " ")))
      .join(" + ");
    return `${label} needs ${docs} to unlock.`;
  }
  return reasons[0] || `${label} is unavailable until documents are verified.`;
}

function paymentServiceRows(services: {
  eligibleServices: string[];
  blockedServices: Array<{ service: string; missingDocuments: string[]; reasons: string[] }>;
} | null) {
  if (!services) return [];
  const blocked = new Map(services.blockedServices.map((item) => [item.service, item]));
  const names: string[] = PAYMENT_SERVICE_ORDER.filter((code) => services.eligibleServices.includes(code) || blocked.has(code));
  for (const code of [...services.eligibleServices, ...services.blockedServices.map((item) => item.service)]) {
    if (code && !names.includes(code)) names.push(code);
  }
  return names.map((code) => {
    const lock = blocked.get(code);
    return {
      code,
      label: PAYMENT_SERVICE_LABEL[code] ?? code,
      blocked: Boolean(lock),
      detail: lock ? paymentServiceDetail(lock) : "Available after you pay this fee",
    };
  });
}

function PaymentStep({
  fee,
  paid,
  services,
}: {
  fee: {
    feeLabel: string;
    subtitle: string;
    infoMessage: string;
    footerNote: string;
    gstPercent: string;
    subtotalPaise: number;
    gstAmountPaise: number;
    totalPaise: number;
    standardPaise: number;
    discountedOnboardingFee: string;
  } | null;
  paid: boolean;
  services: {
    eligibleServices: string[];
    blockedServices: Array<{ service: string; missingDocuments: string[]; reasons: string[] }>;
  } | null;
}) {
  const total = rupeesFromPaise(fee?.totalPaise ?? 0);
  const subtotal = rupeesFromPaise(fee?.subtotalPaise ?? 0);
  const gst = rupeesFromPaise(fee?.gstAmountPaise ?? 0);
  const standard = rupeesFromPaise(fee?.standardPaise ?? 0);
  const gstPercent = Number(fee?.gstPercent ?? 0);
  const showStrike = standard !== String(fee?.discountedOnboardingFee ?? "");
  const serviceRows = paymentServiceRows(services);
  const footnotes = Array.from(new Set(serviceRows.filter((row) => row.blocked).map((row) => row.detail)));
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-6 text-gray-600">
        {fee?.subtitle || "Complete your onboarding by paying the registration fee"}
      </p>
      <div className="rounded-xl border border-emerald-100 bg-gradient-to-br from-emerald-50 to-white px-4 py-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">This fee is required for</p>
        <p className="mt-1 text-base font-semibold text-gray-900">Unlocking your rider services</p>
        <p className="mt-2 text-sm leading-6 text-gray-600">
          Paying completes registration. Eligible services go live after payment; locked ones need extra docs from Profile later.
        </p>
        <div className="mt-3 flex flex-col gap-2">
          {serviceRows.length === 0 ? (
            <p className="text-sm text-gray-500">Checking which services this fee unlocks…</p>
          ) : (
            serviceRows.map((row) => (
              <div
                key={row.code}
                className={`flex items-start justify-between gap-3 rounded-xl border px-3 py-3 ${row.blocked ? "border-red-100 bg-red-50" : "border-emerald-100 bg-emerald-50"}`}
              >
                <div>
                  <p className="text-sm font-semibold text-gray-900">{row.label}</p>
                  <p className="mt-1 text-sm leading-5 text-gray-600">{row.detail}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${row.blocked ? "bg-red-100 text-red-700" : "bg-emerald-700 text-white"}`}>
                  {row.blocked ? "Later" : "After pay"}
                </span>
              </div>
            ))
          )}
        </div>
        {footnotes.length > 0 ? (
          <p className="mt-3 text-sm leading-6 text-gray-600">{footnotes.join(" ")} Add missing docs later from Profile to unlock.</p>
        ) : null}
      </div>
      <div className="rounded-xl border border-emerald-100 bg-gradient-to-b from-emerald-50 to-white px-4 py-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Amount due</p>
        <p className="mt-1 text-3xl font-bold text-gray-900">₹{total}</p>
        <p className="mt-1 text-sm text-gray-600">
          {fee?.feeLabel || "One-time onboarding fee"}
          {showStrike ? <span className="ml-2 text-gray-400 line-through">₹{standard}</span> : null}
        </p>
        <div className="mt-4 flex flex-col gap-2 border-t border-emerald-100 pt-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-gray-600">Onboarding fee</span>
            <span className="font-medium text-gray-900">₹{subtotal}</span>
          </div>
          {gstPercent > 0 ? (
            <div className="flex items-center justify-between">
              <span className="text-gray-600">GST ({gstPercent}%)</span>
              <span className="font-medium text-gray-900">₹{gst}</span>
            </div>
          ) : null}
          <div className="flex items-center justify-between border-t border-emerald-100 pt-2">
            <span className="font-semibold text-gray-900">Total payable</span>
            <span className="font-semibold text-emerald-700">₹{total}</span>
          </div>
        </div>
        <p className="mt-3 text-sm leading-6 text-gray-600">
          {fee?.infoMessage || "Covers document verification and account setup"}
        </p>
      </div>
      {paid ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-3 text-sm font-medium text-emerald-800">Onboarding fee paid. Continue to the next step.</p>
      ) : (
        <p className="text-sm leading-6 text-gray-600">
          {fee?.footerNote || "Non-refundable once verification begins."}
        </p>
      )}
    </div>
  );
}

function VehicleDocFields({
  kind,
  value,
  verified,
  manual,
  taken,
  mode,
  saving,
  details,
  skipped,
  nameMismatch,
  fileName,
  onChange,
  onVerify,
  onFile,
}: {
  kind: "dl" | "rc";
  value: string;
  verified: boolean;
  manual: boolean;
  taken: boolean;
  mode: "manual" | "auto" | "hybrid" | "disabled";
  saving: boolean;
  details: Array<{ label: string; value: string }>;
  skipped?: boolean;
  nameMismatch?: boolean;
  fileName?: string | null;
  onChange: (value: string) => void;
  onVerify: () => void;
  onFile: (file: File | null) => void;
}) {
  const electronic = mode === "auto" || mode === "hybrid";
  const fillingSkipped = Boolean(skipped) && value.trim().length > 0;
  const showPhoto = !skipped && ((!verified || manual) && (mode === "manual" || mode === "disabled" || manual));
  const title = kind === "dl" ? "Driving licence number" : "Vehicle number";
  const note =
    verified && details.length > 0
      ? kind === "rc"
        ? "Your RC has been verified successfully. Please verify that the vehicle details shown below are correct before continuing."
        : "Your driving licence has been verified successfully."
      : verified
        ? "Verified. Continue to the next step."
        : mode === "manual" || mode === "disabled"
          ? "Upload the photo, same as the rider app."
          : manual
            ? "Could not verify electronically. Upload the photo, or verify again."
            : skipped && !fillingSkipped
              ? "Driving licence skipped by area manager. Continue to the next step, or enter the number if you want to verify it."
              : kind === "dl"
                ? "Enter and verify the driving licence. It uses the same option active for this location."
                : "Enter and verify the registration certificate.";
  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
        {title}
        <input
          value={value}
          readOnly={verified}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          name={kind === "dl" ? "area-manager-dl-number" : "area-manager-vehicle-number"}
          placeholder={kind === "dl" ? "Enter DL number" : "Enter vehicle number"}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          className={`w-full rounded-xl border bg-white px-3.5 py-3 text-sm font-normal uppercase text-gray-900 outline-none focus:ring-2 ${taken ? "border-red-400" : "border-gray-300 focus:border-purple-500"}`}
        />
      </label>
      {taken ? (
        <p className="text-sm font-medium text-red-700">
          {kind === "dl" ? "Driving licence already registered" : "Registration certificate already registered"}
        </p>
      ) : null}
      {electronic && !verified && (!skipped || fillingSkipped) ? (
        <button
          type="button"
          disabled={saving || taken}
          onClick={onVerify}
          className="inline-flex items-center justify-center rounded-xl bg-[#22a745] px-4 py-3 text-sm font-semibold text-white hover:bg-[#1b8a38] disabled:opacity-60"
        >
          {manual ? "Verify again" : "Verify instantly"}
        </button>
      ) : null}
      {verified && details.length > 0 ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3">
          <p className="text-sm font-semibold text-emerald-800">{kind === "rc" ? "Vehicle RC is Valid" : "Driving License is Valid"}</p>
          <dl className="mt-3 flex flex-col gap-2">
            {details.map((row) => (
              <div key={row.label} className="flex items-start justify-between gap-3">
                <dt className="text-xs font-semibold text-emerald-700">{row.label}</dt>
                <dd className="max-w-[62%] text-right text-sm text-gray-900">{row.value}</dd>
              </div>
            ))}
          </dl>
          {nameMismatch ? (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
              <p className="text-sm font-semibold text-amber-800">
                {kind === "rc" ? "RC owner name does not match Aadhaar" : "Driving licence name does not match Aadhaar"}
              </p>
              <p className="mt-1 text-sm leading-5 text-amber-800">{kind === "rc" ? RC_NAME_MISMATCH : DL_NAME_MISMATCH}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      {showPhoto ? (
        <label className="flex cursor-pointer flex-col gap-2 text-sm font-semibold text-gray-800">
          {kind === "rc" ? "Upload RC Image" : "Upload DL Image"}
          <span className="inline-flex items-center justify-center rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm font-semibold text-emerald-800">
            {fileName || (kind === "rc" ? "Upload RC Image" : "Upload DL Image")}
          </span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={(event) => onFile(event.target.files?.[0] ?? null)}
          />
        </label>
      ) : null}
      <p className={`text-sm leading-6 ${skipped && !fillingSkipped ? "font-medium text-red-600" : "text-gray-600"}`}>
        {nameMismatch ? (kind === "rc" ? RC_NAME_MISMATCH : DL_NAME_MISMATCH) : note}
      </p>
    </div>
  );
}

type CatalogCategory = { code: string; label: string; hint: string; wheelCount: number };
type CatalogType = {
  code: string;
  categoryCode: string | null;
  label: string;
  hint: string | null;
  onboardingFlow: "dl_rc" | "rental_ev" | "payment";
  documentRequirements: { required_docs?: string[]; optional_docs?: string[] };
  modelNames: string[];
  sortOrder: number;
};
type CatalogDoc = {
  code: string;
  label: string;
  captureGroup: string;
  requiresTextField: boolean;
  textFieldLabel: string | null;
  textFieldPlaceholder: string | null;
  minTextLength: number;
};
type VehicleDocStep = CatalogDoc & { optional: boolean };

function vehicleDocsFor(type: CatalogType | undefined, documents: CatalogDoc[]): VehicleDocStep[] {
  if (!type) return [];
  const required = (type.documentRequirements?.required_docs ?? []).map((code) => String(code || "").trim()).filter(Boolean);
  const optional = (type.documentRequirements?.optional_docs ?? []).map((code) => String(code || "").trim()).filter(Boolean);
  const byCode = new Map(documents.map((doc) => [doc.code, doc]));
  const seen = new Set<string>();
  const out: VehicleDocStep[] = [];
  const push = (code: string, optionalDoc: boolean) => {
    if (!code || seen.has(code)) return;
    seen.add(code);
    const def = byCode.get(code);
    out.push({
      code,
      label: def?.label ?? code.replace(/_/g, " "),
      captureGroup: def?.captureGroup ?? "dl_rc",
      requiresTextField: def?.requiresTextField ?? false,
      textFieldLabel: def?.textFieldLabel ?? null,
      textFieldPlaceholder: def?.textFieldPlaceholder ?? null,
      minTextLength: def?.minTextLength ?? 4,
      optional: optionalDoc,
    });
  };
  for (const code of required) push(code, false);
  for (const code of optional) {
    if (!required.includes(code)) push(code, true);
  }
  return out;
}

function vehicleDocsHint(type: CatalogType, documents: CatalogDoc[]) {
  const docs = vehicleDocsFor(type, documents);
  if (!docs.length) return type.hint?.trim() || "No documents required";
  const short: Record<string, string> = { dl: "DL", dl_front: "DL", rc: "RC", rental_proof: "Rental proof", ev_proof: "EV proof" };
  const labels = docs.map((doc) => short[doc.code] || doc.label);
  const joined = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} & ${labels[labels.length - 1]}`;
  return `Required: ${joined}`;
}

function VehicleChoiceCard({
  selected,
  title,
  hint,
  icon,
  onSelect,
}: {
  selected: boolean;
  title: string;
  hint: string;
  icon: "bike" | "truck" | "car" | "ac" | "ev";
  onSelect: () => void;
}) {
  const Icon = icon === "truck" ? Truck : icon === "car" ? Car : icon === "ac" ? Snowflake : icon === "ev" ? Zap : Bike;
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3.5 text-left ${
        selected ? "border-purple-500 bg-purple-50" : "border-gray-200 bg-white hover:bg-gray-50"
      }`}
    >
      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${selected ? "bg-white text-purple-700" : "bg-gray-50 text-gray-500"}`}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-gray-900">{title}</span>
        {hint ? <span className="mt-0.5 block text-xs leading-5 text-gray-500">{hint}</span> : null}
      </span>
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${selected ? "border-purple-600" : "border-gray-300"}`}>
        {selected ? <span className="h-2.5 w-2.5 rounded-full bg-purple-600" /> : null}
      </span>
    </button>
  );
}

function categoryIcon(category: CatalogCategory): "bike" | "truck" | "car" | "ac" {
  const label = category.label.toLowerCase();
  if (label.includes("ac") && !label.includes("non")) return "ac";
  if (category.wheelCount >= 4) return "car";
  if (category.wheelCount === 3) return "truck";
  return "bike";
}

function vehicleIcon(type: CatalogType, category?: CatalogCategory): "bike" | "truck" | "car" | "ac" | "ev" {
  const hay = `${type.code} ${type.label}`.toLowerCase();
  if (/\bev\b|electric/.test(hay)) return "ev";
  return category ? categoryIcon(category) : "bike";
}

function SelfieUploadField({
  file,
  saved,
  savedUrl,
  onFile,
  onClear,
  onRemove,
}: {
  file: File | null;
  saved: boolean;
  savedUrl: string | null;
  onFile: (file: File | null) => void;
  onClear: () => void;
  onRemove: () => Promise<void> | void;
}) {
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const hasImage = Boolean(file || saved);

  useEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const pick = (input: HTMLInputElement | null) => {
    if (!input) return;
    input.value = "";
    input.click();
  };

  const shownPreview = preview || (saved && !file ? savedUrl : null);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-4">
      <p className="text-sm font-semibold text-gray-800">Selfie photo</p>
      {saved && !file && !shownPreview ? (
        <p className="text-sm font-medium text-emerald-800">Selfie already saved.</p>
      ) : null}
      {shownPreview ? (
        <div className="relative h-40 w-40">
          <img
            src={shownPreview}
            alt="Selected rider selfie"
            className="h-40 w-40 rounded-xl border border-gray-200 object-cover"
          />
          <button
            type="button"
            aria-label="Remove selfie"
            onClick={() => setConfirmRemove(true)}
            className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      ) : null}
      {file ? <p className="truncate text-sm text-gray-700">{file.name}</p> : null}
      <input
        ref={uploadRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        onChange={(event) => onFile(event.target.files?.[0] ?? null)}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="user"
        className="sr-only"
        onChange={(event) => onFile(event.target.files?.[0] ?? null)}
      />
      {hasImage ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              onClear();
              pick(cameraRef.current);
            }}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-purple-600 px-4 py-3 text-sm font-semibold text-white hover:bg-purple-700"
          >
            <RefreshCw size={16} aria-hidden />
            Retake selfie
          </button>
          <button
            type="button"
            onClick={() => pick(uploadRef.current)}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-purple-200 bg-white px-4 py-3 text-sm font-semibold text-purple-700 hover:bg-purple-50"
          >
            <Upload size={16} aria-hidden />
            Upload selfie
          </button>
          <button
            type="button"
            onClick={() => setConfirmRemove(true)}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-200 bg-white px-4 py-3 text-sm font-semibold text-red-700 hover:bg-red-50"
          >
            <Trash2 size={16} aria-hidden />
            Remove
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => pick(uploadRef.current)}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-purple-600 px-4 py-3 text-sm font-semibold text-white hover:bg-purple-700"
          >
            <Upload size={16} aria-hidden />
            Upload selfie
          </button>
          <button
            type="button"
            onClick={() => pick(cameraRef.current)}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-purple-200 bg-white px-4 py-3 text-sm font-semibold text-purple-700 hover:bg-purple-50"
          >
            <Camera size={16} aria-hidden />
            Take photo
          </button>
        </div>
      )}
      {confirmRemove ? (
        <div className="rounded-xl border border-red-100 bg-white px-3 py-3">
          <p className="text-sm font-semibold text-gray-900">Remove selfie?</p>
          <p className="mt-1 text-sm text-gray-600">The image will be removed and a new selfie is required.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={removing}
              onClick={() => setConfirmRemove(false)}
              className="rounded-xl border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => {
                setRemoving(true);
                void Promise.resolve(onRemove()).finally(() => {
                  setRemoving(false);
                  setConfirmRemove(false);
                });
              }}
              className="rounded-xl bg-red-600 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60"
            >
              {removing ? "Removing…" : "Remove"}
            </button>
          </div>
        </div>
      ) : null}
      <p className="text-xs text-gray-500">JPG, PNG, or WEBP.</p>
    </div>
  );
}

export function RegisterRiderButton({
  hideTrigger = false,
  continueRequest = null,
}: {
  hideTrigger?: boolean;
  continueRequest?: { id: number; mobile: string; name: string | null; token: number } | null;
} = {}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(1);
  const stepRailRef = useRef<HTMLOListElement | null>(null);
  const [pan, setPan] = useState("");
  const [panVerified, setPanVerified] = useState(false);
  const [panDetails, setPanDetails] = useState<Array<{ label: string; value: string }>>([]);
  const [panPhase, setPanPhase] = useState<"pan" | "selfie">("pan");
  const [panManual, setPanManual] = useState(false);
  const [panPhoto, setPanPhoto] = useState<File | null>(null);
  const [selfieFile, setSelfieFile] = useState<File | null>(null);
  const [panOptions, setPanOptions] = useState<{ mode: "manual" | "auto" | "hybrid" | "disabled" } | null>(null);
  const [selfieSaved, setSelfieSaved] = useState(false);
  const [selfieUrl, setSelfieUrl] = useState<string | null>(null);
  const [vehicleScreen, setVehicleScreen] = useState<null | "category" | "vehicle" | "proof">(null);
  const [vehicleCategories, setVehicleCategories] = useState<CatalogCategory[]>([]);
  const [vehicleTypes, setVehicleTypes] = useState<CatalogType[]>([]);
  const [vehicleDocuments, setVehicleDocuments] = useState<CatalogDoc[]>([]);
  const [vehicleCatalogError, setVehicleCatalogError] = useState<string | null>(null);
  const [categoryChoice, setCategoryChoice] = useState("");
  const [vehicleChoice, setVehicleChoice] = useState("");
  const [vehicleModelLabel, setVehicleModelLabel] = useState("");
  const [vehicleDocsStarted, setVehicleDocsStarted] = useState(false);
  const [skippedOnboardingDocs, setSkippedOnboardingDocs] = useState<string[]>([]);
  const [dlCanSkip, setDlCanSkip] = useState(false);
  const [areaManagerSkips, setAreaManagerSkips] = useState<Record<string, { by?: string }>>({});
  const [savedProofs, setSavedProofs] = useState<string[]>([]);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofNumber, setProofNumber] = useState("");
  const [proofCode, setProofCode] = useState("");
  const [savedVehicleCategory, setSavedVehicleCategory] = useState("");
  const [dlNumber, setDlNumber] = useState("");
  const [dlVerified, setDlVerified] = useState(false);
  const [dlSaved, setDlSaved] = useState(false);
  const [dlManual, setDlManual] = useState(false);
  const [dlPhoto, setDlPhoto] = useState<File | null>(null);
  const [dlTaken, setDlTaken] = useState(false);
  const [dlOptions, setDlOptions] = useState<{ mode: "manual" | "auto" | "hybrid" | "disabled" } | null>(null);
  const [rcNumber, setRcNumber] = useState("");
  const [rcVerified, setRcVerified] = useState(false);
  const [rcSaved, setRcSaved] = useState(false);
  const [rcManual, setRcManual] = useState(false);
  const [rcPhoto, setRcPhoto] = useState<File | null>(null);
  const [rcTaken, setRcTaken] = useState(false);
  const [rcOptions, setRcOptions] = useState<{ mode: "manual" | "auto" | "hybrid" | "disabled" } | null>(null);
  const [dlDetails, setDlDetails] = useState<Array<{ label: string; value: string }>>([]);
  const [rcDetails, setRcDetails] = useState<Array<{ label: string; value: string }>>([]);
  const [bankAccount, setBankAccount] = useState("");
  const [bankConfirm, setBankConfirm] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankVerified, setBankVerified] = useState(false);
  const [bankManual, setBankManual] = useState(false);
  const [bankSkipped, setBankSkipped] = useState(false);
  const [bankLinked, setBankLinked] = useState(false);
  const [bankDetails, setBankDetails] = useState<Array<{ label: string; value: string }>>([]);
  const [bankOptions, setBankOptions] = useState<{ mode: "manual" | "auto" | "hybrid" | "disabled" } | null>(null);
  const [paymentCompleted, setPaymentCompleted] = useState(false);
  const [paymentServices, setPaymentServices] = useState<{
    eligibleServices: string[];
    blockedServices: Array<{ service: string; missingDocuments: string[]; reasons: string[] }>;
  } | null>(null);
  const [paymentFee, setPaymentFee] = useState<{
    feeLabel: string;
    subtitle: string;
    infoMessage: string;
    footerNote: string;
    payButtonText: string | null;
    gstPercent: string;
    subtotalPaise: number;
    gstAmountPaise: number;
    totalPaise: number;
    standardPaise: number;
    discountedOnboardingFee: string;
  } | null>(null);
  const [aadhaar, setAadhaar] = useState("");
  const [aadhaarVerified, setAadhaarVerified] = useState(false);
  const [aadhaarDetails, setAadhaarDetails] = useState<Array<{ label: string; value: string }>>([]);
  const [aadhaarDob, setAadhaarDob] = useState<string | null>(null);
  const [aadhaarWaiting, setAadhaarWaiting] = useState(false);
  const [aadhaarPhase, setAadhaarPhase] = useState<"idle" | "failed" | "manual" | "verified">("idle");
  const [aadhaarOptions, setAadhaarOptions] = useState<{
    digilocker: boolean;
    aadhaarMasking: boolean;
    manualUpload: boolean;
    mode: "manual" | "auto" | "hybrid" | "disabled";
  } | null>(null);
  const [aadhaarName, setAadhaarName] = useState("");
  const [aadhaarDobInput, setAadhaarDobInput] = useState("");
  const [aadhaarFront, setAadhaarFront] = useState<File | null>(null);
  const [aadhaarBack, setAadhaarBack] = useState<File | null>(null);
  const [aadhaarTaken, setAadhaarTaken] = useState(false);
  const [panTaken, setPanTaken] = useState(false);
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [city, setCity] = useState("");
  const [states, setStates] = useState<WorkLocationNode[]>([]);
  const [districts, setDistricts] = useState<WorkLocationNode[]>([]);
  const [stateId, setStateId] = useState("");
  const [districtId, setDistrictId] = useState("");
  const [stateQuery, setStateQuery] = useState("");
  const [districtQuery, setDistrictQuery] = useState("");
  const [savedStateName, setSavedStateName] = useState("");
  const [savedDistrictName, setSavedDistrictName] = useState("");
  const [stateMenuOpen, setStateMenuOpen] = useState(false);
  const [districtMenuOpen, setDistrictMenuOpen] = useState(false);
  const [locationLoading, setLocationLoading] = useState(false);
  const [language, setLanguage] = useState("en");
  const [areaManagerId, setAreaManagerId] = useState("");
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [ownCode, setOwnCode] = useState<string | null>(null);
  const [managers, setManagers] = useState<ManagerOption[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<number | null>(null);
  const [finished, setFinished] = useState(false);
  const [duplicateMobile, setDuplicateMobile] = useState(false);
  const [claimRequestId, setClaimRequestId] = useState<string | null>(null);
  const [claimOtp, setClaimOtp] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/area-manager/me", { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled || !body?.success) return;
        setIsSuperAdmin(!!body.data?.isSuperAdmin);
        setOwnCode(body.data?.areaManagerCode ?? null);
        if (!body.data?.isSuperAdmin && body.data?.areaManagerId) {
          setAreaManagerId(String(body.data.areaManagerId));
        }
        if (!body.data?.isSuperAdmin && typeof body.data?.city === "string") {
          setCity((current) => current || body.data.city);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !isSuperAdmin) return;
    let cancelled = false;
    fetch("/api/area-manager/rider-assignments?assignment=assigned", { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled || !body?.success) return;
        setManagers((body.data?.managers ?? []) as ManagerOption[]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, isSuperAdmin]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setVehicleCatalogError(null);
    fetch("/api/area-manager/riders/vehicle-catalog", { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled) return;
        if (!body?.success) {
          setVehicleCatalogError(body?.error || "Could not load vehicle categories");
          return;
        }
        setVehicleCategories((body.data?.categories ?? []) as CatalogCategory[]);
        setVehicleTypes((body.data?.types ?? []) as CatalogType[]);
        setVehicleDocuments((body.data?.documents ?? []) as CatalogDoc[]);
      })
      .catch(() => {
        if (!cancelled) setVehicleCatalogError("Could not load vehicle categories");
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || step !== 2 || states.length > 0) return;
    let cancelled = false;
    setLocationLoading(true);
    fetch("/api/area-manager/riders/work-location?level=states", { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled || !body?.success) return;
        setStates((body.data?.states ?? []) as WorkLocationNode[]);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load states");
      })
      .finally(() => {
        if (!cancelled) setLocationLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, states.length]);

  useEffect(() => {
    if (!stateId) {
      setDistricts([]);
      return;
    }
    let cancelled = false;
    setLocationLoading(true);
    fetch(`/api/area-manager/riders/work-location?level=districts&stateId=${encodeURIComponent(stateId)}`, {
      credentials: "include",
    })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled || !body?.success) return;
        setDistricts((body.data?.districts ?? []) as WorkLocationNode[]);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load districts");
      })
      .finally(() => {
        if (!cancelled) setLocationLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [stateId]);

  useEffect(() => {
    if (!continueRequest) return;
    let cancelled = false;
    setOpen(true);
    setCreatedId(continueRequest.id);
    setMobile(continueRequest.mobile);
    setName(continueRequest.name?.trim() ?? "");
    setFinished(false);
    setError(null);
    setDuplicateMobile(false);
    setClaimRequestId(null);
    setStateId("");
    setDistrictId("");
    setStateQuery("");
    setDistrictQuery("");
    setSavedStateName("");
    setSavedDistrictName("");
    setAadhaar("");
    setAadhaarVerified(false);
    setAadhaarDetails([]);
    setAadhaarDob(null);
    setAadhaarPhase("idle");
    setAadhaarOptions(null);
    setAadhaarName("");
    setAadhaarDobInput("");
    setAadhaarFront(null);
    setAadhaarBack(null);
    setVehicleScreen(null);
    setCategoryChoice("");
    setSavedVehicleCategory("");
    setVehicleChoice("");
    setVehicleModelLabel("");
    setVehicleDocsStarted(false);
    setSkippedOnboardingDocs([]);
    setSavedProofs([]);
    setDlSaved(false);
    setRcSaved(false);
    setDlVerified(false);
    setRcVerified(false);
    setDlDetails([]);
    setRcDetails([]);
    setBankAccount("");
    setBankConfirm("");
    setBankIfsc("");
    setBankName("");
    setBankVerified(false);
    setBankManual(false);
    setBankSkipped(false);
    setBankLinked(false);
    setBankDetails([]);
    setBankOptions(null);
    setPaymentCompleted(false);
    setPaymentFee(null);
    fetch(`/api/area-manager/riders/register?riderId=${continueRequest.id}`, { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled || !body?.success || !body.data) return;
        const data = body.data as {
          name?: string | null;
          onboardingStage?: string | null;
          city?: string | null;
          language?: string | null;
          stateId?: string | null;
          districtId?: string | null;
          stateName?: string | null;
          districtName?: string | null;
          aadhaarNumber?: string | null;
          aadhaarVerified?: boolean;
          dob?: string | null;
          aadhaarDetails?: Array<{ label: string; value: string }>;
          aadhaarName?: string | null;
          aadhaarOptions?: {
            digilocker: boolean;
            aadhaarMasking: boolean;
            manualUpload: boolean;
            mode: "manual" | "auto" | "hybrid" | "disabled";
          } | null;
          panNumber?: string | null;
          panVerified?: boolean;
          panSaved?: boolean;
          panDetails?: Array<{ label: string; value: string }>;
          selfieSaved?: boolean;
          selfieUrl?: string | null;
          panOptions?: { mode: "manual" | "auto" | "hybrid" | "disabled" } | null;
          dlNumber?: string | null;
          dlVerified?: boolean;
          dlSaved?: boolean;
          rcNumber?: string | null;
          rcVerified?: boolean;
          rcSaved?: boolean;
          dlDetails?: Array<{ label: string; value: string }>;
          rcDetails?: Array<{ label: string; value: string }>;
          dlOptions?: { mode: "manual" | "auto" | "hybrid" | "disabled" } | null;
          rcOptions?: { mode: "manual" | "auto" | "hybrid" | "disabled" } | null;
          vehicleCategoryCode?: string | null;
          vehicleChoice?: string | null;
          vehicleModelLabel?: string | null;
          vehicleDocsStarted?: boolean;
          skippedOnboardingDocs?: string[];
          dlCanSkip?: boolean;
          areaManagerSkips?: Record<string, { by?: string }>;
          savedProofs?: string[];
          bankSkipped?: boolean;
          bankLinked?: boolean;
          bankName?: string | null;
          bankIfsc?: string | null;
          bankOptions?: { mode: "manual" | "auto" | "hybrid" | "disabled" } | null;
          paymentCompleted?: boolean;
          paymentServices?: {
            eligibleServices?: string[];
            blockedServices?: Array<{ service?: string; missingDocuments?: string[]; reasons?: string[] }>;
          } | null;
          paymentFee?: {
            feeLabel: string;
            subtitle: string;
            infoMessage: string;
            footerNote: string;
            payButtonText: string | null;
            gstPercent: string;
            subtotalPaise: number;
            gstAmountPaise: number;
            totalPaise: number;
            standardPaise: number;
            discountedOnboardingFee: string;
          } | null;
        };
        if (data.name?.trim()) setName(data.name.trim());
        const hasLocation = Boolean(data.stateName?.trim() || data.districtName?.trim() || data.stateId);
        const hasAadhaar =
          data.aadhaarVerified === true || String(data.aadhaarNumber ?? "").replace(/\D/g, "").length === 12;
        const stage = String(data.onboardingStage ?? "");
        const paymentDone = data.paymentCompleted === true || stage === "APPROVAL" || stage === "ACTIVE";
        const skipCodes = new Set([
          ...(data.skippedOnboardingDocs ?? []),
          ...Object.keys(data.areaManagerSkips ?? {}),
        ]);
        const dlDone = Boolean(data.dlSaved || data.dlVerified || skipCodes.has("dl") || skipCodes.has("dl_front"));
        const rcDone = Boolean(data.rcSaved || data.rcVerified || skipCodes.has("rc"));
        const bankDone = Boolean(data.bankLinked || data.bankSkipped || skipCodes.has("bank_account"));
        const vehicleChosen = Boolean((data.vehicleChoice && data.vehicleDocsStarted) || dlDone || rcDone);
        const hasPan = Boolean(data.panVerified || data.panSaved);
        const hasSelfie = Boolean(data.selfieSaved);
        const lastStep = paymentDone || bankDone
            ? 9
            : rcDone
              ? 7
              : dlDone
                ? 6
                : vehicleChosen || hasSelfie
                  ? 5
                  : hasPan
                    ? 4
                    : hasAadhaar
                      ? 3
                      : hasLocation
                        ? 2
                        : 1;
        setStep(lastStep);
        if (paymentDone) setFinished(true);
        if (data.vehicleCategoryCode) {
          setCategoryChoice(data.vehicleCategoryCode);
          setSavedVehicleCategory(data.vehicleCategoryCode);
        }
        if (data.vehicleChoice) setVehicleChoice(data.vehicleChoice);
        if (data.vehicleModelLabel) setVehicleModelLabel(data.vehicleModelLabel);
        if (data.vehicleDocsStarted) setVehicleDocsStarted(true);
        if (Array.isArray(data.skippedOnboardingDocs)) setSkippedOnboardingDocs(data.skippedOnboardingDocs);
        setDlCanSkip(data.dlCanSkip === true);
        if (Array.isArray(data.savedProofs)) setSavedProofs(data.savedProofs);
        if (lastStep === 5 && vehicleChosen && !dlDone) {
          setVehicleScreen(data.vehicleCategoryCode ? "vehicle" : "category");
        } else {
          setVehicleScreen(null);
        }
        if (data.panNumber) setPan(data.panNumber);
        if (data.panVerified) setPanVerified(true);
        if (data.selfieSaved) setSelfieSaved(true);
        if (data.selfieUrl) setSelfieUrl(data.selfieUrl);
        if (data.dlVerified && data.dlNumber) setDlNumber(String(data.dlNumber));
        else setDlNumber("");
        if (data.dlVerified) setDlVerified(true);
        if (data.dlSaved) setDlSaved(true);
        const rcFromDetails = Array.isArray(data.rcDetails)
          ? data.rcDetails.find((row) => row.label === "Registration number")?.value
          : "";
        const savedRcNumber = String(data.rcNumber || rcFromDetails || "").trim();
        if ((data.rcVerified || data.rcSaved || (data.rcDetails?.length ?? 0) > 0) && savedRcNumber) {
          setRcNumber(savedRcNumber);
          setRcVerified(true);
          setRcSaved(true);
        } else {
          setRcNumber("");
        }
        const aadhaarName = String(data.aadhaarName || data.name || "").trim();
        if (Array.isArray(data.dlDetails)) {
          setDlDetails(data.dlDetails);
          const holder = data.dlDetails.find((row) => row.label === "Full Name")?.value ?? "";
          setDlManual(Boolean(holder && aadhaarName && !rcOwnerMatchesAadhaar(holder, aadhaarName)));
        }
        if (Array.isArray(data.rcDetails)) {
          setRcDetails(data.rcDetails);
          const owner = data.rcDetails.find((row) => row.label === "Owner")?.value ?? "";
          if (owner && aadhaarName && !rcOwnerMatchesAadhaar(owner, aadhaarName)) {
            setRcManual(true);
          } else {
            setRcManual(false);
          }
        }
        if (data.areaManagerSkips && typeof data.areaManagerSkips === "object") {
          setAreaManagerSkips(data.areaManagerSkips);
        }
        if (data.dlOptions) setDlOptions(data.dlOptions);
        if (data.rcOptions) setRcOptions(data.rcOptions);
        if (data.bankSkipped) setBankSkipped(true);
        if (data.bankLinked) setBankLinked(true);
        if (data.bankName) setBankName(data.bankName);
        if (data.bankIfsc) setBankIfsc(data.bankIfsc);
        if (data.bankOptions) setBankOptions(data.bankOptions);
        setPaymentCompleted(data.paymentCompleted === true);
        if (data.paymentServices) {
          setPaymentServices({
            eligibleServices: (data.paymentServices.eligibleServices ?? []).map(String),
            blockedServices: (data.paymentServices.blockedServices ?? []).map((item) => ({
              service: String(item.service ?? ""),
              missingDocuments: (item.missingDocuments ?? []).map(String),
              reasons: (item.reasons ?? []).map(String),
            })),
          });
        }
        if (data.paymentFee) setPaymentFee(data.paymentFee);
        if (Array.isArray(data.panDetails)) setPanDetails(data.panDetails);
        if (data.panOptions) setPanOptions(data.panOptions);
        const cityName = data.city?.trim() ?? "";
        const districtName = data.districtName?.trim() ?? "";
        const stateName = data.stateName?.trim() ?? "";
        if (districtName && (!cityName || cityName.toLowerCase() === stateName.toLowerCase())) setCity(districtName);
        else if (cityName) setCity(cityName);
        if (data.language?.trim()) setLanguage(data.language.trim());
        if (data.stateId) setStateId(String(data.stateId));
        if (data.districtId) setDistrictId(String(data.districtId));
        if (stateName) {
          setSavedStateName(stateName);
          setStateQuery(stateName);
        }
        if (districtName) {
          setSavedDistrictName(districtName);
          setDistrictQuery(districtName);
        }
        const digits = String(data.aadhaarNumber ?? "").replace(/\D/g, "");
        if (digits.length === 12) {
          setAadhaar(`${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8)}`);
        } else {
          const masked = data.aadhaarDetails?.find((row) => row.label === "Aadhaar")?.value;
          if (masked) setAadhaar(masked);
        }
        const savedDigits = String(data.aadhaarNumber ?? "").replace(/\D/g, "");
        const savedVerified =
          data.aadhaarVerified === true && (savedDigits.length === 12 || (data.aadhaarDetails?.length ?? 0) > 0);
        setAadhaarVerified(savedVerified);
        if (savedVerified) setAadhaarPhase("verified");
        if (Array.isArray(data.aadhaarDetails)) setAadhaarDetails(data.aadhaarDetails);
        if (data.aadhaarOptions) setAadhaarOptions(data.aadhaarOptions);
        if (data.name?.trim()) setAadhaarName(data.name.trim());
        if (data.dob) {
          const dob = String(data.dob).slice(0, 10);
          setAadhaarDob(dob);
          setAadhaarDobInput(dob);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [continueRequest]);

  useEffect(() => {
    if (states.length === 0 || !savedStateName) return;
    const exact = stateId ? states.find((item) => item.id === stateId) : undefined;
    if (exact) {
      setStateQuery((current) => current.trim() || exact.name);
      return;
    }
    const match = states.find((item) => item.name.trim().toLowerCase() === savedStateName.trim().toLowerCase());
    if (!match) return;
    setStateId(match.id);
    setStateQuery(match.name);
  }, [states, savedStateName, stateId]);

  useEffect(() => {
    if (districts.length === 0 || !savedDistrictName) return;
    const exact = districtId ? districts.find((item) => item.id === districtId) : undefined;
    if (exact) {
      setDistrictQuery((current) => current.trim() || exact.name);
      return;
    }
    const match = districts.find((item) => item.name.trim().toLowerCase() === savedDistrictName.trim().toLowerCase());
    if (!match) return;
    setDistrictId(match.id);
    setDistrictQuery(match.name);
  }, [districts, savedDistrictName, districtId]);

  function close() {
    if (saving) return;
    setOpen(false);
    setStep(1);
    setError(null);
    setCreatedId(null);
    setFinished(false);
    setDuplicateMobile(false);
    setClaimRequestId(null);
    setClaimOtp("");
    setAadhaar("");
    setAadhaarVerified(false);
    setAadhaarDetails([]);
    setAadhaarDob(null);
    setAadhaarWaiting(false);
    setAadhaarPhase("idle");
    setAadhaarOptions(null);
    setAadhaarName("");
    setAadhaarDobInput("");
    setAadhaarFront(null);
    setAadhaarBack(null);
    setAadhaarTaken(false);
    setPanTaken(false);
    setPan("");
    setPanVerified(false);
    setPanDetails([]);
    setPanPhase("pan");
    setPanManual(false);
    setPanPhoto(null);
    setSelfieFile(null);
    setSelfieSaved(false);
    setSelfieUrl(null);
    setVehicleScreen(null);
    setCategoryChoice("");
    setSavedVehicleCategory("");
    setVehicleChoice("");
    setVehicleModelLabel("");
    setVehicleDocsStarted(false);
    setSkippedOnboardingDocs([]);
    setDlCanSkip(false);
    setAreaManagerSkips({});
    setSavedProofs([]);
    setProofFile(null);
    setProofNumber("");
    setProofCode("");
    setPanOptions(null);
    setSavedStateName("");
    setSavedDistrictName("");
    setStateId("");
    setDistrictId("");
    setStateQuery("");
    setDistrictQuery("");
  }

  function startNewRiderRegistration() {
    if (saving) return;
    close();
    setOpen(true);
    setMobile("");
    setName("");
    setCity("");
    setLanguage("en");
    setPaymentCompleted(false);
    setPaymentServices(null);
    setPaymentFee(null);
    setBankAccount("");
    setBankConfirm("");
    setBankIfsc("");
    setBankName("");
    setBankVerified(false);
    setBankManual(false);
    setBankSkipped(false);
    setBankLinked(false);
    setBankDetails([]);
    setDlNumber("");
    setDlVerified(false);
    setDlSaved(false);
    setDlDetails([]);
    setRcNumber("");
    setRcVerified(false);
    setRcSaved(false);
    setRcDetails([]);
  }

  async function postStep(payload: Record<string, unknown>) {
    const res = await fetch("/api/area-manager/riders/register", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok || !json?.success) {
      setError(json?.error ?? "Could not save this step");
      return null;
    }
    await queryClient.invalidateQueries({ queryKey: ["area-managers"] });
    return json;
  }

  async function nextFromMobile() {
    const digits = mobile.replace(/\D/g, "");
    const ten = digits.length > 10 ? digits.slice(-10) : digits;
    if (!/^[6-9]\d{9}$/.test(ten)) {
      setError("Enter a valid 10-digit mobile number");
      return;
    }
    if (createdId) {
      setError(null);
      setStep(2);
      return;
    }
    setSaving(true);
    setError(null);
    setDuplicateMobile(false);
    try {
      const res = await fetch("/api/area-manager/riders/register", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "mobile", mobile: ten }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        if (json?.code === "duplicate") setDuplicateMobile(true);
        setError(json?.error ?? "Could not save this rider");
        return;
      }
      setCreatedId(Number(json.data?.riderId));
      setStep(2);
      await queryClient.invalidateQueries({ queryKey: ["area-managers"] });
    } catch {
      setError("Could not save this rider");
    } finally {
      setSaving(false);
    }
  }

  async function sendClaimOtp() {
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({ step: "claim-send", mobile });
      if (!json) return;
      setClaimRequestId(String(json.data?.requestId ?? ""));
      setClaimOtp("");
    } catch {
      setError("Could not send the OTP");
    } finally {
      setSaving(false);
    }
  }

  async function verifyClaimOtp() {
    if (!claimRequestId || claimOtp.trim().length < 6) {
      setError("Enter the OTP sent to this mobile");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "claim-verify",
        mobile,
        requestId: claimRequestId,
        otp: claimOtp.trim(),
      });
      if (!json) return;
      setCreatedId(Number(json.data?.riderId));
      setDuplicateMobile(false);
      setClaimRequestId(null);
      setStep(2);
    } catch {
      setError("Could not assign this rider");
    } finally {
      setSaving(false);
    }
  }

  async function nextFromLocation() {
    const state = states.find((item) => item.id === stateId);
    const district = districts.find((item) => item.id === districtId);
    if (!state || !district) {
      setError("Select the state and district");
      return;
    }
    if (!state.hiringAllowed || !district.hiringAllowed) {
      setError("Service not available at this location");
      return;
    }
    if (!createdId) {
      setError("Save the mobile number first");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({ step: "location", riderId: createdId, stateId, districtId });
      if (!json) return;
      setCity((current) => current.trim() || district.name);
      setStep(3);
    } catch {
      setError("Could not save the work location");
    } finally {
      setSaving(false);
    }
  }

  function formatAadhaar(value: string) {
    const digits = value.replace(/\D/g, "").slice(0, 12);
    if (digits.length <= 4) return digits;
    if (digits.length <= 8) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
    return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8)}`;
  }

  async function startDigilocker() {
    const digits = aadhaar.replace(/\D/g, "");
    if (!/^\d{12}$/.test(digits)) {
      setError("Enter a valid 12-digit Aadhaar number");
      return;
    }
    if (aadhaarTaken) {
      setError(AADHAAR_TAKEN);
      return;
    }
    if (!createdId) {
      setError("Save the mobile number first");
      return;
    }
    const popup = openDigilockerLoadingPopup();
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({ step: "aadhaar-digilocker", riderId: createdId, aadhaarNumber: digits });
      if (json?.data?.manual) {
        popup?.close();
        setAadhaarPhase("manual");
        setError(typeof json.data.error === "string" ? json.data.error : "DigiLocker is unavailable. Upload the Aadhaar photos.");
        return;
      }
      const url = typeof json?.data?.url === "string" ? json.data.url : "";
      if (!json || !url) {
        popup?.close();
        setAadhaarPhase("failed");
        return;
      }
      const opened = navigateDigilockerPopup(popup, url);
      if (!opened) {
        popup?.close();
        setAadhaarPhase("failed");
        setError("Could not open the DigiLocker window. Allow pop-ups and try again.");
        return;
      }
      setAadhaarWaiting(true);
    } catch {
      popup?.close();
      setAadhaarPhase("failed");
      setError("Could not open DigiLocker. Upload the Aadhaar photos.");
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!open || !createdId || step !== 4 || panOptions) return;
    let cancelled = false;
    fetch(`/api/area-manager/riders/register?riderId=${createdId}`, { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (cancelled || !body?.success) return;
        if (body.data?.panOptions) setPanOptions(body.data.panOptions);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, createdId, step, panOptions]);

  useEffect(() => {
    const digits = aadhaar.replace(/\D/g, "");
    if (digits.length !== 12) {
      setAadhaarTaken(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch("/api/area-manager/riders/register", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "check-aadhaar", aadhaarNumber: digits, riderId: createdId }),
      })
        .then((res) => res.json())
        .then((body) => {
          if (!cancelled) setAadhaarTaken(body?.data?.registered === true);
        })
        .catch(() => {
          if (!cancelled) setAadhaarTaken(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [aadhaar, createdId]);

  useEffect(() => {
    const value = pan.trim().toUpperCase();
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value)) {
      setPanTaken(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch("/api/area-manager/riders/register", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "check-pan", pan: value, riderId: createdId }),
      })
        .then((res) => res.json())
        .then((body) => {
          if (!cancelled) setPanTaken(body?.data?.registered === true);
        })
        .catch(() => {
          if (!cancelled) setPanTaken(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pan, createdId]);

  useEffect(() => {
    const active = stepRailRef.current?.querySelector<HTMLElement>("[data-active-step='true']");
    active?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [step, panPhase]);

  useEffect(() => {
    const value = dlNumber.replace(/[^A-Z0-9]/gi, "").toUpperCase();
    if (value.length < 8) {
      setDlTaken(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch("/api/area-manager/riders/register", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "check-dl", number: value, riderId: createdId }),
      })
        .then((res) => res.json())
        .then((body) => {
          if (!cancelled) setDlTaken(body?.data?.registered === true);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [dlNumber, createdId]);

  useEffect(() => {
    const value = rcNumber.replace(/[^A-Z0-9]/gi, "").toUpperCase();
    if (value.length < 6) {
      setRcTaken(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch("/api/area-manager/riders/register", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ step: "check-rc", number: value, riderId: createdId }),
      })
        .then((res) => res.json())
        .then((body) => {
          if (!cancelled) setRcTaken(body?.data?.registered === true);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [rcNumber, createdId]);

  useEffect(() => {
    if (step !== 9 || !createdId || paymentCompleted) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      fetch(`/api/area-manager/riders/register?riderId=${createdId}`, { credentials: "include" })
        .then((res) => res.json())
        .then((body) => {
          if (cancelled || body?.data?.paymentCompleted !== true) return;
          setPaymentCompleted(true);
          setError(null);
          setSaving(false);
          setFinished(true);
        })
        .catch(() => undefined);
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [step, createdId, paymentCompleted]);

  useEffect(() => {
    if (!aadhaarWaiting || !createdId) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch("/api/area-manager/riders/register", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ step: "aadhaar-poll", riderId: createdId, aadhaarNumber: aadhaar.replace(/\D/g, "") }),
        });
        const json = await res.json();
        if (cancelled || !res.ok || !json?.success) return;
        if (json.data?.verified) {
          setAadhaarVerified(true);
          setAadhaarPhase("verified");
          setAadhaarWaiting(false);
          if (Array.isArray(json.data.details)) setAadhaarDetails(json.data.details);
          if (typeof json.data.name === "string" && json.data.name.trim()) setAadhaarName(json.data.name.trim());
          if (typeof json.data.name === "string" && json.data.name.trim()) {
            setName((current) => current.trim() || json.data.name.trim());
          }
          if (typeof json.data.dob === "string") setAadhaarDob(json.data.dob);
          return;
        }
        if (["failed", "rejected", "expired", "consent_denied"].includes(String(json.data?.status))) {
          setAadhaarWaiting(false);
          setAadhaarPhase("failed");
          setError("DigiLocker consent was denied or expired. Upload the Aadhaar photos.");
        }
      } catch {
        /* keep polling */
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [aadhaarWaiting, createdId, aadhaar]);

  async function nextFromAadhaar() {
    const digits = aadhaar.replace(/\D/g, "");
    const dobSource =
      aadhaarDobInput || aadhaarDob || aadhaarDetails.find((row) => row.label === "Date of birth")?.value || "";
    const age = riderAgeYears(dobSource);
    if (age != null && age < 18) {
      setError(UNDER_AGE);
      return;
    }
    if (aadhaarTaken) {
      setError(AADHAAR_TAKEN);
      return;
    }
    if (aadhaarVerified && aadhaarDetails.length > 0 && !/^\d{12}$/.test(digits)) {
      setStep(4);
      return;
    }
    if (!/^\d{12}$/.test(digits)) {
      setError("Enter a valid 12-digit Aadhaar number");
      return;
    }
    if (!createdId) {
      setError("Save the mobile number first");
      return;
    }
    const mode = aadhaarOptions?.mode ?? "hybrid";
    const allowElectronic = aadhaarOptions == null ? true : aadhaarOptions.digilocker || aadhaarOptions.aadhaarMasking;
    const allowManual = aadhaarOptions == null ? true : aadhaarOptions.manualUpload;
    const manualNow =
      !aadhaarVerified &&
      (mode === "manual" ||
        (!allowElectronic && allowManual) ||
        ((aadhaarPhase === "failed" || aadhaarPhase === "manual") && allowManual));
    if (!aadhaarVerified && !manualNow) {
      setError(allowElectronic ? "Verify with DigiLocker to continue" : "Aadhaar verification is not available for this location");
      return;
    }
    if (manualNow) {
      if (aadhaarName.trim().length < 3) {
        setError("Enter the full name as on the Aadhaar");
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(aadhaarDobInput)) {
        setError("Select the date of birth as on the Aadhaar");
        return;
      }
      if (!aadhaarFront || !aadhaarBack) {
        setError("Add front and back photos of the Aadhaar");
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      if (manualNow) {
        const form = new FormData();
        form.set("riderId", String(createdId));
        form.set("aadhaarNumber", digits);
        form.set("name", aadhaarName.trim());
        form.set("dob", aadhaarDobInput);
        form.set("front", aadhaarFront as File);
        form.set("back", aadhaarBack as File);
        const res = await fetch("/api/area-manager/riders/register", { method: "POST", credentials: "include", body: form });
        const json = await res.json();
        if (!res.ok || !json?.success) {
          setError(json?.error ?? "Could not save the Aadhaar");
          return;
        }
        setName((current) => current.trim() || aadhaarName.trim());
        setStep(4);
        return;
      }
      const json = await postStep({
        step: "aadhaar",
        riderId: createdId,
        aadhaarNumber: digits,
        name,
        dob: aadhaarDob,
        verified: aadhaarVerified,
      });
      if (!json) return;
      setStep(4);
    } catch {
      setError("Could not save the Aadhaar");
    } finally {
      setSaving(false);
    }
  }

  async function verifyPan() {
    const value = pan.trim().toUpperCase();
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value)) {
      setError("Enter a valid PAN, same as the rider app");
      return;
    }
    if (panTaken) {
      setError(PAN_TAKEN);
      return;
    }
    if (!createdId) return;
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({ step: "pan", riderId: createdId, pan: value, name });
      if (!json) return;
      const data = json.data as {
        verified?: boolean;
        manual?: boolean;
        error?: string;
        details?: Array<{ label: string; value: string }>;
        name?: string | null;
      };
      if (data.verified) {
        setPanVerified(true);
        setPanManual(false);
        setPanDetails(data.details ?? []);
        if (data.name) setName((current) => current.trim() || data.name || "");
        setStep(5);
        return;
      }
      setPanManual(true);
      setError(data.error || "Upload the PAN photo, same as the rider app.");
    } catch {
      setPanManual(true);
      setError("Upload the PAN photo, same as the rider app.");
    } finally {
      setSaving(false);
    }
  }

  function selectedVehicleType() {
    return vehicleTypes.find((item) => item.code === vehicleChoice);
  }

  function docIsDone(code: string, skipped = skippedOnboardingDocs, proofs = savedProofs) {
    if (skipped.includes(code)) return true;
    if (code === "dl" || code === "dl_front") return dlVerified || Boolean(dlNumber && false) || false;
    if (code === "rc") return rcVerified;
    return proofs.includes(code);
  }

  function firstOpenVehicleDoc(choice = vehicleChoice, skipped = skippedOnboardingDocs, proofs = savedProofs) {
    const type = vehicleTypes.find((item) => item.code === choice);
    return vehicleDocsFor(type, vehicleDocuments).find((doc) => {
      if (skipped.includes(doc.code)) return false;
      if (doc.code === "dl" || doc.code === "dl_front") return !(dlVerified || dlSaved);
      if (doc.code === "rc") return !(rcVerified || rcSaved);
      return !proofs.includes(doc.code);
    });
  }

  function openVehicleDoc(code: string) {
    setProofFile(null);
    setProofNumber("");
    setError(null);
    if (code === "dl" || code === "dl_front") {
      setVehicleScreen(null);
      setStep(6);
      return;
    }
    if (code === "rc") {
      setVehicleScreen(null);
      setStep(7);
      return;
    }
    setProofCode(code);
    setVehicleScreen("proof");
  }

  function continueAfterVehicleDocs(choice = vehicleChoice, skipped = skippedOnboardingDocs, proofs = savedProofs) {
    const next = firstOpenVehicleDoc(choice, skipped, proofs);
    if (!next) {
      setVehicleScreen(null);
      setStep(8);
      return;
    }
    openVehicleDoc(next.code);
  }

  function startVehicleFlow() {
    setError(null);
    if (vehicleChoice && vehicleDocsStarted) {
      continueAfterVehicleDocs();
      return;
    }
    setVehicleScreen(categoryChoice ? "vehicle" : "category");
  }

  async function nextFromVehicleCategory() {
    if (!categoryChoice) {
      setError("Select a vehicle category");
      return;
    }
    if (!createdId) return;
    const changed = Boolean(savedVehicleCategory && savedVehicleCategory !== categoryChoice);
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "vehicle",
        riderId: createdId,
        vehicleCategoryCode: categoryChoice,
        vehicleChoice: changed ? null : vehicleChoice || null,
        clearVehicleChoice: changed,
        vehicleDocsStarted: false,
      });
      if (!json) return;
      if (changed) {
        setVehicleChoice("");
        setVehicleModelLabel("");
        setVehicleDocsStarted(false);
        setSkippedOnboardingDocs([]);
      }
      setSavedVehicleCategory(categoryChoice);
      setVehicleScreen("vehicle");
    } finally {
      setSaving(false);
    }
  }

  async function nextFromVehicleChoice() {
    if (!vehicleChoice) {
      setError("Select your vehicle");
      return;
    }
    const type = selectedVehicleType();
    if (!type) {
      setError("Select your vehicle");
      return;
    }
    if (type.modelNames.length > 1 && !vehicleModelLabel) {
      setError("Select the vehicle model");
      return;
    }
    if (!createdId || !categoryChoice) return;
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "vehicle",
        riderId: createdId,
        vehicleCategoryCode: categoryChoice,
        vehicleChoice,
        vehicleModelLabel,
        onboardingFlow: type.onboardingFlow,
        vehicleDocsStarted: true,
        skippedOnboardingDocs,
      });
      if (!json) return;
      setVehicleDocsStarted(true);
      const docs = vehicleDocsFor(type, vehicleDocuments);
      if (type.onboardingFlow === "payment" || docs.length === 0) {
        setVehicleScreen(null);
        setStep(8);
        return;
      }
      continueAfterVehicleDocs(vehicleChoice, skippedOnboardingDocs, savedProofs);
    } finally {
      setSaving(false);
    }
  }

  function vehicleIsElectric() {
    const type = selectedVehicleType();
    if (!type) return false;
    if (type.onboardingFlow === "rental_ev") return true;
    const hay = [type.code, type.categoryCode, type.label].filter(Boolean).join(" ").toLowerCase();
    return /\bev[_-]?|electric|e[_-]?rickshaw/.test(hay);
  }

  async function skipOptionalVehicleDoc(code: string) {
    if (!createdId || !categoryChoice) return;
    const isRc = code === "rc";
    if (isRc && !vehicleIsElectric() && !vehicleDocsFor(selectedVehicleType(), vehicleDocuments).find((doc) => doc.code === code)?.optional) {
      setError("RC is required for petrol vehicles. Only EV riders can skip RC and upload EV proof instead.");
      return;
    }
    if (isRc && !vehicleIsElectric()) {
      setError("RC is required for petrol vehicles. Only EV riders can skip RC and upload EV proof instead.");
      return;
    }
    const nextSkipped = Array.from(new Set([...skippedOnboardingDocs, code]));
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "vehicle",
        riderId: createdId,
        vehicleCategoryCode: categoryChoice,
        vehicleChoice,
        vehicleModelLabel,
        vehicleDocsStarted: true,
        skippedOnboardingDocs: nextSkipped,
        skippedByAreaManager: code,
      });
      if (!json) return;
      setSkippedOnboardingDocs(nextSkipped);
      setAreaManagerSkips((current) => ({ ...current, [code]: { by: "area_manager" } }));
      continueAfterVehicleDocs(vehicleChoice, nextSkipped, savedProofs);
    } finally {
      setSaving(false);
    }
  }

  async function nextFromProof() {
    const doc = vehicleDocsFor(selectedVehicleType(), vehicleDocuments).find((item) => item.code === proofCode);
    if (!doc || !createdId) return;
    if (!proofFile && !savedProofs.includes(proofCode)) {
      setError(`Add the ${doc.label} photo`);
      return;
    }
    if (doc.requiresTextField && proofNumber.trim().length < (doc.minTextLength || 4) && !savedProofs.includes(proofCode)) {
      setError(`Enter ${doc.textFieldLabel || doc.label}`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (proofFile) {
        const form = new FormData();
        form.set("kind", proofCode);
        form.set("riderId", String(createdId));
        form.set("number", proofNumber.trim());
        form.set("file", proofFile);
        const res = await fetch("/api/area-manager/riders/register", { method: "POST", credentials: "include", body: form });
        const json = await res.json();
        if (!res.ok || !json?.success) {
          setError(json?.error ?? "Could not save the document");
          return;
        }
      }
      const proofs = Array.from(new Set([...savedProofs, proofCode]));
      setSavedProofs(proofs);
      continueAfterVehicleDocs(vehicleChoice, skippedOnboardingDocs, proofs);
    } finally {
      setSaving(false);
    }
  }

  function goBackFromRegistration() {
    setError(null);
    if (finished || step === 1) {
      close();
      return;
    }
    if (vehicleScreen === "category") {
      setVehicleScreen(null);
      setStep(5);
      return;
    }
    if (vehicleScreen === "vehicle") {
      setVehicleScreen("category");
      return;
    }
    if (vehicleScreen === "proof" || ((step === 6 || step === 7) && vehicleDocsStarted)) {
      const docs = vehicleDocsFor(selectedVehicleType(), vehicleDocuments);
      const current = vehicleScreen === "proof" ? proofCode : step === 6 ? "dl" : "rc";
      const index = docs.findIndex((doc) => doc.code === current || (current === "dl" && doc.code === "dl_front"));
      if (index > 0) {
        openVehicleDoc(docs[index - 1]!.code);
        return;
      }
      setVehicleScreen("vehicle");
      setStep(6);
      return;
    }
    if (step === 8) {
      const docs = vehicleDocsFor(selectedVehicleType(), vehicleDocuments);
      if (docs.length === 0) {
        setVehicleScreen(categoryChoice ? "vehicle" : "category");
        return;
      }
      setVehicleScreen(null);
      setStep(7);
      return;
    }
    setStep((current) => (current > 1 ? current - 1 : 1));
  }

  async function nextFromPan() {
    if (!createdId) {
      setError("Save the mobile number first");
      return;
    }
    const value = pan.trim().toUpperCase();
    if (step === 5 || panPhase === "selfie") {
      if (!selfieFile && selfieSaved) {
        startVehicleFlow();
        return;
      }
      if (!selfieFile) {
        setError("Add a live selfie, same as the rider app");
        return;
      }
      setSaving(true);
      setError(null);
      try {
        const form = new FormData();
        form.set("kind", "selfie");
        form.set("riderId", String(createdId));
        form.set("file", selfieFile);
        const res = await fetch("/api/area-manager/riders/register", { method: "POST", credentials: "include", body: form });
        const json = await res.json();
        if (!res.ok || !json?.success) {
          setError(json?.error ?? "Could not save the selfie");
          return;
        }
        setSelfieSaved(true);
        setSelfieUrl(null);
        startVehicleFlow();
      } finally {
        setSaving(false);
      }
      return;
    }
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(value)) {
      setError("Enter a valid PAN, same as the rider app");
      return;
    }
    if (panTaken) {
      setError(PAN_TAKEN);
      return;
    }
    const mode = panOptions?.mode ?? "hybrid";
    const electronic = mode === "auto" || mode === "hybrid";
    if (panVerified) {
      setStep(5);
      return;
    }
    if (electronic && !panManual && !panPhoto) {
      setError("Verify the PAN to continue");
      return;
    }
    if (!panPhoto) {
      setError("Add a photo of the PAN card");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("kind", "pan");
      form.set("riderId", String(createdId));
      form.set("pan", value);
      form.set("name", name);
      form.set("file", panPhoto);
      const res = await fetch("/api/area-manager/riders/register", { method: "POST", credentials: "include", body: form });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setError(json?.error ?? "Could not save the PAN");
        return;
      }
      setStep(5);
    } finally {
      setSaving(false);
    }
  }

  async function nextFromVehicleDoc(kind: "dl" | "rc") {
    if (!createdId) return;
    const value = (kind === "dl" ? dlNumber : rcNumber).trim().toUpperCase();
    const verified = kind === "dl" ? dlVerified : rcVerified;
    const manual = kind === "dl" ? dlManual : rcManual;
    const photo = kind === "dl" ? dlPhoto : rcPhoto;
    const taken = kind === "dl" ? dlTaken : rcTaken;
    const mode = (kind === "dl" ? dlOptions : rcOptions)?.mode ?? "hybrid";
    const electronic = mode === "auto" || mode === "hybrid";
    if (kind === "dl" && dlSkipped && value.length === 0) {
      setError(null);
      setDlSaved(true);
      continueAfterVehicleDocs(vehicleChoice, skippedOnboardingDocs, savedProofs);
      return;
    }
    if (value.length < 4) {
      setError(kind === "dl" ? "Enter a valid driving licence number" : "Enter a valid vehicle number");
      return;
    }
    if (taken) {
      setError(kind === "dl" ? "Driving licence already registered" : "Registration certificate already registered");
      return;
    }
    const nameMismatch = kind === "dl" ? dlManual : rcManual;
    if (verified && !(nameMismatch && !photo)) {
      if (kind === "dl") setDlSaved(true);
      else setRcSaved(true);
      continueAfterVehicleDocs(vehicleChoice, skippedOnboardingDocs, savedProofs);
      return;
    }
    if (verified && nameMismatch && !photo) {
      setError(kind === "dl" ? DL_NAME_MISMATCH : RC_NAME_MISMATCH);
      return;
    }
    if (electronic && !manual && !photo) {
      setError(kind === "dl" ? "Verify the driving licence to continue" : "Verify the registration certificate to continue");
      return;
    }
    if (!photo) {
      setError("Add the document photo");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("kind", kind);
      form.set("riderId", String(createdId));
      form.set("number", value);
      form.set("file", photo);
      const res = await fetch("/api/area-manager/riders/register", { method: "POST", credentials: "include", body: form });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setError(json?.error ?? "Could not save the document");
        return;
      }
      if (kind === "dl") setDlSaved(true);
      else setRcSaved(true);
      continueAfterVehicleDocs(vehicleChoice, skippedOnboardingDocs, savedProofs);
    } finally {
      setSaving(false);
    }
  }

  async function verifyVehicleDoc(kind: "dl" | "rc") {
    if (!createdId) return;
    const value = (kind === "dl" ? dlNumber : rcNumber).trim().toUpperCase();
    if (value.length < 4) return;
    if ((kind === "dl" ? dlTaken : rcTaken)) return;
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: kind,
        riderId: createdId,
        number: value,
        dob: aadhaarDob || aadhaarDobInput,
      });
      if (!json) return;
      const data = json.data as { verified?: boolean; manual?: boolean; error?: string; details?: Array<{ label: string; value: string }> };
      if (data.verified) {
        const details = Array.isArray(data.details) ? data.details : [];
        const aadhaarName =
          aadhaarDetails.find((row) => row.label === "Name")?.value?.trim() || name.trim();
        if (kind === "dl") {
          setDlVerified(true);
          setDlSaved(true);
          setDlDetails(details);
          const holder = details.find((row) => row.label === "Full Name")?.value ?? "";
          setDlManual(Boolean(holder && aadhaarName && !rcOwnerMatchesAadhaar(holder, aadhaarName)));
        } else {
          setRcVerified(true);
          setRcSaved(true);
          setRcDetails(details);
          const owner = details.find((row) => row.label === "Owner")?.value ?? "";
          if (owner && aadhaarName && !rcOwnerMatchesAadhaar(owner, aadhaarName)) {
            setRcManual(true);
          } else {
            setRcManual(false);
          }
        }
        return;
      }
      if (kind === "dl") setDlManual(true);
      else setRcManual(true);
      setError(data.error || "Upload the photo, same as the rider app.");
    } catch {
      if (kind === "dl") setDlManual(true);
      else setRcManual(true);
      setError("Upload the photo, same as the rider app.");
    } finally {
      setSaving(false);
    }
  }

  async function skipBank() {
    if (!createdId) return;
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({ step: "bank", riderId: createdId, skipped: true });
      if (!json) return;
      setBankSkipped(true);
      setAreaManagerSkips((current) => ({ ...current, bank_account: { by: "area_manager" } }));
      setStep(9);
    } finally {
      setSaving(false);
    }
  }

  async function verifyBank() {
    if (!createdId) return;
    if (!/^\d{9,18}$/.test(bankAccount) || !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(bankIfsc.trim())) {
      setError("Enter a valid account number and IFSC");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "bank-verify",
        riderId: createdId,
        accountNumber: bankAccount,
        ifsc: bankIfsc,
        accountHolderName: name,
      });
      if (!json) return;
      const data = json.data as {
        verified?: boolean;
        manual?: boolean;
        mismatch?: boolean;
        error?: string;
        bankName?: string;
        details?: Array<{ label: string; value: string }>;
      };
      if (data.verified) {
        setBankVerified(true);
        setBankManual(Boolean(data.mismatch));
        setBankDetails(data.details ?? []);
        if (data.bankName) setBankName(data.bankName);
        if (data.mismatch) setError(data.error || "Account holder name at bank does not match the Aadhaar name.");
        return;
      }
      setBankManual(true);
      setError(data.error || "Could not verify the bank account. Add the bank name to continue.");
    } catch {
      setBankManual(true);
      setError("Could not verify the bank account. Add the bank name to continue.");
    } finally {
      setSaving(false);
    }
  }

  async function nextFromBank() {
    if (bankSkipped || bankLinked) {
      setStep(9);
      return;
    }
    const electronic = (bankOptions?.mode ?? "hybrid") === "auto" || (bankOptions?.mode ?? "hybrid") === "hybrid";
    if (electronic && !bankVerified && !bankManual) {
      await verifyBank();
      return;
    }
    if (!/^\d{9,18}$/.test(bankAccount) || !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(bankIfsc.trim())) {
      setError("Enter a valid account number and IFSC");
      return;
    }
    if (!bankVerified && bankAccount !== bankConfirm) {
      setError("Account numbers do not match");
      return;
    }
    if (!bankVerified && bankName.trim().length < 1) {
      setError("Enter the bank name");
      return;
    }
    if (!createdId) return;
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "bank",
        riderId: createdId,
        accountNumber: bankAccount,
        ifsc: bankIfsc,
        accountHolderName: name,
        bankName: bankName || "Bank",
        providerVerified: bankVerified && !bankManual,
      });
      if (!json) return;
      setBankLinked(true);
      setStep(9);
    } finally {
      setSaving(false);
    }
  }

  async function markOnboardingFeePaid() {
    setPaymentCompleted(true);
    setError(null);
    setSaving(false);
    if (createdId && (!isSuperAdmin || areaManagerId)) {
      await postStep({
        step: "manager",
        riderId: createdId,
        areaManagerId: areaManagerId ? Number(areaManagerId) : undefined,
      });
    }
    setFinished(true);
  }

  function openRazorpayCheckout(order: { key: string; orderId: string; amount: number; currency: string }) {
    const start = () => {
      const RazorpayCtor = (window as unknown as { Razorpay?: new (options: Record<string, unknown>) => { open: () => void } }).Razorpay;
      if (!RazorpayCtor) {
        setError("Could not open Razorpay");
        setSaving(false);
        return;
      }
      let watch = 0;
      const checkout = new RazorpayCtor({
        key: order.key,
        amount: order.amount,
        currency: order.currency || "INR",
        name: "GatiMitra",
        description: "Rider onboarding fee",
        order_id: order.orderId,
        prefill: {
          contact: mobile.replace(/\D/g, "").slice(-10),
          name: name.trim() || undefined,
        },
        handler: (response: { razorpay_order_id?: string; razorpay_payment_id?: string; razorpay_signature?: string }) => {
          void (async () => {
            const json = await postStep({
              step: "payment-verify",
              riderId: createdId,
              razorpayOrderId: response.razorpay_order_id,
              razorpayPaymentId: response.razorpay_payment_id,
              razorpaySignature: response.razorpay_signature,
            });
            window.clearInterval(watch);
            setSaving(false);
            if (!json) return;
            await markOnboardingFeePaid();
          })();
        },
        modal: {
          ondismiss: () => {
            window.clearInterval(watch);
            setSaving(false);
          },
        },
      });
      watch = window.setInterval(() => {
        void (async () => {
          const res = await fetch("/api/area-manager/riders/register", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ step: "payment-order-status", riderId: createdId, razorpayOrderId: order.orderId }),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || body?.data?.paid !== true) return;
          window.clearInterval(watch);
          setSaving(false);
          await markOnboardingFeePaid();
        })();
      }, 4000);
      checkout.open();
    };
    if ((window as unknown as { Razorpay?: unknown }).Razorpay) {
      start();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = start;
    script.onerror = () => {
      setSaving(false);
      setError("Could not load Razorpay");
    };
    document.body.appendChild(script);
  }

  async function payOnboardingFee() {
    if (!createdId || paymentCompleted) return;
    setSaving(true);
    setError(null);
    const json = await postStep({ step: "payment-checkout", riderId: createdId });
    if (!json) {
      setSaving(false);
      return;
    }
    const order = json.data as { key?: string; orderId?: string; amount?: number; currency?: string };
    if (!order.key || !order.orderId || !order.amount) {
      setSaving(false);
      setError("Payment checkout was not returned");
      return;
    }
    openRazorpayCheckout({ key: order.key, orderId: order.orderId, amount: order.amount, currency: order.currency || "INR" });
  }

  async function nextFromPayment() {
    if (!createdId) return;
    if (paymentCompleted) {
      await markOnboardingFeePaid();
      return;
    }
    await payOnboardingFee();
  }

  async function nextFromProfile() {
    if (name.trim().length < 2 || city.trim().length < 2) {
      setError("Name and city are required, same as the rider app");
      return;
    }
    if (!createdId) {
      setError("Save the mobile number first");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "profile",
        riderId: createdId,
        name,
        city,
        language,
      });
      if (!json) return;
      setStep(11);
    } catch {
      setError("Could not save the profile");
    } finally {
      setSaving(false);
    }
  }

  async function submit() {
    if (isSuperAdmin && !areaManagerId) {
      setError("Choose the area manager ID for this rider");
      return;
    }
    if (!createdId) {
      setError("Save the mobile number first");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const json = await postStep({
        step: "manager",
        riderId: createdId,
        areaManagerId: areaManagerId ? Number(areaManagerId) : undefined,
      });
      if (!json) return;
      setFinished(true);
    } catch {
      setError("Could not finish registration");
    } finally {
      setSaving(false);
    }
  }

  const selected = managers.find((manager) => String(manager.id) === areaManagerId);
  const selectedDistrict = districts.find((item) => item.id === districtId);
  const visibleRegion = regionLabel(selectedDistrict?.regionName);
  const stateTerm = stateQuery.trim().toLowerCase();
  const districtTerm = districtQuery.trim().toLowerCase();
  const filteredStates = states.filter((item) => item.name.toLowerCase().includes(stateTerm));
  const filteredDistricts = districts.filter((item) => item.name.toLowerCase().includes(districtTerm));
  const selectedState = states.find((item) => item.id === stateId);
  const stateList =
    !stateTerm || stateTerm === selectedState?.name.trim().toLowerCase() ? states : filteredStates;
  const districtList =
    !districtTerm || districtTerm === selectedDistrict?.name.trim().toLowerCase()
      ? districts
      : filteredDistricts;

  function chooseState(item: WorkLocationNode) {
    setStateId(item.id);
    setStateQuery(item.name);
    setDistrictId("");
    setDistrictQuery("");
    setStateMenuOpen(false);
    setError(null);
  }

  function chooseDistrict(item: WorkLocationNode) {
    setDistrictId(item.id);
    setDistrictQuery(item.name);
    setDistrictMenuOpen(false);
    setError(null);
  }

  function onStateSearch(value: string) {
    setStateQuery(value);
    const term = value.trim().toLowerCase();
    const matches = states.filter((item) => item.name.toLowerCase().includes(term));
    if (term && matches.length === 1) {
      if (stateId !== matches[0].id) {
        setStateId(matches[0].id);
        setDistrictId("");
        setDistrictQuery("");
      }
      return;
    }
    if (stateId && !matches.some((item) => item.id === stateId)) {
      setStateId("");
      setDistrictId("");
      setDistrictQuery("");
    }
  }

  function onDistrictSearch(value: string) {
    setDistrictQuery(value);
    const term = value.trim().toLowerCase();
    const matches = districts.filter((item) => item.name.toLowerCase().includes(term));
    if (term && matches.length === 1) {
      setDistrictId(matches[0].id);
      return;
    }
    if (districtId && !matches.some((item) => item.id === districtId)) setDistrictId("");
  }

  const aadhaarAgeSource =
    aadhaarDobInput || aadhaarDob || aadhaarDetails.find((row) => row.label === "Date of birth")?.value || "";
  const aadhaarUnderAge = (() => {
    const age = riderAgeYears(aadhaarAgeSource);
    return age != null && age < 18;
  })();
  const panModeNow = panOptions?.mode ?? "hybrid";
  const panElectronicNow = panModeNow === "auto" || panModeNow === "hybrid";
  const aadhaarModeNow = aadhaarOptions?.mode ?? "hybrid";
  const aadhaarNeedsVerify =
    aadhaarModeNow !== "manual" &&
    aadhaarModeNow !== "disabled" &&
    aadhaarPhase !== "failed" &&
    aadhaarPhase !== "manual";
  const manualAadhaarReady = Boolean(
    aadhaarName.trim().length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(aadhaarDobInput) && aadhaarFront && aadhaarBack
  );
  const dlModeNow = dlOptions?.mode ?? "hybrid";
  const rcModeNow = rcOptions?.mode ?? "hybrid";
  useEffect(() => {
    if (!vehicleDocsStarted || vehicleTypes.length === 0 || vehicleScreen) return;
    if (step !== 6 && step !== 7) return;
    const docs = vehicleDocsFor(vehicleTypes.find((item) => item.code === vehicleChoice), vehicleDocuments);
    if (!docs.length) return;
    const current = step === 6 ? "dl" : "rc";
    const applies = docs.some((doc) => doc.code === current || (current === "dl" && doc.code === "dl_front"));
    if (!applies) continueAfterVehicleDocs();
    // Only realign when the selected vehicle does not use this document step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicleDocsStarted, vehicleTypes.length, step, vehicleScreen, vehicleChoice]);

  useEffect(() => {
    if (!open || !createdId || (step < 6 && !vehicleScreen)) return;
    let cancelled = false;
    fetch(`/api/area-manager/riders/register?riderId=${createdId}`, { credentials: "include" })
      .then((res) => res.json())
      .then((body) => {
        if (!cancelled) setDlCanSkip(body?.data?.dlCanSkip === true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, createdId, step, vehicleScreen]);

  const dlSkipped =
    skippedOnboardingDocs.includes("dl") ||
    skippedOnboardingDocs.includes("dl_front") ||
    Boolean(areaManagerSkips.dl || areaManagerSkips.dl_front);
  const onDlStep = !vehicleScreen && step === 6;
  const dlCatalogOptional = Boolean(
    onDlStep &&
      vehicleDocsFor(vehicleTypes.find((item) => item.code === vehicleChoice), vehicleDocuments).some(
        (doc) => (doc.code === "dl" || doc.code === "dl_front") && doc.optional
      )
  );
  const showDlSkip = onDlStep && !dlVerified && (dlCatalogOptional || dlCanSkip || dlSkipped);

  const currentVehicleDoc =
    vehicleScreen === "proof"
      ? vehicleDocsFor(vehicleTypes.find((item) => item.code === vehicleChoice), vehicleDocuments).find((doc) => doc.code === proofCode)
      : step === 6 && !vehicleScreen
        ? vehicleDocsFor(vehicleTypes.find((item) => item.code === vehicleChoice), vehicleDocuments).find((doc) => doc.code === "dl" || doc.code === "dl_front")
        : step === 7 && !vehicleScreen
          ? vehicleDocsFor(vehicleTypes.find((item) => item.code === vehicleChoice), vehicleDocuments).find((doc) => doc.code === "rc")
          : undefined;

  useEffect(() => {
    if (step < 5 && vehicleScreen) setVehicleScreen(null);
  }, [step, vehicleScreen]);

  const showingVehicle = step >= 5 && (vehicleScreen === "category" || vehicleScreen === "vehicle" || vehicleScreen === "proof");
  const displayStep = finished ? 10 : showingVehicle ? 6 : step >= 6 ? step + 1 : step;

  const continueBlocked =
    (vehicleScreen === "category" && !categoryChoice) ||
    (vehicleScreen === "vehicle" && !vehicleChoice) ||
    (vehicleScreen === "proof" && currentVehicleDoc && !currentVehicleDoc.optional && !proofFile && !savedProofs.includes(proofCode)) ||
    (!vehicleScreen && step === 2 && (!stateId || !districtId)) ||
    (!vehicleScreen && step === 3 &&
      (aadhaarTaken ||
        aadhaarUnderAge ||
        (!aadhaarVerified && (aadhaarNeedsVerify || !manualAadhaarReady)))) ||
    (!vehicleScreen && step === 4 &&
      (panTaken ||
        (!panVerified && ((panElectronicNow && !panManual && !panPhoto) || !panPhoto && (panModeNow === "manual" || panModeNow === "disabled" || panManual))))) ||
    (!vehicleScreen && step === 5 && !selfieFile && !selfieSaved) ||
    (!vehicleScreen && step === 6 && !dlSkipped &&
      (dlTaken ||
        (!dlVerified &&
          (((dlModeNow === "auto" || dlModeNow === "hybrid") && !dlManual && !dlPhoto) ||
            !dlPhoto && (dlModeNow === "manual" || dlModeNow === "disabled" || dlManual))) ||
        (dlVerified && dlManual && !dlPhoto))) ||
    (!vehicleScreen && step === 7 &&
      (rcTaken ||
        (rcVerified && rcManual && !rcPhoto) ||
        (!rcVerified &&
          (((rcModeNow === "auto" || rcModeNow === "hybrid") && !rcManual && !rcPhoto) ||
            !rcPhoto && (rcModeNow === "manual" || rcModeNow === "disabled" || rcManual)))));

  return (
    <>
      {hideTrigger ? null : (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-purple-600 bg-white px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50"
      >
        <Plus className="h-4 w-4" />
        Register Rider
      </button>
      )}
      {open ? (
        <div className="fixed inset-0 z-[80] bg-black/40" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="register-rider-title"
            className="rider-register-sheet absolute inset-y-0 right-0 flex h-full w-full max-w-[440px] flex-col bg-white shadow-2xl"
          >
            <header className="flex items-start justify-between gap-4 border-b border-gray-200 px-5 py-4">
              <div className="min-w-0">
                <p className="rider-register-copy text-xs font-semibold uppercase tracking-wide text-purple-700">
                  Step {displayStep} of 10
                </p>
                <h3 id="register-rider-title" className="rider-register-title mt-1 text-[22px] font-bold leading-tight text-gray-900">
                  {finished
                    ? "Rider registered"
                    : step === 1
                      ? "Mobile number"
                      : step === 2
                        ? "Work location"
                        : step === 3
                          ? "Aadhaar Verification"
                          : step === 4
                            ? "PAN Card Details"
                            : step === 5 && !vehicleScreen
                              ? "Live Selfie"
                              : vehicleScreen === "category"
                                ? "Select vehicle category"
                                : vehicleScreen === "vehicle"
                                  ? "Select your vehicle"
                                  : vehicleScreen === "proof"
                                    ? currentVehicleDoc?.label || "Vehicle document"
                                    : step === 6
                                      ? "Driving License"
                                      : step === 7
                                        ? "Registration Certificate"
                                        : step === 8
                                          ? "Bank Account"
                                            : "Onboarding Fee"}
                </h3>
                <p className="rider-register-copy mt-2 text-sm leading-6 text-gray-500">
                  {finished
                    ? "Payment is complete. This rider continues the same way as the rider app."
                    : "Same details as the rider app."}
                </p>
              </div>
              <button
                type="button"
                onClick={close}
                disabled={saving}
                className="rider-register-controls rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </header>

            <div className="border-b border-gray-100 px-5 py-3">
              <ol ref={stepRailRef} className="flex gap-3 overflow-x-auto pb-1">
                {(
                  [
                    [1, "Mobile"],
                    [2, "Location"],
                    [3, "Aadhaar"],
                    [4, "PAN"],
                    [5, "Selfie"],
                    [6, "Vehicle"],
                    [7, "DL"],
                    [8, "RC"],
                    [9, "Bank"],
                    [10, "Payment"],
                  ] as const
                ).map(([n, label]) => {
                  const current = displayStep;
                  const active = current === n;
                  const done = current > n;
                  return (
                    <li key={n} data-active-step={active ? "true" : "false"} className="w-[4.5rem] shrink-0">
                      <div className={`h-1 rounded-full ${done || active ? "bg-purple-600" : "bg-gray-200"}`} />
                      <p className={`rider-register-copy mt-2 whitespace-nowrap text-xs ${active ? "font-bold text-gray-900" : done ? "text-purple-700" : "text-gray-500"}`}>
                        {n}. {label}
                      </p>
                    </li>
                  );
                })}
              </ol>
            </div>

            <div className="rider-register-controls flex-1 overflow-y-auto bg-[#F6F7F9] px-5 py-5">
              <div className="flex flex-col gap-4 rounded-xl border border-gray-200 bg-white p-4">
            {finished && createdId ? (
              <div className="flex flex-col gap-4">
                <div className="rounded-lg bg-green-50 px-3 py-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-green-700">Onboarding completed</p>
                  <p className="mt-1 text-base font-semibold text-gray-900">{name.trim() || aadhaarName.trim() || `GMR${createdId}`}</p>
                  <p className="mt-1 text-sm text-gray-600">GMR{createdId}{mobile.trim() ? ` · ${mobile.trim()}` : ""}</p>
                </div>
                <div className="flex flex-col gap-2 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <span className="text-gray-500">Assigned</span>
                    <span className="text-right font-medium text-gray-900">
                      {selected ? managerOptionLabel(selected) : ownCode || "your area manager"}
                    </span>
                  </div>
                </div>
                <div>
                  <p className="text-sm font-semibold text-gray-900">Active services</p>
                  <div className="mt-2 flex flex-col gap-2">
                    {paymentServiceRows(paymentServices).length === 0 ? (
                      <p className="text-sm text-gray-500">Service status is not available yet.</p>
                    ) : (
                      paymentServiceRows(paymentServices).map((row) => (
                        <div
                          key={row.code}
                          className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${row.blocked ? "border-red-100 bg-red-50" : "border-emerald-100 bg-emerald-50"}`}
                        >
                          <span className="text-sm font-medium text-gray-900">{row.label}</span>
                          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${row.blocked ? "bg-red-100 text-red-700" : "bg-emerald-700 text-white"}`}>
                            {row.blocked ? "Later" : "Active"}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            ) : step === 1 ? (
              <>
              <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                Mobile
                <input
                  autoFocus
                  inputMode="numeric"
                  autoComplete="tel"
                  placeholder="10-digit mobile"
                  value={mobile}
                  onChange={(event) => setMobile(event.target.value)}
                  className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                />
                <span className="text-xs font-normal leading-5 text-gray-500">Indian mobile, starting with 6, 7, 8, or 9.</span>
              </label>
            {duplicateMobile && !claimRequestId ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void sendClaimOtp()}
                className="rounded-xl border border-purple-600 px-4 py-3 text-sm font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-60"
              >
                Assign to you
              </button>
            ) : null}
            {claimRequestId ? (
              <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                OTP
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="Enter the OTP"
                  value={claimOtp}
                  onChange={(event) => setClaimOtp(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                />
                <span className="text-xs font-normal leading-5 text-gray-500">
                  OTP is sent to this mobile. After it matches, this rider is assigned to you and you can finish onboarding.
                </span>
                <button
                  type="button"
                  disabled={saving || claimOtp.length < 6}
                  onClick={() => void verifyClaimOtp()}
                  className="rounded-xl bg-purple-600 px-4 py-3 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-60"
                >
                  Submit OTP
                </button>
              </label>
            ) : null}
              </>
            ) : step === 2 ? (
              <div className="flex flex-col gap-4">
                <p className="text-sm leading-6 text-gray-600">
                  Select the state and district. Region is filled from the coverage map.
                </p>
                <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                  State
                  <input
                    value={stateQuery}
                    onChange={(event) => {
                      onStateSearch(event.target.value);
                      setStateMenuOpen(true);
                    }}
                    onFocus={() => setStateMenuOpen(false)}
                    placeholder={locationLoading && states.length === 0 ? "Loading states…" : "Search state"}
                    className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                  />
                  <button
                    type="button"
                    onClick={() => setStateMenuOpen((open) => !open)}
                    className="flex w-full items-center justify-between rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-left text-sm font-normal text-gray-900"
                    aria-expanded={stateMenuOpen}
                  >
                    <span>{selectedState ? `${selectedState.name} — ${hiringStatusLabel(selectedState.hiringAllowed)}` : locationLoading && states.length === 0 ? "Loading states…" : "Select state"}</span>
                    <span className="text-gray-400">▾</span>
                  </button>
                  {stateMenuOpen ? (
                    <ul className="relative z-20 max-h-52 overflow-y-auto rounded-xl border border-gray-200 bg-white py-1 shadow-lg">
                      {stateList.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => chooseState(item)}
                            className={`flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-sm font-normal ${
                              item.hiringAllowed ? "bg-white text-gray-900 hover:bg-emerald-50" : "bg-red-100 text-red-800 hover:bg-red-200"
                            }`}
                          >
                            <span>{item.name} — {hiringStatusLabel(item.hiringAllowed)}</span>
                            <HiringBadge allowed={item.hiringAllowed} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </label>
                <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                  District
                  <input
                    value={districtQuery}
                    onChange={(event) => {
                      onDistrictSearch(event.target.value);
                      setDistrictMenuOpen(true);
                    }}
                    onFocus={() => setDistrictMenuOpen(false)}
                    placeholder="Search district"
                    disabled={!stateId}
                    className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25 disabled:bg-gray-50"
                  />
                  <button
                    type="button"
                    disabled={!stateId}
                    onClick={() => setDistrictMenuOpen((open) => !open)}
                    className="flex w-full items-center justify-between rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-left text-sm font-normal text-gray-900 disabled:bg-gray-50"
                  >
                    <span>
                      {selectedDistrict
                        ? `${selectedDistrict.name} — ${hiringStatusLabel(selectedDistrict.hiringAllowed)}`
                        : stateId
                          ? "Select district"
                          : "Select a state first"}
                    </span>
                    <span className="text-gray-400">▾</span>
                  </button>
                  {districtMenuOpen && stateId ? (
                    <ul className="relative z-20 max-h-52 overflow-y-auto rounded-xl border border-gray-200 bg-white py-1 shadow-lg">
                      {districtList.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => chooseDistrict(item)}
                            className={`flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-sm font-normal ${
                              item.hiringAllowed ? "bg-white text-gray-900 hover:bg-emerald-50" : "bg-red-100 text-red-800 hover:bg-red-200"
                            }`}
                          >
                            <span>{item.name} — {hiringStatusLabel(item.hiringAllowed)}</span>
                            <HiringBadge allowed={item.hiringAllowed} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </label>
                {visibleRegion ? (
                  <p className="rounded-lg bg-gray-50 px-3 py-3 text-sm leading-6 text-gray-700">
                    Region: {visibleRegion}
                  </p>
                ) : null}
              </div>
            ) : step === 3 ? (
              <AadhaarStep
                aadhaar={aadhaar}
                aadhaarName={aadhaarName}
                aadhaarDobInput={aadhaarDobInput}
                aadhaarVerified={aadhaarVerified}
                aadhaarDetails={aadhaarDetails}
                aadhaarWaiting={aadhaarWaiting}
                aadhaarPhase={aadhaarPhase}
                aadhaarOptions={aadhaarOptions}
                saving={saving}
                onAadhaarChange={(value) => {
                  setAadhaar(formatAadhaar(value));
                  setAadhaarVerified(false);
                  if (aadhaarPhase === "verified") setAadhaarPhase("idle");
                }}
                onNameChange={setAadhaarName}
                onDobChange={setAadhaarDobInput}
                onFrontChange={setAadhaarFront}
                onBackChange={setAadhaarBack}
                onVerify={() => void startDigilocker()}
                aadhaarTaken={aadhaarTaken}
                underAge={(() => {
                  const source =
                    aadhaarDobInput ||
                    aadhaarDob ||
                    aadhaarDetails.find((row) => row.label === "Date of birth")?.value ||
                    "";
                  const age = riderAgeYears(source);
                  return age != null && age < 18;
                })()}
              />
            ) : step === 4 ? (
                <div className="flex flex-col gap-4">
                  {(() => {
                    const mode = panOptions?.mode ?? "hybrid";
                    const electronic = mode === "auto" || mode === "hybrid";
                    const showPhoto = !panVerified && (mode === "manual" || mode === "disabled" || panManual);
                    return (
                      <>
                  <p className="text-sm leading-6 text-gray-600">
                    {panVerified
                      ? "PAN already verified. Continue to the selfie."
                      : mode === "disabled"
                        ? "Electronic PAN verification is off. Upload the PAN photo."
                        : mode === "manual"
                          ? "Upload the PAN photo. It must match the Aadhaar name."
                          : panManual
                            ? "PAN could not be verified electronically. Upload the PAN photo, or verify again."
                            : "Enter and verify the PAN. It must match the Aadhaar name."}
                  </p>
                  <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                    PAN Number
                    <input
                      value={pan}
                      autoComplete="off"
                      placeholder="ABCDE1234F"
                      readOnly={panVerified}
                      onChange={(event) => {
                        setPan(event.target.value.toUpperCase());
                        setPanManual(false);
                      }}
                      className={`w-full rounded-xl border bg-white px-3.5 py-3 text-sm font-normal uppercase text-gray-900 outline-none focus:ring-2 ${panTaken ? "border-red-400 focus:border-red-500 focus:ring-red-500/25" : "border-gray-300 focus:border-purple-500 focus:ring-purple-500/25"}`}
                    />
                  </label>
                  {panTaken ? <p className="text-sm font-medium text-red-700">{PAN_TAKEN}</p> : null}
                  {electronic && !panVerified ? (
                    <button
                      type="button"
                      disabled={saving || panTaken}
                      onClick={() => void verifyPan()}
                      className="inline-flex items-center justify-center rounded-xl bg-[#22a745] px-4 py-3 text-sm font-semibold text-white hover:bg-[#1b8a38] disabled:opacity-60"
                    >
                      {panManual ? "Verify again" : "Verify PAN instantly"}
                    </button>
                  ) : null}
                  {panVerified && panDetails.length > 0 ? (
                    <div className="rounded-lg bg-emerald-50 px-3 py-3">
                      <p className="text-sm font-medium text-emerald-800">PAN is Valid</p>
                      <dl className="mt-3 flex flex-col gap-2">
                        {panDetails.map((row) => (
                          <div key={row.label}>
                            <dt className="text-xs font-semibold uppercase tracking-wide text-emerald-700">{row.label}</dt>
                            <dd className="text-sm text-gray-900">{row.value}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  ) : null}
                  {showPhoto ? (
                    <label className="flex flex-col gap-1 text-sm font-semibold text-gray-800">
                      PAN card photo
                      <span className="text-xs font-normal text-gray-500">Front of the card only.</span>
                      <input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setPanPhoto(event.target.files?.[0] ?? null)} />
                    </label>
                  ) : null}
                      </>
                    );
                  })()}
                </div>
            ) : vehicleScreen === "category" ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm leading-6 text-gray-600">Choose how many wheels your operating vehicle has</p>
                {vehicleCatalogError ? <p className="text-sm text-red-700">{vehicleCatalogError}</p> : null}
                {vehicleCategories.length === 0 && !vehicleCatalogError ? (
                  <p className="text-sm text-gray-500">Loading vehicle categories…</p>
                ) : null}
                {vehicleCategories.map((category) => (
                  <VehicleChoiceCard
                    key={category.code}
                    selected={categoryChoice === category.code}
                    title={category.label}
                    hint={category.hint}
                    icon={categoryIcon(category)}
                    onSelect={() => {
                      setCategoryChoice(category.code);
                      setError(null);
                    }}
                  />
                ))}
              </div>
            ) : vehicleScreen === "vehicle" ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm leading-6 text-gray-600">
                  {(vehicleCategories.find((item) => item.code === categoryChoice)?.label || "Vehicle")} — Pick the vehicle you will operate on GatiMitra
                </p>
                {vehicleTypes
                  .filter((type) => type.categoryCode === categoryChoice)
                  .sort((a, b) => a.sortOrder - b.sortOrder)
                  .map((type) => (
                    <div key={type.code} className="flex flex-col gap-2">
                      <VehicleChoiceCard
                        selected={vehicleChoice === type.code}
                        title={type.modelNames.length > 1 ? type.modelNames.slice(0, 2).join(", ") + (type.modelNames.length > 2 ? ".." : "") : type.modelNames[0] || type.label}
                        hint={vehicleDocsHint(type, vehicleDocuments)}
                        icon={vehicleIcon(type, vehicleCategories.find((item) => item.code === categoryChoice))}
                        onSelect={() => {
                          setVehicleChoice(type.code);
                          setVehicleModelLabel(type.modelNames.length > 1 ? "" : type.modelNames[0] || "");
                          setError(null);
                        }}
                      />
                      {vehicleChoice === type.code && type.modelNames.length > 1 ? (
                        <div className="flex flex-col gap-2 rounded-xl border border-gray-200 bg-gray-50 p-3">
                          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Select your vehicle</p>
                          {type.modelNames.map((model) => (
                            <button
                              key={model}
                              type="button"
                              onClick={() => setVehicleModelLabel(model)}
                              className={`rounded-xl border px-3 py-2 text-left text-sm ${vehicleModelLabel === model ? "border-purple-500 bg-white font-semibold text-purple-700" : "border-gray-200 bg-white text-gray-800"}`}
                            >
                              {model}
                            </button>
                          ))}
                          {vehicleModelLabel ? <p className="text-xs text-gray-600">Selected: {vehicleModelLabel}</p> : null}
                        </div>
                      ) : null}
                    </div>
                  ))}
                {vehicleChoice ? (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm leading-5 text-amber-900">
                    {(() => {
                      const type = vehicleTypes.find((item) => item.code === vehicleChoice);
                      const docs = vehicleDocsFor(type, vehicleDocuments);
                      if (!docs.length) return "No documents required for this vehicle.";
                      const labels = docs.map((doc) => doc.label);
                      const joined = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} & ${labels[labels.length - 1]}`;
                      return `Upload ${joined} (photo or PDF, max 5 MB).`;
                    })()}
                  </p>
                ) : null}
              </div>
            ) : vehicleScreen === "proof" ? (
              <div className="flex flex-col gap-4">
                <p className="text-sm leading-6 text-gray-600">
                  Upload {currentVehicleDoc?.label || "this document"}, same as the rider app.
                  {currentVehicleDoc?.optional ? " This document can be skipped." : ""}
                </p>
                {currentVehicleDoc?.requiresTextField ? (
                  <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                    {currentVehicleDoc.textFieldLabel || currentVehicleDoc.label}
                    <input
                      value={proofNumber}
                      placeholder={currentVehicleDoc.textFieldPlaceholder || ""}
                      onChange={(event) => setProofNumber(event.target.value)}
                      className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500"
                    />
                  </label>
                ) : null}
                <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                  {currentVehicleDoc?.label || "Document"} photo
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={(event) => setProofFile(event.target.files?.[0] ?? null)}
                  />
                </label>
                {savedProofs.includes(proofCode) && !proofFile ? (
                  <p className="text-sm text-emerald-700">Already uploaded. Continue to keep it, or choose a new file.</p>
                ) : null}
              </div>
            ) : step === 5 ? (
              <div className="flex flex-col gap-4">
                <p className="text-sm leading-6 text-gray-600">Capture a live selfie to verify identity, same as the rider app.</p>
                <SelfieUploadField
                  file={selfieFile}
                  saved={selfieSaved}
                  savedUrl={selfieUrl}
                  onFile={setSelfieFile}
                  onClear={() => {
                    setSelfieFile(null);
                    setSelfieSaved(false);
                    setSelfieUrl(null);
                  }}
                  onRemove={async () => {
                    if (selfieSaved && createdId) {
                      const json = await postStep({ step: "selfie-remove", riderId: createdId });
                      if (!json) return;
                    }
                    setSelfieFile(null);
                    setSelfieSaved(false);
                    setSelfieUrl(null);
                  }}
                />
              </div>
            ) : step === 6 || step === 7 ? (
              <div className="flex flex-col gap-3">
              {showDlSkip ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving || dlSkipped}
                    onClick={() => void skipOptionalVehicleDoc(
                      vehicleDocsFor(vehicleTypes.find((item) => item.code === vehicleChoice), vehicleDocuments).find(
                        (doc) => doc.code === "dl" || doc.code === "dl_front"
                      )?.code || "dl"
                    )}
                    className="text-sm font-semibold text-red-600 hover:text-red-700 disabled:hover:text-red-600"
                  >
                    {dlSkipped && (areaManagerSkips.dl || areaManagerSkips.dl_front) ? "Skipped by area manager" : dlSkipped ? "Skipped" : "Skip"}
                  </button>
                </div>
              ) : null}
              <VehicleDocFields
                kind={step === 6 ? "dl" : "rc"}
                value={step === 6 ? dlNumber : rcNumber}
                verified={step === 6 ? dlVerified : rcVerified}
                manual={step === 6 ? dlManual : rcManual}
                taken={step === 6 ? dlTaken : rcTaken}
                mode={(step === 6 ? dlOptions : rcOptions)?.mode ?? "hybrid"}
                saving={saving}
                details={step === 6 ? dlDetails : rcDetails}
                skipped={step === 6 && dlSkipped}
                nameMismatch={(step === 6 && dlManual) || (step === 7 && rcManual)}
                fileName={step === 6 ? dlPhoto?.name ?? null : rcPhoto?.name ?? null}
                onChange={(value) => {
                  if (step === 6) {
                    setDlNumber(value);
                    setDlManual(false);
                  } else {
                    setRcNumber(value);
                    setRcManual(false);
                  }
                }}
                onVerify={() => void verifyVehicleDoc(step === 6 ? "dl" : "rc")}
                onFile={(file) => (step === 6 ? setDlPhoto(file) : setRcPhoto(file))}
              />
              {step === 7 && (areaManagerSkips.dl || areaManagerSkips.dl_front) ? (
                <p className="text-sm font-medium text-red-600">Driving licence skipped by area manager</p>
              ) : null}
              </div>
            ) : step === 8 ? (
              <div className="flex flex-col gap-4">
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving || bankSkipped || bankLinked}
                    onClick={() => void skipBank()}
                    className="text-sm font-semibold text-red-600 hover:text-red-700 disabled:hover:text-red-600"
                  >
                    {bankSkipped ? "Skipped by area manager" : "Skip"}
                  </button>
                </div>
                {bankLinked ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-800">
                    <p className="font-semibold">Bank account already linked</p>
                    <p className="mt-1">{bankName || "Bank"}{bankIfsc ? ` · ${bankIfsc}` : ""}</p>
                  </div>
                ) : (
                  <>
                    <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                      Account holder name
                      <input value={name} readOnly className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-3 text-sm font-normal text-gray-700" placeholder="As per Aadhaar" />
                    </label>
                    <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                      Account number
                      <input
                        value={bankAccount}
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder="1234567890"
                        onChange={(event) => {
                          setBankAccount(event.target.value.replace(/\D/g, "").slice(0, 18));
                          setBankVerified(false);
                          setBankManual(false);
                          setBankDetails([]);
                        }}
                        className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                      />
                    </label>
                    <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                      IFSC code
                      <input
                        value={bankIfsc}
                        autoComplete="off"
                        placeholder="SBIN0001234"
                        onChange={(event) => {
                          setBankIfsc(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 11));
                          setBankVerified(false);
                          setBankManual(false);
                          setBankDetails([]);
                        }}
                        className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal uppercase text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                      />
                    </label>
                    {(bankOptions?.mode ?? "hybrid") !== "manual" && (bankOptions?.mode ?? "hybrid") !== "disabled" && !bankVerified ? (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void verifyBank()}
                        className="inline-flex items-center justify-center rounded-xl bg-[#22a745] px-4 py-3 text-sm font-semibold text-white hover:bg-[#1b8a38] disabled:opacity-60"
                      >
                        Verify instantly
                      </button>
                    ) : null}
                    {bankVerified && bankDetails.length > 0 ? (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3">
                        <p className="text-sm font-semibold text-emerald-800">Bank account is valid</p>
                        <dl className="mt-3 flex flex-col gap-2">
                          {bankDetails.map((row) => (
                            <div key={row.label} className="flex items-start justify-between gap-3">
                              <dt className="text-xs font-semibold text-emerald-700">{row.label}</dt>
                              <dd className="max-w-[62%] text-right text-sm text-gray-900">{row.value}</dd>
                            </div>
                          ))}
                        </dl>
                        <p className="mt-2 text-sm text-emerald-800">Verified. Continue to save it for payouts.</p>
                      </div>
                    ) : null}
                    {((bankOptions?.mode === "manual" || bankOptions?.mode === "disabled") || bankManual) && !bankVerified ? (
                      <>
                        <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                          Confirm account number
                          <input
                            value={bankConfirm}
                            inputMode="numeric"
                            placeholder="1234567890"
                            onChange={(event) => setBankConfirm(event.target.value.replace(/\D/g, "").slice(0, 18))}
                            className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                          />
                        </label>
                        <label className="flex flex-col gap-2 text-sm font-semibold text-gray-800">
                          Bank name
                          <input
                            value={bankName}
                            placeholder="e.g. State Bank of India"
                            onChange={(event) => setBankName(event.target.value)}
                            className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-3 text-sm font-normal text-gray-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/25"
                          />
                        </label>
                      </>
                    ) : null}
                  </>
                )}
                <p className={`text-sm leading-6 ${bankSkipped ? "font-medium text-red-600" : "text-gray-600"}`}>
                  {bankLinked
                    ? "Bank account already linked. Continue to the next step."
                    : bankSkipped
                      ? "Bank skipped by area manager. Continue, or enter the account if you want to verify it."
                      : "Enter account number and IFSC and verify instantly. Same name as Aadhaar works best. Or skip and add later from Earnings."}
                </p>
              </div>
            ) : (
              <PaymentStep fee={paymentFee} paid={paymentCompleted} services={paymentServices} />
            )}

            {error && !(step === 6 && dlSkipped && !dlNumber.trim() && error === "Enter a valid driving licence number") ? (
              <p className="rounded-lg bg-red-50 px-3 py-2.5 text-sm leading-5 text-red-700">{error}</p>
            ) : null}
              </div>
            </div>

            <footer className="rider-register-controls flex items-center justify-between gap-3 border-t border-gray-200 bg-white px-5 py-4">
              <button
                type="button"
                onClick={() => goBackFromRegistration()}
                className="rounded-xl px-3 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-100"
              >
                {finished || step === 1 ? "Close" : "Back"}
              </button>
              {finished ? (
                <button
                  type="button"
                  onClick={() => startNewRiderRegistration()}
                  className="rounded-xl bg-purple-600 px-5 py-3 text-sm font-semibold text-white hover:bg-purple-700"
                >
                  Register new rider
                </button>
              ) : (
                <div className="flex items-center gap-2">
                {currentVehicleDoc?.optional ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void skipOptionalVehicleDoc(currentVehicleDoc.code)}
                    className="rounded-xl px-3 py-3 text-sm font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-60"
                  >
                    Skip
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (showingVehicle && vehicleScreen === "category") void nextFromVehicleCategory();
                    else if (showingVehicle && vehicleScreen === "vehicle") void nextFromVehicleChoice();
                    else if (showingVehicle && vehicleScreen === "proof") void nextFromProof();
                    else if (step === 1) nextFromMobile();
                    else if (step === 2) nextFromLocation();
                    else if (step === 3) nextFromAadhaar();
                    else if (step === 4 || step === 5) void nextFromPan();
                    else if (step === 6) void nextFromVehicleDoc("dl");
                    else if (step === 7) void nextFromVehicleDoc("rc");
                    else if (step === 8) void nextFromBank();
                    else void nextFromPayment();
                  }}
                  disabled={saving || continueBlocked}
                  className="rounded-xl bg-purple-600 px-5 py-3 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-60"
                >
                  {saving
                    ? "Saving…"
                    : step === 9 && !paymentCompleted
                        ? `Pay ₹${rupeesFromPaise(paymentFee?.totalPaise ?? 0)} · Complete onboarding`
                        : "Continue"}
                </button>
                </div>
              )}
            </footer>
          </div>
        </div>
      ) : null}
    </>
  );
}
