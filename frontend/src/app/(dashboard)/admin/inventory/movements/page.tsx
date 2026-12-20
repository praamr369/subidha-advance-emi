"use client";
import { useQuery } from "@tanstack/react-query";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "@/hooks/useDebounce";
import { useActiveBranchId } from "@/lib/branch-store";

import type { EnterpriseColumnDef } from "@/components/enterprise/columns";
import EnterpriseDataTable from "@/components/enterprise/EnterpriseDataTable";
import { INVENTORY_CONTROL_DIRECTORY_GROUPS } from "@/components/admin/control-center/businessControlDirectories";
import { WorkspaceDirectory } from "@/components/admin/control-center/WorkspaceDirectory";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { buildAdminBillingDocumentRoute } from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import {
  accountingDate,
  accountingErrorMessage,
  AccountingPeriodFilters,
} from "@/components/accounting/shared";
import type {
  CriticalShortage,
  StockLedgerRow,
  StockLedgerMovementsResponse,
  StockLocationsRow,
  StockTransferRow,
} from "@/services/inventory";
import {
  createStockTransfer,
  getStockOnHandItems,
  listInventoryMovements,
  listStockLocations,
  listStockTransfers,
} from "@/services/inventory";

const MOVEMENT_TYPES = [
  "OPENING_BALANCE_IN",
  "PURCHASE_IN",
  "PURCHASE_RECEIVE",
  "SALE_OUT",
  "EMI_DELIVERY_OUT",
  "DELIVERY_OUT",
  "EMI_RETURN_IN",
  "RENT_HANDOVER_OUT",
  "RENT_RETURN_IN",
  "LEASE_HANDOVER_OUT",
  "LEASE_RETURN_IN",
  "CUSTOMER_RETURN",
  "SALE_RETURN_IN",
  "PRODUCTION_ISSUE_OUT",
  "PRODUCTION_CONSUME",
  "PRODUCTION_RETURN_IN",
  "PRODUCTION_RECEIPT_IN",
  "PRODUCTION_OUTPUT",
  "PURCHASE_RETURN_OUT",
  "VENDOR_RETURN",
  "ADJUSTMENT_IN",
  "ADJUSTMENT_OUT",
  "STOCK_ADJUSTMENT",
  "TRANSFER_IN",
  "TRANSFER_OUT",
  "DAMAGE",
  "MAINTENANCE_HOLD",
  "MAINTENANCE_RELEASE",
  "QUALITY_HOLD",
  "QUALITY_RELEASE",
];

function buildMovementFallbackHref(row: StockLedgerRow): string | null {
  const rm = String(row.reference_model || "");
  const [rawId] = String(row.reference_id || "").split(/[:\-]/);
  const id = rawId && /^\d+$/.test(rawId) ? rawId : "";
  if (rm === "BillingInvoiceLine" || rm === "BillingInvoice") {
    return id ? buildAdminBillingDocumentRoute(id) : null;
  }
  if (rm === "DirectSale" || rm === "DirectSaleLine") {
    return id ? `/admin/billing/direct-sale/${id}` : ROUTES.admin.billingDirectSales;
  }
  if (rm === "B2BVendorSaleLine" || rm === "B2BVendorSaleLineCancel" || rm === "B2BVendorSale") {
    return id ? `/admin/billing/b2b-sales/${id}` : ROUTES.admin.billingB2bSales;
  }
  if (rm === "PurchaseBillLine" || rm === "PurchaseBill") {
    const q = encodeURIComponent(String(row.notes || "").trim());
    return q ? `${ROUTES.admin.purchaseBills}?search=${q}` : ROUTES.admin.purchaseBills;
  }
  if (rm === "PurchaseReturnLine" || rm === "PurchaseReturn") {
    return "/admin/purchases/vendor-returns";
  }
  if (rm === "GoodsReceiptLine" || rm === "GoodsReceipt") {
    return "/admin/purchases/receipts";
  }
  if (rm === "SubscriptionDelivery") {
    return id ? `/admin/deliveries/${id}` : ROUTES.admin.deliveries;
  }
  if (rm === "Subscription") {
    return id ? `/admin/subscriptions/${id}` : ROUTES.admin.subscriptions;
  }
  if (rm === "OpeningStockEntry" || rm === "OpeningStockImport") {
    return "/admin/inventory/opening-stock";
  }
  if (rm === "StockAdjustmentLine" || rm === "StockAdjustment") {
    return "/admin/inventory/adjustments";
  }
  if (rm === "ProductionMaterialIssueLine" || rm === "ProductionReceiptLine") {
    return ROUTES.admin.manufacturingJobs;
  }
  if (rm.startsWith("MaintenanceOrder")) {
    return ROUTES.admin.maintenance;
  }
  if (rm === "BillingCreditNoteLine") {
    return "/admin/billing/credit-notes";
  }
  if (rm === "BillingDebitNoteLine") {
    return "/admin/billing/debit-notes";
  }
  return null;
}

