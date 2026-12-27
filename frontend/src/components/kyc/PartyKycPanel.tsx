"use client";

/**
 * PartyKycPanel
 *
 * CRM party-level KYC cockpit. Resolves a CRM PartyMaster to its linked
 * canonical KYC owner (customer / partner / vendor / staff) via
 * `/admin/crm/parties/{id}/kyc/` and renders that owner's existing KYC review
 * surface by reusing the shared `KycDocumentPanel` (admin mode). It never
 * creates a separate party KYC store and never fabricates an upload for an
 * unconverted lead — those show a controlled conversion-required state instead.
 */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Download, Eye, FileText, ShieldCheck, Smartphone } from "lucide-react";

import EmptyState from "@/components/feedback/EmptyState";
import ErrorState from "@/components/feedback/ErrorState";
import dynamic from "next/dynamic";
const MobileHandoverModal = dynamic(() => import("@/components/handover/MobileHandoverModal"), { ssr: false });
import AdminKycPersonalVerificationPanel from "@/components/kyc/AdminKycPersonalVerificationPanel";
import KycDocumentPanel from "@/components/kyc/KycDocumentPanel";
import { uploadPartyMediaRequest } from "@/components/profile/PartyMediaPanel";
import { apiFetch } from "@/lib/api";
import { openAuthenticatedFile } from "@/lib/export/auth-download";
import {
  getPartyKyc,
  kycStatusLabel,
  kycStatusTone,
  type PartyKycResponse,
} from "@/services/kyc";
import { dataUrlToFile, type HandoverCapturedData } from "@/services/mobile-handover";

const OWNER_LABEL: Record<string, string> = {
  customer: "Customer",
  partner: "Partner",
  vendor: "Vendor",
  staff: "Staff",
};

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "Unable to load party KYC.";
}

