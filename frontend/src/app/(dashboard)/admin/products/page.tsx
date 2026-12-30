"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatRupee } from "@/lib/utils/currency";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Download, RefreshCw, Search, SlidersHorizontal, X, Layers, ExternalLink, ChevronRight, ChevronDown, GitBranch, CheckCircle2, AlertCircle, Star, Package2, CircleHelp, QrCode, Boxes, Sparkles, Eye, EyeOff, Puzzle, Factory, Wrench, Box, Share2, History } from "lucide-react";
import PimHelpGuideTab from "@/components/admin/help/PimHelpGuideTab";
import PimPurchaseStockPanel from "@/components/admin/pim/PimPurchaseStockPanel";
import { pimService, type PimProduct, type PimCategory, type PimTreeSummary } from "@/services/pim";
import type { QRLabelItem } from "@/components/inventory/QRLabelPrintModal";
const QRLabelPrintModal = dynamic(() => import("@/components/inventory/QRLabelPrintModal"), { ssr: false });
const StockQrVerifyPanel = dynamic(() => import("@/components/inventory/StockQrVerifyPanel"), { ssr: false });
const PimQuickEditModal = dynamic(() => import("@/components/admin/pim/PimQuickEditModal"), { ssr: false });
const PimVariantPublishControlModal = dynamic(() => import("@/components/admin/pim/PimVariantPublishControlModal"), { ssr: false });
import { ProductRowMediaCell } from "@/components/admin/pim/ProductMediaGallery";
const ProductCatalogShareModal = dynamic(
  () => import("@/components/admin/products/ProductCatalogShareModal"),
  { ssr: false }
);

import ProductQuickActions from "@/components/admin/products/ProductQuickActions";
import { useWorkflowLauncher } from "@/components/workflows/WorkflowProvider";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPMetricStrip from "@/components/erp/ERPMetricStrip";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import DataTable, { type Column } from "@/components/ui/DataTable";
import { DataTableShell } from "@/components/ui/operations";
import { downloadCsv } from "@/lib/export/csv";
import {
  listProductRegister,
  getProductCatalogOptions,
  type ProductRecord,
  type ProductRegisterPage,
  type ProductCatalogOptions,
  ITEM_TYPE_LABELS,
  STOCK_TYPE_LABELS,
  type ProductItemType,
  type ProductStockType,
} from "@/services/products";

const PAGE_SIZE_OPTIONS = [20, 50, 100];

const ITEM_TYPE_COLORS: Record<string, string> = {
  FINISHED_GOOD: "bg-blue-50 text-blue-700 border-blue-200",
  RAW_MATERIAL: "bg-amber-50 text-amber-700 border-amber-200",
  ACCESSORY: "bg-purple-50 text-purple-700 border-purple-200",
  SERVICE: "bg-green-50 text-green-700 border-green-200",
  ADD_ON: "bg-pink-50 text-pink-700 border-pink-200",
};

const STOCK_TYPE_COLORS: Record<string, string> = {
  STOCK_ITEM: "bg-green-50 text-green-700 border-green-200",
  MADE_TO_ORDER: "bg-orange-50 text-orange-700 border-orange-200",
  NON_STOCK: "bg-gray-50 text-gray-600 border-gray-200",
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? value : new Date(parsed).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function label(value: string | null | undefined, fallback: string): string {
  return (value || "").trim() || fallback;
}

function pimProductToQRLabel(p: PimProduct): QRLabelItem {
  const origin = typeof window !== "undefined" && window.location.origin
    ? window.location.origin
    : "https://subidhafurnitureasansol.com";

  // Distinguish blueprint code and variant SKU code
  const productCode = p.parent_code || p.code || `PIM-${p.id}`;
  const sku = p.code || undefined;
  const base = `${origin}/products/${encodeURIComponent(productCode)}`;
  const publicUrl = sku && sku !== productCode
    ? `${base}?sku=${encodeURIComponent(sku)}`
    : base;
  const cat = [p.category_name, p.subcategory_name].filter(Boolean).join(" / ");

  // Full Name with attributes
  let fullName = (p.full_name || p.name || `Product #${p.id}`).trim();
  if (fullName === p.name) {
    const attrTexts: string[] = [];
    if (Array.isArray(p.attributes) && p.attributes.length > 0) {
      for (const a of p.attributes) {
        const val = a.display_value || (a.value_text ? `${a.attribute_name}: ${a.value_text}` : "");
        if (val) attrTexts.push(val);
      }
    }
    if (Array.isArray(p.variant_attribute_values) && p.variant_attribute_values.length > 0) {
      for (const va of p.variant_attribute_values) {
        if (va.value_text) {
          attrTexts.push(va.attribute_name ? `${va.attribute_name}: ${va.value_text}` : va.value_text);
        }
      }
    }
    if (attrTexts.length > 0) {
      fullName = `${p.name} — ${attrTexts.join(" / ")}`;
    }
  }

  const stock = typeof p.current_stock_qty === "number" ? p.current_stock_qty : Number(p.current_stock_qty || 0);

  return {
    id: p.id,
    productName: fullName,
    productCode,
    sku,
    category: cat || undefined,
    brand: p.brand || undefined,
    price: p.base_price != null && Number(p.base_price) > 0 ? Number(p.base_price) : undefined,
    qrValue: publicUrl,
    publicUrl,
    stockQuantity: Number.isFinite(stock) && stock >= 0 ? Math.floor(stock) : 0,
  };
}

function productRecordToQRLabel(r: ProductRecord): QRLabelItem {
  const origin = typeof window !== "undefined" && window.location.origin
    ? window.location.origin
    : "https://subidhafurnitureasansol.com";
  const code = r.product_code || (r.id ? `PROD-${r.id}` : "");
  const sku = r.sku || undefined;
  const base = `${origin}/products/${encodeURIComponent(code)}`;
  const publicUrl = sku && sku !== code
    ? `${base}?sku=${encodeURIComponent(sku)}`
    : base;
  const cat = [r.category, r.subcategory].filter(Boolean).join(" / ");

  let fullName = (r.full_name || r.name || `Product #${r.id}`).trim();
  if (fullName === r.name && r.base_specs && typeof r.base_specs === "object") {
    const entries = Object.entries(r.base_specs)
      .filter(([k, v]) => v != null && v !== "" && typeof v !== "object")
      .map(([k, v]) => `${k}: ${v}`);
    if (entries.length > 0) {
      fullName = `${r.name} — ${entries.join(" / ")}`;
    }
  }

  return {
    id: r.id,
    productName: fullName,
    productCode: code,
    sku,
    category: cat || undefined,
    price: r.base_price != null && Number(r.base_price) > 0 ? Number(r.base_price) : undefined,
    qrValue: publicUrl,
    publicUrl,
  };
}

function ItemTypeBadge({ value }: { value?: string | null }) {
  if (!value) return <span className="text-xs text-muted-foreground">—</span>;
  const cls = ITEM_TYPE_COLORS[value] ?? "bg-muted text-muted-foreground border-border";
  const lbl = ITEM_TYPE_LABELS[value as ProductItemType] ?? value;
  return <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${cls}`}>{lbl}</span>;
}

function StockTypeBadge({ value }: { value?: string | null }) {
  if (!value) return null;
  const cls = STOCK_TYPE_COLORS[value] ?? "bg-muted text-muted-foreground border-border";
  const lbl = STOCK_TYPE_LABELS[value as ProductStockType] ?? value;
  return <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${cls}`}>{lbl}</span>;
}

function emptyPage(): ProductRegisterPage {
  return {
    count: 0, total_count: 0, catalog_total_count: 0, page: 1, page_size: 50,
    page_size_options: PAGE_SIZE_OPTIONS, num_pages: 0, has_next: false,
    has_previous: false, range_start: 0, range_end: 0,
    summary: {
      total_products: 0, inventory_ready: 0, stock_profile_pending: 0,
      subscription_ready: 0, direct_sale_ready: 0, rent_lease_ready: 0,
      image_missing: 0, catalog_cleanup_required: 0, total_base_value: "0.00",
    },
    results: [],
  };
}

function emptyCatalogOptions(): ProductCatalogOptions {
  return { categories: [], subcategories: [], unit_of_measure_masters: [], unit_of_measure_options: [], item_type_choices: [], stock_type_choices: [] };
}

type FilterState = {
  q: string; category: string; subcategory: string;
  item_type: string; stock_type: string;
  readiness: string; capability: string; active: string;
  inventory: string; image_status: string;
};

function filtersFromParams(params: URLSearchParams): FilterState {
  return {
    q: params.get("q") ?? "",
    category: params.get("category") ?? "",
    subcategory: params.get("subcategory") ?? "",
    item_type: params.get("item_type") ?? params.get("type") ?? "",
    stock_type: params.get("stock_type") ?? "",
    readiness: params.get("readiness") ?? "",
    capability: params.get("capability") ?? "",
    active: params.get("active") ?? "",
    inventory: params.get("inventory") ?? "",
    image_status: params.get("image_status") ?? "",
  };
}

function filtersToParams(filters: FilterState, page: number, pageSize: number): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) {
    if (v) p.set(k, v);
  }
  if (page > 1) p.set("page", String(page));
  if (pageSize !== 50) p.set("page_size", String(pageSize));
  return p;
}

function activeFilterCount(filters: FilterState): number {
  return Object.values(filters).filter(Boolean).length;
}

// ── PIM Quick Panel (inline within products page) ────────────────────────────

interface PimTreeNode {
  product: PimProduct;
  children: PimProduct[];
}

function buildPimTree(products: PimProduct[]): { roots: PimTreeNode[]; orphanChildren: PimProduct[] } {
  const byId = new Map(products.map((p) => [p.id, p]));
  const childrenByParent = new Map<number, PimProduct[]>();
  const rootProducts: PimProduct[] = [];
  const orphanChildren: PimProduct[] = [];

  for (const p of products) {
    if (p.parent_id) {
      if (byId.has(p.parent_id)) {
        const arr = childrenByParent.get(p.parent_id) ?? [];
        arr.push(p);
        childrenByParent.set(p.parent_id, arr);
      } else {
        // Parent not in current result set (filtered out) — show as orphan root
        orphanChildren.push(p);
      }
    } else {
      rootProducts.push(p);
    }
  }

  const roots: PimTreeNode[] = rootProducts.map((p) => ({
    product: p,
    children: (childrenByParent.get(p.id) ?? []).sort((a, b) => a.code.localeCompare(b.code)),
  }));

  return { roots, orphanChildren };
}

