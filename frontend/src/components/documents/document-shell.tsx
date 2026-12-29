"use client";

import Image from "next/image";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  DOCUMENT_SIGNATURE_EVENT,
  type DocumentSignatureApplyPayload,
} from "@/components/documents/DocumentCounterSignModal";

import {
  subidhaDocumentTheme,
  termsForDocument,
  useLiveDocumentTheme,
  type DocumentBrandTheme,
  type DocumentCopyLabel,
  type DocumentTermsKey,
} from "@/lib/documents/document-theme";
import { formatDocumentDateTime, safeDocumentText } from "@/lib/documents/formatters";
import { shouldBypassNextImageOptimization } from "@/lib/media";

type MetadataItem = { label: string; value: ReactNode };
type PartyPanel = { title: string; name?: string | null; phone?: string | null; email?: string | null; address?: string | null; gstin?: string | null; photoUrl?: string | null };
type AmountRow = { label: string; value: ReactNode; strong?: boolean; danger?: boolean };

export type DocumentLineItem = {
  key: string | number;
  description: ReactNode;
  code?: ReactNode;
  quantity?: ReactNode;
  rate?: ReactNode;
  discount?: ReactNode;
  tax?: ReactNode;
  total?: ReactNode;
};

const ThemeContext = createContext<DocumentBrandTheme>(subidhaDocumentTheme);
export function useDocumentTheme() { return useContext(ThemeContext); }

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "SF";
}

function inferredTermsKey(): DocumentTermsKey | null {
  if (typeof window === "undefined") return null;
  const path = window.location.pathname;
  if (path.includes("/billing/direct-sale/") && path.endsWith("/print")) return "invoice_terms";
  if (path.includes("/billing/receipts/") && path.endsWith("/print")) return "receipt_terms";
  if (path.includes("/deliveries/direct-sale-cases/") && path.endsWith("/print")) return "delivery_challan_terms";
  if (path.includes("/rent-lease/contracts/") && path.endsWith("/contract/print")) return "rent_lease_contract_terms";
  if (path.includes("/subscriptions/") && path.endsWith("/contract/print")) return "subscription_contract_terms";
  if (path.includes("/purchases/") && path.endsWith("/bill/print")) return "purchase_bill_terms";
  if (path.includes("/vendors/payments/") && path.endsWith("/voucher/print")) return "vendor_voucher_terms";
  if (path.includes("/statement/print")) return "account_statement_terms";
  return null;
}

