"use client";

import React, { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  navigateDigilockerPopup,
  openDigilockerLoadingPopup,
} from "@/components/onboarding/DigilockerConsentSheet";
import {
  electronicDocKindForPrefix,
  isElectronicVerifyMode,
  friendlyLaterAddVerifyError,
  laterAddNumberFormatError,
  type MerchantDocVerifyMode,
  type MerchantDocVerifyState,
} from "@/lib/merchants/merchant-doc-verify-mode";
import {
  fetchMerchantDocumentsRow,
  pollDashboardAadhaarStatus,
  postDashboardDocVerify,
} from "@/lib/merchants/later-add-doc-verify";

type Props = {
  storeId: number;
  prefix: string;
  label: string;
  number: string;
  mode: MerchantDocVerifyMode;
  documents: Record<string, unknown>;
  onDocumentsChange: (next: Record<string, unknown>) => void;
  onStateChange?: (state: MerchantDocVerifyState) => void;
};

export function LaterAddDocVerifyPanel({
  storeId,
  prefix,
  label,
  number,
  mode,
  documents,
  onDocumentsChange,
  onStateChange,
}: Props) {
  const docKind = electronicDocKindForPrefix(prefix);
  const [state, setState] = useState<MerchantDocVerifyState>("idle");
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const popupRef = useRef<Window | null>(null);

  const setVerifyState = (next: MerchantDocVerifyState, nextError?: string | null) => {
    setState(next);
    setError(nextError ?? null);
    onStateChange?.(next);
  };

  useEffect(
    () => () => {
      if (pollRef.current) clearInterval(pollRef.current);
    },
    []
  );

  // Reset when the typed number changes so a corrected GSTIN can be retried. Local state is
  // adjusted during render (no extra effect pass); the parent is told from an effect.
  const [stateForNumber, setStateForNumber] = useState(number);
  if (stateForNumber !== number) {
    setStateForNumber(number);
    setState("idle");
    setError(null);
  }
  useEffect(() => {
    onStateChange?.("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [number]);

  if (!docKind || !isElectronicVerifyMode(mode) || mode === "disabled") return null;

  const formatError = laterAddNumberFormatError(prefix, number);
  const verifyLabel =
    docKind === "gstin" ? "Verify GSTIN" : docKind === "aadhaar" ? "Verify with DigiLocker" : "Verify PAN";

  const applyVerified = async (fallbackNumber: string) => {
    const row = await fetchMerchantDocumentsRow(storeId);
    if (row) {
      onDocumentsChange({ ...documents, ...row });
    } else {
      onDocumentsChange({
        ...documents,
        [`${prefix}_document_number`]: fallbackNumber,
        [`${prefix}_is_verified`]: true,
      });
    }
    setVerifyState("verified");
    toast.success(`${label} verified`);
  };

  const startAadhaarPoll = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    const startedAt = Date.now();
    const tick = async () => {
      const polled = await pollDashboardAadhaarStatus(storeId);
      if (!polled.verified) return;
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      if (popupRef.current && !popupRef.current.closed) {
        try {
          popupRef.current.close();
        } catch {
          /* ignore */
        }
      }
      popupRef.current = null;
      await applyVerified(number.replace(/\D/g, ""));
    };
    void tick();
    pollRef.current = setInterval(() => {
      if (Date.now() - startedAt > 3 * 60_000) {
        if (pollRef.current) clearInterval(pollRef.current);
        pollRef.current = null;
        setVerifyState("failed", "DigiLocker verification timed out. You can upload images instead.");
        return;
      }
      void tick();
    }, 2_500);
  };

  const verifyNow = async () => {
    if (formatError) {
      toast.error(formatError);
      return;
    }
    setVerifyState("verifying");
    try {
      if (docKind === "aadhaar") {
        popupRef.current = openDigilockerLoadingPopup();
      }
      const result = await postDashboardDocVerify({
        storeInternalId: storeId,
        docKind,
        pan: number.trim().toUpperCase(),
        gstin: number.trim().toUpperCase(),
      });
      if (result.outcome === "verified") {
        if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
        popupRef.current = null;
        await applyVerified(number.trim().toUpperCase());
        return;
      }
      if (result.outcome === "digilocker") {
        popupRef.current = navigateDigilockerPopup(popupRef.current, result.url);
        startAadhaarPoll();
        return;
      }
      if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
      popupRef.current = null;
      if (result.outcome === "manual") {
        setVerifyState("manual");
        toast.message(`${label} queued for manual verification. Upload the file if you have it.`);
        return;
      }
      const message = friendlyLaterAddVerifyError(prefix, result.error);
      setVerifyState("failed", message);
      toast.error(message);
    } catch {
      if (popupRef.current && !popupRef.current.closed) popupRef.current.close();
      popupRef.current = null;
      setVerifyState("failed", "Verification service is temporarily unavailable.");
      toast.error("Verification failed");
    }
  };

  return (
    <div className="mt-3 space-y-2">
      {state !== "verified" ? (
        <button
          type="button"
          onClick={() => void verifyNow()}
          disabled={state === "verifying" || !!formatError}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {state === "verifying" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          {state === "verifying"
            ? docKind === "aadhaar"
              ? "Starting DigiLocker…"
              : "Verifying…"
            : verifyLabel}
        </button>
      ) : (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] font-semibold text-emerald-800">
          {label} verified automatically
        </p>
      )}
      {state === "failed" ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
          {error || `${label} verification failed.`}
          {mode === "hybrid" ? " You can upload the document instead." : " You can retry or upload if verification stays unavailable."}
        </p>
      ) : null}
      {state === "manual" ? (
        <p className="text-[12px] text-slate-500">
          {label} queued for manual verification. Upload the file below to speed it up.
        </p>
      ) : null}
      {formatError && number.trim() ? (
        <p className="text-[12px] text-rose-600">{formatError}</p>
      ) : null}
      {mode === "hybrid" && state === "idle" && !(number.trim() && formatError) ? (
        <p className="text-[12px] text-slate-500">
          Verify the number first. If automatic verification fails, file upload appears as the fallback.
        </p>
      ) : null}
      {mode === "hybrid" && state === "idle" && number.trim() && formatError ? (
        <p className="text-[12px] text-slate-500">
          Fix the number format to enable verify. If automatic verification fails, file upload appears as the fallback.
        </p>
      ) : null}
      {mode === "auto" && state === "idle" ? (
        <p className="text-[12px] text-slate-500">Automatic verification is required for this document.</p>
      ) : null}
    </div>
  );
}
