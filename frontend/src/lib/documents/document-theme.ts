import { useEffect, useState } from "react";
import {
  getDocumentPrintSettings,
  type DocumentPrintSettings,
  type PdfThemeCatalogItem,
  type PdfThemePalette,
} from "@/services/business-setup";
import { getPublicDocumentBranding } from "@/services/public";

export type DocumentCopyLabel = "Original" | "Customer Copy" | "Office Copy" | "Duplicate";

export type DocumentTermsKey =
  | "invoice_terms"
  | "receipt_terms"
  | "delivery_challan_terms"
  | "subscription_contract_terms"
  | "rent_lease_contract_terms"
  | "purchase_bill_terms"
  | "vendor_voucher_terms"
  | "account_statement_terms";

export const DEFAULT_PDF_THEME_PALETTE: PdfThemePalette = {
  ink: "#2f2418",
  muted: "#6f5c46",
  brown: "#5e3818",
  header_bg: "#6f4e27",
  gold: "#8a5a22",
  border: "#d9c39c",
  border_soft: "#eadcc6",
  ivory: "#fffaf0",
  cream: "#f5ead8",
  table_head: "#f0dfbd",
  watermark: "#efe5d6",
};

export const LOCAL_PDF_THEME_CATALOG: PdfThemeCatalogItem[] = [
  {
    key: "HERITAGE_IVORY",
    name: "Subidha Heritage",
    category: "CLASSIC",
    badge: "Default",
    description: "Warm signature ivory & walnut gold palette for timeless furniture retail.",
    palette: DEFAULT_PDF_THEME_PALETTE,
  },
  {
    key: "MODERN_MINIMAL",
    name: "Modern Clean",
    category: "MODERN",
    badge: "Popular",
    description: "Crisp white paper with slate typography and vibrant indigo accents.",
    palette: {
      ink: "#0f172a", muted: "#64748b", brown: "#1e293b", header_bg: "#334155",
      gold: "#4f46e5", border: "#cbd5e1", border_soft: "#e2e8f0", ivory: "#f8fafc",
      cream: "#eef2ff", table_head: "#e2e8f0", watermark: "#e2e8f0",
    },
  },
  {
    key: "LUXURY_GOLD",
    name: "Luxury Boutique",
    category: "PREMIUM",
    badge: "New",
    description: "Executive charcoal header paired with brushed champagne gold borders.",
    palette: {
      ink: "#18181b", muted: "#52525b", brown: "#18181b", header_bg: "#1f2937",
      gold: "#b45309", border: "#d6b97a", border_soft: "#ede2c8", ivory: "#fffdf7",
      cream: "#f9f1df", table_head: "#f3e6c6", watermark: "#efe6d2",
    },
  },
  {
    key: "STYLISH_EMERALD",
    name: "Stylish Showroom",
    category: "MODERN",
    badge: "Trending",
    description: "Fresh showroom emerald green with soft botanical mint highlights.",
    palette: {
      ink: "#064e3b", muted: "#4b5563", brown: "#065f46", header_bg: "#047857",
      gold: "#0d9488", border: "#a7f3d0", border_soft: "#d1fae5", ivory: "#f0fdf9",
      cream: "#dcfce7", table_head: "#d1fae5", watermark: "#d1fae5",
    },
  },
  {
    key: "ADVANCED_GST_TALLY",
    name: "Advanced GST (Tally)",
    category: "GST",
    badge: "CA Ready",
    description: "High-contrast steel-grid format built for strict GST audits and Tally matching.",
    palette: {
      ink: "#111827", muted: "#4b5563", brown: "#111827", header_bg: "#1f2937",
      gold: "#374151", border: "#6b7280", border_soft: "#d1d5db", ivory: "#f9fafb",
      cream: "#f3f4f6", table_head: "#e5e7eb", watermark: "#e5e7eb",
    },
  },
  {
    key: "ROYAL_BLUE",
    name: "Corporate Blue",
    category: "MODERN",
    badge: "Pro",
    description: "Trusted deep royal blue with crisp ice-blue metadata headers.",
    palette: {
      ink: "#0f172a", muted: "#475569", brown: "#1e3a8a", header_bg: "#1d4ed8",
      gold: "#2563eb", border: "#bfdbfe", border_soft: "#dbeafe", ivory: "#f8fbff",
      cream: "#eff6ff", table_head: "#dbeafe", watermark: "#dbeafe",
    },
  },
  {
    key: "FESTIVE_CRIMSON",
    name: "Festive Special",
    category: "SEASONAL",
    badge: "Seasonal",
    description: "Warm festive crimson and soft marigold gold for Puja, Diwali & New Year sales.",
    palette: {
      ink: "#450a0a", muted: "#78350f", brown: "#7f1d1d", header_bg: "#991b1b",
      gold: "#b45309", border: "#f5c2c7", border_soft: "#fde8e8", ivory: "#fff8f6",
      cream: "#fef3c7", table_head: "#fde68a", watermark: "#f8d7da",
    },
  },
  {
    key: "SIMPLE_MONO",
    name: "Simple Ink-Saver",
    category: "MINIMAL",
    badge: "Eco Print",
    description: "Clean monochrome black-and-white layout optimized for low-ink fast printing.",
    palette: {
      ink: "#111111", muted: "#555555", brown: "#111111", header_bg: "#262626",
      gold: "#404040", border: "#999999", border_soft: "#d4d4d4", ivory: "#ffffff",
      cream: "#f5f5f5", table_head: "#ededed", watermark: "#e5e5e5",
    },
  },
];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function resolveDocumentThemePalette(
  themeKey?: string | null,
  customColors?: Partial<PdfThemePalette> | null,
  catalog: PdfThemeCatalogItem[] = LOCAL_PDF_THEME_CATALOG,
): PdfThemePalette {
  const key = String(themeKey || "HERITAGE_IVORY").trim().toUpperCase();
  const base = catalog.find((item) => item.key === key)?.palette ?? DEFAULT_PDF_THEME_PALETTE;
  const out: PdfThemePalette = { ...base };
  if (customColors && typeof customColors === "object") {
    (Object.keys(out) as Array<keyof PdfThemePalette>).forEach((k) => {
      const candidate = String(customColors[k] ?? "").trim();
      if (HEX_RE.test(candidate)) out[k] = candidate.toLowerCase();
    });
  }
  return out;
}

