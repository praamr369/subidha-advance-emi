import { apiFetch } from "@/lib/api";
import { API_BASE_URL } from "@/lib/constants";

/**
 * Unified KYC intake & review service.
 *
 * Additive client covering the new admin and partner-self KYC endpoints for
 * all owner types (customer, partner, vendor, staff). Existing
 * customer-specific helpers in `@/services/customer` and the contract gating
 * client in `@/services/kyc-readiness` remain unchanged; this module wraps the
 * new generic review/upload/audit endpoints.
 */

export type KycOwnerType = "customer" | "partner" | "vendor" | "staff";

export type KycDocumentRecord = {
  id: number;
  document_type: string;
  category: string;
  status: string;
  original_filename: string;
  content_type?: string;
  file_size: number;
  notes: string;
  expiry_date?: string | null;
  upload_source: string;
  uploaded_by: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string;
  download_url?: string | null;
  is_image?: boolean;
  created_at: string | null;
};

export type KycDocumentListResponse = {
  count: number;
  results: KycDocumentRecord[];
};

export type KycReviewActionRecord = {
  id: number;
  action: string;
  old_status: string;
  new_status: string;
  reason: string;
  upload_source: string;
  document_model: string;
  document_id: number | null;
  performed_by: string | null;
  performed_at: string | null;
};

export type KycAuditTrailResponse = {
  owner_type: string;
  owner_id: number;
  results: KycReviewActionRecord[];
};

export type KycUploadPayload = {
  document_type: string;
  file: File;
  category?: string;
  notes?: string;
  document_reference?: string;
  expiry_date?: string;
  // Admin-only. When true, the admin upload is NOT auto-accepted and is instead
  // routed through the normal review queue (SUBMITTED). Ignored for self-service
  // uploads, which are always gated to SUBMITTED regardless.
  force_review?: boolean;
};

// ---------------------------------------------------------------------------
// Path builders (owner-type aware). Staff uses /admin/hr/staff/{id}/ base.
// ---------------------------------------------------------------------------

function adminBasePath(owner: KycOwnerType, ownerId: number | string): string {
  switch (owner) {
    case "customer":
      return `/admin/customers/${ownerId}/kyc-documents`;
    case "partner":
      return `/admin/partners/${ownerId}/kyc-documents`;
    case "vendor":
      return `/admin/vendors/${ownerId}/kyc-documents`;
    case "staff":
      return `/admin/hr/staff/${ownerId}/kyc-documents`;
    default:
      throw new Error(`Unknown KYC owner type: ${owner}`);
  }
}

function adminApiBasePath(owner: KycOwnerType, ownerId: number | string): string {
  return `/api/v1${adminBasePath(owner, ownerId)}`;
}

// ---------------------------------------------------------------------------
// Normalisers
// ---------------------------------------------------------------------------

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function normalizeDocument(raw: unknown): KycDocumentRecord {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    id: Number(r.id ?? 0),
    document_type: str(r.document_type),
    category: str(r.category),
    status: str(r.status, "SUBMITTED"),
    original_filename: str(r.original_filename),
    content_type: str(r.content_type),
    file_size: Number(r.file_size ?? 0),
    notes: str(r.notes),
    expiry_date: strOrNull(r.expiry_date),
    upload_source: str(r.upload_source),
    uploaded_by: strOrNull(r.uploaded_by_username ?? r.uploaded_by),
    reviewed_by: strOrNull(r.reviewed_by_username ?? r.reviewed_by),
    reviewed_at: strOrNull(r.reviewed_at),
    rejection_reason: str(r.rejection_reason),
    download_url: strOrNull(r.download_url),
    is_image: typeof r.is_image === "boolean" ? r.is_image : undefined,
    created_at: strOrNull(r.created_at),
  };
}

function normalizeAction(raw: unknown): KycReviewActionRecord {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    id: Number(r.id ?? 0),
    action: str(r.action),
    old_status: str(r.old_status),
    new_status: str(r.new_status),
    reason: str(r.reason),
    upload_source: str(r.upload_source),
    document_model: str(r.document_model),
    document_id: r.document_id == null ? null : Number(r.document_id),
    performed_by: strOrNull(r.performed_by),
    performed_at: strOrNull(r.performed_at),
  };
}