function PimProductRow({
  p,
  isChild = false,
  expanded,
  childCount,
  onToggle,
  selected = false,
  onSelect,
  togglingId,
  onTogglePublish,
  onPrintQR,
  onShareCatalog,
  onQuickEdit,
  onOpenPublishControl,
  onWholesalePriceSave,
  onMediaUpdated,
}: {
  p: PimProduct;
  isChild?: boolean;
  expanded?: boolean;
  childCount?: number;
  onToggle?: () => void;
  selected?: boolean;
  onSelect?: (selected: boolean) => void;
  togglingId?: number | null;
  onTogglePublish?: (p: PimProduct) => void;
  onPrintQR?: (p: PimProduct) => void;
  onShareCatalog?: (p: PimProduct) => void;
  onQuickEdit?: (p: PimProduct) => void;
  onOpenPublishControl?: (p: PimProduct) => void;
  onWholesalePriceSave?: (p: PimProduct, nextPrice: string | null) => Promise<void>;
  onMediaUpdated?: (productId: number) => Promise<void> | void;
}) {
  const hasChildren = !isChild && (childCount ?? 0) > 0;
  const [editingWholesale, setEditingWholesale] = useState(false);
  const [wholesaleDraft, setWholesaleDraft] = useState(p.wholesale_price ?? "");
  const [savingWholesale, setSavingWholesale] = useState(false);

  useEffect(() => {
    if (!editingWholesale) {
      setWholesaleDraft(p.wholesale_price ?? "");
    }
  }, [p.wholesale_price, editingWholesale]);

  async function commitWholesale() {
    if (!onWholesalePriceSave) {
      setEditingWholesale(false);
      return;
    }
    const trimmed = wholesaleDraft.trim();
    const nextVal = trimmed === "" ? null : trimmed;
    setSavingWholesale(true);
    try {
      await onWholesalePriceSave(p, nextVal);
      setEditingWholesale(false);
    } finally {
      setSavingWholesale(false);
    }
  }

  return (
    <tr className={`hover:bg-muted/30 transition-colors ${isChild ? "bg-muted/20" : ""}`}>
      {/* Code + expand toggle + media thumbnails */}
      <td className="px-4 py-2.5 align-top min-w-[235px]">
        <div className={`flex items-center gap-1.5 ${isChild ? "pl-6" : ""}`}>
          {onSelect ? (
            <input
              type="checkbox"
              aria-label={`Select ${p.full_name || p.name}`}
              checked={selected}
              onChange={(event) => onSelect(event.target.checked)}
              className="h-4 w-4 rounded border-border"
            />
          ) : null}
          {isChild ? (
            <GitBranch className="h-3 w-3 text-muted-foreground/60 shrink-0" />
          ) : hasChildren ? (
            // aria-expanded carries the state; the label follows it, because a
            // static "Collapse" would be wrong half the time.
            <button
              aria-expanded={expanded}
              aria-label={expanded ? "Collapse" : "Expand"}
              onClick={onToggle}
              className="p-0.5 rounded hover:bg-muted text-muted-foreground"
            >
              {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
          ) : (
            <span className="w-5" />
          )}
          <span className="font-mono text-xs text-muted-foreground">{p.code}</span>
        </div>
        {onMediaUpdated ? (
          <ProductRowMediaCell product={p} isChild={isChild} onMediaUpdated={onMediaUpdated} />
        ) : null}
      </td>

      {/* Name + badges */}
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-medium text-sm">{p.full_name || p.name}</span>
          {!isChild && hasChildren && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 dark:bg-blue-950/50 dark:border-blue-800 dark:text-blue-300 rounded-full px-1.5 py-0.5">
              Base Product
            </span>
          )}
          {isChild && (
            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-violet-700 bg-violet-50 border border-violet-200 dark:bg-violet-950/50 dark:border-violet-800 dark:text-violet-300 rounded-full px-1.5 py-0.5">
              Variant SKU
            </span>
          )}
          {/* Classification Badge */}
          {p.product_type === "ACCESSORY" && (
            <span
              className="inline-flex items-center gap-1 text-[10px] font-bold text-purple-700 bg-purple-50 border border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800 rounded-full px-2 py-0.5"
              title="Accessory: Fittings, cushions, plyboard, and hardware"
            >
              <Puzzle className="h-3 w-3 text-purple-600 dark:text-purple-400" />
              <span>Accessory</span>
            </span>
          )}
          {p.product_type === "RAW_MATERIAL" && (
            <span
              className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 rounded-full px-2 py-0.5"
              title="Raw Material: Timber, fabric, foam, screws, and workshop inputs"
            >
              <Factory className="h-3 w-3 text-amber-600 dark:text-amber-400" />
              <span>Raw Material</span>
            </span>
          )}
          {p.product_type === "SERVICE" && (
            <>
              <span
                className="inline-flex items-center gap-1 text-[10px] font-bold text-teal-700 bg-teal-50 border border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800 rounded-full px-2 py-0.5"
                title="Service: Labor, assembly, polishing, or delivery charge"
              >
                <Wrench className="h-3 w-3 text-teal-600 dark:text-teal-400" />
                <span>Service</span>
              </span>
              {p.service_catalog_summary ? (
                <Link
                  href={`/admin/inventory/service-catalog?q=${encodeURIComponent(p.code)}`}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-primary bg-primary/5 border border-primary/20 rounded-full px-2 py-0.5 hover:bg-primary/10"
                  title="Configure raw materials, staff/3rd-party & estimated cost in Service Catalog"
                >
                  {p.service_catalog_summary.fulfillment_mode === "THIRD_PARTY"
                    ? `3rd-Party${p.service_catalog_summary.third_party_provider_name ? `: ${p.service_catalog_summary.third_party_provider_name}` : ""}`
                    : `Staff (${p.service_catalog_summary.staff_count})`}
                  {" · "}
                  {p.service_catalog_summary.materials_count} mat
                  {" · Est ₹"}
                  {p.service_catalog_summary.total_estimated_cost}
                </Link>
              ) : (
                <Link
                  href={`/admin/inventory/service-catalog?q=${encodeURIComponent(p.code)}`}
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-muted-foreground border border-border rounded-full px-2 py-0.5 hover:bg-muted"
                >
                  Configure in Service Catalog
                </Link>
              )}
            </>
          )}
        </div>
        {isChild && p.parent_code && (
          <p className="text-[10px] text-muted-foreground mt-0.5">
            Under: <span className="font-mono">{p.parent_code}</span>
          </p>
        )}
      </td>

      {/* Category */}
      <td className="px-4 py-2.5 text-xs">
        {p.category_name ? (
          <div className="flex flex-col">
            <span className="font-medium text-foreground">{p.category_name}</span>
            {p.subcategory_name ? (
              <span className="text-[11px] text-muted-foreground font-normal">{p.subcategory_name}</span>
            ) : null}
          </div>
        ) : (
          <span className="text-muted-foreground/50 italic text-[11px]">—</span>
        )}
      </td>

      {/* Price */}
      <td className="px-4 py-2.5 text-right tabular-nums text-sm">
        {formatRupee(Number(p.base_price))}
      </td>

      {/* Wholesale (B2B) Price */}
      <td className="px-4 py-2.5 text-right tabular-nums text-sm">
        {editingWholesale ? (
          <div className="inline-flex items-center gap-1 justify-end">
            <input
              type="number"
              min="0"
              step="0.01"
              value={wholesaleDraft}
              onChange={(e) => setWholesaleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitWholesale();
                } else if (e.key === "Escape") {
                  setEditingWholesale(false);
                  setWholesaleDraft(p.wholesale_price ?? "");
                }
              }}
              placeholder="0.00"
              autoFocus
              disabled={savingWholesale}
              className="w-24 rounded border border-indigo-300 bg-background px-2 py-1 text-right text-xs font-medium"
            />
            <button
              type="button"
              disabled={savingWholesale}
              onClick={() => void commitWholesale()}
              className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {savingWholesale ? "…" : "Save"}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setWholesaleDraft(p.wholesale_price ?? "");
              setEditingWholesale(true);
            }}
            title="Click to set/edit B2B Wholesale Price (independent of Retail & Contract price)"
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-semibold hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition"
          >
            {p.wholesale_price != null && p.wholesale_price !== "" ? (
              <span className="text-indigo-700 dark:text-indigo-300">{formatRupee(Number(p.wholesale_price))}</span>
            ) : (
              <span className="text-muted-foreground/70 underline decoration-dashed underline-offset-2">Set B2B rate</span>
            )}
          </button>
        )}
      </td>

      {/* Physical Stock */}
      <td className="px-4 py-2.5 text-center">
        {p.current_stock_qty != null && p.current_stock_qty > 0 ? (
          <span
            className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 rounded-full px-2.5 py-0.5"
            title={`${p.current_stock_qty} units in physical stock`}
          >
            <Boxes className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
            <span>{p.current_stock_qty} stock</span>
          </span>
        ) : (
          <span className="inline-flex items-center text-xs text-muted-foreground/60 bg-muted/40 rounded-full px-2 py-0.5 font-medium">
            0 stock
          </span>
        )}
      </td>

      {/* SKUs (variants) */}
      <td className="px-4 py-2.5 text-center">
        {isChild ? (
          <span className="text-xs text-muted-foreground/40">—</span>
        ) : (
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-primary text-xs font-semibold">
            {p.variant_count ?? 0}
          </span>
        )}
      </td>

      {/* Status — interactive toggle */}
      <td className="px-4 py-2.5 text-center">
        <button
          type="button"
          onClick={() => onTogglePublish?.(p)}
          disabled={togglingId === p.id}
          className={`inline-flex items-center gap-1 text-xs font-semibold rounded-full px-2.5 py-0.5 border transition cursor-pointer hover:shadow-2xs disabled:opacity-50 ${
            p.is_published
              ? "text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
              : "text-amber-700 bg-amber-50 border-amber-200 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
          }`}
          title={p.is_published ? "Click to set Draft (Private)" : "Click to Publish (Live)"}
        >
          {togglingId === p.id ? (
            <RefreshCw className="h-2.5 w-2.5 animate-spin" />
          ) : p.is_published ? (
            <Eye className="h-2.5 w-2.5" />
          ) : (
            <EyeOff className="h-2.5 w-2.5" />
          )}
          <span>{p.is_published ? "Published" : "Draft"}</span>
        </button>
      </td>

      {/* Manage */}
      <td className="px-4 py-2.5">
        <div className="flex flex-col gap-1.5 items-start">
          <button
            type="button"
            onClick={() => onPrintQR?.(p)}
            className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white text-xs hover:underline font-medium"
            title="Print or download Showroom QR Code label with product name"
          >
            <QrCode className="h-3 w-3 text-primary" /> QR Label
          </button>
          <button
            type="button"
            onClick={() => onShareCatalog?.(p)}
            className="inline-flex items-center gap-1 text-sky-700 hover:text-sky-900 dark:text-sky-300 dark:hover:text-white text-xs hover:underline font-medium"
            title="Share product profile, child variants, price list across Rent, Lease, Direct Sale & SFEMI with QR codes"
          >
            <Share2 className="h-3 w-3 text-sky-600 dark:text-sky-400" /> Share Catalog
          </button>
          <button
            type="button"
            onClick={() => onQuickEdit?.(p)}
            className="inline-flex items-center gap-1 text-primary text-xs hover:underline font-semibold cursor-pointer text-left"
            title="Quick edit this product, attributes and variants in a pop up window"
          >
            <Sparkles className="h-3 w-3 text-primary" /> PIM Editor (Pop-up)
          </button>
          <Link
            href={`/admin/pim/products/${p.id}/edit`}
            onClick={() => rememberProductsWorkspaceState({ tab: "pim", scrollY: window.scrollY })}
            className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white text-xs hover:underline font-medium"
            title="Open full page editor window"
          >
            Full Page Window <ExternalLink className="h-3 w-3" />
          </Link>
          <button
            type="button"
            onClick={() => onOpenPublishControl?.(p)}
            className="inline-flex items-center gap-1 text-violet-600 dark:text-violet-400 text-xs hover:underline font-semibold cursor-pointer text-left"
            title="Quickly control publish status and commercial channels in a pop up window"
          >
            Publish control (Pop-up) <Layers className="h-3 w-3" />
          </button>
          {p.code && (
            <Link
              href={`/admin/products?q=${encodeURIComponent(p.code)}`}
              className="inline-flex items-center gap-1 text-violet-600 dark:text-violet-400 text-xs hover:underline font-medium"
            >
              View Register <ChevronRight className="h-3 w-3" />
            </Link>
          )}
          {!isChild && p.is_published && (
            <Link
              href={`/admin/subscriptions/advance-emi/create?product_code=${encodeURIComponent(p.code)}`}
              className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 text-xs hover:underline font-medium"
            >
              <Star className="h-2.5 w-2.5" /> New Contract
            </Link>
          )}
        </div>
      </td>
    </tr>
  );
}

