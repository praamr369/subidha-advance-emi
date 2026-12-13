"use client";

import { useState } from "react";
import { Building2, CheckCircle2, PenTool, Trash2, X } from "lucide-react";

import ModalShell from "@/components/ui/ModalShell";
import SignatureCanvas from "@/components/forms/SignatureCanvas";
import { saveDocumentPrintSettings } from "@/services/business-setup";
import { useLiveDocumentTheme } from "@/lib/documents/document-theme";

export const DOCUMENT_SIGNATURE_EVENT = "subidha:doc-signature-apply";

export type DocumentSignatureTargetRole = "authorized" | "customer";

export type DocumentSignatureApplyPayload = {
  role: DocumentSignatureTargetRole;
  dataUrl: string | null;
  timestamp: string | null;
};

export function dispatchDocumentSignatureApply(payload: DocumentSignatureApplyPayload) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<DocumentSignatureApplyPayload>(DOCUMENT_SIGNATURE_EVENT, { detail: payload }));
  }
}

export default function DocumentCounterSignModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const theme = useLiveDocumentTheme();
  const [activeTab, setActiveTab] = useState<"draw" | "stored">("draw");
  const [targetRole, setTargetRole] = useState<DocumentSignatureTargetRole>("authorized");
  const [drawnFile, setDrawnFile] = useState<File | null>(null);
  const [drawnDataUrl, setDrawnDataUrl] = useState<string | null>(null);
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleApplyDrawn = async () => {
    setError(null);
    setFeedback(null);
    if (!drawnDataUrl) {
      setError("Please draw your signature in the pad first.");
      return;
    }
    const ts = new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    if (saveAsDefault && targetRole === "authorized" && drawnFile) {
      setSaving(true);
      try {
        const fd = new FormData();
        fd.append("authorized_signature", drawnFile);
        await saveDocumentPrintSettings(fd);
        setFeedback("Applied to document & saved as Business Setup Authorised Signature!");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to save signature to Business Setup.");
        setSaving(false);
        return;
      } finally {
        setSaving(false);
      }
    } else {
      setFeedback(`Applied ${targetRole === "authorized" ? "Authorised" : "Counterparty"} signature to preview!`);
    }

    dispatchDocumentSignatureApply({
      role: targetRole,
      dataUrl: drawnDataUrl,
      timestamp: ts,
    });
    setTimeout(() => onClose(), 350);
  };

  const handleApplyStored = () => {
    setError(null);
    if (!theme.authorizedSignatureUrl) {
      setError("No stored Authorised Signature found in Business Setup. Draw one or upload it in Print Branding settings.");
      return;
    }
    const ts = new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
    dispatchDocumentSignatureApply({
      role: "authorized",
      dataUrl: theme.authorizedSignatureUrl,
      timestamp: ts,
    });
    setFeedback("Applied stored Business Setup Authorised Signature.");
    setTimeout(() => onClose(), 300);
  };

  const handleClearSheetRole = () => {
    dispatchDocumentSignatureApply({
      role: targetRole,
      dataUrl: null,
      timestamp: null,
    });
    setDrawnDataUrl(null);
    setDrawnFile(null);
    setFeedback("Cleared live signature override on sheet.");
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="Document Signature Tab"
      panelClassName="w-full max-w-xl rounded-2xl border border-border bg-background p-0 overflow-hidden shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <PenTool className="size-4 text-[#8a5a22]" />
          <div>
            <h3 className="text-sm font-bold text-foreground">Sign Printable Document</h3>
            <p className="text-[11px] text-muted-foreground">
              Draw live signature or apply Business Setup Authorised Signature before Print / Save PDF
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="Close"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Mode Tabs */}
      <div className="border-b border-border px-5 pt-3 flex gap-2 bg-card">
        <button
          type="button"
          onClick={() => setActiveTab("draw")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
            activeTab === "draw"
              ? "border-[#8a5a22] text-[#8a5a22]"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <PenTool className="size-3.5" />
          Draw / Sign on Screen
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("stored")}
          className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
            activeTab === "stored"
              ? "border-[#8a5a22] text-[#8a5a22]"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <Building2 className="size-3.5" />
          Business Setup Authorised Signature
        </button>
      </div>

      <div className="p-5 space-y-4">
        {activeTab === "draw" ? (
          <>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5">
                Signature Slot on Document
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTargetRole("authorized")}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    targetRole === "authorized"
                      ? "border-[#8a5a22] bg-[#faf3e8] text-[#543310]"
                      : "border-border bg-background text-muted-foreground hover:bg-muted"
                  }`}
                >
                  🏢 {theme.signatureLabels.authorized}
                </button>
                <button
                  type="button"
                  onClick={() => setTargetRole("customer")}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    targetRole === "customer"
                      ? "border-[#8a5a22] bg-[#faf3e8] text-[#543310]"
                      : "border-border bg-background text-muted-foreground hover:bg-muted"
                  }`}
                >
                  👤 Counterparty ({theme.signatureLabels.customer})
                </button>
              </div>
            </div>

            <SignatureCanvas
              label={
                targetRole === "authorized"
                  ? `Draw ${theme.signatureLabels.authorized}`
                  : `Draw Counterparty / Customer Signature`
              }
              height={170}
              onChange={(file, dataUrl) => {
                setDrawnFile(file);
                setDrawnDataUrl(dataUrl);
              }}
            />

            {targetRole === "authorized" && (
              <label className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={saveAsDefault}
                  onChange={(e) => setSaveAsDefault(e.target.checked)}
                  className="rounded border-border"
                />
                <span>Also save as default Business Setup Authorised Signature for future PDFs</span>
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
              <button
                type="button"
                onClick={handleClearSheetRole}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
                Reset Slot
              </button>
              <button
                type="button"
                disabled={!drawnDataUrl || saving}
                onClick={() => void handleApplyDrawn()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#543310] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f260b] disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="size-3.5" />
                {saving ? "Saving…" : "Apply to Document Sheet"}
              </button>
            </div>
          </>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-[#fffaf0] p-4 text-center space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#6f4e27]">
                Business Setup · {theme.signatureLabels.authorized}
              </div>
              {theme.authorizedSignatureUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={theme.authorizedSignatureUrl}
                  alt="Business Authorised Signature"
                  className="mx-auto max-h-24 object-contain"
                />
              ) : (
                <p className="py-4 text-xs text-muted-foreground">
                  No Authorised Signature uploaded in Business Setup yet. Draw one in the left tab or upload in Print Branding settings.
                </p>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <a
                href="/admin/settings/business-setup/print-branding"
                className="text-xs font-semibold text-primary hover:underline"
              >
                Open Print &amp; Branding Setup →
              </a>
              <button
                type="button"
                onClick={handleApplyStored}
                disabled={!theme.authorizedSignatureUrl}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#543310] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f260b] disabled:opacity-50"
              >
                <CheckCircle2 className="size-3.5" />
                Apply Stored Signature
              </button>
            </div>
          </div>
        )}

        {error && <div className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}
        {feedback && <div className="rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700">{feedback}</div>}
      </div>
    </ModalShell>
  );
}
