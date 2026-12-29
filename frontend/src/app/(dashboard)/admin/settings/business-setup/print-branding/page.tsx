"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";

import BusinessSetupLinks from "@/components/admin/business-setup/BusinessSetupLinks";
import PageHeader from "@/components/ui/PageHeader";
import { shouldBypassNextImageOptimization } from "@/lib/media";
import {
  LOCAL_PDF_THEME_CATALOG,
  clearLiveDocumentThemeCache,
  resolveDocumentThemePalette,
} from "@/lib/documents/document-theme";
import {
  getDocumentPrintSettings,
  saveDocumentPrintSettings,
  syncBusinessIdentity,
  type DocumentPrintSettings,
  type PdfThemeCatalogItem,
  type PdfThemePalette,
} from "@/services/business-setup";

type StudioTab = "themes" | "invoice" | "print" | "identity";
type PreviewDocType = "invoice" | "receipt" | "contract" | "challan";

const textFields: Array<{ key: keyof DocumentPrintSettings; label: string; type?: "input" | "textarea"; rows?: number }> = [
  { key: "business_name", label: "Business print name" },
  { key: "business_tagline", label: "Tagline" },
  { key: "print_address", label: "Print address", type: "textarea", rows: 3 },
  { key: "print_phone", label: "Print phone" },
  { key: "print_email", label: "Print email" },
  { key: "print_website", label: "Print website" },
  { key: "tax_label", label: "Tax label / identifier" },
  { key: "report_footer_note", label: "Report footer note", type: "textarea", rows: 2 },
];

const termFields: Array<{ key: keyof DocumentPrintSettings; label: string }> = [
  { key: "invoice_terms", label: "Invoice terms" },
  { key: "receipt_terms", label: "Receipt terms" },
  { key: "delivery_challan_terms", label: "Delivery challan terms" },
  { key: "subscription_contract_terms", label: "SFEMI / Subscription contract terms" },
  { key: "rent_lease_contract_terms", label: "Rent / lease contract terms" },
  { key: "purchase_bill_terms", label: "Purchase bill terms" },
  { key: "vendor_voucher_terms", label: "Vendor voucher terms" },
  { key: "account_statement_terms", label: "Account statement terms" },
];

const COPY_LABEL_PRESETS = [
  "ORIGINAL FOR RECIPIENT",
  "CUSTOMER COPY",
  "OFFICE COPY",
  "DUPLICATE FOR TRANSPORTER",
  "TRIPLICATE FOR SUPPLIER",
];

const HEADER_STYLES: Array<{ key: string; label: string; desc: string }> = [
  { key: "STANDARD", label: "Standard Card", desc: "Logo left, details center, ref box right" },
  { key: "CENTERED", label: "Centered Classic", desc: "Centered showroom name & crest layout" },
  { key: "MINIMAL_LINE", label: "Minimal Clean", desc: "Flat white header with sharp accent line" },
  { key: "SPLIT_BANNER", label: "Split Accent Banner", desc: "Bold tinted header banner with white text" },
];

const PAPER_SIZES: Array<{ key: string; label: string; dim: string; desc: string }> = [
  { key: "A4", label: "A4 Sheet", dim: "210 × 297 mm", desc: "Full tax invoices, contracts & reports" },
  { key: "A5", label: "A5 Half-Sheet", dim: "148 × 210 mm", desc: "Compact receipts & showroom slips" },
  { key: "THERMAL_80", label: "Thermal 80mm", dim: "80 mm POS Roll", desc: "Standard counter thermal printer" },
  { key: "THERMAL_58", label: "Thermal 58mm", dim: "58 mm Mini Roll", desc: "Portable mini Bluetooth printer" },
];

const CUSTOM_COLOR_FIELDS: Array<{ key: keyof PdfThemePalette; label: string }> = [
  { key: "header_bg", label: "Header Banner" },
  { key: "gold", label: "Accent / Rule" },
  { key: "brown", label: "Heading Text" },
  { key: "ink", label: "Body Ink" },
  { key: "ivory", label: "Paper Tint" },
  { key: "table_head", label: "Table Header" },
  { key: "border", label: "Border" },
  { key: "watermark", label: "Watermark" },
];

const SAMPLE_ITEMS = [
  { name: "3-Seater Wooden Sofa", sub: "Sagwan / Velvet Cushion", hsn: "9401", qty: "1 PCS", rate: "18,000", disc: "1,000", tax: "0", total: "17,000" },
  { name: "Queen Size Teak Bed", sub: "6 × 5 ft with Box Storage", hsn: "9403", qty: "1 PCS", rate: "24,500", disc: "500", tax: "0", total: "24,000" },
  { name: "Glass Top Dining Set", sub: "4-Seater Modern Finish", hsn: "9403", qty: "1 SET", rate: "14,000", disc: "0", tax: "0", total: "14,000" },
];

function emptySettings(): DocumentPrintSettings {
  return {
    business_name: "",
    business_tagline: "",
    print_address: "",
    print_phone: "",
    print_email: "",
    print_website: "",
    tax_label: "",
    invoice_terms: "",
    receipt_terms: "",
    delivery_challan_terms: "",
    subscription_contract_terms: "",
    rent_lease_contract_terms: "",
    purchase_bill_terms: "",
    vendor_voucher_terms: "",
    account_statement_terms: "",
    report_footer_note: "",
    authorized_signatory_label: "Authorized Signature",
    customer_signature_label: "Customer Signature",
    document_layout_density: "COMFORTABLE",
    theme_key: "HERITAGE_IVORY",
    custom_theme_colors: {},
    paper_size: "A4",
    header_style: "STANDARD",
    page_margin: "NORMAL",
    font_scale: "NORMAL",
    copy_label: "ORIGINAL FOR RECIPIENT",
    show_logo: true,
    show_watermark: true,
    show_upi_qr: true,
    show_bank_details: true,
    show_receiver_signature: true,
    show_tax_column: true,
    show_discount_column: true,
    show_amount_in_words: true,
  };
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : "Failed to save print & theme settings.";
}