// ---------------------------------------------------------------------------
// Admin: list documents (partner/vendor/staff use the generic endpoint;
// customers continue using the existing customer service if desired, but
// this also works for customers).
// ---------------------------------------------------------------------------

export async function listAdminKycDocuments(
  owner: KycOwnerType,
  ownerId: number | string
): Promise<KycDocumentListResponse> {
  const response = await apiFetch<unknown>(`${adminBasePath(owner, ownerId)}/`);
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeDocument)
    : [];
  return { count: Number(root.count ?? results.length), results };
}

// ---------------------------------------------------------------------------
// Admin: upload a KYC document for any owner type
// ---------------------------------------------------------------------------

export async function uploadAdminKycDocument(
  owner: KycOwnerType,
  ownerId: number | string,
  payload: KycUploadPayload
): Promise<{ id: number; status: string; document_type: string }> {
  const form = new FormData();
  form.append("document_type", payload.document_type);
  form.append("file", payload.file);
  if (payload.category) form.append("category", payload.category);
  if (payload.notes) form.append("notes", payload.notes);
  if (payload.document_reference)
    form.append("document_reference", payload.document_reference);
  if (payload.expiry_date) form.append("expiry_date", payload.expiry_date);
  if (payload.force_review) form.append("force_review", "true");

  const response = await apiFetch<unknown>(
    `${adminBasePath(owner, ownerId)}/upload/`,
    { method: "POST", body: form }
  );
  const root = (response ?? {}) as Record<string, unknown>;
  return {
    id: Number(root.id ?? 0),
    status: str(root.status, "SUBMITTED"),
    document_type: str(root.document_type),
  };
}

// ---------------------------------------------------------------------------
// Admin: review actions (approve / reject / request resubmission)
// Customers retain their existing approve/reject endpoints; for customers,
// resubmission uses the new request-resubmission endpoint.
// ---------------------------------------------------------------------------

