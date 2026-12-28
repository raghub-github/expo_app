import "server-only";
import { getSql } from "@/lib/db/client";
import {
  isAwaitingManualReview,
  labelForDocType,
} from "@/lib/rider-document-verification-pipeline";

/** Row shape sent to the queue UI. Comes from JOIN of manual_reviews + requests. */
export type QueueRow = {
  review_id: number;
  request_id: number;
  reason: string;
  state: "queued" | "in_review" | "resolved" | "escalated" | "expired";
  assigned_to: number | null;
  created_at: string;
  verification_id: string;
  document_kind: string;
  subject_type: string;
  subject_id: number;
  status: string;
  status_reason: string | null;
  confidence: string | null;
  business_identifier: string | null;
  verified_data: unknown;
  provider: string;
  provider_reference: string | null;
  /** Stable row key. Manual reviews use the review id; document rows use a doc key. */
  queue_key: string;
  source: "manual_review" | "document";
  subject_name: string | null;
  subject_code: string | null;
  document_label: string;
  detail_href: string;
};

const MERCHANT_DOC_KINDS = [
  "pan",
  "gst",
  "aadhaar",
  "fssai",
  "trade_license",
  "drug_license",
  "shop_establishment",
  "udyam",
  "pharmacist_certificate",
  "pharmacy_council_registration",
  "bank_proof",
  "other",
] as const;

function merchantDocLabel(kind: string): string {
  const labels: Record<string, string> = {
    pan: "PAN",
    gst: "GST",
    aadhaar: "Aadhaar",
    fssai: "FSSAI",
    trade_license: "Trade licence",
    drug_license: "Drug licence",
    shop_establishment: "Shop establishment",
    udyam: "Udyam",
    pharmacist_certificate: "Pharmacist certificate",
    pharmacy_council_registration: "Pharmacy council",
    bank_proof: "Bank proof",
    other: "Other document",
  };
  return labels[kind] ?? kind.replace(/_/g, " ");
}

function usableUpload(url: unknown): boolean {
  const value = String(url ?? "").trim();
  if (!value) return false;
  const lower = value.toLowerCase();
  if (lower === "pending" || lower.endsWith("/pending")) return false;
  if (lower.startsWith("placeholder") || lower === "n/a") return false;
  return true;
}

export async function listQueue(subjectType: string, includeResolved = false): Promise<QueueRow[]> {
  const sql = getSql();
  const reviews = (await sql`
    SELECT m.id AS review_id, m.request_id, m.reason, m.state::text, m.assigned_to, m.created_at,
           r.verification_id, r.document_kind::text, r.subject_type::text, r.subject_id,
           r.status::text, r.status_reason, r.confidence::text, r.business_identifier,
           NULL::jsonb AS verified_data, r.provider::text, r.provider_reference
      FROM public.verification_manual_reviews m
      JOIN public.verification_requests r ON r.id = m.request_id
     WHERE r.subject_type = ${subjectType}::verification_subject_kind
       AND (${includeResolved ? 1 : 0} = 1 OR m.state IN ('queued','in_review'))
     ORDER BY m.created_at ASC
     LIMIT 200
  `) as unknown as Array<Record<string, unknown>>;

  const reviewRows: QueueRow[] = reviews.map((row) => {
    const subjectId = Number(row.subject_id) || 0;
    const kind = String(row.document_kind ?? "");
    return {
      review_id: Number(row.review_id) || 0,
      request_id: Number(row.request_id) || 0,
      reason: String(row.reason ?? "manual_review"),
      state: (String(row.state ?? "queued") as QueueRow["state"]),
      assigned_to: row.assigned_to == null ? null : Number(row.assigned_to),
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
      verification_id: String(row.verification_id ?? ""),
      document_kind: kind,
      subject_id: subjectId,
      subject_type: String(row.subject_type ?? subjectType),
      status: String(row.status ?? ""),
      status_reason: row.status_reason == null ? null : String(row.status_reason),
      confidence: row.confidence == null ? null : String(row.confidence),
      business_identifier: row.business_identifier == null ? null : String(row.business_identifier),
      verified_data: row.verified_data ?? null,
      provider: String(row.provider ?? ""),
      provider_reference: row.provider_reference == null ? null : String(row.provider_reference),
      queue_key: `review-${row.review_id}`,
      source: "manual_review",
      subject_name: null,
      subject_code: null,
      document_label: labelForDocType(kind),
      detail_href:
        subjectType === "rider"
          ? `/dashboard/riders/${subjectId}/onboarding`
          : `/dashboard/merchants/verifications?storeId=${subjectId}&portal=admin`,
    };
  });

  const documentRows =
    subjectType === "rider" ? await listPendingRiderDocuments() : await listPendingMerchantDocuments();

  const seen = new Set(
    reviewRows.map((row) => `${row.subject_id}:${row.document_kind.toLowerCase()}`)
  );
  const merged = [
    ...reviewRows,
    ...documentRows.filter((row) => !seen.has(`${row.subject_id}:${row.document_kind.toLowerCase()}`)),
  ];
  merged.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  return merged.slice(0, 200);
}