export function DocumentPage({
  children,
  watermark,
  theme: themeOverride,
}: {
  children: ReactNode;
  watermark?: string | null;
  theme?: DocumentBrandTheme;
}) {
  const baseTheme = useLiveDocumentTheme(themeOverride);
  const [liveAuthorizedSig, setLiveAuthorizedSig] = useState<string | null>(null);
  const [liveCustomerSig, setLiveCustomerSig] = useState<string | null>(null);

  useEffect(() => {
    function onSignatureEvent(evt: Event) {
      const custom = evt as CustomEvent<DocumentSignatureApplyPayload>;
      const detail = custom.detail;
      if (!detail) return;
      if (detail.role === "authorized") setLiveAuthorizedSig(detail.dataUrl);
      if (detail.role === "customer") setLiveCustomerSig(detail.dataUrl);
    }
    window.addEventListener(DOCUMENT_SIGNATURE_EVENT, onSignatureEvent);
    return () => window.removeEventListener(DOCUMENT_SIGNATURE_EVENT, onSignatureEvent);
  }, []);

  const theme: DocumentBrandTheme = liveAuthorizedSig
    ? { ...baseTheme, authorizedSignatureUrl: liveAuthorizedSig }
    : baseTheme;

  const resolvedWatermark = theme.showWatermark ? watermark : null;
  const padding = theme.layoutDensity === "COMPACT" ? "p-3.5 sm:p-6 print:p-0" : "p-4 sm:p-8 print:p-0";
  const pageSizeCss =
    theme.paperSize === "A5"
      ? "A5"
      : theme.paperSize === "THERMAL_80"
        ? "80mm auto"
        : theme.paperSize === "THERMAL_58"
          ? "58mm auto"
          : "A4";
  const pageMarginCss =
    theme.pageMargin === "NARROW"
      ? "6mm"
      : theme.pageMargin === "WIDE"
        ? "18mm"
        : "12mm";
  const printMaxWidthCss =
    theme.paperSize === "A5"
      ? "136mm"
      : theme.paperSize === "THERMAL_80"
        ? "74mm"
        : theme.paperSize === "THERMAL_58"
          ? "52mm"
          : "186mm";
  const fontScaleClass =
    theme.fontScale === "SMALL"
      ? "text-[12px]"
      : theme.fontScale === "LARGE"
        ? "text-[15px]"
        : "text-[14px]";
  const c = theme.colors;

  return (
    <ThemeContext.Provider value={theme}>
      <main
        className="document-screen fixed inset-0 z-[120] min-h-[100dvh] overflow-y-auto px-2 pb-[max(2.5rem,env(safe-area-inset-bottom,0px))] pt-48 sm:px-4 sm:pb-8 sm:pt-24 print:static print:z-auto print:overflow-visible print:bg-card print:p-0"
        style={{ backgroundColor: c.cream }}
      >
        <style jsx global>{`
          @page { size: ${pageSizeCss}; margin: ${pageMarginCss}; }
          .document-screen, .document-screen * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .document-screen-only { display: block; }
          @media print {
            html, body { background: #fff !important; }
            .print-toolbar, .document-screen-only, header:not(.document-header), nav, aside, [data-document-link-strip], [data-dashboard-shell], [data-dashboard-sidebar], [data-dashboard-topbar], [data-operational-action], [data-print-hidden] { display: none !important; visibility: hidden !important; }
            body * { visibility: hidden !important; }
            .document-screen, .document-screen *, .print-document, .print-document * { visibility: visible !important; }
            .document-screen { display: block !important; position: static !important; inset: auto !important; width: auto !important; min-height: auto !important; overflow: visible !important; background: #fff !important; }
            .print-document { position: static !important; width: ${printMaxWidthCss} !important; max-width: ${printMaxWidthCss} !important; margin: 0 auto !important; box-shadow: none !important; color: ${c.ink} !important; background: #fff !important; }
            .document-no-break, .document-card, .document-signature, .document-amount-summary, tr { break-inside: avoid; page-break-inside: avoid; }
            thead { display: table-header-group; }
            tfoot { display: table-footer-group; }
            th { color: ${c.brown} !important; background: ${c.tableHead} !important; }
            .document-card, .document-amount-summary, .document-signature { background: #fff !important; border-color: ${c.border} !important; }
            .document-print-footer { position: fixed; bottom: 0; left: 0; right: 0; background: #fff !important; }
            .document-watermark { color: rgba(185, 28, 28, 0.12) !important; border-color: rgba(254, 202, 202, 0.35) !important; }
            .document-brand-logo-watermark { opacity: 0.08 !important; }
          }
        `}</style>
        <section
          data-live-customer-sig={liveCustomerSig || ""}
          data-pdf-theme={theme.themeKey}
          data-paper-size={theme.paperSize}
          className={`print-document relative mx-auto w-full max-w-[210mm] overflow-x-auto sm:overflow-hidden rounded-[18px] border shadow-2xl print:max-w-none print:rounded-none print:border-0 print:bg-card print:shadow-none ${fontScaleClass}`}
          style={{
            borderColor: c.border,
            backgroundColor: c.ivory,
            color: c.ink,
          }}
        >
          {theme.showWatermark && theme.logoPath ? (
            <div className="pointer-events-none absolute inset-0 z-0 flex flex-col items-center justify-center gap-3 overflow-hidden" aria-hidden="true">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={theme.logoPath}
                alt=""
                className="document-brand-logo-watermark h-64 w-64 rotate-[-24deg] select-none object-contain opacity-[0.06]"
              />
              {!resolvedWatermark ? (
                <div className="rotate-[-24deg] select-none text-3xl font-black uppercase tracking-[0.26em] opacity-15" style={{ color: c.brown }}>
                  {theme.businessName}
                </div>
              ) : null}
            </div>
          ) : null}
          {resolvedWatermark ? (
            <div className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden" aria-hidden="true">
              <div className="document-watermark rotate-[-28deg] select-none border-[6px] border-red-200 px-12 py-5 text-7xl font-black uppercase tracking-[0.22em] text-red-200/40 print:text-red-200/30">{resolvedWatermark}</div>
            </div>
          ) : null}
          <div className={`relative z-10 ${padding}`}>{children}</div>
        </section>
      </main>
    </ThemeContext.Provider>
  );
}

