"use client";

import React, { useState } from "react";
import { Camera, CheckCircle2, FileSignature, Smartphone, Upload } from "lucide-react";

import SignatureCanvas from "@/components/forms/SignatureCanvas";
import PassportPhotoStudio from "@/components/kyc/PassportPhotoStudio";
import dynamic from "next/dynamic";
const MobileHandoverModal = dynamic(() => import("@/components/handover/MobileHandoverModal"), { ssr: false });
import { apiFetch } from "@/lib/api";
import { dataUrlToFile, type HandoverSessionType } from "@/services/mobile-handover";

export type PartyMediaResult = {
  profile_photo_url?: string | null;
  photo_url?: string | null;
  signature_url?: string | null;
  signature_updated_at?: string | null;
  party_id?: number | null;
  detail?: string;
};

export async function uploadPartyMediaRequest(
  path: string,
  options: {
    photoFile?: File | null;
    signatureFile?: File | null;
    signatureData?: string | null;
    photoFieldName?: string;
    signatureFieldName?: string;
  }
): Promise<PartyMediaResult> {
  const form = new FormData();
  if (options.photoFile) {
    form.append(options.photoFieldName || "photo", options.photoFile);
  }
  if (options.signatureFile) {
    form.append(options.signatureFieldName || "signature", options.signatureFile);
  }
  if (options.signatureData && !options.signatureFile) {
    form.append("signature_data", options.signatureData);
  }
  return apiFetch<PartyMediaResult>(path, {
    method: "POST",
    body: form,
  });
}

type PartyMediaPanelProps = {
  title?: string;
  description?: string;
  photoUrl?: string | null;
  signatureUrl?: string | null;
  signatureUpdatedAt?: string | null;
  entityLabel?: string;
  entityName?: string;
  entityPhone?: string;
  entityEmail?: string;
  customerId?: number;
  photoUploadPath: string;
  signatureUploadPath: string;
  photoFieldName?: string;
  signatureFieldName?: string;
  allowCameraCapture?: boolean;
  allowPassportStudio?: boolean;
  allowRemoteCapture?: boolean;
  onUpdated?: (result: PartyMediaResult) => void;
};

function formatTimestamp(value?: string | null): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleString("en-IN");
}

function toMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Upload failed. Please try a valid JPG, PNG, or WEBP image (max 5 MB).";
}

