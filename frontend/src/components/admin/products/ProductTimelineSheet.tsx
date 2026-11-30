"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownRight,
  ArrowUpRight,
  Download,
  Factory,
  Filter,
  History,
  Minus,
  Package,
  Printer,
  RefreshCw,
  Search,
  ShoppingCart,
  Store,
  TrendingDown,
  TrendingUp,
} from "lucide-react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { DataTableShell } from "@/components/ui/operations";
import { downloadCsv } from "@/lib/export/csv";
import { formatRupee } from "@/lib/utils/currency";
import {
  getProductTimelineSheet,
  type PriceDirection,
  type ProductTimelineSheetData,
  type ProductUnifiedTimelineRow,
} from "@/services/products";

type SheetViewKey = "timeline" | "sourcing" | "manufacturing" | "sales" | "price-trace";

const EVENT_TYPE_BADGE: Record<string, string> = {
  PRICE_SETUP: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300",
  PURCHASE: "bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-900/30 dark:text-sky-300",
  VENDOR_QUOTE: "bg-cyan-100 text-cyan-800 border-cyan-200 dark:bg-cyan-900/30 dark:text-cyan-300",
  MANUFACTURE: "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300",
  MATERIAL_CONSUMPTION: "bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300",
  SALE: "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300",
  CREDIT_NOTE: "bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-900/30 dark:text-rose-300",
  CONTRACT: "bg-violet-100 text-violet-800 border-violet-200 dark:bg-violet-900/30 dark:text-violet-300",
  STOCK_MOVEMENT: "bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-300",
  AUDIT: "bg-zinc-100 text-zinc-700 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300",
};