export default function PartyKycPanel({ partyId }: { partyId: number }) {
  const [payload, setPayload] = useState<PartyKycResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [bundleModalOpen, setBundleModalOpen] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteNotice, setRemoteNotice] = useState<string | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!partyId) {
      setError("Party id is invalid.");
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const next = await getPartyKyc(partyId);
      setPayload(next);
      setError(null);
    } catch (err) {
      setPayload(null);
      setError(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [partyId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!partyId) return;
    const handler = () => {
      setRefreshTick((t) => t + 1);
      void load();
    };
    const eventName = `subidha:party-kyc-refresh-${partyId}`;
    window.addEventListener(eventName, handler);
    return () => {
      window.removeEventListener(eventName, handler);
    };
  }, [partyId, load]);

  const emitPartyUpdated = useCallback(() => {
    if (!partyId || typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(`subidha:party-updated-${partyId}`));
  }, [partyId]);

  const handleRemoteBundleCaptured = useCallback(
    async (bundle: HandoverCapturedData) => {
      if (!partyId) return;
      setRemoteBusy(true);
      setRemoteError(null);
      setRemoteNotice(null);
      const savedParts: string[] = [];

      try {
        // 1. Persist Photo / Signature onto single-identity PartyMaster + all linked role profiles
        if (bundle.photo_data || bundle.signature_data) {
          const safeBase = (payload?.owner_name || payload?.display_name || "party").replace(/\s+/g, "_");
          const photoFile = bundle.photo_data
            ? dataUrlToFile(bundle.photo_data, `passport_${safeBase}_${Date.now()}.jpg`)
            : null;
          const sigFile = bundle.signature_data
            ? dataUrlToFile(bundle.signature_data, `signature_${safeBase}_${Date.now()}.png`)
            : null;
          await uploadPartyMediaRequest(`/crm/parties/${partyId}/media/`, {
            photoFile,
            signatureFile: sigFile,
            signatureData: sigFile ? null : bundle.signature_data || null,
          });
          if (photoFile) savedParts.push("Passport Photo");
          if (sigFile || bundle.signature_data) savedParts.push("Signature");
        }

        // 2. Upload Photo ID into the canonical owner KYC store (marked Pending Review for admin personal comparison)
        if (bundle.id_doc_data) {
          const idFile = dataUrlToFile(
            bundle.id_doc_data,
            bundle.id_doc_name || `remote_id_${Date.now()}.jpg`
          );
          const idForm = new FormData();
          idForm.append("file", idFile);
          idForm.append("document_type", bundle.id_doc_type || "AADHAAR");
          idForm.append("category", "ID_PROOF");
          idForm.append("force_review", "true");
          idForm.append("notes", "Uploaded via Party remote KYC link / QR (awaiting admin comparison check)");
          await apiFetch(`/admin/crm/parties/${partyId}/kyc/`, {
            method: "POST",
            body: idForm,
          });
          savedParts.push("Photo ID Document");
        }

        // 3. Upload Supporting / Address proof if supplied
        if (bundle.supporting_doc_data) {
          const suppFile = dataUrlToFile(
            bundle.supporting_doc_data,
            bundle.supporting_doc_name || `remote_supporting_${Date.now()}.pdf`
          );
          const suppForm = new FormData();
          suppForm.append("file", suppFile);
          suppForm.append("document_type", "OTHER");
          suppForm.append("category", "ADDRESS_PROOF");
          suppForm.append("force_review", "true");
          suppForm.append("notes", "Supporting/Address proof via Party remote KYC link / QR");
          await apiFetch(`/admin/crm/parties/${partyId}/kyc/`, {
            method: "POST",
            body: suppForm,
          });
          savedParts.push("Supporting Document");
        }

        if (savedParts.length > 0) {
          setRemoteNotice(
            `Received via remote link and saved to unified database: ${savedParts.join(", ")}. Personally verify side-by-side below and approve Authority KYC Profile.`
          );
        }
        setRefreshTick((t) => t + 1);
        await load();
        emitPartyUpdated();
      } catch (err) {
        setRemoteError(toErrorMessage(err));
      } finally {
        setRemoteBusy(false);
      }
    },
    [partyId, payload?.display_name, payload?.owner_name, load, emitPartyUpdated]
  );

  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground shadow-sm">
        Loading party KYC…
      </div>
    );
  }

  if (error) {
    return (
      <ErrorState title="Unable to load party KYC" description={error} onRetry={() => void load()} />
    );
  }

  if (!payload || !payload.kyc_available || !payload.owner_type || !payload.owner_id) {
    return (
      <EmptyState
        title="KYC not yet available for this party"
        description={
          payload?.reason ||
          "KYC is available after this party is converted or linked to a customer, partner, vendor, or staff profile."
        }
      />
    );
  }

  const ownerLabel = OWNER_LABEL[payload.owner_type] ?? payload.owner_type;
  const siblingKycDocs = (payload.all_kyc_documents ?? []).filter(
    (doc) => doc.owner_type !== payload.owner_type || doc.owner_id !== payload.owner_id
  );
  const otherDocs = payload.other_documents ?? [];

  return (
    <div className="space-y-4" data-party-kyc-linked>
      <div className="rounded-xl border border-border bg-muted/20 px-4 py-3 text-sm space-y-2.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-foreground">
                Linked {ownerLabel}: {payload.owner_name || `#${payload.owner_id}`}
              </span>
              {payload.customer_profile?.is_kyc_approved_profile ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <span>KYC Approved Profile</span>
                </span>
              ) : null}
              {payload.owner_phone ? (
                <span className="text-muted-foreground">· {payload.owner_phone}</span>
              ) : null}
              {payload.owner_email ? (
                <span className="text-muted-foreground">· {payload.owner_email}</span>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Single-identity KYC &amp; documents: photo, signature, KYC documents across linked roles, and contract uploads synchronize automatically in one unified database.
            </p>
            {payload.linked_owners.length > 1 ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {payload.linked_owners.map((lnk) => (
                  <span
                    key={`${lnk.owner_type}-${lnk.owner_id}`}
                    className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground"
                  >
                    {OWNER_LABEL[lnk.owner_type] ?? lnk.owner_type} #{lnk.owner_id}
                    {lnk.is_primary ? " · Primary" : ""}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            disabled={remoteBusy}
            onClick={() => setBundleModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 transition disabled:opacity-50"
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>{remoteBusy ? "Saving Remote KYC…" : "Send Remote KYC Link / QR"}</span>
          </button>
        </div>

        {remoteNotice ? (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            <span>{remoteNotice}</span>
          </div>
        ) : null}

        {remoteError ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {remoteError}
          </div>
        ) : null}
      </div>

      {payload.customer_profile ? (
        <AdminKycPersonalVerificationPanel
          customer={payload.customer_profile}
          extraDocuments={otherDocs}
          refreshTrigger={refreshTick}
          onApproved={() => {
            setRefreshTick((t) => t + 1);
            void load();
            emitPartyUpdated();
          }}
        />
      ) : null}

      <KycDocumentPanel
        key={`party-kyc-${payload.owner_type}-${payload.owner_id}-${refreshTick}`}
        mode="admin"
        owner={payload.owner_type}
        ownerId={payload.owner_id}
        title={`${ownerLabel} KYC Documents & Review`}
        description={`Review the linked ${ownerLabel.toLowerCase()}'s KYC documents. Approvals, rejections and resubmission requests are recorded in the KYC audit trail.`}
      />

      {(siblingKycDocs.length > 0 || otherDocs.length > 0) ? (
        <div className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-foreground">
              Unified Single-Identity Documents (All Linked Roles &amp; Contracts)
            </h4>
            <p className="mt-1 text-xs text-muted-foreground">
              All uploaded documents across this single identity — contracts, rent agreements, handover proofs, and sibling role KYC files.
            </p>
          </div>

          {siblingKycDocs.length > 0 ? (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Sibling Role KYC Documents ({siblingKycDocs.length})
              </div>
              <div className="divide-y divide-border rounded-xl border border-border">
                {siblingKycDocs.map((doc) => {
                  const dlPath = `/admin/crm/parties/${partyId}/kyc/`;
                  const docDl = doc.download_url || dlPath;
                  return (
                    <div
                      key={`${doc.owner_type}-${doc.document_id}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="font-medium text-foreground">
                          <span className="uppercase text-muted-foreground mr-1.5">[{doc.owner_type}]</span>
                          {doc.document_type} #{doc.document_id}
                        </div>
                        <div className="text-muted-foreground">
                          Status: {kycStatusLabel(doc.status)}
                          {doc.uploaded_by ? ` · Uploaded by ${doc.uploaded_by}` : ""}
                        </div>
                      </div>
                      {doc.download_url ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void openAuthenticatedFile(
                                `${docDl}${docDl.includes("?") ? "&" : "?"}inline=1`,
                                `${doc.owner_type}-${doc.document_type}-${doc.document_id}`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void openAuthenticatedFile(
                                docDl,
                                `${doc.owner_type}-${doc.document_type}-${doc.document_id}`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Download</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {otherDocs.length > 0 ? (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Contract &amp; Other Uploaded Documents ({otherDocs.length})
              </div>
              <div className="divide-y divide-border rounded-xl border border-border">
                {otherDocs.map((doc) => {
                  const tone = kycStatusTone(doc.status);
                  const pillCls =
                    tone === "success"
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                      : tone === "danger"
                        ? "bg-red-50 text-red-700 border-red-200"
                        : "bg-amber-50 text-amber-700 border-amber-200";
                  return (
                    <div
                      key={doc.uid}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <FileText className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                            <span>{doc.title || doc.document_type}</span>
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${pillCls}`}>
                              {doc.status || "RECORDED"}
                            </span>
                          </div>
                          <div className="text-muted-foreground">
                            {doc.original_filename ? `${doc.original_filename} · ` : ""}
                            {doc.source === "subscription" && doc.subscription_id
                              ? `Contract #${doc.subscription_id}`
                              : "General Upload"}
                            {doc.notes ? ` · ${doc.notes}` : ""}
                          </div>
                        </div>
                      </div>
                      {doc.download_url ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void openAuthenticatedFile(
                                `${doc.download_url}${doc.download_url.includes("?") ? "&" : "?"}inline=1`,
                                doc.original_filename || doc.title || "document"
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void openAuthenticatedFile(
                                doc.download_url,
                                doc.original_filename || doc.title || "document"
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Download</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {bundleModalOpen ? (
        <MobileHandoverModal
          isOpen={bundleModalOpen}
          onClose={() => setBundleModalOpen(false)}
          sessionType="KYC_BUNDLE"
          title="Remote KYC Link (Photo, Signature & ID)"
          customerId={payload.customer_profile?.id}
          customerName={payload.owner_name || payload.display_name}
          customerPhone={payload.owner_phone}
          customerEmail={payload.owner_email}
          requireSupportingDoc
          onKycBundleCaptured={(bundle) => void handleRemoteBundleCaptured(bundle)}
        />
      ) : null}
    </div>
  );
}
