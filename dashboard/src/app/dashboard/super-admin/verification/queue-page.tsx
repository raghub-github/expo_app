"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import useSWR, { mutate } from "swr";
import { ExternalLink, Clock, Zap, Loader2, RefreshCw, Search } from "lucide-react";
import { VerificationIntroBanner } from "./VerificationIntroBanner";

type Row = {
  review_id: number;
  request_id: number;
  reason: string;
  state: "queued" | "in_review" | "resolved" | "escalated" | "expired";
  assigned_to: number | null;
  created_at: string;
  verification_id: string;
  document_kind: string;
  subject_id: number;
  subject_type: string;
  status: string;
  status_reason: string | null;
  confidence: string | null;
  business_identifier: string | null;
  verified_data: unknown;
  provider: string;
  provider_reference: string | null;
  queue_key: string;
  source: "manual_review" | "document";
  subject_name: string | null;
  subject_code: string | null;
  document_label: string;
  detail_href: string;
};

const fetcher = async (url: string) => {
  const res = await fetch(url, { credentials: "include", cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.success === false) {
    throw new Error(String(json?.error || `Could not load queue (${res.status})`));
  }
  return json as { rows: Row[] };
};

function maskIdentifier(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length <= 4) return trimmed;
  return `${"•".repeat(Math.min(6, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * Shared queue table for rider + merchant verification manual reviews.
 * The page-level wrappers just pass different `subjectType` and header text.
 */
export default function VerificationQueuePage(props: {
  title: string;
  intro: string;
  subjectType: "rider" | "merchant_store";
  detailHref: (subjectId: number) => string;
}) {
  const url = `/api/super-admin/verification/queue?subjectType=${props.subjectType}`;
  const { data, error, isLoading, isValidating } = useSWR<{ rows: Row[] }>(url, fetcher, {
    refreshInterval: 15_000,
  });
  const [busy, setBusy] = useState<number | null>(null);
  const [openRow, setOpenRow] = useState<Row | null>(null);
  const [notes, setNotes] = useState("");
  const [query, setQuery] = useState("");

  // ── Agent-triggered electronic verification (same Cashfree path as auto) ──
  const EV_SUPPORTED = new Set(["pan", "gstin", "bank_account", "driving_licence", "vehicle_rc", "ifsc"]);
  type EvResult =
    | { state: "verified"; data: Record<string, unknown> }
    | { state: "rejected"; reason: string }
    | { state: "error"; message: string };
  const [evForm, setEvForm] = useState<Record<string, string>>({});
  const [evBusy, setEvBusy] = useState(false);
  const [evResult, setEvResult] = useState<EvResult | null>(null);

  useEffect(() => {
    // Prefill the doc number from the request's business identifier.
    setEvResult(null);
    setEvForm(openRow?.business_identifier ? { number: openRow.business_identifier } : {});
  }, [openRow?.review_id]);

  async function runElectronicVerify(row: Row): Promise<void> {
    setEvBusy(true);
    setEvResult(null);
    try {
      const f = (k: string) => (evForm[k] ?? "").trim();
      const common = { subjectType: row.subject_type, subjectId: row.subject_id, docKind: row.document_kind };
      const body: Record<string, unknown> =
        row.document_kind === "pan"
          ? { ...common, pan: f("number").toUpperCase(), name: f("name") }
          : row.document_kind === "gstin"
            ? { ...common, gstin: f("number").toUpperCase(), businessName: f("name") || undefined }
            : row.document_kind === "bank_account"
              ? { ...common, bankAccount: f("number").replace(/\D/g, ""), ifsc: f("ifsc").toUpperCase(), name: f("name") || undefined }
              : row.document_kind === "driving_licence"
                ? { ...common, dlNumber: f("number").toUpperCase(), dob: f("dob") }
                : row.document_kind === "vehicle_rc"
                  ? { ...common, vehicleNumber: f("number").toUpperCase() }
                  : { ...common, ifsc: f("number").toUpperCase() };

      const res = await fetch("/api/super-admin/verification/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d?.success) {
        setEvResult({ state: "error", message: String(d?.error ?? `HTTP ${res.status}`) });
        return;
      }
      const o = (d.outcome ?? {}) as {
        kind?: string; status?: string; status_reason?: string;
        verified_data?: Record<string, unknown>; reason?: string; detail?: string | null;
      };
      if (o.kind === "auto" && o.status === "verified") {
        setEvResult({ state: "verified", data: o.verified_data ?? {} });
      } else if (o.kind === "auto") {
        setEvResult({ state: "rejected", reason: o.status_reason || o.status || "rejected" });
      } else {
        // kind manual → provider error / policy filtered; show the real detail.
        setEvResult({ state: "error", message: o.detail || o.reason || "Provider unavailable." });
      }
    } catch (e) {
      setEvResult({ state: "error", message: e instanceof Error ? e.message : "Request failed" });
    } finally {
      setEvBusy(false);
    }
  }

  const evField = (key: string, label: string, placeholder: string) => (
    <div>
      <label className="mb-0.5 block text-[11px] font-medium text-slate-500">{label}</label>
      <input
        value={evForm[key] ?? ""}
        onChange={(e) => setEvForm((p) => ({ ...p, [key]: e.target.value }))}
        placeholder={placeholder}
        className="w-full rounded-md border border-slate-200 px-2 py-1.5 font-mono text-xs"
      />
    </div>
  );

  async function assign(row: Row): Promise<void> {
    setBusy(row.review_id);
    try {
      await fetch("/api/super-admin/verification/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "assign", reviewId: row.review_id }),
      });
      await mutate(url);
    } finally { setBusy(null); }
  }

  async function resolve(row: Row, decision: "verified" | "rejected" | "overridden"): Promise<void> {
    if (!confirm(`Mark verification ${row.verification_id} as ${decision}?`)) return;
    setBusy(row.review_id);
    try {
      const res = await fetch("/api/super-admin/verification/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "resolve", reviewId: row.review_id, decision, notes: notes.trim() || null }),
      });
      if (!res.ok) alert("Resolve failed");
      else { setOpenRow(null); setNotes(""); await mutate(url); }
    } finally { setBusy(null); }
  }

  const rows = data?.rows ?? [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      [row.subject_name, row.subject_code, row.document_label, row.document_kind, row.business_identifier, String(row.subject_id)]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q))
    );
  }, [query, rows]);

  return (
    <div className="w-full max-w-full space-y-4 overflow-x-hidden">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void mutate(url)}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isValidating ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
      <VerificationIntroBanner>{props.intro}</VerificationIntroBanner>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
          <div className="text-xs text-slate-500">Waiting</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">{isLoading ? "—" : rows.length}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
          <div className="text-xs text-slate-500">Needs review</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">
            {isLoading ? "—" : rows.filter((row) => row.state === "queued" || row.source === "document").length}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
          <div className="text-xs text-slate-500">Oldest wait</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">
            {isLoading || rows.length === 0 ? "—" : ago(rows[0]!.created_at)}
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, mobile, store, or document"
            className="h-8 w-full bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400"
          />
        </div>
        {error ? (
          <div className="px-4 py-8 text-center text-sm text-rose-700">
            {error instanceof Error ? error.message : "Could not load queue"}
          </div>
        ) : null}
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5">Subject</th>
              <th className="px-4 py-2.5">Document</th>
              <th className="px-4 py-2.5">Source</th>
              <th className="px-4 py-2.5">Reason</th>
              <th className="px-4 py-2.5">Waiting</th>
              <th className="px-4 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((r) => (
              <tr key={r.queue_key || `${r.source}-${r.review_id}-${r.document_kind}`} className="hover:bg-slate-50/80">
                <td className="px-4 py-3">
                  <Link href={r.detail_href || props.detailHref(r.subject_id)} className="font-medium text-slate-900 hover:text-teal-700">
                    {r.subject_name || `#${r.subject_id}`}
                  </Link>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {r.subject_code || `#${r.subject_id}`}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="font-medium text-slate-800">{r.document_label || r.document_kind}</div>
                  {maskIdentifier(r.business_identifier) ? (
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">{maskIdentifier(r.business_identifier)}</div>
                  ) : null}
                </td>
                <td className="px-4 py-3">
                  <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                    {r.source === "document" ? "Uploaded" : r.reason === "policy_requires_review" ? "Manual" : "Auto → review"}
                  </span>
                  <div className="mt-0.5 text-[10px] text-slate-400">{r.provider}</div>
                </td>
                <td className="px-4 py-3">
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
                    {r.reason === "document_pending" ? "Pending review" : r.reason === "manual_review" ? "Manual review" : r.reason}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-500">
                  <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{r.created_at ? ago(r.created_at) : "—"}</span>
                </td>
                <td className="px-4 py-3 text-right whitespace-nowrap">
                  {r.source === "manual_review" && r.state === "queued" ? (
                    <button
                      type="button"
                      disabled={busy === r.review_id}
                      onClick={() => assign(r)}
                      className="cursor-pointer rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >Take</button>
                  ) : null}
                  {r.source === "manual_review" ? (
                    <button
                      type="button"
                      onClick={() => { setOpenRow(r); setNotes(""); }}
                      className="ml-1 cursor-pointer rounded-md bg-slate-900 px-2.5 py-1 text-xs text-white hover:bg-slate-800"
                    >Review</button>
                  ) : (
                    <Link
                      href={r.detail_href || props.detailHref(r.subject_id)}
                      className="ml-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs text-white hover:bg-slate-800"
                    >
                      Review <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                </td>
              </tr>
            ))}
            {!isLoading && !error && filtered.length === 0 ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">{query ? "No matching documents." : "Queue is empty. All caught up."}</td></tr>
            ) : null}
            {isLoading ? (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">Loading queue…</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {/* Review drawer */}
      {openRow ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 md:items-center">
          <div className="w-full max-w-2xl rounded-t-xl bg-white p-5 shadow-xl md:rounded-xl">
            <div className="mb-2 flex items-start justify-between">
              <div>
                <div className="text-xs uppercase tracking-wide text-slate-500">Review</div>
                <h3 className="text-lg font-semibold text-slate-900">
                  {openRow.document_kind} · subject #{openRow.subject_id}
                </h3>
              </div>
              <button onClick={() => setOpenRow(null)} className="text-slate-400 hover:text-slate-600">&times;</button>
            </div>

            <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-100 bg-slate-50 p-3 text-xs">
              <div>
                <div className="text-slate-500">Verification ID</div>
                <div className="font-mono text-slate-800">{openRow.verification_id}</div>
              </div>
              <div>
                <div className="text-slate-500">Provider</div>
                <div className="font-mono text-slate-800">{openRow.provider}</div>
              </div>
              <div>
                <div className="text-slate-500">Status</div>
                <div className="text-slate-800">{openRow.status}</div>
              </div>
              <div>
                <div className="text-slate-500">Confidence</div>
                <div className="text-slate-800">{openRow.confidence ?? "—"}</div>
              </div>
              {openRow.business_identifier ? (
                <div className="col-span-2">
                  <div className="text-slate-500">Business identifier</div>
                  <div className="font-mono text-slate-800">{openRow.business_identifier}</div>
                </div>
              ) : null}
              {openRow.status_reason ? (
                <div className="col-span-2">
                  <div className="text-slate-500">Reason</div>
                  <div className="text-rose-700">{openRow.status_reason}</div>
                </div>
              ) : null}
            </div>

            {openRow.verified_data ? (
              <details className="mt-3 rounded-md border border-slate-100 p-3">
                <summary className="cursor-pointer text-xs font-medium text-slate-700">Provider payload</summary>
                <pre className="mt-2 max-h-64 overflow-auto rounded bg-slate-900 p-2 text-[11px] text-slate-100">
                  {JSON.stringify(openRow.verified_data, null, 2)}
                </pre>
              </details>
            ) : null}

            {/* Agent electronic verification — run the same Cashfree check the
                auto path uses, with the agent entering/correcting the details. */}
            {EV_SUPPORTED.has(openRow.document_kind) ? (
              <div className="mt-3 rounded-md border border-indigo-100 bg-indigo-50/50 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-indigo-800">
                  <Zap className="h-3.5 w-3.5" /> Electronic verification (Cashfree)
                </div>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                  {evField(
                    "number",
                    openRow.document_kind === "pan" ? "PAN number" :
                    openRow.document_kind === "gstin" ? "GSTIN" :
                    openRow.document_kind === "bank_account" ? "Account number" :
                    openRow.document_kind === "driving_licence" ? "DL number" :
                    openRow.document_kind === "vehicle_rc" ? "Vehicle number" : "IFSC",
                    "Document number",
                  )}
                  {openRow.document_kind === "pan" ? evField("name", "Name as on PAN", "Full name") : null}
                  {openRow.document_kind === "gstin" ? evField("name", "Business name (optional)", "Registered business") : null}
                  {openRow.document_kind === "bank_account" ? evField("ifsc", "IFSC", "SBIN0001234") : null}
                  {openRow.document_kind === "bank_account" ? evField("name", "Holder name (optional)", "Account holder") : null}
                  {openRow.document_kind === "driving_licence" ? evField("dob", "DOB (YYYY-MM-DD)", "1990-01-31") : null}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    onClick={() => runElectronicVerify(openRow)}
                    disabled={evBusy || !(evForm.number ?? "").trim()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {evBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                    {evBusy ? "Verifying…" : "Run verification"}
                  </button>
                  <span className="text-[11px] text-slate-500">
                    Records a fresh attempt with full audit trail.
                  </span>
                </div>
                {evResult?.state === "verified" ? (
                  <div className="mt-2 rounded-md border border-emerald-200 bg-emerald-50 p-2">
                    <div className="text-xs font-semibold text-emerald-800">✓ Provider verified this document</div>
                    <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-0.5 md:grid-cols-2">
                      {Object.entries(evResult.data)
                        .filter(([, v]) => v != null && typeof v !== "object")
                        .slice(0, 8)
                        .map(([k, v]) => (
                          <div key={k} className="flex gap-1 text-[11px]">
                            <dt className="text-emerald-700">{k}:</dt>
                            <dd className="font-medium text-emerald-900">{String(v)}</dd>
                          </div>
                        ))}
                    </dl>
                    <div className="mt-1 text-[11px] text-emerald-700">
                      Use <b>Verify</b> below to resolve this review.
                    </div>
                  </div>
                ) : null}
                {evResult?.state === "rejected" ? (
                  <div className="mt-2 rounded-md border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">
                    <b>Provider rejected:</b> {evResult.reason}
                  </div>
                ) : null}
                {evResult?.state === "error" ? (
                  <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                    <b>Could not verify:</b> {evResult.message}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="mt-3">
              <label className="mb-1 block text-xs font-medium text-slate-600">Notes (visible in audit log & timeline)</label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                className="w-full rounded-md border border-slate-200 p-2 text-sm"
                placeholder="e.g. Matches uploaded document; PAN format valid."
              />
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <a
                href={props.detailHref(openRow.subject_id)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
              >Open profile</a>
              <button
                onClick={() => resolve(openRow, "rejected")}
                disabled={busy === openRow.review_id}
                className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-sm font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
              >Reject</button>
              <button
                onClick={() => resolve(openRow, "overridden")}
                disabled={busy === openRow.review_id}
                className="rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              >Override</button>
              <button
                onClick={() => resolve(openRow, "verified")}
                disabled={busy === openRow.review_id}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >Verify</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