export function DocumentHeader({ copyLabel, documentNo, documentDate }: { copyLabel: DocumentCopyLabel; documentNo?: string | null; documentDate?: string | null }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  const isSplit = theme.headerStyle === "SPLIT_BANNER";
  const isCentered = theme.headerStyle === "CENTERED";
  const resolvedCopyLabel = theme.copyLabel || copyLabel;
  return (
    <header
      className={`document-header document-no-break pb-5 ${isSplit ? "rounded-xl p-5 text-white" : "border-b-4"}`}
      style={
        isSplit
          ? { backgroundColor: c.headerBg, borderColor: c.gold }
          : { borderColor: c.gold }
      }
    >
      <div className={`flex flex-wrap items-start justify-between gap-4 sm:gap-6 ${isCentered ? "flex-col items-center text-center" : ""}`}>
        <div className={`flex flex-wrap sm:flex-nowrap items-start gap-3 sm:gap-4 min-w-0 ${isCentered ? "flex-col items-center text-center" : ""}`}>
          {theme.showLogo ? (
            <div className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-xl border bg-white text-xl font-black" style={{ borderColor: c.border, color: c.brown }}>
              {theme.logoPath ? (
                <Image
                  src={theme.logoPath}
                  alt={`${theme.businessName} logo`}
                  fill
                  className="object-contain"
                  sizes="64px"
                  unoptimized={shouldBypassNextImageOptimization(theme.logoPath)}
                />
              ) : initials(theme.businessName)}
            </div>
          ) : null}
          <div>
            <div className="text-2xl font-black uppercase tracking-[0.08em]" style={{ color: isSplit ? "#ffffff" : c.brown }}>{theme.businessName}</div>
            {theme.tagline ? <div className="mt-0.5 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: isSplit ? c.cream : c.gold }}>{theme.tagline}</div> : null}
            {theme.addressLines.length > 0 ? (
              <div className="mt-1 whitespace-pre-line text-sm leading-5" style={{ color: isSplit ? "#f1f5f9" : c.muted }}>{theme.addressLines.join("\n")}</div>
            ) : null}
            <div className={`mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium ${isCentered ? "justify-center" : ""}`} style={{ color: isSplit ? "#f1f5f9" : c.muted }}>
              {theme.phone ? <span>Phone: {theme.phone}</span> : null}
              {theme.email ? <span>Email: {theme.email}</span> : null}
              {theme.website ? <span>Web: {theme.website}</span> : null}
              {theme.taxLabel ? <span>{theme.taxLabel}</span> : null}
            </div>
          </div>
        </div>
        <div className={`min-w-[190px] rounded-xl border bg-white p-4 ${isCentered ? "text-center" : "text-right"}`} style={{ borderColor: c.border }}>
          <div className="inline-flex rounded-full border px-3 py-1 text-xs font-bold uppercase tracking-wide" style={{ borderColor: c.gold, backgroundColor: c.cream, color: c.headerBg }}>{resolvedCopyLabel}</div>
          <div className="mt-3 text-xs uppercase" style={{ color: c.muted }}>Document No.</div>
          <div className="font-bold" style={{ color: c.ink }}>{safeDocumentText(documentNo)}</div>
          <div className="mt-2 text-xs uppercase" style={{ color: c.muted }}>Date</div>
          <div className="font-semibold" style={{ color: c.ink }}>{safeDocumentText(documentDate)}</div>
        </div>
      </div>
    </header>
  );
}

export function DocumentTitleStrip({ title, subtitle, status }: { title: string; subtitle?: string; status?: string | null }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  return <div className="document-no-break my-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-4 text-white" style={{ borderColor: c.headerBg, backgroundColor: c.headerBg }}><div><h1 className="text-xl font-black uppercase tracking-[0.16em]">{title}</h1>{subtitle ? <p className="mt-1 text-sm text-white/90">{subtitle}</p> : null}</div>{status ? <span className="rounded-full border bg-white px-3 py-1 text-xs font-bold uppercase tracking-wide" style={{ borderColor: c.border, color: c.brown }}>{status}</span> : null}</div>;
}

export function DocumentMetadataGrid({ items }: { items: MetadataItem[] }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  return <section className="document-card grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-2 lg:grid-cols-4" style={{ borderColor: c.border }}>{items.map((item) => <div key={item.label}><div className="text-[10px] font-black uppercase tracking-[0.12em]" style={{ color: c.muted }}>{item.label}</div><div className="mt-1 text-sm font-semibold" style={{ color: c.ink }}>{item.value || "—"}</div></div>)}</section>;
}

export function DocumentPartyPanel({ parties }: { parties: PartyPanel[] }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  return (
    <section className="my-4 grid gap-4 md:grid-cols-2">
      {parties.map((party) => (
        <div key={party.title} className="document-card rounded-xl border bg-white p-4" style={{ borderColor: c.border }}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-black uppercase tracking-[0.12em]" style={{ color: c.gold }}>{party.title}</div>
              <div className="mt-2 text-base font-bold" style={{ color: c.ink }}>{safeDocumentText(party.name)}</div>
              <div className="mt-1 text-sm" style={{ color: c.muted }}>{safeDocumentText(party.phone)}</div>
              {party.email ? <div className="text-sm" style={{ color: c.muted }}>{party.email}</div> : null}
              {party.address ? <div className="mt-2 whitespace-pre-line text-sm leading-5" style={{ color: c.muted }}>{party.address}</div> : null}
              {party.gstin ? <div className="mt-2 text-xs font-semibold" style={{ color: c.brown }}>GSTIN: {party.gstin}</div> : null}
            </div>
            {party.photoUrl ? (
              <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border" style={{ borderColor: c.border, backgroundColor: c.ivory }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={party.photoUrl} alt={party.title} className="h-full w-full object-cover" />
              </div>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}

export function DocumentLineItemsTable({ items }: { items: DocumentLineItem[] }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  return <section className="document-card ops-table-scroll my-4 max-w-full overflow-x-auto print:overflow-visible rounded-xl border bg-white" style={{ borderColor: c.border }}><table className="w-full border-collapse text-sm"><thead><tr className="text-left text-[11px] uppercase tracking-[0.1em]" style={{ backgroundColor: c.tableHead, color: c.brown }}><th className="px-3 py-3">Item</th><th className="px-3 py-3 text-right">Qty</th><th className="px-3 py-3 text-right">Rate</th>{theme.showDiscountColumn ? <th className="px-3 py-3 text-right">Discount</th> : null}{theme.showTaxColumn ? <th className="px-3 py-3 text-right">Tax</th> : null}<th className="px-3 py-3 text-right">Total</th></tr></thead><tbody>{items.map((item) => <tr key={item.key} className="border-t align-top" style={{ borderColor: c.borderSoft }}><td className="px-3 py-3"><div className="font-semibold" style={{ color: c.ink }}>{item.description}</div>{item.code ? <div className="mt-1 text-xs" style={{ color: c.muted }}>{item.code}</div> : null}</td><td className="px-3 py-3 text-right">{item.quantity || "—"}</td><td className="px-3 py-3 text-right">{item.rate || "—"}</td>{theme.showDiscountColumn ? <td className="px-3 py-3 text-right">{item.discount || "—"}</td> : null}{theme.showTaxColumn ? <td className="px-3 py-3 text-right">{item.tax || "—"}</td> : null}<td className="px-3 py-3 text-right font-bold">{item.total || "—"}</td></tr>)}</tbody></table></section>;
}

export function DocumentAmountSummary({ rows }: { rows: AmountRow[] }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  return <section className="document-amount-summary document-card ml-auto w-full max-w-sm rounded-xl border bg-white p-4" style={{ borderColor: c.border }}>{rows.map((row) => <div key={row.label} className={`flex items-center justify-between border-b py-2 last:border-0 ${row.strong ? "text-base font-black" : "text-sm"} ${row.danger ? "text-red-700" : ""}`} style={{ borderColor: c.borderSoft, color: row.danger ? undefined : c.ink }}><span>{row.label}</span><span>{row.value}</span></div>)}</section>;
}

export function DocumentTermsBlock({ terms, termsKey }: { terms?: string[]; termsKey?: DocumentTermsKey }) {
  const theme = useDocumentTheme();
  const c = theme.colors;
  const finalTerms = useMemo(() => {
    const dynamicTerms = termsForDocument(theme, termsKey || inferredTermsKey());
    if (dynamicTerms.length) return dynamicTerms;
    if (terms?.length) return terms;
    return theme.defaultTerms;
  }, [terms, termsKey, theme]);
  return <section className="document-card my-5 rounded-xl border p-4" style={{ borderColor: c.border, backgroundColor: c.cream }}><div className="text-xs font-black uppercase tracking-[0.12em]" style={{ color: c.headerBg }}>Terms & Notes</div><ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-5" style={{ color: c.muted }}>{finalTerms.map((term: string) => <li key={term}>{term}</li>)}</ol></section>;
}

export function DocumentSignatureBlock({
  labels,
  customerSignatureUrl,
  customerSignatureTimestamp,
  authorizedSignatureUrl,
  authorizedSignatureTimestamp,
  signatures,
}: {
  labels: string[];
  customerSignatureUrl?: string | null;
  customerSignatureTimestamp?: string | null;
  authorizedSignatureUrl?: string | null;
  authorizedSignatureTimestamp?: string | null;
  signatures?: Record<string, string | null | undefined>;
}) {
  const theme = useDocumentTheme();
  const [liveCounterpartySig, setLiveCounterpartySig] = useState<string | null>(null);
  useEffect(() => {
    function onSig(evt: Event) {
      const detail = (evt as CustomEvent<DocumentSignatureApplyPayload>).detail;
      if (detail && detail.role === "customer") {
        setLiveCounterpartySig(detail.dataUrl);
      }
    }
    window.addEventListener(DOCUMENT_SIGNATURE_EVENT, onSig);
    return () => window.removeEventListener(DOCUMENT_SIGNATURE_EVENT, onSig);
  }, []);
  const finalLabels = labels
    .filter((label) => {
      if (!theme.showReceiverSignature && (/Customer/i.test(label) || /Receiver/i.test(label))) {
        return false;
      }
      return true;
    })
    .map((label) =>
      /Authorized/i.test(label)
        ? theme.signatureLabels.authorized
        : /Customer/i.test(label)
        ? theme.signatureLabels.customer
        : label
    );

  return (
    <section className={`document-no-break mt-8 grid gap-6 ${finalLabels.length > 1 ? "sm:grid-cols-2" : "sm:grid-cols-1 max-w-sm ml-auto"}`}>
      {finalLabels.map((label, idx) => {
        const rawLabel = labels[idx] || label;
        const isCustomer = /Customer/i.test(label) || /Receiver/i.test(label) || /Vendor/i.test(label);
        const isAuthorized =
          /Authorized/i.test(label) ||
          /Authorised/i.test(label) ||
          /Staff/i.test(label) ||
          /Manager/i.test(label) ||
          /Prepared/i.test(label);

        const sigImg =
          signatures?.[label] ??
          signatures?.[rawLabel] ??
          (isAuthorized
            ? authorizedSignatureUrl ?? theme.authorizedSignatureUrl ?? signatures?.authorized
            : isCustomer
            ? liveCounterpartySig ?? customerSignatureUrl ?? signatures?.customer
            : null);

        return (
          <div key={`${label}-${idx}`} className="document-signature flex flex-col items-center justify-end text-center">
            {sigImg ? (
              <div className="mb-2 flex h-16 w-52 items-end justify-center overflow-hidden">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={sigImg}
                  alt={label}
                  className="max-h-16 max-w-full object-contain filter contrast-125"
                />
              </div>
            ) : (
              <div className="h-12" />
            )}
            <div className="w-full border-t pt-2 text-xs font-bold uppercase tracking-[0.12em]" style={{ borderColor: theme.colors.muted, color: theme.colors.headerBg }}>
              {label}
            </div>
            {isCustomer && customerSignatureTimestamp ? (
              <div className="mt-1 text-[10px] font-medium" style={{ color: theme.colors.muted }}>
                Digitally Signed: {customerSignatureTimestamp}
              </div>
            ) : isAuthorized && authorizedSignatureTimestamp ? (
              <div className="mt-1 text-[10px] font-medium" style={{ color: theme.colors.muted }}>
                Authorized: {authorizedSignatureTimestamp}
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

export function DocumentAuditFooter({ generatedAt }: { generatedAt?: string }) {
  const theme = useDocumentTheme();
  return <footer className="document-print-footer mt-6 border-t bg-card pt-3 text-center text-[10px] leading-4" style={{ borderColor: theme.colors.border, color: theme.colors.muted }}>{theme.reportFooterNote} · {formatDocumentDateTime(generatedAt || new Date())} · Audit copy for business records</footer>;
}
