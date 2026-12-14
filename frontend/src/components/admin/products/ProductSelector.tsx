"use client";

import { AlertTriangle, BellRing, Check, PackagePlus, Plus, X } from "lucide-react";
import { useState } from "react";

import ProductSpecSearch, { type ProductSpecRow } from "@/components/products/ProductSpecSearch";
import ProductAttributeBadges, { ProductThumbnail } from "@/components/ui/ProductAttributeBadges";
import { requestSelectionStockRefill } from "@/services/inventory-ops";

type PlanType = "EMI" | "ADVANCE_EMI" | "RENT" | "LEASE" | "DIRECT_SALE";

export type ProductOption = {
  id: number;
  name: string;
  product_code?: string;
  sku?: string;
  image?: string | null;
  thumbnail_url?: string | null;
  base_price?: string;
  category?: string;
  subcategory?: string;
  brand?: string;
  hsn_sac_code?: string;
  unit_of_measure?: string;
  base_specs?: Record<string, string>;
  attributes?: Record<string, unknown>;
  is_emi_enabled?: boolean;
  is_rent_enabled?: boolean;
  is_lease_enabled?: boolean;
  is_direct_sale_enabled?: boolean;
  stock_item_type?: string | null;
  lifecycle_status?: string;
  on_hand_qty?: string;
  reserved_qty?: string;
  available_qty?: string;
  reorder_level_qty?: string;
  is_low_stock?: boolean;
  recommended_refill_qty?: string;
  open_stock_needs_count?: number;
  stock_status?: "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK" | "FULLY_RESERVED";
};

type ProductSelectorProps = {
  onSelect: (product: ProductOption) => void;
  onClear?: () => void;
  selected?: ProductOption | null;
  planFilter?: PlanType | null;
  disabled?: boolean;
  placeholder?: string;
  onOpenStock?: (product: ProductOption) => void;
  onOpenCreateProduct?: () => void;
  onOpenOpeningStock?: () => void;
};

function toMoneyString(value: unknown): string {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : "0.00";
}

function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** Kept for backwards compatibility with any importer. */
export function normalizeProduct(raw: Record<string, unknown>): ProductOption {
  return {
    id: toNumber(raw.id),
    name: String(raw.full_name ?? raw.name ?? ""),
    product_code: toOptionalString(raw.product_code),
    sku: toOptionalString(raw.sku),
    image: toOptionalString(raw.image),
    thumbnail_url: toOptionalString(raw.thumbnail_url ?? raw.image_url ?? raw.image),
    base_price: toMoneyString(raw.base_price),
    category: toOptionalString(raw.category),
    subcategory: toOptionalString(raw.subcategory),
    brand: toOptionalString(raw.brand),
    hsn_sac_code: toOptionalString(raw.hsn_sac_code),
    unit_of_measure: toOptionalString(raw.unit_of_measure),
    base_specs:
      raw.base_specs && typeof raw.base_specs === "object" && !Array.isArray(raw.base_specs)
        ? (raw.base_specs as Record<string, string>)
        : undefined,
    attributes:
      raw.attributes && typeof raw.attributes === "object" && !Array.isArray(raw.attributes)
        ? (raw.attributes as Record<string, unknown>)
        : undefined,
    is_emi_enabled: typeof raw.is_emi_enabled === "boolean" ? raw.is_emi_enabled : undefined,
    is_rent_enabled: typeof raw.is_rent_enabled === "boolean" ? raw.is_rent_enabled : undefined,
    is_lease_enabled: typeof raw.is_lease_enabled === "boolean" ? raw.is_lease_enabled : undefined,
    is_direct_sale_enabled:
      typeof raw.is_direct_sale_enabled === "boolean" ? raw.is_direct_sale_enabled : undefined,
    stock_item_type: toOptionalString(raw.stock_item_type ?? raw.item_type) ?? null,
    lifecycle_status: toOptionalString(raw.lifecycle_status),
  };
}