export async function approveAdminKycDocument(
  owner: KycOwnerType,
  ownerId: number | string,
  documentId: number
): Promise<{ id?: number; status?: string; updated?: boolean }> {
  return apiFetch(`${adminBasePath(owner, ownerId)}/${documentId}/approve/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function rejectAdminKycDocument(
  owner: KycOwnerType,
  ownerId: number | string,
  documentId: number,
  reason: string
): Promise<{ id?: number; status?: string; updated?: boolean }> {
  return apiFetch(`${adminBasePath(owner, ownerId)}/${documentId}/reject/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function requestAdminKycResubmission(
  owner: KycOwnerType,
  ownerId: number | string,
  documentId: number,
  reason: string
): Promise<{ id?: number; status?: string }> {
  return apiFetch(
    `${adminBasePath(owner, ownerId)}/${documentId}/request-resubmission/`,
    { method: "POST", body: JSON.stringify({ reason }) }
  );
}

export type ApproveCustomerKycProfilePayload = {
  photo_matches_document: boolean;
  signature_matches_document: boolean;
  documents_checked: boolean;
  verification_notes?: string;
  id_document_file?: File | null;
  id_document_data?: string | null;
  id_document_type?: string;
  id_document_reference?: string;
  supporting_document_file?: File | null;
  supporting_document_data?: string | null;
  supporting_document_type?: string;
  supporting_document_category?: string;
  photo_file?: File | null;
  photo_data?: string | null;
  signature_file?: File | null;
  signature_data?: string | null;
  subscription_id?: number | null;
};

export type ApproveCustomerKycProfileResponse = {
  updated: boolean;
  id: number;
  name: string;
  phone: string;
  kyc_status: string;
  kyc_photo_verified: boolean;
  kyc_signature_verified: boolean;
  kyc_documents_verified: boolean;
  kyc_verification_notes: string;
  is_kyc_approved_profile: boolean;
  kyc_reviewed_by_username: string | null;
  kyc_reviewed_at: string | null;
  profile_photo_url: string | null;
  signature_url: string | null;
  signature_updated_at: string | null;
  approved_document_ids: number[];
  kyc_documents: KycDocumentRecord[];
};

export async function approveCustomerKycProfile(
  customerId: number | string,
  payload: ApproveCustomerKycProfilePayload
): Promise<ApproveCustomerKycProfileResponse> {
  const form = new FormData();
  form.append("photo_matches_document", payload.photo_matches_document ? "true" : "false");
  form.append("signature_matches_document", payload.signature_matches_document ? "true" : "false");
  form.append("documents_checked", payload.documents_checked ? "true" : "false");
  if (payload.verification_notes) form.append("verification_notes", payload.verification_notes);
  if (payload.id_document_file) form.append("id_document", payload.id_document_file);
  else if (payload.id_document_data) form.append("id_document_data", payload.id_document_data);
  if (payload.id_document_type) form.append("id_document_type", payload.id_document_type);
  if (payload.id_document_reference) form.append("id_document_reference", payload.id_document_reference);
  if (payload.supporting_document_file) form.append("supporting_document", payload.supporting_document_file);
  else if (payload.supporting_document_data) form.append("supporting_document_data", payload.supporting_document_data);
  if (payload.supporting_document_type) form.append("supporting_document_type", payload.supporting_document_type);
  if (payload.supporting_document_category) form.append("supporting_document_category", payload.supporting_document_category);
  if (payload.photo_file) form.append("passport_photo", payload.photo_file);
  else if (payload.photo_data) form.append("passport_photo_data", payload.photo_data);
  if (payload.signature_file) form.append("signature", payload.signature_file);
  else if (payload.signature_data) form.append("signature_data", payload.signature_data);
  if (payload.subscription_id != null) form.append("subscription_id", String(payload.subscription_id));

  const res = await apiFetch<Record<string, unknown>>(
    `/admin/customers/${customerId}/approve-kyc-profile/`,
    {
      method: "POST",
      body: form,
    }
  );
  return {
    updated: Boolean(res?.updated ?? true),
    id: Number(res?.id ?? customerId),
    name: str(res?.name),
    phone: str(res?.phone),
    kyc_status: str(res?.kyc_status, "VERIFIED"),
    kyc_photo_verified: Boolean(res?.kyc_photo_verified),
    kyc_signature_verified: Boolean(res?.kyc_signature_verified),
    kyc_documents_verified: Boolean(res?.kyc_documents_verified),
    kyc_verification_notes: str(res?.kyc_verification_notes),
    is_kyc_approved_profile: Boolean(res?.is_kyc_approved_profile ?? true),
    kyc_reviewed_by_username: strOrNull(res?.kyc_reviewed_by_username),
    kyc_reviewed_at: strOrNull(res?.kyc_reviewed_at),
    profile_photo_url: strOrNull(res?.profile_photo_url),
    signature_url: strOrNull(res?.signature_url),
    signature_updated_at: strOrNull(res?.signature_updated_at),
    approved_document_ids: Array.isArray(res?.approved_document_ids)
      ? (res.approved_document_ids as unknown[]).map((v) => Number(v))
      : [],
    kyc_documents: Array.isArray(res?.kyc_documents)
      ? (res.kyc_documents as unknown[]).map(normalizeDocument)
      : [],
  };
}

// ---------------------------------------------------------------------------
// Admin: audit trail
// ---------------------------------------------------------------------------

export async function getAdminKycAuditTrail(
  owner: KycOwnerType,
  ownerId: number | string
): Promise<KycAuditTrailResponse> {
  const response = await apiFetch<unknown>(
    `${adminBasePath(owner, ownerId)}/audit-trail/`
  );
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeAction)
    : [];
  return {
    owner_type: str(root.owner_type),
    owner_id: Number(root.owner_id ?? 0),
    results,
  };
}

// ---------------------------------------------------------------------------
// Admin: download path (used as href; auth handled by browser session/proxy)
// ---------------------------------------------------------------------------

export function buildAdminKycDownloadPath(
  owner: KycOwnerType,
  ownerId: number | string,
  documentId: number
): string {
  // Customers use the pre-existing customer download endpoint shape.
  return `${adminApiBasePath(owner, ownerId)}/${documentId}/download/`;
}

// ---------------------------------------------------------------------------
// Partner self-service
// ---------------------------------------------------------------------------

export async function listPartnerSelfKycDocuments(): Promise<KycDocumentListResponse> {
  const response = await apiFetch<unknown>("/partner/kyc/documents/");
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeDocument)
    : [];
  return { count: Number(root.count ?? results.length), results };
}