async function listPendingRiderDocuments(): Promise<QueueRow[]> {
  const sql = getSql();
  const rows = (await sql`
    SELECT d.id, d.rider_id, r.name, r.mobile, d.doc_type::text AS doc_type,
           d.verified, d.verification_status::text AS verification_status,
           d.verification_method::text AS verification_method, d.requires_manual_review,
           d.file_url, d.r2_key, d.doc_number, d.rejected_reason, d.vehicle_id,
           d.created_at, d.updated_at, d.last_verification_id
      FROM public.rider_documents d
      JOIN public.riders r ON r.id = d.rider_id
     WHERE COALESCE(d.verified, false) = false
       AND COALESCE(d.verification_status::text, 'pending') NOT IN ('approved', 'auto_verified', 'rejected')
     ORDER BY d.created_at ASC
     LIMIT 400
  `) as unknown as Array<Record<string, unknown>>;

  return rows
    .filter((row) =>
      isAwaitingManualReview({
        id: Number(row.id),
        riderId: Number(row.rider_id),
        docType: String(row.doc_type ?? ""),
        verified: row.verified === true,
        verificationStatus: row.verification_status == null ? null : String(row.verification_status),
        verificationMethod: row.verification_method == null ? null : String(row.verification_method),
        requiresManualReview: row.requires_manual_review === true,
        fileUrl: row.file_url == null ? null : String(row.file_url),
        r2Key: row.r2_key == null ? null : String(row.r2_key),
        docNumber: row.doc_number == null ? null : String(row.doc_number),
        vehicleId: row.vehicle_id == null ? null : Number(row.vehicle_id),
        rejectedReason: row.rejected_reason == null ? null : String(row.rejected_reason),
      })
    )
    .map((row) => {
      const riderId = Number(row.rider_id) || 0;
      const kind = String(row.doc_type ?? "");
      const created = row.updated_at ?? row.created_at;
      return {
        review_id: 0,
        request_id: 0,
        reason: row.requires_manual_review === true ? "manual_review" : "document_pending",
        state: "queued" as const,
        assigned_to: null,
        created_at: created instanceof Date ? created.toISOString() : String(created ?? ""),
        verification_id: row.last_verification_id == null ? "" : String(row.last_verification_id),
        document_kind: kind,
        subject_id: riderId,
        subject_type: "rider",
        status: String(row.verification_status ?? "pending"),
        status_reason: null,
        confidence: null,
        business_identifier: row.doc_number == null ? null : String(row.doc_number),
        verified_data: null,
        provider: String(row.verification_method ?? "manual"),
        provider_reference: null,
        queue_key: `rider-doc-${row.id}`,
        source: "document" as const,
        subject_name: row.name == null ? null : String(row.name),
        subject_code: row.mobile == null ? null : String(row.mobile),
        document_label: labelForDocType(kind),
        detail_href: `/dashboard/riders/${riderId}/onboarding`,
      };
    });
}

