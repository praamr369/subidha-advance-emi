"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Eye,
  FileCheck2,
  FileText,
  Maximize2,
  PenTool,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  UserCheck,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { fetchAuthenticatedBlobUrl, openAuthenticatedFile } from "@/lib/export/auth-download";
import { formatDocumentDateTime } from "@/lib/documents/formatters";
import {
  approveCustomerKycProfile,
  buildAdminKycDownloadPath,
  listAdminKycDocuments,
  type ApproveCustomerKycProfileResponse,
  type KycDocumentRecord,
  type PartyOtherDocumentRecord,
} from "@/services/kyc";

export type VerifiableCustomerSummary = {
  id: number;
  name: string;
  phone: string;
  kyc_status?: string;
  profile_photo_url?: string | null;
  signature_url?: string | null;
  kyc_photo_verified?: boolean;
  kyc_signature_verified?: boolean;
  kyc_documents_verified?: boolean;
  kyc_reviewed_by_username?: string | null;
  kyc_reviewed_at?: string | null;
  kyc_verification_notes?: string;
};

type DocumentSlot = {
  key: string;
  label: string;
  sublabel: string;
  status: string;
  kind: "local" | "stored" | "extra";
  file?: File;
  record?: KycDocumentRecord;
  extra?: PartyOtherDocumentRecord;
  isPdf: boolean;
};

export type LocalKycChecklistState = {
  photoMatched: boolean;
  signatureMatched: boolean;
  documentsChecked: boolean;
  verificationNotes: string;
  readyForApproval: boolean;
};

type Props = {
  /** Pass null during Customer Create before a Customer DB id exists. */
  customer?: VerifiableCustomerSummary | null;
  subscriptionId?: number | null;
  idDocFile?: File | null;
  idDocType?: string;
  idDocReference?: string;
  supportingDocFile?: File | null;
  supportingDocLabel?: string;
  photoFile?: File | null;
  photoPreview?: string | null;
  signatureFile?: File | null;
  signaturePreview?: string | null;
  extraDocuments?: PartyOtherDocumentRecord[];
  refreshTrigger?: number;
  onApproved?: (result: ApproveCustomerKycProfileResponse) => void;
  onLocalChecklistChange?: (state: LocalKycChecklistState) => void;
};

const ID_TYPES = new Set(["AADHAAR", "PAN", "PASSPORT", "DRIVING_LICENSE", "VOTER_ID"]);

function isKycVerifiedStatus(status?: string | null): boolean {
  const s = (status || "").trim().toUpperCase();
  return s === "VERIFIED" || s === "APPROVED" || s === "EXCEPTION_APPROVED";
}

function toReadableError(err: unknown): string {
  if (!(err instanceof Error) || !err.message.trim()) {
    return "Failed to approve customer KYC profile.";
  }
  const raw = err.message.trim();
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail;
    for (const val of Object.values(parsed)) {
      if (Array.isArray(val) && typeof val[0] === "string") return val[0];
      if (typeof val === "string" && val.trim()) return val;
    }
  } catch {
    return raw;
  }
  return raw;
}

