"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Clipboard,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  MessageCircle,
  Package,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import CustomerPostureToggle from "@/components/customers/CustomerPostureToggle";
import { resolveApiMediaUrl } from "@/lib/media";
import {
  acceptBrochureQuotation,
  cancelBrochureQuotation,
  createBrochureQuotation,
  displayQuotationPlan,
  getBrochureQuotation,
  listBrochureQuotations,
  listBrochures,
  recalculateBrochureQuotation,
  regenerateBrochureQuotationPdf,
  rejectBrochureQuotation,
  sendBrochureQuotation,
  updateBrochureQuotation,
  type BrochureDocument,
  type BrochureQuotation,
  type BrochureQuotationLine,
  type BrochureQuotationStatus,
  type BrochureQuotationType,
  type BrochureQuotationWriteLine,
} from "@/services/brochures";
import { searchCustomersShared, type CustomerRecord } from "@/services/customers";
import { pimService, type PimProduct } from "@/services/pim";
import { buildClientDirectWhatsAppUrl, openWhatsAppUrl } from "@/services/whatsapp";

const TYPES: BrochureQuotationType[] = [
  "DIRECT_SALE",
  "RENT",
  "LEASE",
  "LUCKY_EMI",
  "MIXED",
];
const LINE_PLANS: Array<Exclude<BrochureQuotationType, "MIXED">> = [
  "DIRECT_SALE",
  "RENT",
  "LEASE",
  "LUCKY_EMI",
];
const STATUSES: BrochureQuotationStatus[] = [
  "DRAFT",
  "SENT",
  "ACCEPTED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
];

const DEFAULT_TERMS =
  "1. Prices and availability are subject to final admin confirmation and stock check.\n" +
  "2. Rent & Lease plans include a refundable security deposit (20%-30% band or agreed rate).\n" +
  "3. SFEMI Advance EMI 15-Month Special Promotional Plan offers Remaining Future EMIs Waived under the SFEMI Monthly Promotional Benefit rules.\n" +
  "4. Delivery charges, GST invoice details, and warranty terms are confirmed at booking.";

function money(value: string | number | null | undefined): string {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric)
    ? new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
      }).format(numeric)
    : String(value ?? "₹0.00");
}

function statusBadgeClass(status: BrochureQuotationStatus): string {
  switch (status) {
    case "SENT":
      return "bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-300";
    case "ACCEPTED":
      return "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300";
    case "REJECTED":
    case "CANCELLED":
      return "bg-rose-500/15 text-rose-700 border-rose-500/30 dark:text-rose-300";
    case "EXPIRED":
      return "bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-300";
    default:
      return "bg-muted text-foreground border-border";
  }
}

function defaultValidityDate(days = 15): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function writableLine(
  line?: BrochureQuotationLine,
  defaultPlan: Exclude<BrochureQuotationType, "MIXED"> = "DIRECT_SALE"
): BrochureQuotationWriteLine {
  return {
    product_id: line?.product_id ?? null,
    pim_product_id: line?.product_snapshot?.pim_product_id ?? null,
    product_code: line?.product_code ?? "",
    product_name: line?.product_name ?? "",
    description: line?.description ?? "",
    plan_type: line?.plan_type ?? defaultPlan,
    quantity: line?.quantity ?? 1,
    unit_price: line?.unit_price ?? "0.00",
    monthly_amount: line?.monthly_amount ?? "0.00",
    tenure_months:
      line?.tenure_months ??
      (defaultPlan === "LUCKY_EMI" ? 15 : defaultPlan === "DIRECT_SALE" ? null : 12),
    security_deposit: line?.security_deposit ?? "0.00",
    discount_amount: line?.discount_amount ?? "0.00",
    availability_label: line?.availability_label ?? "Subject to confirmation",
    sort_order: line?.sort_order ?? 100,
    product_snapshot: line?.product_snapshot ?? undefined,
  };
}

function computeDraftSummary(
  lines: BrochureQuotationWriteLine[],
  discountAmount: string,
  deliveryCharge: string
) {
  let subtotal = 0;
  let lineDiscountTotal = 0;
  let directTotal = 0;
  let depositTotal = 0;
  let recurringMonthly = 0;
  let projectedTotal = 0;

  for (const line of lines) {
    const qty = Math.max(1, Number(line.quantity || 1));
    const unit = Number(line.unit_price || 0);
    const monthly = Number(line.monthly_amount || 0);
    const dep = Number(line.security_deposit || 0);
    const disc = Number(line.discount_amount || 0);
    let gross = 0;
    if (line.plan_type === "DIRECT_SALE") {
      gross = unit * qty;
    } else if (line.plan_type === "LUCKY_EMI") {
      const m = Number(line.tenure_months || 15);
      gross = monthly * qty * m;
    } else {
      const m = Number(line.tenure_months || 1);
      gross = monthly * qty * m + dep * qty;
    }
    const net = Math.max(0, gross - disc);
    subtotal += gross;
    lineDiscountTotal += disc;
    projectedTotal += net;
    if (line.plan_type === "DIRECT_SALE") directTotal += net;
    if (line.plan_type === "RENT" || line.plan_type === "LEASE") {
      depositTotal += dep * qty;
    }
    if (line.plan_type !== "DIRECT_SALE") {
      recurringMonthly += monthly * qty;
    }
  }
  const qDisc = Number(discountAmount || 0);
  const deliv = Number(deliveryCharge || 0);
  const payableNowDiscount = Math.min(qDisc, directTotal);
  return {
    subtotal,
    lineDiscountTotal,
    depositTotal,
    recurringMonthly,
    totalPayableNow: directTotal - payableNowDiscount + depositTotal + deliv,
    grandTotal: projectedTotal - qDisc + deliv,
  };
}

