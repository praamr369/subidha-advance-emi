"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  Download,
  ExternalLink,
  Factory,
  History,
  RefreshCw,
  Search,
  Store,
  TrendingDown,
  TrendingUp,
} from "lucide-react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { DataTableShell } from "@/components/ui/operations";
import { downloadCsv } from "@/lib/export/csv";
import { formatRupee } from "@/lib/utils/currency";
import {
  getProductsTimelineOverview,
  type ProductTimelineOverviewItem,
  type ProductTimelineOverviewResponse,
} from "@/services/products";

const ITEM_TYPES = [
  { key: "ALL", label: "All Types" },
  { key: "FINISHED_GOOD", label: "Finished Goods" },
  { key: "RAW_MATERIAL", label: "Raw Materials" },
  { key: "ACCESSORY", label: "Accessories" },
  { key: "SERVICE", label: "Services" },
  { key: "ADD_ON", label: "Add-ons" },
];

export default function AllProductsTimelineOverviewPage() {
  const [itemType, setItemType] = useState<string>("ALL");
  const [searchInput, setSearchInput] = useState<string>("");

  const { data, isLoading, isFetching, error, refetch } = useQuery<ProductTimelineOverviewResponse>({
    queryKey: ["products-timeline-overview", itemType],
    queryFn: () => getProductsTimelineOverview({ item_type: itemType }),
    staleTime: 20_000,
  });

  const rows = useMemo(() => {
    const all = data?.results ?? [];
    const q = searchInput.trim().toLowerCase();
    if (!q) return all;
    return all.filter((r) =>
      `${r.name} ${r.product_code} ${r.category} ${r.vendors.join(" ")}`.toLowerCase().includes(q)
    );
  }, [data?.results, searchInput]);

  const totals = data?.totals;

  const handleExportCsv = () => {
    downloadCsv<ProductTimelineOverviewItem>(
      `all-products-timeline-pnl-${itemType.toLowerCase()}.csv`,
      [
        { key: "product_code", header: "Code" },
        { key: "name", header: "Product Name" },
        { key: "item_type", header: "Type" },
        { key: "base_price", header: "Selling/Base Price" },
        { key: "configured_cost", header: "Effective Cost" },
        { key: "sourcing_mode", header: "Sourcing / Mfg" },
        { key: "vendors", header: "Vendors", format: (r) => r.vendors.join("; ") },
        { key: "purchased_qty", header: "Bought Qty" },
        { key: "latest_buy_price", header: "Latest Buy Price" },
        { key: "purchased_spend", header: "Total Buy Spend" },
        { key: "manufactured_qty", header: "Mfg Qty" },
        { key: "latest_mfg_unit_cost", header: "Latest Mfg Unit Cost" },
        { key: "sold_qty", header: "Sold Qty" },
        { key: "latest_sell_price", header: "Latest Sell Price" },
        { key: "sales_revenue", header: "Sales Revenue" },
        { key: "contract_value", header: "Contract Value" },
        { key: "est_gross_profit", header: "Est. Gross Profit" },
        { key: "margin_percent", header: "Margin %" },
      ],
      rows
    );
  };

  return (
    <ERPPageShell
      eyebrow="Products"
      title="All Products — Price, Sourcing, Manufacturing & P&L Matrix"
      subtitle="Master profit/loss, vendor sourcing, manufacturing status, and buy/sell price trend across Finished Goods, Raw Materials, Accessories, and Services."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Products", href: "/admin/products" },
        { label: "Timeline & P&L Matrix" },
      ]}
      actions={[
        { href: "/admin/products", label: "← Product Register", variant: "secondary" },
        { href: "/admin/products/create", label: "+ Create Product", variant: "primary" },
      ]}
      stats={
        totals
          ? [
              { label: "Products Listed", value: String(totals.products_count) },
              { label: "Total Buy Spend", value: formatRupee(totals.total_purchased_spend), tone: "warning" },
              { label: "Manufacturing Cost", value: formatRupee(totals.total_manufacturing_cost) },
              { label: "Sales Revenue (Ex-Tax)", value: formatRupee(totals.total_sales_revenue), tone: "success" },
              { label: "Contract Value", value: formatRupee(totals.total_contract_value) },
              {
                label: "Est. Gross Profit",
                value: formatRupee(totals.total_est_gross_profit),
                tone: Number(totals.total_est_gross_profit) >= 0 ? "success" : "danger",
              },
            ]
          : undefined
      }
    >
      <ERPSectionShell
        title="Product Profitability & Sourcing Directory"
        description="Select any item type or click any product to open its complete chronological Timeline & P&L Sheet."
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {ITEM_TYPES.map((t) => {
              const count =
                t.key === "ALL"
                  ? data?.totals.products_count
                  : data?.item_type_counts?.[t.key];
              const active = itemType === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setItemType(t.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {t.label}{count !== undefined ? ` (${count})` : ""}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-56">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search code, product, vendor..."
                className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none focus:border-primary"
              />
            </div>
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
        </div>

        {isLoading ? <ERPLoadingState label="Compiling catalog price & P&L matrix..." /> : null}
        {!isLoading && error ? (
          <ERPErrorState
            title="Unable to load products matrix"
            description={error instanceof Error ? error.message : "Request failed"}
            onRetry={() => void refetch()}
          />
        ) : null}
        {!isLoading && !error && rows.length === 0 ? (
          <ERPEmptyState title="No products found" description="Try switching item type filters or clearing the search input." />
        ) : null}

        {!isLoading && !error && rows.length > 0 && (
          <DataTableShell>
            <table className="min-w-full divide-y divide-border text-xs">
              <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2.5">Product & Type</th>
                  <th className="px-3 py-2.5">Sourcing / Vendors / Mfg</th>
                  <th className="px-3 py-2.5 text-right">Base Price</th>
                  <th className="px-3 py-2.5 text-right">Latest Buy / Cost</th>
                  <th className="px-3 py-2.5 text-right">Latest Sell / Mfg</th>
                  <th className="px-3 py-2.5 text-right">Bought / Sold Qty</th>
                  <th className="px-3 py-2.5 text-right">Sales + Contracts</th>
                  <th className="px-3 py-2.5 text-right">Est. Profit</th>
                  <th className="px-3 py-2.5">Timeline Sheet</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => {
                  const profitNum = Number(r.est_gross_profit || 0);
                  return (
                    <tr key={r.product_id} className="hover:bg-muted/20">
                      <td className="px-3 py-2.5">
                        <Link href={`/admin/products/${r.product_id}/timeline`} className="font-semibold text-foreground hover:text-primary hover:underline">
                          {r.name}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                          <span className="font-mono">{r.product_code}</span>
                          <span>·</span>
                          <span className="rounded bg-muted px-1.5 py-0.5 font-semibold">{r.item_type.replace(/_/g, " ")}</span>
                          {r.category ? <span>· {r.category}</span> : null}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 max-w-52">
                        <div className="flex flex-wrap items-center gap-1">
                          {(r.sourcing_mode === "MANUFACTURED" || r.sourcing_mode === "BOTH") && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                              <Factory className="h-2.5 w-2.5" /> Mfg ({r.production_jobs_count} jobs)
                            </span>
                          )}
                          {(r.sourcing_mode === "VENDOR" || r.sourcing_mode === "BOTH") && (
                            <span className="inline-flex items-center gap-1 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-900/30 dark:text-sky-300">
                              <Store className="h-2.5 w-2.5" /> {r.vendors.length ? r.vendors.slice(0, 2).join(", ") : "Vendor"}
                              {r.vendors.length > 2 ? ` +${r.vendors.length - 2}` : ""}
                            </span>
                          )}
                          {r.sourcing_mode === "UNCONFIGURED" && (
                            <span className="text-[10px] text-muted-foreground">No vendor/BOM yet</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(r.base_price)}</td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="font-semibold">
                          {r.latest_buy_price ? formatRupee(r.latest_buy_price) : r.configured_cost ? formatRupee(r.configured_cost) : "—"}
                        </div>
                        {r.buy_price_direction === "UP" || r.buy_price_direction === "DOWN" ? (
                          <div className={`inline-flex items-center gap-0.5 text-[10px] font-semibold ${r.buy_price_direction === "DOWN" ? "text-emerald-600" : "text-rose-600"}`}>
                            {r.buy_price_direction === "UP" ? <TrendingUp className="h-2.5 w-2.5" /> : <TrendingDown className="h-2.5 w-2.5" />}
                            {r.buy_price_delta ? formatRupee(r.buy_price_delta) : ""}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div>{r.latest_sell_price ? formatRupee(r.latest_sell_price) : "—"}</div>
                        {r.latest_mfg_unit_cost ? (
                          <div className="text-[10px] text-amber-700 dark:text-amber-400">
                            Mfg {formatRupee(r.latest_mfg_unit_cost)}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div>Buy: <strong>{r.purchased_qty}</strong></div>
                        <div>Sell: <strong>{r.sold_qty}</strong></div>
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <div className="font-semibold">{formatRupee(r.sales_revenue)}</div>
                        {Number(r.contract_value) > 0 && (
                          <div className="text-[10px] text-violet-600 dark:text-violet-400">
                            Contracts: {formatRupee(r.contract_value)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold">
                        <span className={Number(r.sales_revenue) === 0 ? "text-muted-foreground" : profitNum >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
                          {formatRupee(r.est_gross_profit)}
                        </span>
                        {r.margin_percent ? <div className="text-[10px] text-muted-foreground">{r.margin_percent}% margin</div> : null}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <Link
                          href={`/admin/products/${r.product_id}/timeline`}
                          className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/10"
                        >
                          <History className="h-3 w-3" /> Timeline <ExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableShell>
        )}
      </ERPSectionShell>
    </ERPPageShell>
  );
}
