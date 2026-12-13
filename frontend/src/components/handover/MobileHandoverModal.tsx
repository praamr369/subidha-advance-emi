"use client";

import { useEffect, useRef, useState } from "react";
import QRCode from "react-qr-code";
import { Check, CheckCircle2, Copy, Mail, MessageSquare, Share2, Smartphone, X } from "lucide-react";
import {
  createHandoverSession,
  getHandoverSession,
  type HandoverCapturedData,
  type HandoverSessionType,
} from "@/services/mobile-handover";

interface Props {
  sessionType: HandoverSessionType;
  title: string;
  customerId?: number;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  planType?: string;
  idDocTypeHint?: string;
  requireSupportingDoc?: boolean;
  isOpen: boolean;
  onClose: () => void;
  onSignatureCaptured?: (dataUrl: string) => void;
  onPhotoCaptured?: (dataUrl: string) => void;
  onKycBundleCaptured?: (data: HandoverCapturedData) => void;
  onCustomerCaptured?: (data: { phone?: string; customer_code?: string; name?: string }) => void;
}

export default function MobileHandoverModal({
  sessionType,
  title,
  customerId,
  customerName,
  customerPhone,
  customerEmail,
  planType,
  idDocTypeHint,
  requireSupportingDoc,
  isOpen,
  onClose,
  onSignatureCaptured,
  onPhotoCaptured,
  onKycBundleCaptured,
  onCustomerCaptured,
}: Props) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);
  const [copied, setCopied] = useState(false);

  const pollIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const origin = typeof window !== "undefined" && window.location.origin
    ? window.location.origin
    : "https://subidhafurnitureasansol.com";

  // Initialize session
  useEffect(() => {
    if (!isOpen) return;

    let active = true;
    setLoading(true);
    setError(null);
    setCompleted(false);
    setCopied(false);
    setSessionId(null);

    createHandoverSession({
      session_type: sessionType,
      title,
      customer_id: customerId,
      customer_name: customerName,
      customer_phone: customerPhone,
      plan_type: planType,
      id_doc_type_hint: idDocTypeHint,
      require_supporting_doc: requireSupportingDoc,
    })
      .then((res) => {
        if (!active) return;
        setSessionId(res.session_id);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to initiate mobile sync session.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, [
    isOpen,
    sessionType,
    title,
    customerId,
    customerName,
    customerPhone,
    planType,
    idDocTypeHint,
    requireSupportingDoc,
  ]);

  // Polling for completion
  useEffect(() => {
    if (!sessionId || !isOpen || completed) return;

    pollIntervalRef.current = setInterval(async () => {
      try {
        const res = await getHandoverSession(sessionId);
        if (res.status === "COMPLETED") {
          setCompleted(true);
          if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);

          if (sessionType === "SIGNATURE" && res.data?.signature_data) {
            onSignatureCaptured?.(res.data.signature_data);
          } else if (sessionType === "PASSPORT_PHOTO" && res.data?.photo_data) {
            onPhotoCaptured?.(res.data.photo_data);
          } else if (sessionType === "KYC_BUNDLE" && res.data) {
            if (res.data.photo_data) onPhotoCaptured?.(res.data.photo_data);
            if (res.data.signature_data) onSignatureCaptured?.(res.data.signature_data);
            onKycBundleCaptured?.(res.data);
          } else if (sessionType === "CUSTOMER_ID" && res.data) {
            onCustomerCaptured?.(res.data);
          }

          setTimeout(() => {
            onClose();
          }, 1200);
        }
      } catch {
        // Poll fail-soft
      }
    }, 1500);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, [
    sessionId,
    isOpen,
    completed,
    sessionType,
    onSignatureCaptured,
    onPhotoCaptured,
    onKycBundleCaptured,
    onCustomerCaptured,
    onClose,
  ]);

  if (!isOpen) return null;

  const mobileUrl = sessionId ? `${origin}/mobile-handover/${sessionId}` : "";
  const cleanPhone = (customerPhone || "").replace(/\D/g, "");
  const whatsappPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;

  const actionDescription =
    sessionType === "PASSPORT_PHOTO"
      ? "capture & crop your passport-size photo"
      : sessionType === "KYC_BUNDLE"
        ? "upload your passport photo, signature, and KYC document"
        : sessionType === "SIGNATURE"
          ? "complete your digital signature"
          : "link your customer ID";

  const shareText = `Hello ${customerName || "Customer"}, please open this secure Subidha Furniture link on your phone to ${actionDescription}:\n${mobileUrl}`;
  const whatsappHref = whatsappPhone
    ? `https://wa.me/${whatsappPhone}?text=${encodeURIComponent(shareText)}`
    : `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  const smsHref = cleanPhone
    ? `sms:${cleanPhone}?body=${encodeURIComponent(shareText)}`
    : `sms:?body=${encodeURIComponent(shareText)}`;
  const emailHref = `mailto:${customerEmail || ""}?subject=${encodeURIComponent(
    `Subidha Furniture — ${title}`
  )}&body=${encodeURIComponent(shareText)}`;

  const handleCopy = async () => {
    if (!mobileUrl) return;
    try {
      await navigator.clipboard.writeText(mobileUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative z-10 max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-background shadow-2xl animate-in fade-in zoom-in-95 duration-150">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Smartphone className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">{title}</h2>
              <p className="text-[11px] text-muted-foreground">Scan QR or send remote link to phone</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-muted"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-4 p-5 text-center">
          {loading ? (
            <div className="flex flex-col items-center gap-3 py-10">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <p className="text-xs text-muted-foreground">Generating live QR &amp; remote link…</p>
            </div>
          ) : error ? (
            <div className="py-6 text-xs text-destructive">{error}</div>
          ) : completed ? (
            <div className="flex flex-col items-center gap-2 py-8">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <p className="text-sm font-bold text-foreground">Live Data Received!</p>
              <p className="text-xs text-muted-foreground">Synchronized into Contract Create for personal admin review.</p>
            </div>
          ) : (
            <>
              <div className="rounded-xl border-2 border-primary/20 bg-white p-3.5 shadow-inner">
                <QRCode value={mobileUrl} size={156} level="M" />
              </div>

              <div className="space-y-1">
                <p className="text-xs font-semibold text-foreground">
                  {sessionType === "SIGNATURE"
                    ? "Ask customer to scan QR with phone or open link below to sign"
                    : sessionType === "PASSPORT_PHOTO"
                      ? "Customer can scan QR or open link to upload/capture a passport-type photo"
                      : sessionType === "KYC_BUNDLE"
                        ? "Customer can scan QR or open link to send Passport Photo, Signature & ID Proof"
                        : "Scan with customer phone to link account"}
                </p>
                <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                  <span>Waiting for customer upload from QR or link…</span>
                </div>
              </div>

              {customerName && (
                <div className="rounded-lg bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
                  Customer: <span className="font-semibold text-foreground">{customerName}</span>
                  {customerPhone ? <span className="ml-1.5 font-mono">({customerPhone})</span> : null}
                </div>
              )}

              {/* Remote Link Share & Direct Send Section */}
              {sessionType !== "CUSTOMER_ID" && mobileUrl ? (
                <div className="w-full space-y-2.5 border-t border-border pt-3 text-left">
                  <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Share2 className="h-3 w-3" /> Send Remote Upload Link
                    </span>
                    <span>Valid 60 mins</span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      readOnly
                      value={mobileUrl}
                      aria-label="Remote mobile upload link"
                      className="h-9 flex-1 rounded-lg border border-border bg-muted/30 px-2.5 font-mono text-[11px] text-foreground"
                    />
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="inline-flex h-9 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground hover:opacity-95"
                    >
                      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copied ? "Copied" : "Copy"}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <a
                      href={whatsappHref}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      <span>💬</span>
                      <span>WhatsApp</span>
                    </a>
                    <a
                      href={smsHref}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      <span>SMS</span>
                    </a>
                    <a
                      href={emailHref}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 py-2 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                    >
                      <Mail className="h-3.5 w-3.5" />
                      <span>Email</span>
                    </a>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="flex items-center justify-end border-t border-border px-5 py-3 bg-muted/20">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-border px-4 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