function termLines(value?: string): string[] {
  return String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

type ImageUploadCardProps = {
  label: string;
  hint: string;
  previewUrl: string | null;
  localFile: File | null;
  cleared: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
  onRestore: () => void;
  accept?: string;
  maxLabel?: string;
};

function ImageUploadCard({
  label,
  hint,
  previewUrl,
  localFile,
  cleared,
  fileInputRef,
  onFileChange,
  onClear,
  onRestore,
  accept = "image/jpeg,image/jpg,image/png,image/webp,image/gif",
  maxLabel = "2 MB max",
}: ImageUploadCardProps) {
  const localPreview = localFile ? URL.createObjectURL(localFile) : null;
  const displayUrl = localPreview ?? (cleared ? null : previewUrl);

  return (
    <div className="rounded-xl border border-border bg-card p-3.5 shadow-sm">
      <div className="text-sm font-semibold text-foreground">{label}</div>
      <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>

      {displayUrl ? (
        <div className="mt-3 flex items-start gap-3">
          <div className="relative flex h-20 w-32 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white">
            <Image
              src={displayUrl}
              alt={label}
              fill
              className="object-contain p-1.5"
              sizes="128px"
              unoptimized={shouldBypassNextImageOptimization(displayUrl)}
            />
          </div>
          <div className="flex flex-col gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
            >
              Replace
            </button>
            <button
              type="button"
              onClick={onClear}
              className="rounded-lg border border-destructive/30 px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/5"
            >
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-3 py-4 text-xs text-muted-foreground transition hover:border-ring hover:text-foreground"
          >
            Upload · JPG, PNG, WEBP ({maxLabel})
          </button>
          {cleared && previewUrl ? (
            <button
              type="button"
              onClick={onRestore}
              className="mt-1.5 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Restore saved image
            </button>
          ) : null}
        </div>
      )}

      <input ref={fileInputRef} type="file" accept={accept} className="hidden" onChange={onFileChange} />
    </div>
  );
}

function ThemeMiniThumbnail({ item, active, onSelect }: { item: PdfThemeCatalogItem; active: boolean; onSelect: () => void }) {
  const p = item.palette;
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group relative flex flex-col rounded-xl border p-2 text-left transition ${
        active
          ? "border-primary bg-primary/5 ring-2 ring-primary/30 shadow-sm"
          : "border-border bg-card hover:border-primary/40 hover:shadow-sm"
      }`}
    >
      {item.badge ? (
        <span
          className="absolute right-1.5 top-1.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white"
          style={{ backgroundColor: p.gold }}
        >
          {item.badge}
        </span>
      ) : null}
      {/* Miniature invoice silhouette */}
      <div
        className="mb-2 h-24 w-full overflow-hidden rounded-lg border p-1.5"
        style={{ backgroundColor: p.ivory, borderColor: p.border }}
      >
        <div className="flex h-4 items-center justify-between rounded px-1.5" style={{ backgroundColor: p.header_bg }}>
          <div className="h-1.5 w-10 rounded-full bg-white/90" />
          <div className="h-1.5 w-5 rounded-full bg-white/60" />
        </div>
        <div className="mt-1.5 grid grid-cols-2 gap-1">
          <div className="h-3 rounded border" style={{ borderColor: p.border_soft, backgroundColor: "#fff" }} />
          <div className="h-3 rounded border" style={{ borderColor: p.border_soft, backgroundColor: "#fff" }} />
        </div>
        <div className="mt-1.5 h-2.5 w-full rounded-sm" style={{ backgroundColor: p.table_head, border: `1px solid ${p.border}` }} />
        <div className="mt-1 space-y-1">
          <div className="h-1 w-full rounded-full" style={{ backgroundColor: p.border_soft }} />
          <div className="h-1 w-5/6 rounded-full" style={{ backgroundColor: p.border_soft }} />
          <div className="h-1 w-2/3 rounded-full" style={{ backgroundColor: p.border_soft }} />
        </div>
        <div className="mt-2 flex items-center justify-between border-t pt-1" style={{ borderColor: p.border }}>
          <div className="h-1.5 w-8 rounded-full" style={{ backgroundColor: p.cream }} />
          <div className="h-1.5 w-7 rounded-full" style={{ backgroundColor: p.gold }} />
        </div>
      </div>
      <div className="flex items-center justify-between gap-1">
        <span className="text-xs font-bold text-foreground">{item.name}</span>
        {active ? (
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
            ✓
          </span>
        ) : null}
      </div>
      <span className="mt-0.5 line-clamp-2 text-[10px] leading-3.5 text-muted-foreground">{item.description}</span>
    </button>
  );
}

export default function PrintBrandingSettingsPage() {
  const [settings, setSettings] = useState<DocumentPrintSettings>(emptySettings());
  const [catalog, setCatalog] = useState<PdfThemeCatalogItem[]>(LOCAL_PDF_THEME_CATALOG);
  const [activeTab, setActiveTab] = useState<StudioTab>("themes");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [previewDocType, setPreviewDocType] = useState<PreviewDocType>("invoice");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [clearLogo, setClearLogo] = useState(false);
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [signatureMode, setSignatureMode] = useState<"upload" | "draw">("upload");
  const [hasDrawnSignature, setHasDrawnSignature] = useState(false);
  const [drawnPreviewUrl, setDrawnPreviewUrl] = useState<string | null>(null);
  const [clearSignature, setClearSignature] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const logoInputRef = useRef<HTMLInputElement>(null);
  const signatureInputRef = useRef<HTMLInputElement>(null);
  const signatureCanvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);

  function beginSignatureStroke(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = signatureCanvasRef.current;
    if (!canvas) return;
    drawingRef.current = true;
    canvas.setPointerCapture(event.pointerId);
    const rect = canvas.getBoundingClientRect();
    const context = canvas.getContext("2d");
    if (!context) return;
    context.beginPath();
    context.moveTo((event.clientX - rect.left) * (canvas.width / rect.width), (event.clientY - rect.top) * (canvas.height / rect.height));
  }

  function drawSignatureStroke(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    const canvas = signatureCanvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const rect = canvas.getBoundingClientRect();
    context.lineWidth = 3;
    context.lineCap = "round";
    context.strokeStyle = "#111827";
    context.lineTo((event.clientX - rect.left) * (canvas.width / rect.width), (event.clientY - rect.top) * (canvas.height / rect.height));
    context.stroke();
    setHasDrawnSignature(true);
  }

  function endSignatureStroke() {
    drawingRef.current = false;
    if (signatureCanvasRef.current && hasDrawnSignature) {
      try {
        setDrawnPreviewUrl(signatureCanvasRef.current.toDataURL("image/png"));
      } catch {
        // Ignore canvas export error
      }
    }
  }

  function clearDrawnSignature() {
    const canvas = signatureCanvasRef.current;
    const context = canvas?.getContext("2d");
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawnSignature(false);
    setDrawnPreviewUrl(null);
  }

  async function loadSettings() {
    try {
      setLoading(true);
      const payload = await getDocumentPrintSettings();
      setSettings({ ...emptySettings(), ...payload });
      if (Array.isArray(payload.theme_catalog) && payload.theme_catalog.length > 0) {
        setCatalog(payload.theme_catalog);
      }
      setError(null);
    } catch (loadError) {
      setError(toErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSettings();
  }, []);

  const activePalette = useMemo(
    () => resolveDocumentThemePalette(settings.theme_key, settings.custom_theme_colors, catalog),
    [settings.theme_key, settings.custom_theme_colors, catalog],
  );

  const filteredCatalog = useMemo(() => {
    if (categoryFilter === "ALL") return catalog;
    return catalog.filter((item) => item.category.toUpperCase() === categoryFilter);
  }, [catalog, categoryFilter]);

  const categories = useMemo(() => {
    const unique = Array.from(new Set(catalog.map((i) => i.category.toUpperCase())));
    return ["ALL", ...unique];
  }, [catalog]);

  const logoPreviewUrl = logoFile
    ? URL.createObjectURL(logoFile)
    : settings.business_logo_url && !clearLogo
      ? settings.business_logo_url
      : null;
  const signaturePreviewUrl =
    signatureMode === "draw" && drawnPreviewUrl
      ? drawnPreviewUrl
      : signatureFile
        ? URL.createObjectURL(signatureFile)
        : settings.authorized_signature_url && !clearSignature
          ? settings.authorized_signature_url
          : null;

  const previewTerms = useMemo(() => {
    if (previewDocType === "receipt") return termLines(settings.receipt_terms);
    if (previewDocType === "contract") return termLines(settings.subscription_contract_terms);
    if (previewDocType === "challan") return termLines(settings.delivery_challan_terms);
    return termLines(settings.invoice_terms);
  }, [previewDocType, settings]);

  function updateField<K extends keyof DocumentPrintSettings>(key: K, value: DocumentPrintSettings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function updateCustomColor(colorKey: keyof PdfThemePalette, hexValue: string) {
    setSettings((current) => ({
      ...current,
      custom_theme_colors: {
        ...(current.custom_theme_colors ?? {}),
        [colorKey]: hexValue,
      },
    }));
  }

  function handleSelectTheme(themeKey: string) {
    setSettings((current) => ({
      ...current,
      theme_key: themeKey,
      custom_theme_colors: {},
    }));
  }

  function handleLogoChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setLogoFile(file);
    if (file) setClearLogo(false);
    if (logoInputRef.current) logoInputRef.current.value = "";
  }

  function handleSignatureChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setSignatureFile(file);
    if (file) setClearSignature(false);
    if (signatureInputRef.current) signatureInputRef.current.value = "";
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const formData = new FormData();
      const skipKeys = new Set([
        "id",
        "business_logo",
        "business_logo_url",
        "authorized_signature",
        "authorized_signature_url",
        "business_profile",
        "clear_logo",
        "clear_signature",
        "theme_catalog",
        "resolved_theme_palette",
        "upi_id",
      ]);
      for (const [key, value] of Object.entries(settings)) {
        if (skipKeys.has(key)) continue;
        if (value === undefined || value === null) continue;
        if (key === "custom_theme_colors") {
          formData.append(key, JSON.stringify(value));
          continue;
        }
        formData.append(key, typeof value === "boolean" ? String(value) : String(value));
      }
      if (logoFile) formData.append("business_logo", logoFile);
      if (clearLogo) formData.append("clear_logo", "true");
      if (signatureMode === "draw" && hasDrawnSignature && signatureCanvasRef.current) {
        const drawnFile = await new Promise<File | null>((resolve) => {
          signatureCanvasRef.current?.toBlob(
            (blob) => resolve(blob ? new File([blob], "authorized-signature.png", { type: "image/png" }) : null),
            "image/png",
          );
        });
        if (drawnFile) formData.append("authorized_signature", drawnFile);
      } else if (signatureFile) {
        formData.append("authorized_signature", signatureFile);
      }
      if (clearSignature) formData.append("clear_signature", "true");

      const saved = await saveDocumentPrintSettings(formData);
      clearLiveDocumentThemeCache();
      setSettings({ ...emptySettings(), ...saved });
      if (Array.isArray(saved.theme_catalog) && saved.theme_catalog.length > 0) {
        setCatalog(saved.theme_catalog);
      }
      setLogoFile(null);
      setClearLogo(false);
      setSignatureFile(null);
      setClearSignature(false);
      setDrawnPreviewUrl(null);
      setNotice("Global Invoice Theme, Print Settings & PDF Branding saved! All new PDFs and print views now use this theme.");
    } catch (saveError) {
      setError(toErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  }

  const isThermal = settings.paper_size === "THERMAL_80" || settings.paper_size === "THERMAL_58";
  const previewWidthClass =
    settings.paper_size === "THERMAL_58"
      ? "max-w-[270px]"
      : settings.paper_size === "THERMAL_80"
        ? "max-w-[340px]"
        : settings.paper_size === "A5"
          ? "max-w-[560px]"
          : "max-w-full";
  const headerStyle = String(settings.header_style || "STANDARD").toUpperCase();
  const isSplitBanner = headerStyle === "SPLIT_BANNER";
  const isCentered = headerStyle === "CENTERED";
  const densityPad = settings.document_layout_density === "COMPACT" ? "p-3.5" : "p-6";
  const marginPad =
    settings.page_margin === "NARROW"
      ? "p-2.5"
      : settings.page_margin === "WIDE"
        ? "p-8"
        : densityPad;
  const fontScaleClass =
    settings.font_scale === "SMALL"
      ? "text-[11px]"
      : settings.font_scale === "LARGE"
        ? "text-[14px]"
        : "text-[12.5px]";

  const docTitle =
    previewDocType === "receipt"
      ? "PAYMENT RECEIPT"
      : previewDocType === "contract"
        ? "SFEMI CONTRACT SUMMARY"
        : previewDocType === "challan"
          ? "DELIVERY CHALLAN"
          : "TAX INVOICE";

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <style jsx global>{`
        @media print {
          body * { visibility: hidden !important; }
          #live-theme-preview-sheet, #live-theme-preview-sheet * { visibility: visible !important; }
          #live-theme-preview-sheet {
            position: fixed !important;
            inset: 0 !important;
            width: 100% !important;
            max-width: none !important;
            box-shadow: none !important;
            border: 0 !important;
          }
        }
      `}</style>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Invoice Settings & Theme Store"
          description="Customize global PDF themes, custom colors, paper size, thermal layout, invoice fields, logo, signature, and terms across every document in Subidha Core."
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => window.print()}
            className="rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
          >
            Print Sample Preview
          </button>
          <button
            type="submit"
            disabled={loading || saving}
            className="rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground shadow-sm hover:opacity-95 disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <BusinessSetupLinks />
        <button
          type="button"
          disabled={loading || saving}
          onClick={async () => {
            setError(null);
            setNotice(null);
            try {
              const res = await syncBusinessIdentity({ target: "print", overwrite: false });
              const refreshed = await getDocumentPrintSettings();
              setSettings({ ...emptySettings(), ...refreshed });
              setNotice(res.message);
            } catch (err) {
              setError(toErrorMessage(err));
            }
          }}
          className="shrink-0 rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/15 disabled:opacity-50"
        >
          Sync Missing Fields from Business Profile
        </button>
      </div>

      {loading ? <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">Loading theme store & print settings...</div> : null}
      {error ? <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{error}</div> : null}
      {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-900">{notice}</div> : null}

      {!loading ? (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_440px]">
          {/* LEFT: STICKY LIVE INVOICE / PDF PREVIEW */}
          <div className="space-y-3 xl:sticky xl:top-4 xl:self-start">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {([
                  ["invoice", "Invoice"],
                  ["receipt", "Receipt"],
                  ["contract", "SFEMI Contract"],
                  ["challan", "Challan"],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPreviewDocType(key)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      previewDocType === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
                <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-foreground">
                  {settings.paper_size || "A4"}
                </span>
                <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-foreground">
                  {settings.theme_key === "CUSTOM" ? "Custom Theme" : catalog.find((t) => t.key === settings.theme_key)?.name ?? settings.theme_key}
                </span>
              </div>
            </div>

            <div className="flex justify-center rounded-2xl border border-border bg-muted/30 p-3 sm:p-5">
              <div
                id="live-theme-preview-sheet"
                className={`relative w-full overflow-hidden rounded-xl border shadow-xl transition-all ${previewWidthClass} ${fontScaleClass}`}
                style={{
                  backgroundColor: activePalette.ivory,
                  borderColor: activePalette.border,
                  color: activePalette.ink,
                }}
              >
                {/* Watermark */}
                {settings.show_watermark !== false ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden" aria-hidden="true">
                    <div
                      className="rotate-[-28deg] select-none text-5xl font-black uppercase tracking-[0.2em] opacity-45"
                      style={{ color: activePalette.watermark }}
                    >
                      {(settings.business_name || "SUBIDHA").slice(0, 14)}
                    </div>
                  </div>
                ) : null}

                <div className={`relative z-10 space-y-4 ${marginPad}`}>
                  {/* Top meta row */}
                  <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider">
                    <div className="flex items-center gap-2">
                      <span style={{ color: activePalette.brown }}>{docTitle}</span>
                      <span
                        className="rounded px-1.5 py-0.5"
                        style={{
                          backgroundColor: activePalette.cream,
                          border: `1px solid ${activePalette.border}`,
                          color: activePalette.header_bg,
                        }}
                      >
                        {settings.copy_label || "ORIGINAL FOR RECIPIENT"}
                      </span>
                    </div>
                    {settings.business_tagline && !isThermal ? (
                      <span style={{ color: activePalette.muted }}>{settings.business_tagline}</span>
                    ) : null}
                  </div>

                  {/* Header */}
                  <div
                    className={`rounded-lg transition-all ${
                      isSplitBanner
                        ? "p-4"
                        : headerStyle === "MINIMAL_LINE"
                          ? "border-b-2 pb-3"
                          : "border p-3.5"
                    }`}
                    style={
                      isSplitBanner
                        ? { backgroundColor: activePalette.header_bg, color: "#ffffff" }
                        : headerStyle === "MINIMAL_LINE"
                          ? { borderColor: activePalette.gold, backgroundColor: "transparent" }
                          : { borderColor: activePalette.border, backgroundColor: "#ffffff" }
                    }
                  >
                    <div className={`flex gap-3 ${isCentered || isThermal ? "flex-col items-center text-center" : "items-start justify-between"}`}>
                      <div className={`flex gap-3 ${isCentered || isThermal ? "flex-col items-center" : "items-start"}`}>
                        {settings.show_logo !== false ? (
                          <div
                            className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-white text-sm font-black"
                            style={{ borderColor: activePalette.border, color: activePalette.brown }}
                          >
                            {logoPreviewUrl ? (
                              <Image src={logoPreviewUrl} alt="Logo" fill className="object-contain p-1" sizes="48px" unoptimized />
                            ) : "SF"}
                          </div>
                        ) : null}
                        <div>
                          <div
                            className="text-base font-black uppercase tracking-wide"
                            style={{ color: isSplitBanner ? "#ffffff" : activePalette.brown }}
                          >
                            {settings.business_name || "SUBIDHA FURNITURE"}
                          </div>
                          <div
                            className="mt-0.5 whitespace-pre-line text-[10px] leading-3.5"
                            style={{ color: isSplitBanner ? "#e2e8f0" : activePalette.muted }}
                          >
                            {settings.print_address || "784/NEW, Dhadka Road, South Dhadka, Asansol, West Bengal - 713302"}
                          </div>
                          <div
                            className="mt-1 text-[10px] font-medium"
                            style={{ color: isSplitBanner ? "#f8fafc" : activePalette.ink }}
                          >
                            {settings.all_phones || settings.print_phone || "Ph: +91 9476490946"}
                            {(settings.print_email || settings.all_emails) ? ` · ${settings.all_emails || settings.print_email}` : ""}
                          </div>
                          {(settings.statutory_summary || settings.tax_label) ? (
                            <div
                              className="mt-0.5 text-[10px] font-semibold"
                              style={{ color: isSplitBanner ? activePalette.cream : activePalette.gold }}
                            >
                              {settings.statutory_summary || settings.tax_label}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {!isThermal ? (
                        <div className="shrink-0 rounded-md border bg-white px-3 py-2 text-right text-[10px]" style={{ borderColor: activePalette.border, color: activePalette.ink }}>
                          <div style={{ color: activePalette.muted }}>Document No.</div>
                          <div className="font-bold">SF-2026-0148</div>
                          <div className="mt-1" style={{ color: activePalette.muted }}>Date: 29 Dec 2026</div>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* Bill To */}
                  <div className={`grid gap-2 ${isThermal ? "grid-cols-1" : "grid-cols-2"}`}>
                    <div className="rounded-lg border bg-white p-2.5 text-[10px]" style={{ borderColor: activePalette.border_soft }}>
                      <div className="font-bold uppercase tracking-wider" style={{ color: activePalette.gold }}>Bill To</div>
                      <div className="mt-1 font-bold" style={{ color: activePalette.ink }}>Sample Customer</div>
                      <div style={{ color: activePalette.muted }}>Mohishila Colony, Asansol · 98320 XXXXX</div>
                    </div>
                    {!isThermal ? (
                      <div className="rounded-lg border bg-white p-2.5 text-[10px]" style={{ borderColor: activePalette.border_soft }}>
                        <div className="font-bold uppercase tracking-wider" style={{ color: activePalette.gold }}>Delivery / Contract</div>
                        <div className="mt-1 font-semibold" style={{ color: activePalette.ink }}>South Dhadka Main Showroom</div>
                        <div style={{ color: activePalette.muted }}>Payment Mode: UPI / Cash · Posted</div>
                      </div>
                    ) : null}
                  </div>

                  {/* Items table */}
                  <div className="overflow-hidden rounded-lg border bg-white" style={{ borderColor: activePalette.border }}>
                    <table className="w-full border-collapse text-[10px]">
                      <thead>
                        <tr style={{ backgroundColor: activePalette.table_head, color: activePalette.brown }}>
                          <th className="px-2 py-1.5 text-left font-bold">Items</th>
                          {!isThermal && settings.show_tax_column !== false ? <th className="px-2 py-1.5 text-center font-bold">HSN</th> : null}
                          <th className="px-2 py-1.5 text-center font-bold">Qty</th>
                          <th className="px-2 py-1.5 text-right font-bold">Rate</th>
                          {!isThermal && settings.show_discount_column !== false ? <th className="px-2 py-1.5 text-right font-bold">Disc.</th> : null}
                          {!isThermal && settings.show_tax_column !== false ? <th className="px-2 py-1.5 text-right font-bold">Tax</th> : null}
                          <th className="px-2 py-1.5 text-right font-bold">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {SAMPLE_ITEMS.map((item) => (
                          <tr key={item.name} className="border-t" style={{ borderColor: activePalette.border_soft }}>
                            <td className="px-2 py-1.5">
                              <div className="font-semibold" style={{ color: activePalette.ink }}>{item.name}</div>
                              {!isThermal ? <div className="text-[9px]" style={{ color: activePalette.muted }}>{item.sub}</div> : null}
                            </td>
                            {!isThermal && settings.show_tax_column !== false ? <td className="px-2 py-1.5 text-center">{item.hsn}</td> : null}
                            <td className="px-2 py-1.5 text-center">{item.qty}</td>
                            <td className="px-2 py-1.5 text-right">₹{item.rate}</td>
                            {!isThermal && settings.show_discount_column !== false ? <td className="px-2 py-1.5 text-right">₹{item.disc}</td> : null}
                            {!isThermal && settings.show_tax_column !== false ? <td className="px-2 py-1.5 text-right">₹{item.tax}</td> : null}
                            <td className="px-2 py-1.5 text-right font-bold">₹{item.total}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Totals + Bank + QR */}
                  <div className={`grid gap-3 ${isThermal ? "grid-cols-1" : "grid-cols-2"}`}>
                    <div className="space-y-2 text-[10px]">
                      {settings.show_bank_details !== false ? (
                        <div className="rounded-lg border bg-white p-2.5" style={{ borderColor: activePalette.border_soft }}>
                          <div className="font-bold uppercase tracking-wider" style={{ color: activePalette.gold }}>Bank Details</div>
                          <div className="mt-1" style={{ color: activePalette.muted }}>
                            Bank & IFSC synced from Business Profile
                          </div>
                        </div>
                      ) : null}
                      {settings.show_upi_qr !== false ? (
                        <div className="flex items-center gap-2 rounded-lg border bg-white p-2" style={{ borderColor: activePalette.border_soft }}>
                          <div
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded border text-[8px] font-black"
                            style={{ borderColor: activePalette.border, color: activePalette.brown }}
                          >
                            UPI QR
                          </div>
                          <div>
                            <div className="font-bold" style={{ color: activePalette.ink }}>Scan to Pay via UPI</div>
                            <div className="text-[9px]" style={{ color: activePalette.muted }}>{settings.upi_id || "UPI ID from Business Profile"}</div>
                          </div>
                        </div>
                      ) : null}
                    </div>

                    <div className="rounded-lg border bg-white p-2.5 text-[10px]" style={{ borderColor: activePalette.border }}>
                      <div className="flex justify-between py-0.5">
                        <span style={{ color: activePalette.muted }}>Subtotal</span>
                        <span>₹56,500.00</span>
                      </div>
                      {settings.show_discount_column !== false ? (
                        <div className="flex justify-between py-0.5">
                          <span style={{ color: activePalette.muted }}>Discount</span>
                          <span>−₹1,500.00</span>
                        </div>
                      ) : null}
                      <div
                        className="mt-1 flex justify-between border-t pt-1.5 text-xs font-black"
                        style={{ borderColor: activePalette.border, color: activePalette.header_bg }}
                      >
                        <span>Total Amount</span>
                        <span>₹55,000.00</span>
                      </div>
                      {settings.show_amount_in_words !== false ? (
                        <div className="mt-1 text-[9px] italic" style={{ color: activePalette.muted }}>
                          In words: Fifty Five Thousand Rupees Only
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* Terms */}
                  <div className="rounded-lg border p-2.5 text-[9.5px]" style={{ backgroundColor: activePalette.cream, borderColor: activePalette.border }}>
                    <div className="font-bold uppercase tracking-wider" style={{ color: activePalette.header_bg }}>Terms & Conditions</div>
                    <ol className="mt-1 list-decimal space-y-0.5 pl-4" style={{ color: activePalette.muted }}>
                      {(previewTerms.length ? previewTerms.slice(0, 3) : ["All amounts are governed by posted backend records."]).map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ol>
                  </div>

                  {/* Signatures */}
                  <div className={`grid gap-4 pt-2 ${settings.show_receiver_signature !== false && !isThermal ? "grid-cols-2" : "grid-cols-1"}`}>
                    {settings.show_receiver_signature !== false && !isThermal ? (
                      <div className="flex flex-col justify-end rounded-lg border bg-white p-2 text-center" style={{ borderColor: activePalette.border_soft }}>
                        <div className="h-8" />
                        <div className="border-t pt-1 text-[9.5px] font-bold" style={{ borderColor: activePalette.border, color: activePalette.brown }}>
                          {settings.customer_signature_label || "Customer Signature"}
                        </div>
                      </div>
                    ) : null}
                    <div className="flex flex-col justify-end rounded-lg border bg-white p-2 text-center" style={{ borderColor: activePalette.border_soft }}>
                      <div className="relative flex h-10 items-center justify-center">
                        {signaturePreviewUrl ? (
                          <Image src={signaturePreviewUrl} alt="Signature" fill className="object-contain p-0.5" sizes="160px" unoptimized />
                        ) : null}
                      </div>
                      <div className="border-t pt-1 text-[9.5px] font-bold" style={{ borderColor: activePalette.border, color: activePalette.brown }}>
                        {settings.authorized_signatory_label || "Authorized Signature"}
                      </div>
                    </div>
                  </div>

                  {/* Footer */}
                  <div className="border-t pt-2 text-center text-[9px]" style={{ borderColor: activePalette.border_soft, color: activePalette.muted }}>
                    {settings.report_footer_note || "Generated by SUBIDHA CORE for audit and business records."}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT: MODERN TABBED SETTINGS STUDIO */}
          <aside className="space-y-4">
            <div className="grid grid-cols-4 gap-1 rounded-xl border border-border bg-card p-1 shadow-sm">
              {([
                ["themes", "Theme Store"],
                ["invoice", "Invoice"],
                ["print", "Print"],
                ["identity", "Identity"],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`rounded-lg px-2 py-2 text-xs font-semibold transition ${
                    activeTab === key ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* TAB 1: THEME STORE */}
            {activeTab === "themes" ? (
              <div className="space-y-4">
                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-foreground">Theme Store</h3>
                      <p className="text-xs text-muted-foreground">All themes are free & apply globally to every PDF and print view.</p>
                    </div>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                      {catalog.length} Free
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {categories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCategoryFilter(cat)}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                          categoryFilter === cat
                            ? "bg-foreground text-background"
                            : "border border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {cat === "ALL" ? "All" : cat.charAt(0) + cat.slice(1).toLowerCase()}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    {filteredCatalog.map((item) => (
                      <ThemeMiniThumbnail
                        key={item.key}
                        item={item}
                        active={settings.theme_key === item.key}
                        onSelect={() => handleSelectTheme(item.key)}
                      />
                    ))}
                  </div>
                </section>

                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-foreground">Create Custom Theme</h3>
                      <p className="text-xs text-muted-foreground">Override any color to match your showroom branding.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectTheme(settings.theme_key === "CUSTOM" ? "HERITAGE_IVORY" : String(settings.theme_key || "HERITAGE_IVORY"))}
                      className="text-[11px] font-semibold text-primary hover:underline"
                    >
                      Reset
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {CUSTOM_COLOR_FIELDS.map(({ key, label }) => {
                      const val = activePalette[key];
                      return (
                        <label key={key} className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs">
                          <span className="truncate font-medium text-foreground">{label}</span>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="color"
                              value={val}
                              onChange={(e) => {
                                updateField("theme_key", "CUSTOM");
                                updateCustomColor(key, e.target.value);
                              }}
                              className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                            />
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </section>
              </div>
            ) : null}

            {/* TAB 2: INVOICE SETTINGS */}
            {activeTab === "invoice" ? (
              <div className="space-y-4">
                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-foreground">Header Style</h3>
                  <div className="grid grid-cols-2 gap-2">
                    {HEADER_STYLES.map((style) => {
                      const active = (settings.header_style || "STANDARD") === style.key;
                      return (
                        <button
                          key={style.key}
                          type="button"
                          onClick={() => updateField("header_style", style.key)}
                          className={`rounded-lg border p-2.5 text-left transition ${
                            active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/40"
                          }`}
                        >
                          <div className="text-xs font-bold text-foreground">{style.label}</div>
                          <div className="mt-0.5 text-[10px] text-muted-foreground">{style.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-foreground">Copy Label</h3>
                  <input
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground"
                    value={String(settings.copy_label || "")}
                    onChange={(e) => updateField("copy_label", e.target.value)}
                    placeholder="ORIGINAL FOR RECIPIENT"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {COPY_LABEL_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => updateField("copy_label", preset)}
                        className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium text-foreground hover:bg-muted"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-2.5">
                  <h3 className="text-sm font-bold text-foreground">Document Visibility Toggles</h3>
                  {([
                    ["show_logo", "Show business logo on header"],
                    ["show_watermark", "Show watermark behind document"],
                    ["show_upi_qr", "Show UPI QR Code (when UPI ID is set)"],
                    ["show_bank_details", "Show Bank Details block"],
                    ["show_receiver_signature", "Show Customer / Receiver Signature box"],
                    ["show_tax_column", "Show HSN & Tax columns on items table"],
                    ["show_discount_column", "Show Discount column & row"],
                    ["show_amount_in_words", "Show Total Amount in Words"],
                  ] as Array<[keyof DocumentPrintSettings, string]>).map(([key, label]) => (
                    <label key={String(key)} className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/70 bg-background px-3 py-2 text-xs text-foreground">
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={settings[key] !== false}
                        onChange={(e) => updateField(key, e.target.checked)}
                        className="h-4 w-4 accent-primary"
                      />
                    </label>
                  ))}
                </section>

                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-foreground">Logo & Authorized Signature</h3>
                  <ImageUploadCard
                    label="Business logo"
                    hint="Displayed on headers & watermarks."
                    previewUrl={logoPreviewUrl}
                    localFile={logoFile}
                    cleared={clearLogo}
                    fileInputRef={logoInputRef}
                    onFileChange={handleLogoChange}
                    onClear={() => { setClearLogo(true); setLogoFile(null); }}
                    onRestore={() => setClearLogo(false)}
                    maxLabel="2 MB max"
                  />
                  <ImageUploadCard
                    label="Authorized signature"
                    hint="Printed above signatory label."
                    previewUrl={settings.authorized_signature_url && !clearSignature ? settings.authorized_signature_url : null}
                    localFile={signatureFile}
                    cleared={clearSignature}
                    fileInputRef={signatureInputRef}
                    onFileChange={handleSignatureChange}
                    onClear={() => { setClearSignature(true); setSignatureFile(null); }}
                    onRestore={() => setClearSignature(false)}
                    maxLabel="1 MB max"
                  />
                  <div className="rounded-xl border border-border bg-muted/30 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">Signature input</span>
                      <div className="flex gap-1.5">
                        {(["upload", "draw"] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setSignatureMode(mode)}
                            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                              signatureMode === mode ? "bg-primary text-primary-foreground" : "border border-border bg-background text-foreground"
                            }`}
                          >
                            {mode === "upload" ? "Upload" : "Draw"}
                          </button>
                        ))}
                      </div>
                    </div>
                    {signatureMode === "draw" ? (
                      <div className="mt-2">
                        <canvas
                          ref={signatureCanvasRef}
                          width={900}
                          height={220}
                          className="h-28 w-full touch-none rounded-lg border border-dashed border-border bg-white"
                          onPointerDown={beginSignatureStroke}
                          onPointerMove={drawSignatureStroke}
                          onPointerUp={endSignatureStroke}
                          onPointerCancel={endSignatureStroke}
                        />
                        <button type="button" onClick={clearDrawnSignature} className="mt-2 rounded-lg border border-border px-2.5 py-1 text-xs font-semibold text-foreground">
                          Clear drawing
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="text-xs text-muted-foreground">
                      Authorized label
                      <input
                        className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                        value={String(settings.authorized_signatory_label || "")}
                        onChange={(e) => updateField("authorized_signatory_label", e.target.value)}
                      />
                    </label>
                    <label className="text-xs text-muted-foreground">
                      Customer label
                      <input
                        className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                        value={String(settings.customer_signature_label || "")}
                        onChange={(e) => updateField("customer_signature_label", e.target.value)}
                      />
                    </label>
                  </div>
                </section>

                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-foreground">Document Terms & Conditions</h3>
                  <p className="text-[11px] text-muted-foreground">One clause per line. Automatically matched to each PDF/print document type.</p>
                  <div className="space-y-3">
                    {termFields.map((field) => (
                      <label key={String(field.key)} className="block text-xs text-muted-foreground">
                        {field.label}
                        <textarea
                          className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground"
                          rows={3}
                          value={String(settings[field.key] || "")}
                          onChange={(e) => updateField(field.key, e.target.value)}
                        />
                      </label>
                    ))}
                  </div>
                </section>
              </div>
            ) : null}

            {/* TAB 3: PRINT SETTINGS */}
            {activeTab === "print" ? (
              <div className="space-y-4">
                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-foreground">Paper Size</h3>
                  <div className="grid grid-cols-2 gap-2.5">
                    {PAPER_SIZES.map((ps) => {
                      const active = (settings.paper_size || "A4") === ps.key;
                      return (
                        <button
                          key={ps.key}
                          type="button"
                          onClick={() => updateField("paper_size", ps.key)}
                          className={`rounded-xl border p-3 text-left transition ${
                            active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-muted/40"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-foreground">{ps.label}</span>
                            {active ? <span className="text-xs font-bold text-primary">✓</span> : null}
                          </div>
                          <div className="mt-0.5 text-[10px] font-semibold text-primary">{ps.dim}</div>
                          <div className="mt-0.5 text-[10px] text-muted-foreground">{ps.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                  <h3 className="text-sm font-bold text-foreground">Spacing, Margin & Typography</h3>
                  <div className="grid gap-3">
                    <label className="text-xs text-muted-foreground">
                      Page Margin
                      <select
                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                        value={settings.page_margin || "NORMAL"}
                        onChange={(e) => updateField("page_margin", e.target.value)}
                      >
                        <option value="NARROW">Narrow (6 mm — fits more rows)</option>
                        <option value="NORMAL">Normal (12 mm — standard)</option>
                        <option value="WIDE">Wide (18 mm — generous print border)</option>
                      </select>
                    </label>
                    <label className="text-xs text-muted-foreground">
                      Layout Density
                      <select
                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                        value={settings.document_layout_density || "COMFORTABLE"}
                        onChange={(e) => updateField("document_layout_density", e.target.value)}
                      >
                        <option value="COMFORTABLE">Comfortable</option>
                        <option value="COMPACT">Compact</option>
                      </select>
                    </label>
                    <label className="text-xs text-muted-foreground">
                      Font Size Scale
                      <select
                        className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                        value={settings.font_scale || "NORMAL"}
                        onChange={(e) => updateField("font_scale", e.target.value)}
                      >
                        <option value="SMALL">Small (compact printouts)</option>
                        <option value="NORMAL">Normal (recommended)</option>
                        <option value="LARGE">Large (high readability)</option>
                      </select>
                    </label>
                  </div>
                </section>

                <div className="rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-xs text-foreground">
                  <div className="font-bold">Global Coverage</div>
                  <p className="mt-1 text-muted-foreground">
                    Saving these settings updates every browser print view and backend PDF generator globally: Direct Sale Invoices, Payment Receipts, SFEMI Contracts, Rent &amp; Lease Agreements, Delivery Challans, Purchase Bills, Vendor Vouchers, Statements, Payslips, Brochures, and Reports.
                  </p>
                </div>
              </div>
            ) : null}

            {/* TAB 4: BUSINESS IDENTITY */}
            {activeTab === "identity" ? (
              <section className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
                <div>
                  <h3 className="text-sm font-bold text-foreground">Brand Identity on Documents</h3>
                  <p className="text-xs text-muted-foreground">Presentation-only overrides synced with Business Setup.</p>
                </div>
                <div className="space-y-3">
                  {textFields.map((field) => (
                    <label key={String(field.key)} className="block text-xs text-muted-foreground">
                      {field.label}
                      {field.type === "textarea" ? (
                        <textarea
                          className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground"
                          rows={field.rows || 3}
                          value={String(settings[field.key] || "")}
                          onChange={(e) => updateField(field.key, e.target.value)}
                        />
                      ) : (
                        <input
                          className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground"
                          value={String(settings[field.key] || "")}
                          onChange={(e) => updateField(field.key, e.target.value)}
                        />
                      )}
                    </label>
                  ))}
                </div>
              </section>
            ) : null}

            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm hover:opacity-95 disabled:opacity-60"
            >
              {saving ? "Saving..." : "Save Global Theme & Print Settings"}
            </button>
          </aside>
        </div>
      ) : null}
    </form>
  );
}
