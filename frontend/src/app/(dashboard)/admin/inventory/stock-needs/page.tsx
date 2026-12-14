"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ClipboardList,
  Package,
  RefreshCw,
  Truck,
} from "lucide-react";

import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { StockNeedsOperationalWorkspace } from "@/components/workspace/StockNeedsOperationalWorkspace";
import { ROUTES } from "@/lib/routes";
import { listStockLocations, type StockLocation } from "@/services/inventory";
import { listVendors, type Vendor } from "@/services/vendors";
import {
  getSellToDeliveredReport,
  listStockNeeds,
  requestSelectionStockRefill,
  type SellToDeliveredReportResponse,
  type StockNeedRow,
} from "@/services/inventory-ops";

type TabId = "requests" | "stock-report" | "pipeline";

const PIPELINE_STAGE_META: Array<{
  key: keyof NonNullable<SellToDeliveredReportResponse["pipeline"]>["stage_counts"];
  label: string;
  filterKey: string;
  tone: string;
}> = [
  { key: "SOLD_OR_CONTRACTED", label: "Sold / Contracted", filterKey: "ALL", tone: "border-slate-300 bg-slate-50 text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" },
  { key: "NEEDS_REFILL", label: "Needs Refill / Blocked", filterKey: "NEEDS_REFILL", tone: "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200" },
  { key: "PROCUREMENT_ORDERED", label: "PR / PO Ordered", filterKey: "PROCUREMENT_ORDERED", tone: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" },
  { key: "STOCK_CLEARED_READY", label: "Stock Cleared / Ready", filterKey: "STOCK_CLEARED_READY", tone: "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200" },
  { key: "IN_DELIVERY", label: "In Delivery / Transit", filterKey: "IN_DELIVERY", tone: "border-indigo-300 bg-indigo-50 text-indigo-900 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200" },
  { key: "DELIVERED", label: "Delivered / Completed", filterKey: "DELIVERED", tone: "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" },
];

function StockNeedsWorkspaceContent() {
  const searchParams = useSearchParams();
  const initialTabParam = (searchParams.get("tab") || "").toLowerCase();
  const initialTab: TabId =
    initialTabParam === "stock-report"
      ? "stock-report"
      : initialTabParam === "pipeline"
        ? "pipeline"
        : "requests";
  const initialStageParam = (searchParams.get("stage") || "ALL").toUpperCase();

  const [activeTab, setActiveTab] = useState<TabId>(initialTab);
  const [rows, setRows] = useState<StockNeedRow[]>([]);
  const [count, setCount] = useState<number>(0);
  const [report, setReport] = useState<SellToDeliveredReportResponse | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [stockLocations, setStockLocations] = useState<StockLocation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Filters
  const [channelFilter, setChannelFilter] = useState("ALL");
  const [itemTypeFilter, setItemTypeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ACTIVE");
  const [stageFilter, setStageFilter] = useState(initialStageParam || "ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Quick raise refill feedback on Stock vs Refill tab
  const [raisingProductId, setRaisingProductId] = useState<number | null>(null);
  const [reportNotice, setReportNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const needParams: Record<string, string> = { limit: "150" };
      if (statusFilter && statusFilter !== "ALL") needParams.status = statusFilter;
      if (channelFilter !== "ALL") needParams.channel = channelFilter;
      if (itemTypeFilter !== "ALL") needParams.item_type = itemTypeFilter;
      if (searchQuery.trim()) needParams.q = searchQuery.trim();

      const reportParams: Record<string, string> = { limit: "150" };
      if (channelFilter !== "ALL") reportParams.channel = channelFilter;
      if (itemTypeFilter !== "ALL") reportParams.item_type = itemTypeFilter;
      if (stageFilter !== "ALL") reportParams.stage = stageFilter;
      if (searchQuery.trim()) reportParams.q = searchQuery.trim();

      const [needsRes, reportRes, vendorsRes, locsRes] = await Promise.all([
        listStockNeeds(needParams),
        getSellToDeliveredReport(reportParams),
        listVendors({ page_size: 200 }).catch(() => ({ results: [] })),
        listStockLocations({ page_size: 100 }).catch(() => ({ results: [] })),
      ]);
      setRows(needsRes.results ?? []);
      setCount(typeof needsRes.count === "number" ? needsRes.count : (needsRes.results ?? []).length);
      setReport(reportRes);
      setVendors(Array.isArray(vendorsRes) ? vendorsRes : (vendorsRes.results ?? []));
      setStockLocations(Array.isArray(locsRes) ? locsRes : (locsRes.results ?? []));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load stock refill workspace.");
    } finally {
      setLoading(false);
    }
  }, [channelFilter, itemTypeFilter, searchQuery, stageFilter, statusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleRaiseProductRefill(productId: number, productName: string, recommendedQty: string) {
    setRaisingProductId(productId);
    setReportNotice(null);
    try {
      const res = await requestSelectionStockRefill({
        product_id: productId,
        channel: "DIRECT_SALE",
        requested_quantity: recommendedQty || "1.000",
        note: `Raised from Admin Stock vs Refill Report for ${productName}.`,
      });
      setReportNotice(res.message || `Created refill request for ${productName}.`);
      await loadAll();
      setActiveTab("requests");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to raise stock refill request.");
    } finally {
      setRaisingProductId(null);
    }
  }

  const sp = report?.stock_posture;
  const sc = report?.pipeline?.stage_counts;

  return (
    <ERPPageShell
      eyebrow="Inventory & Fulfillment Control"
      title="Stock Needs, Refill Clearing & Sell-to-Delivered"
      subtitle="Clear low-stock & out-of-stock requests from Contracts (SFEMI/Rent/Lease), Direct Sales & B2B Sales, inspect live stock vs refill posture, and track Sell-to-Delivered procedure completion."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Inventory", href: ROUTES.admin.inventory },
        { label: "Stock Needs & Refill" },
      ]}
      statusBadge={{
        label: sp ? `${sp.needs_refill_count} Need Refill` : "Stock Queue",
        tone: sp && sp.needs_refill_count > 0 ? "warning" : "success",
      }}
      actions={[
        { label: "Stock on Hand", href: ROUTES.admin.inventoryStockOnHand, variant: "secondary" },
        { label: "Purchase Requests", href: ROUTES.admin.purchaseRequests, variant: "secondary" },
        { label: "Purchase Orders", href: ROUTES.admin.purchaseOrders, variant: "secondary" },
        { label: "Deliveries", href: ROUTES.admin.deliveries, variant: "secondary" },
      ]}
      stats={[
        {
          label: "Open Refill Requests",
          value: loading ? "—" : sp?.open_refill_requests_count ?? count,
          tone: (sp?.open_refill_requests_count ?? count) > 0 ? "warning" : "success",
        },
        {
          label: "Products In Stock (Healthy)",
          value: loading ? "—" : `${sp?.healthy_in_stock_count ?? 0} / ${sp?.total_products ?? 0}`,
          tone: "success",
        },
        {
          label: "Low Stock / Out of Stock",
          value: loading ? "—" : `${sp?.low_stock_count ?? 0} / ${sp?.out_of_stock_count ?? 0}`,
          tone: (sp?.needs_refill_count ?? 0) > 0 ? "danger" : "success",
        },
        {
          label: "Pipeline Blocked / Ready / Delivered",
          value: loading || !sc ? "—" : `${sc.NEEDS_REFILL} / ${sc.STOCK_CLEARED_READY} / ${sc.DELIVERED}`,
          tone: (sc?.NEEDS_REFILL ?? 0) > 0 ? "warning" : "info",
        },
      ]}
    >
      <div className="space-y-5">
        {/* Tabs + Shared Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: "requests" as const, label: `Stock & Refill Requests (${count})`, icon: BellRing },
              { id: "stock-report" as const, label: `Live Stock vs Refill Report (${sp?.needs_refill_count ?? 0} alert)`, icon: Package },
              { id: "pipeline" as const, label: `Sell-to-Delivered Procedure (${sc?.SOLD_OR_CONTRACTED ?? 0})`, icon: Truck },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    isActive
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "border border-border bg-background text-foreground hover:bg-muted"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              aria-label="Filter by sales channel"
            >
              <option value="ALL">All Channels</option>
              <option value="CONTRACT">Contracts (SFEMI / Rent / Lease)</option>
              <option value="DIRECT_SALE">Direct Sale</option>
              <option value="B2B_SALE">B2B Sale</option>
              {activeTab === "requests" && <option value="LOW_STOCK">Low Stock Alerts</option>}
            </select>
            <select
              value={itemTypeFilter}
              onChange={(e) => setItemTypeFilter(e.target.value)}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              aria-label="Filter by product type"
            >
              <option value="ALL">All Item Types</option>
              <option value="FINISHED_GOOD">Finished Goods</option>
              <option value="ACCESSORY">Accessories</option>
              <option value="RAW_MATERIAL">Raw Materials</option>
            </select>
            {activeTab === "requests" && (
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
                aria-label="Filter by request status"
              >
                <option value="ACTIVE">All Active (Open / Review / Ordered)</option>
                <option value="OPEN">Open Only</option>
                <option value="IN_REVIEW">PR In Review</option>
                <option value="ORDERED">PO Ordered</option>
                <option value="FULFILLED">Cleared / Fulfilled</option>
                <option value="CANCELLED">Cancelled</option>
                <option value="ALL">All Statuses</option>
              </select>
            )}
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search item, need, customer, ref…"
              className="h-8 w-52 rounded-lg border border-border bg-background px-2.5 text-xs"
            />
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold hover:bg-muted"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {reportNotice && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{reportNotice}</span>
          </div>
        )}

        {loading ? <ERPLoadingState label="Loading live stock, refill requests, and delivery pipeline…" /> : null}
        {!loading && error ? <ERPErrorState title="Unable to load stock workspace" description={error} /> : null}

        {/* TAB 1: Hybrid Stock & Refill Queue */}
        {!loading && !error && activeTab === "requests" && (
          <ERPSectionShell
            title="Admin Stock & Refill Clearing Workbench"
            description="Select any request to post a Quick Stock Refill (direct StockAdjustment IN), Convert to Purchase Request / PO, or Recheck availability to unblock deliveries."
          >
            <StockNeedsOperationalWorkspace
              rows={rows}
              count={count}
              onRefresh={loadAll}
              vendors={vendors}
              stockLocations={stockLocations}
            />
          </ERPSectionShell>
        )}

        {/* TAB 2: Live Stock vs Refill Report */}
        {!loading && !error && activeTab === "stock-report" && report && (
          <div className="space-y-5">
            <ERPSectionShell
              title="Live Stock Posture by Category (Finished Goods, Accessories & Raw Materials)"
              description="Live count of products currently in stock vs needing stock refill, plus total physical available and required refill units."
            >
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="min-w-full divide-y divide-border text-xs">
                  <thead className="bg-muted/50 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-semibold">Category / Type</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Total Products</th>
                      <th className="px-3 py-2.5 text-right font-semibold text-emerald-700">In Stock (Healthy)</th>
                      <th className="px-3 py-2.5 text-right font-semibold text-amber-700">Low Stock</th>
                      <th className="px-3 py-2.5 text-right font-semibold text-rose-700">Out of Stock</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Products Need Refill</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Units Available</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Units Need Refill</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Open Requests</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border bg-card tabular-nums">
                    {report.by_item_type.map((row) => (
                      <tr key={row.item_type} className="hover:bg-muted/20">
                        <td className="px-3 py-2.5 font-semibold text-foreground">{row.label}</td>
                        <td className="px-3 py-2.5 text-right">{row.total_products}</td>
                        <td className="px-3 py-2.5 text-right font-semibold text-emerald-700">{row.healthy_in_stock_count}</td>
                        <td className="px-3 py-2.5 text-right font-semibold text-amber-700">{row.low_stock_count}</td>
                        <td className="px-3 py-2.5 text-right font-semibold text-rose-700">{row.out_of_stock_count}</td>
                        <td className="px-3 py-2.5 text-right font-bold">{row.needs_refill_count}</td>
                        <td className="px-3 py-2.5 text-right">{row.total_available_qty}</td>
                        <td className="px-3 py-2.5 text-right font-bold text-rose-700">{row.total_refill_qty_needed}</td>
                        <td className="px-3 py-2.5 text-right font-semibold">{row.open_refill_requests_count}</td>
                      </tr>
                    ))}
                  </tbody>
                  {sp && (
                    <tfoot className="bg-muted/40 font-bold text-xs tabular-nums border-t border-border">
                      <tr>
                        <td className="px-3 py-2.5">All Categories Total</td>
                        <td className="px-3 py-2.5 text-right">{sp.total_products}</td>
                        <td className="px-3 py-2.5 text-right text-emerald-700">{sp.healthy_in_stock_count}</td>
                        <td className="px-3 py-2.5 text-right text-amber-700">{sp.low_stock_count}</td>
                        <td className="px-3 py-2.5 text-right text-rose-700">{sp.out_of_stock_count}</td>
                        <td className="px-3 py-2.5 text-right">{sp.needs_refill_count}</td>
                        <td className="px-3 py-2.5 text-right">{sp.total_available_qty}</td>
                        <td className="px-3 py-2.5 text-right text-rose-700">{sp.total_refill_qty_needed}</td>
                        <td className="px-3 py-2.5 text-right">{sp.open_refill_requests_count}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </ERPSectionShell>

            <ERPSectionShell
              title={`Products Requiring Stock Refill (${report.refill_products.length})`}
              description="Finished Goods, Accessories, and Raw Materials currently below reorder threshold, out of stock, or carrying open sale/contract requests."
            >
              {report.refill_products.length === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800">
                  All tracked items are currently above reorder thresholds with zero open refill requests.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="min-w-full divide-y divide-border text-xs">
                    <thead className="bg-muted/50 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold">Item</th>
                        <th className="px-3 py-2 text-left font-semibold">Type</th>
                        <th className="px-3 py-2 text-right font-semibold">On Hand / Avail</th>
                        <th className="px-3 py-2 text-right font-semibold">Reorder Min</th>
                        <th className="px-3 py-2 text-right font-semibold">Recommended Refill</th>
                        <th className="px-3 py-2 text-left font-semibold">Posture</th>
                        <th className="px-3 py-2 text-left font-semibold">Open Request / PR / PO</th>
                        <th className="px-3 py-2 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border bg-card tabular-nums">
                      {report.refill_products.map((prod) => (
                        <tr key={prod.product_id} className="hover:bg-muted/20">
                          <td className="px-3 py-2">
                            <div className="font-semibold text-foreground">{prod.product_name}</div>
                            <div className="font-mono text-[10px] text-muted-foreground">
                              {prod.product_code || prod.sku || `P-${prod.product_id}`}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">{prod.item_type}</td>
                          <td className="px-3 py-2 text-right">
                            <span>{prod.on_hand_qty}</span> /{" "}
                            <strong className={prod.stock_health === "OUT_OF_STOCK" ? "text-rose-600" : "text-amber-700"}>
                              {prod.available_qty}
                            </strong>
                          </td>
                          <td className="px-3 py-2 text-right">{prod.reorder_level_qty}</td>
                          <td className="px-3 py-2 text-right font-bold text-primary">
                            {prod.recommended_refill_qty}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                prod.stock_health === "OUT_OF_STOCK"
                                  ? "border-rose-300 bg-rose-100 text-rose-800"
                                  : prod.stock_health === "LOW_STOCK"
                                    ? "border-amber-300 bg-amber-100 text-amber-800"
                                    : "border-emerald-300 bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              {prod.stock_health.replaceAll("_", " ")}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            {prod.latest_need_no ? (
                              <div>
                                <span className="font-mono font-semibold">{prod.latest_need_no}</span>
                                <span className="text-[10px] text-muted-foreground ml-1">
                                  ({prod.open_needs_count} open)
                                </span>
                                {(prod.purchase_order_no || prod.purchase_request_no) && (
                                  <div className="text-[10px] text-blue-700 font-mono">
                                    {prod.purchase_order_no ? `PO ${prod.purchase_order_no}` : `PR ${prod.purchase_request_no}`}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">No request yet</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {prod.latest_need_id ? (
                              <button
                                type="button"
                                onClick={() => setActiveTab("requests")}
                                className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/20"
                              >
                                Clear / Refill <ArrowRight className="h-3 w-3" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={raisingProductId === prod.product_id}
                                onClick={() =>
                                  void handleRaiseProductRefill(
                                    prod.product_id,
                                    prod.product_name,
                                    prod.recommended_refill_qty
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded border border-amber-400 bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-200 disabled:opacity-50"
                              >
                                <ClipboardList className="h-3 w-3" />
                                {raisingProductId === prod.product_id ? "Raising…" : "Raise & Clear Request"}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </ERPSectionShell>
          </div>
        )}

        {/* TAB 3: Sell-to-Delivered Procedure Pipeline */}
        {!loading && !error && activeTab === "pipeline" && report && (
          <div className="space-y-5">
            {/* 6-Stage Interactive Procedure Funnel */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              {PIPELINE_STAGE_META.map((st) => {
                const val = report.pipeline.stage_counts[st.key] ?? 0;
                const active = stageFilter === st.filterKey;
                return (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => setStageFilter(st.filterKey)}
                    className={`rounded-xl border p-3 text-left transition ${st.tone} ${
                      active ? "ring-2 ring-primary ring-offset-1" : "hover:opacity-90"
                    }`}
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wide opacity-80">{st.label}</div>
                    <div className="mt-1 text-2xl font-bold tabular-nums">{val}</div>
                  </button>
                );
              })}
            </div>

            <ERPSectionShell
              title={`Sell-to-Delivered End-to-End Tracker (${report.pipeline.total_matching})`}
              description="Tracks every Contract (SFEMI / Rent / Lease), Direct Sale, and B2B Bill from order capture -> stock shortage / refill -> PR/PO procurement -> stock cleared -> delivery dispatch -> delivered."
            >
              {report.pipeline.items.length === 0 ? (
                <div className="rounded-xl border border-border bg-card p-6 text-center text-xs text-muted-foreground">
                  No contracts, direct sales, or B2B bills match the selected stage / channel filter.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="min-w-full divide-y divide-border text-xs">
                    <thead className="bg-muted/50 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold">Channel &amp; Ref</th>
                        <th className="px-3 py-2 text-left font-semibold">Party</th>
                        <th className="px-3 py-2 text-left font-semibold">Items Sold / Contracted</th>
                        <th className="px-3 py-2 text-left font-semibold">Stock Posture</th>
                        <th className="px-3 py-2 text-left font-semibold">Procurement / Refill</th>
                        <th className="px-3 py-2 text-left font-semibold">Procedure Stage</th>
                        <th className="px-3 py-2 text-right font-semibold">Next Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border bg-card">
                      {report.pipeline.items.map((row) => (
                        <tr key={row.record_key} className="hover:bg-muted/20">
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <Link href={row.detail_route} className="font-mono font-bold text-primary hover:underline">
                              {row.reference_no}
                            </Link>
                            <div className="text-[10px] text-muted-foreground">
                              {row.channel} · {row.sub_channel}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-foreground">{row.party_name}</div>
                            {row.party_phone && (
                              <div className="text-[10px] font-mono text-muted-foreground">{row.party_phone}</div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 max-w-[260px]">
                            <div className="truncate font-medium text-foreground" title={row.items_summary}>
                              {row.items_summary || "—"}
                            </div>
                            <div className="mt-0.5 flex flex-wrap gap-1">
                              {row.item_types.map((t) => (
                                <span key={t} className="rounded border border-border bg-muted/40 px-1 text-[9px] font-semibold">
                                  {t}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                row.stock_badge === "SHORTAGE"
                                  ? "border-rose-300 bg-rose-100 text-rose-800"
                                  : row.stock_badge === "LOW_STOCK"
                                    ? "border-amber-300 bg-amber-100 text-amber-800"
                                    : "border-emerald-300 bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              {row.stock_badge === "SHORTAGE"
                                ? "Stock Short"
                                : row.stock_badge === "LOW_STOCK"
                                  ? "Low Stock"
                                  : "In Stock"}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap font-mono text-[11px]">
                            {row.primary_need_no ? (
                              <div>
                                <span>{row.primary_need_no}</span>
                                {row.po_numbers.length > 0 && (
                                  <div className="text-[10px] text-indigo-700">PO: {row.po_numbers.join(", ")}</div>
                                )}
                                {row.pr_numbers.length > 0 && row.po_numbers.length === 0 && (
                                  <div className="text-[10px] text-blue-700">PR: {row.pr_numbers.join(", ")}</div>
                                )}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                                row.workflow_stage === "DELIVERED"
                                  ? "border-emerald-300 bg-emerald-100 text-emerald-800"
                                  : row.workflow_stage === "NEEDS_REFILL"
                                    ? "border-rose-300 bg-rose-100 text-rose-800"
                                    : row.workflow_stage === "PROCUREMENT_ORDERED"
                                      ? "border-amber-300 bg-amber-100 text-amber-900"
                                      : "border-sky-300 bg-sky-100 text-sky-800"
                              }`}
                            >
                              {row.workflow_stage === "NEEDS_REFILL" && <AlertTriangle className="h-2.5 w-2.5" />}
                              {row.workflow_stage_label}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            {row.workflow_stage === "NEEDS_REFILL" || row.workflow_stage === "PROCUREMENT_ORDERED" ? (
                              <button
                                type="button"
                                onClick={() => setActiveTab("requests")}
                                className="inline-flex items-center gap-1 rounded border border-amber-400 bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-200"
                              >
                                Clear / Refill
                              </button>
                            ) : (
                              <Link
                                href={row.detail_route}
                                className="inline-flex items-center gap-1 rounded border border-border bg-background px-2.5 py-1 text-[11px] font-semibold hover:bg-muted"
                              >
                                Open <ArrowRight className="h-3 w-3" />
                              </Link>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </ERPSectionShell>
          </div>
        )}
      </div>
    </ERPPageShell>
  );
}

export default function StockNeedsPage() {
  return (
    <Suspense fallback={<ERPLoadingState label="Loading stock needs workspace…" />}>
      <StockNeedsWorkspaceContent />
    </Suspense>
  );
}