const PIM_PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const PIM_CHILD_PAGE_SIZE = 200;
const PRODUCTS_WORKSPACE_STATE_KEY = "admin-products-workspace-state";

type ProductsWorkspaceState = {
  tab: "subscription" | "pim" | "cost-stock" | "qr-trace" | "help";
  pimSearchInput: string;
  pimCat: number | "";
  pimPage: number;
  pimPageSize: number;
  scrollY: number;
};

function rememberProductsWorkspaceState(partial: Partial<ProductsWorkspaceState> = {}) {
  if (typeof window === "undefined") return;
  try {
    const current = JSON.parse(sessionStorage.getItem(PRODUCTS_WORKSPACE_STATE_KEY) || "{}") as Partial<ProductsWorkspaceState>;
    sessionStorage.setItem(PRODUCTS_WORKSPACE_STATE_KEY, JSON.stringify({ ...current, ...partial }));
  } catch { /* workspace restoration is best effort */ }
}

/** Every variant SKU of the given blueprints, following pages until all are loaded. */
async function fetchVariantSkus(parentIds: number[], inStock?: boolean, productType?: string): Promise<PimProduct[]> {
  if (parentIds.length === 0) return [];
  const all: PimProduct[] = [];
  for (let page = 1; ; page += 1) {
    const { results, count } = await pimService.getProducts({
      parent: parentIds,
      in_stock: inStock,
      product_type: productType,
      page,
      page_size: PIM_CHILD_PAGE_SIZE,
    });
    all.push(...results);
    if (results.length === 0 || all.length >= count) return all;
  }
}