function applySchemeFromSnapshot(
  line: BrochureQuotationWriteLine,
  planType: Exclude<BrochureQuotationType, "MIXED">,
  preferredTenure?: number | null
): Partial<BrochureQuotationWriteLine> {
  const multi = line.product_snapshot?.multi_scheme_quotes;
  const changes: Partial<BrochureQuotationWriteLine> = { plan_type: planType };
  if (!multi) {
    if (planType === "LUCKY_EMI") changes.tenure_months = preferredTenure || 15;
    if (planType === "DIRECT_SALE") changes.tenure_months = null;
    return changes;
  }

  if (planType === "DIRECT_SALE") {
    changes.tenure_months = null;
    changes.monthly_amount = "0.00";
    changes.security_deposit = "0.00";
    if (multi.direct_sale?.price) changes.unit_price = String(multi.direct_sale.price);
    return changes;
  }

  if (planType === "RENT" && multi.rent?.available) {
    const tenures = multi.rent.tenures || {};
    const tKey = String(preferredTenure || (tenures["12"] ? 12 : Object.keys(tenures)[0] || 12));
    const tObj = tenures[tKey] || Object.values(tenures)[0];
    changes.tenure_months = tObj?.tenure_months ?? Number(tKey);
    changes.monthly_amount = String(tObj?.monthly_amount ?? "0.00");
    changes.security_deposit = String(
      tObj?.deposit_amount ?? multi.rent.deposit_amount ?? "0.00"
    );
    return changes;
  }

  if (planType === "LEASE" && multi.lease?.available) {
    const tenures = multi.lease.tenures || {};
    const tKey = String(preferredTenure || (tenures["12"] ? 12 : Object.keys(tenures)[0] || 12));
    const tObj = tenures[tKey] || Object.values(tenures)[0];
    changes.tenure_months = tObj?.tenure_months ?? Number(tKey);
    changes.monthly_amount = String(tObj?.monthly_amount ?? "0.00");
    changes.security_deposit = String(
      tObj?.deposit_amount ?? multi.lease.deposit_amount ?? "0.00"
    );
    return changes;
  }

  if (planType === "LUCKY_EMI" && multi.sfemi?.available) {
    const tenures = multi.sfemi.tenures || {};
    const tKey = String(preferredTenure || (tenures["15"] ? 15 : Object.keys(tenures)[0] || 15));
    const tObj = tenures[tKey] || Object.values(tenures)[0];
    changes.tenure_months = tObj?.tenure_months ?? 15;
    changes.monthly_amount = String(tObj?.monthly_amount ?? "0.00");
    changes.security_deposit = "0.00";
    return changes;
  }

  return changes;
}

function WideModal({
  open,
  title,
  subtitle,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-2 backdrop-blur-[1px] sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[min(94dvh,calc(100vh-1rem))] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border bg-muted/30 px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-foreground sm:text-lg">
              {title}
            </h2>
            {subtitle ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {children}
        </div>
      </div>
    </div>
  );
}

function resolveDisplayImage(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:")) {
    return url;
  }
  return resolveApiMediaUrl(url) || url;
}