function rowToOption(row: ProductSpecRow): ProductOption {
  const inv = row.inventory_status;
  return {
    id: row.id,
    name: row.full_name || row.name,
    product_code: row.product_code ?? undefined,
    sku: row.sku ?? undefined,
    image: row.image ?? undefined,
    thumbnail_url: row.thumbnail_url ?? row.image_url ?? row.image ?? undefined,
    base_price: toMoneyString(row.base_price),
    category: row.category ?? undefined,
    subcategory: row.subcategory ?? undefined,
    brand: row.brand,
    hsn_sac_code: row.hsn_sac_code,
    unit_of_measure: row.unit_of_measure,
    base_specs: row.base_specs,
    attributes: row.attributes,
    is_emi_enabled: row.is_emi_enabled,
    is_rent_enabled: row.is_rent_enabled,
    is_lease_enabled: row.is_lease_enabled,
    is_direct_sale_enabled: row.is_direct_sale_enabled,
    stock_item_type: row.stock_item_type ?? null,
    lifecycle_status: row.lifecycle_status ?? undefined,
    on_hand_qty: inv?.on_hand,
    reserved_qty: inv?.reserved,
    available_qty: inv?.available,
    reorder_level_qty: inv?.reorder_level_qty,
    is_low_stock: inv?.is_low_stock,
    recommended_refill_qty: inv?.recommended_refill_qty,
    open_stock_needs_count: inv?.open_stock_needs_count,
    stock_status: inv
      ? !inv.is_in_stock
        ? "OUT_OF_STOCK"
        : inv.is_low_stock
          ? "LOW_STOCK"
          : "IN_STOCK"
      : undefined,
  };
}

/**
 * Product picker used in the subscription (Advance-EMI / Rent / Lease) create flow.
 * Now backed by the shared ProductSpecSearch so it shows the same professional
 * detail as the direct-sale picker (type, stock, price, spec chips, accessories),
 * while keeping the plan-eligibility filter and the selected-product card.
 */