function PimPager({
  page,
  numPages,
  pageSize,
  rangeText,
  loading,
  onPage,
  onPageSize,
}: {
  page: number;
  numPages: number;
  pageSize: number;
  rangeText: string;
  loading: boolean;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const btn = "rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground disabled:opacity-50 hover:bg-muted";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-muted-foreground">
      <span>{rangeText}</span>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs">
          Per page
          <select
            value={pageSize}
            onChange={(e) => onPageSize(Number(e.target.value))}
            className="rounded-lg border border-border bg-background px-2 py-1 text-sm text-foreground"
          >
            {PIM_PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <button type="button" className={btn} disabled={loading || page <= 1} onClick={() => onPage(1)}>First</button>
        <button type="button" className={btn} disabled={loading || page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <span className="px-2 tabular-nums">Page {page} of {numPages}</span>
        <button type="button" className={btn} disabled={loading || page >= numPages} onClick={() => onPage(page + 1)}>Next</button>
        <button type="button" className={btn} disabled={loading || page >= numPages} onClick={() => onPage(numPages)}>Last</button>
      </div>
    </div>
  );
}

function PimPanel({
  onSwitchTab,
  onSyncRegister,
  initialTypeFilter,
}: {
  onSwitchTab?: (tab: "subscription" | "pim" | "cost-stock" | "qr-trace" | "help") => void;
  onSyncRegister?: () => void;
  initialTypeFilter?: "ALL" | "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | "SERVICE";
} = {}) {
  const [pimProducts, setPimProducts] = useState<PimProduct[]>([]);
  const [pimCategories, setPimCategories] = useState<PimCategory[]>([]);
  const [pimLoading, setPimLoading] = useState(true);
  const [pimError, setPimError] = useState<string | null>(null);
  const [pimSearchInput, setPimSearchInput] = useState("");
  const [pimSearch, setPimSearch] = useState("");
  const [pimCat, setPimCat] = useState<number | "">("");
  const [pimPage, setPimPage] = useState(1);
  const [pimPageSize, setPimPageSize] = useState(PIM_PAGE_SIZE_OPTIONS[1]);
  const [blueprintTotal, setBlueprintTotal] = useState(0);
  const [treeSummary, setTreeSummary] = useState<PimTreeSummary | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());
  const [relinking, setRelinking] = useState(false);
  const [relinkResult, setRelinkResult] = useState<string | null>(null);
  const [selectedPimIds, setSelectedPimIds] = useState<Set<number>>(new Set());
  const [bulkPublishing, setBulkPublishing] = useState(false);
  const [bulkPublishResult, setBulkPublishResult] = useState<string | null>(null);
  const [togglingPimId, setTogglingPimId] = useState<number | null>(null);
  const [pimStockFilter, setPimStockFilter] = useState<"ALL" | "IN_STOCK" | "OUT_OF_STOCK">("ALL");
  const [pimTypeFilter, setPimTypeFilter] = useState<"ALL" | "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | "SERVICE">(
    initialTypeFilter ?? "ALL"
  );
  const [qrModalStockMode, setQrModalStockMode] = useState<boolean>(false);
  const [qrModalItem, setQrModalItem] = useState<QRLabelItem | null>(null);
  const [qrModalItems, setQrModalItems] = useState<QRLabelItem[] | null>(null);
  const [quickEditPimProduct, setQuickEditPimProduct] = useState<PimProduct | null>(null);
  const [publishControlProduct, setPublishControlProduct] = useState<PimProduct | null>(null);
  const [shareCatalogProducts, setShareCatalogProducts] = useState<PimProduct[] | null>(null);
  const [showShareCatalogModal, setShowShareCatalogModal] = useState<boolean>(false);
  const tableTopRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PRODUCTS_WORKSPACE_STATE_KEY) || "null") as Partial<ProductsWorkspaceState> | null;
      if (!saved) return;
      if (typeof saved.pimSearchInput === "string") setPimSearchInput(saved.pimSearchInput);
      if (typeof saved.pimCat === "number" || saved.pimCat === "") setPimCat(saved.pimCat);
      if (typeof saved.pimPage === "number") setPimPage(saved.pimPage);
      if (typeof saved.pimPageSize === "number" && PIM_PAGE_SIZE_OPTIONS.includes(saved.pimPageSize)) setPimPageSize(saved.pimPageSize);
      requestAnimationFrame(() => { if (typeof saved.scrollY === "number") window.scrollTo({ top: saved.scrollY, behavior: "instant" as ScrollBehavior }); });
    } catch { /* ignore malformed workspace state */ }
  }, []);

  useEffect(() => {
    return () => rememberProductsWorkspaceState({ tab: "pim", pimSearchInput, pimCat, pimPage, pimPageSize, scrollY: window.scrollY });
  }, [pimSearchInput, pimCat, pimPage, pimPageSize]);

  useEffect(() => {
    pimService.getCategories().then((cats) => setPimCategories(Array.isArray(cats) ? cats : []), () => {});
  }, []);

  // Wait for a pause in typing before searching, and restart from page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setPimSearch(pimSearchInput.trim());
      setPimPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [pimSearchInput]);

  // One server page of blueprints, plus every variant SKU of those blueprints.
  const loadPimProducts = useCallback(async () => {
    setPimLoading(true);
    setPimError(null);
    const inStockParam =
      pimStockFilter === "IN_STOCK" ? true : pimStockFilter === "OUT_OF_STOCK" ? false : undefined;
    const typeParam = pimTypeFilter === "ALL" ? undefined : pimTypeFilter;
    const filters = {
      search: pimSearch || undefined,
      category: pimCat || undefined,
      in_stock: inStockParam,
      product_type: typeParam,
    };
    try {
      const [blueprintPage, summary] = await Promise.all([
        pimService.getProducts({ ...filters, roots_only: true, page: pimPage, page_size: pimPageSize }),
        pimService.getTreeSummary(filters),
      ]);
      const skus = await fetchVariantSkus(blueprintPage.results.map((p) => p.id), inStockParam, typeParam);
      setPimProducts([...blueprintPage.results, ...skus]);
      setBlueprintTotal(blueprintPage.count);
      setTreeSummary(summary);
    } catch {
      setPimError("Could not load PIM products. Try again.");
    } finally {
      setPimLoading(false);
    }
  }, [pimSearch, pimCat, pimStockFilter, pimTypeFilter, pimPage, pimPageSize]);

  useEffect(() => { void loadPimProducts(); }, [loadPimProducts]);

  useEffect(() => {
    setSelectedPimIds(new Set());
  }, [pimSearch, pimCat, pimStockFilter, pimPage, pimPageSize]);

  const handleToggleSinglePublish = useCallback(async (product: PimProduct) => {
    setTogglingPimId(product.id);
    const nextPublished = !product.is_published;
    try {
      await pimService.bulkPublish({ product_ids: [product.id], published: nextPublished });
      setPimProducts((prev) =>
        prev.map((item) => (item.id === product.id ? { ...item, is_published: nextPublished } : item))
      );
      onSyncRegister?.();
    } catch (error) {
      setPimError(error instanceof Error ? error.message : "Publication toggle failed.");
    } finally {
      setTogglingPimId(null);
    }
  }, [onSyncRegister]);

  const handleWholesalePriceSave = useCallback(async (product: PimProduct, nextPrice: string | null) => {
    try {
      const updated = await pimService.updateProduct(product.id, { wholesale_price: nextPrice });
      setPimProducts((prev) =>
        prev.map((item) =>
          item.id === product.id ? { ...item, wholesale_price: updated.wholesale_price ?? nextPrice } : item
        )
      );
      onSyncRegister?.();
    } catch (error) {
      setPimError(error instanceof Error ? error.message : "Failed to update wholesale price.");
      throw error;
    }
  }, [onSyncRegister]);

  const handleProductMediaUpdated = useCallback(async (productId: number) => {
    try {
      const fresh = await pimService.getProduct(productId);
      const relatedParentId = fresh.parent_id || fresh.id;
      const inStockParam =
        pimStockFilter === "IN_STOCK" ? true : pimStockFilter === "OUT_OF_STOCK" ? false : undefined;
      const typeParam = pimTypeFilter === "ALL" ? undefined : pimTypeFilter;

      const [parentFresh, freshChildren] = await Promise.all([
        fresh.parent_id ? pimService.getProduct(fresh.parent_id) : Promise.resolve(fresh),
        fetchVariantSkus([relatedParentId], inStockParam, typeParam),
      ]);

      const updatedById = new Map<number, PimProduct>();
      updatedById.set(parentFresh.id, parentFresh);
      updatedById.set(fresh.id, fresh);
      for (const child of freshChildren) {
        updatedById.set(child.id, child);
      }

      setPimProducts((prev) =>
        prev.map((item) => {
          const next = updatedById.get(item.id);
          if (!next) return item;
          return {
            ...item,
            image: next.image,
            variant_id: next.variant_id,
            media_items: next.media_items,
          };
        })
      );
      onSyncRegister?.();
    } catch {
      void loadPimProducts();
    }
  }, [loadPimProducts, onSyncRegister, pimStockFilter, pimTypeFilter]);

  const handleBulkPublish = useCallback(async (published: boolean) => {
    const ids = Array.from(selectedPimIds);
    if (!ids.length) return;
    setBulkPublishing(true);
    setBulkPublishResult(null);
    try {
      const result = await pimService.bulkPublish({ product_ids: ids, published });
      setBulkPublishResult(`${result.affected_products} product records ${published ? "published" : "hidden"} from the public catalogue.`);
      setSelectedPimIds(new Set());
      await loadPimProducts();
      onSyncRegister?.();
    } catch (error) {
      setBulkPublishResult(error instanceof Error ? error.message : "Bulk publication update failed.");
    } finally {
      setBulkPublishing(false);
    }
  }, [loadPimProducts, onSyncRegister, selectedPimIds]);

  const handleRelink = useCallback(async () => {
    setRelinking(true);
    setRelinkResult(null);
    try {
      const [relink, repair] = await Promise.all([
        pimService.relinkParents(),
        pimService.repairVariantCategories(),
      ]);
      const parts = [relink.message];
      if (repair.count > 0) parts.push(repair.message);
      setRelinkResult(parts.join(" · "));
      loadPimProducts();
      onSyncRegister?.();
    } catch {
      setRelinkResult("Relink failed");
    } finally {
      setRelinking(false);
    }
  }, [loadPimProducts, onSyncRegister]);

  const displayedProducts = useMemo(() => {
    if (pimStockFilter === "IN_STOCK") {
      return pimProducts.filter((p) => (p.current_stock_qty ?? 0) > 0);
    }
    if (pimStockFilter === "OUT_OF_STOCK") {
      return pimProducts.filter((p) => (p.current_stock_qty ?? 0) <= 0);
    }
    return pimProducts;
  }, [pimProducts, pimStockFilter]);

  const { roots, orphanChildren } = useMemo(() => buildPimTree(displayedProducts), [displayedProducts]);
  const visibleRootIds = useMemo(() => roots.map((node) => node.product.id), [roots]);
  const allVisibleRootsSelected = visibleRootIds.length > 0 && visibleRootIds.every((id) => selectedPimIds.has(id));

  // Compute all in-stock leaf products on this page and total label copies
  const { allInStockProducts, totalInStockLabels } = useMemo(() => {
    const list: PimProduct[] = [];
    for (const node of roots) {
      if (node.children.length > 0) {
        const inStockChildren = node.children.filter((c) => (c.current_stock_qty ?? 0) > 0);
        if (inStockChildren.length > 0) {
          list.push(...inStockChildren);
        } else if ((node.product.current_stock_qty ?? 0) > 0) {
          list.push(node.product);
        }
      } else if ((node.product.current_stock_qty ?? 0) > 0) {
        list.push(node.product);
      }
    }
    for (const orphan of orphanChildren) {
      if ((orphan.current_stock_qty ?? 0) > 0) {
        list.push(orphan);
      }
    }
    const totalLabels = list.reduce((sum, p) => sum + Math.max(0, p.current_stock_qty ?? 0), 0);
    return { allInStockProducts: list, totalInStockLabels: totalLabels };
  }, [roots, orphanChildren]);

  const selectedProducts = useMemo(() => {
    return pimProducts.filter((p) => selectedPimIds.has(p.id));
  }, [pimProducts, selectedPimIds]);

  const selectedTotalStock = useMemo(() => {
    return selectedProducts.reduce((sum, p) => sum + Math.max(0, p.current_stock_qty ?? 0), 0);
  }, [selectedProducts]);

  const toggleExpand = useCallback((id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const pimNumPages = Math.max(1, Math.ceil(blueprintTotal / pimPageSize));
  const rangeText = blueprintTotal
    ? `Blueprints ${(pimPage - 1) * pimPageSize + 1}–${Math.min(pimPage * pimPageSize, blueprintTotal)} of ${blueprintTotal}`
    : "No blueprints";
  const goToPage = (next: number) => {
    setPimPage(Math.min(Math.max(next, 1), pimNumPages));
    tableTopRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const changePimPageSize = (size: number) => {
    setPimPageSize(size);
    setPimPage(1);
  };
  const pagerProps = {
    page: pimPage,
    numPages: pimNumPages,
    pageSize: pimPageSize,
    rangeText,
    loading: pimLoading,
    onPage: goToPage,
    onPageSize: changePimPageSize,
  };

  return (
    <div className="space-y-4">
      {/* PIM header */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div className="flex gap-4 flex-wrap">
          {[
            { label: "Blueprints", value: treeSummary?.blueprints ?? 0 },
            { label: "Variant SKUs", value: treeSummary?.variant_skus ?? 0 },
            { label: "Published", value: treeSummary?.published ?? 0 },
            { label: "Draft", value: treeSummary?.draft ?? 0 },
          ].map((m) => (
            <div key={m.label} className="rounded-xl border bg-background px-4 py-2.5 min-w-22.5">
              <div className="text-lg font-bold tabular-nums">{m.value}</div>
              <div className="text-xs text-muted-foreground">{m.label}</div>
            </div>
          ))}
        </div>

        {/* Quick access to Item Cost & Finished Goods Stock Tracker */}
        <div className="w-full rounded-xl border border-sky-200 bg-sky-50 dark:border-sky-900/40 dark:bg-sky-950/20 px-4 py-2.5 text-xs text-sky-800 dark:text-sky-200 flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Boxes className="h-4 w-4 text-sky-600 shrink-0" />
            <span>
              <strong>Item Cost, Stock &amp; FG Bundle Tracker:</strong> View all items purchase list, stock availability (In Hand, Low Stock, Out of Stock), manufacture final prices, and track finished goods accessories (Free / Included vs Excluded add-on).
            </span>
          </div>
          {onSwitchTab && (
            <button
              type="button"
              onClick={() => onSwitchTab("cost-stock")}
              className="px-3 py-1 rounded-lg bg-sky-600 text-white font-medium hover:bg-sky-700 transition shrink-0"
            >
              Open Cost &amp; Stock View →
            </button>
          )}
        </div>
        <div className="flex gap-2 items-center flex-wrap">
          {relinkResult && (
            <span className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-lg px-2 py-1">{relinkResult}</span>
          )}
          <button
            type="button"
            onClick={handleRelink}
            disabled={relinking}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
          >
            <GitBranch className="h-4 w-4" />
            {relinking ? "Relinking…" : "Relink Orphans"}
          </button>
          {bulkPublishResult && (
            <span className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-lg px-2 py-1">{bulkPublishResult}</span>
          )}
          {selectedPimIds.size > 0 && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (selectedProducts.length > 0) {
                    setQrModalItems(selectedProducts.map(pimProductToQRLabel));
                    setQrModalItem(null);
                    setQrModalStockMode(selectedTotalStock > 0);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary text-primary-foreground px-3 py-2 text-sm hover:opacity-90 font-medium shadow-sm"
                title="Print or download Showroom QR codes for selected products (with physical stock multiplier option)"
              >
                <QrCode className="h-4 w-4" />
                Bulk QR Labels ({selectedPimIds.size}{selectedTotalStock > 0 ? ` · ${selectedTotalStock} QRs` : ""})
              </button>
              <button
                type="button"
                onClick={() => {
                  if (selectedProducts.length > 0) {
                    setShareCatalogProducts(selectedProducts);
                    setShowShareCatalogModal(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-300 bg-sky-50 dark:bg-sky-950/40 dark:border-sky-800 text-sky-800 dark:text-sky-300 px-3 py-2 text-sm hover:bg-sky-100 dark:hover:bg-sky-900/50 font-medium shadow-2xs"
                title="Share or print multi-scheme catalog (Rent, Lease, Direct Sale, SFEMI) with price variations & QR codes"
              >
                <Share2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                Share / Print ({selectedPimIds.size})
              </button>
              <button
                type="button"
                onClick={() => void handleBulkPublish(true)}
                disabled={bulkPublishing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 text-white px-3 py-2 text-sm hover:bg-emerald-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                {bulkPublishing ? "Updating…" : `Publish selected (${selectedPimIds.size})`}
              </button>
              <button
                type="button"
                onClick={() => void handleBulkPublish(false)}
                disabled={bulkPublishing}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 text-amber-800 px-3 py-2 text-sm hover:bg-amber-50 disabled:opacity-50"
              >
                <X className="h-4 w-4" />
                Hide selected
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              if (allInStockProducts.length > 0) {
                setQrModalItems(allInStockProducts.map(pimProductToQRLabel));
                setQrModalItem(null);
                setQrModalStockMode(true);
              }
            }}
            disabled={allInStockProducts.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 px-3 py-2 text-sm hover:bg-emerald-100 dark:hover:bg-emerald-900/40 disabled:opacity-50 font-medium shadow-2xs"
            title="Bulk print QR labels for only physical stock items: if product A has 5 units in stock, prints 5 QR labels"
          >
            <Boxes className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            Print In-Stock QRs ({allInStockProducts.length} prods · {totalInStockLabels} labels)
          </button>
          <button
            type="button"
            onClick={() => {
              const list = roots.map((n) => n.product);
              if (list.length > 0) {
                setQrModalItems(list.map(pimProductToQRLabel));
                setQrModalItem(null);
                setQrModalStockMode(false);
              }
            }}
            disabled={roots.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
            title="Bulk print or download Showroom QR codes for all products visible on this page"
          >
            <QrCode className="h-4 w-4" />
            Print Page QRs ({roots.length})
          </button>
          <button
            type="button"
            onClick={() => {
              const list = roots.map((n) => n.product);
              if (list.length > 0) {
                setShareCatalogProducts(list);
                setShowShareCatalogModal(true);
              }
            }}
            disabled={roots.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/60 dark:bg-sky-950/30 dark:border-sky-800 text-sky-800 dark:text-sky-300 px-3 py-2 text-sm hover:bg-sky-100 dark:hover:bg-sky-900/40 font-medium shadow-2xs disabled:opacity-50"
            title="Share or print full page catalog & price list across all schemes with QR codes"
          >
            <Share2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
            Share / Print Page ({roots.length})
          </button>
          <button
            type="button"
            onClick={() => loadPimProducts()}
            disabled={pimLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${pimLoading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <Link href="/admin/pim/categories" className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm hover:bg-muted">
            Categories
          </Link>
          <Link href="/admin/pim/products" className="inline-flex items-center gap-1.5 rounded-xl bg-primary text-primary-foreground px-3 py-2 text-sm hover:opacity-90">
            <Layers className="h-4 w-4" /> Full PIM
          </Link>
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-3 flex-wrap items-center">
        <div className="relative flex-1 min-w-45">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            className="w-full pl-9 pr-3 py-2 text-sm border rounded-xl bg-background"
            placeholder="Search blueprints or SKU codes…"
            value={pimSearchInput}
            onChange={(e) => setPimSearchInput(e.target.value)}
          />
        </div>
        <select
          className="px-3 py-2 text-sm border rounded-xl bg-background font-medium"
          value={pimCat}
          onChange={(e) => {
            setPimCat(e.target.value ? Number(e.target.value) : "");
            setPimPage(1);
          }}
        >
          <option value="">All Categories</option>
          {pimTypeFilter === "ALL" ? (
            <>
              {pimCategories.filter(c => c.product_type === "FINISHED_GOOD").length > 0 && (
                <optgroup label="Finished Goods">
                  {pimCategories.filter(c => c.product_type === "FINISHED_GOOD").map((c) => (
                    <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                  ))}
                </optgroup>
              )}
              {pimCategories.filter(c => c.product_type === "ACCESSORY").length > 0 && (
                <optgroup label="Accessories">
                  {pimCategories.filter(c => c.product_type === "ACCESSORY").map((c) => (
                    <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                  ))}
                </optgroup>
              )}
              {pimCategories.filter(c => c.product_type === "RAW_MATERIAL").length > 0 && (
                <optgroup label="Raw Materials">
                  {pimCategories.filter(c => c.product_type === "RAW_MATERIAL").map((c) => (
                    <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                  ))}
                </optgroup>
              )}
              {pimCategories.filter(c => c.product_type === "SERVICE").length > 0 && (
                <optgroup label="Services">
                  {pimCategories.filter(c => c.product_type === "SERVICE").map((c) => (
                    <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                  ))}
                </optgroup>
              )}
              {pimCategories.filter(c => !["FINISHED_GOOD", "ACCESSORY", "RAW_MATERIAL", "SERVICE"].includes(c.product_type || "")).map((c) => (
                <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
              ))}
            </>
          ) : (
            pimCategories
              .filter(c => c.product_type === pimTypeFilter || c.product_type === "ALL" || (!c.product_type && pimTypeFilter === "FINISHED_GOOD"))
              .map((c) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)
          )}
        </select>
        {/* Stock Filter Pills */}
        <div className="flex items-center gap-1 rounded-xl border border-border bg-background p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => { setPimStockFilter("ALL"); setPimPage(1); }}
            className={`px-2.5 py-1.5 rounded-lg transition ${
              pimStockFilter === "ALL"
                ? "bg-muted text-foreground font-semibold shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            All Stock
          </button>
          <button
            type="button"
            onClick={() => { setPimStockFilter("IN_STOCK"); setPimPage(1); }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg transition ${
              pimStockFilter === "IN_STOCK"
                ? "bg-emerald-600 text-white font-semibold shadow-2xs"
                : "text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
            }`}
            title="Filter to show only products that have physical stock > 0"
          >
            <Boxes className="h-3.5 w-3.5" />
            In Stock Only
          </button>
          <button
            type="button"
            onClick={() => { setPimStockFilter("OUT_OF_STOCK"); setPimPage(1); }}
            className={`px-2.5 py-1.5 rounded-lg transition ${
              pimStockFilter === "OUT_OF_STOCK"
                ? "bg-muted text-foreground font-semibold shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Out of Stock
          </button>
        </div>

        {/* Classification / Product Type Filter Pills */}
        <div className="flex items-center gap-1 rounded-xl border border-border bg-background p-1 text-xs font-medium flex-wrap">
          <button
            type="button"
            onClick={() => { setPimTypeFilter("ALL"); setPimPage(1); }}
            className={`px-2.5 py-1.5 rounded-lg transition ${
              pimTypeFilter === "ALL"
                ? "bg-muted text-foreground font-semibold shadow-2xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            All Types
          </button>
          <button
            type="button"
            onClick={() => { setPimTypeFilter("FINISHED_GOOD"); setPimPage(1); }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg transition ${
              pimTypeFilter === "FINISHED_GOOD"
                ? "bg-blue-600 text-white font-semibold shadow-2xs"
                : "text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30"
            }`}
            title="Finished Good: Furniture & retail products"
          >
            <Box className="h-3.5 w-3.5" />
            Finished Goods
          </button>
          <button
            type="button"
            onClick={() => { setPimTypeFilter("ACCESSORY"); setPimPage(1); }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg transition ${
              pimTypeFilter === "ACCESSORY"
                ? "bg-purple-600 text-white font-semibold shadow-2xs"
                : "text-purple-700 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/30"
            }`}
            title="Accessory: Fittings, cushions, commercial plyboard, hardware"
          >
            <Puzzle className="h-3.5 w-3.5" />
            Accessories
          </button>
          <button
            type="button"
            onClick={() => { setPimTypeFilter("RAW_MATERIAL"); setPimPage(1); }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg transition ${
              pimTypeFilter === "RAW_MATERIAL"
                ? "bg-amber-600 text-white font-semibold shadow-2xs"
                : "text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30"
            }`}
            title="Raw Material: Timber, fabric, foam, screws, adhesive"
          >
            <Factory className="h-3.5 w-3.5" />
            Raw Materials
          </button>
          <button
            type="button"
            onClick={() => { setPimTypeFilter("SERVICE"); setPimPage(1); }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg transition ${
              pimTypeFilter === "SERVICE"
                ? "bg-teal-600 text-white font-semibold shadow-2xs"
                : "text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/30"
            }`}
            title="Service: Labor, assembly, polishing, delivery charge"
          >
            <Wrench className="h-3.5 w-3.5" />
            Services
          </button>
        </div>
      </div>

      <div ref={tableTopRef} className="scroll-mt-24">
        <PimPager {...pagerProps} />
      </div>

      {/* PIM product hierarchical table */}
      <div className="rounded-xl border border-border bg-card overflow-x-auto">
        {pimError ? (
          <div className="p-8 text-center text-sm text-red-600">{pimError}</div>
        ) : pimLoading ? (
          <div className="p-8 text-center text-sm text-muted-foreground">Loading PIM products…</div>
        ) : pimProducts.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            No PIM products found. Base products can be synced to PIM from the main register.
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                  <input
                    type="checkbox"
                    aria-label="Select all visible products"
                    checked={allVisibleRootsSelected}
                    onChange={(event) => setSelectedPimIds(event.target.checked ? new Set(visibleRootIds) : new Set())}
                    className="h-4 w-4 rounded border-border"
                  />
                  <span className="ml-2">Code</span>
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">Name / Type</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">Category</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground">Retail / Base</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-indigo-700 dark:text-indigo-300">Wholesale (B2B)</th>
                <th className="px-4 py-3 text-center text-xs font-medium text-muted-foreground">Physical Stock</th>
                <th className="px-4 py-3 text-center text-xs font-medium text-muted-foreground">SKUs</th>
                <th className="px-4 py-3 text-center text-xs font-medium text-muted-foreground">Status</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {roots.map((node) => {
                const isExpanded = expandedIds.has(node.product.id);
                return (
                  <Fragment key={node.product.id}>
                    <PimProductRow
                      p={node.product}
                      expanded={isExpanded}
                      childCount={node.children.length}
                      onToggle={() => toggleExpand(node.product.id)}
                      selected={selectedPimIds.has(node.product.id)}
                      onSelect={(selected) => setSelectedPimIds((current) => {
                        const next = new Set(current);
                        if (selected) next.add(node.product.id); else next.delete(node.product.id);
                        return next;
                      })}
                      togglingId={togglingPimId}
                      onTogglePublish={handleToggleSinglePublish}
                      onPrintQR={(prod) => {
                        setQrModalItem(pimProductToQRLabel(prod));
                        setQrModalItems(null);
                        setQrModalStockMode((prod.current_stock_qty ?? 0) > 0);
                      }}
                      onShareCatalog={(prod) => {
                        setShareCatalogProducts([prod]);
                        setShowShareCatalogModal(true);
                      }}
                      onQuickEdit={(prod) => setQuickEditPimProduct(prod)}
                      onOpenPublishControl={(prod) => setPublishControlProduct(prod)}
                      onWholesalePriceSave={handleWholesalePriceSave}
                      onMediaUpdated={handleProductMediaUpdated}
                    />
                    {isExpanded && node.children.map((child) => (
                      <PimProductRow
                        key={child.id}
                        p={child}
                        isChild
                        selected={selectedPimIds.has(child.id)}
                        onSelect={(selected) => setSelectedPimIds((current) => {
                          const next = new Set(current);
                          if (selected) next.add(child.id); else next.delete(child.id);
                          return next;
                        })}
                        togglingId={togglingPimId}
                        onTogglePublish={handleToggleSinglePublish}
                        onPrintQR={(prod) => {
                          setQrModalItem(pimProductToQRLabel(prod));
                          setQrModalItems(null);
                          setQrModalStockMode((prod.current_stock_qty ?? 0) > 0);
                        }}
                        onShareCatalog={(prod) => {
                          setShareCatalogProducts([prod]);
                          setShowShareCatalogModal(true);
                        }}
                        onQuickEdit={(prod) => setQuickEditPimProduct(prod)}
                        onOpenPublishControl={(prod) => setPublishControlProduct(prod)}
                        onWholesalePriceSave={handleWholesalePriceSave}
                        onMediaUpdated={handleProductMediaUpdated}
                      />
                    ))}
                  </Fragment>
                );
              })}
              {/* Orphan children — parent filtered out but child visible */}
              {orphanChildren.map((p) => (
                <PimProductRow
                  key={p.id}
                  p={p}
                  isChild
                  selected={selectedPimIds.has(p.id)}
                  onSelect={(selected) => setSelectedPimIds((current) => {
                    const next = new Set(current);
                    if (selected) next.add(p.id); else next.delete(p.id);
                    return next;
                  })}
                  togglingId={togglingPimId}
                  onTogglePublish={handleToggleSinglePublish}
                  onPrintQR={(prod) => {
                    setQrModalItem(pimProductToQRLabel(prod));
                    setQrModalItems(null);
                    setQrModalStockMode((prod.current_stock_qty ?? 0) > 0);
                  }}
                  onShareCatalog={(prod) => {
                    setShareCatalogProducts([prod]);
                    setShowShareCatalogModal(true);
                  }}
                  onQuickEdit={(prod) => setQuickEditPimProduct(prod)}
                  onOpenPublishControl={(prod) => setPublishControlProduct(prod)}
                  onWholesalePriceSave={handleWholesalePriceSave}
                  onMediaUpdated={handleProductMediaUpdated}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>

      <PimPager {...pagerProps} />

      {(qrModalItem || (qrModalItems && qrModalItems.length > 0)) && (
        <QRLabelPrintModal
          item={qrModalItem}
          items={qrModalItems ?? undefined}
          initialStockMode={qrModalStockMode}
          onClose={() => {
            setQrModalItem(null);
            setQrModalItems(null);
            setQrModalStockMode(false);
          }}
        />
      )}

      {quickEditPimProduct && (
        <PimQuickEditModal
          productId={quickEditPimProduct.parent_id || quickEditPimProduct.id}
          initialProduct={quickEditPimProduct}
          onClose={() => setQuickEditPimProduct(null)}
          onSaved={() => {
            void loadPimProducts();
            onSyncRegister?.();
          }}
        />
      )}

      {publishControlProduct && (
        <PimVariantPublishControlModal
          productId={publishControlProduct.parent_id || publishControlProduct.id}
          initialProduct={publishControlProduct}
          onClose={() => setPublishControlProduct(null)}
          onSaved={(controlData) => {
            // Optimistically update both base and variant is_published statuses in pimProducts state immediately
            setPimProducts((prev) =>
              prev.map((item) => {
                if (item.id === controlData.base.id) {
                  return {
                    ...item,
                    is_published: controlData.base.is_published,
                    base_price: controlData.base.base_price ?? "",
                  };
                }
                const variantMatch = controlData.variants.find((v) => v.id === item.id);
                if (variantMatch) {
                  return {
                    ...item,
                    is_published: variantMatch.is_published,
                  };
                }
                return item;
              })
            );
            void loadPimProducts();
            onSyncRegister?.();
          }}
          onOpenPimEditor={(prodId) => {
            setPublishControlProduct(null);
            const found = pimProducts.find((p) => p.id === prodId);
            setQuickEditPimProduct(found || ({ id: prodId } as PimProduct));
          }}
        />
      )}

      {showShareCatalogModal && (
        <ProductCatalogShareModal
          isOpen={showShareCatalogModal}
          onClose={() => {
            setShowShareCatalogModal(false);
            setShareCatalogProducts(null);
          }}
          selectedProducts={shareCatalogProducts || []}
          allPimProducts={pimProducts}
        />
      )}

      <div className="rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-900/10 dark:border-blue-800 px-4 py-3 text-xs text-blue-700 dark:text-blue-300 flex items-start gap-3">
        <Layers className="h-4 w-4 shrink-0 mt-0.5" />
        <div>
          <strong>Blueprint</strong> = base product with attribute schema and variant generator.
          <strong className="ml-1">Variant SKUs</strong> inherit the base product&apos;s category and are managed from the base product&apos;s PIM editor.
          Publish a blueprint to unlock all operations (subscription, direct sale, rent, lease).
          <span className="ml-2">· Click <ChevronRight className="inline h-3 w-3" /> to expand variant SKUs inline.</span>
        </div>
      </div>
    </div>
  );
}

export default function AdminProductsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openWorkflow } = useWorkflowLauncher();
  const [activeTab, setActiveTab] = useState<"subscription" | "pim" | "cost-stock" | "qr-trace" | "help">(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === "help") return "help";
    if (tabParam === "qr-trace" || tabParam === "qr" || tabParam === "trace") return "qr-trace";
    if (tabParam === "cost-stock" || tabParam === "purchase-tracking" || tabParam === "stock" || tabParam === "valuation") return "cost-stock";
    return tabParam === "pim" ? "pim" : "subscription";
  });
  useEffect(() => {
    if (searchParams.get("tab")) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(PRODUCTS_WORKSPACE_STATE_KEY) || "null") as Partial<ProductsWorkspaceState> | null;
      if (saved?.tab === "pim" || saved?.tab === "help" || saved?.tab === "cost-stock" || saved?.tab === "qr-trace") setActiveTab(saved.tab);
    } catch { /* ignore malformed workspace state */ }
  }, [searchParams]);
  const [catalogOptions, setCatalogOptions] = useState<ProductCatalogOptions>(() => emptyCatalogOptions());
  const [showAdvanced, setShowAdvanced] = useState(false);
  // Subscription products: hide variant SKUs by default (they're managed via PIM base product)
  const [showVariantSkus, setShowVariantSkus] = useState(false);

  // Filters live in URL — read them on mount and sync on change
  const [filters, setFilters] = useState<FilterState>(() => filtersFromParams(searchParams));
  const [queryInput, setQueryInput] = useState(() => searchParams.get("q") ?? "");
  const [page, setPage] = useState(() => Number(searchParams.get("page") ?? 1));
  const [pageSize, setPageSize] = useState(() => {
    const ps = Number(searchParams.get("page_size") ?? 50);
    return PAGE_SIZE_OPTIONS.includes(ps) ? ps : 50;
  });
  const [subQRItems, setSubQRItems] = useState<QRLabelItem[] | null>(null);
  const [subQRItem, setSubQRItem] = useState<QRLabelItem | null>(null);

  // Keep URL in sync with state
  const syncUrl = useCallback((nextFilters: FilterState, nextPage: number, nextPageSize: number) => {
    const params = filtersToParams(nextFilters, nextPage, nextPageSize);
    const qs = params.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  }, [router, pathname]);

  // Load catalog options once
  useEffect(() => {
    getProductCatalogOptions()
      .then(setCatalogOptions)
      .catch(() => {/* non-fatal */});
  }, []);

  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["productRegister", filters, page, pageSize, showVariantSkus],
    queryFn: () => listProductRegister({
      q: filters.q || undefined,
      category: filters.category || undefined,
      subcategory: filters.subcategory || undefined,
      item_type: filters.item_type || undefined,
      stock_type: filters.stock_type || undefined,
      readiness: filters.readiness || undefined,
      capability: filters.capability || undefined,
      active: filters.active || undefined,
      inventory: filters.inventory || undefined,
      image_status: filters.image_status || undefined,
      exclude_variant_skus: showVariantSkus ? "false" : "true",
      page,
      page_size: pageSize,
    })
  });

  const handleSyncRegister = useCallback(() => {
    void query.refetch();
    void queryClient.invalidateQueries({ queryKey: ["productRegister"] });
  }, [query, queryClient]);

  const payload = query.data || emptyPage();
  const loading = query.isLoading;
  const refreshing = query.isFetching && !query.isLoading;
  const error = query.error ? (query.error as Error).message : null;
  const loadPage = useCallback(async () => { await query.refetch(); }, [query]);

  const rows = payload.results;
  const summary = payload.summary;

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = { ...filters, q: queryInput.trim() };
    setPage(1);
    setFilters(next);
    syncUrl(next, 1, pageSize);
  }

  function changeFilter(key: keyof FilterState, value: string) {
    const next = { ...filters, [key]: value };
    setPage(1);
    setFilters(next);
    syncUrl(next, 1, pageSize);
  }

  function resetFilters() {
    const blank: FilterState = { q: "", category: "", subcategory: "", item_type: "", stock_type: "", readiness: "", capability: "", active: "", inventory: "", image_status: "" };
    setQueryInput("");
    setPage(1);
    setFilters(blank);
    syncUrl(blank, 1, pageSize);
  }

  function changePage(next: number) {
    setPage(next);
    syncUrl(filters, next, pageSize);
  }

  function changePageSize(next: number) {
    setPage(1);
    setPageSize(next);
    syncUrl(filters, 1, next);
  }

  // Subcategory options filtered by selected category
  const subcategoryOptions = useMemo(() => {
    if (!filters.category) return catalogOptions.subcategories;
    return catalogOptions.subcategories.filter(s => s.category_name === filters.category);
  }, [catalogOptions.subcategories, filters.category]);

  const exportRows = useMemo(() => rows.map((row) => ({
    id: row.id,
    name: row.name,
    product_code: row.product_code ?? "",
    sku: row.sku ?? "",
    item_type: row.item_type ?? "",
    stock_type: row.stock_type ?? "",
    unit_of_measure: row.unit_of_measure ?? "",
    category: row.category ?? row.category_master_name ?? "",
    subcategory: row.subcategory ?? row.subcategory_master_name ?? "",
    base_price: row.base_price ?? "",
    image_status: row.image ? "AVAILABLE" : "NOT_PROVIDED",
    inventory_ready: row.inventory_ready ? "YES" : "NO",
    created_at: row.created_at ?? "",
  })), [rows]);

  const columns = useMemo<Column<ProductRecord>[]>(() => [
    {
      key: "name",
      title: "Product",
      sortable: true,
      render: (row) => (
        <div className="flex items-start gap-2.5 min-w-50">
          {row.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={row.image}
              alt={row.name}
              loading="lazy"
              className="h-10 w-10 shrink-0 rounded-lg border border-border object-cover bg-muted/20"
            />
          ) : null}
          <div className="space-y-1.5 min-w-0">
            <div className="font-semibold text-foreground leading-tight">{row.name}</div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
              <span className="font-mono">{row.product_code ?? `#${row.id}`}</span>
              {row.sku && <><span>·</span><span className="font-mono">SKU {row.sku}</span></>}
            </div>
          <div className="flex flex-wrap gap-1 mt-0.5">
            <ItemTypeBadge value={row.item_type} />
            <StockTypeBadge value={row.stock_type} />
          </div>
          <div className="flex items-center gap-2 pt-0.5">
            <Link
              href={`/admin/products/${row.id}/timeline`}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/5 px-1.5 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary/10"
            >
              <History className="h-2.5 w-2.5" /> Timeline &amp; P&amp;L Sheet
            </Link>
            <span className="text-[10px] text-muted-foreground/60">{formatDateTime(row.created_at)}</span>
          </div>
          </div>
        </div>
      ),
    },
    {
      key: "category",
      title: "Category",
      render: (row) => (
        <div className="space-y-1 min-w-32.5">
          <div className="text-sm font-medium">{label(row.category || row.category_master_name, "—")}</div>
          {(row.subcategory || row.subcategory_master_name) && (
            <div className="text-xs text-muted-foreground">{label(row.subcategory || row.subcategory_master_name, "")}</div>
          )}
          <div className="text-xs text-muted-foreground">{row.unit_of_measure || "PCS"}</div>
          {row.description ? (
            <div className="text-[10px] text-muted-foreground/70 max-w-40 truncate">
              {row.description.slice(0, 60)}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: "base_price",
      title: "Price",
      align: "right",
      sortable: true,
      sortAccessor: (row) => Number(row.base_price || 0),
      render: (row) => (
        <div className="text-right space-y-0.5 min-w-22.5">
          <div className="font-bold text-foreground">{formatRupee(row.base_price)}</div>
          {row.hsn_sac_code ? <div className="text-[10px] text-muted-foreground">HSN {row.hsn_sac_code}</div> : null}
          {row.gst_rate != null ? <div className="text-[10px] text-muted-foreground">GST {row.gst_rate}%</div> : null}
        </div>
      ),
    },
    {
      key: "capabilities",
      title: "Modes",
      render: (row) => (
        <div className="flex flex-col gap-1 min-w-22.5">
          {[
            { label: "EMI", ok: row.is_emi_enabled !== false },
            { label: "Direct", ok: row.is_direct_sale_enabled !== false },
            { label: "Rent", ok: Boolean(row.is_rent_enabled) },
            { label: "Lease", ok: Boolean(row.is_lease_enabled) },
          ].map(({ label: lbl, ok }) => (
            <div key={lbl} className="flex items-center gap-1.5">
              {ok
                ? <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
                : <AlertCircle className="h-3 w-3 text-muted-foreground/40 shrink-0" />}
              <span className={`text-xs ${ok ? "text-foreground font-medium" : "text-muted-foreground/50"}`}>{lbl}</span>
            </div>
          ))}
        </div>
      ),
    },
    {
      key: "readiness",
      title: "Readiness",
      render: (row) => (
        <div className="space-y-1.5 min-w-32.5">
          <div className="flex items-center gap-1.5">
            {row.inventory_ready
              ? <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
              : <AlertCircle className="h-3 w-3 text-amber-500 shrink-0" />}
            <span className="text-xs">{row.inventory_ready ? "Inventory ready" : "Stock pending"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {row.image
              ? <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
              : <AlertCircle className="h-3 w-3 text-muted-foreground/40 shrink-0" />}
            <span className={`text-xs ${row.image ? "" : "text-muted-foreground/50"}`}>{row.image ? "Image ✓" : "No image"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {row.sku
              ? <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
              : <AlertCircle className="h-3 w-3 text-muted-foreground/40 shrink-0" />}
            <span className={`text-xs font-mono ${row.sku ? "" : "text-muted-foreground/50"}`}>{row.sku || "SKU pending"}</span>
          </div>
        </div>
      ),
    },
  ], []);

  const rangeText = payload.count ? `${payload.range_start}–${payload.range_end} of ${payload.count}` : "0 products";
  const filterCount = activeFilterCount(filters);

  return (
    <ERPPageShell
      eyebrow="Products"
      title="Products & Blueprints"
      subtitle="Product Register for all operations — create blueprints in PIM, publish to unlock subscriptions, inventory, and sales. Filters are URL-cached."
      breadcrumbs={[{ label: "Admin", href: "/admin" }, { label: "Products" }]}
      actions={[
        { onClick: () => openWorkflow("admin.createProduct"), label: "+ Create Product (Drawer)", variant: "primary" },
        { href: "/admin/inventory/service-catalog", label: "Service Catalog", variant: "secondary" },
        { href: "/admin/products/timeline", label: "Timeline & P&L Matrix", variant: "secondary" },
        { href: "/admin/products/create", label: "Create Product (Page)", variant: "secondary" },
        { href: "/admin/products/masters", label: "Manage Masters", variant: "secondary" },
        { onClick: () => setActiveTab("cost-stock"), label: "Item Cost & Stock", variant: "secondary" },
        { onClick: () => setActiveTab("help"), label: "PIM Guide", variant: "secondary" },
        { href: "/admin/subscriptions/advance-emi/create", label: "Create Subscription", variant: "secondary" },
      ]}
      stats={[
        { label: "Total Products", value: payload.catalog_total_count || payload.count },
        { label: "Filtered", value: payload.count },
        { label: "Inventory Ready", value: summary.inventory_ready, tone: summary.inventory_ready ? "success" : "warning" },
        { label: "Image Missing", value: summary.image_missing, tone: summary.image_missing ? "warning" : "success" },
      ]}
      statusBadge={{ label: "Admin Workspace", tone: "info" }}
    >
      <div className="space-y-6">
        <ERPMetricStrip metrics={[
          { label: "Total products", value: payload.catalog_total_count || payload.count, detail: `${rangeText} visible` },
          { label: "Total base value", value: formatRupee(summary.total_base_value), detail: "Filtered product value" },
          { label: "Inventory ready", value: summary.inventory_ready, detail: `${summary.stock_profile_pending} pending` },
          { label: "Stock active", value: summary.stock_active ?? 0, detail: "Tracked with live stock" },
          { label: "No stock yet", value: summary.stock_prepared_no_stock ?? 0, detail: "Profile ready, awaiting stock" },
          { label: "Image missing", value: summary.image_missing, detail: "Catalog cleanup needed" },
        ]} />

        {/* Tab switcher */}
        <div className="flex gap-1 p-1 rounded-xl bg-muted w-fit flex-wrap">
          <button
            type="button"
            onClick={() => setActiveTab("subscription")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-colors ${activeTab === "subscription" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            <Package2 className="h-4 w-4" /> Product Register
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("pim")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-colors ${activeTab === "pim" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            <Layers className="h-4 w-4" /> PIM Blueprints
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("cost-stock")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-colors ${activeTab === "cost-stock" ? "bg-background shadow-sm text-foreground font-semibold" : "text-muted-foreground hover:text-foreground"}`}
          >
            <Boxes className="h-4 w-4 text-primary" /> Item Cost, Stock &amp; FG Tracking
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("qr-trace")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-colors ${activeTab === "qr-trace" ? "bg-background shadow-sm text-foreground font-semibold" : "text-muted-foreground hover:text-foreground"}`}
          >
            <QrCode className="h-4 w-4 text-primary" /> QR &amp; Lot Trace
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("help")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-colors ${activeTab === "help" ? "bg-background shadow-sm text-foreground font-semibold" : "text-muted-foreground hover:text-foreground"}`}
          >
            <CircleHelp className="size-4 text-primary" /> PIM &amp; Workflow Guide
          </button>
        </div>

        {/* Item Cost, Stock & Finished Goods Tracking Panel */}
        {activeTab === "cost-stock" && <PimPurchaseStockPanel />}

        {/* QR Verification & Lot Origin Trace across FG / Raw Materials / Accessories */}
        {activeTab === "qr-trace" && <StockQrVerifyPanel showAllTypesLotTable />}

        {/* Help panel */}
        {activeTab === "help" && <PimHelpGuideTab />}

        {/* PIM panel */}
        {activeTab === "pim" && (
          <PimPanel
            onSwitchTab={setActiveTab}
            onSyncRegister={handleSyncRegister}
            initialTypeFilter={
              (["FINISHED_GOOD", "ACCESSORY", "RAW_MATERIAL", "SERVICE"].includes(
                (searchParams.get("type") || "").toUpperCase()
              )
                ? (searchParams.get("type") || "").toUpperCase()
                : "ALL") as "ALL" | "FINISHED_GOOD" | "ACCESSORY" | "RAW_MATERIAL" | "SERVICE"
            }
          />
        )}

        {/* Subscription products section */}
        {activeTab === "subscription" && <>
        {/* Variant SKU toggle — hidden by default since they're managed via PIM */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => { setShowVariantSkus((v) => !v); setPage(1); }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${showVariantSkus ? "bg-violet-50 border-violet-300 text-violet-700 dark:bg-violet-950/40 dark:border-violet-800 dark:text-violet-300" : "bg-muted border-muted-foreground/20 text-muted-foreground hover:text-foreground"}`}
          >
            <GitBranch className="h-3 w-3" />
            {showVariantSkus ? "Hiding base product only" : "Show Variant SKUs"}
          </button>
          {!showVariantSkus && (
            <span className="text-xs text-muted-foreground">Variant SKUs are hidden — managed via PIM base product</span>
          )}
        </div>
        {/* Item-type segmented register — every type is a tab with a live count */}
        <nav aria-label="Product item type" className="flex flex-wrap gap-2">
          {([
            { value: "", label: "All types" },
            { value: "FINISHED_GOOD", label: ITEM_TYPE_LABELS.FINISHED_GOOD },
            { value: "RAW_MATERIAL", label: ITEM_TYPE_LABELS.RAW_MATERIAL },
            { value: "ACCESSORY", label: ITEM_TYPE_LABELS.ACCESSORY },
            { value: "SERVICE", label: ITEM_TYPE_LABELS.SERVICE },
            { value: "ADD_ON", label: ITEM_TYPE_LABELS.ADD_ON },
          ] as const).map((tab) => {
            const active = filters.item_type === tab.value;
            const tabCount = tab.value === ""
              ? (summary.item_type_counts
                  ? Object.values(summary.item_type_counts).reduce((a, b) => a + b, 0)
                  : undefined)
              : summary.item_type_counts?.[tab.value];
            return (
              <button
                key={tab.label}
                type="button"
                onClick={() => changeFilter("item_type", tab.value)}
                className={`rounded-full border px-3 py-1.5 text-sm font-medium transition ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                {tab.label}
                {typeof tabCount === "number" ? (
                  <span className="ml-1.5 tabular-nums opacity-70">{tabCount}</span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <ERPSectionShell title="Filters" description="All filters run on the full dataset. State is cached in the URL — refresh keeps your filters.">
          <form onSubmit={applyFilters} className="space-y-3">
            {/* Row 1: Search + quick dropdowns */}
            <div className="flex flex-wrap gap-2">
              <label htmlFor="f-setqueryinput-e-target-value-placeholder" className="relative flex-1 min-w-50">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Search name, code, SKU, description…"
                  className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-4 text-sm outline-none transition focus:border-ring"
                />
              </label>

              {/* Item Type — most important new filter */}
              <select
                value={filters.item_type}
                onChange={(e) => changeFilter("item_type", e.target.value)}
                className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none transition focus:border-ring"
              >
                <option value="">All item types</option>
                {catalogOptions.item_type_choices.length > 0
                  ? catalogOptions.item_type_choices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)
                  : (
                    <>
                      <option value="FINISHED_GOOD">Finished Good</option>
                      <option value="RAW_MATERIAL">Raw Material</option>
                      <option value="ACCESSORY">Accessory</option>
                      <option value="SERVICE">Service</option>
                      <option value="ADD_ON">Add-on</option>
                    </>
                  )
                }
              </select>

              {/* Category — select dropdown, not free text */}
              <select
                value={filters.category}
                onChange={(e) => {
                  const next = { ...filters, category: e.target.value, subcategory: "" };
                  setPage(1);
                  setFilters(next);
                  syncUrl(next, 1, pageSize);
                }}
                className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none transition focus:border-ring"
              >
                <option value="">All categories</option>
                {catalogOptions.categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>

              {/* Subcategory — filtered by selected category */}
              <select
                value={filters.subcategory}
                onChange={(e) => changeFilter("subcategory", e.target.value)}
                className="h-10 rounded-xl border border-border bg-background px-3 text-sm outline-none transition focus:border-ring"
                disabled={!filters.category || subcategoryOptions.length === 0}
              >
                <option value="">All subcategories</option>
                {subcategoryOptions.map(s => <option key={s.id} value={s.name}>{s.name}</option>)}
              </select>

              <div className="flex gap-2">
                <button type="submit" className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-95">
                  Search
                </button>
                <button
                  type="button"
                  onClick={() => setShowAdvanced(v => !v)}
                  className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium transition hover:bg-muted ${showAdvanced || filterCount > 0 ? "border-primary text-primary bg-primary/5" : "border-border text-foreground bg-background"}`}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  Filters{filterCount > 0 ? ` (${filterCount})` : ""}
                </button>
                {filterCount > 0 && (
                  <button type="button" onClick={resetFilters} className="inline-flex h-10 items-center gap-1 rounded-xl border border-border bg-background px-3 text-sm font-medium text-muted-foreground transition hover:bg-muted">
                    <X className="h-3.5 w-3.5" /> Clear all
                  </button>
                )}
              </div>
            </div>

            {/* Row 2: Advanced filters (expandable) */}
            {showAdvanced && (
              <div className="grid gap-2 rounded-xl border border-border bg-muted/30 p-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Stock Type</label>
                  <select id="f-setqueryinput-e-target-value-placeholder"
                    value={filters.stock_type}
                    onChange={(e) => changeFilter("stock_type", e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                  >
                    <option value="">All</option>
                    {catalogOptions.stock_type_choices.length > 0
                      ? catalogOptions.stock_type_choices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)
                      : (
                        <>
                          <option value="STOCK_ITEM">Stock Item</option>
                          <option value="MADE_TO_ORDER">Made to Order</option>
                          <option value="NON_STOCK">Non-Stock</option>
                        </>
                      )
                    }
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="f-readiness" className="text-xs font-medium text-muted-foreground">Readiness</label>
                  <select id="f-readiness"
                    value={filters.readiness}
                    onChange={(e) => changeFilter("readiness", e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                  >
                    <option value="">All</option>
                    <option value="INVENTORY_READY">Inventory Ready</option>
                    <option value="STOCK_PROFILE_PENDING">Stock Profile Pending</option>
                    <option value="NO_IMAGE">No Image</option>
                    <option value="SKU_PENDING">SKU Pending</option>
                    <option value="CATALOG_CLEANUP">Catalog Cleanup</option>
                    <option value="SUBSCRIPTION_READY">Subscription Ready</option>
                    <option value="DIRECT_SALE_READY">Direct Sale Ready</option>
                    <option value="RENT_LEASE_READY">Rent/Lease Ready</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="f-capability" className="text-xs font-medium text-muted-foreground">Capability</label>
                  <select id="f-capability"
                    value={filters.capability}
                    onChange={(e) => changeFilter("capability", e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                  >
                    <option value="">All</option>
                    <option value="EMI">EMI</option>
                    <option value="DIRECT_SALE">Direct Sale</option>
                    <option value="RENT">Rent</option>
                    <option value="LEASE">Lease</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="f-active-status" className="text-xs font-medium text-muted-foreground">Active Status</label>
                  <select id="f-active-status"
                    value={filters.active}
                    onChange={(e) => changeFilter("active", e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                  >
                    <option value="">All</option>
                    <option value="true">Active only</option>
                    <option value="false">Inactive only</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="f-image" className="text-xs font-medium text-muted-foreground">Image</label>
                  <select id="f-image"
                    value={filters.image_status}
                    onChange={(e) => changeFilter("image_status", e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                  >
                    <option value="">All</option>
                    <option value="AVAILABLE">Has image</option>
                    <option value="NOT_PROVIDED">No image</option>
                  </select>
                </div>
              </div>
            )}
          </form>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <select
                value={pageSize}
                onChange={(e) => changePageSize(Number(e.target.value))}
                className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
              >
                <option value={20}>20 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
              </select>
              <button
                type="button"
                onClick={() => void loadPage()}
                disabled={refreshing || loading}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm font-medium transition hover:bg-muted disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
              <button
                type="button"
                disabled={!exportRows.length || loading}
                onClick={() => downloadCsv("product-register.csv", [
                  { key: "id", header: "id" }, { key: "name", header: "name" },
                  { key: "product_code", header: "product_code" }, { key: "sku", header: "sku" },
                  { key: "item_type", header: "item_type" }, { key: "stock_type", header: "stock_type" },
                  { key: "unit_of_measure", header: "unit_of_measure" },
                  { key: "category", header: "category" }, { key: "subcategory", header: "subcategory" },
                  { key: "base_price", header: "base_price" },
                  { key: "inventory_ready", header: "inventory_ready" },
                  { key: "image_status", header: "image_status" },
                  { key: "created_at", header: "created_at" },
                ], exportRows)}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-foreground px-3 text-sm font-medium text-background transition hover:opacity-90 disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5" /> Export
              </button>
              <button
                type="button"
                disabled={!rows.length || loading}
                onClick={() => {
                  setSubQRItems(rows.map(productRecordToQRLabel));
                  setSubQRItem(null);
                }}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm font-medium transition hover:bg-muted disabled:opacity-60"
                title="Bulk print or download Showroom QR codes for products on this page"
              >
                <QrCode className="h-3.5 w-3.5" /> Bulk QR Labels ({rows.length})
              </button>
            </div>
            <Link href="/admin/products/masters" className="text-sm text-primary hover:underline">Manage Masters →</Link>
          </div>

          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            Safe edit boundary: product master changes affect future onboarding only. Existing contracts keep saved pricing.
          </div>
        </ERPSectionShell>

        {loading ? <ERPLoadingState label="Loading product register…" /> : null}
        {!loading && error ? <ERPErrorState title="Unable to load product register" description={error} onRetry={() => void loadPage()} /> : null}

        {!loading && !error ? (
          <ERPSectionShell title="Product rows" description={`${rangeText}. Click any row to open detail.`}>
            {/* Pagination */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-muted-foreground">
              <span>{rangeText}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!payload.has_previous || page <= 1}
                  onClick={() => changePage(Math.max(page - 1, 1))}
                  className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground disabled:opacity-50 hover:bg-muted"
                >
                  Previous
                </button>
                <span className="px-2">Page {payload.page} of {payload.num_pages || 1}</span>
                <button
                  type="button"
                  disabled={!payload.has_next}
                  onClick={() => changePage(page + 1)}
                  className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground disabled:opacity-50 hover:bg-muted"
                >
                  Next
                </button>
              </div>
            </div>

            {rows.length === 0 ? (
              <ERPEmptyState
                title="No products found"
                description="No records matched the current filters."
                action={<Link href="/admin/products/create" className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-95">Create Product</Link>}
              />
            ) : (
              <DataTableShell>
                <DataTable<ProductRecord>
                  rows={rows}
                  columns={columns}
                  onRowClick={(row) => router.push(`/admin/products/${row.id}`)}
                  rowActions={(row) => <ProductQuickActions product={row} onChanged={() => loadPage()} />}
                />
              </DataTableShell>
            )}
          </ERPSectionShell>
        ) : null}
        </>}
      </div>

      {(subQRItem || (subQRItems && subQRItems.length > 0)) && (
        <QRLabelPrintModal
          item={subQRItem}
          items={subQRItems ?? undefined}
          onClose={() => {
            setSubQRItem(null);
            setSubQRItems(null);
          }}
        />
      )}
    </ERPPageShell>
  );
}
