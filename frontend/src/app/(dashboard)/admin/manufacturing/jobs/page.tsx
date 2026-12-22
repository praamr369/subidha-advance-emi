"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import DataTable from "@/components/ui/DataTable";
import {
  EntityLookupCombobox,
  FormImpactPanel,
  OperatorHint,
  RelatedRecordPreview,
  SmartFormShell,
  ValidationSummary,
  type EntityLookupOption,
} from "@/components/erp/forms";
import { ApiError } from "@/lib/api";
import { buildAdminManufacturingJobRoute } from "@/lib/route-builders";
import { ROUTES } from "@/lib/routes";
import {
  createProductionJob,
  listProductionJobs,
  listManufacturingBoms,
  type ProductionJob,
} from "@/services/manufacturing";
import { listStockLocations, searchAdminInventoryItems, type AdminInventoryItemSearchRow, type StockLocation } from "@/services/inventory";
import { listVendors, type Vendor } from "@/services/accounting";
import { listHrStaff, type HrStaff } from "@/services/admin-hr";

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "Unable to load the production job register.";
}

export default function AdminManufacturingJobsPage() {
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [validation, setValidation] = useState<{
    frontend: string[];
    backendMessage: string | null;
    backendFieldErrors: Record<string, string[]>;
  }>({ frontend: [], backendMessage: null, backendFieldErrors: {} });
  const [form, setForm] = useState({
    job_date: new Date().toISOString().slice(0, 10),
    job_type: "MANUFACTURING" as "MANUFACTURING" | "FINISHING",
    execution_mode: "IN_HOUSE" as "IN_HOUSE" | "VENDOR_OUTSOURCE",
    vendor: "",
    vendor_option: null as EntityLookupOption | null,
    vendor_challan_no: "",
    vendor_bill_amount: "0.00",
    vendor_transport_cost: "0.00",
    vendor_purchase_bill: "",
    overhead_cost: "0.00",
    finishing_category: "" as string,
    finished_good_inventory_item: "",
    finished_good_inventory_item_option: null as EntityLookupOption | null,
    bom: "",
    bom_option: null as EntityLookupOption | null,
    stock_location: "",
    stock_location_option: null as EntityLookupOption | null,
    planned_output_qty: "1.000",
    notes: "",
  });
  const [initialMaterials, setInitialMaterials] = useState<
    Array<{
      inventory_item: string;
      option: EntityLookupOption | null;
      entry_kind: "ISSUE" | "RETURN";
      quantity: string;
      unit_cost_snapshot: string;
    }>
  >([]);
  const [initialLabor, setInitialLabor] = useState<
    Array<{
      employee: string;
      activity_name: string;
      piece_count: string;
      rate_per_unit: string;
      wage_amount: string;
      work_started_date: string;
    }>
  >([]);

  const staffQuery = useQuery({
    queryKey: ["admin", "hr", "staff", "mfg-create"],
    queryFn: () => listHrStaff(),
  });
  const staffOptions: HrStaff[] = staffQuery.data?.results || [];

  const query = useQuery({
    queryKey: ["admin", "manufacturing", "jobs"],
    queryFn: () => listProductionJobs(),
  });

  const rows = query.data?.results || [];
  const loading = query.isLoading;
  const error = query.error ? (query.error as Error).message : null;

  const loadPage = useCallback(async () => {
    await query.refetch();
  }, [query]);

  async function searchInventoryOptions(query: string): Promise<EntityLookupOption[]> {
    const payload = await searchAdminInventoryItems({ q: query, include_draft: true });
    return payload.results.map((row: AdminInventoryItemSearchRow) => ({
      id: row.id,
      label: row.product_name,
      code: row.sku || row.product_code || undefined,
      subtitle: [row.stock_item_type, row.sku ? `SKU: ${row.sku}` : null].filter(Boolean).join(" · ") || undefined,
      thumbnailUrl: row.thumbnail_url || row.image_url || null,
      attributes: row.attributes,
      metadata: row as unknown as Record<string, unknown>,
    }));
  }

  async function searchBomOptions(query: string): Promise<EntityLookupOption[]> {
    const payload = await listManufacturingBoms({ search: query, status: "ACTIVE" });
    return payload.results.map((row) => ({
      id: row.id,
      label: row.bom_no,
      subtitle: row.finished_good_product_name || row.finished_good_sku || "Finished good",
      status: row.status,
      metadata: row as unknown as Record<string, unknown>,
    }));
  }

  async function searchStockLocationOptions(query: string): Promise<EntityLookupOption[]> {
    const payload = await listStockLocations({ search: query, is_active: true });
    return payload.results.map((row: StockLocation) => ({
      id: row.id,
      label: row.name,
      code: row.code,
      subtitle: row.location_type,
      status: row.is_active ? "ACTIVE" : "INACTIVE",
      metadata: row as unknown as Record<string, unknown>,
    }));
  }

  async function searchVendorOptions(query: string): Promise<EntityLookupOption[]> {
    const payload = await listVendors({ search: query, is_active: 1 });
    return (payload.results || []).map((row: Vendor) => ({
      id: row.id,
      label: row.name,
      subtitle: row.phone || row.gstin || undefined,
      metadata: row as unknown as Record<string, unknown>,
    }));
  }

  function validateForm(): string[] {
    const errors: string[] = [];
    if (!form.finished_good_inventory_item.trim()) {
      errors.push("Finished good inventory item is required.");
    }
    if (!form.job_date.trim()) {
      errors.push("Job date is required.");
    }
    if (!form.planned_output_qty.trim() || Number(form.planned_output_qty) <= 0) {
      errors.push("Planned output quantity must be greater than zero.");
    }
    if (form.job_type === "FINISHING" && !form.finishing_category) {
      errors.push("Finishing category is required for finishing work jobs.");
    }
    if (form.execution_mode === "VENDOR_OUTSOURCE" && !form.vendor.trim()) {
      errors.push("Select an outsource vendor when Execution Mode is Vendor Outsource.");
    }
    return errors;
  }

  async function handleCreateJob() {
    const frontendErrors = validateForm();
    setValidation({ frontend: frontendErrors, backendMessage: null, backendFieldErrors: {} });
    if (frontendErrors.length > 0) return;
    try {
      setSaving(true);
      setNotice(null);
      await createProductionJob({
        job_date: form.job_date,
        job_type: form.job_type,
        execution_mode: form.execution_mode,
        vendor: form.execution_mode === "VENDOR_OUTSOURCE" && form.vendor ? Number(form.vendor) : null,
        vendor_challan_no: form.execution_mode === "VENDOR_OUTSOURCE" ? form.vendor_challan_no.trim() : "",
        vendor_bill_amount: form.execution_mode === "VENDOR_OUTSOURCE" ? form.vendor_bill_amount || "0.00" : "0.00",
        vendor_transport_cost: form.execution_mode === "VENDOR_OUTSOURCE" ? form.vendor_transport_cost || "0.00" : "0.00",
        vendor_purchase_bill:
          form.execution_mode === "VENDOR_OUTSOURCE" && form.vendor_purchase_bill.trim()
            ? Number(form.vendor_purchase_bill)
            : null,
        overhead_cost: form.overhead_cost || "0.00",
        finishing_category: form.job_type === "FINISHING" ? form.finishing_category : null,
        finished_good_inventory_item: Number(form.finished_good_inventory_item),
        bom: form.bom ? Number(form.bom) : null,
        stock_location: form.stock_location ? Number(form.stock_location) : null,
        planned_output_qty: form.planned_output_qty,
        notes: form.notes,
        material_issue_lines:
          initialMaterials.filter((m) => m.inventory_item && Number(m.quantity || 0) > 0).length > 0
            ? initialMaterials
                .filter((m) => m.inventory_item && Number(m.quantity || 0) > 0)
                .map((m) => ({
                  inventory_item: Number(m.inventory_item),
                  entry_kind: m.entry_kind,
                  quantity: m.quantity,
                  unit_cost_snapshot: m.unit_cost_snapshot || undefined,
                }))
            : undefined,
        labor_lines:
          initialLabor.filter((l) => l.activity_name.trim() && Number(l.wage_amount || 0) > 0).length > 0
            ? initialLabor
                .filter((l) => l.activity_name.trim() && Number(l.wage_amount || 0) > 0)
                .map((l) => ({
                  employee: l.employee ? Number(l.employee) : null,
                  activity_name: l.activity_name.trim(),
                  piece_count: l.piece_count ? Math.max(1, Math.round(Number(l.piece_count))) : 1,
                  wage_amount: l.wage_amount,
                  work_started_date: l.work_started_date || null,
                }))
            : undefined,
      });
      setNotice("Production job created.");
      setInitialMaterials([]);
      setInitialLabor([]);
      setForm({
        job_date: new Date().toISOString().slice(0, 10),
        job_type: "MANUFACTURING",
        execution_mode: "IN_HOUSE",
        vendor: "",
        vendor_option: null,
        vendor_challan_no: "",
        vendor_bill_amount: "0.00",
        vendor_transport_cost: "0.00",
        vendor_purchase_bill: "",
        overhead_cost: "0.00",
        finishing_category: "",
        finished_good_inventory_item: "",
        bom: "",
        finished_good_inventory_item_option: null,
        bom_option: null,
        stock_location: "",
        stock_location_option: null,
        planned_output_qty: "1.000",
        notes: "",
      });
      await loadPage();
    } catch (err) {
      if (err instanceof ApiError) {
        setValidation({
          frontend: [],
          backendMessage: err.readableMessage || "Unable to save the production job.",
          backendFieldErrors: err.fieldErrors || {},
        });
        return;
      }
      setNotice(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const columns = useMemo(
    () => [
      {
        key: "job_no",
        title: "Job",
        render: (row: ProductionJob) => (
          <div>
            <div className="font-medium text-foreground">{row.job_no}</div>
            <div className="text-xs text-muted-foreground">{row.job_date}</div>
          </div>
        ),
      },
      {
        key: "finished_good_product_name",
        title: "Finished Good",
        render: (row: ProductionJob) => row.finished_good_product_name || row.finished_good_sku || "—",
      },
      {
        key: "job_type",
        title: "Mode / Type",
        render: (row: ProductionJob) => (
          <span className="inline-flex flex-col text-xs">
            <span className={`font-medium ${row.execution_mode === "VENDOR_OUTSOURCE" ? "text-amber-700" : "text-foreground"}`}>
              {row.execution_mode === "VENDOR_OUTSOURCE" ? "Outsource" : "In-House"} · {row.job_type === "FINISHING" ? "Finishing" : "Mfg"}
            </span>
            {row.vendor_name ? (
              <span className="text-[11px] text-muted-foreground">{row.vendor_name}</span>
            ) : row.finishing_category_display ? (
              <span className="text-[11px] text-muted-foreground">{row.finishing_category_display}</span>
            ) : null}
          </span>
        ),
      },
      { key: "status", title: "Status" },
      {
        key: "planned_output_qty",
        title: "Output",
        render: (row: ProductionJob) => `${row.completed_output_qty} / ${row.planned_output_qty}`,
      },
      {
        key: "total_production_cost",
        title: "Total / Unit Cost",
        render: (row: ProductionJob) => (
          <div className="text-xs tabular-nums">
            <div className="font-semibold">₹{Number(row.total_production_cost || row.wip_cost || 0).toFixed(2)}</div>
            <div className="text-[11px] text-muted-foreground">
              Unit: ₹{Number(row.finished_goods_unit_cost || 0).toFixed(2)}
              {row.completion_days != null ? ` · ${row.completion_days}d` : ""}
            </div>
          </div>
        ),
      },
      { key: "accounting_status", title: "Accounting" },
    ],
    []
  );

  return (
    <ERPPageShell
      eyebrow="Manufacturing"
      title="Production Jobs"
      subtitle="Release furniture jobs only when BOM and material planning are ready. Raw issue, output receipt, scrap capture, and job completion stay explicit and auditable."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Manufacturing", href: ROUTES.admin.manufacturing },
        { label: "Production Jobs" },
      ]}
      actions={[
        { href: ROUTES.admin.manufacturing, label: "Overview", variant: "secondary" },
        { href: ROUTES.admin.manufacturingBoms, label: "BOM Register", variant: "secondary" },
      ]}
      stats={[
        { label: "Visible", value: String(rows.length), tone: "info" },
        { label: "Released", value: String(rows.filter((item) => item.status === "RELEASED").length) },
        { label: "In Progress", value: String(rows.filter((item) => item.status === "IN_PROGRESS").length) },
        { label: "Completed", value: String(rows.filter((item) => item.status === "COMPLETED").length) },
      ]}
      statusBadge={{ label: "Production Control", tone: "info" }}
    >
      <div className="space-y-6">
        {notice ? (
          <div className="rounded-xl border border-emerald-600/35 bg-emerald-600/10 px-4 py-3 text-sm text-foreground">
            {notice}
          </div>
        ) : null}
        {loading ? <ERPLoadingState label="Loading production jobs..." /> : null}
        {!loading && error ? (
          <ERPErrorState title="Production jobs unavailable" description={error} onRetry={() => void loadPage()} />
        ) : null}

        <ERPSectionShell
          title="Create Production Job"
          description="Use a BOM-backed job when available so material planning can seed from the active revision. Procurement remains the source of raw inward; production only consumes and converts stock."
        >
          <SmartFormShell
            sidePanel={
              <>
                <OperatorHint>
                  Creating a job does not consume stock unless the backend posts a material issue. Stock, costing, and
                  accounting effects remain backend-controlled and auditable.
                </OperatorHint>
                <FormImpactPanel
                  items={[
                    "A job starts as a draft record until you release/operate it in the job detail screen.",
                    "BOM selection is optional; use it when the active revision is ready for production control.",
                    "Material availability must come from real stock APIs only (no manual assumptions).",
                  ]}
                />
                <RelatedRecordPreview
                  title="Selected references"
                  rows={[
                    {
                      label: "Finished good",
                      value: form.finished_good_inventory_item_option?.label || "—",
                    },
                    {
                      label: "BOM",
                      value: form.bom_option?.label || "—",
                    },
                    {
                      label: "Stock location",
                      value: form.stock_location_option
                        ? `${form.stock_location_option.label}${form.stock_location_option.code ? ` (${form.stock_location_option.code})` : ""}`
                        : "—",
                    },
                  ].filter((row) => row.value !== "—")}
                />
                <ValidationSummary
                  frontendErrors={validation.frontend}
                  backendMessage={validation.backendMessage}
                  backendFieldErrors={validation.backendFieldErrors}
                />
              </>
            }
          >
            <div className="grid gap-4 md:grid-cols-2">
              <label className="grid gap-2 text-sm">
                <span>Job Date</span>
                <input
                  type="date"
                  value={form.job_date}
                  onChange={(event) => setForm((current) => ({ ...current, job_date: event.target.value }))}
                  className="rounded-xl border border-border bg-background px-3 py-2"
                />
              </label>
              <label className="grid gap-2 text-sm">
                <span>Job Type</span>
                <select
                  value={form.job_type}
                  onChange={(e) =>
                    setForm((c) => ({ ...c, job_type: e.target.value as "MANUFACTURING" | "FINISHING", finishing_category: "" }))
                  }
                  className="rounded-xl border border-border bg-background px-3 py-2"
                >
                  <option value="MANUFACTURING">Manufacturing</option>
                  <option value="FINISHING">Finishing / Post-Production Work</option>
                </select>
              </label>
              {form.job_type === "FINISHING" && (
                <label className="grid gap-2 text-sm">
                  <span>Finishing Category *</span>
                  <select
                    value={form.finishing_category}
                    onChange={(e) => setForm((c) => ({ ...c, finishing_category: e.target.value }))}
                    className="rounded-xl border border-border bg-background px-3 py-2"
                  >
                    <option value="">— Select —</option>
                    <option value="POLISH">Polish / Lacquer</option>
                    <option value="INSTALLATION">Installation</option>
                    <option value="WOODWORK">Wood Work / Improvement</option>
                    <option value="UPHOLSTERY">Upholstery / Fabric</option>
                    <option value="PAINTING">Painting / Coating</option>
                    <option value="OTHER">Other Finishing</option>
                  </select>
                </label>
              )}
              <EntityLookupCombobox
                label="Finished Good Inventory Item"
                value={form.finished_good_inventory_item || null}
                onChange={(value, option) =>
                  setForm((current) => ({
                    ...current,
                    finished_good_inventory_item: value || "",
                    finished_good_inventory_item_option: option ?? null,
                  }))
                }
                search={searchInventoryOptions}
                required
                placeholder="Search finished goods by name or SKU..."
              />
              <EntityLookupCombobox
                label="BOM (optional)"
                value={form.bom || null}
                onChange={(value, option) => {
                  const meta = option?.metadata as { finished_good_inventory_item_id?: number; finished_good_product_name?: string; finished_good_sku?: string } | undefined;
                  const fgId = meta?.finished_good_inventory_item_id;
                  const fgLabel = meta?.finished_good_product_name || meta?.finished_good_sku || "";
                  setForm((current) => ({
                    ...current,
                    bom: value || "",
                    bom_option: option ?? null,
                    // Auto-fill finished good from BOM when not already set
                    ...(fgId && !current.finished_good_inventory_item ? {
                      finished_good_inventory_item: String(fgId),
                      finished_good_inventory_item_option: { id: fgId, label: fgLabel },
                    } : {}),
                  }));
                }}
                search={searchBomOptions}
                placeholder="Search BOM by number or finished-good name..."
              />
              <EntityLookupCombobox
                label="Stock Location (optional)"
                value={form.stock_location || null}
                onChange={(value, option) =>
                  setForm((current) => ({
                    ...current,
                    stock_location: value || "",
                    stock_location_option: option ?? null,
                  }))
                }
                search={searchStockLocationOptions}
                placeholder="Search stock location by code or name..."
              />
              <label className="grid gap-2 text-sm">
                <span>Execution Mode</span>
                <select
                  value={form.execution_mode}
                  onChange={(e) =>
                    setForm((c) => ({
                      ...c,
                      execution_mode: e.target.value as "IN_HOUSE" | "VENDOR_OUTSOURCE",
                    }))
                  }
                  className="rounded-xl border border-border bg-background px-3 py-2"
                >
                  <option value="IN_HOUSE">In-House (Own Workshop)</option>
                  <option value="VENDOR_OUTSOURCE">Vendor Outsource</option>
                </select>
              </label>
              <label className="grid gap-2 text-sm">
                <span>Planned Output Qty</span>
                <input
                  value={form.planned_output_qty}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, planned_output_qty: event.target.value }))
                  }
                  className="rounded-xl border border-border bg-background px-3 py-2"
                />
              </label>
              <label className="grid gap-2 text-sm">
                <span>Overhead Cost (₹)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.overhead_cost}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, overhead_cost: event.target.value }))
                  }
                  className="rounded-xl border border-border bg-background px-3 py-2"
                />
              </label>
              {form.execution_mode === "VENDOR_OUTSOURCE" && (
                <div className="md:col-span-2 grid gap-4 rounded-xl border border-amber-300/70 bg-amber-50/40 p-4 dark:border-amber-900 dark:bg-amber-950/20 md:grid-cols-2">
                  <EntityLookupCombobox
                    label="Outsource Vendor *"
                    value={form.vendor || null}
                    onChange={(value, option) =>
                      setForm((current) => ({
                        ...current,
                        vendor: value || "",
                        vendor_option: option ?? null,
                      }))
                    }
                    search={searchVendorOptions}
                    required
                    placeholder="Search vendor by name or phone..."
                  />
                  <label className="grid gap-2 text-sm">
                    <span>Challan No</span>
                    <input
                      value={form.vendor_challan_no}
                      onChange={(e) => setForm((c) => ({ ...c, vendor_challan_no: e.target.value }))}
                      placeholder="e.g. CH-2026-041"
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Vendor Charge (₹)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.vendor_bill_amount}
                      onChange={(e) => setForm((c) => ({ ...c, vendor_bill_amount: e.target.value }))}
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Transport Cost (₹)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.vendor_transport_cost}
                      onChange={(e) => setForm((c) => ({ ...c, vendor_transport_cost: e.target.value }))}
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Purchase Bill ID (optional)</span>
                    <input
                      type="number"
                      min="1"
                      value={form.vendor_purchase_bill}
                      onChange={(e) => setForm((c) => ({ ...c, vendor_purchase_bill: e.target.value }))}
                      placeholder="Link Vendor Ledger Bill"
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                </div>
              )}
              <label className="grid gap-2 text-sm md:col-span-2">
                <span>Notes</span>
                <textarea
                  rows={3}
                  value={form.notes}
                  onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                  className="rounded-xl border border-border bg-background px-3 py-2"
                />
              </label>
              <div className="md:col-span-2 space-y-2 rounded-xl border border-border bg-muted/20 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase text-foreground">
                      Raw Materials &amp; Accessories (Optional at Create)
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Polish, thinner, nails, fevicol, side patti, dasa, ply yahin add kar sakte ho (draft line ke saath job start hoga, aur baad me top-up bhi hoga).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setInitialMaterials((prev) => [
                        ...prev,
                        { inventory_item: "", option: null, entry_kind: "ISSUE", quantity: "1.000", unit_cost_snapshot: "" },
                      ])
                    }
                    className="rounded-lg border border-primary/40 bg-background px-3 py-1 text-xs font-bold text-primary hover:bg-primary/5"
                  >
                    + Add Raw Material / Accessory
                  </button>
                </div>
                {initialMaterials.map((row, idx) => (
                  <div key={`im-${idx}`} className="grid gap-3 sm:grid-cols-2 rounded-lg border border-border bg-background p-3">
                    <div className="sm:col-span-2">
                      <EntityLookupCombobox
                        label="Material / Accessory"
                        value={row.inventory_item || null}
                        onChange={(value, option) => {
                          const meta = option?.metadata as { standard_unit_cost?: string; purchase_unit_cost?: string } | undefined;
                          const autoCost = meta?.standard_unit_cost || meta?.purchase_unit_cost || "";
                          setInitialMaterials((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, inventory_item: value || "", option: option ?? null, unit_cost_snapshot: autoCost ? String(autoCost) : r.unit_cost_snapshot }
                                : r
                            )
                          );
                        }}
                        search={searchInventoryOptions}
                        placeholder="Search polish, nails, ply, side patti..."
                      />
                    </div>
                    <label className="grid gap-1 text-xs">
                      <span>Kind</span>
                      <select
                        value={row.entry_kind}
                        onChange={(e) =>
                          setInitialMaterials((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, entry_kind: e.target.value as "ISSUE" | "RETURN" } : r))
                          )
                        }
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      >
                        <option value="ISSUE">Issue (Deduct)</option>
                        <option value="RETURN">Return (Leftover)</option>
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span>Qty (0.001 precision)</span>
                      <input
                        type="number"
                        step="0.001"
                        min="0.001"
                        value={row.quantity}
                        onChange={(e) =>
                          setInitialMaterials((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                          )
                        }
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      />
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span>Unit Cost (₹)</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.unit_cost_snapshot}
                        onChange={(e) =>
                          setInitialMaterials((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, unit_cost_snapshot: e.target.value } : r))
                          )
                        }
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      />
                    </label>
                    <div className="flex items-end justify-end">
                      <button
                        type="button"
                        onClick={() => setInitialMaterials((prev) => prev.filter((_, i) => i !== idx))}
                        className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="md:col-span-2 space-y-2 rounded-xl border border-indigo-200/70 bg-indigo-50/30 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/15">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase text-foreground">
                      Fitting &amp; Polish Staff Labour (Optional at Create)
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Kaam karne wale staff ko yahin add karo (per-piece rate, pcs, start date) taaki Staff Work Sheet aur Advance hisab jud sake.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setInitialLabor((prev) => [
                          ...prev,
                          {
                            employee: "",
                            activity_name: "Bed Carpentry / Fitting",
                            piece_count: "1",
                            rate_per_unit: "",
                            wage_amount: "",
                            work_started_date: new Date().toISOString().slice(0, 10),
                          },
                        ])
                      }
                      className="rounded-lg border border-indigo-300 bg-background px-2.5 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-50"
                    >
                      + Fitting Staff
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setInitialLabor((prev) => [
                          ...prev,
                          {
                            employee: "",
                            activity_name: "PU / Melamine Polish",
                            piece_count: "1",
                            rate_per_unit: "",
                            wage_amount: "",
                            work_started_date: new Date().toISOString().slice(0, 10),
                          },
                        ])
                      }
                      className="rounded-lg border border-indigo-300 bg-background px-2.5 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-50"
                    >
                      + Polish Staff
                    </button>
                  </div>
                </div>
                {initialLabor.map((row, idx) => (
                  <div key={`il-${idx}`} className="grid gap-3 sm:grid-cols-2 rounded-lg border border-indigo-200 bg-background p-3">
                    <label className="grid gap-1 text-xs">
                      <span>Staff / Worker</span>
                      <select
                        value={row.employee}
                        onChange={(e) =>
                          setInitialLabor((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, employee: e.target.value } : r))
                          )
                        }
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      >
                        <option value="">-- Select Staff --</option>
                        {staffOptions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} {s.designation ? `(${s.designation})` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span>Work / Activity *</span>
                      <input
                        value={row.activity_name}
                        onChange={(e) =>
                          setInitialLabor((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, activity_name: e.target.value } : r))
                          )
                        }
                        placeholder="e.g. Bed Frame Fitting"
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      />
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span>Pieces</span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={row.piece_count}
                        onChange={(e) => {
                          const pcs = e.target.value;
                          setInitialLabor((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    piece_count: pcs,
                                    wage_amount:
                                      r.rate_per_unit && Number(pcs || 0) > 0
                                        ? (Number(pcs) * Number(r.rate_per_unit)).toFixed(2)
                                        : r.wage_amount,
                                  }
                                : r
                            )
                          );
                        }}
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      />
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span>Rate / Piece (₹)</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.rate_per_unit}
                        onChange={(e) => {
                          const rt = e.target.value;
                          setInitialLabor((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    rate_per_unit: rt,
                                    wage_amount:
                                      rt && Number(r.piece_count || 0) > 0
                                        ? (Number(r.piece_count) * Number(rt)).toFixed(2)
                                        : r.wage_amount,
                                  }
                                : r
                            )
                          );
                        }}
                        placeholder="Auto-calculates wage"
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                      />
                    </label>
                    <label className="grid gap-1 text-xs">
                      <span>Total Wage (₹) *</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={row.wage_amount}
                        onChange={(e) =>
                          setInitialLabor((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, wage_amount: e.target.value } : r))
                          )
                        }
                        className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-semibold"
                      />
                    </label>
                    <div className="flex items-end justify-between gap-2">
                      <label className="grid flex-1 gap-1 text-xs">
                        <span>Start Date</span>
                        <input
                          type="date"
                          value={row.work_started_date}
                          onChange={(e) =>
                            setInitialLabor((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, work_started_date: e.target.value } : r))
                            )
                          }
                          className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => setInitialLabor((prev) => prev.filter((_, i) => i !== idx))}
                        className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => void handleCreateJob()}
                disabled={saving}
                className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-60"
              >
                {saving ? "Saving..." : "Create Production Job"}
              </button>
            </div>
          </SmartFormShell>
        </ERPSectionShell>

        {!loading && !error ? (
          <ERPSectionShell
            title="Production Job Register"
            description="Open the job detail to release the work order, post material issue, receive finished goods, record scrap, and complete the job."
          >
            <DataTable
              columns={columns}
              rows={rows}
              emptyText="No production jobs found."
              onRowClick={(row) => {
                window.location.href = buildAdminManufacturingJobRoute(row.id);
              }}
            />
          </ERPSectionShell>
        ) : null}
      </div>
    </ERPPageShell>
  );
}
