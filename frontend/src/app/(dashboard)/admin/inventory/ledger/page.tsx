"use client";

import Link from "next/link";
import { useEffect, useState, useCallback } from "react";
import { Download, ChevronLeft, ChevronRight, Loader2, RefreshCw, CheckCircle2, AlertCircle } from "lucide-react";

import { accountingDate, accountingErrorMessage, accountingMoney } from "@/components/accounting/shared";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { ROUTES } from "@/lib/routes";
import { resyncAllInvoicesStock } from "@/services/direct-sale-workspace";
import {
  listStockLedger,
  exportStockLedgerCSV,
  downloadCSV,
  type StockLedgerResult,
  type StockLedgerListResponse,
} from "@/services/inventory";

const MOVEMENT_TYPE_OPTIONS = [
  { value: "OPENING_BALANCE_IN", label: "Opening Balance In" },
  { value: "PURCHASE_IN", label: "Purchase In" },
  { value: "PURCHASE_RECEIVE", label: "Purchase Receive" },
  { value: "SALE_OUT", label: "Sale Out" },
  { value: "EMI_DELIVERY_OUT", label: "EMI Delivery Out" },
  { value: "EMI_RETURN_IN", label: "EMI Return In" },
  { value: "RENT_HANDOVER_OUT", label: "Rent Handover Out" },
  { value: "RENT_RETURN_IN", label: "Rent Return In" },
  { value: "LEASE_HANDOVER_OUT", label: "Lease Handover Out" },
  { value: "LEASE_RETURN_IN", label: "Lease Return In" },
  { value: "CUSTOMER_RETURN", label: "Customer Return" },
  { value: "SALE_RETURN_IN", label: "Sale Return In" },
  { value: "PRODUCTION_ISSUE_OUT", label: "Production Issue Out" },
  { value: "PRODUCTION_RETURN_IN", label: "Production Return In" },
  { value: "PRODUCTION_RECEIPT_IN", label: "Production Receipt In" },
  { value: "PRODUCTION_OUTPUT", label: "Production Output" },
  { value: "PURCHASE_RETURN_OUT", label: "Purchase Return Out" },
  { value: "VENDOR_RETURN", label: "Vendor Return / Repair" },
  { value: "DELIVERY_OUT", label: "Delivery Out" },
  { value: "PRODUCTION_CONSUME", label: "Production Consume" },
  { value: "ADJUSTMENT_IN", label: "Adjustment In" },
  { value: "ADJUSTMENT_OUT", label: "Adjustment Out" },
  { value: "TRANSFER_IN", label: "Transfer In" },
  { value: "TRANSFER_OUT", label: "Transfer Out" },
  { value: "DAMAGE", label: "Damage" },
  { value: "MAINTENANCE_HOLD", label: "Maintenance Hold" },
  { value: "MAINTENANCE_RELEASE", label: "Maintenance Release" },
  { value: "QUALITY_HOLD", label: "Quality Hold" },
  { value: "QUALITY_RELEASE", label: "Quality Release" },
  { value: "STOCK_ADJUSTMENT", label: "Stock Adjustment" },
];

function QtyCell({ row }: { row: StockLedgerResult }) {
  const inQty = parseFloat(row.quantity_in || "0");
  const outQty = parseFloat(row.quantity_out || "0");
  if (inQty > 0 && outQty > 0) {
    return (
      <span className="text-xs">
        <span className="text-green-600 font-semibold">+{inQty.toFixed(2)}</span>
        {" / "}
        <span className="text-red-600 font-semibold">−{outQty.toFixed(2)}</span>
      </span>
    );
  }
  if (inQty > 0) return <span className="text-green-600 font-semibold">+{inQty.toFixed(2)}</span>;
  if (outQty > 0) return <span className="text-red-600 font-semibold">−{outQty.toFixed(2)}</span>;
  return <span className="text-muted-foreground">—</span>;
}

