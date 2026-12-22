"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  FileText,
  IndianRupee,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Scale,
  Search,
  Trash2,
  Truck,
  Warehouse,
  Wrench,
} from "lucide-react";

import ERPPageShell from "@/components/erp/ERPPageShell";
import { useActiveBranchId } from "@/lib/branch-store";
import { ROUTES } from "@/lib/routes";
import {
  cancelMaintenanceOrder,
  completeMaintenanceOrder,
  createMaintenanceOrder,
  dispatchMaintenanceOrder,
  getMaintenanceOptions,
  getVendorMaintenanceStockReport,
  listMaintenanceOrders,
  openMaintenanceDocumentPdf,
  payMaintenanceLaborLine,
  settleMaintenanceOrderLedger,
  startInMaintenanceOrder,
  updateMaintenanceCostsAndMaterials,
  type MaintenanceLaborLine,
  type MaintenanceLocationMode,
  type MaintenanceMaterialEntryKind,
  type MaintenanceMaterialLine,
  type MaintenanceOptions,
  type MaintenanceOrder,
  type MaintenanceSourceType,
  type MaintenanceWageType,
  type MaintenanceWorkStage,
  type VendorStockReport,
} from "@/services/maintenance";

const WORK_STAGES: Array<{ value: MaintenanceWorkStage; label: string }> = [
  { value: "FITTING_WOODWORK", label: "Wood Mistri / Fitting" },
  { value: "POLISH", label: "Polish / Finishing" },
  { value: "UPHOLSTERY", label: "Upholstery / Fabric" },
  { value: "PACKING", label: "Packing" },
  { value: "OTHER", label: "Other" },
];

function fmtMoney(v: string | number | null | undefined): string {
  const n = Number(v ?? 0);
  if (Number.isNaN(n)) return "₹0.00";
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const INP =
  "w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";
const SEL =
  "w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";
const BTN_PRIMARY =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50";
const BTN_GHOST =
  "inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50";

const STATUS_BADGE: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-800 dark:bg-slate-900/40 dark:text-slate-200",
  DISPATCHED: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  IN_MAINTENANCE: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300",
  COMPLETED_RETURNED: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  SCRAPPED: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300",
  CANCELLED: "bg-zinc-200 text-zinc-700",
};