function CustomerSelector({
  mode,
  onModeChange,
  selectedCustomer,
  onSelectCustomer,
  onClearCustomer,
}: {
  mode: "walkin" | "existing";
  onModeChange: (mode: "walkin" | "existing") => void;
  selectedCustomer: CustomerRecord | null;
  onSelectCustomer: (customer: CustomerRecord) => void;
  onClearCustomer: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CustomerRecord[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (mode !== "existing") return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await searchCustomersShared(trimmed);
        if (active) setResults(res.results.slice(0, 8));
      } catch {
        if (active) setResults([]);
      } finally {
        if (active) setSearching(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mode, query]);

  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
          Recipient
        </span>
        <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onModeChange("walkin")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
              mode === "walkin"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" /> Walk-in / Any User
          </button>
          <button
            type="button"
            onClick={() => onModeChange("existing")}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
              mode === "existing"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" /> Existing Customer
          </button>
        </div>
      </div>

      {mode === "existing" ? (
        <div className="space-y-2">
          {selectedCustomer ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
              <div>
                <span className="font-bold text-foreground">
                  {selectedCustomer.name}
                </span>
                <span className="ml-2 text-muted-foreground">
                  {selectedCustomer.phone}
                  {selectedCustomer.city ? ` · ${selectedCustomer.city}` : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={onClearCustomer}
                className="font-semibold text-rose-700 hover:underline dark:text-rose-300 cursor-pointer"
              >
                Change
              </button>
            </div>
          ) : (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search customer by name, phone, or ID..."
                className="h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-xs"
              />
              {searching ? (
                <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />
              ) : null}
              {results.length > 0 ? (
                <div className="mt-1 max-h-48 overflow-y-auto rounded-lg border border-border bg-popover shadow-md">
                  {results.map((cust) => (
                    <button
                      key={cust.id}
                      type="button"
                      onClick={() => {
                        onSelectCustomer(cust);
                        setQuery("");
                        setResults([]);
                      }}
                      className="flex w-full items-center justify-between gap-2 border-b border-border/60 px-3 py-2 text-left text-xs last:border-b-0 hover:bg-muted cursor-pointer"
                    >
                      <span className="font-semibold text-foreground">{cust.name}</span>
                      <span className="text-muted-foreground">
                        {cust.phone}
                        {cust.city ? ` · ${cust.city}` : ""}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          Send a tailored quotation to any walk-in customer, prospect, or phone contact without creating an account.
        </p>
      )}
    </div>
  );
}

function LineEditor({
  index,
  line,
  onChange,
  onRemove,
  disabled = false,
}: {
  index: number;
  line: BrochureQuotationWriteLine;
  onChange: (changes: Partial<BrochureQuotationWriteLine>) => void;
  onRemove?: () => void;
  disabled?: boolean;
}) {
  const [pimQuery, setPimQuery] = useState("");
  const [pimResults, setPimResults] = useState<PimProduct[]>([]);
  const [searchingPim, setSearchingPim] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);

  useEffect(() => {
    if (disabled) return;
    const trimmed = pimQuery.trim();
    if (trimmed.length < 2) {
      setPimResults([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      setSearchingPim(true);
      try {
        const res = await pimService.getProducts({ search: trimmed, page_size: 15 });
        if (active) {
          setPimResults(res.results || []);
          setShowDropdown(true);
        }
      } catch {
        if (active) setPimResults([]);
      } finally {
        if (active) setSearchingPim(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [disabled, pimQuery]);

  async function selectPimProduct(product: PimProduct) {
    setShowDropdown(false);
    setPimQuery("");
    setEnriching(true);
    try {
      const quoteRes = await pimService.getPriceListQuote({
        product_ids: [product.id],
        include_variants: false,
        schemes: ["DIRECT_SALE", "RENT", "LEASE", "SFEMI"],
        rent_tenures: [6, 9, 12, 24],
        lease_tenures: [12, 24, 36],
        sfemi_tenures: [12, 15],
      });
      const item = quoteRes.items?.[0];
      if (item) {
        const nextSnap: BrochureQuotationLine["product_snapshot"] = {
          pim_product_id: item.id,
          pim_code: item.code,
          sku: item.sku,
          is_child: item.is_child,
          parent_id: item.parent_id,
          parent_code: item.parent_code ?? undefined,
          parent_name: item.parent_name ?? undefined,
          brand: item.brand,
          category: item.category,
          image_url: item.image_url,
          specs: item.specs,
          public_product_url: item.public_url,
          sale_price: item.base_price,
          multi_scheme_quotes: item.quotes,
        };
        const baseChanges: Partial<BrochureQuotationWriteLine> = {
          pim_product_id: item.id,
          product_code: item.sku || item.code,
          product_name: item.full_name || item.name,
          description: (item.specs || []).slice(0, 4).join(" · "),
          unit_price: item.base_price || "0.00",
          availability_label:
            item.current_stock_qty > 0
              ? `In stock (${item.current_stock_qty})`
              : "Made to order / Confirm stock",
          product_snapshot: nextSnap,
        };
        const schemeChanges = applySchemeFromSnapshot(
          { ...line, ...baseChanges, product_snapshot: nextSnap },
          line.plan_type,
          line.tenure_months
        );
        onChange({ ...baseChanges, ...schemeChanges });
      } else {
        onChange({
          pim_product_id: product.id,
          product_code: product.code,
          product_name: product.full_name || product.name,
          unit_price: String(product.base_price || "0.00"),
          product_snapshot: {
            pim_product_id: product.id,
            pim_code: product.code,
            sku: product.code,
            image_url: product.image_url || product.image || null,
            sale_price: String(product.base_price || "0.00"),
          },
        });
      }
    } catch {
      onChange({
        pim_product_id: product.id,
        product_code: product.code,
        product_name: product.full_name || product.name,
        unit_price: String(product.base_price || "0.00"),
      });
    } finally {
      setEnriching(false);
    }
  }

  const snap = line.product_snapshot || {};
  const thumbUrl = resolveDisplayImage(snap.image_url);
  const multi = snap.multi_scheme_quotes;

  return (
    <div className="space-y-3 rounded-xl border border-border bg-background/70 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold text-foreground">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-[11px] text-primary">
            {index + 1}
          </span>
          <span>Quotation Item</span>
          {line.pim_product_id ? (
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
              PIM Linked #{line.pim_product_id}
            </span>
          ) : null}
          {enriching ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading rates...
            </span>
          ) : null}
        </div>
        {onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </button>
        ) : null}
      </div>

      {/* PIM Product & Variant Search Picker */}
      {!disabled ? (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-primary" />
          <input
            value={pimQuery}
            onChange={(e) => setPimQuery(e.target.value)}
            onFocus={() => {
              if (pimResults.length > 0) setShowDropdown(true);
            }}
            placeholder="Search PIM product or variant SKU to auto-fill photo, specs & all plan rates..."
            className="h-9 w-full rounded-lg border border-primary/40 bg-card pl-9 pr-9 text-xs placeholder:text-muted-foreground focus:ring-1 focus:ring-primary"
          />
          {searchingPim ? (
            <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />
          ) : null}
          {showDropdown && pimResults.length > 0 ? (
            <div className="absolute left-0 right-0 top-10 z-20 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover shadow-xl">
              {pimResults.map((p) => {
                const pImg = resolveDisplayImage(p.image_url || p.image);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void selectPimProduct(p)}
                    className="flex w-full items-center gap-3 border-b border-border/60 px-3 py-2 text-left text-xs last:border-b-0 hover:bg-muted cursor-pointer"
                  >
                    {pImg ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={pImg}
                        alt={p.name}
                        className="h-9 w-9 shrink-0 rounded-md border border-border object-cover"
                      />
                    ) : (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                        <Package className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold text-foreground">
                        {p.full_name || p.name}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        SKU: {p.code}
                        {p.category_name ? ` · ${p.category_name}` : ""}
                        {p.parent_id ? " · Variant SKU" : " · Blueprint"}
                      </div>
                    </div>
                    <div className="shrink-0 font-bold text-foreground">
                      {money(p.base_price)}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-3 md:flex-row">
        {thumbUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbUrl}
            alt={line.product_name || "Product"}
            className="h-20 w-20 shrink-0 rounded-lg border border-border object-cover"
          />
        ) : null}
        <div className="grid flex-1 gap-2.5 md:grid-cols-4">
          <label className="space-y-1 text-xs md:col-span-2">
            <span className="text-muted-foreground">Product name *</span>
            <input
              disabled={disabled}
              required
              value={line.product_name}
              onChange={(e) => onChange({ product_name: e.target.value })}
              placeholder="Product / model name"
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">SKU / Code</span>
            <input
              disabled={disabled}
              value={line.product_code}
              onChange={(e) => onChange({ product_code: e.target.value })}
              placeholder="SKU code"
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Plan</span>
            <select
              disabled={disabled}
              value={line.plan_type}
              onChange={(e) => {
                const nextPlan = e.target.value as Exclude<BrochureQuotationType, "MIXED">;
                onChange(applySchemeFromSnapshot(line, nextPlan));
              }}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs font-medium"
            >
              {LINE_PLANS.map((value) => (
                <option key={value} value={value}>
                  {displayQuotationPlan(value)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Qty</span>
            <input
              disabled={disabled}
              type="number"
              min="1"
              value={line.quantity}
              onChange={(e) => onChange({ quantity: Math.max(1, Number(e.target.value)) })}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Direct Sale MRP (₹)</span>
            <input
              disabled={disabled}
              type="number"
              min="0"
              step="0.01"
              value={line.unit_price}
              onChange={(e) => onChange({ unit_price: e.target.value })}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Monthly rate (₹)</span>
            <input
              disabled={disabled}
              type="number"
              min="0"
              step="0.01"
              value={line.monthly_amount}
              onChange={(e) => onChange({ monthly_amount: e.target.value })}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Tenure (months)</span>
            <input
              disabled={disabled}
              type="number"
              min="1"
              value={line.tenure_months ?? ""}
              onChange={(e) => {
                const val = e.target.value ? Number(e.target.value) : null;
                if (val && multi) {
                  onChange(applySchemeFromSnapshot(line, line.plan_type, val));
                } else {
                  onChange({ tenure_months: val });
                }
              }}
              placeholder={line.plan_type === "DIRECT_SALE" ? "—" : "12"}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Security deposit (₹)</span>
            <input
              disabled={disabled}
              type="number"
              min="0"
              step="0.01"
              value={line.security_deposit}
              onChange={(e) => onChange({ security_deposit: e.target.value })}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">Line discount (₹)</span>
            <input
              disabled={disabled}
              type="number"
              min="0"
              step="0.01"
              value={line.discount_amount}
              onChange={(e) => onChange({ discount_amount: e.target.value })}
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs md:col-span-2">
            <span className="text-muted-foreground">Specs / Description</span>
            <input
              disabled={disabled}
              value={line.description}
              onChange={(e) => onChange({ description: e.target.value })}
              placeholder="Dimensions, material, warranty, notes..."
              className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs"
            />
          </label>
        </div>
      </div>

      {/* Quick Multi-Scheme Rate Selector Chips from PIM */}
      {multi ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2 text-[11px]">
          <span className="mr-1 font-bold text-muted-foreground">Quick Rates:</span>
          {multi.direct_sale?.available && multi.direct_sale.price ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(applySchemeFromSnapshot(line, "DIRECT_SALE"))}
              className="rounded-md border border-border bg-card px-2 py-0.5 font-semibold hover:border-primary cursor-pointer"
            >
              Direct: {money(multi.direct_sale.price)}
            </button>
          ) : null}
          {multi.rent?.available && multi.rent.tenures
            ? Object.entries(multi.rent.tenures)
                .sort((a, b) => Number(a[0]) - Number(b[0]))
                .slice(0, 3)
                .map(([t, q]) => (
                  <button
                    key={`r-${t}`}
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange(applySchemeFromSnapshot(line, "RENT", Number(t)))}
                    className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-semibold text-sky-800 hover:border-sky-500 dark:text-sky-300 cursor-pointer"
                  >
                    Rent {t}m: {money(q.monthly_amount)}/mo
                  </button>
                ))
            : null}
          {multi.lease?.available && multi.lease.tenures
            ? Object.entries(multi.lease.tenures)
                .sort((a, b) => Number(a[0]) - Number(b[0]))
                .slice(0, 2)
                .map(([t, q]) => (
                  <button
                    key={`l-${t}`}
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange(applySchemeFromSnapshot(line, "LEASE", Number(t)))}
                    className="rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-semibold text-indigo-800 hover:border-indigo-500 dark:text-indigo-300 cursor-pointer"
                  >
                    Lease {t}m: {money(q.monthly_amount)}/mo
                  </button>
                ))
            : null}
          {multi.sfemi?.available && multi.sfemi.tenures
            ? Object.entries(multi.sfemi.tenures)
                .sort((a, b) => Number(a[0]) - Number(b[0]))
                .map(([t, q]) => (
                  <button
                    key={`s-${t}`}
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange(applySchemeFromSnapshot(line, "LUCKY_EMI", Number(t)))}
                    className={`rounded-md border px-2 py-0.5 font-semibold cursor-pointer ${
                      Number(t) === 15
                        ? "border-amber-500/40 bg-amber-500/15 text-amber-900 dark:text-amber-200"
                        : "border-border bg-card text-foreground"
                    }`}
                  >
                    SFEMI {t}m{Number(t) === 15 ? " ★" : ""}: {money(q.monthly_amount)}/mo
                  </button>
                ))
            : null}
        </div>
      ) : null}
    </div>
  );
}

export default function BrochureQuotationsPage() {
  const [rows, setRows] = useState<BrochureQuotation[]>([]);
  const [brochures, setBrochures] = useState<BrochureDocument[]>([]);
  const [selected, setSelected] = useState<BrochureQuotation | null>(null);
  const [lines, setLines] = useState<BrochureQuotationWriteLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<BrochureQuotationStatus | "">("");
  const [type, setType] = useState<BrochureQuotationType | "">("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [enquiryId] = useState<number | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    const value = new URLSearchParams(window.location.search).get("enquiry_id");
    return value && /^\d+$/.test(value) ? Number(value) : undefined;
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [recipientMode, setRecipientMode] = useState<"walkin" | "existing">("walkin");
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);
  const [draft, setDraft] = useState({
    customer_id: null as number | null,
    brochure_id: null as number | null,
    customer_name: "",
    phone: "",
    email: "",
    location: "",
    address_text: "",
    quotation_type: "DIRECT_SALE" as BrochureQuotationType,
    validity_date: defaultValidityDate(15),
    expected_delivery_date: "",
    delivery_charge: "0.00",
    discount_amount: "0.00",
    terms_text: DEFAULT_TERMS,
    internal_note: "",
  });
  const [draftLines, setDraftLines] = useState<BrochureQuotationWriteLine[]>([
    writableLine(),
  ]);

  const draftSummary = useMemo(
    () => computeDraftSummary(draftLines, draft.discount_amount, draft.delivery_charge),
    [draft.delivery_charge, draft.discount_amount, draftLines]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await listBrochureQuotations({
        q,
        status,
        quotation_type: type,
        date_from: dateFrom,
        date_to: dateTo,
        enquiry_id: enquiryId,
        page_size: 100,
      });
      setRows(payload.results);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load quotations.");
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, enquiryId, q, status, type]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    listBrochures()
      .then((list) => setBrochures(list))
      .catch(() => setBrochures([]));
  }, []);

  const openDetail = useCallback(async (id: number) => {
    try {
      const quotation = await getBrochureQuotation(id);
      setSelected(quotation);
      setLines(quotation.lines.map((l) => writableLine(l)));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to open quotation.");
    }
  }, []);

  // Auto-open quotation when redirected from ProductCatalogShareModal
  useEffect(() => {
    if (typeof window === "undefined") return;
    const qId = new URLSearchParams(window.location.search).get("quotation_id");
    if (qId && /^\d+$/.test(qId)) {
      void openDetail(Number(qId));
    }
  }, [openDetail]);

  function showNotice(msg: string) {
    setNotice(msg);
    window.setTimeout(() => setNotice(""), 4000);
  }

  async function run(action: () => Promise<BrochureQuotation>, okMsg?: string) {
    setSaving(true);
    try {
      const quotation = await action();
      setSelected(quotation);
      setLines(quotation.lines.map((l) => writableLine(l)));
      setError("");
      if (okMsg) showNotice(okMsg);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Quotation action failed.");
    } finally {
      setSaving(false);
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      showNotice(`${label} copied to clipboard.`);
    } catch {
      setError("Clipboard access was blocked.");
    }
  }

  function handleSendWhatsApp(quotation: BrochureQuotation) {
    void navigator.clipboard.writeText(quotation.whatsapp_message).catch(() => {});
    const encoded = encodeURIComponent(quotation.whatsapp_message);
    const shortMsg = `Hello ${quotation.customer_name}, your Subidha Furniture quotation ${quotation.quotation_no} is ready.\nView & Download PDF: ${quotation.public_url}${
      quotation.brochure_summary?.public_url
        ? `\nLinked Brochure: ${quotation.brochure_summary.public_url}`
        : ""
    }`;
    const url = buildClientDirectWhatsAppUrl({
      phone: quotation.phone,
      text: encoded.length > 1800 ? shortMsg : quotation.whatsapp_message,
      target: "web",
    });
    openWhatsAppUrl(url);
    showNotice(
      encoded.length > 1800
        ? "Full quotation copied to clipboard & opening WhatsApp Web with summary."
        : "Opening WhatsApp Web with quotation..."
    );
  }

  async function handleOpenPdf(quotation: BrochureQuotation) {
    if (quotation.pdf_url) {
      window.open(quotation.pdf_url, "_blank", "noopener,noreferrer");
      return;
    }
    setSaving(true);
    try {
      const updated = await regenerateBrochureQuotationPdf(quotation.id);
      setSelected((prev) => (prev && prev.id === updated.id ? updated : prev));
      if (updated.pdf_url) {
        window.open(updated.pdf_url, "_blank", "noopener,noreferrer");
      }
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to generate PDF.");
    } finally {
      setSaving(false);
    }
  }

  function updateLine(
    index: number,
    changes: Partial<BrochureQuotationWriteLine>,
    target: BrochureQuotationWriteLine[]
  ) {
    const next = target.map((line, current) =>
      current === index ? { ...line, ...changes } : line
    );
    if (target === lines) setLines(next);
    else setDraftLines(next);
  }

  function resetCreateForm() {
    setRecipientMode("walkin");
    setSelectedCustomer(null);
    setDraft({
      customer_id: null,
      brochure_id: null,
      customer_name: "",
      phone: "",
      email: "",
      location: "",
      address_text: "",
      quotation_type: "DIRECT_SALE",
      validity_date: defaultValidityDate(15),
      expected_delivery_date: "",
      delivery_charge: "0.00",
      discount_amount: "0.00",
      terms_text: DEFAULT_TERMS,
      internal_note: "",
    });
    setDraftLines([writableLine()]);
  }

  async function createDraft(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const quotation = await createBrochureQuotation({
        customer_id: draft.customer_id,
        brochure_id: draft.brochure_id,
        customer_name: draft.customer_name,
        phone: draft.phone,
        email: draft.email || undefined,
        location: draft.location || undefined,
        address_text: draft.address_text || undefined,
        quotation_type: draft.quotation_type,
        validity_date: draft.validity_date || null,
        expected_delivery_date: draft.expected_delivery_date || null,
        delivery_charge: draft.delivery_charge || "0.00",
        discount_amount: draft.discount_amount || "0.00",
        terms_text: draft.terms_text || DEFAULT_TERMS,
        internal_note: draft.internal_note || undefined,
        lines: draftLines,
      });
      setCreateOpen(false);
      resetCreateForm();
      showNotice(`Quotation ${quotation.quotation_no} created with PDF & share link.`);
      await load();
      await openDetail(quotation.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create quotation.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="Marketing & Showroom"
      title="Brochure Quotations"
      subtitle="Create personalized quotations for existing customers or walk-in visitors — linked directly to PIM products, variant SKUs, brochures, multi-scheme rates (Direct Sale, Rent, Lease, SFEMI 15m Promo), PDF, QR codes & WhatsApp."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Brochures", href: "/admin/brochures" },
        { label: "Quotations" },
      ]}
      actions={[
        { href: "/admin/brochures", label: "Brochures", variant: "secondary" },
        { href: "/admin/products", label: "PIM & Catalog Share", variant: "secondary" },
        { href: "/admin/brochures/enquiries", label: "Enquiries", variant: "secondary" },
        { href: "/admin/brochures/settings", label: "Settings", variant: "secondary" },
      ]}
      stats={[
        { label: "Visible quotations", value: rows.length },
        { label: "Draft", value: rows.filter((row) => row.status === "DRAFT").length },
        { label: "Sent", value: rows.filter((row) => row.status === "SENT").length },
        { label: "Accepted", value: rows.filter((row) => row.status === "ACCEPTED").length },
      ]}
      statusBadge={{ label: "Non-Financial · PDF & QR", tone: "info" as const }}
    >
      <div className="space-y-6">
        {notice ? (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:text-emerald-200">
            {notice}
          </div>
        ) : null}

        <ERPSectionShell
          title="Filters"
          actions={
            <button
              type="button"
              onClick={() => {
                resetCreateForm();
                setCreateOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground cursor-pointer"
            >
              <Plus className="h-4 w-4" /> New quotation
            </button>
          }
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void load();
            }}
            className="grid gap-3 md:grid-cols-2 xl:grid-cols-6"
          >
            <input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Quotation, customer, phone, product"
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm xl:col-span-2"
            />
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value as BrochureQuotationStatus | "")}
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm"
            >
              <option value="">All statuses</option>
              {STATUSES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <select
              value={type}
              onChange={(event) => setType(event.target.value as BrochureQuotationType | "")}
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm"
            >
              <option value="">All types</option>
              {TYPES.map((value) => (
                <option key={value} value={value}>
                  {displayQuotationPlan(value)}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={dateFrom}
              onChange={(event) => setDateFrom(event.target.value)}
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(event) => setDateTo(event.target.value)}
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm"
            />
            <button className="h-10 rounded-xl border border-border bg-card px-4 text-sm font-semibold hover:bg-muted cursor-pointer">
              Apply
            </button>
          </form>
        </ERPSectionShell>

        {error ? (
          <ERPErrorState
            title="Quotation action failed"
            description={error}
            onRetry={() => void load()}
          />
        ) : null}

        <ERPSectionShell
          title="Quotation register"
          actions={
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" /> Refresh
            </button>
          }
        >
          {loading ? <ERPLoadingState label="Loading quotations..." /> : null}
          {!loading && rows.length === 0 ? (
            <ERPEmptyState
              title="No quotations found"
              description="Click 'New quotation' to build a PIM-linked PDF quotation for any customer or walk-in visitor, or generate one from Product Catalog Share."
            />
          ) : null}
          {!loading && rows.length ? (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="min-w-[1200px] w-full divide-y divide-border text-sm">
                <thead className="bg-muted/60 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    {[
                      "Quotation",
                      "Customer",
                      "Phone",
                      "Plan Type",
                      "Brochure",
                      "Payable Now",
                      "Monthly",
                      "Status",
                      "Valid Until",
                      "Actions",
                    ].map((heading) => (
                      <th key={heading} className="px-3 py-3">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {rows.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/30">
                      <td className="px-3 py-3 font-semibold whitespace-nowrap">
                        {row.quotation_no}
                        <div className="text-[11px] font-normal text-muted-foreground">
                          {row.lines?.length ?? 0} item(s)
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium">{row.customer_name}</div>
                        <div className="text-xs text-muted-foreground">
                          {row.customer_id ? "Linked Customer · " : "Walk-in · "}
                          {row.location || "—"}
                        </div>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">{row.phone}</td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        {row.quotation_type_display || displayQuotationPlan(row.quotation_type)}
                      </td>
                      <td className="px-3 py-3 text-xs">
                        {row.brochure_summary ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 font-medium">
                            <BookOpen className="h-3 w-3 text-primary" />
                            {row.brochure_summary.brochure_no}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3 font-semibold whitespace-nowrap">
                        {money(row.total_payable_now)}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        {Number(row.recurring_monthly_total) > 0
                          ? `${money(row.recurring_monthly_total)}/mo`
                          : "—"}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${statusBadgeClass(
                            row.status
                          )}`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        {row.validity_date || "—"}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openDetail(row.id)}
                            className="rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted cursor-pointer"
                          >
                            Open
                          </button>
                          <button
                            type="button"
                            title="Open / Download PDF"
                            onClick={() => void handleOpenPdf(row)}
                            className="rounded-lg border border-border p-1.5 hover:bg-muted cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Send via WhatsApp"
                            onClick={() => handleSendWhatsApp(row)}
                            className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-1.5 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 cursor-pointer"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </ERPSectionShell>
      </div>

      {/* Create Quotation Modal */}
      <WideModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Customer Quotation (PIM & Brochure Linked)"
        subtitle="Select an existing customer or enter any walk-in contact, pick PIM products/variants, attach a brochure, and generate a full branded PDF + QR share link."
      >
        <form onSubmit={createDraft} className="space-y-4">
          <CustomerSelector
            mode={recipientMode}
            onModeChange={(next) => {
              setRecipientMode(next);
              if (next === "walkin") {
                setSelectedCustomer(null);
                setDraft((prev) => ({ ...prev, customer_id: null }));
              }
            }}
            selectedCustomer={selectedCustomer}
            onSelectCustomer={(cust) => {
              setSelectedCustomer(cust);
              setDraft((prev) => ({
                ...prev,
                customer_id: cust.id,
                customer_name: cust.name || prev.customer_name,
                phone: cust.phone || prev.phone,
                email: cust.email || prev.email,
                location: cust.city || prev.location,
                address_text: cust.address || prev.address_text,
              }));
            }}
            onClearCustomer={() => {
              setSelectedCustomer(null);
              setDraft((prev) => ({ ...prev, customer_id: null }));
            }}
          />

          <div className="grid gap-3 md:grid-cols-4">
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Customer Name *</span>
              <input
                required
                value={draft.customer_name}
                onChange={(e) => setDraft({ ...draft, customer_name: e.target.value })}
                placeholder="e.g. Ramesh Sen"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">WhatsApp / Phone *</span>
              <input
                required
                value={draft.phone}
                onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                placeholder="e.g. 9876543210"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Email (optional)</span>
              <input
                type="email"
                value={draft.email}
                onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                placeholder="customer@example.com"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Location / City</span>
              <input
                value={draft.location}
                onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                placeholder="e.g. Asansol"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs md:col-span-2">
              <span className="font-semibold text-muted-foreground">Delivery Address</span>
              <input
                value={draft.address_text}
                onChange={(e) => setDraft({ ...draft, address_text: e.target.value })}
                placeholder="Full address (optional)"
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Quotation Type</span>
              <select
                value={draft.quotation_type}
                onChange={(e) => {
                  const nextType = e.target.value as BrochureQuotationType;
                  setDraft({ ...draft, quotation_type: nextType });
                }}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              >
                {TYPES.map((value) => (
                  <option key={value} value={value}>
                    {displayQuotationPlan(value)}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Link Brochure (optional)</span>
              <select
                value={draft.brochure_id ?? ""}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    brochure_id: e.target.value ? Number(e.target.value) : null,
                  })
                }
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              >
                <option value="">No brochure linked</option>
                {brochures.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.brochure_no} — {b.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Valid Until</span>
              <input
                type="date"
                value={draft.validity_date}
                onChange={(e) => setDraft({ ...draft, validity_date: e.target.value })}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Expected Delivery</span>
              <input
                type="date"
                value={draft.expected_delivery_date}
                onChange={(e) =>
                  setDraft({ ...draft, expected_delivery_date: e.target.value })
                }
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Delivery Charge (₹)</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={draft.delivery_charge}
                onChange={(e) => setDraft({ ...draft, delivery_charge: e.target.value })}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Overall Discount (₹)</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={draft.discount_amount}
                onChange={(e) => setDraft({ ...draft, discount_amount: e.target.value })}
                className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-foreground">
                Products &amp; Rates ({draftLines.length})
              </h3>
              <button
                type="button"
                onClick={() => {
                  const defaultPlan =
                    draft.quotation_type === "MIXED" ? "DIRECT_SALE" : draft.quotation_type;
                  setDraftLines([...draftLines, writableLine(undefined, defaultPlan)]);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> Add Product Line
              </button>
            </div>
            {draftLines.map((line, index) => (
              <LineEditor
                key={index}
                index={index}
                line={line}
                onChange={(changes) => updateLine(index, changes, draftLines)}
                onRemove={
                  draftLines.length > 1
                    ? () => setDraftLines(draftLines.filter((_, i) => i !== index))
                    : undefined
                }
              />
            ))}
          </div>

          <div className="grid gap-3 rounded-xl border border-border bg-muted/30 p-3.5 text-xs sm:grid-cols-4">
            <div>
              <div className="text-muted-foreground">Subtotal</div>
              <div className="text-sm font-bold">{money(draftSummary.subtotal)}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Refundable Deposit</div>
              <div className="text-sm font-bold">{money(draftSummary.depositTotal)}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Payable Now</div>
              <div className="text-sm font-bold text-primary">
                {money(draftSummary.totalPayableNow)}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground">Monthly / Projected Total</div>
              <div className="text-sm font-bold">
                {draftSummary.recurringMonthly > 0
                  ? `${money(draftSummary.recurringMonthly)}/mo · `
                  : ""}
                {money(draftSummary.grandTotal)}
              </div>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Terms &amp; Conditions</span>
              <textarea
                rows={4}
                value={draft.terms_text}
                onChange={(e) => setDraft({ ...draft, terms_text: e.target.value })}
                className="w-full rounded-lg border border-border bg-card p-2.5 text-xs"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-muted-foreground">Internal Note (hidden from customer)</span>
              <textarea
                rows={4}
                value={draft.internal_note}
                onChange={(e) => setDraft({ ...draft, internal_note: e.target.value })}
                placeholder="Showroom follow-up notes..."
                className="w-full rounded-lg border border-border bg-card p-2.5 text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-border px-4 py-2 text-sm font-medium hover:bg-muted cursor-pointer"
            >
              Cancel
            </button>
            <button
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60 cursor-pointer"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              {saving ? "Creating & Generating PDF..." : "Create Quotation & Generate PDF"}
            </button>
          </div>
        </form>
      </WideModal>

      {/* Detail / Edit / Share Modal */}
      <WideModal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={
          selected
            ? `${selected.quotation_no} — ${selected.customer_name}`
            : "Quotation"
        }
        subtitle={
          selected
            ? `${selected.quotation_type_display || displayQuotationPlan(selected.quotation_type)} · Status: ${selected.status} · Valid until: ${selected.validity_date || "On confirmation"}`
            : undefined
        }
      >
        {selected ? (
          <div className="space-y-5">
            {/* Share Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 p-3">
              <div className="text-xs">
                <div className="font-bold text-foreground">Quick Customer Share</div>
                <div className="text-muted-foreground">
                  Send full branded PDF, live quotation link with QR codes, and linked brochure.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleOpenPdf(selected)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 text-primary" /> Full PDF
                </button>
                <a
                  href={selected.public_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Preview
                </a>
                <button
                  type="button"
                  onClick={() => void copy(selected.public_url, "Public quotation link")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted cursor-pointer"
                >
                  <Clipboard className="h-3.5 w-3.5" /> Copy Link
                </button>
                <button
                  type="button"
                  onClick={() => void copy(selected.whatsapp_message, "WhatsApp message")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold hover:bg-muted cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" /> Copy Text
                </button>
                <button
                  type="button"
                  onClick={() => handleSendWhatsApp(selected)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#25D366] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#20ba59] cursor-pointer"
                >
                  <MessageCircle className="h-3.5 w-3.5" /> Send WhatsApp
                </button>
              </div>
            </div>

            {selected.brochure_summary ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-emerald-700 dark:text-emerald-300" />
                  <span>
                    <strong>Linked Brochure:</strong> {selected.brochure_summary.title} (
                    {selected.brochure_summary.brochure_no})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {selected.brochure_summary.pdf_url ? (
                    <a
                      href={selected.brochure_summary.pdf_url}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-lg border border-emerald-600/30 bg-card px-2.5 py-1 font-semibold"
                    >
                      Brochure PDF
                    </a>
                  ) : null}
                  {selected.brochure_summary.public_url ? (
                    <a
                      href={selected.brochure_summary.public_url}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-lg border border-emerald-600/30 bg-card px-2.5 py-1 font-semibold"
                    >
                      Open Brochure
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="grid gap-3 md:grid-cols-4">
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Customer</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  value={selected.customer_name}
                  onChange={(e) => setSelected({ ...selected, customer_name: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Phone</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  value={selected.phone}
                  onChange={(e) => setSelected({ ...selected, phone: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Email</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  value={selected.email}
                  onChange={(e) => setSelected({ ...selected, email: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Location</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  value={selected.location}
                  onChange={(e) => setSelected({ ...selected, location: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs md:col-span-2">
                <span className="text-muted-foreground">Linked Brochure</span>
                <select
                  disabled={selected.status !== "DRAFT"}
                  value={selected.brochure_id ?? ""}
                  onChange={(e) =>
                    setSelected({
                      ...selected,
                      brochure_id: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                >
                  <option value="">No brochure linked</option>
                  {brochures.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.brochure_no} — {b.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Valid Until</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  type="date"
                  value={selected.validity_date ?? ""}
                  onChange={(e) =>
                    setSelected({ ...selected, validity_date: e.target.value || null })
                  }
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Expected Delivery</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  type="date"
                  value={selected.expected_delivery_date ?? ""}
                  onChange={(e) =>
                    setSelected({
                      ...selected,
                      expected_delivery_date: e.target.value || null,
                    })
                  }
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Delivery Charge (₹)</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  type="number"
                  min="0"
                  step="0.01"
                  value={selected.delivery_charge}
                  onChange={(e) => setSelected({ ...selected, delivery_charge: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-muted-foreground">Quotation Discount (₹)</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  type="number"
                  min="0"
                  step="0.01"
                  value={selected.discount_amount}
                  onChange={(e) => setSelected({ ...selected, discount_amount: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
              <label className="space-y-1 text-xs md:col-span-2">
                <span className="text-muted-foreground">Address</span>
                <input
                  disabled={selected.status !== "DRAFT"}
                  value={selected.address_text}
                  onChange={(e) => setSelected({ ...selected, address_text: e.target.value })}
                  className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
                />
              </label>
            </div>

            <CustomerPostureToggle customerId={selected.customer_id} />

            <div className="space-y-3">
              {lines.map((line, index) => (
                <LineEditor
                  key={index}
                  index={index}
                  line={line}
                  disabled={selected.status !== "DRAFT"}
                  onChange={(changes) => updateLine(index, changes, lines)}
                  onRemove={
                    selected.status === "DRAFT" && lines.length > 1
                      ? () => setLines(lines.filter((_, i) => i !== index))
                      : undefined
                  }
                />
              ))}
              {selected.status === "DRAFT" ? (
                <button
                  type="button"
                  onClick={() => setLines([...lines, writableLine()])}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Product Line
                </button>
              ) : null}
            </div>

            <div className="grid gap-3 rounded-xl border border-border bg-muted/30 p-4 sm:grid-cols-4">
              <div>
                <div className="text-xs text-muted-foreground">Subtotal</div>
                <div className="font-semibold">{money(selected.subtotal_amount)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Security Deposit</div>
                <div className="font-semibold">{money(selected.security_deposit_total)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Payable Now</div>
                <div className="font-bold text-primary">{money(selected.total_payable_now)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Monthly / Grand Projected</div>
                <div className="font-semibold">
                  {Number(selected.recurring_monthly_total) > 0
                    ? `${money(selected.recurring_monthly_total)}/mo · `
                    : ""}
                  {money(selected.grand_total)}
                </div>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-muted-foreground">Terms &amp; Conditions</span>
                <textarea
                  disabled={selected.status !== "DRAFT"}
                  rows={4}
                  value={selected.terms_text}
                  onChange={(e) => setSelected({ ...selected, terms_text: e.target.value })}
                  className="w-full rounded-lg border border-border bg-card p-2.5 text-xs"
                />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-muted-foreground">Internal Note</span>
                <textarea
                  disabled={selected.status !== "DRAFT"}
                  rows={4}
                  value={selected.internal_note}
                  onChange={(e) => setSelected({ ...selected, internal_note: e.target.value })}
                  className="w-full rounded-lg border border-border bg-card p-2.5 text-xs"
                />
              </label>
            </div>

            {selected.status_history?.length ? (
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">
                  Status History
                </h4>
                <ol className="space-y-1.5">
                  {selected.status_history.map((entry) => (
                    <li
                      key={entry.id}
                      className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs"
                    >
                      <strong>
                        {entry.from_status ? `${entry.from_status} → ` : ""}
                        {entry.to_status}
                      </strong>
                      <span className="ml-2 text-muted-foreground">
                        {entry.note || "No note"} ·{" "}
                        {new Date(entry.created_at).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void run(
                    () => regenerateBrochureQuotationPdf(selected.id),
                    "Quotation PDF regenerated."
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3.5 py-2 text-xs font-semibold hover:bg-muted cursor-pointer"
              >
                <FileText className="h-4 w-4" /> Regenerate PDF
              </button>
              {selected.status === "DRAFT" ? (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () =>
                          updateBrochureQuotation(selected.id, {
                            brochure_id: selected.brochure_id,
                            customer_name: selected.customer_name,
                            phone: selected.phone,
                            email: selected.email,
                            location: selected.location,
                            address_text: selected.address_text,
                            validity_date: selected.validity_date,
                            expected_delivery_date: selected.expected_delivery_date,
                            delivery_charge: selected.delivery_charge,
                            discount_amount: selected.discount_amount,
                            terms_text: selected.terms_text,
                            internal_note: selected.internal_note,
                            lines,
                          }),
                        "Draft saved."
                      )
                    }
                    className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground cursor-pointer"
                  >
                    Save Draft
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () => recalculateBrochureQuotation(selected.id),
                        "Totals recalculated."
                      )
                    }
                    className="rounded-xl border border-border px-4 py-2 text-xs font-semibold hover:bg-muted cursor-pointer"
                  >
                    Recalculate
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () => sendBrochureQuotation(selected.id),
                        "Quotation marked SENT & PDF refreshed."
                      )
                    }
                    className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    Mark Sent &amp; Refresh PDF
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () => cancelBrochureQuotation(selected.id),
                        "Quotation cancelled."
                      )
                    }
                    className="rounded-xl border border-rose-300 px-4 py-2 text-xs font-semibold text-rose-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              ) : null}
              {selected.status === "SENT" ? (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () => acceptBrochureQuotation(selected.id),
                        "Accepted in principle."
                      )
                    }
                    className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    Accept in principle
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () => rejectBrochureQuotation(selected.id),
                        "Quotation marked rejected."
                      )
                    }
                    className="rounded-xl border border-border px-4 py-2 text-xs font-semibold cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void run(
                        () => cancelBrochureQuotation(selected.id),
                        "Quotation cancelled."
                      )
                    }
                    className="rounded-xl border border-rose-300 px-4 py-2 text-xs font-semibold text-rose-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </WideModal>
    </ERPPageShell>
  );
}