export type DocumentBrandTheme = {
  businessName: string;
  tagline: string;
  logoPath: string;
  showLogo: boolean;
  showWatermark: boolean;
  showUpiQr: boolean;
  showBankDetails: boolean;
  showReceiverSignature: boolean;
  showTaxColumn: boolean;
  showDiscountColumn: boolean;
  showAmountInWords: boolean;
  upiId: string;
  layoutDensity: "COMFORTABLE" | "COMPACT" | string;
  themeKey: string;
  paperSize: "A4" | "A5" | "THERMAL_80" | "THERMAL_58" | string;
  headerStyle: "STANDARD" | "CENTERED" | "MINIMAL_LINE" | "SPLIT_BANNER" | string;
  pageMargin: "NORMAL" | "NARROW" | "WIDE" | string;
  fontScale: "SMALL" | "NORMAL" | "LARGE" | string;
  copyLabel: string;
  phone: string;
  email: string;
  website: string;
  addressLines: string[];
  panLabel: string;
  gstLabel: string;
  taxLabel: string;
  legalMeta: string;
  businessHours: string;
  socialSummary: string;
  defaultTerms: string[];
  terms: Partial<Record<DocumentTermsKey, string[]>>;
  reportFooterNote: string;
  authorizedSignatureUrl?: string | null;
  signatureLabels: {
    authorized: string;
    customer: string;
    receiver: string;
    staff: string;
  };
  colors: {
    ink: string;
    muted: string;
    ivory: string;
    brown: string;
    gold: string;
    border: string;
    borderSoft: string;
    headerBg: string;
    cream: string;
    tableHead: string;
    watermark: string;
  };
};

export const documentCopyLabels: DocumentCopyLabel[] = [
  "Original",
  "Customer Copy",
  "Office Copy",
  "Duplicate",
];