export default function AdminMaintenancePage() {
  const searchParams = useSearchParams();
  const qSource = searchParams.get("source");
  const qAsset = searchParams.get("asset");
  const activeBranchId = useActiveBranchId();

  const [activeTab, setActiveTab] = useState<"orders" | "create" | "vendor_report">(
    qSource || qAsset ? "create" : "orders"
  );
  const [options, setOptions] = useState<MaintenanceOptions | null>(null);
  const [ordersData, setOrdersData] = useState<Awaited<ReturnType<typeof listMaintenanceOrders>> | null>(null);
  const [reportData, setReportData] = useState<VendorStockReport | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<MaintenanceOrder | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchQ, setSearchQ] = useState("");
  const [sourceFilter, setSourceFilter] = useState("ALL");
  const [locModeFilter, setLocModeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");

  // Create form state
  const [createForm, setCreateForm] = useState<{
    source_type: MaintenanceSourceType;
    location_mode: MaintenanceLocationMode;
    inventory_item_id: string;
    product_id: string;
    quantity: string;
    rental_asset_id: string;
    customer_name: string;
    customer_phone: string;
    customer_address: string;
    service_catalog_item_id: string;
    source_location_id: string;
    maintenance_location_id: string;
    return_location_id: string;
    vendor_id: string;
    vendor_name: string;
    vendor_phone: string;
    assigned_technician_id: string;
    assigned_employee_id: string;
    transport_vehicle_details: string;
    expected_return_date: string;
    issue_title: string;
    issue_details: string;
    estimated_repair_cost: string;
    estimated_material_cost: string;
    estimated_transport_cost: string;
    estimated_van_fare_charge: string;
    estimated_customer_charge: string;
    outbound_transport_cost: string;
    is_customer_billable: boolean;
    customer_repair_charge: string;
    customer_van_fare: string;
    customer_tax_rate_percent: string;
    dispatch_immediately: boolean;
  }>({
    source_type: (qSource === "RENTAL_ASSET" || qSource === "SOLD_GOOD" ? qSource : "FINISHED_GOOD"),
    location_mode: "OWN_WAREHOUSE",
    inventory_item_id: "",
    product_id: "",
    quantity: "1.000",
    rental_asset_id: qAsset || "",
    customer_name: "",
    customer_phone: "",
    customer_address: "",
    service_catalog_item_id: "",
    source_location_id: "",
    maintenance_location_id: "",
    return_location_id: "",
    vendor_id: "",
    vendor_name: "",
    vendor_phone: "",
    assigned_technician_id: "",
    assigned_employee_id: "",
    transport_vehicle_details: "",
    expected_return_date: "",
    issue_title: "",
    issue_details: "",
    estimated_repair_cost: "0.00",
    estimated_material_cost: "0.00",
    estimated_transport_cost: "0.00",
    estimated_van_fare_charge: "0.00",
    estimated_customer_charge: "0.00",
    outbound_transport_cost: "0.00",
    is_customer_billable: qSource === "SOLD_GOOD",
    customer_repair_charge: "0.00",
    customer_van_fare: "0.00",
    customer_tax_rate_percent: "0.00",
    dispatch_immediately: true,
  });
  const [createMaterialLines, setCreateMaterialLines] = useState<MaintenanceMaterialLine[]>([]);
  const [createLaborLines, setCreateLaborLines] = useState<MaintenanceLaborLine[]>([]);
  const [createDeductMaterials, setCreateDeductMaterials] = useState(true);
  const [createItemKind, setCreateItemKind] = useState<"FINISHED_GOOD" | "ACCESSORY">("FINISHED_GOOD");
  const [createItemQuery, setCreateItemQuery] = useState("");
  const [createItemOpen, setCreateItemOpen] = useState(false);

  // Inspector cost/material editing state
  const [costForm, setCostForm] = useState({
    vendor_id: "",
    vendor_name: "",
    vendor_phone: "",
    assigned_technician_id: "",
    assigned_employee_id: "",
    transport_vehicle_details: "",
    expected_return_date: "",
    work_notes: "",
    estimated_repair_cost: "0.00",
    estimated_material_cost: "0.00",
    estimated_transport_cost: "0.00",
    estimated_van_fare_charge: "0.00",
    estimated_customer_charge: "0.00",
    estimate_locked: false,
    estimate_variance_reason: "",
    outbound_transport_cost: "0.00",
    return_transport_cost: "0.00",
    workshop_labour_cost: "0.00",
    vendor_repair_charge: "0.00",
    other_expense_cost: "0.00",
    is_customer_billable: false,
    customer_repair_charge: "0.00",
    customer_van_fare: "0.00",
    customer_tax_rate_percent: "0.00",
  });
  const [materialLines, setMaterialLines] = useState<MaintenanceMaterialLine[]>([]);
  const [laborLines, setLaborLines] = useState<MaintenanceLaborLine[]>([]);
  const [payModal, setPayModal] = useState<{
    line: MaintenanceLaborLine;
    finance_account_id: string;
    payment_mode: string;
    payment_date: string;
    reference_no: string;
    advance_adjust_amount: string;
    work_completed_date: string;
  } | null>(null);
  const [returnLocId, setReturnLocId] = useState("");
  const [settleForm, setSettleForm] = useState({
    customer_paid_now: "0.00",
    customer_finance_account_id: "",
    customer_payment_method: "CASH",
    vendor_paid_now: "0.00",
    cost_finance_account_id: "",
    post_to_ledger: true,
    deduct_material_stock: true,
  });

  const syncInspector = useCallback((order: MaintenanceOrder, opts?: MaintenanceOptions | null) => {
    setSelectedOrder(order);
    setCostForm({
      vendor_id: order.vendor_id ? String(order.vendor_id) : "",
      vendor_name: order.vendor_name || "",
      vendor_phone: order.vendor_phone || "",
      assigned_technician_id: order.assigned_technician_id ? String(order.assigned_technician_id) : "",
      assigned_employee_id: order.assigned_employee_id ? String(order.assigned_employee_id) : "",
      transport_vehicle_details: order.transport_vehicle_details || "",
      expected_return_date: order.expected_return_date || "",
      work_notes: order.work_notes || "",
      estimated_repair_cost: order.estimated_repair_cost || "0.00",
      estimated_material_cost: order.estimated_material_cost || "0.00",
      estimated_transport_cost: order.estimated_transport_cost || "0.00",
      estimated_van_fare_charge: order.estimated_van_fare_charge || "0.00",
      estimated_customer_charge: order.estimated_customer_charge || "0.00",
      estimate_locked: Boolean(order.estimate_locked),
      estimate_variance_reason: order.estimate_variance_reason || "",
      outbound_transport_cost: order.outbound_transport_cost || "0.00",
      return_transport_cost: order.return_transport_cost || "0.00",
      workshop_labour_cost: order.workshop_labour_cost || "0.00",
      vendor_repair_charge: order.vendor_repair_charge || "0.00",
      other_expense_cost: order.other_expense_cost || "0.00",
      is_customer_billable: Boolean(order.is_customer_billable),
      customer_repair_charge: order.customer_repair_charge || "0.00",
      customer_van_fare: order.customer_van_fare || "0.00",
      customer_tax_rate_percent: order.customer_tax_rate_percent || "0.00",
    });
    setMaterialLines(
      order.material_lines
        ? order.material_lines.map((ml) => ({
            ...ml,
            entry_kind: ml.entry_kind || "ISSUE",
            stage: ml.stage || "OTHER",
          }))
        : []
    );
    setLaborLines(order.labor_lines ? [...order.labor_lines] : []);
    setReturnLocId(
      order.return_location_id
        ? String(order.return_location_id)
        : order.source_location_id
          ? String(order.source_location_id)
          : ""
    );
    const defaultFa = opts?.finance_accounts?.[0]?.id ? String(opts.finance_accounts[0].id) : "";
    const custDue = Math.max(0, Number(order.total_customer_charge || 0) - Number(order.customer_paid_amount || 0)).toFixed(2);
    const costDue = Math.max(0, Number(order.total_maintenance_cost || 0) - Number(order.vendor_paid_amount || 0)).toFixed(2);
    setSettleForm({
      customer_paid_now: order.is_customer_billable ? custDue : "0.00",
      customer_finance_account_id: order.customer_finance_account_id ? String(order.customer_finance_account_id) : defaultFa,
      customer_payment_method: order.customer_payment_method || "CASH",
      vendor_paid_now: costDue,
      cost_finance_account_id: order.cost_finance_account_id ? String(order.cost_finance_account_id) : defaultFa,
      post_to_ledger: true,
      deduct_material_stock: true,
    });
  }, []);

  const loadAll = useCallback(
    async (keepId?: number) => {
      setLoading(true);
      setError(null);
      try {
        const [opts, listRes, repRes] = await Promise.all([
          getMaintenanceOptions(),
          listMaintenanceOrders({
            source_type: sourceFilter,
            location_mode: locModeFilter,
            status: statusFilter,
            q: searchQ.trim() || undefined,
          }),
          getVendorMaintenanceStockReport(),
        ]);
        setOptions(opts);
        setOrdersData(listRes);
        setReportData(repRes);

        const targetId = keepId ?? selectedOrder?.id;
        if (targetId) {
          const match = listRes.results.find((r) => r.id === targetId);
          if (match) {
            syncInspector(match, opts);
          } else if (listRes.results[0]) {
            syncInspector(listRes.results[0], opts);
          } else {
            setSelectedOrder(null);
          }
        } else if (listRes.results[0]) {
          syncInspector(listRes.results[0], opts);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load Maintenance Control Center.");
      } finally {
        setLoading(false);
      }
    },
    [activeBranchId, sourceFilter, locModeFilter, statusFilter, searchQ, selectedOrder?.id, syncInspector]
  );

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceFilter, locModeFilter, statusFilter]);

  const operationalLocations = useMemo(
    () =>
      (options?.stock_locations || []).filter(
        (l) => l.location_type !== "WORKSHOP_MAINTENANCE" && l.location_type !== "VENDOR_WAREHOUSE"
      ),
    [options]
  );

  const selectedFgItem = useMemo(
    () => (options?.finished_goods || []).find((f) => String(f.id) === createForm.inventory_item_id),
    [options, createForm.inventory_item_id]
  );

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const computedMatTotal = createMaterialLines.reduce((acc, l) => {
        const amt = Number(l.quantity || 0) * Number(l.unit_cost || 0);
        return acc + (l.entry_kind === "RETURN" ? -amt : amt);
      }, 0);
      const computedLabTotal = createLaborLines.reduce((acc, l) => {
        const w =
          l.wage_type === "FIXED"
            ? Number(l.wage_amount || 0)
            : Number(l.piece_count || 0) * Number(l.rate_per_unit || 0);
        return acc + w;
      }, 0);
      const estMatFinal =
        createMaterialLines.length > 0 && Number(createForm.estimated_material_cost || 0) === 0
          ? Math.max(0, computedMatTotal).toFixed(2)
          : createForm.estimated_material_cost;
      const estRepFinal =
        createLaborLines.length > 0 && Number(createForm.estimated_repair_cost || 0) === 0
          ? Math.max(0, computedLabTotal).toFixed(2)
          : createForm.estimated_repair_cost;
      const created = await createMaintenanceOrder({
        source_type: createForm.source_type,
        location_mode: createForm.location_mode,
        inventory_item_id: createForm.inventory_item_id ? Number(createForm.inventory_item_id) : null,
        product_id: createForm.product_id ? Number(createForm.product_id) : null,
        quantity: createForm.quantity,
        rental_asset_id: createForm.rental_asset_id ? Number(createForm.rental_asset_id) : null,
        customer_name: createForm.customer_name,
        customer_phone: createForm.customer_phone,
        customer_address: createForm.customer_address,
        service_catalog_item_id: createForm.service_catalog_item_id ? Number(createForm.service_catalog_item_id) : null,
        source_location_id: createForm.source_location_id ? Number(createForm.source_location_id) : null,
        maintenance_location_id: createForm.maintenance_location_id ? Number(createForm.maintenance_location_id) : null,
        return_location_id: createForm.return_location_id ? Number(createForm.return_location_id) : null,
        vendor_id: createForm.vendor_id ? Number(createForm.vendor_id) : null,
        vendor_name: createForm.vendor_name,
        vendor_phone: createForm.vendor_phone,
        assigned_technician_id: createForm.assigned_technician_id ? Number(createForm.assigned_technician_id) : null,
        assigned_employee_id: createForm.assigned_employee_id ? Number(createForm.assigned_employee_id) : null,
        transport_vehicle_details: createForm.transport_vehicle_details,
        expected_return_date: createForm.expected_return_date || null,
        issue_title: createForm.issue_title,
        issue_details: createForm.issue_details,
        estimated_repair_cost: estRepFinal,
        estimated_material_cost: estMatFinal,
        estimated_transport_cost: createForm.estimated_transport_cost,
        estimated_van_fare_charge: createForm.estimated_van_fare_charge,
        estimated_customer_charge: createForm.estimated_customer_charge,
        outbound_transport_cost: createForm.outbound_transport_cost,
        is_customer_billable: createForm.is_customer_billable,
        customer_repair_charge: createForm.customer_repair_charge,
        customer_van_fare: createForm.customer_van_fare,
        customer_tax_rate_percent: createForm.customer_tax_rate_percent,
        material_lines: createMaterialLines.length > 0 ? createMaterialLines : undefined,
        labor_lines: createLaborLines.length > 0 ? createLaborLines : undefined,
        deduct_material_stock: createMaterialLines.length > 0 && createDeductMaterials,
        dispatch_immediately: createForm.dispatch_immediately,
      });
      setNotice(`Maintenance Order ${created.order_no} created (${created.status_label}).`);
      setCreateForm((p) => ({
        ...p,
        issue_title: "",
        issue_details: "",
        customer_name: "",
        customer_phone: "",
        customer_address: "",
      }));
      setCreateMaterialLines([]);
      setCreateLaborLines([]);
      setActiveTab("orders");
      await loadAll(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create maintenance order.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCosts(deductStock = false) {
    if (!selectedOrder) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await updateMaintenanceCostsAndMaterials(selectedOrder.id, {
        ...costForm,
        vendor_id: costForm.vendor_id ? Number(costForm.vendor_id) : null,
        assigned_technician_id: costForm.assigned_technician_id ? Number(costForm.assigned_technician_id) : null,
        assigned_employee_id: costForm.assigned_employee_id ? Number(costForm.assigned_employee_id) : null,
        expected_return_date: costForm.expected_return_date || null,
        material_lines: materialLines,
        labor_lines: laborLines,
        deduct_material_stock: deductStock,
      });
      setNotice(
        deductStock
          ? "Saved costs, per-piece labour & posted Issue/Return material stock."
          : "Saved costs, per-piece labour & materials."
      );
      await loadAll(updated.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update costs & materials.");
    } finally {
      setBusy(false);
    }
  }

  async function handleComplete(outcome: "RETURNED" | "SCRAPPED") {
    if (!selectedOrder) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await completeMaintenanceOrder(selectedOrder.id, {
        outcome,
        return_location_id: returnLocId ? Number(returnLocId) : null,
        return_transport_cost: costForm.return_transport_cost,
        work_notes: costForm.work_notes,
        deduct_material_stock: false,
      });
      setNotice(
        outcome === "RETURNED"
          ? `${updated.order_no} completed & returned back to sellable pool.`
          : `${updated.order_no} scrapped / written off from maintenance location.`
      );
      await loadAll(updated.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to complete maintenance order.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow="STOCK, RENTAL ASSET & CUSTOMER REPAIR"
      title="Maintenance & Vendor Warehouse Control"
      subtitle="Dispatch finished goods stock, rental/lease assets, and sold customer goods to your own workshop or vendor warehouses — track vendor stock holdings, transport costs, customer van fare, cost estimates, and accounting ledger posting."
      actions={[
        { href: ROUTES.admin.inventoryStockOnHand, label: "Stock on Hand", variant: "secondary" },
        { href: ROUTES.admin.rentLeaseAssets, label: "Rental Assets", variant: "secondary" },
        { href: ROUTES.admin.warrantyClaims, label: "Service & Warranty Desk", variant: "secondary" },
      ]}
    >
      <div className="space-y-5">
        {/* Global KPI Strip */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="text-[11px] font-semibold uppercase text-muted-foreground">Total Orders</div>
            <div className="mt-1 text-xl font-bold">{ordersData?.summary.total_orders ?? 0}</div>
          </div>
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/20">
            <div className="text-[11px] font-semibold uppercase text-indigo-700 dark:text-indigo-300">
              Active In Maintenance
            </div>
            <div className="mt-1 text-xl font-bold text-indigo-800 dark:text-indigo-200">
              {ordersData?.summary.active_in_maintenance ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 dark:border-amber-900 dark:bg-amber-950/20">
            <div className="text-[11px] font-semibold uppercase text-amber-700 dark:text-amber-300">
              Stock At Vendors / Workshop
            </div>
            <div className="mt-1 text-xl font-bold text-amber-800 dark:text-amber-200 tabular-nums">
              {reportData?.kpis.total_finished_goods_held_qty ?? "0.000"} u
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="text-[11px] font-semibold uppercase text-muted-foreground">Transport Cost</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-rose-600">
              {fmtMoney(ordersData?.summary.total_transport_cost)}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="text-[11px] font-semibold uppercase text-muted-foreground">Total Maint. Cost</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-rose-600">
              {fmtMoney(ordersData?.summary.total_maintenance_cost)}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3.5 dark:border-emerald-800 dark:bg-emerald-950/20">
            <div className="text-[11px] font-semibold uppercase text-emerald-700 dark:text-emerald-300">
              Customer Van Fare &amp; Bill
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
              {fmtMoney(ordersData?.summary.total_customer_charge)}
            </div>
          </div>
        </div>

        {/* Alerts */}
        {notice ? (
          <div className="flex items-center justify-between rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        ) : null}
        {error ? (
          <div className="flex items-center justify-between rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        ) : null}

        {/* Tab Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap gap-2">
            {[
              { key: "orders", label: "Maintenance Orders & Workbench", icon: Wrench },
              { key: "create", label: "+ New Maintenance Dispatch", icon: Plus },
              { key: "vendor_report", label: "Vendor Warehouse Stock & Cost Report", icon: Warehouse },
            ].map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setActiveTab(t.key as typeof activeTab)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "bg-muted/60 text-muted-foreground hover:bg-muted"
                  }`}
                >
                  <Icon className="size-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => void loadAll()} disabled={loading} className={BTN_GHOST}>
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>

        {/* TAB 1: MAINTENANCE ORDERS WORKBENCH */}
        {activeTab === "orders" ? (
          <div className="space-y-4">
            <div className="grid gap-2.5 rounded-xl border border-border bg-card p-3 sm:grid-cols-5">
              <div className="sm:col-span-2 relative">
                <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                <input
                  className={`${INP} pl-8`}
                  placeholder="Search MNT #, product, vendor, customer..."
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void loadAll();
                  }}
                />
              </div>
              <select className={SEL} value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
                <option value="ALL">All Source Types</option>
                <option value="FINISHED_GOOD">Finished Good Stock</option>
                <option value="RENTAL_ASSET">Rental / Lease Asset</option>
                <option value="SOLD_GOOD">Sold / Customer Good</option>
              </select>
              <select className={SEL} value={locModeFilter} onChange={(e) => setLocModeFilter(e.target.value)}>
                <option value="ALL">Own Workshop + Vendor</option>
                <option value="OWN_WAREHOUSE">Own Workshop Warehouse</option>
                <option value="VENDOR_WAREHOUSE">Vendor Warehouse</option>
              </select>
              <select className={SEL} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="ALL">All Statuses</option>
                <option value="DRAFT">Draft</option>
                <option value="DISPATCHED">Dispatched</option>
                <option value="IN_MAINTENANCE">Under Maintenance</option>
                <option value="COMPLETED_RETURNED">Completed &amp; Returned</option>
                <option value="SCRAPPED">Scrapped</option>
              </select>
            </div>

            <div className="grid gap-4 lg:grid-cols-12">
              {/* Left List */}
              <div className="lg:col-span-5 space-y-2 max-h-[78vh] overflow-y-auto pr-1">
                {(ordersData?.results || []).length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                    No maintenance orders yet. Click &ldquo;+ New Maintenance Dispatch&rdquo; to send finished goods, rental assets, or sold goods for maintenance.
                  </div>
                ) : (
                  (ordersData?.results || []).map((o) => {
                    const isSel = selectedOrder?.id === o.id;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => syncInspector(o, options)}
                        className={`w-full text-left rounded-xl border p-3.5 transition ${
                          isSel
                            ? "border-primary bg-primary/5 ring-1 ring-primary"
                            : "border-border bg-card hover:border-primary/40"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-primary">{o.order_no}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  STATUS_BADGE[o.status] ?? "bg-muted text-foreground"
                                }`}
                              >
                                {o.status_label}
                              </span>
                            </div>
                            <div className="mt-1 text-sm font-semibold text-foreground">
                              {o.product_name} {Number(o.quantity) > 1 ? `× ${o.quantity}` : ""}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {o.source_type_label} · {o.location_mode_label}
                              {o.vendor_name ? ` (${o.vendor_name})` : ""}
                              {o.completion_days != null
                                ? ` · Done in ${o.completion_days}d`
                                : o.days_elapsed != null
                                ? ` · Day ${o.days_elapsed}`
                                : ""}
                            </div>
                          </div>
                          <div className="text-right text-xs tabular-nums">
                            <div className="font-bold text-rose-600">{fmtMoney(o.total_maintenance_cost)}</div>
                            {o.is_customer_billable ? (
                              <div className="text-emerald-700 font-semibold">
                                Bill {fmtMoney(o.total_customer_charge)}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Right Inspector */}
              <div className="lg:col-span-7">
                {!selectedOrder ? (
                  <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
                    Select a maintenance order on the left to inspect warehouse stock, transport, repair costs, van fare, estimates, and ledger posting.
                  </div>
                ) : (
                  <div className="space-y-4 rounded-xl border border-border bg-card p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-bold text-primary">{selectedOrder.order_no}</span>
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold">
                            {selectedOrder.source_type_label}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              STATUS_BADGE[selectedOrder.status] ?? "bg-muted"
                            }`}
                          >
                            {selectedOrder.status_label}
                          </span>
                          {selectedOrder.stock_dispatched ? (
                            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                              Stock Moved ({selectedOrder.stock_returned ? "Returned" : "At Maintenance"})
                            </span>
                          ) : null}
                        </div>
                        <h3 className="mt-1 text-base font-bold text-foreground">
                          {selectedOrder.product_name} ({selectedOrder.sku || "—"}) · Qty {selectedOrder.quantity}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          From: {selectedOrder.source_location_name || "Customer"} → To:{" "}
                          <span className="font-semibold text-foreground">
                            {selectedOrder.maintenance_location_name || selectedOrder.vendor_name || "Own Workshop"}
                          </span>
                          {selectedOrder.vendor_name ? ` (Vendor: ${selectedOrder.vendor_name})` : ""}
                        </p>
                        {selectedOrder.customer_name ? (
                          <p className="text-xs text-muted-foreground">
                            Customer: {selectedOrder.customer_name} · {selectedOrder.customer_phone}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openMaintenanceDocumentPdf(selectedOrder.id, "CHALLAN")}
                          className={BTN_GHOST}
                        >
                          <Truck className="size-3.5 text-amber-600" /> Gate Challan
                        </button>
                        {selectedOrder.is_customer_billable ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void openMaintenanceDocumentPdf(selectedOrder.id, "ESTIMATE")}
                              className={BTN_GHOST}
                            >
                              <FileText className="size-3.5 text-indigo-600" /> Estimate
                            </button>
                            <button
                              type="button"
                              onClick={() => void openMaintenanceDocumentPdf(selectedOrder.id, "INVOICE")}
                              className={BTN_GHOST}
                            >
                              <Printer className="size-3.5 text-emerald-600" /> Invoice
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void openMaintenanceDocumentPdf(selectedOrder.id, "COST_SHEET")}
                          className={BTN_GHOST}
                        >
                          <Scale className="size-3.5 text-primary" /> Cost Sheet
                        </button>
                      </div>
                    </div>

                    {/* Lifecycle Action Bar */}
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 p-3">
                      {selectedOrder.status === "DRAFT" ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void dispatchMaintenanceOrder(selectedOrder.id, {
                                outbound_transport_cost: costForm.outbound_transport_cost,
                                transport_vehicle_details: costForm.transport_vehicle_details,
                                expected_return_date: costForm.expected_return_date || null,
                              })
                                .then((o) => {
                                  setNotice(`${o.order_no} dispatched to maintenance.`);
                                  return loadAll(o.id);
                                })
                                .catch((e) => setError(e instanceof Error ? e.message : "Dispatch failed."))
                            }
                            className={BTN_PRIMARY}
                          >
                            <ArrowRightLeft className="size-3.5" /> Dispatch to Maintenance Location
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void cancelMaintenanceOrder(selectedOrder.id, "Cancelled before dispatch")
                                .then((o) => {
                                  setNotice(`${o.order_no} cancelled.`);
                                  return loadAll(o.id);
                                })
                                .catch((e) => setError(e instanceof Error ? e.message : "Cancel failed."))
                            }
                            className={BTN_GHOST}
                          >
                            Cancel Draft
                          </button>
                        </>
                      ) : null}

                      {selectedOrder.status === "DISPATCHED" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void startInMaintenanceOrder(selectedOrder.id, costForm.work_notes)
                              .then((o) => {
                                setNotice(`${o.order_no} marked Under Maintenance.`);
                                return loadAll(o.id);
                              })
                              .catch((e) => setError(e instanceof Error ? e.message : "Update failed."))
                          }
                          className={BTN_PRIMARY}
                        >
                          <Wrench className="size-3.5" /> Mark Under Maintenance
                        </button>
                      ) : null}

                      {selectedOrder.status === "DISPATCHED" || selectedOrder.status === "IN_MAINTENANCE" ? (
                        <div className="flex flex-wrap items-center gap-2 ml-auto">
                          {selectedOrder.source_type !== "SOLD_GOOD" ? (
                            <select
                              className="rounded-lg border border-border bg-background px-2 py-1 text-xs"
                              value={returnLocId}
                              onChange={(e) => setReturnLocId(e.target.value)}
                            >
                              <option value="">Return to Source Warehouse</option>
                              {operationalLocations.map((l) => (
                                <option key={l.id} value={l.id}>
                                  Return → {l.name}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleComplete("RETURNED")}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="size-3.5" /> Complete &amp; Return Stock/Asset
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleComplete("SCRAPPED")}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            <AlertTriangle className="size-3.5" /> Scrap / Write Off
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {/* Transport, Workshop/Vendor Cost, Estimate Variance & Customer Van Fare */}
                    <div className="grid gap-3 sm:grid-cols-3 rounded-xl border border-border bg-muted/20 p-3.5">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                          Going Transport Cost (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={selectedOrder.ledger_posted}
                          className={INP}
                          value={costForm.outbound_transport_cost}
                          onChange={(e) => setCostForm((p) => ({ ...p, outbound_transport_cost: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                          Return Transport Cost (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={selectedOrder.ledger_posted}
                          className={INP}
                          value={costForm.return_transport_cost}
                          onChange={(e) => setCostForm((p) => ({ ...p, return_transport_cost: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                          Other Expense (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={selectedOrder.ledger_posted}
                          className={INP}
                          value={costForm.other_expense_cost}
                          onChange={(e) => setCostForm((p) => ({ ...p, other_expense_cost: e.target.value }))}
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                          Workshop Labour Cost (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={selectedOrder.ledger_posted}
                          className={INP}
                          value={costForm.workshop_labour_cost}
                          onChange={(e) => setCostForm((p) => ({ ...p, workshop_labour_cost: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                          Vendor Repair Bill (₹)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={selectedOrder.ledger_posted}
                          className={INP}
                          value={costForm.vendor_repair_charge}
                          onChange={(e) => setCostForm((p) => ({ ...p, vendor_repair_charge: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                          Estimated Total Cost (₹)
                        </label>
                        <div className="rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-sm font-semibold tabular-nums">
                          {fmtMoney(selectedOrder.estimated_total_cost)} ({selectedOrder.estimate_variance_status_label})
                        </div>
                      </div>
                    </div>

                    {/* Customer Van Fare & Billing (Sold Goods / Billable Repairs) */}
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/30 p-3.5 space-y-2.5 dark:border-emerald-900 dark:bg-emerald-950/10">
                      <label className="flex items-center gap-2 text-xs font-bold text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={selectedOrder.ledger_posted}
                          checked={costForm.is_customer_billable}
                          onChange={(e) => setCostForm((p) => ({ ...p, is_customer_billable: e.target.checked }))}
                        />
                        Billable to Customer (Sold Goods Repair + Customer Van Fare)
                      </label>
                      {costForm.is_customer_billable ? (
                        <div className="grid gap-2.5 sm:grid-cols-3">
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Customer Repair Charge (₹)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={selectedOrder.ledger_posted}
                              className={INP}
                              value={costForm.customer_repair_charge}
                              onChange={(e) => setCostForm((p) => ({ ...p, customer_repair_charge: e.target.value }))}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Customer Van Fare (₹)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={selectedOrder.ledger_posted}
                              className={INP}
                              value={costForm.customer_van_fare}
                              onChange={(e) => setCostForm((p) => ({ ...p, customer_van_fare: e.target.value }))}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              GST / Tax %
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={selectedOrder.ledger_posted}
                              className={INP}
                              value={costForm.customer_tax_rate_percent}
                              onChange={(e) =>
                                setCostForm((p) => ({ ...p, customer_tax_rate_percent: e.target.value }))
                              }
                            />
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {/* Per-Piece Staff Labour (Wood Mistri / Polish) */}
                    <div className="space-y-2.5 rounded-xl border border-indigo-200 bg-indigo-50/25 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/15">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-bold uppercase text-foreground flex items-center gap-1.5">
                            <Wrench className="size-3.5 text-indigo-600" /> Per-Piece Staff Labour (Fitting &amp; Polish)
                          </span>
                          <p className="text-[11px] text-muted-foreground">
                            Alag-alag bed/part ke liye apna custom per-piece rate daalo. Total wage automatically (Pieces × Rate) calculate hota hai.
                          </p>
                        </div>
                        {!selectedOrder.ledger_posted ? (
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setLaborLines((prev) => [
                                  ...prev,
                                  {
                                    stage: "FITTING_WOODWORK",
                                    employee_id: null,
                                    technician_id: null,
                                    work_part: "Full Bed",
                                    activity_name: "Wood Mistri Fitting",
                                    wage_type: "PIECE_RATE",
                                    piece_count: "1.00",
                                    rate_per_unit: "0.00",
                                    wage_amount: "0.00",
                                  },
                                ])
                              }
                              className={BTN_GHOST}
                            >
                              <Plus className="size-3" /> Fitting Staff
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setLaborLines((prev) => [
                                  ...prev,
                                  {
                                    stage: "POLISH",
                                    employee_id: null,
                                    technician_id: null,
                                    work_part: "Full Bed",
                                    activity_name: "Polish & Finishing",
                                    wage_type: "PIECE_RATE",
                                    piece_count: "1.00",
                                    rate_per_unit: "0.00",
                                    wage_amount: "0.00",
                                  },
                                ])
                              }
                              className={BTN_GHOST}
                            >
                              <Plus className="size-3" /> Polish Staff
                            </button>
                          </div>
                        ) : null}
                      </div>

                      {laborLines.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border bg-background/70 px-3 py-2 text-xs text-muted-foreground">
                          No per-piece worker lines yet. Flat Workshop Labour above will be used until you add staff work lines.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {laborLines.map((lr, idx) => {
                            const computedWage =
                              lr.wage_type === "FIXED"
                                ? Number(lr.wage_amount || 0)
                                : Number(lr.piece_count || 0) * Number(lr.rate_per_unit || 0);
                            return (
                              <div
                                key={idx}
                                className="rounded-lg border border-border bg-background p-2.5 grid gap-2 sm:grid-cols-4 items-end"
                              >
                                <div>
                                  <label className="mb-0.5 block text-[10px] font-semibold text-muted-foreground">Stage</label>
                                  <select
                                    disabled={Boolean(lr.is_paid) || selectedOrder.ledger_posted}
                                    className={SEL}
                                    value={lr.stage}
                                    onChange={(e) =>
                                      setLaborLines((prev) =>
                                        prev.map((row, i) =>
                                          i === idx ? { ...row, stage: e.target.value as MaintenanceWorkStage } : row
                                        )
                                      )
                                    }
                                  >
                                    {WORK_STAGES.map((st) => (
                                      <option key={st.value} value={st.value}>{st.label}</option>
                                    ))}
                                  </select>
                                </div>
                                <div>
                                  <label className="mb-0.5 block text-[10px] font-semibold text-muted-foreground">Staff / Worker</label>
                                  <select
                                    disabled={Boolean(lr.is_paid) || selectedOrder.ledger_posted}
                                    className={SEL}
                                    value={lr.employee_id ? `emp:${lr.employee_id}` : lr.technician_id ? `tech:${lr.technician_id}` : ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setLaborLines((prev) =>
                                        prev.map((row, i) => {
                                          if (i !== idx) return row;
                                          if (val.startsWith("emp:")) {
                                            return { ...row, employee_id: Number(val.slice(4)), technician_id: null };
                                          }
                                          if (val.startsWith("tech:")) {
                                            return { ...row, technician_id: Number(val.slice(5)), employee_id: null };
                                          }
                                          return { ...row, employee_id: null, technician_id: null };
                                        })
                                      );
                                    }}
                                  >
                                    <option value="">-- Select Staff --</option>
                                    {(options?.employees || []).map((emp) => (
                                      <option key={`e-${emp.id}`} value={`emp:${emp.id}`}>
                                        {emp.name} ({emp.designation || emp.employee_code})
                                        {emp.employment_status === "DRAFT" || emp.is_active === false ? " · Onboarding" : ""}
                                      </option>
                                    ))}
                                    {(options?.technicians || []).map((t) => (
                                      <option key={`t-${t.id}`} value={`tech:${t.id}`}>
                                        [Tech] {t.name} ({t.role_label})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <div className="sm:col-span-2">
                                  <label className="mb-0.5 block text-[10px] font-semibold text-muted-foreground">Work / Part</label>
                                  <input
                                    disabled={Boolean(lr.is_paid) || selectedOrder.ledger_posted}
                                    className={INP}
                                    placeholder="e.g. Teak Bed Polish"
                                    value={lr.activity_name}
                                    onChange={(e) =>
                                      setLaborLines((prev) =>
                                        prev.map((row, i) => (i === idx ? { ...row, activity_name: e.target.value } : row))
                                      )
                                    }
                                  />
                                </div>
                                <div>
                                  <label className="mb-0.5 block text-[10px] font-semibold text-muted-foreground">Type</label>
                                  <select
                                    disabled={Boolean(lr.is_paid) || selectedOrder.ledger_posted}
                                    className={SEL}
                                    value={lr.wage_type}
                                    onChange={(e) =>
                                      setLaborLines((prev) =>
                                        prev.map((row, i) =>
                                          i === idx ? { ...row, wage_type: e.target.value as MaintenanceWageType } : row
                                        )
                                      )
                                    }
                                  >
                                    <option value="PIECE_RATE">Pc</option>
                                    <option value="HOURLY">Hr</option>
                                    <option value="FIXED">Fix</option>
                                  </select>
                                </div>
                                <div>
                                  <label className="mb-0.5 block text-[10px] font-semibold text-muted-foreground">Pcs</label>
                                  <input
                                    type="number"
                                    step="0.5"
                                    min="0.01"
                                    disabled={Boolean(lr.is_paid) || selectedOrder.ledger_posted || lr.wage_type === "FIXED"}
                                    className={INP}
                                    value={lr.piece_count}
                                    onChange={(e) => {
                                      const pcs = e.target.value;
                                      setLaborLines((prev) =>
                                        prev.map((row, i) =>
                                          i === idx
                                            ? {
                                                ...row,
                                                piece_count: pcs,
                                                wage_amount: (Number(pcs || 0) * Number(row.rate_per_unit || 0)).toFixed(2),
                                              }
                                            : row
                                        )
                                      );
                                    }}
                                  />
                                </div>
                                <div>
                                  <label className="mb-0.5 block text-[10px] font-semibold text-muted-foreground">
                                    {lr.wage_type === "FIXED" ? "Fixed (₹)" : "Rate / Pc (₹)"}
                                  </label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    disabled={Boolean(lr.is_paid) || selectedOrder.ledger_posted}
                                    className={INP}
                                    value={lr.wage_type === "FIXED" ? lr.wage_amount : lr.rate_per_unit}
                                    onChange={(e) => {
                                      const v = e.target.value;
                                      setLaborLines((prev) =>
                                        prev.map((row, i) =>
                                          i === idx
                                            ? row.wage_type === "FIXED"
                                              ? { ...row, wage_amount: v }
                                              : {
                                                  ...row,
                                                  rate_per_unit: v,
                                                  wage_amount: (Number(row.piece_count || 0) * Number(v || 0)).toFixed(2),
                                                }
                                            : row
                                        )
                                      );
                                    }}
                                  />
                                </div>
                                <div className="flex items-center justify-between gap-2 pt-1">
                                  <div>
                                    <div className="text-[10px] text-muted-foreground">Payable</div>
                                    <div className="text-xs font-bold tabular-nums text-foreground">
                                      {fmtMoney(computedWage)}
                                    </div>
                                  </div>
                                  {!lr.is_paid && !selectedOrder.ledger_posted ? (
                                    <div className="flex items-center justify-end gap-1">
                                      {lr.id ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setPayModal({
                                              line: lr,
                                              finance_account_id: options?.finance_accounts?.[0]?.id
                                                ? String(options.finance_accounts[0].id)
                                                : "",
                                              payment_mode: "",
                                              payment_date: new Date().toISOString().slice(0, 10),
                                              reference_no: "",
                                              advance_adjust_amount: "0.00",
                                              work_completed_date: new Date().toISOString().slice(0, 10),
                                            })
                                          }
                                          className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-emerald-700"
                                        >
                                          Pay
                                        </button>
                                      ) : null}
                                      <button
                                        type="button"
                                        onClick={() => setLaborLines((prev) => prev.filter((_, i) => i !== idx))}
                                        className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                                      >
                                        <Trash2 className="size-3.5" />
                                      </button>
                                    </div>
                                  ) : (
                                    <span className="text-[10px] font-bold text-emerald-700">
                                      Paid{lr.payment_mode ? ` · ${lr.payment_mode}` : ""}
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {selectedOrder.labor_summary && selectedOrder.labor_summary.by_worker.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200/70 bg-background px-3 py-2 text-xs">
                          <span className="font-bold text-indigo-700 dark:text-indigo-300">Worker Payables:</span>
                          {selectedOrder.labor_summary.by_worker.map((w) => (
                            <span
                              key={w.key}
                              className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-semibold text-indigo-900 dark:bg-indigo-900/40 dark:text-indigo-200"
                            >
                              {w.name}: {w.total_pieces} pc · {fmtMoney(w.total_wage)}
                              {w.advance_outstanding && Number(w.advance_outstanding) > 0
                                ? ` · Adv Due ${fmtMoney(w.advance_outstanding)}`
                                : ""}
                            </span>
                          ))}
                          <span className="ml-auto font-bold tabular-nums text-foreground">
                            Total Labour: {fmtMoney(selectedOrder.labor_summary.total_labor_cost)}
                          </span>
                        </div>
                      ) : null}
                    </div>

                    {/* Raw Materials & Accessories Issued / Returned */}
                    <div className="space-y-2 rounded-xl border border-border p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-xs font-bold uppercase text-foreground flex items-center gap-1.5">
                            <Package className="size-3.5 text-primary" /> Raw Materials &amp; Accessories (Issue &amp; Leftover Return)
                          </span>
                          <p className="text-[11px] text-muted-foreground">
                            ISSUE = godown se nikala (stock minus). RETURN = bacha hua maal wapas godown me (stock plus).
                          </p>
                        </div>
                        {!selectedOrder.ledger_posted ? (
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setMaterialLines((prev) => [
                                  ...prev,
                                  {
                                    entry_kind: "ISSUE",
                                    stage: "POLISH",
                                    material_name: "",
                                    unit_of_measure: "PCS",
                                    quantity: "1.000",
                                    unit_cost: "0.00",
                                    is_billable_to_customer: costForm.is_customer_billable,
                                    customer_charge_amount: "0.00",
                                  },
                                ])
                              }
                              className={BTN_GHOST}
                            >
                              <Plus className="size-3" /> Issue Material
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setMaterialLines((prev) => [
                                  ...prev,
                                  {
                                    entry_kind: "RETURN",
                                    stage: "POLISH",
                                    material_name: "",
                                    unit_of_measure: "PCS",
                                    quantity: "1.000",
                                    unit_cost: "0.00",
                                    is_billable_to_customer: false,
                                    customer_charge_amount: "0.00",
                                  },
                                ])
                              }
                              className={BTN_GHOST}
                            >
                              <Plus className="size-3" /> Return Leftover
                            </button>
                          </div>
                        ) : null}
                      </div>

                      {materialLines.map((line, idx) => (
                        <div key={idx} className="grid gap-2 sm:grid-cols-4 items-end rounded-lg border border-border/60 bg-background/60 p-2.5">
                          <div>
                            <select
                              disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                              className={SEL}
                              value={line.entry_kind || "ISSUE"}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, entry_kind: e.target.value as MaintenanceMaterialEntryKind } : r
                                  )
                                )
                              }
                            >
                              <option value="ISSUE">ISSUE (-)</option>
                              <option value="RETURN">RETURN (+)</option>
                            </select>
                          </div>
                          <div>
                            <select
                              disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                              className={SEL}
                              value={line.stage || "OTHER"}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, stage: e.target.value as MaintenanceWorkStage } : r
                                  )
                                )
                              }
                            >
                              {WORK_STAGES.map((st) => (
                                <option key={st.value} value={st.value}>{st.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <select
                              disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                              className={SEL}
                              value={line.inventory_item_id ? String(line.inventory_item_id) : ""}
                              onChange={(e) => {
                                const inv = options?.raw_materials.find((m) => String(m.id) === e.target.value);
                                setMaterialLines((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? {
                                          ...r,
                                          inventory_item_id: inv ? inv.id : null,
                                          material_name: inv ? inv.name : r.material_name,
                                          unit_of_measure: inv ? inv.unit_of_measure : r.unit_of_measure,
                                          unit_cost: inv ? inv.unit_cost : r.unit_cost,
                                        }
                                      : r
                                  )
                                );
                              }}
                            >
                              <option value="">-- Custom / Manual --</option>
                              {(options?.raw_materials || []).map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name} (Stock: {m.current_stock} {m.unit_of_measure})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-2">
                            <input
                              disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                              className={INP}
                              placeholder="Material Name"
                              value={line.material_name}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, material_name: e.target.value } : r))
                                )
                              }
                            />
                            <div className="mt-1 flex items-center gap-1">
                              <select
                                disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                                className="rounded border border-border bg-background px-1 py-0.5 text-[10px] font-semibold"
                                value={line.unit_of_measure || "PCS"}
                                onChange={(e) =>
                                  setMaterialLines((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, unit_of_measure: e.target.value } : r))
                                  )
                                }
                              >
                                {["PCS", "PAIR", "SET", "LTR", "ML", "KG", "GM", "FT", "MTR", "SQFT", "BOX", "PKT"].map((u) => (
                                  <option key={u} value={u}>{u}</option>
                                ))}
                                {!["PCS", "PAIR", "SET", "LTR", "ML", "KG", "GM", "FT", "MTR", "SQFT", "BOX", "PKT"].includes((line.unit_of_measure || "PCS").toUpperCase()) && (
                                  <option value={line.unit_of_measure}>{line.unit_of_measure}</option>
                                )}
                              </select>
                              {line.issued_at && (
                                <span className="text-[9px] text-muted-foreground">
                                  {new Date(line.issued_at).toLocaleDateString("en-IN")}
                                </span>
                              )}
                            </div>
                          </div>
                          <div>
                            <input
                              type="number"
                              step="0.001"
                              min="0.001"
                              disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                              className={INP}
                              value={line.quantity}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={Boolean(line.stock_deducted) || selectedOrder.ledger_posted}
                              className={INP}
                              value={line.unit_cost}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, unit_cost: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="text-right">
                            {!line.stock_deducted && !selectedOrder.ledger_posted ? (
                              <button
                                type="button"
                                onClick={() => setMaterialLines((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            ) : (
                              <span
                                className={`text-[10px] font-bold ${
                                  line.entry_kind === "RETURN" ? "text-sky-700" : "text-emerald-700"
                                }`}
                              >
                                {line.entry_kind === "RETURN" ? "Returned" : "Issued"}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}

                      {selectedOrder.material_summary && selectedOrder.material_summary.length > 0 ? (
                        <div className="mt-2 overflow-x-auto rounded-lg border border-border bg-muted/20">
                          <table className="w-full text-xs">
                            <thead className="border-b border-border bg-muted/40 text-left text-[10px] uppercase text-muted-foreground">
                              <tr>
                                <th className="px-2.5 py-1.5">Material</th>
                                <th className="px-2.5 py-1.5">Stage</th>
                                <th className="px-2.5 py-1.5 text-right">Issued</th>
                                <th className="px-2.5 py-1.5 text-right">Returned</th>
                                <th className="px-2.5 py-1.5 text-right">Net Used</th>
                                <th className="px-2.5 py-1.5 text-right">Net Cost</th>
                                <th className="px-2.5 py-1.5 text-right">Live Godown Stock</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                              {selectedOrder.material_summary.map((s) => (
                                <tr key={s.key}>
                                  <td className="px-2.5 py-1.5 font-medium text-foreground">{s.material_name}</td>
                                  <td className="px-2.5 py-1.5 text-muted-foreground">{s.stage_label}</td>
                                  <td className="px-2.5 py-1.5 text-right tabular-nums">{s.issued_qty} {s.unit_of_measure}</td>
                                  <td className="px-2.5 py-1.5 text-right tabular-nums text-sky-700 dark:text-sky-400">{s.returned_qty}</td>
                                  <td className="px-2.5 py-1.5 text-right tabular-nums font-bold">{s.net_used_qty}</td>
                                  <td className="px-2.5 py-1.5 text-right tabular-nums">{fmtMoney(s.net_cost)}</td>
                                  <td className="px-2.5 py-1.5 text-right tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                                    {s.live_stock_remaining ?? "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}

                      {!selectedOrder.ledger_posted ? (
                        <div className="flex flex-wrap gap-2 pt-2">
                          <button type="button" disabled={busy} onClick={() => void handleSaveCosts(false)} className={BTN_PRIMARY}>
                            Save Costs, Labour &amp; Materials
                          </button>
                          <button type="button" disabled={busy} onClick={() => void handleSaveCosts(true)} className={BTN_GHOST}>
                            Save &amp; Post Material Stock (Issue / Return)
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {/* Financial Totals + Accounting Settlement */}
                    <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        <div>
                          <div className="text-muted-foreground">Total Maint. Cost</div>
                          <div className="font-bold text-rose-600 text-sm">{fmtMoney(selectedOrder.total_maintenance_cost)}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Customer Billable</div>
                          <div className="font-bold text-emerald-700 text-sm">{fmtMoney(selectedOrder.total_customer_charge)}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Estimate Variance</div>
                          <div className="font-bold text-sm">{fmtMoney(selectedOrder.estimate_variance_amount)}</div>
                        </div>
                        <div>
                          <div className="text-muted-foreground">Ledger Status</div>
                          <div className="font-bold text-sm">
                            {selectedOrder.ledger_posted
                              ? selectedOrder.journal_entry_no || "Posted"
                              : "Pending"}
                          </div>
                        </div>
                      </div>

                      {selectedOrder.status !== "DRAFT" && selectedOrder.status !== "CANCELLED" ? (
                        <div className="grid gap-2 sm:grid-cols-4 items-end border-t border-border pt-3">
                          {selectedOrder.is_customer_billable ? (
                            <div>
                              <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                                Collect Customer (₹)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                className={INP}
                                value={settleForm.customer_paid_now}
                                onChange={(e) => setSettleForm((p) => ({ ...p, customer_paid_now: e.target.value }))}
                              />
                            </div>
                          ) : null}
                          <div>
                            <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                              Pay Vendor/Transport Cost (₹)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              className={INP}
                              value={settleForm.vendor_paid_now}
                              onChange={(e) => setSettleForm((p) => ({ ...p, vendor_paid_now: e.target.value }))}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                              Finance Account
                            </label>
                            <select
                              className={SEL}
                              value={settleForm.cost_finance_account_id}
                              onChange={(e) =>
                                setSettleForm((p) => ({
                                  ...p,
                                  cost_finance_account_id: e.target.value,
                                  customer_finance_account_id: e.target.value,
                                }))
                              }
                            >
                              {(options?.finance_accounts || []).map((fa) => (
                                <option key={fa.id} value={fa.id}>
                                  {fa.name} ({fa.kind})
                                </option>
                              ))}
                            </select>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void settleMaintenanceOrderLedger(selectedOrder.id, {
                                customer_paid_now: selectedOrder.is_customer_billable ? settleForm.customer_paid_now : "0.00",
                                customer_finance_account_id: settleForm.customer_finance_account_id
                                  ? Number(settleForm.customer_finance_account_id)
                                  : null,
                                vendor_paid_now: settleForm.vendor_paid_now,
                                cost_finance_account_id: settleForm.cost_finance_account_id
                                  ? Number(settleForm.cost_finance_account_id)
                                  : null,
                                post_to_ledger: true,
                              })
                                .then((o) => {
                                  setNotice(`${o.order_no} posted/settled on accounting ledger.`);
                                  return loadAll(o.id);
                                })
                                .catch((e) => setError(e instanceof Error ? e.message : "Ledger posting failed."))
                            }
                            className={BTN_PRIMARY}
                          >
                            <IndianRupee className="size-3.5" />{" "}
                            {selectedOrder.ledger_posted ? "Record Payment" : "Post to Ledger & Settle"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB 2: CREATE NEW MAINTENANCE DISPATCH */}
        {activeTab === "create" ? (
          <form onSubmit={(e) => void handleCreateSubmit(e)} className="rounded-xl border border-border bg-card p-5 space-y-5">
            <div>
              <h2 className="text-base font-bold text-foreground">New Maintenance Dispatch &amp; Estimate</h2>
              <p className="text-xs text-muted-foreground">
                Send Finished Goods stock, Rental/Lease Assets, or Sold Customer Goods to Own Maintenance Warehouse or Vendor Warehouse.
              </p>
            </div>

            {/* Source Type & Location Mode Toggles */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">1. What is going for maintenance?</label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCreateItemKind("FINISHED_GOOD");
                      setCreateItemQuery("");
                      setCreateForm((p) => ({
                        ...p,
                        source_type: "FINISHED_GOOD",
                        inventory_item_id: "",
                        is_customer_billable: false,
                      }));
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
                      createForm.source_type === "FINISHED_GOOD" && createItemKind === "FINISHED_GOOD"
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Finished Goods
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateItemKind("ACCESSORY");
                      setCreateItemQuery("");
                      setCreateForm((p) => ({
                        ...p,
                        source_type: "FINISHED_GOOD",
                        inventory_item_id: "",
                        is_customer_billable: false,
                      }));
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
                      createForm.source_type === "FINISHED_GOOD" && createItemKind === "ACCESSORY"
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-background border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Accessories
                  </button>
                  {(
                    [
                      ["RENTAL_ASSET", "Rental / Lease Asset"],
                      ["SOLD_GOOD", "Sold / Customer Good"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() =>
                        setCreateForm((p) => ({
                          ...p,
                          source_type: val,
                          quantity: val === "RENTAL_ASSET" ? "1.000" : p.quantity,
                          is_customer_billable: val === "SOLD_GOOD",
                        }))
                      }
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
                        createForm.source_type === val
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-foreground">2. Where is maintenance performed?</label>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCreateForm((p) => ({ ...p, location_mode: "OWN_WAREHOUSE", vendor_id: "" }))}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
                      createForm.location_mode === "OWN_WAREHOUSE"
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Warehouse className="size-3.5" /> Own Workshop Warehouse
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateForm((p) => ({ ...p, location_mode: "VENDOR_WAREHOUSE" }))}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
                      createForm.location_mode === "VENDOR_WAREHOUSE"
                        ? "bg-amber-600 text-white border-amber-600"
                        : "bg-background border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Building2 className="size-3.5" /> Vendor Maintenance Warehouse
                  </button>
                </div>
              </div>
            </div>

            {/* Source Specific Selectors */}
            {createForm.source_type === "FINISHED_GOOD" ? (
              <div className="grid gap-3 sm:grid-cols-3 rounded-xl border border-border bg-muted/20 p-3.5">
                <div className="relative">
                  <label className="mb-1 block text-xs font-semibold">
                    {createItemKind === "ACCESSORY" ? "Accessory (Search by name or SKU) *" : "Finished Good (Search by name or SKU) *"}
                  </label>
                  <input
                    className={INP}
                    value={createItemQuery}
                    onFocus={() => setCreateItemOpen(true)}
                    onBlur={() => setTimeout(() => setCreateItemOpen(false), 180)}
                    onChange={(e) => {
                      setCreateItemQuery(e.target.value);
                      setCreateItemOpen(true);
                      if (!e.target.value.trim()) {
                        setCreateForm((p) => ({ ...p, inventory_item_id: "" }));
                      }
                    }}
                    placeholder={
                      createItemKind === "ACCESSORY"
                        ? "Type e.g. side rail, dasa, ply..."
                        : "Type e.g. bahubali, teak bed, sofa..."
                    }
                  />
                  {selectedFgItem && (
                    <div className="mt-1 flex items-center justify-between rounded bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                      <span className="truncate">
                        Selected: {selectedFgItem.name} ({selectedFgItem.sku || "No SKU"}) · Avail {selectedFgItem.available_qty} {selectedFgItem.unit_of_measure || ""}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCreateForm((p) => ({ ...p, inventory_item_id: "" }));
                          setCreateItemQuery("");
                        }}
                        className="ml-2 font-bold text-rose-600"
                      >
                        Clear
                      </button>
                    </div>
                  )}
                  {createItemOpen && (
                    <div className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-border bg-card shadow-xl divide-y divide-border/60">
                      {(() => {
                        const q = createItemQuery.trim().toLowerCase();
                        const filtered = (options?.finished_goods || [])
                          .filter((fg) =>
                            createItemKind === "ACCESSORY"
                              ? fg.stock_item_type === "ACCESSORY"
                              : fg.stock_item_type !== "ACCESSORY"
                          )
                          .filter(
                            (fg) =>
                              !q ||
                              fg.name.toLowerCase().includes(q) ||
                              (fg.sku || "").toLowerCase().includes(q)
                          );
                        if (filtered.length === 0) {
                          return (
                            <div className="px-3 py-3 text-xs text-muted-foreground">
                              No {createItemKind === "ACCESSORY" ? "accessories" : "finished goods"} match &ldquo;{createItemQuery}&rdquo;.
                            </div>
                          );
                        }
                        return filtered.slice(0, 40).map((fg) => (
                          <button
                            key={fg.id}
                            type="button"
                            onMouseDown={() => {
                              setCreateForm((p) => ({
                                ...p,
                                inventory_item_id: String(fg.id),
                                source_location_id:
                                  fg.location_balances?.[0]?.location_id
                                    ? String(fg.location_balances[0].location_id)
                                    : fg.default_stock_location_id
                                      ? String(fg.default_stock_location_id)
                                      : p.source_location_id,
                              }));
                              setCreateItemQuery(fg.name);
                              setCreateItemOpen(false);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-primary/10 transition"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{fg.name}</div>
                              <div className="text-[10px] text-muted-foreground font-mono">
                                {fg.sku || "No SKU"} · {fg.stock_item_type === "ACCESSORY" ? "Accessory" : "Finished Good"}
                              </div>
                            </div>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${Number(fg.available_qty) > 0 ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}>
                              {fg.available_qty} {fg.unit_of_measure || ""}
                            </span>
                          </button>
                        ));
                      })()}
                    </div>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Source Warehouse / Showroom *</label>
                  <select
                    required
                    className={SEL}
                    value={createForm.source_location_id}
                    onChange={(e) => setCreateForm((p) => ({ ...p, source_location_id: e.target.value }))}
                  >
                    <option value="">-- Select Warehouse --</option>
                    {operationalLocations.map((l) => {
                      const bal = selectedFgItem?.location_balances.find((b) => b.location_id === l.id);
                      return (
                        <option key={l.id} value={l.id}>
                          {l.name} {bal ? `(On-hand: ${bal.qty})` : ""}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Quantity Sent to Maintenance *</label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    required
                    className={INP}
                    value={createForm.quantity}
                    onChange={(e) => setCreateForm((p) => ({ ...p, quantity: e.target.value }))}
                  />
                </div>
              </div>
            ) : createForm.source_type === "RENTAL_ASSET" ? (
              <div className="grid gap-3 sm:grid-cols-2 rounded-xl border border-border bg-muted/20 p-3.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Rental / Lease Asset Unit *</label>
                  <select
                    required
                    className={SEL}
                    value={createForm.rental_asset_id}
                    onChange={(e) => setCreateForm((p) => ({ ...p, rental_asset_id: e.target.value }))}
                  >
                    <option value="">-- Select Rental Asset --</option>
                    {(options?.rental_assets || []).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.asset_code} · {a.product_name} [{a.status}] {a.current_location_name ? `@ ${a.current_location_name}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Return Destination Warehouse</label>
                  <select
                    className={SEL}
                    value={createForm.return_location_id}
                    onChange={(e) => setCreateForm((p) => ({ ...p, return_location_id: e.target.value }))}
                  >
                    <option value="">Default Asset Location</option>
                    {operationalLocations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-4 rounded-xl border border-border bg-muted/20 p-3.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Customer Name *</label>
                  <input
                    required
                    className={INP}
                    placeholder="Customer Full Name"
                    value={createForm.customer_name}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Customer Phone *</label>
                  <input
                    required
                    className={INP}
                    placeholder="Phone Number"
                    value={createForm.customer_phone}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_phone: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Product (Optional)</label>
                  <select
                    className={SEL}
                    value={createForm.product_id}
                    onChange={(e) => setCreateForm((p) => ({ ...p, product_id: e.target.value }))}
                  >
                    <option value="">-- Non-Catalog / Custom --</option>
                    {(options?.products || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.product_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Customer Address</label>
                  <input
                    className={INP}
                    placeholder="Pickup / Delivery Address"
                    value={createForm.customer_address}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_address: e.target.value }))}
                  />
                </div>
              </div>
            )}

            {/* Vendor or Technician + Issue Details */}
            <div className="grid gap-3 sm:grid-cols-3">
              {createForm.location_mode === "VENDOR_WAREHOUSE" ? (
                <div>
                  <label className="mb-1 block text-xs font-semibold">Maintenance Vendor *</label>
                  <select
                    required={createForm.source_type === "FINISHED_GOOD"}
                    className={SEL}
                    value={createForm.vendor_id}
                    onChange={(e) => {
                      const v = options?.vendors.find((x) => String(x.id) === e.target.value);
                      setCreateForm((p) => ({
                        ...p,
                        vendor_id: e.target.value,
                        vendor_name: v?.name || "",
                        vendor_phone: v?.phone || "",
                      }));
                    }}
                  >
                    <option value="">-- Select Vendor --</option>
                    {(options?.vendors || []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.vendor_code}) · {v.phone}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-semibold">Assigned Workshop Technician / Worker</label>
                  <select
                    className={SEL}
                    value={
                      createForm.assigned_employee_id
                        ? `emp:${createForm.assigned_employee_id}`
                        : createForm.assigned_technician_id
                        ? `tech:${createForm.assigned_technician_id}`
                        : ""
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.startsWith("emp:")) {
                        setCreateForm((p) => ({
                          ...p,
                          assigned_employee_id: val.slice(4),
                          assigned_technician_id: "",
                        }));
                      } else if (val.startsWith("tech:")) {
                        setCreateForm((p) => ({
                          ...p,
                          assigned_technician_id: val.slice(5),
                          assigned_employee_id: "",
                        }));
                      } else {
                        setCreateForm((p) => ({
                          ...p,
                          assigned_employee_id: "",
                          assigned_technician_id: "",
                        }));
                      }
                    }}
                  >
                    <option value="">-- Select Workshop Worker --</option>
                    {(options?.employees || []).length > 0 ? (
                      <optgroup label="Workshop / HR Staff">
                        {(options?.employees || []).map((emp) => (
                          <option key={`emp-${emp.id}`} value={`emp:${emp.id}`}>
                            {emp.name} ({emp.designation || emp.employee_code})
                            {emp.employment_status === "DRAFT" || emp.is_active === false ? " · Onboarding" : ""}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {(options?.technicians || []).length > 0 ? (
                      <optgroup label="Service Technicians">
                        {(options?.technicians || []).map((t) => (
                          <option key={`tech-${t.id}`} value={`tech:${t.id}`}>
                            {t.name} ({t.role_label}) · ₹{t.default_labour_rate}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold">Issue / Maintenance Scope *</label>
                <input
                  required
                  className={INP}
                  placeholder="e.g. Teak bed polish touch-up & joint reinforcement"
                  value={createForm.issue_title}
                  onChange={(e) => setCreateForm((p) => ({ ...p, issue_title: e.target.value }))}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Transport Vehicle / Driver Details</label>
                <input
                  className={INP}
                  placeholder="e.g. Tata Ace WB-02-XXXX (Ramu)"
                  value={createForm.transport_vehicle_details}
                  onChange={(e) => setCreateForm((p) => ({ ...p, transport_vehicle_details: e.target.value }))}
                />
              </div>
            </div>

            {/* Cost Estimates, Transport & Customer Van Fare */}
            <div className="grid gap-3 sm:grid-cols-5 rounded-xl border border-border bg-muted/20 p-3.5">
              <div>
                <label className="mb-1 block text-[11px] font-semibold">Est. Repair / Vendor Cost (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={INP}
                  value={createForm.estimated_repair_cost}
                  onChange={(e) => setCreateForm((p) => ({ ...p, estimated_repair_cost: e.target.value }))}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold">Est. Raw Materials (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={INP}
                  value={createForm.estimated_material_cost}
                  onChange={(e) => setCreateForm((p) => ({ ...p, estimated_material_cost: e.target.value }))}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold">Est. Internal Transport (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={INP}
                  value={createForm.estimated_transport_cost}
                  onChange={(e) => setCreateForm((p) => ({ ...p, estimated_transport_cost: e.target.value }))}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold">Actual Going Transport (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={INP}
                  value={createForm.outbound_transport_cost}
                  onChange={(e) => setCreateForm((p) => ({ ...p, outbound_transport_cost: e.target.value }))}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold">Expected Return Date</label>
                <input
                  type="date"
                  className={INP}
                  value={createForm.expected_return_date}
                  onChange={(e) => setCreateForm((p) => ({ ...p, expected_return_date: e.target.value }))}
                />
              </div>
            </div>

            {createForm.is_customer_billable ? (
              <div className="grid gap-3 sm:grid-cols-3 rounded-xl border border-emerald-200 bg-emerald-50/30 p-3.5 dark:border-emerald-900">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Customer Repair Fee (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className={INP}
                    value={createForm.customer_repair_charge}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_repair_charge: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Customer Van Fare (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className={INP}
                    value={createForm.customer_van_fare}
                    onChange={(e) =>
                      setCreateForm((p) => ({
                        ...p,
                        customer_van_fare: e.target.value,
                        estimated_van_fare_charge: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">GST / Tax %</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className={INP}
                    value={createForm.customer_tax_rate_percent}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_tax_rate_percent: e.target.value }))}
                  />
                </div>
              </div>
            ) : null}

            {/* Optional Raw Materials & Per-Piece Staff Labour at Create Time */}
            <div className="space-y-3 rounded-xl border border-indigo-200/70 bg-indigo-50/30 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/15">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold uppercase text-foreground flex items-center gap-1.5">
                    <Package className="size-3.5 text-primary" /> Raw Materials &amp; Accessories (Optional at Create)
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Abhi hi polish, thinner, nails, fevicol, side patti/ply add kar sakte ho (aur baad me running job me bhi top-up kar paoge).
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setCreateMaterialLines((prev) => [
                        ...prev,
                        {
                          entry_kind: "ISSUE",
                          stage: "POLISH",
                          inventory_item_id: null,
                          material_name: "",
                          unit_of_measure: "LTR",
                          quantity: "1.000",
                          unit_cost: "0.00",
                        },
                      ])
                    }
                    className="rounded-lg border border-primary/40 bg-background px-2.5 py-1 text-[11px] font-bold text-primary hover:bg-primary/5"
                  >
                    + Issue Material
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCreateLaborLines((prev) => [
                        ...prev,
                        {
                          stage: "FITTING_WOODWORK",
                          activity_name: "Bed Fitting",
                          wage_type: "PIECE_RATE",
                          piece_count: "1.00",
                          rate_per_unit: "0.00",
                          wage_amount: "0.00",
                        },
                      ])
                    }
                    className="rounded-lg border border-indigo-300 bg-background px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50"
                  >
                    + Fitting Staff
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCreateLaborLines((prev) => [
                        ...prev,
                        {
                          stage: "POLISH",
                          activity_name: "Bed Polish",
                          wage_type: "PIECE_RATE",
                          piece_count: "1.00",
                          rate_per_unit: "0.00",
                          wage_amount: "0.00",
                        },
                      ])
                    }
                    className="rounded-lg border border-indigo-300 bg-background px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50"
                  >
                    + Polish Staff
                  </button>
                </div>
              </div>

              {createMaterialLines.map((line, idx) => (
                <div key={`cm-${idx}`} className="grid gap-2 sm:grid-cols-12 items-center rounded-lg border border-border bg-background p-2">
                  <div className="sm:col-span-2">
                    <select
                      className={SEL}
                      value={line.stage || "POLISH"}
                      onChange={(e) =>
                        setCreateMaterialLines((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, stage: e.target.value as MaintenanceMaterialLine["stage"] } : r))
                        )
                      }
                    >
                      <option value="FITTING_WOODWORK">Fitting</option>
                      <option value="POLISH">Polish</option>
                      <option value="UPHOLSTERY">Upholstery</option>
                      <option value="PACKING">Packing</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div className="sm:col-span-4">
                    <select
                      className={SEL}
                      value={line.inventory_item_id ? String(line.inventory_item_id) : ""}
                      onChange={(e) => {
                        const inv = options?.raw_materials.find((m) => String(m.id) === e.target.value);
                        setCreateMaterialLines((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? {
                                  ...r,
                                  inventory_item_id: inv ? inv.id : null,
                                  material_name: inv ? inv.name : r.material_name,
                                  unit_of_measure: inv ? inv.unit_of_measure : r.unit_of_measure,
                                  unit_cost: inv ? inv.unit_cost : r.unit_cost,
                                }
                              : r
                          )
                        );
                      }}
                    >
                      <option value="">-- Select Raw Material / Accessory --</option>
                      {(options?.raw_materials || []).map((m) => (
                        <option key={m.id} value={m.id}>
                          [{m.stock_item_type}] {m.name} (Stock: {m.current_stock} {m.unit_of_measure})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <select
                      className={SEL}
                      value={line.unit_of_measure || "PCS"}
                      onChange={(e) =>
                        setCreateMaterialLines((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, unit_of_measure: e.target.value } : r))
                        )
                      }
                    >
                      {["PCS", "PAIR", "SET", "LTR", "ML", "KG", "GM", "FT", "MTR", "SQFT", "BOX", "PKT"].map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-1">
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      className={INP}
                      placeholder="Qty"
                      value={line.quantity}
                      onChange={(e) =>
                        setCreateMaterialLines((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                        )
                      }
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      className={INP}
                      placeholder="Rate ₹"
                      value={line.unit_cost}
                      onChange={(e) =>
                        setCreateMaterialLines((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, unit_cost: e.target.value } : r))
                        )
                      }
                    />
                  </div>
                  <div className="sm:col-span-1 text-right">
                    <button
                      type="button"
                      onClick={() => setCreateMaterialLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}

              {createLaborLines.map((lr, idx) => (
                <div key={`cl-${idx}`} className="grid gap-2 sm:grid-cols-12 items-center rounded-lg border border-indigo-200 bg-background p-2">
                  <div className="sm:col-span-2">
                    <select
                      className={SEL}
                      value={lr.stage}
                      onChange={(e) =>
                        setCreateLaborLines((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, stage: e.target.value as MaintenanceLaborLine["stage"] } : r))
                        )
                      }
                    >
                      <option value="FITTING_WOODWORK">Fitting</option>
                      <option value="POLISH">Polish</option>
                      <option value="UPHOLSTERY">Upholstery</option>
                      <option value="PACKING">Packing</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <select
                      className={SEL}
                      value={
                        lr.employee_id
                          ? `emp:${lr.employee_id}`
                          : lr.technician_id
                          ? `tech:${lr.technician_id}`
                          : ""
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        setCreateLaborLines((prev) =>
                          prev.map((r, i) => {
                            if (i !== idx) return r;
                            if (val.startsWith("emp:")) {
                              return { ...r, employee_id: Number(val.slice(4)), technician_id: null };
                            }
                            if (val.startsWith("tech:")) {
                              return { ...r, technician_id: Number(val.slice(5)), employee_id: null };
                            }
                            return { ...r, employee_id: null, technician_id: null };
                          })
                        );
                      }}
                    >
                      <option value="">-- Select Staff --</option>
                      {(options?.employees || []).map((emp) => (
                        <option key={`e-${emp.id}`} value={`emp:${emp.id}`}>
                          {emp.name} ({emp.designation || emp.employee_code})
                          {emp.employment_status === "DRAFT" || emp.is_active === false ? " · Onboarding" : ""}
                        </option>
                      ))}
                      {(options?.technicians || []).map((t) => (
                        <option key={`t-${t.id}`} value={`tech:${t.id}`}>
                          [Tech] {t.name} ({t.role_label})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      className={INP}
                      placeholder="Work (e.g. Teak Bed Polish)"
                      value={lr.activity_name}
                      onChange={(e) =>
                        setCreateLaborLines((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, activity_name: e.target.value } : r))
                        )
                      }
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <input
                      type="number"
                      step="0.5"
                      min="0.01"
                      className={INP}
                      placeholder="Pcs"
                      value={lr.piece_count}
                      onChange={(e) => {
                        const pcs = e.target.value;
                        setCreateLaborLines((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? { ...r, piece_count: pcs, wage_amount: (Number(pcs || 0) * Number(r.rate_per_unit || 0)).toFixed(2) }
                              : r
                          )
                        );
                      }}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      className={INP}
                      placeholder="Rate/Pc ₹"
                      value={lr.rate_per_unit}
                      onChange={(e) => {
                        const rt = e.target.value;
                        setCreateLaborLines((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? { ...r, rate_per_unit: rt, wage_amount: (Number(r.piece_count || 0) * Number(rt || 0)).toFixed(2) }
                              : r
                          )
                        );
                      }}
                    />
                  </div>
                  <div className="sm:col-span-1 text-right">
                    <button
                      type="button"
                      onClick={() => setCreateLaborLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}

              {createMaterialLines.length > 0 && (
                <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createDeductMaterials}
                    onChange={(e) => setCreateDeductMaterials(e.target.checked)}
                  />
                  Deduct raw material stock immediately on order create
                </label>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={createForm.dispatch_immediately}
                  onChange={(e) => setCreateForm((p) => ({ ...p, dispatch_immediately: e.target.checked }))}
                />
                Dispatch immediately &amp; move stock / mark asset UNDER_REPAIR now
              </label>
              <button type="submit" disabled={busy} className={BTN_PRIMARY}>
                <Plus className="size-3.5" /> Create Maintenance Order
              </button>
            </div>
          </form>
        ) : null}

        {/* TAB 3: VENDOR WAREHOUSE STOCK + MAINTENANCE REPORT */}
        {activeTab === "vendor_report" ? (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Stock Value At Maint. Warehouses</div>
                <div className="mt-1 text-lg font-bold text-amber-700 tabular-nums">
                  {fmtMoney(reportData?.kpis.total_finished_goods_held_value)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Rental Assets In Repair</div>
                <div className="mt-1 text-lg font-bold">{reportData?.kpis.active_rental_assets_in_repair ?? 0}</div>
              </div>
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Vendor Repair Bills</div>
                <div className="mt-1 text-lg font-bold text-rose-600 tabular-nums">
                  {fmtMoney(reportData?.kpis.total_vendor_repair_charge)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Customer Van Fare Recovered</div>
                <div className="mt-1 text-lg font-bold text-emerald-700 tabular-nums">
                  {fmtMoney(reportData?.kpis.total_customer_van_fare)}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card overflow-x-auto">
              <div className="border-b border-border px-4 py-3 text-sm font-bold">
                Own Workshop &amp; Vendor Maintenance Warehouses Summary
              </div>
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/50 text-left uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5">Location</th>
                    <th className="px-4 py-2.5">Type / Vendor</th>
                    <th className="px-4 py-2.5 text-right">Stock Qty Held</th>
                    <th className="px-4 py-2.5 text-right">Stock Value</th>
                    <th className="px-4 py-2.5 text-right">Active</th>
                    <th className="px-4 py-2.5 text-right">Returned</th>
                    <th className="px-4 py-2.5 text-right">Scrapped</th>
                    <th className="px-4 py-2.5 text-right">Transport Cost</th>
                    <th className="px-4 py-2.5 text-right">Maint. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(reportData?.location_summary || []).length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-6 text-center text-muted-foreground">
                        No maintenance warehouse locations created yet. Dispatch a finished good to create Own Workshop or Vendor Maintenance Warehouses automatically.
                      </td>
                    </tr>
                  ) : (
                    (reportData?.location_summary || []).map((row) => (
                      <tr key={row.location_id}>
                        <td className="px-4 py-2.5 font-semibold">{row.location_name}</td>
                        <td className="px-4 py-2.5">{row.vendor_name || row.location_type}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-bold">{row.stock_qty_held}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtMoney(row.stock_value_held)}</td>
                        <td className="px-4 py-2.5 text-right">{row.active_orders_count}</td>
                        <td className="px-4 py-2.5 text-right">{row.completed_orders_count}</td>
                        <td className="px-4 py-2.5 text-right">{row.scrapped_orders_count}</td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-rose-600">
                          {fmtMoney(row.total_transport_cost)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-rose-600 font-semibold">
                          {fmtMoney(row.total_maintenance_cost)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-border bg-card overflow-x-auto">
              <div className="border-b border-border px-4 py-3 text-sm font-bold">
                Finished Goods Stock Currently Held at Vendor &amp; Own Maintenance Warehouses
              </div>
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/50 text-left uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5">Warehouse / Vendor</th>
                    <th className="px-4 py-2.5">Product</th>
                    <th className="px-4 py-2.5">SKU</th>
                    <th className="px-4 py-2.5 text-right">Qty Held</th>
                    <th className="px-4 py-2.5 text-right">Unit Cost</th>
                    <th className="px-4 py-2.5 text-right">Stock Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(reportData?.vendor_stock_items || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">
                        Zero finished goods currently sitting inside vendor or maintenance warehouses.
                      </td>
                    </tr>
                  ) : (
                    (reportData?.vendor_stock_items || []).map((item, i) => (
                      <tr key={`${item.location_id}-${item.inventory_item_id}-${i}`}>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold">{item.location_name}</div>
                          {item.vendor_name ? (
                            <div className="text-[11px] text-amber-700">Vendor: {item.vendor_name}</div>
                          ) : null}
                        </td>
                        <td className="px-4 py-2.5 font-medium">{item.product_name}</td>
                        <td className="px-4 py-2.5 font-mono">{item.sku || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-bold tabular-nums">
                          {item.qty_held} {item.unit_of_measure}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums">{fmtMoney(item.unit_cost)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                          {fmtMoney(item.stock_value)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>

      {payModal && selectedOrder && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl space-y-3">
            <h3 className="text-base font-bold text-foreground">
              Pay Worker (Cash / UPI)
            </h3>
            <p className="text-xs text-muted-foreground">
              <strong>{payModal.line.employee_name || payModal.line.technician_name || "Worker"}</strong> · {payModal.line.activity_name} · Wage{" "}
              <strong>{fmtMoney(payModal.line.wage_amount)}</strong>
            </p>
            {(() => {
              const wSummary = selectedOrder.labor_summary?.by_worker.find(
                (w) => w.employee_id && w.employee_id === payModal.line.employee_id
              );
              const advDue = Number(wSummary?.advance_outstanding || 0);
              const net = Math.max(0, Number(payModal.line.wage_amount || 0) - Number(payModal.advance_adjust_amount || 0));
              return (
                <div className="space-y-2.5 text-xs">
                  {advDue > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      Open Staff Advance Balance: <strong>{fmtMoney(advDue)}</strong>
                    </div>
                  )}
                  <label className="block">
                    <span className="mb-1 block font-semibold text-muted-foreground">Payment Account (Cash / UPI / Bank)</span>
                    <select
                      className={SEL}
                      value={payModal.finance_account_id}
                      onChange={(e) => setPayModal((prev) => (prev ? { ...prev, finance_account_id: e.target.value } : null))}
                    >
                      <option value="">-- Select Account --</option>
                      {(options?.finance_accounts || []).map((fa) => (
                        <option key={fa.id} value={fa.id}>
                          {fa.name} ({fa.kind})
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">Payment Date</span>
                      <input
                        type="date"
                        className={INP}
                        value={payModal.payment_date}
                        onChange={(e) => setPayModal((prev) => (prev ? { ...prev, payment_date: e.target.value } : null))}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">Work Completed</span>
                      <input
                        type="date"
                        className={INP}
                        value={payModal.work_completed_date}
                        onChange={(e) => setPayModal((prev) => (prev ? { ...prev, work_completed_date: e.target.value } : null))}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">Adjust Advance (₹)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        max={payModal.line.wage_amount}
                        className={INP}
                        value={payModal.advance_adjust_amount}
                        onChange={(e) => setPayModal((prev) => (prev ? { ...prev, advance_adjust_amount: e.target.value } : null))}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">UTR / Ref No</span>
                      <input
                        className={INP}
                        placeholder="Optional ref"
                        value={payModal.reference_no}
                        onChange={(e) => setPayModal((prev) => (prev ? { ...prev, reference_no: e.target.value } : null))}
                      />
                    </label>
                  </div>
                  <div className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900 font-semibold dark:bg-emerald-950/30 dark:text-emerald-200">
                    Net Cash/UPI Payable Now: {fmtMoney(net)}
                  </div>
                </div>
              );
            })()}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayModal(null)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !payModal.line.id}
                onClick={async () => {
                  if (!payModal.line.id) return;
                  try {
                    setBusy(true);
                    setError(null);
                    const updated = await payMaintenanceLaborLine(selectedOrder.id, payModal.line.id, {
                      finance_account_id: payModal.finance_account_id ? Number(payModal.finance_account_id) : null,
                      payment_mode: payModal.payment_mode,
                      payment_date: payModal.payment_date,
                      reference_no: payModal.reference_no,
                      advance_adjust_amount: payModal.advance_adjust_amount,
                      work_completed_date: payModal.work_completed_date,
                    });
                    syncInspector(updated, options);
                    setPayModal(null);
                    setNotice("Worker payout saved and advance adjusted.");
                    await loadAll(updated.id);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Failed to record worker payout.");
                  } finally {
                    setBusy(false);
                  }
                }}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                Confirm Payout
              </button>
            </div>
          </div>
        </div>
      )}
    </ERPPageShell>
  );
}