export async function uploadPartnerSelfKycDocument(payload: {
  document_type: string;
  file: File;
  category?: string;
  notes?: string;
  resubmission_of?: number;
}): Promise<{ id: number; status: string; document_type: string }> {
  const form = new FormData();
  form.append("document_type", payload.document_type);
  form.append("file", payload.file);
  if (payload.category) form.append("category", payload.category);
  if (payload.notes) form.append("notes", payload.notes);
  if (payload.resubmission_of != null)
    form.append("resubmission_of", String(payload.resubmission_of));

  const response = await apiFetch<unknown>("/partner/kyc/documents/upload/", {
    method: "POST",
    body: form,
  });
  const root = (response ?? {}) as Record<string, unknown>;
  return {
    id: Number(root.id ?? 0),
    status: str(root.status, "SUBMITTED"),
    document_type: str(root.document_type),
  };
}

export async function getPartnerSelfKycAuditTrail(): Promise<KycAuditTrailResponse> {
  const response = await apiFetch<unknown>("/partner/kyc/audit-trail/");
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeAction)
    : [];
  return {
    owner_type: str(root.owner_type),
    owner_id: Number(root.owner_id ?? 0),
    results,
  };
}

export function buildPartnerSelfKycDownloadPath(documentId: number): string {
  return `/api/v1/partner/kyc/documents/${documentId}/download/`;
}

// ---------------------------------------------------------------------------
// Vendor & staff self-service (mirror the partner self endpoints; the portal
// resolves the owning Vendor / EmployeeProfile from the logged-in user).
// ---------------------------------------------------------------------------

type SelfUploadPayload = {
  document_type: string;
  file: File;
  category?: string;
  notes?: string;
  resubmission_of?: number;
};

function buildSelfUploadForm(payload: SelfUploadPayload): FormData {
  const form = new FormData();
  form.append("document_type", payload.document_type);
  form.append("file", payload.file);
  if (payload.category) form.append("category", payload.category);
  if (payload.notes) form.append("notes", payload.notes);
  if (payload.resubmission_of != null)
    form.append("resubmission_of", String(payload.resubmission_of));
  return form;
}

async function listSelfKycDocuments(basePath: string): Promise<KycDocumentListResponse> {
  const response = await apiFetch<unknown>(`${basePath}/documents/`);
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeDocument)
    : [];
  return { count: Number(root.count ?? results.length), results };
}

async function uploadSelfKycDocument(
  basePath: string,
  payload: SelfUploadPayload
): Promise<{ id: number; status: string; document_type: string }> {
  const response = await apiFetch<unknown>(`${basePath}/documents/upload/`, {
    method: "POST",
    body: buildSelfUploadForm(payload),
  });
  const root = (response ?? {}) as Record<string, unknown>;
  return {
    id: Number(root.id ?? 0),
    status: str(root.status, "SUBMITTED"),
    document_type: str(root.document_type),
  };
}

async function getSelfKycAuditTrail(basePath: string): Promise<KycAuditTrailResponse> {
  const response = await apiFetch<unknown>(`${basePath}/audit-trail/`);
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeAction)
    : [];
  return {
    owner_type: str(root.owner_type),
    owner_id: Number(root.owner_id ?? 0),
    results,
  };
}

export const listVendorSelfKycDocuments = () => listSelfKycDocuments("/vendor/kyc");
export const uploadVendorSelfKycDocument = (payload: SelfUploadPayload) =>
  uploadSelfKycDocument("/vendor/kyc", payload);
export const getVendorSelfKycAuditTrail = () => getSelfKycAuditTrail("/vendor/kyc");
export function buildVendorSelfKycDownloadPath(documentId: number): string {
  return `/api/v1/vendor/kyc/documents/${documentId}/download/`;
}

export const listStaffSelfKycDocuments = () => listSelfKycDocuments("/staff/kyc");
export const uploadStaffSelfKycDocument = (payload: SelfUploadPayload) =>
  uploadSelfKycDocument("/staff/kyc", payload);
