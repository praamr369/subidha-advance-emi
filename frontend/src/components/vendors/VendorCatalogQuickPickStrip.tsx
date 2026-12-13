"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Layers, Repeat2, Sparkles } from "lucide-react";

import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import {
  getAdminVendorCatalogHub,
  type VendorCatalogHubResponse,
  type VendorProduct,
} from "@/services/vendor-ops";

export interface VendorCatalogQuickPickItem {
  inventoryItemId: number;
  productName: string;
  sku: string;
  unitCost: string;
  vendorProduct: VendorProduct;
}

interface VendorCatalogQuickPickStripProps {
  vendorId: number | null | undefined;
  onPickItem: (picked: VendorCatalogQuickPickItem) => void;
}

/**
 * Displays a supplier's previously purchased & repeat SKUs (by category/subcategory)
 * inside PO and Purchase Bill creation forms for 1-click intelligent line entry.
 */
export default function VendorCatalogQuickPickStrip({
  vendorId,
  onPickItem,
}: VendorCatalogQuickPickStripProps) {
  const [hub, setHub] = useState<VendorCatalogHubResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [repeatOnly, setRepeatOnly] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState("");
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    if (!vendorId) {
      return;
    }
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        setLoading(true);
        setSelectedCategory("");
      }
    });
    getAdminVendorCatalogHub({ vendor: vendorId, active: "true", sort: "repeat_desc" })
      .then((res) => {
        if (!active) return;
        setHub(res);
      })
      .catch(() => {
        if (!active) return;
        setHub(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [vendorId]);

  const pickableRows = useMemo(() => {
    if (!vendorId || !hub || hub.scope_vendor_id !== vendorId) return [];
    return hub.results.filter((row) => {
      if (!row.inventory_item_id) return false;
      if (repeatOnly && !row.is_repeat_purchase) return false;
      if (selectedCategory && row.category_text !== selectedCategory) return false;
      return true;
    });
  }, [vendorId, hub, repeatOnly, selectedCategory]);

  if (!vendorId) return null;
  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
        Loading supplier purchase history &amp; repeat products…
      </div>
    );
  }
  if (!hub || hub.scope_vendor_id !== vendorId || (pickableRows.length === 0 && hub.results.length === 0)) {
    return null;
  }

  return (
    <div className="rounded-xl border border-primary/25 bg-primary/5 p-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-semibold text-primary">
            <Sparkles className="h-3.5 w-3.5" />
            Smart Vendor Catalog ({hub.summary.total_skus} SKUs)
          </span>
          {hub.summary.repeat_skus_count > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <Repeat2 className="h-3 w-3" />
              {hub.summary.repeat_skus_count} repeat purchase{hub.summary.repeat_skus_count === 1 ? "" : "s"}
            </span>
          ) : null}
          {hub.summary.categories_count > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-background/80 border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
              <Layers className="h-3 w-3" />
              {hub.summary.categories_count} categor{hub.summary.categories_count === 1 ? "y" : "ies"}
              {hub.summary.subcategories_count > 0 ? ` · ${hub.summary.subcategories_count} subcat` : ""}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`${ROUTES.admin.vendorsProducts}?vendor=${vendorId}`}
            className="text-[11px] font-medium text-primary hover:underline"
          >
            Open Vendor Hub →
          </Link>
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="rounded-lg border border-border bg-background px-2 py-0.5 text-[11px] font-medium hover:bg-muted"
          >
            {expanded ? "Hide" : "Show"}
          </button>
        </div>
      </div>

      {expanded ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRepeatOnly((prev) => !prev)}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border transition ${
                repeatOnly
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-border bg-background text-foreground hover:bg-muted"
              }`}
            >
              Repeat Only ({hub.summary.repeat_skus_count})
            </button>
            <button
              type="button"
              onClick={() => setSelectedCategory("")}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition ${
                !selectedCategory
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted"
              }`}
            >
              All Categories
            </button>
            {hub.categories.map((cat) => (
              <button
                key={cat.category}
                type="button"
                onClick={() =>
                  setSelectedCategory((curr) => (curr === cat.category ? "" : cat.category))
                }
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition ${
                  selectedCategory === cat.category
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                {cat.category} ({cat.sku_count})
              </button>
            ))}
          </div>

          {pickableRows.length === 0 ? (
            <div className="text-[11px] text-muted-foreground py-1">
              No stock-linked items match this filter yet. Pick any product manually below — once posted, it saves here automatically.
            </div>
          ) : (
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 max-h-48 overflow-y-auto pr-1">
              {pickableRows.slice(0, 18).map((row) => {
                const effCost = row.last_unit_cost || row.base_quote_price || "0.00";
                return (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => {
                      if (!row.inventory_item_id) return;
                      onPickItem({
                        inventoryItemId: row.inventory_item_id,
                        productName: row.product_name,
                        sku: row.vendor_sku || row.internal_product_code || "",
                        unitCost: Number(effCost || 0).toFixed(2),
                        vendorProduct: row,
                      });
                    }}
                    className="flex flex-col justify-between gap-1 rounded-lg border border-border bg-background px-2.5 py-2 text-left transition hover:border-primary hover:bg-muted/40 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="font-semibold text-foreground line-clamp-1">
                        {row.product_name}
                      </span>
                      {row.is_repeat_purchase ? (
                        <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                          {row.purchase_count}x
                        </span>
                      ) : (row.purchase_count ?? 0) > 0 ? (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          1x
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="truncate">
                        {row.category_text || "General"}
                        {row.subcategory_text ? ` › ${row.subcategory_text}` : ""}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums text-foreground">
                        + {formatRupee(effCost)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
