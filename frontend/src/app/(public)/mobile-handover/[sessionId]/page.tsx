"use client";

import { use, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  FileCheck2,
  PenTool,
  ShieldCheck,
  Smartphone,
  Upload,
  UserCheck,
} from "lucide-react";
import SignatureCanvas from "@/components/forms/SignatureCanvas";
import PassportPhotoStudio from "@/components/kyc/PassportPhotoStudio";
import {
  extractCustomerQuery,
  getHandoverSession,
  submitHandoverSession,
  type HandoverSession,
} from "@/services/mobile-handover";

interface Props {
  params: Promise<{ sessionId: string }>;
}

const ID_DOC_OPTIONS = [
  { value: "AADHAAR", label: "Aadhaar Card (Masked)" },
  { value: "PAN", label: "PAN Card" },
  { value: "VOTER_ID", label: "Voter ID" },
  { value: "DRIVING_LICENSE", label: "Driving License" },
  { value: "PASSPORT", label: "Passport" },
  { value: "OTHER", label: "Other Official ID" },
];

export default function MobileHandoverPage({ params }: Props) {
  const resolved = use(params);
  const sessionId = resolved.sessionId;

  const [session, setSession] = useState<HandoverSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Signature state (draw OR upload)
  const [sigMode, setSigMode] = useState<"draw" | "upload">("draw");
  const [signatureData, setSignatureData] = useState<string | null>(null);
  const [signatureFile, setSignatureFile] = useState<File | null>(null);

  // Passport Photo state
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoData, setPhotoData] = useState<string | null>(null);

  // Remote KYC document state (for KYC_BUNDLE)
  const [idDocType, setIdDocType] = useState("AADHAAR");
  const [idDocFile, setIdDocFile] = useState<File | null>(null);
  const [supportingDocFile, setSupportingDocFile] = useState<File | null>(null);

  // Customer ID state
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerCode, setCustomerCode] = useState("");
  const [customerName, setCustomerName] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  const handlePhoneInputChange = (val: string) => {
    const parsed = extractCustomerQuery(val);
    if (parsed.phone) {
      setCustomerPhone(parsed.phone);
    } else {
      setCustomerPhone(val);
    }
    if (parsed.customer_code) {
      setCustomerCode(parsed.customer_code);
    }
  };

  const handleCardFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanNotice("Analyzing card image...");
    setError(null);

    if (typeof window !== "undefined" && "BarcodeDetector" in window) {
      try {
        const detector = new (window as unknown as {
          BarcodeDetector: new (opts: { formats: string[] }) => {
            detect: (image: ImageBitmap) => Promise<Array<{ rawValue: string }>>;
          };
        }).BarcodeDetector({
          formats: ["qr_code", "ean_13", "code_128", "code_39"],
        });
        const bitmap = await createImageBitmap(file);
        const codes = await detector.detect(bitmap);
        if (codes.length > 0 && codes[0].rawValue) {
          const parsed = extractCustomerQuery(codes[0].rawValue);
          if (parsed.phone) setCustomerPhone(parsed.phone);
          if (parsed.customer_code) setCustomerCode(parsed.customer_code);
          setScanNotice("✓ Barcode / QR detected from card!");
          return;
        } else {
          setScanNotice("No barcode/QR found in photo. You can type phone number directly.");
        }
      } catch {
        setScanNotice("Could not auto-read card. Please enter phone number.");
      }
    } else {
      setScanNotice("Auto-scanning not supported on this browser. Please enter phone number.");
    }
  };

  useEffect(() => {
    let active = true;
    getHandoverSession(sessionId)
      .then((res) => {
        if (!active) return;
        setSession(res);
        if (res.status === "COMPLETED") {
          setSubmitted(true);
        }
        if (res.customer_phone) setCustomerPhone(res.customer_phone);
        if (res.customer_name) setCustomerName(res.customer_name);
        if (res.id_doc_type_hint) setIdDocType(res.id_doc_type_hint);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Handover session expired or invalid.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [sessionId]);

  const handleSignatureSubmit = async () => {
    if (!signatureData && !signatureFile) return;
    setSubmitting(true);
    setError(null);
    try {
      if (signatureFile) {
        const form = new FormData();
        form.append("signature_file", signatureFile);
        await submitHandoverSession(sessionId, form);
      } else {
        await submitHandoverSession(sessionId, {
          signature_data: signatureData,
        });
      }
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to transmit signature.");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePassportPhotoSubmit = async () => {
    if (!photoFile && !photoData) return;
    setSubmitting(true);
    setError(null);
    try {
      const form = new FormData();
      if (photoFile) {
        form.append("photo_file", photoFile);
      } else if (photoData) {
        form.append("photo_data", photoData);
      }
      await submitHandoverSession(sessionId, form);
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload passport photo.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleKycBundleSubmit = async () => {
    if (!photoFile && !photoData && !signatureFile && !signatureData && !idDocFile && !supportingDocFile) {
      setError("Please upload or capture your passport photo, signature, or ID proof first.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const form = new FormData();
      if (photoFile) form.append("photo_file", photoFile);
      else if (photoData) form.append("photo_data", photoData);

      if (signatureFile) form.append("signature_file", signatureFile);
      else if (signatureData) form.append("signature_data", signatureData);

      if (idDocFile) {
        form.append("id_doc_file", idDocFile);
        form.append("id_doc_name", idDocFile.name);
        form.append("id_doc_type", idDocType);
      }
      if (supportingDocFile) {
        form.append("supporting_doc_file", supportingDocFile);
        form.append("supporting_doc_name", supportingDocFile.name);
      }

      await submitHandoverSession(sessionId, form);
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to transmit KYC uploads.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCustomerIdSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const phone = customerPhone.trim();
    const code = customerCode.trim();
    if (!phone && !code) {
      setError("Please provide customer phone number or customer code.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await submitHandoverSession(sessionId, {
        phone: phone || undefined,
        customer_code: code || undefined,
        name: customerName || undefined,
      });
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to transmit customer ID to laptop.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-3 border-primary border-t-transparent" />
          <p className="text-sm font-medium text-slate-600">Connecting to Subidha onboarding session…</p>
        </div>
      </div>
    );
  }

  if (error && !session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="w-full max-w-sm rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-red-600">
            <AlertCircle className="h-6 w-6" />
          </div>
          <h2 className="mt-3 text-base font-bold text-slate-900">Link Expired</h2>
          <p className="mt-1 text-xs text-slate-600">{error}</p>
          <p className="mt-4 text-[11px] text-slate-500">
            Please ask Subidha Furniture staff to generate a fresh QR code or upload link.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 sm:py-8">
      <div className="mx-auto max-w-lg">
        {/* Header */}
        <div className="mb-5 text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
            <Smartphone className="h-3.5 w-3.5" />
            <span>Subidha Furniture — Secure Onboarding</span>
          </div>
          <h1 className="mt-2 text-xl font-bold tracking-tight text-slate-900">
            {session?.title || "Mobile Handover"}
          </h1>
          {session?.customer_name && (
            <p className="mt-1 text-xs font-medium text-slate-600">
              Customer: <span className="font-semibold text-slate-900">{session.customer_name}</span>
            </p>
          )}
        </div>

        {submitted ? (
          <div className="rounded-2xl border border-emerald-200 bg-white p-6 text-center shadow-sm">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h2 className="mt-3 text-lg font-bold text-slate-900">Submitted for Verification!</h2>
            <p className="mt-1 text-xs text-slate-600">
              {session?.session_type === "PASSPORT_PHOTO"
                ? "Your passport-type photo has been received live on the store screen."
                : session?.session_type === "KYC_BUNDLE"
                  ? "Your passport photo, digital signature, and documents have been transmitted for personal admin review & KYC approval."
                  : session?.session_type === "SIGNATURE"
                    ? "Your digital signature has been received live on the store screen."
                    : "Your customer ID has been received live on the store screen."}
            </p>
            <p className="mt-4 text-[11px] text-slate-500">
              Once our verifying authority checks your documents &amp; photo match, your KYC profile will be approved. You can now close this tab.
            </p>
          </div>
        ) : session?.session_type === "PASSPORT_PHOTO" ? (
          /* Passport Photo Studio Flow */
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
            <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
              <strong>Passport Photo Guide:</strong> Upload a clear front-facing photo or take a selfie, then drag &amp; zoom until your face fits cleanly inside the oval on a light background.
            </div>

            <PassportPhotoStudio
              compact
              onChange={(file, dataUrl) => {
                setPhotoFile(file);
                setPhotoData(dataUrl);
                setError(null);
              }}
            />

            {error && (
              <div className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={handlePassportPhotoSubmit}
              disabled={(!photoFile && !photoData) || submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              <span>Transmit Passport Photo</span>
            </button>
          </div>
        ) : session?.session_type === "KYC_BUNDLE" ? (
          /* Complete Remote KYC Onboarding Bundle */
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs text-emerald-950">
              <div className="font-semibold flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-emerald-700" />
                <span>Remote KYC Submission</span>
              </div>
              <p className="mt-1 text-emerald-900/90">
                Upload your passport-style photo, signature, and photo ID proof. An admin will personally compare them with your ID document before approving your KYC profile.
              </p>
            </div>

            {/* 1. Perfect Passport Photo */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <PassportPhotoStudio
                compact
                label="1 · Customer Passport-Type Photo"
                onChange={(file, dataUrl) => {
                  setPhotoFile(file);
                  setPhotoData(dataUrl);
                  setError(null);
                }}
              />
            </div>

            {/* 2. Signature Capture */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <PenTool className="h-3.5 w-3.5 text-primary" />
                  2 · Customer Signature
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSigMode("draw")}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                      sigMode === "draw" ? "bg-primary text-primary-foreground" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    Draw Signature
                  </button>
                  <button
                    type="button"
                    onClick={() => setSigMode("upload")}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                      sigMode === "upload" ? "bg-primary text-primary-foreground" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    Upload Image
                  </button>
                </div>
              </div>

              {sigMode === "draw" ? (
                <SignatureCanvas
                  height={160}
                  label="Sign inside the box"
                  onChange={(file, dataUrl) => {
                    setSignatureFile(file);
                    setSignatureData(dataUrl);
                    setError(null);
                  }}
                />
              ) : (
                <div className="space-y-2">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setSignatureFile(f);
                      setSignatureData(f ? URL.createObjectURL(f) : null);
                      setError(null);
                    }}
                    className="block w-full text-xs"
                  />
                  {signatureFile ? (
                    <div className="text-xs font-medium text-emerald-700">
                      ✓ Selected: {signatureFile.name}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {/* 3. Photo ID & Supporting Document */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <FileCheck2 className="h-4 w-4 text-primary" />
                <span>3 · Photo ID Proof &amp; Supporting Document</span>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  ID Document Type
                </label>
                <select
                  value={idDocType}
                  onChange={(e) => setIdDocType(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  {ID_DOC_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Upload Clear Photo or PDF of Photo ID (Photo &amp; Signature Visible)
                </label>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={(e) => {
                    setIdDocFile(e.target.files?.[0] ?? null);
                    setError(null);
                  }}
                  className="block w-full text-xs"
                />
                {idDocFile && (
                  <p className="mt-1 text-[11px] font-semibold text-emerald-700">✓ {idDocFile.name}</p>
                )}
              </div>

              {session.require_supporting_doc ? (
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Rent Agreement / Address Tenancy Proof (Optional / Rent &amp; Lease)
                  </label>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    onChange={(e) => {
                      setSupportingDocFile(e.target.files?.[0] ?? null);
                      setError(null);
                    }}
                    className="block w-full text-xs"
                  />
                  {supportingDocFile && (
                    <p className="mt-1 text-[11px] font-semibold text-emerald-700">✓ {supportingDocFile.name}</p>
                  )}
                </div>
              ) : null}
            </div>

            {error && (
              <div className="rounded-lg bg-red-50 p-3 text-xs text-red-700">
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={handleKycBundleSubmit}
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3.5 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              <span>Submit Remote KYC &amp; Media to Admin</span>
            </button>
          </div>
        ) : session?.session_type === "SIGNATURE" ? (
          /* Signature Flow */
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <PenTool className="h-3.5 w-3.5 text-primary" />
                Customer Signature
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSigMode("draw")}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                    sigMode === "draw" ? "bg-primary text-primary-foreground" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  Draw
                </button>
                <button
                  type="button"
                  onClick={() => setSigMode("upload")}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                    sigMode === "upload" ? "bg-primary text-primary-foreground" : "bg-slate-100 text-slate-600"
                  }`}
                >
                  Upload Photo
                </button>
              </div>
            </div>

            {sigMode === "draw" ? (
              <div className="overflow-hidden rounded-xl border border-slate-300 bg-slate-50">
                <SignatureCanvas
                  height={200}
                  label="Sign inside the box"
                  onChange={(file, dataUrl) => {
                    setSignatureFile(file);
                    setSignatureData(dataUrl);
                  }}
                />
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSignatureFile(f);
                    setSignatureData(f ? URL.createObjectURL(f) : null);
                  }}
                  className="block w-full text-xs"
                />
                <p className="text-[11px] text-slate-500">
                  Upload a clear photo of your signature on white paper.
                </p>
              </div>
            )}

            {error && (
              <div className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={handleSignatureSubmit}
              disabled={(!signatureData && !signatureFile) || submitting}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              <span>Transmit Signature</span>
            </button>
          </div>
        ) : (
          /* Customer ID Flow */
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <UserCheck className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Send Customer ID to Laptop</h3>
                <p className="text-[11px] text-slate-600">Instantly links your account on the billing screen</p>
              </div>
            </div>

            <form onSubmit={handleCustomerIdSubmit} className="space-y-3">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={handleCardFileSelect}
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-primary/30 bg-primary/5 py-2.5 text-xs font-semibold text-primary hover:bg-primary/10 transition"
              >
                <Camera className="h-4 w-4" />
                <span>📷 Scan Customer Card / QR with Camera</span>
              </button>

              {scanNotice && (
                <div className="rounded-lg bg-blue-50 p-2 text-center text-xs font-medium text-blue-700">
                  {scanNotice}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Registered Mobile Number
                </label>
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => handlePhoneInputChange(e.target.value)}
                  placeholder="e.g. 9476490946"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Customer Code / ID (Optional)
                </label>
                <input
                  type="text"
                  value={customerCode}
                  onChange={(e) => setCustomerCode(e.target.value.toUpperCase())}
                  placeholder="e.g. CUST-1042"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-mono text-slate-900 outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
              </div>

              {error && (
                <div className="rounded-lg bg-red-50 p-2.5 text-xs text-red-700">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || (!customerPhone.trim() && !customerCode.trim())}
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 disabled:opacity-50"
              >
                {submitting ? (
                  <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                ) : (
                  <UserCheck className="h-4 w-4" />
                )}
                <span>Fetch Directly to Laptop</span>
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