export default function ProductSelector({
  onSelect,
  onClear,
  selected,
  planFilter,
  disabled = false,
  placeholder = "Search product by name, code, SKU, or category…",
  onOpenStock,
  onOpenCreateProduct,
  onOpenOpeningStock,
}: ProductSelectorProps) {
  const [requestingRefill, setRequestingRefill] = useState(false);
  const [refillMsg, setRefillMsg] = useState<string | null>(null);

  async function handleRequestRefill(product: ProductOption) {
    setRequestingRefill(true);
    setRefillMsg(null);
    try {
      const ch = planFilter === "DIRECT_SALE" ? "DIRECT_SALE" : "CONTRACT";
      const res = await requestSelectionStockRefill({
        product_id: product.id,
        channel: ch,
        requested_quantity: product.recommended_refill_qty || product.reorder_level_qty || "1.000",
        note: `Refill requested at product selection (${planFilter || "CONTRACT"}).`,
      });
      setRefillMsg(res.message || "Refill request sent to Admin.");
    } catch (err) {
      setRefillMsg(err instanceof Error ? err.message : "Failed to send refill request.");
    } finally {
      setRequestingRefill(false);
    }
  }

  if (selected) {
    const availQty = Number(selected.available_qty ?? selected.on_hand_qty ?? 0);
    const isOut = !availQty || availQty <= 0 || selected.stock_status === "OUT_OF_STOCK";
    const isLow = Boolean(selected.is_low_stock || selected.stock_status === "LOW_STOCK");
    const needsRefill = isOut || isLow;
    const isInStock = !isOut;
    return (
      <div
        className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4 ${
          isOut
            ? "border-red-200 bg-red-50/50 dark:border-red-900 dark:bg-red-950/30"
            : isLow
              ? "border-amber-200 bg-amber-50/50 dark:border-amber-900 dark:bg-amber-950/30"
              : "border-emerald-200 bg-emerald-50/50 dark:border-emerald-800 dark:bg-emerald-950/30"
        }`}
      >
        <div className="flex items-start gap-3.5 min-w-0 flex-1">
          <ProductThumbnail src={selected.thumbnail_url || selected.image} alt={selected.name} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-normal break-words">{selected.name}</span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                  isOut
                    ? "border-red-300 bg-red-100 text-red-800 dark:border-red-700 dark:bg-red-900/60 dark:text-red-200"
                    : isLow
                      ? "border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-700 dark:bg-amber-900/60 dark:text-amber-200"
                      : "border-emerald-300 bg-emerald-100 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-200"
                }`}
              >
                {isOut
                  ? `✗ Out of Stock (0 ${selected.unit_of_measure || "PCS"})`
                  : isLow
                    ? `⚠ Low Stock (${availQty} ${selected.unit_of_measure || "PCS"} • Min ${selected.reorder_level_qty || "0"})`
                    : `✓ In Stock (${availQty} ${selected.unit_of_measure || "PCS"})`}
              </span>
            </div>
            <div className="text-xs text-emerald-700 dark:text-emerald-300 mt-0.5">
              {selected.product_code ? `${selected.product_code} • ` : ""}₹{selected.base_price}
              {selected.unit_of_measure ? ` • ${selected.unit_of_measure}` : ""}
              {selected.category ? ` • ${selected.category}${selected.subcategory ? ` / ${selected.subcategory}` : ""}` : ""}
            </div>
            <div className="mt-1.5">
              <ProductAttributeBadges
                attributes={selected.attributes ?? selected.base_specs}
                nameFallback={selected.name}
                size="xs"
              />
            </div>
            {needsRefill && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-800 dark:text-amber-300">
                <span className="inline-flex items-center gap-1 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Low or zero stock — Admin refill request recommended (also auto-flagged on contract create).
                </span>
                {refillMsg && (
                  <span className="inline-flex items-center gap-1 rounded bg-white/80 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-slate-900 dark:text-emerald-300">
                    <Check className="h-3 w-3" /> {refillMsg}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {needsRefill && (
            <button
              type="button"
              disabled={requestingRefill}
              onClick={() => handleRequestRefill(selected)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-100 px-2.5 py-1.5 text-xs font-semibold text-amber-900 shadow-sm transition hover:bg-amber-200 disabled:opacity-50 dark:border-amber-700 dark:bg-amber-900/60 dark:text-amber-100"
              title="Send immediate refill / purchase request to Admin Dashboard"
            >
              <BellRing className="h-3.5 w-3.5" />
              {requestingRefill ? "Sending…" : "Request Refill to Admin"}
            </button>
          )}
          {onOpenStock && (
            <button
              type="button"
              onClick={() => onOpenStock(selected)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 shadow-sm transition hover:bg-emerald-100 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200"
              title="Add or input opening stock for this product"
            >
              <PackagePlus className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              + Add / Adjust Stock
            </button>
          )}
          {!disabled && (
            <button
              type="button"
              onClick={() => {
                setRefillMsg(null);
                onClear?.();
              }}
              className="flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-3 text-xs font-medium text-emerald-700 transition hover:bg-emerald-50 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
            >
              <X className="h-3.5 w-3.5" />
              Clear
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {(onOpenCreateProduct || onOpenOpeningStock) && (
        <div className="flex items-center justify-end gap-3 pb-0.5">
          {onOpenCreateProduct && (
            <button
              type="button"
              onClick={onOpenCreateProduct}
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
              title="Create new product in PIM drawer"
            >
              <Plus className="h-3 w-3" />
              Add Product (Drawer)
            </button>
          )}
          {onOpenOpeningStock && (
            <button
              type="button"
              onClick={onOpenOpeningStock}
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
              title="Add opening stock or stock intake in drawer"
            >
              <PackagePlus className="h-3 w-3" />
              Opening Stock (Drawer)
            </button>
          )}
        </div>
      )}
      <ProductSpecSearch
        placeholder={placeholder}
        disabled={disabled}
        directSaleOnly={planFilter === "DIRECT_SALE"}
        filterRow={(row) => {
          if (row.lifecycle_status === "DISCONTINUED") return false;
          const itemType = (row.stock_item_type ?? "FINISHED_GOOD").toUpperCase();
          if (
            (planFilter === "EMI" || planFilter === "ADVANCE_EMI" || planFilter === "RENT" || planFilter === "LEASE") &&
            (itemType === "ACCESSORY" || itemType === "RAW_MATERIAL" || itemType === "SERVICE")
          ) {
            return false;
          }
          if (planFilter === "DIRECT_SALE" && itemType === "SERVICE") {
            return false;
          }
          if (planFilter === "EMI" || planFilter === "ADVANCE_EMI") return Boolean(row.is_emi_enabled);
          if (planFilter === "RENT") return Boolean(row.is_rent_enabled);
          if (planFilter === "LEASE") return Boolean(row.is_lease_enabled);
          if (planFilter === "DIRECT_SALE") return Boolean(row.is_direct_sale_enabled);
          return true;
        }}
        onSelect={(row) => onSelect(rowToOption(row))}
      />
    </div>
  );
}