function fmtDate(val?: string | null): string {
  if (!val) return "—";
  const ts = Date.parse(val);
  if (Number.isNaN(ts)) return val;
  return new Date(ts).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function fmtOptRupee(val?: string | null): string {
  if (val === null || val === undefined || val === "") return "—";
  return formatRupee(val);
}

function PriceDeltaBadge({
  direction,
  delta,
  percent,
  invertGoodBad = false,
}: {
  direction?: PriceDirection;
  delta?: string | null;
  percent?: string | null;
  invertGoodBad?: boolean;
}) {
  if (!direction || direction === "NONE") return <span className="text-xs text-muted-foreground">—</span>;
  if (direction === "INITIAL") {
    return (
      <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
        Initial
      </span>
    );
  }
  if (direction === "FLAT") {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
        <Minus className="h-2.5 w-2.5" /> Same
      </span>
    );
  }

  const isUp = direction === "UP";
  const goodMove = invertGoodBad ? !isUp : isUp;
  const tone = goodMove
    ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
    : "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300";

  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${tone}`}>
      {isUp ? <TrendingUp className="h-2.5 w-2.5" /> : <TrendingDown className="h-2.5 w-2.5" />}
      <span>{isUp ? "+" : ""}{delta ? formatRupee(delta) : ""}</span>
      {percent ? <span>({isUp ? "+" : ""}{percent}%)</span> : null}
    </span>
  );
}

function KpiCard({
  label,
  value,
  sub,
  badge,
  tone = "default",
}: {
  label: string;
  value: string;
  sub?: string;
  badge?: React.ReactNode;
  tone?: "default" | "success" | "warning" | "danger" | "info";
}) {
  const borderClass =
    tone === "success"
      ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-800/40 dark:bg-emerald-950/20"
      : tone === "warning"
      ? "border-amber-200 bg-amber-50/50 dark:border-amber-800/40 dark:bg-amber-950/20"
      : tone === "danger"
      ? "border-rose-200 bg-rose-50/50 dark:border-rose-800/40 dark:bg-rose-950/20"
      : tone === "info"
      ? "border-sky-200 bg-sky-50/50 dark:border-sky-800/40 dark:bg-sky-950/20"
      : "border-border bg-card";

  return (
    <div className={`rounded-xl border p-4 ${borderClass}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {badge}
      </div>
      <div className="mt-1.5 text-xl font-bold tracking-tight text-foreground">{value}</div>
      {sub ? <div className="mt-1 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

export default function ProductTimelineSheet({
  productId,
  compactHeader = false,
}: {
  productId: number | string;
  compactHeader?: boolean;
}) {
  const [view, setView] = useState<SheetViewKey>("timeline");
  const [eventFilter, setEventFilter] = useState<string>("ALL");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [searchText, setSearchText] = useState<string>("");

  const { data, isLoading, isFetching, error, refetch } = useQuery<ProductTimelineSheetData>({
    queryKey: ["product-timeline-sheet", String(productId)],
    queryFn: () => getProductTimelineSheet(productId),
    enabled: Boolean(productId),
    staleTime: 15_000,
  });

  const rawTimeline = data?.timeline;
  const filteredTimeline = useMemo(() => {
    if (!rawTimeline) return [];
    const q = searchText.trim().toLowerCase();
    return rawTimeline.filter((row) => {
      if (eventFilter !== "ALL" && row.event_type !== eventFilter) return false;
      if (dateFrom && row.date && row.date < dateFrom) return false;
      if (dateTo && row.date && row.date > dateTo) return false;
      if (q) {
        const hay = `${row.ref_no} ${row.party_name} ${row.category_label} ${row.notes} ${row.status}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rawTimeline, eventFilter, dateFrom, dateTo, searchText]);

  const handleExportCsv = () => {
    if (!data) return;
    downloadCsv<ProductUnifiedTimelineRow>(
      `product-${data.product.product_code || data.product.product_id}-timeline-sheet.csv`,
      [
        { key: "date", header: "Date" },
        { key: "event_type", header: "Event Type" },
        { key: "category_label", header: "Activity" },
        { key: "ref_no", header: "Reference" },
        { key: "party_name", header: "Vendor / Customer / Source" },
        { key: "status", header: "Status" },
        { key: "quantity", header: "Qty" },
        { key: "unit_price", header: "Unit Price" },
        { key: "unit_cost", header: "Unit Cost" },
        { key: "price_delta", header: "Price Change" },
        { key: "price_delta_percent", header: "Price Change %" },
        { key: "tax_amount", header: "GST / Tax" },
        { key: "total_amount", header: "Line Total" },
        { key: "estimated_profit", header: "Est. Profit" },
        { key: "notes", header: "Notes" },
      ],
      filteredTimeline
    );
  };

  if (isLoading) return <ERPLoadingState label="Building product timeline & profit/loss sheet..." />;
  if (error) {
    return (
      <ERPErrorState
        title="Unable to load product timeline sheet"
        description={error instanceof Error ? error.message : "Failed to fetch product timeline data."}
        onRetry={() => void refetch()}
      />
    );
  }
  if (!data) return <ERPEmptyState title="No timeline data" description="Product record was not found." />;

  const { product: p, summary: s, vendors, vendor_quotes, purchases, manufacturing, sales, credit_notes, contracts, price_history } = data;

  const realizedProfitPositive = Number(s.realized_gross_profit || 0) >= 0;
  const spreadPositive = s.current_unit_spread !== null && Number(s.current_unit_spread) >= 0;

  return (
    <div className="space-y-6">
      {/* Toolbar & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
            <Package className="h-3.5 w-3.5" /> {p.item_type.replace(/_/g, " ")}
          </span>
          <span className="font-mono text-xs text-muted-foreground">{p.product_code}</span>
          {p.sku ? <span className="font-mono text-xs text-muted-foreground">· SKU {p.sku}</span> : null}
          <span className="text-xs text-muted-foreground">· Stock: <strong>{p.current_stock_qty} {p.unit_of_measure}</strong></span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!compactHeader ? (
            <Link
              href={`/admin/products/${p.product_id}`}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              Product Blueprint
            </Link>
          ) : (
            <Link
              href={`/admin/products/${p.product_id}/timeline`}
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              Full Sheet View
            </Link>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-muted"
          >
            <Printer className="h-3.5 w-3.5" /> Print Sheet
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

      {/* Pricing & Cost Posture Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Selling / Base Price"
          value={formatRupee(s.current_selling_price)}
          sub={`Latest Sold: ${fmtOptRupee(s.latest_sell_unit_price)} · Avg: ${fmtOptRupee(s.avg_sell_unit_price)}`}
          badge={<PriceDeltaBadge direction={s.sell_price_trend} delta={s.sell_price_change_amount} percent={s.sell_price_change_percent} />}
          tone="info"
        />
        <KpiCard
          label="Buy / Unit Cost"
          value={fmtOptRupee(s.effective_unit_cost)}
          sub={`Config (${p.configured_cost_source}): ${fmtOptRupee(p.configured_unit_cost)} · Avg Buy: ${fmtOptRupee(s.avg_buy_unit_price)}`}
          badge={<PriceDeltaBadge direction={s.buy_price_trend} delta={s.buy_price_change_amount} percent={s.buy_price_change_percent} invertGoodBad />}
          tone="warning"
        />
        <KpiCard
          label="Unit Margin Spread"
          value={s.current_unit_spread !== null ? formatRupee(s.current_unit_spread) : "—"}
          sub={s.current_margin_percent ? `${s.current_margin_percent}% margin vs effective cost · GST ${p.gst_rate}%` : `GST ${p.gst_rate}% · Rent ${p.rent_monthly_yield_percent}% / Lease ${p.lease_monthly_yield_percent}%`}
          tone={spreadPositive ? "success" : "default"}
        />
        <KpiCard
          label="Realized Gross Profit (P&L)"
          value={formatRupee(s.realized_gross_profit)}
          sub={`Net Rev ${formatRupee(s.net_sales_revenue)} − COGS ${formatRupee(s.realized_cogs)}${s.realized_gross_margin_percent ? ` (${s.realized_gross_margin_percent}%)` : ""}`}
          tone={Number(s.net_sales_revenue) === 0 ? "default" : realizedProfitPositive ? "success" : "danger"}
        />
      </div>

      {/* Sourcing + Manufacturing + Sales Rollup Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-3.5 text-xs space-y-1">
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <Store className="h-3.5 w-3.5 text-sky-600" /> Sourcing & Purchases
          </div>
          <div className="flex justify-between"><span className="text-muted-foreground">Vendors:</span><strong>{s.distinct_vendors_count}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Bought Qty:</span><strong>{s.total_purchased_qty} {p.unit_of_measure} ({s.purchase_count} entries)</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Total Spend:</span><strong>{formatRupee(s.total_purchased_cost)}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Buy Range:</span><span>{fmtOptRupee(s.min_buy_unit_price)} – {fmtOptRupee(s.max_buy_unit_price)}</span></div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 text-xs space-y-1">
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <Factory className="h-3.5 w-3.5 text-amber-600" /> Manufacturing & Usage
          </div>
          <div className="flex justify-between"><span className="text-muted-foreground">BOM Recipes:</span><strong>{s.bom_count} {s.active_bom_no ? `(${s.active_bom_no})` : ""}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Jobs Produced:</span><strong>{s.production_jobs_count} jobs · {s.total_manufactured_qty} {p.unit_of_measure}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Latest Mfg Unit Cost:</span><strong>{fmtOptRupee(s.latest_mfg_unit_cost)}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Used in Other BOMs:</span><strong>{s.used_in_boms_count} BOMs / {s.consumed_in_jobs_count} jobs</strong></div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 text-xs space-y-1">
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <ShoppingCart className="h-3.5 w-3.5 text-emerald-600" /> Sales & Returns
          </div>
          <div className="flex justify-between"><span className="text-muted-foreground">Sales Count / Qty:</span><strong>{s.sales_count} lines · {s.total_sold_qty} {p.unit_of_measure}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Gross Revenue (Ex-Tax):</span><strong>{formatRupee(s.gross_sales_revenue)}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Credit Notes ({s.credit_notes_count}):</span><strong>−{formatRupee(s.credit_notes_total)}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Sell Price Range:</span><span>{fmtOptRupee(s.min_sell_unit_price)} – {fmtOptRupee(s.max_sell_unit_price)}</span></div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 text-xs space-y-1">
          <div className="font-semibold text-foreground flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 text-violet-600" /> Contracts & Setup
          </div>
          <div className="flex justify-between"><span className="text-muted-foreground">EMI / Rent / Lease:</span><strong>{s.contracts_count} contracts</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Contract Value:</span><strong>{formatRupee(s.total_contract_value)}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Est. Rent / Lease:</span><span>{formatRupee(p.estimated_monthly_rent)} / {formatRupee(p.estimated_monthly_lease)}</span></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Net Cash Spread:</span><strong>{formatRupee(s.net_cash_spread)}</strong></div>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-1 print:hidden">
        {(
          [
            { id: "timeline", label: `Full Timeline Sheet (${data.timeline.length})`, icon: History },
            { id: "sourcing", label: `Vendors & Purchases (${vendors.length} / ${purchases.length})`, icon: Store },
            { id: "manufacturing", label: `Manufacturing & Consumption (${manufacturing.boms.length} / ${manufacturing.production_jobs.length + manufacturing.consumed_in_jobs.length})`, icon: Factory },
            { id: "sales", label: `Sales & Contracts (${sales.length + contracts.length})`, icon: ShoppingCart },
            { id: "price-trace", label: `Price Up/Down Trace (${price_history.length})`, icon: TrendingUp },
          ] as Array<{ id: SheetViewKey; label: string; icon: typeof History }>
        ).map((tab) => {
          const Icon = tab.icon;
          const active = view === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setView(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-t-lg border-b-2 px-3.5 py-2 text-xs font-semibold transition-colors ${
                active
                  ? "border-primary text-primary bg-primary/5"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* VIEW 1: UNIFIED TIMELINE SHEET */}
      {view === "timeline" && (
        <ERPSectionShell
          title="Chronological Product Timeline Sheet"
          description="Every price setup, vendor buy, RFQ quote, manufacturing batch, raw material consumption, sale, credit note, and contract in one sheet."
        >
          <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
            <div className="relative flex-1 min-w-52">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Search vendor, customer, bill/job/sale ref..."
                className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none focus:border-primary"
              />
            </div>
            <div className="inline-flex items-center gap-1.5 text-xs">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              <select
                value={eventFilter}
                onChange={(e) => setEventFilter(e.target.value)}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none"
              >
                <option value="ALL">All Events ({data.timeline.length})</option>
                <option value="PURCHASE">Purchases ({data.timeline_counts.PURCHASE || 0})</option>
                <option value="VENDOR_QUOTE">Vendor Quotes ({data.timeline_counts.VENDOR_QUOTE || 0})</option>
                <option value="MANUFACTURE">Manufacturing ({data.timeline_counts.MANUFACTURE || 0})</option>
                <option value="MATERIAL_CONSUMPTION">Material Consumption ({data.timeline_counts.MATERIAL_CONSUMPTION || 0})</option>
                <option value="SALE">Sales ({data.timeline_counts.SALE || 0})</option>
                <option value="CREDIT_NOTE">Credit Notes ({data.timeline_counts.CREDIT_NOTE || 0})</option>
                <option value="CONTRACT">Contracts ({data.timeline_counts.CONTRACT || 0})</option>
                <option value="STOCK_MOVEMENT">Stock Ledger ({data.timeline_counts.STOCK_MOVEMENT || 0})</option>
                <option value="PRICE_SETUP">Price Setup ({data.timeline_counts.PRICE_SETUP || 0})</option>
                <option value="AUDIT">Audit Logs ({data.timeline_counts.AUDIT || 0})</option>
              </select>
            </div>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              aria-label="Date from"
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              aria-label="Date to"
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none"
            />
          </div>

          {filteredTimeline.length === 0 ? (
            <ERPEmptyState title="No matching timeline events" description="Adjust filters or record purchases, manufacturing, or sales for this product." />
          ) : (
            <DataTableShell>
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5">Event / Channel</th>
                    <th className="px-3 py-2.5">Reference</th>
                    <th className="px-3 py-2.5">From / To (Vendor · Customer · Source)</th>
                    <th className="px-3 py-2.5 text-right">Qty</th>
                    <th className="px-3 py-2.5 text-right">Unit Price</th>
                    <th className="px-3 py-2.5">Price Up/Down</th>
                    <th className="px-3 py-2.5 text-right">Total Value</th>
                    <th className="px-3 py-2.5 text-right">Est. Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredTimeline.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/20">
                      <td className="px-3 py-2.5 whitespace-nowrap font-medium">{fmtDate(row.date)}</td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${EVENT_TYPE_BADGE[row.event_type] || "bg-muted text-muted-foreground"}`}>
                          {row.category_label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                        {row.link_href ? (
                          <Link href={row.link_href} className="text-primary underline underline-offset-4">
                            {row.ref_no}
                          </Link>
                        ) : (
                          row.ref_no
                        )}
                        <div className="text-[10px] text-muted-foreground">{row.status}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-foreground">{row.party_name}</div>
                        {row.notes ? <div className="text-[11px] text-muted-foreground truncate max-w-60">{row.notes}</div> : null}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">{row.quantity ?? "—"}</td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold">
                        {fmtOptRupee(row.unit_price)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <PriceDeltaBadge
                          direction={row.price_direction}
                          delta={row.price_delta}
                          percent={row.price_delta_percent}
                          invertGoodBad={row.event_type === "PURCHASE" || row.event_type === "MANUFACTURE"}
                        />
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap font-medium">
                        {fmtOptRupee(row.total_amount)}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {row.estimated_profit !== null && row.estimated_profit !== undefined ? (
                          <span className={`font-semibold ${Number(row.estimated_profit) >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
                            {formatRupee(row.estimated_profit)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </ERPSectionShell>
      )}

      {/* VIEW 2: VENDOR SOURCING & PURCHASE TIMELINE */}
      {view === "sourcing" && (
        <div className="space-y-6">
          <ERPSectionShell
            title="Vendor Sourcing Matrix"
            description="Every vendor supplying or quoting this product, including quote price vs actual purchase price history."
          >
            {vendors.length === 0 ? (
              <ERPEmptyState title="No vendor records yet" description="Link a vendor catalog entry, request an RFQ quote, or post a purchase bill to track vendor sourcing." />
            ) : (
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Vendor</th>
                      <th className="px-3 py-2.5">Vendor SKU</th>
                      <th className="px-3 py-2.5 text-right">Catalog Quote</th>
                      <th className="px-3 py-2.5 text-right">Latest RFQ</th>
                      <th className="px-3 py-2.5 text-right">Times Bought</th>
                      <th className="px-3 py-2.5 text-right">Total Qty</th>
                      <th className="px-3 py-2.5 text-right">Min / Avg / Max Buy</th>
                      <th className="px-3 py-2.5 text-right">Latest Buy Price</th>
                      <th className="px-3 py-2.5 text-right">Total Spend</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {vendors.map((v) => (
                      <tr key={`${v.vendor_id}-${v.vendor_name}`} className="hover:bg-muted/20">
                        <td className="px-3 py-2.5">
                          {v.vendor_id ? (
                            <Link href={`/admin/vendors/${v.vendor_id}`} className="font-semibold text-primary underline underline-offset-4">
                              {v.vendor_name}
                            </Link>
                          ) : (
                            <span className="font-semibold">{v.vendor_name}</span>
                          )}
                          <div className="text-[10px] text-muted-foreground">{v.vendor_code || "—"} {v.lead_time_days ? `· Lead ${v.lead_time_days}d` : ""}</div>
                        </td>
                        <td className="px-3 py-2.5 font-mono">{v.vendor_sku || "—"}</td>
                        <td className="px-3 py-2.5 text-right">{fmtOptRupee(v.base_quote_price)}</td>
                        <td className="px-3 py-2.5 text-right">{fmtOptRupee(v.latest_rfq_price)}</td>
                        <td className="px-3 py-2.5 text-right">{v.purchase_count}</td>
                        <td className="px-3 py-2.5 text-right">{v.total_qty_bought}</td>
                        <td className="px-3 py-2.5 text-right">
                          {v.min_buy_unit_price
                            ? `${formatRupee(v.min_buy_unit_price)} / ${formatRupee(v.avg_buy_unit_price || 0)} / ${formatRupee(v.max_buy_unit_price || 0)}`
                            : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold">
                          {fmtOptRupee(v.latest_buy_unit_price)}
                          {v.latest_buy_date ? <div className="text-[10px] text-muted-foreground">{fmtDate(v.latest_buy_date)}</div> : null}
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(v.total_spend)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            )}
          </ERPSectionShell>

          <ERPSectionShell
            title={`Purchase History & Price Changes (${purchases.length})`}
            description="Every purchase bill, vendor bill, and goods receipt showing exact buy price and up/down variance vs the prior purchase."
          >
            {purchases.length === 0 ? (
              <ERPEmptyState title="No purchases recorded" description="No purchase bills, vendor bills, or goods receipts exist yet for this product." />
            ) : (
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Source / Ref</th>
                      <th className="px-3 py-2.5">Vendor</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Unit Buy Price</th>
                      <th className="px-3 py-2.5">Vs Previous Buy</th>
                      <th className="px-3 py-2.5 text-right">Tax</th>
                      <th className="px-3 py-2.5 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {purchases.map((row) => (
                      <tr key={row.id} className="hover:bg-muted/20">
                        <td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(row.date)}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-medium">{row.ref_no}</div>
                          <div className="text-[10px] text-muted-foreground">{row.source_type.replace(/_/g, " ")} · {row.status}</div>
                        </td>
                        <td className="px-3 py-2.5 font-medium">{row.vendor_name}</td>
                        <td className="px-3 py-2.5 text-right">{row.quantity}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(row.unit_price)}</td>
                        <td className="px-3 py-2.5">
                          <PriceDeltaBadge
                            direction={row.price_direction}
                            delta={row.price_delta}
                            percent={row.price_delta_percent}
                            invertGoodBad
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right">{formatRupee(row.tax_amount)}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(row.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            )}
          </ERPSectionShell>

          {vendor_quotes.length > 0 && (
            <ERPSectionShell title={`Vendor RFQ Quotes (${vendor_quotes.length})`} description="Quoted rates received from vendors prior to ordering.">
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">RFQ Ref</th>
                      <th className="px-3 py-2.5">Vendor</th>
                      <th className="px-3 py-2.5 text-right">Quoted Price</th>
                      <th className="px-3 py-2.5 text-right">Avail Qty</th>
                      <th className="px-3 py-2.5 text-right">Delivery Charge</th>
                      <th className="px-3 py-2.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {vendor_quotes.map((vq) => (
                      <tr key={vq.id}>
                        <td className="px-3 py-2.5">{fmtDate(vq.date)}</td>
                        <td className="px-3 py-2.5 font-mono">{vq.request_no}</td>
                        <td className="px-3 py-2.5 font-medium">{vq.vendor_name}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(vq.quoted_price)}</td>
                        <td className="px-3 py-2.5 text-right">{vq.available_quantity}</td>
                        <td className="px-3 py-2.5 text-right">{formatRupee(vq.delivery_charge)}</td>
                        <td className="px-3 py-2.5">{vq.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            </ERPSectionShell>
          )}
        </div>
      )}

      {/* VIEW 3: MANUFACTURING & CONSUMPTION */}
      {view === "manufacturing" && (
        <div className="space-y-6">
          {p.manufacturing_cost_enabled && (
            <ERPSectionShell
              title="Configured In-House Manufacturing Standard"
              description="Inventory profile manufacturing cost breakdown per output batch."
            >
              <div className="grid gap-3 sm:grid-cols-5 text-xs">
                <div className="rounded-lg border p-3"><div className="text-muted-foreground">Raw Material Cost</div><div className="text-sm font-bold mt-1">{formatRupee(p.manufacturing_raw_material_cost)}</div></div>
                <div className="rounded-lg border p-3"><div className="text-muted-foreground">Labour Cost</div><div className="text-sm font-bold mt-1">{formatRupee(p.manufacturing_labour_cost)}</div></div>
                <div className="rounded-lg border p-3"><div className="text-muted-foreground">Overhead Cost</div><div className="text-sm font-bold mt-1">{formatRupee(p.manufacturing_overhead_cost)}</div></div>
                <div className="rounded-lg border p-3"><div className="text-muted-foreground">Output Qty / Batch</div><div className="text-sm font-bold mt-1">{p.manufacturing_output_qty} {p.unit_of_measure}</div></div>
                <div className="rounded-lg border p-3 bg-amber-50/50 dark:bg-amber-950/20"><div className="text-muted-foreground">Std Mfg Unit Cost</div><div className="text-sm font-bold mt-1">{fmtOptRupee(p.manufacturing_unit_cost)}</div></div>
              </div>
            </ERPSectionShell>
          )}

          {manufacturing.boms.length > 0 && (
            <ERPSectionShell title={`Bill of Materials / Recipes (${manufacturing.boms.length})`} description="Raw materials, accessories, and services required to manufacture this product.">
              <div className="space-y-4">
                {manufacturing.boms.map((bom) => (
                  <div key={bom.id} className="rounded-xl border border-border p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-sm">{bom.bom_no}</span>
                        <span className="ml-2 text-xs text-muted-foreground">Rev {bom.revision_no} · {bom.status}{bom.is_default ? " · Default" : ""}</span>
                      </div>
                      <div className="text-xs font-semibold">
                        Est. BOM Unit Cost: <span className="text-primary">{formatRupee(bom.est_total_bom_cost_per_unit)}</span>
                        <span className="text-muted-foreground ml-2">(Mat {formatRupee(bom.est_material_cost_per_unit)} + Svc {formatRupee(bom.est_service_cost_per_unit)})</span>
                      </div>
                    </div>
                    <DataTableShell>
                      <table className="min-w-full divide-y divide-border text-xs">
                        <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2">Component / Raw Material</th>
                            <th className="px-3 py-2">Type</th>
                            <th className="px-3 py-2 text-right">Qty / Unit</th>
                            <th className="px-3 py-2 text-right">Wastage %</th>
                            <th className="px-3 py-2 text-right">Component Cost</th>
                            <th className="px-3 py-2 text-right">Est. Line Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {bom.materials.map((m) => (
                            <tr key={m.id}>
                              <td className="px-3 py-2">
                                <Link href={`/admin/products/${m.product_id}/timeline`} className="font-medium text-primary underline underline-offset-4">
                                  {m.product_name}
                                </Link>
                                <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">{m.product_code}</span>
                              </td>
                              <td className="px-3 py-2">{m.item_type}</td>
                              <td className="px-3 py-2 text-right">{m.quantity_per_unit} {m.unit_of_measure}</td>
                              <td className="px-3 py-2 text-right">{m.wastage_percent}%</td>
                              <td className="px-3 py-2 text-right">{formatRupee(m.est_unit_cost)}</td>
                              <td className="px-3 py-2 text-right font-semibold">{formatRupee(m.est_line_cost)}</td>
                            </tr>
                          ))}
                          {bom.services.map((svc) => (
                            <tr key={`svc-${svc.id}`}>
                              <td className="px-3 py-2 font-medium">{svc.service_name} <span className="font-mono text-[10px] text-muted-foreground">{svc.service_code}</span></td>
                              <td className="px-3 py-2">SERVICE</td>
                              <td className="px-3 py-2 text-right">{svc.quantity}</td>
                              <td className="px-3 py-2 text-right">0%</td>
                              <td className="px-3 py-2 text-right">{formatRupee(svc.standard_rate)}</td>
                              <td className="px-3 py-2 text-right font-semibold">{formatRupee(svc.est_cost)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </DataTableShell>
                  </div>
                ))}
              </div>
            </ERPSectionShell>
          )}

          {manufacturing.production_jobs.length > 0 && (
            <ERPSectionShell title={`Production Jobs History (${manufacturing.production_jobs.length})`} description="Chronological batches showing material, labour, overhead, total cost, and unit manufactured cost.">
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Job No / BOM</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5 text-right">Output Qty</th>
                      <th className="px-3 py-2.5 text-right">Materials</th>
                      <th className="px-3 py-2.5 text-right">Labour + OH</th>
                      <th className="px-3 py-2.5 text-right">Total Cost</th>
                      <th className="px-3 py-2.5 text-right">Mfg Unit Cost</th>
                      <th className="px-3 py-2.5">Trend</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {manufacturing.production_jobs.map((j) => (
                      <tr key={j.id}>
                        <td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(j.date)}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold">{j.job_no}</div>
                          <div className="text-[10px] text-muted-foreground">{j.bom_no || j.job_type}</div>
                        </td>
                        <td className="px-3 py-2.5">{j.status}</td>
                        <td className="px-3 py-2.5 text-right">{j.completed_output_qty} / {j.planned_output_qty}</td>
                        <td className="px-3 py-2.5 text-right">{formatRupee(j.total_issued_cost)}</td>
                        <td className="px-3 py-2.5 text-right">{formatRupee(Number(j.labor_cost) + Number(j.overhead_cost))}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(j.total_production_cost)}</td>
                        <td className="px-3 py-2.5 text-right font-bold">{fmtOptRupee(j.unit_cost)}</td>
                        <td className="px-3 py-2.5">
                          <PriceDeltaBadge direction={j.price_direction} delta={j.price_delta} percent={j.price_delta_percent} invertGoodBad />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            </ERPSectionShell>
          )}

          {(manufacturing.used_in_boms.length > 0 || manufacturing.consumed_in_jobs.length > 0) && (
            <ERPSectionShell
              title="Where Consumed (Used to Manufacture Finished Goods)"
              description="Finished goods whose BOM recipes or production runs consume this raw material, accessory, or service."
            >
              {manufacturing.used_in_boms.length > 0 && (
                <DataTableShell>
                  <table className="min-w-full divide-y divide-border text-xs">
                    <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5">Finished Good</th>
                        <th className="px-3 py-2.5">BOM</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5 text-right">Qty / Unit</th>
                        <th className="px-3 py-2.5 text-right">Wastage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {manufacturing.used_in_boms.map((ub) => (
                        <tr key={ub.id}>
                          <td className="px-3 py-2.5">
                            <Link href={`/admin/products/${ub.finished_good_product_id}/timeline`} className="font-semibold text-primary underline underline-offset-4">
                              {ub.finished_good_name}
                            </Link>
                            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">{ub.finished_good_code}</span>
                          </td>
                          <td className="px-3 py-2.5 font-mono">{ub.bom_no} (Rev {ub.revision_no})</td>
                          <td className="px-3 py-2.5">{ub.bom_status}</td>
                          <td className="px-3 py-2.5 text-right">{ub.quantity_per_unit}</td>
                          <td className="px-3 py-2.5 text-right">{ub.wastage_percent}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataTableShell>
              )}

              {manufacturing.consumed_in_jobs.length > 0 && (
                <div className="mt-4">
                  <DataTableShell>
                    <table className="min-w-full divide-y divide-border text-xs">
                      <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2.5">Date</th>
                          <th className="px-3 py-2.5">Production Job</th>
                          <th className="px-3 py-2.5">For Finished Good</th>
                          <th className="px-3 py-2.5">Entry</th>
                          <th className="px-3 py-2.5 text-right">Qty Used</th>
                          <th className="px-3 py-2.5 text-right">Unit Cost</th>
                          <th className="px-3 py-2.5 text-right">Total Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {manufacturing.consumed_in_jobs.map((cj) => (
                          <tr key={cj.id}>
                            <td className="px-3 py-2.5">{fmtDate(cj.date)}</td>
                            <td className="px-3 py-2.5 font-mono">{cj.job_no}</td>
                            <td className="px-3 py-2.5">
                              <Link href={`/admin/products/${cj.finished_good_product_id}/timeline`} className="font-medium text-primary underline underline-offset-4">
                                {cj.finished_good_name}
                              </Link>
                            </td>
                            <td className="px-3 py-2.5">{cj.entry_kind}</td>
                            <td className="px-3 py-2.5 text-right">{cj.quantity}</td>
                            <td className="px-3 py-2.5 text-right">{fmtOptRupee(cj.unit_cost)}</td>
                            <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(cj.line_total_cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </DataTableShell>
                </div>
              )}
            </ERPSectionShell>
          )}

          {!p.manufacturing_cost_enabled &&
            manufacturing.boms.length === 0 &&
            manufacturing.production_jobs.length === 0 &&
            manufacturing.used_in_boms.length === 0 &&
            manufacturing.consumed_in_jobs.length === 0 && (
              <ERPEmptyState
                title="No manufacturing or BOM activity"
                description="This product is sourced from vendors or has not been linked to any manufacturing BOM or production job yet."
              />
            )}
        </div>
      )}

      {/* VIEW 4: SALES, CONTRACTS & CREDIT NOTES */}
      {view === "sales" && (
        <div className="space-y-6">
          <ERPSectionShell
            title={`Sales & Invoices (${sales.length})`}
            description="Every direct sale and non-direct invoice showing selling price, estimated COGS at that date, gross profit, and sell-price trend."
          >
            {sales.length === 0 ? (
              <ERPEmptyState title="No sales recorded yet" description="No direct sales or billing invoices have been issued for this product yet." />
            ) : (
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Ref No</th>
                      <th className="px-3 py-2.5">Customer</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Net Sell / Unit</th>
                      <th className="px-3 py-2.5">Sell Price Delta</th>
                      <th className="px-3 py-2.5 text-right">Revenue (Ex-Tax)</th>
                      <th className="px-3 py-2.5 text-right">Est. COGS</th>
                      <th className="px-3 py-2.5 text-right">Est. Profit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {sales.map((sRow) => (
                      <tr key={sRow.id}>
                        <td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(sRow.date)}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-medium">{sRow.ref_no}</div>
                          <div className="text-[10px] text-muted-foreground">{sRow.channel.replace(/_/g, " ")} · {sRow.status}</div>
                        </td>
                        <td className="px-3 py-2.5 font-medium">{sRow.customer_name}</td>
                        <td className="px-3 py-2.5 text-right">{sRow.quantity}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(sRow.unit_price)}</td>
                        <td className="px-3 py-2.5">
                          <PriceDeltaBadge direction={sRow.price_direction} delta={sRow.price_delta} percent={sRow.price_delta_percent} />
                        </td>
                        <td className="px-3 py-2.5 text-right font-medium">{formatRupee(sRow.taxable_value)}</td>
                        <td className="px-3 py-2.5 text-right">{fmtOptRupee(sRow.est_cogs)}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">
                          {sRow.est_profit !== null ? (
                            <span className={Number(sRow.est_profit) >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
                              {formatRupee(sRow.est_profit)}
                              {sRow.margin_percent ? ` (${sRow.margin_percent}%)` : ""}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            )}
          </ERPSectionShell>

          {contracts.length > 0 && (
            <ERPSectionShell title={`EMI / Rent / Lease Contracts (${contracts.length})`} description="Subscriptions and multi-item rentals/leases referencing this product.">
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Start Date</th>
                      <th className="px-3 py-2.5">Contract</th>
                      <th className="px-3 py-2.5">Customer</th>
                      <th className="px-3 py-2.5">Plan / Tenure</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Base Price</th>
                      <th className="px-3 py-2.5">Price Delta</th>
                      <th className="px-3 py-2.5 text-right">Monthly</th>
                      <th className="px-3 py-2.5 text-right">Total Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {contracts.map((c) => (
                      <tr key={c.id}>
                        <td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(c.date)}</td>
                        <td className="px-3 py-2.5 font-mono">
                          <Link href={`/admin/subscriptions/${c.subscription_id}`} className="font-semibold text-primary underline underline-offset-4">
                            {c.subscription_number}
                          </Link>
                          <div className="text-[10px] text-muted-foreground">{c.status}</div>
                        </td>
                        <td className="px-3 py-2.5">{c.customer_name}</td>
                        <td className="px-3 py-2.5">{c.plan_type} · {c.tenure_months}m</td>
                        <td className="px-3 py-2.5 text-right">{c.quantity}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(c.unit_price)}</td>
                        <td className="px-3 py-2.5">
                          <PriceDeltaBadge direction={c.price_direction} delta={c.price_delta} percent={c.price_delta_percent} />
                        </td>
                        <td className="px-3 py-2.5 text-right">{formatRupee(c.monthly_amount)}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{formatRupee(c.total_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            </ERPSectionShell>
          )}

          {credit_notes.length > 0 && (
            <ERPSectionShell title={`Sales Returns / Credit Notes (${credit_notes.length})`} description="Credit adjustments reducing realized revenue.">
              <DataTableShell>
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5">Date</th>
                      <th className="px-3 py-2.5">Credit Note</th>
                      <th className="px-3 py-2.5">Customer</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Taxable Reduction</th>
                      <th className="px-3 py-2.5 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {credit_notes.map((cn) => (
                      <tr key={cn.id}>
                        <td className="px-3 py-2.5">{fmtDate(cn.date)}</td>
                        <td className="px-3 py-2.5 font-mono">{cn.ref_no}</td>
                        <td className="px-3 py-2.5">{cn.customer_name}</td>
                        <td className="px-3 py-2.5 text-right">{cn.quantity}</td>
                        <td className="px-3 py-2.5 text-right text-rose-600">−{formatRupee(cn.taxable_value)}</td>
                        <td className="px-3 py-2.5 text-right font-semibold text-rose-600">−{formatRupee(cn.line_total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableShell>
            </ERPSectionShell>
          )}
        </div>
      )}

      {/* VIEW 5: PRICE UP / DOWN TRACE */}
      {view === "price-trace" && (
        <ERPSectionShell
          title={`Price Up/Down Trace (${price_history.length} price points)`}
          description="Unified buy price, manufacturing cost, selling price, and contract rate fluctuations tracked chronologically."
        >
          {price_history.length === 0 ? (
            <ERPEmptyState title="No historical price movements yet" description="Record purchases, production runs, sales, or contracts to trace unit price up/down movements." />
          ) : (
            <DataTableShell>
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/40 text-left uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">Date</th>
                    <th className="px-3 py-2.5">Stream</th>
                    <th className="px-3 py-2.5">Ref No</th>
                    <th className="px-3 py-2.5">Vendor / Customer / Source</th>
                    <th className="px-3 py-2.5 text-right">Previous Price</th>
                    <th className="px-3 py-2.5 text-right">Unit Price</th>
                    <th className="px-3 py-2.5">Up / Down Change</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {price_history.map((ph) => {
                    const isCostSide = ph.kind === "BUY" || ph.kind === "MANUFACTURE";
                    return (
                      <tr key={ph.id}>
                        <td className="px-3 py-2.5 whitespace-nowrap">{fmtDate(ph.date)}</td>
                        <td className="px-3 py-2.5">
                          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${isCostSide ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300" : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"}`}>
                            {isCostSide ? <ArrowDownRight className="h-2.5 w-2.5" /> : <ArrowUpRight className="h-2.5 w-2.5" />}
                            {ph.channel}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono">{ph.ref_no}</td>
                        <td className="px-3 py-2.5 font-medium">{ph.party_name}</td>
                        <td className="px-3 py-2.5 text-right text-muted-foreground">{fmtOptRupee(ph.previous_unit_price)}</td>
                        <td className="px-3 py-2.5 text-right font-bold">{formatRupee(ph.unit_price)}</td>
                        <td className="px-3 py-2.5">
                          <PriceDeltaBadge
                            direction={ph.price_direction}
                            delta={ph.price_delta}
                            percent={ph.price_delta_percent}
                            invertGoodBad={isCostSide}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DataTableShell>
          )}
        </ERPSectionShell>
      )}
    </div>
  );
}
