"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardList,
  PackagePlus,
  RefreshCw,
  ShoppingCart,
  XCircle,
} from "lucide-react";

import EmptyState from "@/components/feedback/EmptyState";
import OperationalResizableWorkspace from "./OperationalResizableWorkspace";
import { cn } from "@/lib/utils";
import { accountingErrorMessage } from "@/components/accounting/shared";
import { ROUTES } from "@/lib/routes";
import type { StockLocation } from "@/services/inventory";
import type { Vendor } from "@/services/vendors";
import {
  bulkCreatePurchaseRequestFromStockNeeds,
  createPurchaseRequestFromStockNeed,
  patchStockNeed,
  quickRefillStockNeed,
  recheckStockNeed,
  type RecheckStockNeedResponse,
  type StockNeedRow,
} from "@/services/inventory-ops";

function rowId(row: StockNeedRow) {
  return String(row.id ?? row.need_no ?? "");
}

function isActionableStatus(status?: string): boolean {
  const s = String(status || "").toUpperCase();
  return s === "OPEN" || s === "IN_REVIEW" || s === "ORDERED" || s === "PARTIALLY_FULFILLED";
}

function channelBadgeClass(channel?: string): string {
  const c = String(channel || "").toUpperCase();
  if (c === "CONTRACT") {
    return "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200";
  }
  if (c === "DIRECT_SALE") {
    return "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200";
  }
  if (c === "B2B_SALE") {
    return "border-purple-300 bg-purple-50 text-purple-800 dark:border-purple-700 dark:bg-purple-950/60 dark:text-purple-200";
  }
  if (c === "LOW_STOCK") {
    return "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200";
  }
  return "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200";
}

function statusBadgeClass(status?: string): string {
  const s = String(status || "").toUpperCase();
  if (s === "FULFILLED" || s === "CLOSED") {
    return "border-emerald-300 bg-emerald-100 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200";
  }
  if (s === "ORDERED" || s === "PARTIALLY_FULFILLED") {
    return "border-blue-300 bg-blue-100 text-blue-800 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-200";
  }
  if (s === "IN_REVIEW") {
    return "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200";
  }
  if (s === "CANCELLED") {
    return "border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300";
  }
  return "border-rose-300 bg-rose-100 text-rose-800 dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-200";
}

