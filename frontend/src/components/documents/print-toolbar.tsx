"use client";

import { useState } from "react";
import { MessageCircle, PenTool, QrCode } from "lucide-react";

import DocumentCounterSignModal from "@/components/documents/DocumentCounterSignModal";
import { documentCopyLabels, type DocumentCopyLabel } from "@/lib/documents/document-theme";

export type PrintDocumentFormat = "A4" | "THERMAL_80MM" | "A4_EXPANDED";

export function PrintToolbar({
  copyLabel,
  onCopyLabelChange,
  backHref,
  onWhatsAppShare,
  onSignClick,
  onUpiQrClick,
  format = "A4",
  onFormatChange,
  allowDrawSignature = true,
}: {
  copyLabel: DocumentCopyLabel;
  onCopyLabelChange: (value: DocumentCopyLabel) => void;
  backHref?: string;
  onWhatsAppShare?: () => void;
  onSignClick?: () => void;
  onUpiQrClick?: () => void;
  format?: PrintDocumentFormat;
  onFormatChange?: (format: PrintDocumentFormat) => void;
  allowDrawSignature?: boolean;
}) {
  const [counterSignOpen, setCounterSignOpen] = useState(false);

  return (
    <>
      <div className="print-toolbar fixed inset-x-0 top-0 z-[130] border-b border-border bg-background/95 px-3 py-2 pt-[max(0.5rem,env(safe-area-inset-top,0px))] backdrop-blur sm:px-4 sm:py-3 print:hidden">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 sm:gap-3">
          <div>
            <div className="text-sm font-semibold text-foreground">Document Preview</div>
            <div className="text-xs text-muted-foreground">
              {format === "THERMAL_80MM"
                ? "Previewing 80mm thermal receipt roll. Print directly to your POS counter printer."
                : "Sign on screen, save as PDF, or share via WhatsApp Web."}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {backHref ? (
              <a href={backHref} className="inline-flex h-10 items-center rounded-xl border border-border bg-card px-4 text-sm font-semibold text-foreground hover:bg-muted">
                Back
              </a>
            ) : null}
            {onFormatChange ? (
              <label className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                Layout
                <select
                  value={format}
                  onChange={(event) => onFormatChange(event.target.value as PrintDocumentFormat)}
                  className="h-10 rounded-xl border border-border bg-card px-2.5 text-xs font-semibold text-foreground"
                >
                  <option value="A4">A4 (Single Page)</option>
                  <option value="A4_EXPANDED">A4 (Expanded Cards)</option>
                  <option value="THERMAL_80MM">80mm POS Slip</option>
                </select>
              </label>
            ) : null}
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              Copy
              <select
                value={copyLabel}
                onChange={(event) => onCopyLabelChange(event.target.value as DocumentCopyLabel)}
                className="h-10 rounded-xl border border-border bg-card px-3 text-sm text-foreground"
              >
                {documentCopyLabels.map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {onSignClick ? (
              <button
                type="button"
                onClick={onSignClick}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#8a5a22]/30 bg-[#8a5a22]/10 hover:bg-[#8a5a22]/20 px-3.5 text-sm font-semibold text-[#8a5a22] transition cursor-pointer"
                title="Capture digital signature via mobile QR or counter"
              >
                <span>✍️ Sign Invoice</span>
              </button>
            ) : null}
            {allowDrawSignature ? (
              <button
                type="button"
                onClick={() => setCounterSignOpen(true)}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-amber-700/30 bg-amber-500/10 hover:bg-amber-500/20 px-3.5 text-sm font-semibold text-amber-900 dark:text-amber-200 transition cursor-pointer"
                title="Sign on screen or apply Business Setup Authorised Signature"
              >
                <PenTool className="size-3.5" />
                <span>Sign / Stamp Tab</span>
              </button>
            ) : null}
            {onUpiQrClick ? (
              <button
                type="button"
                onClick={onUpiQrClick}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 px-3.5 text-sm font-semibold text-indigo-700 dark:text-indigo-300 transition cursor-pointer"
                title="Open dynamic UPI QR with direct price setup & customer WhatsApp share"
              >
                <QrCode className="size-4 text-indigo-600 dark:text-indigo-400" />
                <span>UPI QR Pay</span>
              </button>
            ) : null}
            {onWhatsAppShare ? (
              <button
                type="button"
                onClick={onWhatsAppShare}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#25D366]/40 bg-[#25D366]/10 hover:bg-[#25D366]/20 px-3.5 text-sm font-semibold text-emerald-800 dark:text-emerald-300 transition cursor-pointer"
                title="Send document via WhatsApp Web"
              >
                <MessageCircle className="size-4 text-emerald-600 dark:text-emerald-400" />
                <span>WhatsApp Web</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex h-10 items-center rounded-xl bg-amber-900 px-4 text-sm font-semibold text-white hover:bg-amber-950 cursor-pointer"
            >
              Print / Save PDF
            </button>
          </div>
        </div>
      </div>
      <DocumentCounterSignModal open={counterSignOpen} onClose={() => setCounterSignOpen(false)} />
    </>
  );
}