const columns: EnterpriseColumnDef<StockLedgerRow>[] = [
  { key: "movement_date", header: "Date", render: (row) => accountingDate(row.movement_date) },
  { key: "product_code", header: "Product" },
  { key: "product_name", header: "Item" },
  { key: "stock_location", header: "Location", render: (row) => row.stock_location || "Default" },
  { key: "movement_type", header: "Movement" },
  { key: "quantity_in", header: "Qty In" },
  { key: "quantity_out", header: "Qty Out" },
  {
    key: "reference_model",
    header: "Reference / Linked Bill",
    render: (row) => {
      const primaryHref = row.source_href || buildMovementFallbackHref(row);
      const primaryLabel = row.source_label || `${row.reference_model} ${row.reference_id || ""}`.trim();
      const rawRef = `${row.reference_model}${row.reference_id ? ` ${row.reference_id}` : ""}`.trim();
      return (
        <div className="flex flex-col gap-0.5 text-xs">
          {primaryHref ? (
            <Link href={primaryHref} className="font-medium text-primary underline-offset-4 hover:underline">
              {primaryLabel}
            </Link>
          ) : (
            <span className="font-medium">{primaryLabel || "—"}</span>
          )}
          {row.secondary_label && row.secondary_href ? (
            <Link href={row.secondary_href} className="text-[11px] text-primary/80 underline-offset-4 hover:underline">
              {row.secondary_label}
            </Link>
          ) : null}
          {rawRef && rawRef !== primaryLabel ? (
            <span className="text-[10px] text-muted-foreground">{rawRef}</span>
          ) : null}
        </div>
      );
    },
  },
  { key: "notes", header: "Notes" },
];