export default function StockLedgerPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [searchQuery, setSearchQuery] = useState("");
  const [movementType, setMovementType] = useState("");
  const [referenceModel, setReferenceModel] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const [data, setData] = useState<StockLedgerListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [resyncNotice, setResyncNotice] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleResyncAllStock = async () => {
    setResyncing(true);
    setResyncNotice(null);
    try {
      const res = await resyncAllInvoicesStock();
      setResyncNotice({
        tone: "success",
        message: res.message || "Bundled stock movements successfully synchronized.",
      });
      await loadLedger();
    } catch (err: unknown) {
      setResyncNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Failed to sync stock movements.",
      });
    } finally {
      setResyncing(false);
    }
  };

  const loadLedger = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await listStockLedger({
        search: searchQuery || undefined,
        movement_type: movementType || undefined,
        reference_model: referenceModel || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        page,
        page_size: pageSize,
      });
      setData(response);
    } catch (err) {
      setError(accountingErrorMessage(err, "Failed to load ledger."));
    } finally {
      setLoading(false);
    }
  }, [searchQuery, movementType, referenceModel, startDate, endDate, page, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, movementType, referenceModel, startDate, endDate]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  const handleExportCSV = async () => {
    setExporting(true);
    try {
      const blob = await exportStockLedgerCSV({
        search: searchQuery || undefined,
        movement_type: movementType || undefined,
        reference_model: referenceModel || undefined,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
      });
      downloadCSV(blob, `stock-ledger-${new Date().toISOString().split("T")[0]}.csv`);
    } catch (err) {
      setError(accountingErrorMessage(err, "Failed to export CSV."));
    } finally {
      setExporting(false);
    }
  };

  const rows: StockLedgerResult[] = data?.results ?? [];

  return (
    <ERPPageShell
      eyebrow="Inventory"
      title="Stock Ledger (Immutable Log)"
      subtitle="Immutable transaction history with KPI summary and reference traceability."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Inventory", href: ROUTES.admin.inventory },
        { label: "Ledger" },
      ]}
      statusBadge={{ label: "Audit Trail", tone: "info" }}
      stats={[
        {
          label: "Total Inbound",
          value: loading ? "—" : data?.summary?.total_inbound ? parseFloat(data.summary.total_inbound).toFixed(0) : "0",
          tone: "success",
        },
        {
          label: "Total Outbound",
          value: loading ? "—" : data?.summary?.total_outbound ? parseFloat(data.summary.total_outbound).toFixed(0) : "0",
          tone: "warning",
        },
        {
          label: "Net Change",
          value: loading ? "—" : data?.summary?.net_change ? parseFloat(data.summary.net_change).toFixed(0) : "0",
          tone: "info",
        },
      ]}
      headerMode="erp"
    >
      <div className="space-y-6">
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        {/* Filter Controls */}
        <div className="border rounded-lg p-4 bg-card space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="f-search" className="block text-sm font-medium text-foreground mb-2">Search</label>
              <input id="f-search"
                type="text"
                placeholder="Product, SKU, reference..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                disabled={loading}
                className="w-full px-3 py-2 border rounded-md bg-background text-foreground placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:border-transparent disabled:opacity-50"
              />
            </div>

            <div>
              <label htmlFor="f-movement-type" className="block text-sm font-medium text-foreground mb-2">Movement Type</label>
              <select id="f-movement-type"
                value={movementType}
                onChange={(e) => setMovementType(e.target.value)}
                disabled={loading}
                className="w-full px-3 py-2 border rounded-md bg-background text-foreground focus:ring-2 focus:ring-ring focus:border-transparent disabled:opacity-50"
              >
                <option value="">All Types</option>
                {MOVEMENT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="f-reference-model" className="block text-sm font-medium text-foreground mb-2">Reference Model</label>
              <input id="f-reference-model"
                type="text"
                placeholder="e.g. BillingInvoiceLine, StockAdjustment"
                value={referenceModel}
                onChange={(e) => setReferenceModel(e.target.value)}
                disabled={loading}
                className="w-full px-3 py-2 border rounded-md bg-background text-foreground placeholder:text-muted-foreground focus:ring-2 focus:ring-ring focus:border-transparent disabled:opacity-50"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="f-from-date" className="block text-sm font-medium text-foreground mb-2">From Date</label>
              <input id="f-from-date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                disabled={loading}
                className="w-full px-3 py-2 border rounded-md bg-background text-foreground focus:ring-2 focus:ring-ring focus:border-transparent disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor="f-to-date" className="block text-sm font-medium text-foreground mb-2">To Date</label>
              <input id="f-to-date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                disabled={loading}
                className="w-full px-3 py-2 border rounded-md bg-background text-foreground focus:ring-2 focus:ring-ring focus:border-transparent disabled:opacity-50"
              />
            </div>
          </div>
        </div>

        {/* KPI Summary Strip */}
        {data?.summary && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="rounded-lg border bg-card p-4">
                <div className="text-xs text-muted-foreground mb-1">Total Inbound</div>
                <div className="text-lg font-semibold text-green-600">
                  +{parseFloat(data.summary.total_inbound).toFixed(0)}
                </div>
              </div>
              <div className="rounded-lg border bg-card p-4">
                <div className="text-xs text-muted-foreground mb-1">Total Outbound</div>
                <div className="text-lg font-semibold text-red-600">
                  −{parseFloat(data.summary.total_outbound).toFixed(0)}
                </div>
              </div>
              <div className="rounded-lg border border-blue-200 bg-blue-50 dark:bg-blue-950/30 p-4">
                <div className="text-xs text-muted-foreground mb-1">Net Change</div>
                <div className="text-lg font-semibold text-blue-700 dark:text-blue-400">
                  {parseFloat(data.summary.net_change) >= 0 ? "+" : ""}
                  {parseFloat(data.summary.net_change).toFixed(0)}
                </div>
              </div>
              <div className="rounded-lg border bg-card p-4">
                <div className="text-xs text-muted-foreground mb-1">Period</div>
                <div className="text-sm font-semibold text-foreground">{data.summary.period}</div>
              </div>
            </div>
            {(data.summary.page_total_cost || data.summary.page_total_selling) && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="rounded-lg border bg-card p-3.5">
                  <div className="text-xs text-muted-foreground mb-0.5">Total Cost (Prod + Acc)</div>
                  <div className="text-base font-bold tabular-nums">{accountingMoney(data.summary.page_total_cost || "0")}</div>
                </div>
                <div className="rounded-lg border bg-card p-3.5">
                  <div className="text-xs text-muted-foreground mb-0.5">Total Selling Value</div>
                  <div className="text-base font-bold tabular-nums text-primary">{accountingMoney(data.summary.page_total_selling || "0")}</div>
                </div>
                <div className="rounded-lg border bg-card p-3.5">
                  <div className="text-xs text-muted-foreground mb-0.5">Net Profit (Selling − Cost)</div>
                  <div className={`text-base font-bold tabular-nums ${Number(data.summary.page_net_profit || 0) >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                    {Number(data.summary.page_net_profit || 0) >= 0 ? "+" : ""}{accountingMoney(data.summary.page_net_profit || "0")}
                  </div>
                </div>
                <div className="rounded-lg border bg-card p-3.5">
                  <div className="text-xs text-muted-foreground mb-0.5">Net Margin % of Selling</div>
                  <div className={`text-base font-bold tabular-nums ${Number(data.summary.page_margin_percent || 0) >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                    {Number(data.summary.page_margin_percent || 0).toFixed(2)}%
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Resync Status Banner */}
        {resyncNotice && (
          <div
            className={`flex items-center justify-between rounded-xl border p-4 text-sm font-medium ${
              resyncNotice.tone === "success"
                ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                : "border-destructive/30 bg-destructive/10 text-destructive"
            }`}
          >
            <div className="flex items-center gap-2">
              {resyncNotice.tone === "success" ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="h-5 w-5 text-destructive shrink-0" />
              )}
              <span>{resyncNotice.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setResyncNotice(null)}
              className="text-xs opacity-70 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex justify-end items-center gap-3">
          <button
            type="button"
            onClick={() => void handleResyncAllStock()}
            disabled={resyncing || loading}
            title="Scan all posted invoices and deduct missing variant-mapped accessories (e.g. Commercial Plyboard)"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-emerald-500/30 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium transition dark:bg-emerald-950/30 dark:text-emerald-300"
          >
            {resyncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {resyncing ? "Syncing Stock Movements…" : "Sync Invoice Bundled Stock"}
          </button>
          <button
            onClick={() => void handleExportCSV()}
            disabled={exporting || loading || !rows.length}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border bg-card hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium"
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {exporting ? "Exporting..." : "Export CSV"}
          </button>
        </div>

        {/* Data Table */}
        <div className="rounded-lg border bg-card overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2" />
              Loading ledger...
            </div>
          ) : !rows.length ? (
            <div className="p-8 text-center text-muted-foreground">
              No transactions found. Try adjusting your filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/40">
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Date</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Product</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">SKU</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Movement</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Qty</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Prod Cost</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Acc Cost</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Total Cost</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Selling Price</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Net Profit</th>
                    <th className="px-4 py-3 text-right font-medium text-muted-foreground">Margin %</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Location</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Reference</th>
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => {
                    const netVal = Number(row.net_profit ?? 0);
                    const marginPct = Number(row.profit_margin_percent ?? 0);
                    const sellingVal = Number(row.selling_price ?? 0);
                    return (
                    <tr key={row.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                        {row.movement_date ? accountingDate(row.movement_date) : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium">{row.product_name || "—"}</div>
                        <div className="text-xs text-muted-foreground">{row.product_code}</div>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground font-mono text-xs">{row.sku || "—"}</td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium">
                          {row.movement_type}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <QtyCell row={row} />
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs text-muted-foreground">
                        {accountingMoney(row.product_cost || "0")}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs text-muted-foreground">
                        {Number(row.accessories_cost || 0) > 0
                          ? accountingMoney(row.accessories_cost || "0")
                          : "₹0.00"}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold">
                        {accountingMoney(row.total_cost || "0")}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-primary">
                        {accountingMoney(row.selling_price || "0")}
                      </td>
                      <td className={`px-4 py-3 text-right tabular-nums text-xs font-semibold ${netVal >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                        {netVal >= 0 ? "+" : ""}{accountingMoney(row.net_profit || "0")}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold">
                        {sellingVal > 0 ? (
                          <span className={`inline-flex rounded px-1.5 py-0.5 text-[11px] ${
                            marginPct >= 0
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300"
                              : "bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-300"
                          }`}>
                            {marginPct.toFixed(2)}%
                          </span>
                        ) : "—"}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">{row.stock_location || "Default"}</td>
                      <td className="px-4 py-3">
                        {row.source_label || row.reference_model ? (
                          <div className="flex flex-col gap-0.5 text-xs">
                            {row.source_href ? (
                              <Link href={row.source_href} className="font-medium text-primary underline-offset-4 hover:underline">
                                {row.source_label || `${row.reference_model}${row.reference_id ? ` #${row.reference_id}` : ""}`}
                              </Link>
                            ) : (
                              <span className="font-medium">
                                {row.source_label || row.reference_model}
                              </span>
                            )}
                            {row.secondary_label && row.secondary_href ? (
                              <Link href={row.secondary_href} className="text-[11px] text-primary/80 underline-offset-4 hover:underline">
                                {row.secondary_label}
                              </Link>
                            ) : null}
                            {row.reference_model && row.source_label && row.source_label !== `${row.reference_model} ${row.reference_id || ""}`.trim() ? (
                              <span className="text-[10px] text-muted-foreground">
                                {row.reference_model}
                                {row.reference_id ? ` #${row.reference_id}` : ""}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground max-w-[200px] truncate">
                        {row.notes || "—"}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Pagination */}
        {data && (
          <div className="flex items-center justify-between p-4 border rounded-lg bg-card">
            <div className="text-sm text-muted-foreground">
              Showing {data.range_start} to {data.range_end} of {data.count} transactions
              {searchQuery && " (filtered)"}
            </div>

            <div className="flex items-center gap-4">
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                disabled={loading}
                className="px-3 py-1 text-sm border rounded-md bg-background focus:ring-2 focus:ring-ring disabled:opacity-50"
              >
                <option value={20}>20 per page</option>
                <option value={50}>50 per page</option>
                <option value={100}>100 per page</option>
              </select>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage(Math.max(1, page - 1))}
                  disabled={loading || !data.has_previous}
                  className="p-2 rounded-md border hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <span className="text-sm text-muted-foreground px-2">
                  Page {data.page} of {data.num_pages}
                </span>
                <button
                  onClick={() => setPage(Math.min(data.num_pages, page + 1))}
                  disabled={loading || !data.has_next}
                  className="p-2 rounded-md border hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ERPPageShell>
  );
}