function splitTerms(value?: string | null): string[] {
  return String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function splitAddress(value?: string | null): string[] {
  return splitTerms(value);
}

export const subidhaDocumentTheme: DocumentBrandTheme = {
  businessName: "Subidha Furniture",
  tagline: "",
  logoPath: "/brand/logo.png",
  showLogo: true,
  showWatermark: true,
  showUpiQr: true,
  showBankDetails: true,
  showReceiverSignature: true,
  showTaxColumn: true,
  showDiscountColumn: true,
  showAmountInWords: true,
  upiId: "",
  layoutDensity: "COMFORTABLE",
  themeKey: "HERITAGE_IVORY",
  paperSize: "A4",
  headerStyle: "STANDARD",
  pageMargin: "NORMAL",
  fontScale: "NORMAL",
  copyLabel: "ORIGINAL FOR RECIPIENT",
  phone: "",
  email: "",
  website: "",
  addressLines: [],
  panLabel: "",
  gstLabel: "",
  taxLabel: "",
  legalMeta: "",
  businessHours: "",
  socialSummary: "",
  defaultTerms: [
    "All amounts and balances are shown from posted business records only.",
    "This document is system generated and valid with authorized signature/stamp where required.",
    "Cancelled, voided, returned, or draft documents must not be treated as normal paid documents.",
  ],
  terms: {},
  reportFooterNote: "Generated by SUBIDHA CORE for audit and business records.",
  authorizedSignatureUrl: null,
  signatureLabels: {
    authorized: "Authorized Signature",
    customer: "Customer Signature",
    receiver: "Receiver Signature",
    staff: "Staff Signature",
  },
  colors: {
    ink: DEFAULT_PDF_THEME_PALETTE.ink,
    muted: DEFAULT_PDF_THEME_PALETTE.muted,
    ivory: DEFAULT_PDF_THEME_PALETTE.ivory,
    brown: DEFAULT_PDF_THEME_PALETTE.brown,
    gold: DEFAULT_PDF_THEME_PALETTE.gold,
    border: DEFAULT_PDF_THEME_PALETTE.border,
    borderSoft: DEFAULT_PDF_THEME_PALETTE.border_soft,
    headerBg: DEFAULT_PDF_THEME_PALETTE.header_bg,
    cream: DEFAULT_PDF_THEME_PALETTE.cream,
    tableHead: DEFAULT_PDF_THEME_PALETTE.table_head,
    watermark: DEFAULT_PDF_THEME_PALETTE.watermark,
  },
};

export function documentThemeFromSettings(settings?: DocumentPrintSettings | null): DocumentBrandTheme {
  if (!settings) return subidhaDocumentTheme;
  const taxLabel =
    settings.statutory_summary?.trim() || settings.tax_label?.trim() || "";
  const logoPath = settings.business_logo_url?.trim() || subidhaDocumentTheme.logoPath;
  const catalog = Array.isArray(settings.theme_catalog) && settings.theme_catalog.length
    ? settings.theme_catalog
    : LOCAL_PDF_THEME_CATALOG;
  const palette = settings.resolved_theme_palette
    ? resolveDocumentThemePalette(settings.theme_key, settings.resolved_theme_palette, catalog)
    : resolveDocumentThemePalette(settings.theme_key, settings.custom_theme_colors, catalog);

  return {
    ...subidhaDocumentTheme,
    businessName: settings.business_name?.trim() || subidhaDocumentTheme.businessName,
    tagline: settings.business_tagline?.trim() || "",
    logoPath,
    showLogo: settings.show_logo !== false,
    showWatermark: settings.show_watermark !== false,
    showUpiQr: settings.show_upi_qr !== false,
    showBankDetails: settings.show_bank_details !== false,
    showReceiverSignature: settings.show_receiver_signature !== false,
    showTaxColumn: settings.show_tax_column !== false,
    showDiscountColumn: settings.show_discount_column !== false,
    showAmountInWords: settings.show_amount_in_words !== false,
    upiId: settings.upi_id?.trim() || "",
    layoutDensity: settings.document_layout_density || subidhaDocumentTheme.layoutDensity,
    themeKey: settings.theme_key || subidhaDocumentTheme.themeKey,
    paperSize: settings.paper_size || subidhaDocumentTheme.paperSize,
    headerStyle: settings.header_style || subidhaDocumentTheme.headerStyle,
    pageMargin: settings.page_margin || subidhaDocumentTheme.pageMargin,
    fontScale: settings.font_scale || subidhaDocumentTheme.fontScale,
    copyLabel: settings.copy_label?.trim() || subidhaDocumentTheme.copyLabel,
    phone: settings.all_phones?.trim() || settings.print_phone?.trim() || "",
    email: settings.all_emails?.trim() || settings.print_email?.trim() || "",
    website: settings.print_website?.trim() || "",
    addressLines: splitAddress(settings.print_address),
    taxLabel,
    gstLabel: settings.gstin?.trim() ? `GST: ${settings.gstin.trim()}` : taxLabel,
    panLabel: settings.pan_number?.trim() ? `PAN: ${settings.pan_number.trim()}` : "",
    legalMeta: settings.legal_meta?.trim() || "",
    businessHours: settings.business_hours?.trim() || "",
    socialSummary: settings.social_summary?.trim() || "",
    defaultTerms: splitTerms(settings.invoice_terms).length
      ? splitTerms(settings.invoice_terms)
      : subidhaDocumentTheme.defaultTerms,
    terms: {
      invoice_terms: splitTerms(settings.invoice_terms),
      receipt_terms: splitTerms(settings.receipt_terms),
      delivery_challan_terms: splitTerms(settings.delivery_challan_terms),
      subscription_contract_terms: splitTerms(settings.subscription_contract_terms),
      rent_lease_contract_terms: splitTerms(settings.rent_lease_contract_terms),
      purchase_bill_terms: splitTerms(settings.purchase_bill_terms),
      vendor_voucher_terms: splitTerms(settings.vendor_voucher_terms),
      account_statement_terms: splitTerms(settings.account_statement_terms),
    },
    reportFooterNote: settings.report_footer_note?.trim() || subidhaDocumentTheme.reportFooterNote,
    authorizedSignatureUrl: settings.authorized_signature_url?.trim() || null,
    signatureLabels: {
      ...subidhaDocumentTheme.signatureLabels,
      authorized: settings.authorized_signatory_label?.trim() || subidhaDocumentTheme.signatureLabels.authorized,
      customer: settings.customer_signature_label?.trim() || subidhaDocumentTheme.signatureLabels.customer,
    },
    colors: {
      ink: palette.ink,
      muted: palette.muted,
      ivory: palette.ivory,
      brown: palette.brown,
      gold: palette.gold,
      border: palette.border,
      borderSoft: palette.border_soft,
      headerBg: palette.header_bg,
      cream: palette.cream,
      tableHead: palette.table_head,
      watermark: palette.watermark,
    },
  };
}

let cachedLiveTheme: DocumentBrandTheme | null = null;
let inFlightLiveThemePromise: Promise<DocumentBrandTheme> | null = null;

export function clearLiveDocumentThemeCache(): void {
  cachedLiveTheme = null;
  inFlightLiveThemePromise = null;
}

export async function fetchLiveDocumentTheme(): Promise<DocumentBrandTheme> {
  if (cachedLiveTheme) {
    return cachedLiveTheme;
  }
  if (!inFlightLiveThemePromise) {
    inFlightLiveThemePromise = (async () => {
      try {
        const settings = await getDocumentPrintSettings();
        const theme = documentThemeFromSettings(settings);
        cachedLiveTheme = theme;
        return theme;
      } catch {
        try {
          const publicBranding = await getPublicDocumentBranding();
          const theme = documentThemeFromSettings(publicBranding);
          cachedLiveTheme = theme;
          return theme;
        } catch {
          return subidhaDocumentTheme;
        }
      } finally {
        inFlightLiveThemePromise = null;
      }
    })();
  }
  return inFlightLiveThemePromise;
}

export function useLiveDocumentTheme(overrideTheme?: DocumentBrandTheme): DocumentBrandTheme {
  const [theme, setTheme] = useState<DocumentBrandTheme>(
    () => overrideTheme ?? cachedLiveTheme ?? subidhaDocumentTheme
  );

  useEffect(() => {
    if (overrideTheme) {
      return;
    }
    let mounted = true;
    fetchLiveDocumentTheme()
      .then((resolved) => {
        if (mounted) setTheme(resolved);
      })
      .catch(() => {
        if (mounted) setTheme(subidhaDocumentTheme);
      });
    return () => {
      mounted = false;
    };
  }, [overrideTheme]);

  return overrideTheme ?? theme;
}

export function termsForDocument(theme: DocumentBrandTheme, key?: DocumentTermsKey | null): string[] {
  if (!key) return theme.defaultTerms;
  const terms = theme.terms[key] || [];
  return terms.length ? terms : theme.defaultTerms;
}
