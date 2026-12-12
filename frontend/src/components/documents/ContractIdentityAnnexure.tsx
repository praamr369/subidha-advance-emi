"use client";

import { useEffect, useState } from "react";

import { API_BASE_URL } from "@/lib/constants";
import { getAccessToken } from "@/lib/auth/tokens";
import { safeDocumentText } from "@/lib/documents/formatters";

export type AttachedPhotoIdProof = {
  id: number;
  source?: string | null;
  document_type?: string | null;
  document_type_label?: string | null;
  category?: string | null;
  status?: string | null;
  original_filename?: string | null;
  download_url?: string | null;
};

type ContractIdentityAnnexureProps = {
  customerName?: string | null;
  customerPhone?: string | null;
  kycStatus?: string | null;
  photoUrl?: string | null;
  signatureUrl?: string | null;
  signatureTimestamp?: string | null;
  photoIdProof?: AttachedPhotoIdProof | null;
};

function resolveFetchUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/api/v1")) {
    const base = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
    return `${base}${url}`;
  }
  return url;
}

export function ContractIdentityAnnexure({
  customerName,
  customerPhone,
  kycStatus,
  photoUrl,
  signatureUrl,
  signatureTimestamp,
  photoIdProof,
}: ContractIdentityAnnexureProps) {
  const [idProofPreviewUrl, setIdProofPreviewUrl] = useState<string | null>(null);
  const [idProofIsPdf, setIdProofIsPdf] = useState(false);

  useEffect(() => {
    const rawUrl = photoIdProof?.download_url;
    if (!rawUrl) {
      setIdProofPreviewUrl(null);
      setIdProofIsPdf(false);
      return;
    }

    const lowerFilename = (photoIdProof?.original_filename || rawUrl).toLowerCase();
    const looksLikePdf = /\.pdf(\?|$)/i.test(lowerFilename);
    const needsAuthFetch = rawUrl.includes("/kyc-documents/") || rawUrl.includes("/kyc/documents/");

    if (!needsAuthFetch) {
      setIdProofIsPdf(looksLikePdf);
      setIdProofPreviewUrl(looksLikePdf ? null : rawUrl);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;

    async function loadProtectedIdProof() {
      try {
        const token = getAccessToken();
        const res = await fetch(resolveFetchUrl(rawUrl!), {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!res.ok) return;
        const contentType = (res.headers.get("content-type") || "").toLowerCase();
        const blob = await res.blob();
        if (cancelled) return;
        if (contentType.includes("pdf") || looksLikePdf) {
          setIdProofIsPdf(true);
          setIdProofPreviewUrl(null);
        } else if (contentType.startsWith("image/") || /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(lowerFilename)) {
          objectUrl = URL.createObjectURL(blob);
          setIdProofIsPdf(false);
          setIdProofPreviewUrl(objectUrl);
        }
      } catch {
        // Non-fatal fallback: keep metadata badge visible
      }
    }

    void loadProtectedIdProof();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [photoIdProof?.download_url, photoIdProof?.original_filename]);

  if (!photoUrl && !signatureUrl && !photoIdProof) {
    return null;
  }

  return (
    <section className="document-card document-no-break my-6 rounded-xl border border-[#d9c39c] bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eadcc6] pb-3">
        <div>
          <div className="text-xs font-black uppercase tracking-[0.14em] text-[#6f4e27]">
            Customer Identity, Signature &amp; Photo ID Proof Annexure
          </div>
          <div className="mt-0.5 text-[11px] text-[#7c6a56]">
            {safeDocumentText(customerName)} · {safeDocumentText(customerPhone)} · KYC: {safeDocumentText(kycStatus, "ON FILE")}
          </div>
        </div>
        <span className="rounded-full border border-[#d9c39c] bg-[#fff6e4] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#6f4e27]">
          Verified Party Attachment
        </span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {/* 1. Passport / Profile Photograph */}
        <div className="rounded-lg border border-[#eadcc6] bg-[#fffaf0]/60 p-3">
          <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a5a22]">
            1. Passport / Profile Photograph
          </div>
          <div className="mt-2 flex items-center justify-center rounded-md border border-[#eadcc6] bg-white p-2 min-h-[120px]">
            {photoUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={photoUrl}
                alt="Customer passport photo"
                className="max-h-36 max-w-full rounded object-contain"
              />
            ) : (
              <span className="text-xs text-[#8a7255]">No photograph on file</span>
            )}
          </div>
        </div>

        {/* 2. Customer Signature */}
        <div className="rounded-lg border border-[#eadcc6] bg-[#fffaf0]/60 p-3">
          <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a5a22]">
            2. Customer Signature
          </div>
          <div className="mt-2 flex items-center justify-center rounded-md border border-[#eadcc6] bg-white p-2 min-h-[120px]">
            {signatureUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={signatureUrl}
                alt="Customer signature"
                className="max-h-28 max-w-full object-contain filter contrast-125"
              />
            ) : (
              <span className="text-xs text-[#8a7255]">No signature recorded</span>
            )}
          </div>
          {signatureTimestamp ? (
            <div className="mt-1.5 text-[10px] text-[#7c6a56]">Recorded: {signatureTimestamp}</div>
          ) : null}
        </div>
      </div>

      {/* 3. Attached Photo ID Proof */}
      <div className="mt-4 rounded-lg border border-[#eadcc6] bg-[#fffaf0]/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[10px] font-black uppercase tracking-[0.12em] text-[#8a5a22]">
            3. Attached Photo ID Proof (Aadhaar / Voter ID / PAN / Passport / Driving License)
          </div>
          {photoIdProof ? (
            <span className="text-[11px] font-semibold text-[#6f4e27]">
              {safeDocumentText(photoIdProof.document_type_label || photoIdProof.document_type)} · {safeDocumentText(photoIdProof.status, "ON FILE")}
            </span>
          ) : null}
        </div>

        {photoIdProof ? (
          <div className="mt-2">
            {idProofPreviewUrl ? (
              <div className="flex justify-center rounded-md border border-[#eadcc6] bg-white p-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={idProofPreviewUrl}
                  alt={photoIdProof.document_type_label || "Customer Photo ID Proof"}
                  className="max-h-80 max-w-full object-contain"
                />
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-[#d9c39c] bg-white px-4 py-3 text-xs text-[#6f5c46]">
                {idProofIsPdf
                  ? `PDF Identity Document Attached: ${photoIdProof.original_filename || photoIdProof.document_type_label || "ID Proof"} (included in Customer KYC dossier).`
                  : `Identity Proof On File: ${photoIdProof.document_type_label || photoIdProof.document_type} (${photoIdProof.original_filename || "KYC record"}).`}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-2 text-xs text-[#8a7255]">
            No Aadhaar, Voter ID, PAN, or Passport photo ID proof uploaded on file yet.
          </div>
        )}
      </div>
    </section>
  );
}