async function listPendingMerchantDocuments(): Promise<QueueRow[]> {
  const sql = getSql();
  const rows = (await sql`
    SELECT d.*, s.store_name, s.store_display_name, s.store_id AS store_code, s.owner_full_name
      FROM public.merchant_store_documents d
      JOIN public.merchant_stores s ON s.id = d.store_id
     ORDER BY d.updated_at ASC NULLS LAST
     LIMIT 400
  `) as unknown as Array<Record<string, unknown>>;

  const pending: QueueRow[] = [];
  for (const row of rows) {
    const storeId = Number(row.store_id) || 0;
    for (const kind of MERCHANT_DOC_KINDS) {
      const url = row[`${kind}_document_url`];
      const verified = row[`${kind}_is_verified`] === true;
      const rejected = String(row[`${kind}_rejection_reason`] ?? "").trim();
      if (!usableUpload(url) || verified || rejected) continue;
      const updated = row[`${kind}_updated_at`] ?? row[`${kind}_created_at`] ?? row.updated_at ?? row.created_at;
      pending.push({
        review_id: 0,
        request_id: 0,
        reason: "document_pending",
        state: "queued",
        assigned_to: null,
        created_at: updated instanceof Date ? updated.toISOString() : String(updated ?? ""),
        verification_id: row.last_verification_id == null ? "" : String(row.last_verification_id),
        document_kind: kind,
        subject_id: storeId,
        subject_type: "merchant_store",
        status: "pending",
        status_reason: null,
        confidence: null,
        business_identifier:
          row[`${kind}_document_number`] == null ? null : String(row[`${kind}_document_number`]),
        verified_data: null,
        provider: String(row[`${kind}_verification_method`] ?? "upload"),
        provider_reference: null,
        queue_key: `merchant-doc-${storeId}-${kind}`,
        source: "document",
        subject_name:
          (row.store_display_name == null ? null : String(row.store_display_name)) ||
          (row.store_name == null ? null : String(row.store_name)),
        subject_code: row.store_code == null ? null : String(row.store_code),
        document_label: merchantDocLabel(kind),
        detail_href: `/dashboard/merchants/verifications?storeId=${storeId}&portal=admin`,
      });
    }
  }
  return pending;
}

/** Assign a review to the given agent (system_user id). Idempotent. */
export async function assignReview(reviewId: number, agentId: number): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE public.verification_manual_reviews
       SET assigned_to = ${agentId},
           assigned_at = NOW(),
           state = CASE WHEN state = 'queued' THEN 'in_review'::verification_manual_review_state ELSE state END,
           updated_at = NOW()
     WHERE id = ${reviewId}
  `;
}

/** Resolve a review with a final decision and mirror it to the underlying request. */
export async function resolveReview(
  reviewId: number,
  decision: "verified" | "rejected" | "overridden",
  notes: string | null,
  actorId: number,
  ip: string | null,
  ua: string | null,
): Promise<void> {
  const sql = getSql();
  const before = (await sql`
    SELECT id, request_id, state::text FROM public.verification_manual_reviews WHERE id = ${reviewId}
  `) as unknown as Array<{ id: number; request_id: number; state: string }>;
  if (before.length === 0) throw new Error("review_not_found");
  const prev = before[0]!;

  // Update the review row.
  await sql`
    UPDATE public.verification_manual_reviews
       SET state = 'resolved',
           resolution_decision = ${decision}::verification_status_kind,
           notes = ${notes},
           resolved_at = NOW(),
           resolved_by = ${actorId},
           updated_at = NOW()
     WHERE id = ${reviewId}
  `;

  // Mirror the outcome onto the parent request. 'overridden' also acts as verified
  // for downstream projection (rider_documents.status).
  const requestStatus = decision === "overridden" ? "overridden" : decision;
  await sql`
    UPDATE public.verification_requests
       SET status = ${requestStatus}::verification_status_kind,
           status_reason = ${notes},
           updated_at = NOW()
     WHERE id = ${prev.request_id}
  `;

  // Timeline event.
  await sql`
    INSERT INTO public.verification_events
      (request_id, event_kind, from_status, to_status, actor_type, actor_id, actor_display, details)
    VALUES
      (${prev.request_id}, 'manual_verified'::verification_event_kind,
       NULL, ${requestStatus}::verification_status_kind,
       'agent'::verification_actor_kind, ${actorId}, ${"system_user:" + actorId},
       ${JSON.stringify({ notes, decision })}::jsonb)
  `;

  // Audit log.
  await sql`
    INSERT INTO public.verification_audit_logs
      (actor_id, action, target_kind, target_id, before_snapshot, after_snapshot, reason, ip_address, user_agent)
    VALUES
      (${actorId}, 'manual_review_resolved', 'manual_review', ${reviewId},
       ${JSON.stringify(prev)}::jsonb,
       ${JSON.stringify({ decision, notes })}::jsonb,
       ${notes}, ${ip}, ${ua})
  `;
}