export const getStaffSelfKycAuditTrail = () => getSelfKycAuditTrail("/staff/kyc");
export function buildStaffSelfKycDownloadPath(documentId: number): string {
  return `/api/v1/staff/kyc/documents/${documentId}/download/`;
}

// ---------------------------------------------------------------------------
// Admin: cross-owner KYC review queue (CRM-wide cockpit)
// ---------------------------------------------------------------------------

export type KycQueueRow = {
  owner_type: KycOwnerType;
  owner_id: number;
  owner_name: string;
  owner_phone: string;
  owner_email: string;
  document_id: number;
  document_type: string;
  category: string;
  status: string;
  uploaded_by: string | null;
  upload_source: string;
  uploaded_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string;
  download_url: string;
  allowed_actions: string[];
  expiry_date: string | null;
  expiry_status: "VALID" | "EXPIRING_SOON" | "EXPIRED" | "NOT_SET";
};

export type KycReviewQueueResponse = {
  count: number;
  summary: {
    total: number;
    by_status: Record<string, number>;
    by_owner_type: Record<string, number>;
  };
  results: KycQueueRow[];
};

export type KycReviewQueueFilters = {
  owner_type?: KycOwnerType | "";
  status?: string;
  document_type?: string;
  category?: string;
  search?: string;
  upload_source?: string;
  date_from?: string;
  date_to?: string;
  expires_within_days?: number;
};

function normalizeQueueRow(raw: unknown): KycQueueRow {
  const r = (raw ?? {}) as Record<string, unknown>;
  const actions = Array.isArray(r.allowed_actions)
    ? (r.allowed_actions as unknown[]).map((a) => String(a))
    : [];
  return {
    owner_type: str(r.owner_type).toLowerCase() as KycOwnerType,
    owner_id: Number(r.owner_id ?? 0),
    owner_name: str(r.owner_name),
    owner_phone: str(r.owner_phone),
    owner_email: str(r.owner_email),
    document_id: Number(r.document_id ?? 0),
    document_type: str(r.document_type),
    category: str(r.category),
    status: str(r.status, "SUBMITTED"),
    uploaded_by: strOrNull(r.uploaded_by),
    upload_source: str(r.upload_source),
    uploaded_at: strOrNull(r.uploaded_at),
    reviewed_by: strOrNull(r.reviewed_by),
    reviewed_at: strOrNull(r.reviewed_at),
    rejection_reason: str(r.rejection_reason),
    download_url: str(r.download_url),
    allowed_actions: actions,
    expiry_date: strOrNull(r.expiry_date),
    expiry_status: (str(r.expiry_status) || "NOT_SET") as KycQueueRow["expiry_status"],
  };
}

export async function listKycReviewQueue(
  filters: KycReviewQueueFilters = {}
): Promise<KycReviewQueueResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, String(value));
  }
  const query = params.toString();
  const response = await apiFetch<unknown>(
    `/admin/kyc/review-queue/${query ? `?${query}` : ""}`
  );
  const root = (response ?? {}) as Record<string, unknown>;
  const results = Array.isArray(root.results)
    ? (root.results as unknown[]).map(normalizeQueueRow)
    : [];
  const summary = (root.summary ?? {}) as Record<string, unknown>;
  return {
    count: Number(root.count ?? results.length),
    summary: {
      total: Number(summary.total ?? results.length),
      by_status: (summary.by_status as Record<string, number>) ?? {},
      by_owner_type: (summary.by_owner_type as Record<string, number>) ?? {},
    },
    results,
  };
}