export default function PartyMediaPanel({
  title = "Profile Photo & Registered Signature",
  description = "Saved directly to the single identity profile (Party Master & all linked roles) for contracts, KYC verification, and official papers.",
  photoUrl,
  signatureUrl,
  signatureUpdatedAt,
  entityLabel = "Party",
  entityName,
  entityPhone,
  entityEmail,
  customerId,
  photoUploadPath,
  signatureUploadPath,
  photoFieldName = "photo",
  signatureFieldName = "signature",
  allowCameraCapture = true,
  allowPassportStudio = true,
  allowRemoteCapture = false,
  onUpdated,
}: PartyMediaPanelProps) {
  const [photoInputMode, setPhotoInputMode] = useState<"passport" | "upload">(
    allowPassportStudio ? "passport" : "upload"
  );
  const [selectedPhoto, setSelectedPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const [sigMode, setSigMode] = useState<"draw" | "upload">("draw");
  const [selectedSigFile, setSelectedSigFile] = useState<File | null>(null);
  const [sigDataUrl, setSigDataUrl] = useState<string | null>(null);
  const [sigBusy, setSigBusy] = useState(false);

  const [remoteModal, setRemoteModal] = useState<{
    sessionType: HandoverSessionType;
    title: string;
  } | null>(null);

  const [currentPhotoUrl, setCurrentPhotoUrl] = useState<string | null>(photoUrl ?? null);
  const [currentSigUrl, setCurrentSigUrl] = useState<string | null>(signatureUrl ?? null);
  const [currentSigUpdated, setCurrentSigUpdated] = useState<string | null>(signatureUpdatedAt ?? null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  React.useEffect(() => {
    setCurrentPhotoUrl(photoUrl ?? null);
  }, [photoUrl]);

  React.useEffect(() => {
    setCurrentSigUrl(signatureUrl ?? null);
  }, [signatureUrl]);

  React.useEffect(() => {
    setCurrentSigUpdated(signatureUpdatedAt ?? null);
  }, [signatureUpdatedAt]);

  React.useEffect(() => {
    return () => {
      if (photoPreview && photoPreview.startsWith("blob:")) {
        URL.revokeObjectURL(photoPreview);
      }
    };
  }, [photoPreview]);

  React.useEffect(() => {
    return () => {
      if (sigDataUrl && sigDataUrl.startsWith("blob:")) {
        URL.revokeObjectURL(sigDataUrl);
      }
    };
  }, [sigDataUrl]);

  function handleSelectPhoto(file: File | null, customPreview?: string | null) {
    if (photoPreview && photoPreview.startsWith("blob:")) {
      URL.revokeObjectURL(photoPreview);
    }
    setSelectedPhoto(file);
    if (customPreview !== undefined) {
      setPhotoPreview(customPreview);
    } else {
      setPhotoPreview(file ? URL.createObjectURL(file) : null);
    }
    setError(null);
    setNotice(null);
  }

  async function savePhotoFile(file: File, successMessage?: string) {
    setPhotoBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadPartyMediaRequest(photoUploadPath, {
        photoFile: file,
        photoFieldName,
      });
      const nextUrl = res.profile_photo_url ?? res.photo_url ?? photoPreview;
      if (nextUrl) setCurrentPhotoUrl(nextUrl);
      setSelectedPhoto(null);
      setPhotoPreview(null);
      setNotice(
        successMessage ||
          `${entityLabel} passport/profile photo saved to unified single-identity database.`
      );
      onUpdated?.(res);
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleSavePhoto() {
    if (!selectedPhoto) {
      setError(`Choose or capture a ${entityLabel.toLowerCase()} photo first.`);
      return;
    }
    await savePhotoFile(selectedPhoto);
  }

  async function saveSignaturePayload(
    file: File | null,
    dataUrl: string | null,
    successMessage?: string
  ) {
    setSigBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadPartyMediaRequest(signatureUploadPath, {
        signatureFile: file,
        signatureData: file ? null : dataUrl,
        signatureFieldName,
      });
      if (res.signature_url) setCurrentSigUrl(res.signature_url);
      if (res.signature_updated_at) setCurrentSigUpdated(res.signature_updated_at);
      setSelectedSigFile(null);
      setSigDataUrl(null);
      setNotice(
        successMessage ||
          `${entityLabel} signature saved to unified single-identity database.`
      );
      onUpdated?.(res);
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setSigBusy(false);
    }
  }

  async function handleSaveSignature() {
    if (!selectedSigFile && !sigDataUrl) {
      setError("Draw a signature on screen or upload a signature image first.");
      return;
    }
    await saveSignaturePayload(selectedSigFile, sigDataUrl);
  }

  const displayedPhoto = photoPreview || currentPhotoUrl;
  const displayedSig = sigDataUrl || currentSigUrl;
  const formattedSigTime = formatTimestamp(currentSigUpdated);

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-5">
      <div>
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Passport / Profile Photograph */}
        <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Camera className="h-4 w-4 text-primary" />
              <span>Passport / Profile Photo</span>
              {currentPhotoUrl ? (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                  On File
                </span>
              ) : (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  Not Uploaded
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {allowPassportStudio ? (
                <button
                  type="button"
                  onClick={() => setPhotoInputMode("passport")}
                  className={`rounded-lg px-2 py-1 text-xs font-medium transition ${
                    photoInputMode === "passport"
                      ? "bg-primary text-primary-foreground"
                      : "bg-background border border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  ✂ Passport Crop
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setPhotoInputMode("upload")}
                className={`rounded-lg px-2 py-1 text-xs font-medium transition ${
                  photoInputMode === "upload"
                    ? "bg-primary text-primary-foreground"
                    : "bg-background border border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                📁 File
              </button>
              {allowRemoteCapture ? (
                <button
                  type="button"
                  onClick={() =>
                    setRemoteModal({
                      sessionType: "PASSPORT_PHOTO",
                      title: `${entityLabel} Passport Photo Upload`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 transition"
                >
                  <Smartphone className="h-3 w-3" />
                  <span>Link / QR</span>
                </button>
              ) : null}
            </div>
          </div>

          {photoInputMode === "passport" && allowPassportStudio ? (
            <div className="space-y-3">
              {currentPhotoUrl ? (
                <div className="flex items-center gap-3 rounded-xl border border-border bg-background p-2.5">
                  <div className="flex h-16 w-[50px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={currentPhotoUrl}
                      alt={`${entityLabel} photo`}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <div className="font-semibold text-foreground">Current Saved Photo on Single Identity</div>
                    <div>Crop/upload a new passport portrait below or send Link / QR to replace across Party &amp; linked profiles.</div>
                  </div>
                </div>
              ) : null}
              <PassportPhotoStudio
                compact
                disabled={photoBusy}
                initialPreviewUrl={photoPreview || currentPhotoUrl}
                onChange={(file, dataUrl) => handleSelectPhoto(file, dataUrl)}
              />
              {selectedPhoto ? (
                <button
                  type="button"
                  disabled={photoBusy}
                  onClick={() => void handleSavePhoto()}
                  className="inline-flex h-9 items-center gap-2 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {photoBusy ? "Saving..." : currentPhotoUrl ? "Save & Replace Passport Photo" : "Save Passport Photo"}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
              <div className="flex h-28 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-background">
                {displayedPhoto ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={displayedPhoto}
                    alt={`${entityLabel} photo`}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="px-2 text-center text-[11px] text-muted-foreground">No photo</span>
                )}
              </div>

              <div className="flex-1 space-y-2 w-full">
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  capture={allowCameraCapture ? "user" : undefined}
                  onChange={(event) => handleSelectPhoto(event.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-muted"
                />
                <p className="text-[11px] text-muted-foreground">
                  Passport photo or portrait image (JPG, PNG, WEBP, max 5 MB). Saved across contracts, Party, and linked role profiles.
                </p>
                <button
                  type="button"
                  disabled={!selectedPhoto || photoBusy}
                  onClick={() => void handleSavePhoto()}
                  className="inline-flex h-9 items-center gap-2 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {photoBusy ? "Uploading..." : currentPhotoUrl ? "Replace Photo" : "Upload Photo"}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Registered Party Signature */}
        <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <FileSignature className="h-4 w-4 text-primary" />
              <span>Party Profile Signature</span>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setSigMode("draw")}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  sigMode === "draw"
                    ? "bg-primary text-primary-foreground"
                    : "bg-background border border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                Draw
              </button>
              <button
                type="button"
                onClick={() => setSigMode("upload")}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  sigMode === "upload"
                    ? "bg-primary text-primary-foreground"
                    : "bg-background border border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                Upload Image
              </button>
              {allowRemoteCapture ? (
                <button
                  type="button"
                  onClick={() =>
                    setRemoteModal({
                      sessionType: "SIGNATURE",
                      title: `${entityLabel} Digital Signature`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 transition"
                >
                  <Smartphone className="h-3 w-3" />
                  <span>Link / QR Sign</span>
                </button>
              ) : null}
            </div>
          </div>

          {displayedSig ? (
            <div className="rounded-xl border border-border bg-white p-2.5">
              <div className="text-[11px] font-medium text-muted-foreground mb-1">
                {sigDataUrl ? "Pending Signature Preview" : "Saved Party Signature"}
                {formattedSigTime && !sigDataUrl ? ` · Saved ${formattedSigTime}` : ""}
              </div>
              <div className="flex h-16 items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={displayedSig}
                  alt={`${entityLabel} signature`}
                  className="max-h-14 max-w-full object-contain filter contrast-125"
                />
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-background/70 px-3 py-2 text-xs text-muted-foreground">
              No saved signature yet. Draw below, upload scan, or send Link / QR Sign.
            </div>
          )}

          {sigMode === "draw" ? (
            <SignatureCanvas
              height={130}
              label={`${entityLabel} Signature Pad`}
              onChange={(file, dataUrl) => {
                setSelectedSigFile(file);
                setSigDataUrl(dataUrl);
                setError(null);
                setNotice(null);
              }}
            />
          ) : (
            <div className="space-y-2">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null;
                  setSelectedSigFile(file);
                  setSigDataUrl(file ? URL.createObjectURL(file) : null);
                  setError(null);
                  setNotice(null);
                }}
                className="block w-full text-xs text-muted-foreground file:mr-3 file:rounded-lg file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground hover:file:bg-muted"
              />
            </div>
          )}

          <button
            type="button"
            disabled={(!selectedSigFile && !sigDataUrl) || sigBusy}
            onClick={() => void handleSaveSignature()}
            className="inline-flex h-9 items-center gap-2 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {sigBusy ? "Saving Signature..." : currentSigUrl ? "Update Signature" : "Save Signature"}
          </button>
        </div>
      </div>

      {remoteModal ? (
        <MobileHandoverModal
          isOpen={Boolean(remoteModal)}
          onClose={() => setRemoteModal(null)}
          sessionType={remoteModal.sessionType}
          title={remoteModal.title}
          customerId={customerId}
          customerName={entityName}
          customerPhone={entityPhone}
          customerEmail={entityEmail}
          onPhotoCaptured={(dataUrl) => {
            const file = dataUrlToFile(
              dataUrl,
              `passport_${(entityName || entityLabel).replace(/\s+/g, "_")}_${Date.now()}.jpg`
            );
            void savePhotoFile(
              file,
              "Passport-type photo received via remote link/QR and saved to single-identity database."
            );
          }}
          onSignatureCaptured={(dataUrl) => {
            const file = dataUrlToFile(
              dataUrl,
              `signature_${(entityName || entityLabel).replace(/\s+/g, "_")}_${Date.now()}.png`
            );
            void saveSignaturePayload(
              file,
              dataUrl,
              "Signature received via remote link/QR and saved to single-identity database."
            );
          }}
        />
      ) : null}
    </div>
  );
}