export default function AdminKycPersonalVerificationPanel({
  customer = null,
  subscriptionId = null,
  idDocFile = null,
  idDocType = "AADHAAR",
  idDocReference = "",
  supportingDocFile = null,
  supportingDocLabel = "Supporting / Tenancy Document",
  photoFile = null,
  photoPreview = null,
  signatureFile = null,
  signaturePreview = null,
  extraDocuments = [],
  refreshTrigger = 0,
  onApproved,
  onLocalChecklistChange,
}: Props) {
  const customerId = customer?.id ?? null;
  const [storedDocs, setStoredDocs] = useState<KycDocumentRecord[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [selectedSlotKey, setSelectedSlotKey] = useState<string>("");

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewIsPdf, setPreviewIsPdf] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const [photoMatched, setPhotoMatched] = useState(false);
  const [signatureMatched, setSignatureMatched] = useState(false);
  const [documentsChecked, setDocumentsChecked] = useState(false);
  const [verificationNotes, setVerificationNotes] = useState("");

  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [approveSuccess, setApproveSuccess] = useState<string | null>(null);

  const blobCacheRef = useRef<Record<string, { url: string; contentType: string }>>({});

  const revokeCachedBlobs = useCallback(() => {
    Object.values(blobCacheRef.current).forEach((entry) => {
      if (entry.url.startsWith("blob:")) {
        URL.revokeObjectURL(entry.url);
      }
    });
    blobCacheRef.current = {};
  }, []);

  const loadStoredDocs = useCallback(async () => {
    if (!customerId) {
      setStoredDocs([]);
      return;
    }
    setLoadingDocs(true);
    try {
      const res = await listAdminKycDocuments("customer", customerId);
      setStoredDocs(res.results || []);
    } catch {
      setStoredDocs([]);
    } finally {
      setLoadingDocs(false);
    }
  }, [customerId]);

  useEffect(() => {
    revokeCachedBlobs();
    setApproveError(null);
    setApproveSuccess(null);
    setPhotoMatched(false);
    setSignatureMatched(false);
    setDocumentsChecked(false);
    void loadStoredDocs();
    return () => {
      revokeCachedBlobs();
    };
  }, [customerId, refreshTrigger, loadStoredDocs, revokeCachedBlobs]);

  const docSlots = useMemo<DocumentSlot[]>(() => {
    const slots: DocumentSlot[] = [];
    if (idDocFile) {
      const isPdf = idDocFile.type === "application/pdf" || idDocFile.name.toLowerCase().endsWith(".pdf");
      slots.push({
        key: "local-id-doc",
        label: `New ID (${idDocType})`,
        sublabel: idDocFile.name,
        status: "STAGED",
        kind: "local",
        file: idDocFile,
        isPdf,
      });
    }
    if (supportingDocFile) {
      const isPdf =
        supportingDocFile.type === "application/pdf" ||
        supportingDocFile.name.toLowerCase().endsWith(".pdf");
      slots.push({
        key: "local-supporting-doc",
        label: supportingDocLabel,
        sublabel: supportingDocFile.name,
        status: "STAGED",
        kind: "local",
        file: supportingDocFile,
        isPdf,
      });
    }
    storedDocs.forEach((doc) => {
      const filename = (doc.original_filename || "").toLowerCase();
      const ct = (doc.content_type || "").toLowerCase();
      const isPdf = ct.includes("pdf") || filename.endsWith(".pdf");
      slots.push({
        key: `stored-${doc.id}`,
        label: `${doc.document_type || "KYC Doc"} #${doc.id}`,
        sublabel: doc.original_filename || doc.category || "Stored KYC File",
        status: doc.status || "SUBMITTED",
        kind: "stored",
        record: doc,
        isPdf,
      });
    });
    extraDocuments.forEach((doc) => {
      if (!doc.download_url) return;
      const filename = (doc.original_filename || doc.title || "").toLowerCase();
      const isPdf = filename.endsWith(".pdf");
      slots.push({
        key: `extra-${doc.uid || doc.id}`,
        label: doc.document_type || "Contract Doc",
        sublabel: doc.title || doc.original_filename || "Contract / Linked Document",
        status: doc.status || "RECORDED",
        kind: "extra",
        extra: doc,
        isPdf,
      });
    });
    return slots;
  }, [idDocFile, idDocType, supportingDocFile, supportingDocLabel, storedDocs, extraDocuments]);

  // Keep selected slot pointed to valid item (prefer newly uploaded ID first)
  useEffect(() => {
    if (docSlots.length === 0) {
      setSelectedSlotKey("");
      return;
    }
    if (idDocFile && docSlots[0]?.key === "local-id-doc" && selectedSlotKey !== "local-id-doc") {
      setSelectedSlotKey("local-id-doc");
      return;
    }
    if (!selectedSlotKey || !docSlots.some((s) => s.key === selectedSlotKey)) {
      setSelectedSlotKey(docSlots[0].key);
    }
  }, [docSlots, idDocFile, selectedSlotKey]);

  const activeSlot = useMemo(
    () => docSlots.find((s) => s.key === selectedSlotKey) ?? null,
    [docSlots, selectedSlotKey]
  );

  // Load preview for active slot safely via authenticated blob or local ObjectURL
  useEffect(() => {
    let cancelled = false;
    let tempLocalUrl: string | null = null;
    setPreviewError(null);
    setZoom(1);
    setRotation(0);

    if (!activeSlot) {
      setPreviewUrl(null);
      setPreviewIsPdf(false);
      return;
    }

    if (activeSlot.kind === "local" && activeSlot.file) {
      tempLocalUrl = URL.createObjectURL(activeSlot.file);
      setPreviewUrl(tempLocalUrl);
      setPreviewIsPdf(activeSlot.isPdf);
      return () => {
        if (tempLocalUrl) URL.revokeObjectURL(tempLocalUrl);
      };
    }

    if (activeSlot.kind === "stored" && activeSlot.record && customerId) {
      const doc = activeSlot.record;
      const cacheKey = `${customerId}:${doc.id}`;
      const cached = blobCacheRef.current[cacheKey];
      if (cached) {
        setPreviewUrl(cached.url);
        setPreviewIsPdf(cached.contentType.includes("pdf") || activeSlot.isPdf);
        return;
      }

      const apiPath = `${buildAdminKycDownloadPath("customer", customerId, doc.id)}?inline=1`;
      setPreviewLoading(true);
      setPreviewUrl(null);

      fetchAuthenticatedBlobUrl(apiPath)
        .then((res) => {
          if (cancelled) {
            if (res.url.startsWith("blob:")) URL.revokeObjectURL(res.url);
            return;
          }
          blobCacheRef.current[cacheKey] = res;
          setPreviewUrl(res.url);
          setPreviewIsPdf(res.contentType.includes("pdf") || activeSlot.isPdf);
        })
        .catch((err) => {
          if (!cancelled) {
            setPreviewError(toReadableError(err));
            setPreviewUrl(null);
          }
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });

      return () => {
        cancelled = true;
      };
    }

    if (activeSlot.kind === "extra" && activeSlot.extra?.download_url) {
      const extra = activeSlot.extra;
      const cacheKey = `extra:${extra.uid || extra.id}`;
      const cached = blobCacheRef.current[cacheKey];
      if (cached) {
        setPreviewUrl(cached.url);
        setPreviewIsPdf(cached.contentType.includes("pdf") || activeSlot.isPdf);
        return;
      }

      const sep = extra.download_url.includes("?") ? "&" : "?";
      const apiPath = `${extra.download_url}${sep}inline=1`;
      setPreviewLoading(true);
      setPreviewUrl(null);

      fetchAuthenticatedBlobUrl(apiPath)
        .then((res) => {
          if (cancelled) {
            if (res.url.startsWith("blob:")) URL.revokeObjectURL(res.url);
            return;
          }
          blobCacheRef.current[cacheKey] = res;
          setPreviewUrl(res.url);
          setPreviewIsPdf(res.contentType.includes("pdf") || activeSlot.isPdf);
        })
        .catch((err) => {
          if (!cancelled) {
            setPreviewError(toReadableError(err));
            setPreviewUrl(null);
          }
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });

      return () => {
        cancelled = true;
      };
    }
  }, [activeSlot, customerId]);

  const effectivePhotoUrl = photoPreview || customer?.profile_photo_url || null;
  const effectiveSignatureUrl = signaturePreview || customer?.signature_url || null;

  const hasValidStoredId = storedDocs.some(
    (doc) =>
      doc.status !== "REJECTED" &&
      (doc.category === "ID_PROOF" || ID_TYPES.has((doc.document_type || "").toUpperCase()))
  );
  const hasAnyIdDoc = Boolean(idDocFile) || hasValidStoredId;
  const hasPhoto = Boolean(photoFile || photoPreview || customer?.profile_photo_url);
  const hasSignature = Boolean(signatureFile || signaturePreview || customer?.signature_url);

  const isFullyVerifiedProfile =
    Boolean(customer) &&
    isKycVerifiedStatus(customer?.kyc_status) &&
    Boolean(customer?.kyc_photo_verified) &&
    Boolean(customer?.kyc_signature_verified) &&
    Boolean(customer?.kyc_documents_verified);

  const readyForApproval =
    hasAnyIdDoc &&
    hasPhoto &&
    hasSignature &&
    photoMatched &&
    signatureMatched &&
    documentsChecked;

  const canApproveAuthority = Boolean(customerId) && readyForApproval && !approving;

  useEffect(() => {
    onLocalChecklistChange?.({
      photoMatched,
      signatureMatched,
      documentsChecked,
      verificationNotes,
      readyForApproval,
    });
  }, [
    photoMatched,
    signatureMatched,
    documentsChecked,
    verificationNotes,
    readyForApproval,
    onLocalChecklistChange,
  ]);

  const handleOpenFullscreen = () => {
    if (!activeSlot) return;
    if (activeSlot.kind === "stored" && activeSlot.record && customerId) {
      const apiPath = `${buildAdminKycDownloadPath("customer", customerId, activeSlot.record.id)}?inline=1`;
      void openAuthenticatedFile(apiPath, activeSlot.record.original_filename || "kyc-document");
      return;
    }
    if (activeSlot.kind === "extra" && activeSlot.extra?.download_url) {
      const sep = activeSlot.extra.download_url.includes("?") ? "&" : "?";
      void openAuthenticatedFile(
        `${activeSlot.extra.download_url}${sep}inline=1`,
        activeSlot.extra.original_filename || activeSlot.extra.title || "document"
      );
      return;
    }
    if (previewUrl) {
      window.open(previewUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handleAuthorityApprove = async () => {
    if (!customerId || !canApproveAuthority) return;
    setApproving(true);
    setApproveError(null);
    setApproveSuccess(null);

    try {
      const res = await approveCustomerKycProfile(customerId, {
        photo_matches_document: photoMatched,
        signature_matches_document: signatureMatched,
        documents_checked: documentsChecked,
        verification_notes: verificationNotes.trim() || undefined,
        id_document_file: idDocFile,
        id_document_type: idDocType,
        id_document_reference: idDocReference,
        supporting_document_file: supportingDocFile,
        photo_file: photoFile,
        photo_data: !photoFile && photoPreview?.startsWith("data:") ? photoPreview : null,
        signature_file: signatureFile,
        signature_data:
          !signatureFile && signaturePreview?.startsWith("data:") ? signaturePreview : null,
        subscription_id: subscriptionId,
      });

      setStoredDocs(res.kyc_documents || []);
      setApproveSuccess(
        `KYC Approved Profile granted by ${res.kyc_reviewed_by_username || "Authority"} — ID Documents, Passport Photo, and Signature are verified and saved.`
      );
      onApproved?.(res);
    } catch (err) {
      setApproveError(toReadableError(err));
    } finally {
      setApproving(false);
    }
  };

  return (
    <div className="mt-6 rounded-2xl border border-primary/25 bg-card/90 p-4 sm:p-5 shadow-sm space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-bold text-foreground">
              Personal Admin Document Check &amp; Authority KYC Profile Approval
            </h3>
            {isFullyVerifiedProfile ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                ✓ KYC Approved Profile (Photo ✓ · Signature ✓ · Docs ✓)
              </span>
            ) : !customerId && readyForApproval ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                ✓ Ready · KYC Approved Profile on Create
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                Personal Visual Check Required
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Compare the customer&apos;s submitted <strong>Passport Photo</strong> and <strong>Signature</strong> directly against their uploaded <strong>ID Document</strong> before authority approval.
          </p>
          {isFullyVerifiedProfile && (customer?.kyc_reviewed_by_username || customer?.kyc_reviewed_at) ? (
            <p className="mt-1 text-[11px] text-emerald-700 font-medium">
              Approved by {customer?.kyc_reviewed_by_username || "Admin"}
              {customer?.kyc_reviewed_at ? ` on ${formatDocumentDateTime(customer.kyc_reviewed_at)}` : ""}
            </p>
          ) : null}
        </div>

        {customerId ? (
          <button
            type="button"
            onClick={() => void loadStoredDocs()}
            disabled={loadingDocs}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingDocs ? "animate-spin" : ""}`} />
            <span>Refresh Docs</span>
          </button>
        ) : null}
      </div>

      {/* Main Side-by-Side Comparison Workspace */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: Corresponding Official ID / Supporting Document Preview (7 cols) */}
        <div className="lg:col-span-7 flex flex-col rounded-xl border border-border bg-muted/20 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Eye className="h-3.5 w-3.5 text-primary" />
              <span>Corresponding ID / Supporting Document Viewer</span>
            </div>
            {previewUrl && !previewIsPdf ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
                  className="rounded border border-border bg-background p-1 text-foreground hover:bg-muted"
                  title="Zoom out"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="px-1.5 font-mono text-[11px] font-semibold">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.75, Number((z + 0.25).toFixed(2))))}
                  className="rounded border border-border bg-background p-1 text-foreground hover:bg-muted"
                  title="Zoom in to inspect photo & signature on ID card"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="rounded border border-border bg-background p-1 text-foreground hover:bg-muted"
                  title="Rotate 90°"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleOpenFullscreen}
                  className="rounded border border-border bg-background p-1 text-foreground hover:bg-muted"
                  title="Open document in new tab"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : activeSlot ? (
              <button
                type="button"
                onClick={handleOpenFullscreen}
                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium hover:bg-muted"
              >
                <Maximize2 className="h-3 w-3" />
                <span>Open Full File</span>
              </button>
            ) : null}
          </div>

          {/* Document Selector Pills */}
          {docSlots.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-border bg-background/80 px-3 py-2">
              {docSlots.map((slot) => {
                const isSelected = slot.key === activeSlot?.key;
                return (
                  <button
                    key={slot.key}
                    type="button"
                    onClick={() => setSelectedSlotKey(slot.key)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      isSelected
                        ? "border-primary bg-primary text-primary-foreground shadow-sm"
                        : "border-border bg-background text-foreground hover:bg-muted"
                    }`}
                  >
                    <FileText className="h-3 w-3" />
                    <span>{slot.label}</span>
                    <span
                      className={`rounded px-1 text-[9px] font-bold uppercase ${
                        isSelected
                          ? "bg-white/20 text-white"
                          : slot.status === "APPROVED"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {slot.status}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Document Canvas */}
          <div className="relative flex min-h-[290px] max-h-[420px] flex-1 items-center justify-center overflow-auto bg-slate-900/5 p-3">
            {previewLoading ? (
              <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                <span>Decrypting protected KYC document preview…</span>
              </div>
            ) : previewError ? (
              <div className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-3 text-xs text-destructive">
                {previewError}
              </div>
            ) : previewUrl && previewIsPdf ? (
              <iframe
                src={previewUrl}
                title={activeSlot?.label || "KYC Document PDF"}
                className="h-[370px] w-full rounded-lg border border-border bg-white"
              />
            ) : previewUrl ? (
              <div className="overflow-auto max-h-[390px] max-w-full flex items-center justify-center p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt={activeSlot?.label || "Customer ID Document"}
                  style={{
                    transform: `scale(${zoom}) rotate(${rotation}deg)`,
                    transformOrigin: "center center",
                    transition: "transform 150ms ease",
                  }}
                  className="max-h-[340px] max-w-full rounded-lg border border-border bg-white shadow-sm object-contain"
                />
              </div>
            ) : (
              <div className="max-w-xs text-center text-xs text-muted-foreground space-y-1">
                <FileCheck2 className="mx-auto h-8 w-8 text-muted-foreground/60" />
                <p className="font-semibold text-foreground">No ID Document Preview Yet</p>
                <p>
                  Select an ID Proof PDF/Image above (or collect via Remote KYC Link) to compare its photo &amp; signature here.
                </p>
              </div>
            )}
          </div>
          {activeSlot && (
            <div className="border-t border-border bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground flex items-center justify-between gap-2">
              <span className="truncate font-mono">{activeSlot.sublabel}</span>
              <span>Inspect photo &amp; signature closely using Zoom +</span>
            </div>
          )}
        </div>

        {/* Right: Passport Photo & Signature Comparison + Authority Checklist (5 cols) */}
        <div className="lg:col-span-5 flex flex-col gap-3">
          {/* Passport Photo Comparison Card */}
          <div className="rounded-xl border border-border bg-background p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <UserCheck className="h-3.5 w-3.5 text-sky-600" />
                <span>Passport Photo Check</span>
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  photoMatched
                    ? "bg-emerald-100 text-emerald-800"
                    : hasPhoto
                      ? "bg-amber-100 text-amber-800"
                      : "bg-slate-100 text-slate-600"
                }`}
              >
                {photoMatched ? "Matched ✓" : hasPhoto ? "Needs Check" : "Missing"}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex h-28 w-[86px] shrink-0 items-center justify-center overflow-hidden rounded-lg border-2 border-slate-200 bg-white shadow-sm">
                {effectivePhotoUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={effectivePhotoUrl}
                    alt="Customer passport photo for check"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="px-2 text-center text-[10px] text-muted-foreground">No photo</span>
                )}
              </div>
              <label className="flex-1 flex items-start gap-2 rounded-lg border border-border/80 bg-muted/20 p-2.5 text-xs cursor-pointer hover:bg-muted/40">
                <input
                  type="checkbox"
                  checked={photoMatched}
                  disabled={!hasPhoto || !hasAnyIdDoc}
                  onChange={(e) => setPhotoMatched(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-emerald-600"
                />
                <span className="leading-snug text-foreground">
                  I personally checked this <strong>Passport Photo</strong> with the photo on the customer&apos;s ID document.
                </span>
              </label>
            </div>
          </div>

          {/* Customer Signature Comparison Card */}
          <div className="rounded-xl border border-border bg-background p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                <PenTool className="h-3.5 w-3.5 text-indigo-600" />
                <span>Signature Match Check</span>
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  signatureMatched
                    ? "bg-emerald-100 text-emerald-800"
                    : hasSignature
                      ? "bg-amber-100 text-amber-800"
                      : "bg-slate-100 text-slate-600"
                }`}
              >
                {signatureMatched ? "Matched ✓" : hasSignature ? "Needs Check" : "Missing"}
              </span>
            </div>

            <div className="space-y-2">
              <div className="flex h-16 w-full items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 shadow-inner">
                {effectiveSignatureUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={effectiveSignatureUrl}
                    alt="Customer signature for check"
                    className="max-h-14 max-w-full object-contain filter contrast-125"
                  />
                ) : (
                  <span className="text-[11px] text-muted-foreground">No signature captured yet</span>
                )}
              </div>

              <label className="flex items-start gap-2 rounded-lg border border-border/80 bg-muted/20 p-2.5 text-xs cursor-pointer hover:bg-muted/40">
                <input
                  type="checkbox"
                  checked={signatureMatched}
                  disabled={!hasSignature || !hasAnyIdDoc}
                  onChange={(e) => setSignatureMatched(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-emerald-600"
                />
                <span className="leading-snug text-foreground">
                  I personally checked this <strong>Signature</strong> against the signature on the ID document.
                </span>
              </label>
            </div>
          </div>

          {/* All Documents Checked + Authority Approval CTA */}
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 dark:bg-emerald-950/15 p-3 space-y-2.5">
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={documentsChecked}
                disabled={!hasAnyIdDoc}
                onChange={(e) => setDocumentsChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-emerald-600"
              />
              <span className="leading-snug font-medium text-foreground">
                All uploaded ID/supporting documents, passport photo &amp; signature are personally verified by approving authority.
              </span>
            </label>

            <input
              type="text"
              value={verificationNotes}
              onChange={(e) => setVerificationNotes(e.target.value)}
              placeholder="Authority verification note (optional, e.g. Aadhaar photo & sign verified)"
              className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-foreground outline-none focus:border-ring"
            />

            {approveError ? (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {approveError}
              </div>
            ) : null}

            {approveSuccess ? (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-100/80 px-3 py-2 text-xs font-medium text-emerald-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 mt-0.5" />
                <span>{approveSuccess}</span>
              </div>
            ) : null}

            {customerId ? (
              <button
                type="button"
                onClick={() => void handleAuthorityApprove()}
                disabled={!canApproveAuthority}
                data-testid="approve-kyc-profile-button"
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {approving ? (
                  <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
                <span>
                  {approving
                    ? "Approving Authority & Saving Profile…"
                    : isFullyVerifiedProfile
                      ? "Re-Verify & Update KYC Approved Profile"
                      : "Approve Authority · Mark KYC Approved Profile"}
                </span>
              </button>
            ) : readyForApproval ? (
              <div
                data-testid="precreate-kyc-ready-banner"
                className="flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-100/90 px-3.5 py-2.5 text-xs font-semibold text-emerald-950"
              >
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700 mt-0.5" />
                <span>
                  Authority Check Complete — clicking <strong>Create Customer</strong> below will upload all checked documents, passport photo, and signature and save this account directly as a <strong>KYC Approved Profile</strong>.
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Tick all 3 visual match confirmations above after uploading Photo ID, Passport Photo, and Signature to grant <strong>KYC Approved Profile</strong> on create.
              </div>
            )}

            {(!hasAnyIdDoc || !hasPhoto || !hasSignature) && (
              <div className="text-[11px] text-amber-800 dark:text-amber-300">
                Required before authority approval:{" "}
                {[
                  !hasAnyIdDoc ? "Photo ID proof" : null,
                  !hasPhoto ? "Passport Photo" : null,
                  !hasSignature ? "Customer Signature" : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
                .
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