export async function approveKycQueueDocument(
  ownerType: KycOwnerType,
  documentId: number
): Promise<{ owner_type?: string; document_id?: number; status?: string }> {
  return apiFetch(`/admin/kyc/review-queue/${ownerType}/${documentId}/approve/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function rejectKycQueueDocument(
  ownerType: KycOwnerType,
  documentId: number,
  reason: string
): Promise<{ owner_type?: string; document_id?: number; status?: string }> {
  return apiFetch(`/admin/kyc/review-queue/${ownerType}/${documentId}/reject/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function requestKycQueueResubmission(
  ownerType: KycOwnerType,
  documentId: number,
  reason: string
): Promise<{ owner_type?: string; document_id?: number; status?: string }> {
  return apiFetch(
    `/admin/kyc/review-queue/${ownerType}/${documentId}/request-resubmission/`,
    { method: "POST", body: JSON.stringify({ reason }) }
  );
}

// ---------------------------------------------------------------------------
// Admin: CRM party KYC cockpit (resolves party -> linked canonical owner)
// ---------------------------------------------------------------------------

export type PartyKycLinkedOwner = {
  role_type: string;
  owner_type: KycOwnerType;
  owner_id: number;
  is_primary: boolean;
};

export type PartyOtherDocumentRecord = {
  uid: string;
  id: number;
  source: string;
  owner_type: string;
  subscription_id: number | null;
  document_type: string;
  category: string;
  title: string;
  original_filename: string;
  status: string;
  notes: string;
  file_size: number;
  uploaded_by: string | null;
  created_at: string | null;
  download_url: string;
};

export type PartyKycMediaSummary = {
  profile_photo_url: string | null;
  signature_url: string | null;
  signature_updated_at: string | null;
};

export type PartyKycCustomerProfileSummary = {
  id: number;
  name: string;
  phone: string;
  email?: string;
  kyc_status: string;
  kyc_photo_verified: boolean;
  kyc_signature_verified: boolean;
  kyc_documents_verified: boolean;
  is_kyc_approved_profile: boolean;
  kyc_reviewed_by_username: string | null;
  kyc_reviewed_at: string | null;
  kyc_verification_notes: string;
  profile_photo_url: string | null;
  signature_url: string | null;
  signature_updated_at: string | null;
};

export type PartyKycResponse = {
  kyc_available: boolean;
  reason?: string;
  party_id: number;
  party_no?: string;
  display_name?: string;
  owner_type?: KycOwnerType;
  owner_id?: number;
  owner_name?: string;
  owner_phone?: string;
  owner_email?: string;
  media?: PartyKycMediaSummary;
  customer_profile?: PartyKycCustomerProfileSummary | null;
  documents: KycQueueRow[];
  all_kyc_documents?: KycQueueRow[];
  other_documents?: PartyOtherDocumentRecord[];
  summary?: { total: number; by_status: Record<string, number> };
  linked_owners: PartyKycLinkedOwner[];
};

export async function getPartyKyc(partyId: number | string): Promise<PartyKycResponse> {
  const response = await apiFetch<unknown>(`/admin/crm/parties/${partyId}/kyc/`);
  const root = (response ?? {}) as Record<string, unknown>;
  const documents = Array.isArray(root.documents)
    ? (root.documents as unknown[]).map(normalizeQueueRow)
    : [];
  const all_kyc_documents = Array.isArray(root.all_kyc_documents)
    ? (root.all_kyc_documents as unknown[]).map(normalizeQueueRow)
    : documents;
  const other_documents: PartyOtherDocumentRecord[] = Array.isArray(root.other_documents)
    ? (root.other_documents as unknown[]).map((raw) => {
        const r = (raw ?? {}) as Record<string, unknown>;
        return {
          uid: str(r.uid),
          id: Number(r.id ?? 0),
          source: str(r.source),
          owner_type: str(r.owner_type).toLowerCase(),
          subscription_id: r.subscription_id == null ? null : Number(r.subscription_id),
          document_type: str(r.document_type),
          category: str(r.category),
          title: str(r.title),
          original_filename: str(r.original_filename),
          status: str(r.status),
          notes: str(r.notes),
          file_size: Number(r.file_size ?? 0),
          uploaded_by: strOrNull(r.uploaded_by),
          created_at: strOrNull(r.created_at),
          download_url: str(r.download_url),
        };
      })
    : [];
  const rawMedia =
    root.media && typeof root.media === "object"
      ? (root.media as Record<string, unknown>)
      : null;
  const media: PartyKycMediaSummary | undefined = rawMedia
    ? {
        profile_photo_url: strOrNull(rawMedia.profile_photo_url),
        signature_url: strOrNull(rawMedia.signature_url),
        signature_updated_at: strOrNull(rawMedia.signature_updated_at),
      }
    : undefined;
  const rawCust =
    root.customer_profile && typeof root.customer_profile === "object"
      ? (root.customer_profile as Record<string, unknown>)
      : null;
  const customer_profile: PartyKycCustomerProfileSummary | null = rawCust
    ? {
        id: Number(rawCust.id ?? 0),
        name: str(rawCust.name),
        phone: str(rawCust.phone),
        email: str(rawCust.email),
        kyc_status: str(rawCust.kyc_status),
        kyc_photo_verified: Boolean(rawCust.kyc_photo_verified),
        kyc_signature_verified: Boolean(rawCust.kyc_signature_verified),
        kyc_documents_verified: Boolean(rawCust.kyc_documents_verified),
        is_kyc_approved_profile: Boolean(rawCust.is_kyc_approved_profile),
        kyc_reviewed_by_username: strOrNull(rawCust.kyc_reviewed_by_username),
        kyc_reviewed_at: strOrNull(rawCust.kyc_reviewed_at),
        kyc_verification_notes: str(rawCust.kyc_verification_notes),
        profile_photo_url: strOrNull(rawCust.profile_photo_url),
        signature_url: strOrNull(rawCust.signature_url),
        signature_updated_at: strOrNull(rawCust.signature_updated_at),
      }
    : null;
  const linked = Array.isArray(root.linked_owners)
    ? (root.linked_owners as unknown[]).map((raw) => {
        const r = (raw ?? {}) as Record<string, unknown>;
        return {
          role_type: str(r.role_type),
          owner_type: str(r.owner_type).toLowerCase() as KycOwnerType,
          owner_id: Number(r.owner_id ?? 0),
          is_primary: Boolean(r.is_primary),
        };
      })
    : [];
  return {
    kyc_available: Boolean(root.kyc_available),
    reason: typeof root.reason === "string" ? root.reason : undefined,
    party_id: Number(root.party_id ?? 0),
    party_no: typeof root.party_no === "string" ? root.party_no : undefined,
    display_name: typeof root.display_name === "string" ? root.display_name : undefined,
    owner_type:
      typeof root.owner_type === "string"
        ? (root.owner_type.toLowerCase() as KycOwnerType)
        : undefined,
    owner_id: root.owner_id == null ? undefined : Number(root.owner_id),
    owner_name: typeof root.owner_name === "string" ? root.owner_name : undefined,
    owner_phone: typeof root.owner_phone === "string" ? root.owner_phone : undefined,
    owner_email: typeof root.owner_email === "string" ? root.owner_email : undefined,
    media,
    customer_profile,
    documents,
    all_kyc_documents,
    other_documents,
    summary:
      root.summary && typeof root.summary === "object"
        ? {
            total: Number((root.summary as Record<string, unknown>).total ?? documents.length),
            by_status:
              ((root.summary as Record<string, unknown>).by_status as Record<string, number>) ?? {},
          }
        : undefined,
    linked_owners: linked,
  };
}

// ---------------------------------------------------------------------------
// Status display helpers
// ---------------------------------------------------------------------------

// NOTE ON WORDING: We do not perform government / UIDAI Aadhaar verification
// (no paid official verification API). Documents are only visually reviewed and
// accepted by staff, so customer-facing labels intentionally say "Reviewed"
// rather than "Verified"/"Approved" to avoid implying an official identity check.
export const KYC_STATUS_LABELS: Record<string, string> = {
  SUBMITTED: "Under Review",
  PENDING: "Under Review",
  APPROVED: "Documents Reviewed",
  VERIFIED: "Documents Reviewed",
  EXCEPTION_APPROVED: "Reviewed (Exception)",
  REJECTED: "Not Accepted",
  RESUBMISSION_REQUIRED: "Resubmission Needed",
};

export function kycStatusLabel(status: string): string {
  return KYC_STATUS_LABELS[status] ?? status;
}

export type KycStatusTone = "neutral" | "success" | "warning" | "danger";

export function kycStatusTone(status: string): KycStatusTone {
  switch (status) {
    case "APPROVED":
    case "VERIFIED":
    case "EXCEPTION_APPROVED":
      return "success";
    case "REJECTED":
      return "danger";
    case "RESUBMISSION_REQUIRED":
      return "warning";
    default:
      return "neutral";
  }
}