export default function InventoryMovementsPage() {
  const [response, setResponse] = useState<StockLedgerMovementsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [referenceSearch, setReferenceSearch] = useState("");
  const [selectedMovementTypes, setSelectedMovementTypes] = useState<string[]>([]);
  const [locationId, setLocationId] = useState<number | null>(null);
  const [pageIndex, setPageIndex] = useState(1);
  const [locations, setLocations] = useState<StockLocationsRow[]>([]);
  const [allLocations, setAllLocations] = useState<StockLocationsRow[]>([]);
  const [locationsLoading, setLocationsLoading] = useState(false);

  const activeBranchId = useActiveBranchId();
  const queryClient = useQueryClient();

  // Inter-branch / inter-location stock transfer state
  const [transferItemId, setTransferItemId] = useState("");
  const [transferFromLocId, setTransferFromLocId] = useState("");
  const [transferToLocId, setTransferToLocId] = useState("");
  const [transferQty, setTransferQty] = useState("1");
  const [transferNotes, setTransferNotes] = useState("");
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const [stockItems, setStockItems] = useState<CriticalShortage[]>([]);

  const debouncedSearch = useDebounce(searchQuery, 350);
  const debouncedReferenceSearch = useDebounce(referenceSearch, 350);

  // Load locations & active stock items on mount / branch change
  useEffect(() => {
    let cancelled = false;

    async function loadLocations() {
      setLocationsLoading(true);
      try {
        const [scopedRes, allRes, itemsRes] = await Promise.all([
          listStockLocations({ is_active: true, page_size: 200 }),
          listStockLocations({ is_active: true, all_branches: true, page_size: 300 }),
          getStockOnHandItems({ page: 1, pageSize: 100, stock_status: "in_stock" }),
        ]);
        if (cancelled) return;
        setLocations(scopedRes.results || []);
        setAllLocations(allRes.results || []);
        setStockItems(itemsRes.results || []);
      } catch (err) {
        if (!cancelled) console.error("Failed to load stock locations:", err);
      } finally {
        if (!cancelled) setLocationsLoading(false);
      }
    }

    void loadLocations();
    return () => {
      cancelled = true;
    };
  }, [activeBranchId]);

  const transfersQuery = useQuery({
    queryKey: ["inventory_stock_transfers", activeBranchId],
    queryFn: () => listStockTransfers({ branch: activeBranchId || undefined }),
  });

  const query = useQuery({
    queryKey: ["inventory_movements", activeBranchId, startDate, endDate, debouncedSearch, debouncedReferenceSearch, selectedMovementTypes, locationId, pageIndex],
    queryFn: async () => {
      const payload = await listInventoryMovements({
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        search: debouncedSearch || undefined,
        reference_search: debouncedReferenceSearch || undefined,
        movement_type: selectedMovementTypes.length > 0 ? selectedMovementTypes.join(",") : undefined,
        location_id: locationId || undefined,
        branch: activeBranchId || undefined,
        page: pageIndex,
        page_size: 50,
      });
      return payload;
    }
  });

  async function handleExecuteTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (transferSubmitting) return;
    setTransferError(null);
    setTransferNotice(null);
    if (!transferItemId || !transferFromLocId || !transferToLocId || !transferQty) {
      setTransferError("Select item, source location, destination location, and quantity.");
      return;
    }
    setTransferSubmitting(true);
    try {
      const created = await createStockTransfer({
        inventory_item_id: Number(transferItemId),
        from_location_id: Number(transferFromLocId),
        to_location_id: Number(transferToLocId),
        quantity: transferQty,
        notes: transferNotes,
      });
      setTransferNotice(`Transfer ${created.transfer_no} posted (${created.from_location_name} -> ${created.to_location_name}).`);
      setTransferNotes("");
      setTransferQty("1");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["inventory_stock_transfers"] }),
        queryClient.invalidateQueries({ queryKey: ["inventory_movements"] }),
      ]);
    } catch (err) {
      setTransferError(accountingErrorMessage(err, "Failed to post stock transfer."));
    } finally {
      setTransferSubmitting(false);
    }
  }

  const loading = query.isLoading;

  useEffect(() => {
    if (query.data) {
      setResponse(query.data);
      setError(null);
    } else if (query.isError) {
      setResponse(null);
      setError(accountingErrorMessage(query.error, "Failed to load inventory movements."));
    }
  }, [query.data, query.isError, query.error]);

  const handleMovementTypeToggle = (type: string) => {
    setSelectedMovementTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
    setPageIndex(1);
  };

  const rows = response?.results ?? [];

  return (
    <ERPPageShell
      eyebrow="Inventory Movement Control"
      title="Inventory Movements"
      subtitle="Read-only movement register from the additive stock ledger, covering purchase intake, sale outflow, returns, and approved adjustments."
      helperNote="Inventory movements are ledger-backed operational facts. They remain separate from billing document review and from stock valuation summaries."
      helperTone="info"
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Inventory", href: ROUTES.admin.inventory },
        { label: "Movements" },
      ]}
      actions={[
        { href: ROUTES.admin.inventoryLedger, label: "Stock Ledger", variant: "secondary" },
        { href: ROUTES.admin.inventoryValuation, label: "Valuation", variant: "secondary" },
        { href: ROUTES.admin.billingRegister, label: "Billing Register", variant: "secondary" },
        { href: ROUTES.admin.billingDirectSales, label: "Direct Sales", variant: "secondary" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
      stats={[
        { label: "Page Rows", value: loading ? "—" : rows.length, tone: "info" },
        { label: "Total Quantity In", value: loading ? "—" : response?.summary?.total_inbound || "0", tone: "success" },
        { label: "Total Quantity Out", value: loading ? "—" : response?.summary?.total_outbound || "0", tone: "default" },
      ]}
    >
      <WorkspaceDirectory
        title="Inventory route map"
        description="Use the shared inventory directory to move between movement review, ledger inspection, adjustments, master control, and valuation."
        groups={INVENTORY_CONTROL_DIRECTORY_GROUPS}
      />

      <ERPSectionShell
        title="Date & Reference Filters"
        description="Filter inventory movements by date range and search for specific products or references."
      >
        <div className="flex flex-col gap-4">
          <AccountingPeriodFilters
            startDate={startDate}
            endDate={endDate}
            onStartDateChange={setStartDate}
            onEndDateChange={setEndDate}
          />

          <div className="flex flex-wrap items-center gap-4 p-4 border rounded-md bg-muted/20">
            <div className="flex w-full min-w-0 flex-col gap-1.5 flex-1 sm:w-auto sm:min-w-[240px]">
              <label htmlFor="f-product-search" className="text-sm font-medium text-foreground">Product Search</label>
              <input id="f-product-search"
                type="text"
                placeholder="Search by name, SKU, or code..."
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPageIndex(1);
                }}
              />
            </div>

            <div className="flex w-full min-w-0 flex-col gap-1.5 flex-1 sm:w-auto sm:min-w-[240px]">
              <label htmlFor="f-reference-search" className="text-sm font-medium text-foreground">Reference Search</label>
              <input id="f-reference-search"
                type="text"
                placeholder="Search by invoice, delivery ID..."
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={referenceSearch}
                onChange={(e) => {
                  setReferenceSearch(e.target.value);
                  setPageIndex(1);
                }}
              />
            </div>

            <div className="flex w-full min-w-0 flex-col gap-1.5 sm:w-auto sm:min-w-[180px]">
              <label htmlFor="f-location" className="text-sm font-medium text-foreground">Location</label>
              <select id="f-location"
                disabled={locationsLoading}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={locationId || ""}
                onChange={(e) => {
                  setLocationId(e.target.value ? parseInt(e.target.value) : null);
                  setPageIndex(1);
                }}
              >
                <option value="">All Locations</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name} ({loc.code})
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </ERPSectionShell>

      <ERPSectionShell
        title="Movement Type Filter"
        description="Select specific movement types to isolate stock flows (e.g., show only SALE_OUT and EMI_DELIVERY_OUT)."
      >
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 p-4 border rounded-md bg-muted/20">
          {MOVEMENT_TYPES.map((type) => (
            <label key={type} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedMovementTypes.includes(type)}
                onChange={() => handleMovementTypeToggle(type)}
                className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
              />
              <span className="text-sm font-medium">{type}</span>
            </label>
          ))}
        </div>
      </ERPSectionShell>

      <ERPSectionShell title="Movement Register" description="Read-only movement register derived from ledger-backed stock events.">
        <div className="space-y-4">
          <EnterpriseDataTable
            data={rows}
            columns={columns}
            loading={loading}
            error={error}
            emptyTitle="No inventory movements found"
            emptyDescription="Post purchase bills, retail invoices, or stock adjustments to populate this register."
          />

          {/* Pagination Controls */}
          {response && response.num_pages > 1 && (
            <div className="flex items-center justify-between gap-4 p-4 border-t">
              <div className="text-sm text-muted-foreground">
                Showing {Math.min((pageIndex - 1) * 50 + 1, response.count)} to{" "}
                {Math.min(pageIndex * 50, response.count)} of {response.count} movements
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setPageIndex(Math.max(1, pageIndex - 1))}
                  disabled={pageIndex === 1 || loading}
                  className="h-9 px-3 rounded-md border border-input bg-background hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed text-sm"
                >
                  Previous
                </button>
                <div className="flex items-center gap-1">
                  {Array.from({ length: Math.min(5, response.num_pages) }, (_, i) => {
                    let pageNum: number;
                    if (response.num_pages <= 5) {
                      pageNum = i + 1;
                    } else if (pageIndex <= 3) {
                      pageNum = i + 1;
                    } else if (pageIndex >= response.num_pages - 2) {
                      pageNum = response.num_pages - 4 + i;
                    } else {
                      pageNum = pageIndex - 2 + i;
                    }
                    return (
                      <button
                        key={pageNum}
                        onClick={() => setPageIndex(pageNum)}
                        className={`h-9 px-3 rounded-md text-sm ${
                          pageNum === pageIndex
                            ? "bg-primary text-primary-foreground"
                            : "border border-input bg-background hover:bg-muted"
                        }`}
                      >
                        {pageNum}
                      </button>
                    );
                  })}
                </div>
                <button
                  onClick={() => setPageIndex(Math.min(response.num_pages, pageIndex + 1))}
                  disabled={pageIndex === response.num_pages || loading}
                  className="h-9 px-3 rounded-md border border-input bg-background hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed text-sm"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </ERPSectionShell>

      <ERPSectionShell
        title="Inter-Branch & Inter-Location Stock Transfer"
        description="Atomically move physical inventory between warehouses, stores, or branches using paired TRANSFER_OUT and TRANSFER_IN ledger movements."
      >
        <form onSubmit={handleExecuteTransfer} className="grid gap-3 md:grid-cols-6 items-end rounded-xl border border-border bg-card p-4">
          <label className="md:col-span-2 flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
            Inventory Item
            <select
              value={transferItemId}
              onChange={(e) => setTransferItemId(e.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              <option value="">Select stocked item...</option>
              {stockItems.map((it) => (
                <option key={it.inventory_item_id || it.sku} value={it.inventory_item_id ?? ""}>
                  {it.product_name} ({it.sku}) — Qty: {it.physical_qty}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
            From Location
            <select
              value={transferFromLocId}
              onChange={(e) => setTransferFromLocId(e.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              <option value="">Source...</option>
              {allLocations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name} {loc.branch_name ? `(${loc.branch_name})` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
            To Location / Branch
            <select
              value={transferToLocId}
              onChange={(e) => setTransferToLocId(e.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              <option value="">Destination...</option>
              {allLocations
                .filter((loc) => String(loc.id) !== transferFromLocId)
                .map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name} {loc.branch_name ? `(${loc.branch_name})` : ""}
                  </option>
                ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
            Qty
            <input
              type="number"
              min="0.001"
              step="0.001"
              value={transferQty}
              onChange={(e) => setTransferQty(e.target.value)}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            />
          </label>
          <button
            type="submit"
            disabled={transferSubmitting}
            className="h-10 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {transferSubmitting ? "Posting..." : "Transfer Stock"}
          </button>
          <label className="md:col-span-6 flex flex-col gap-1 text-xs font-semibold text-muted-foreground">
            Transfer Notes / Vehicle / Challan Ref (Optional)
            <input
              type="text"
              value={transferNotes}
              onChange={(e) => setTransferNotes(e.target.value)}
              placeholder="e.g. Branch stock rebalance via Van WB-02..."
              className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            />
          </label>
          {transferError && (
            <div className="md:col-span-6 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {transferError}
            </div>
          )}
          {transferNotice && (
            <div className="md:col-span-6 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              {transferNotice}
            </div>
          )}
        </form>

        <div className="mt-4 overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-semibold">Transfer #</th>
                <th className="px-3 py-2 font-semibold">Date</th>
                <th className="px-3 py-2 font-semibold">Item</th>
                <th className="px-3 py-2 font-semibold">From</th>
                <th className="px-3 py-2 font-semibold">To</th>
                <th className="px-3 py-2 font-semibold text-right">Qty</th>
                <th className="px-3 py-2 font-semibold">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {(transfersQuery.data?.results ?? []).map((tr: StockTransferRow) => (
                <tr key={tr.id} className="hover:bg-muted/20">
                  <td className="px-3 py-2 font-mono font-semibold">{tr.transfer_no}</td>
                  <td className="px-3 py-2">{accountingDate(tr.transfer_date)}</td>
                  <td className="px-3 py-2">{tr.product_name} ({tr.sku || tr.product_code})</td>
                  <td className="px-3 py-2">{tr.from_location_name}{tr.from_branch_name ? ` (${tr.from_branch_name})` : ""}</td>
                  <td className="px-3 py-2">{tr.to_location_name}{tr.to_branch_name ? ` (${tr.to_branch_name})` : ""}</td>
                  <td className="px-3 py-2 text-right font-semibold">{tr.quantity}</td>
                  <td className="px-3 py-2 text-muted-foreground">{tr.notes || "—"}</td>
                </tr>
              ))}
              {!transfersQuery.isLoading && (transfersQuery.data?.results ?? []).length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-muted-foreground">
                    No inter-branch stock transfers posted yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </ERPSectionShell>
    </ERPPageShell>
  );
}