export function StockNeedsOperationalWorkspace({
  rows,
  count,
  onRefresh,
  vendors = [],
  stockLocations = [],
}: {
  rows: StockNeedRow[];
  count: number;
  onRefresh?: () => void | Promise<void>;
  vendors?: Vendor[];
  stockLocations?: StockLocation[];
}) {
  const [userSelectedId, setUserSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [rechecking, setRechecking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSummary, setActionSummary] = useState<string | null>(null);

  // Hybrid action drawer/panels inside inspector
  const [activeMode, setActiveMode] = useState<"NONE" | "QUICK_REFILL" | "CREATE_PR" | "BULK_PR">("NONE");
  const [submitting, setSubmitting] = useState(false);

  // Quick Refill form state
  const [refillQty, setRefillQty] = useState("");
  const [refillCost, setRefillCost] = useState("");
  const [refillLocationId, setRefillLocationId] = useState("");
  const [refillNotes, setRefillNotes] = useState("");

  // PR / PO conversion form state
  const [prVendorId, setPrVendorId] = useState("");
  const [prLocationId, setPrLocationId] = useState("");
  const [prAutoConvertPo, setPrAutoConvertPo] = useState(false);
  const [prExpectedDate, setPrExpectedDate] = useState("");
  const [prNotes, setPrNotes] = useState("");

  const activeId = useMemo(() => {
    if (rows.length === 0) return null;
    const ids = rows.map(rowId);
    if (userSelectedId && ids.includes(userSelectedId)) {
      return userSelectedId;
    }
    return ids[0] ?? null;
  }, [rows, userSelectedId]);

  const selected = useMemo(
    () => rows.find((r) => rowId(r) === activeId) ?? null,
    [rows, activeId]
  );

  function openQuickRefill(need: StockNeedRow) {
    setActionError(null);
    setActionSummary(null);
    const defaultQty = Number(need.shortage_quantity || need.required_quantity || 1);
    setRefillQty(defaultQty > 0 ? defaultQty.toFixed(3) : "1.000");
    setRefillCost("");
    setRefillLocationId(stockLocations[0]?.id ? String(stockLocations[0].id) : "");
    setRefillNotes(`Quick refill clearing ${need.need_no ?? `Need #${need.id}`}`);
    setActiveMode("QUICK_REFILL");
  }

  function openCreatePr(mode: "CREATE_PR" | "BULK_PR", need?: StockNeedRow) {
    setActionError(null);
    setActionSummary(null);
    setPrVendorId("");
    setPrLocationId(stockLocations[0]?.id ? String(stockLocations[0].id) : "");
    setPrAutoConvertPo(false);
    setPrExpectedDate("");
    setPrNotes(
      mode === "BULK_PR"
        ? `Consolidated procurement for ${selectedIds.length} open stock request(s)`
        : `Procurement from stock request ${need?.need_no ?? ""}`
    );
    setActiveMode(mode);
  }

  function toggleRowChecked(numericId: number) {
    setSelectedIds((prev) =>
      prev.includes(numericId) ? prev.filter((id) => id !== numericId) : [...prev, numericId]
    );
  }

  async function handleRecheckSelected() {
    if (!selected) return;
    const id = Number(selected.id);
    if (!Number.isFinite(id)) return;
    setRechecking(true);
    setActionError(null);
    setActionSummary(null);
    try {
      const payload = (await recheckStockNeed(id, { resolve_ordered: true })) as RecheckStockNeedResponse;
      const msg = (payload?.message ?? payload?.recheck?.message ?? "").trim();
      setActionSummary(msg || `Recheck finished. New status: ${payload?.new_status || "UPDATED"}`);
      await onRefresh?.();
    } catch (err) {
      setActionError(accountingErrorMessage(err, "Recheck failed."));
    } finally {
      setRechecking(false);
    }
  }

  async function handleCloseSelected() {
    if (!selected) return;
    const id = Number(selected.id);
    if (!Number.isFinite(id)) return;
    const ref = String(selected.need_no ?? `#${id}`);
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Close stock need ${ref} as already resolved/delivered? Stock ledger will not be altered.`)
    ) {
      return;
    }
    setSubmitting(true);
    setActionError(null);
    setActionSummary(null);
    try {
      const prevNote = String(selected.note || "").trim();
      const closeNote = `${prevNote ? `${prevNote}\n` : ""}Manually closed from Stock Needs Workbench (already resolved/delivered).`;
      await patchStockNeed(id, {
        status: "CLOSED",
        shortage_quantity: "0.000",
        notes: closeNote,
      });
      setActionSummary(`Closed ${ref}.`);
      setActiveMode("NONE");
      await onRefresh?.();
    } catch (err) {
      setActionError(accountingErrorMessage(err, "Could not close stock need."));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickRefillSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selected?.id) return;
    setSubmitting(true);
    setActionError(null);
    setActionSummary(null);
    try {
      const res = await quickRefillStockNeed(Number(selected.id), {
        quantity: refillQty || undefined,
        unit_cost: refillCost ? refillCost : undefined,
        stock_location_id: refillLocationId ? Number(refillLocationId) : null,
        notes: refillNotes,
      });
      setActionSummary(
        `${res.message} Available now: ${res.new_available} (On Hand: ${res.new_on_hand}).`
      );
      setActiveMode("NONE");
      await onRefresh?.();
    } catch (err) {
      setActionError(accountingErrorMessage(err, "Quick stock refill failed."));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConvertPrSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (prAutoConvertPo && !prVendorId) {
      setActionError("Select a vendor to issue a Purchase Order immediately.");
      return;
    }
    setSubmitting(true);
    setActionError(null);
    setActionSummary(null);
    try {
      const payload = {
        vendor_id: prVendorId ? Number(prVendorId) : null,
        stock_location_id: prLocationId ? Number(prLocationId) : null,
        notes: prNotes,
        auto_approve: true,
        auto_convert_to_po: prAutoConvertPo,
        expected_date: prExpectedDate || null,
      };
      if (activeMode === "BULK_PR") {
        const res = await bulkCreatePurchaseRequestFromStockNeeds({
          need_ids: selectedIds,
          ...payload,
        });
        setActionSummary(res.message);
        setSelectedIds([]);
      } else if (selected?.id) {
        const res = await createPurchaseRequestFromStockNeed(Number(selected.id), payload);
        setActionSummary(res.message);
      }
      setActiveMode("NONE");
      await onRefresh?.();
    } catch (err) {
      setActionError(accountingErrorMessage(err, "Failed to create Purchase Request."));
    } finally {
      setSubmitting(false);
    }
  }

  const actionableCheckedCount = selectedIds.filter((id) =>
    rows.some((r) => Number(r.id) === id && isActionableStatus(r.status))
  ).length;

  const leftPane =
    rows.length === 0 ? (
      <div className="rounded-xl border border-border bg-card p-6">
        <EmptyState
          title="No matching stock requests"
          description="No open stock shortage or refill requests matched your current filter."
          tone="info"
        />
      </div>
    ) : (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Showing <strong className="text-foreground">{rows.length}</strong> of{" "}
            <strong className="text-foreground">{count}</strong> request(s).
          </p>
          {actionableCheckedCount > 0 && (
            <button
              type="button"
              onClick={() => openCreatePr("BULK_PR")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              Convert {actionableCheckedCount} Selected to PR / PO
            </button>
          )}
        </div>

        <div className="max-h-[min(68vh,640px)] overflow-auto rounded-xl border border-border">
          <table className="min-w-full divide-y divide-border text-xs">
            <thead className="sticky top-0 bg-muted/60 backdrop-blur-sm">
              <tr>
                <th className="w-8 px-2 py-2.5 text-center">
                  <span className="sr-only">Select</span>
                </th>
                <th className="px-3 py-2.5 text-left font-semibold">Need / Ref</th>
                <th className="px-3 py-2.5 text-left font-semibold">Product &amp; Type</th>
                <th className="px-3 py-2.5 text-right font-semibold">Short / Avail</th>
                <th className="px-3 py-2.5 text-left font-semibold">Channel</th>
                <th className="px-3 py-2.5 text-left font-semibold">Status &amp; PR/PO</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border bg-card">
              {rows.map((r) => {
                const id = rowId(r);
                const numericId = Number(r.id);
                const active = id === activeId;
                const actionable = isActionableStatus(r.status);
                const checked = Number.isFinite(numericId) && selectedIds.includes(numericId);
                return (
                  <tr
                    key={id}
                    className={cn(
                      "cursor-pointer transition",
                      active ? "bg-primary/5" : "hover:bg-muted/30"
                    )}
                    onClick={() => {
                      setUserSelectedId(id);
                      setActiveMode("NONE");
                      setActionError(null);
                      setActionSummary(null);
                    }}
                  >
                    <td
                      className="px-2 py-2.5 text-center"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        disabled={!actionable || !Number.isFinite(numericId)}
                        checked={checked}
                        onChange={() => Number.isFinite(numericId) && toggleRowChecked(numericId)}
                        aria-label={`Select ${r.need_no ?? id}`}
                      />
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="font-mono font-semibold text-foreground">{String(r.need_no ?? r.id)}</div>
                      {r.source_object_id && (
                        <div className="text-[10px] text-muted-foreground font-mono truncate max-w-[125px]">
                          {String(r.source_object_id)}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-foreground line-clamp-2">
                        {String(r.product_name_snapshot ?? r.product ?? "—")}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                        {r.product_code && <span className="font-mono">{String(r.product_code)}</span>}
                        {r.item_type && (
                          <span className="rounded border border-border bg-muted/50 px-1 py-0.2 font-semibold">
                            {String(r.item_type)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                      <div className="font-bold text-rose-600 dark:text-rose-400">
                        Short: {String(r.shortage_quantity ?? "0")}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        Live Avail: <strong>{String(r.current_available_qty ?? r.available_quantity ?? "0")}</strong>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span
                        className={cn(
                          "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold",
                          channelBadgeClass(String(r.origin_channel || r.source_module || ""))
                        )}
                      >
                        {String(r.origin_channel || r.source_module || "GENERAL")}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span
                        className={cn(
                          "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold",
                          statusBadgeClass(r.status)
                        )}
                      >
                        {String(r.status ?? "OPEN")}
                      </span>
                      {(r.purchase_order_no || r.purchase_request_no) && (
                        <div className="mt-1 text-[10px] font-mono text-blue-700 dark:text-blue-300">
                          {r.purchase_order_no ? `PO ${r.purchase_order_no}` : `PR ${r.purchase_request_no}`}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );

  const selectedActionable = selected ? isActionableStatus(selected.status) : false;

  const rightPane = !selected ? (
    <div className="rounded-xl border border-dashed border-border bg-card/60 p-6">
      <EmptyState
        title="Select a stock request"
        description="Choose any row on the left to refill stock immediately, convert to a Purchase Request / PO, or recheck live availability."
        tone="info"
      />
    </div>
  ) : (
    <section className="rounded-xl border border-border bg-card p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-foreground font-mono">{String(selected.need_no ?? selected.id)}</h2>
            <span
              className={cn(
                "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold",
                statusBadgeClass(selected.status)
              )}
            >
              {String(selected.status ?? "OPEN")}
            </span>
            <span
              className={cn(
                "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold",
                channelBadgeClass(String(selected.origin_channel || selected.source_module || ""))
              )}
            >
              {String(selected.origin_channel || selected.source_module || "GENERAL")}
            </span>
          </div>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {String(selected.product_name_snapshot ?? selected.product ?? "Product")}
          </p>
          <p className="text-xs text-muted-foreground">
            Required: <strong>{String(selected.required_quantity ?? "0")}</strong> · Live Available:{" "}
            <strong>{String(selected.current_available_qty ?? selected.available_quantity ?? "0")}</strong> · Shortage:{" "}
            <strong className="text-rose-600">{String(selected.shortage_quantity ?? "0")}</strong>
            {selected.reorder_level_qty ? ` · Reorder Min: ${selected.reorder_level_qty}` : ""}
          </p>
        </div>
      </div>

      {/* Hybrid Clearing Action Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {selectedActionable && (
          <>
            <button
              type="button"
              onClick={() => openQuickRefill(selected)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
            >
              <PackagePlus className="h-3.5 w-3.5" />
              Quick Stock Refill (Direct IN)
            </button>
            <button
              type="button"
              onClick={() => openCreatePr("CREATE_PR", selected)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary hover:bg-primary/20"
            >
              <ClipboardList className="h-3.5 w-3.5" />
              Convert to Purchase Request / PO
            </button>
          </>
        )}
        <button
          type="button"
          disabled={rechecking}
          onClick={() => void handleRecheckSelected()}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-foreground px-3 text-xs font-semibold text-background transition hover:bg-foreground/90 disabled:opacity-60"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", rechecking && "animate-spin")} />
          {rechecking ? "Checking…" : "Recheck & Clear"}
        </button>
        {selectedActionable && (
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleCloseSelected()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-background px-3 text-xs font-semibold text-foreground transition hover:bg-muted disabled:opacity-60"
          >
            <XCircle className="h-3.5 w-3.5 text-muted-foreground" />
            Close / Resolved
          </button>
        )}
        {(selected.purchase_request_no || selected.purchase_order_no) && (
          <div className="flex flex-wrap gap-2">
            {selected.purchase_request_no && (
              <Link
                href={ROUTES.admin.purchaseRequests}
                className="inline-flex h-9 items-center rounded-lg border border-blue-300 bg-blue-50 px-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-100"
              >
                PR {String(selected.purchase_request_no)} ↗
              </Link>
            )}
            {selected.purchase_order_no && (
              <Link
                href={ROUTES.admin.purchaseOrders}
                className="inline-flex h-9 items-center rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
              >
                PO {String(selected.purchase_order_no)} ↗
              </Link>
            )}
          </div>
        )}
      </div>

      {actionError && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200" role="alert">
          {actionError}
        </div>
      )}
      {actionSummary && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" role="status">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span>{actionSummary}</span>
        </div>
      )}

      {/* Inline Form A: Quick Stock Refill */}
      {activeMode === "QUICK_REFILL" && (
        <form onSubmit={handleQuickRefillSubmit} className="rounded-xl border border-emerald-300 bg-emerald-50/40 dark:border-emerald-800 dark:bg-emerald-950/20 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
              Quick Stock Refill (Posts Approved IN Stock Adjustment &amp; Unblocks Delivery)
            </h3>
            <button type="button" onClick={() => setActiveMode("NONE")} className="text-xs text-muted-foreground hover:underline">
              Cancel
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Refill Quantity</span>
              <input
                type="number"
                step="0.001"
                min="0.001"
                required
                value={refillQty}
                onChange={(e) => setRefillQty(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Unit Cost (optional)</span>
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="Auto from item cost"
                value={refillCost}
                onChange={(e) => setRefillCost(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Receiving Stock Location</span>
              <select
                value={refillLocationId}
                onChange={(e) => setRefillLocationId(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2 text-xs"
              >
                <option value="">Default active location</option>
                {stockLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.code} — {loc.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Adjustment Note</span>
              <input
                value={refillNotes}
                onChange={(e) => setRefillNotes(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-9 items-center rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {submitting ? "Posting Refill…" : "Post Refill & Clear Issue"}
            </button>
          </div>
        </form>
      )}

      {/* Inline Form B: Convert to Purchase Request / PO */}
      {(activeMode === "CREATE_PR" || activeMode === "BULK_PR") && (
        <form onSubmit={handleConvertPrSubmit} className="rounded-xl border border-primary/30 bg-primary/5 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wide text-primary">
              {activeMode === "BULK_PR"
                ? `Bulk Purchase Request (${selectedIds.length} stock requests)`
                : "Convert Stock Need to Purchase Request / Purchase Order"}
            </h3>
            <button type="button" onClick={() => setActiveMode("NONE")} className="text-xs text-muted-foreground hover:underline">
              Cancel
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Supplier / Vendor {prAutoConvertPo ? "(Required for PO)" : "(Optional)"}</span>
              <select
                value={prVendorId}
                onChange={(e) => setPrVendorId(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2 text-xs"
              >
                <option value="">No vendor yet (PR only)</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.vendor_code ? `${v.vendor_code} — ` : ""}{v.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Receiving Location</span>
              <select
                value={prLocationId}
                onChange={(e) => setPrLocationId(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2 text-xs"
              >
                <option value="">Default receiving location</option>
                {stockLocations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.code} — {loc.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Expected Delivery Date</span>
              <input
                type="date"
                value={prExpectedDate}
                onChange={(e) => setPrExpectedDate(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
              />
            </label>
            <label className="grid gap-1 text-xs">
              <span className="font-medium">Procurement Note</span>
              <input
                value={prNotes}
                onChange={(e) => setPrNotes(e.target.value)}
                className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs font-medium text-foreground">
            <input
              type="checkbox"
              checked={prAutoConvertPo}
              onChange={(e) => setPrAutoConvertPo(e.target.checked)}
            />
            Auto-approve PR &amp; immediately issue Purchase Order (GRN will auto-clear this request)
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {submitting
                ? "Creating…"
                : prAutoConvertPo
                  ? "Create PR & Issue PO"
                  : "Create Approved Purchase Request"}
            </button>
          </div>
        </form>
      )}

      <dl className="grid gap-2 text-xs">
        {Object.keys(selected)
          .sort((a, b) => a.localeCompare(b))
          .map((key) => (
            <div
              key={key}
              className="flex flex-col gap-0.5 border-b border-border/60 pb-1.5 sm:flex-row sm:justify-between sm:gap-4"
            >
              <dt className="font-medium text-muted-foreground">{key}</dt>
              <dd className="break-all text-right text-foreground sm:text-left">
                {selected[key] === null || selected[key] === undefined || selected[key] === ""
                  ? "—"
                  : typeof selected[key] === "object"
                    ? JSON.stringify(selected[key])
                    : String(selected[key])}
              </dd>
            </div>
          ))}
      </dl>
    </section>
  );

  return (
    <OperationalResizableWorkspace
      storageKey="inventory-stock-needs-v2"
      defaultLeftPercent={52}
      minLeftPercent={36}
      minRightPercent={30}
      left={leftPane}
      right={rightPane}
    />
  );
}
