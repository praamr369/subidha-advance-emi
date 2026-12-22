"use client";
import { useQuery } from "@tanstack/react-query";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import ERPDetailGrid from "@/components/erp/ERPDetailGrid";
import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import { EntityLookupCombobox, type EntityLookupOption } from "@/components/erp/forms";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import {
  cancelProductionJob,
  completeProductionJob,
  createBomRevisionFromJob,
  getProductionJob,
  getProductionJobCostSheet,
  openProductionDocumentPdf,
  payProductionLaborLine,
  postProductionMaterials,
  postProductionOutput,
  postProductionLabor,
  releaseProductionJob,
  updateProductionJobCosting,
  type ProductionJob,
  type ProductionJobCostSheet,
  type ProductionLaborLine,
} from "@/services/manufacturing";
import { listHrStaff, type HrStaff } from "@/services/admin-hr";
import { listFinanceAccounts, listVendors, type FinanceAccount, type Vendor } from "@/services/accounting";
import { searchAdminInventoryItems, type AdminInventoryItemSearchRow } from "@/services/inventory";

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return "Unable to load the production job.";
}


function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleString("en-IN");
}

export default function AdminManufacturingJobDetailPage() {
  const params = useParams<{ id: string }>();
  const jobId = params?.id;

  const [job, setJob] = useState<ProductionJob | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorState, setErrorState] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [materialForm, setMaterialForm] = useState({
    movement_date: new Date().toISOString().slice(0, 10),
    entry_kind: "ISSUE",
    inventory_item: "",
    inventory_item_option: null as EntityLookupOption | null,
    unit_of_measure: "CFT",
    work_part: "",
    issued_to_employee: "",
    quantity: "",
    unit_cost_snapshot: "",
    notes: "",
  });
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [payModal, setPayModal] = useState<{
    line: ProductionLaborLine;
    finance_account_id: string;
    payment_date: string;
    reference_no: string;
    advance_adjust_amount: string;
    work_completed_date: string;
  } | null>(null);
  const [outputForm, setOutputForm] = useState({
    output_date: new Date().toISOString().slice(0, 10),
    receipt_quantity: "",
    receipt_unit_cost: "",
    scrap_inventory_item: "",
    scrap_inventory_item_option: null as EntityLookupOption | null,
    scrap_quantity: "",
    scrap_unit_cost: "",
    scrap_reason: "",
    notes: "",
  });
  const [employees, setEmployees] = useState<HrStaff[]>([]);
  const [costSheet, setCostSheet] = useState<ProductionJobCostSheet | null>(null);
  const [costingForm, setCostingForm] = useState({
    execution_mode: "IN_HOUSE" as "IN_HOUSE" | "VENDOR_OUTSOURCE",
    vendor: "",
    vendor_option: null as EntityLookupOption | null,
    vendor_challan_no: "",
    vendor_bill_amount: "0.00",
    vendor_transport_cost: "0.00",
    vendor_purchase_bill: "",
    overhead_cost: "0.00",
  });
  const [laborForm, setLaborForm] = useState({
    id: undefined as number | undefined,
    employee: "",
    activity_name: "",
    hours_worked: "",
    piece_count: "1",
    rate_per_unit: "",
    wage_amount: "",
    work_started_date: new Date().toISOString().slice(0, 10),
    work_completed_date: "",
  });

  const rqQuery = useQuery({
    queryKey: ['manufacturingJobPage', jobId],
    queryFn: async () => {
      if (!jobId) throw new Error("Production job id is missing.");
      const [next, staffRes] = await Promise.all([
        getProductionJob(jobId as string),
        listHrStaff(),
      ]);
      return { next, staffRes };
    },
    enabled: !!jobId,
  });

  const loading = rqQuery.isLoading;
  const error = errorState || (rqQuery.error ? toErrorMessage(rqQuery.error) : (!jobId ? "Production job id is missing." : null));

  const loadPage = useCallback(async () => {
    setErrorState(null);
    await rqQuery.refetch();
  }, [rqQuery]);

  useEffect(() => {
    if (rqQuery.data) {
      const loaded = rqQuery.data.next;
      setJob(loaded);
      setEmployees(rqQuery.data.staffRes.results);
      setCostingForm({
        execution_mode: loaded.execution_mode === "VENDOR_OUTSOURCE" ? "VENDOR_OUTSOURCE" : "IN_HOUSE",
        vendor: loaded.vendor ? String(loaded.vendor) : "",
        vendor_option: loaded.vendor ? { id: loaded.vendor, label: loaded.vendor_name || `Vendor #${loaded.vendor}` } : null,
        vendor_challan_no: loaded.vendor_challan_no || "",
        vendor_bill_amount: loaded.vendor_bill_amount || "0.00",
        vendor_transport_cost: loaded.vendor_transport_cost || "0.00",
        vendor_purchase_bill: loaded.vendor_purchase_bill ? String(loaded.vendor_purchase_bill) : "",
        overhead_cost: loaded.overhead_cost || "0.00",
      });
      setErrorState(null);
      if (jobId) {
        getProductionJobCostSheet(jobId as string).then(setCostSheet).catch(() => setCostSheet(null));
      }
      listFinanceAccounts({ is_active: 1 })
        .then((r) => setFinanceAccounts(r.results || []))
        .catch(() => setFinanceAccounts([]));
    } else if (rqQuery.error) {
      setJob(null);
    }
  }, [rqQuery.data, rqQuery.error]);

  async function handleRelease() {
    if (!job) return;
    try {
      setSaving(true);
      setNotice(null);
      const response = await releaseProductionJob(job.id);
      setJob(response.job);
      setNotice("Production job released.");
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handlePostDraftMaterials() {
    if (!job) return;
    try {
      setSaving(true);
      setNotice(null);
      const response = await postProductionMaterials(job.id, {
        movement_date: materialForm.movement_date,
      });
      setJob(response.job);
      setNotice("Pending material lines posted.");
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handlePostMaterialBatch() {
    if (!job || !materialForm.inventory_item.trim() || !materialForm.quantity.trim()) return;
    try {
      setSaving(true);
      setNotice(null);
      const response = await postProductionMaterials(job.id, {
        movement_date: materialForm.movement_date,
        lines: [
          {
            inventory_item: Number(materialForm.inventory_item),
            entry_kind: materialForm.entry_kind as "ISSUE" | "RETURN",
            quantity: materialForm.quantity,
            unit_cost_snapshot: materialForm.unit_cost_snapshot || undefined,
            unit_of_measure: materialForm.unit_of_measure || undefined,
            work_part: materialForm.work_part || undefined,
            issued_to_employee: materialForm.issued_to_employee ? Number(materialForm.issued_to_employee) : null,
            notes: materialForm.notes,
          },
        ],
      });
      setJob(response.job);
      setNotice(
        materialForm.entry_kind === "RETURN"
          ? "Material return correction posted."
          : "Material issue batch posted."
      );
      setMaterialForm({
        movement_date: new Date().toISOString().slice(0, 10),
        entry_kind: "ISSUE",
        inventory_item: "",
        inventory_item_option: null,
        unit_of_measure: "CFT",
        work_part: "",
        issued_to_employee: "",
        quantity: "",
        unit_cost_snapshot: "",
        notes: "",
      });
      if (jobId) {
        getProductionJobCostSheet(jobId as string).then(setCostSheet).catch(() => setCostSheet(null));
      }
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handlePostOutputBatch() {
    if (!job) return;
    const hasReceipt = outputForm.receipt_quantity.trim();
    const hasScrap = outputForm.scrap_quantity.trim();
    if (!hasReceipt && !hasScrap) return;

    try {
      setSaving(true);
      setNotice(null);
      const response = await postProductionOutput(job.id, {
        output_date: outputForm.output_date,
        receipt_lines: hasReceipt
          ? [
              {
                quantity: outputForm.receipt_quantity,
                unit_cost_snapshot: outputForm.receipt_unit_cost || undefined,
                notes: outputForm.notes,
              },
            ]
          : undefined,
        scrap_lines: hasScrap
          ? [
              {
                inventory_item: outputForm.scrap_inventory_item
                  ? Number(outputForm.scrap_inventory_item)
                  : null,
                quantity: outputForm.scrap_quantity,
                unit_cost_snapshot: outputForm.scrap_unit_cost || undefined,
                reason: outputForm.scrap_reason || undefined,
                notes: outputForm.notes,
              },
            ]
          : undefined,
      });
      setJob(response.job);
      setNotice("Production output batch posted.");
      setOutputForm({
        output_date: new Date().toISOString().slice(0, 10),
        receipt_quantity: "",
        receipt_unit_cost: "",
        scrap_inventory_item: "",
        scrap_inventory_item_option: null,
        scrap_quantity: "",
        scrap_unit_cost: "",
        scrap_reason: "",
        notes: "",
      });
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handlePostLabor() {
    if (!job) return;
    const isFormEmpty = !laborForm.employee.trim() && !laborForm.wage_amount.trim();
    try {
      setSaving(true);
      setNotice(null);
      
      const payload = isFormEmpty ? undefined : {
        labor_lines: [
          {
            ...(laborForm.id ? { id: laborForm.id } : {}),
            employee: Number(laborForm.employee),
            activity_name: laborForm.activity_name || "General Labor",
            hours_worked: laborForm.hours_worked || null,
            piece_count: laborForm.piece_count || null,
            wage_amount: laborForm.wage_amount,
            work_started_date: laborForm.work_started_date || null,
            work_completed_date: laborForm.work_completed_date || null,
          },
        ],
      };
      
      const response = await postProductionLabor(job.id, payload);
      setJob(response.job);
      setNotice("Production labor posted successfully.");
      if (jobId) {
        getProductionJobCostSheet(jobId as string).then(setCostSheet).catch(() => setCostSheet(null));
      }
      if (!isFormEmpty) {
        setLaborForm({
          id: undefined,
          employee: "",
          activity_name: "",
          hours_worked: "",
          piece_count: "1",
          rate_per_unit: "",
          wage_amount: "",
          work_started_date: new Date().toISOString().slice(0, 10),
          work_completed_date: "",
        });
      }
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function searchMaterialOptions(query: string): Promise<EntityLookupOption[]> {
    const payload = await searchAdminInventoryItems({ q: query, include_draft: true });
    return (payload.results || []).map((row: AdminInventoryItemSearchRow) => ({
      id: row.id,
      label: row.product_name,
      code: row.sku || row.product_code || undefined,
      subtitle: [row.stock_item_type, row.sku ? `SKU: ${row.sku}` : null].filter(Boolean).join(" · ") || undefined,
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

  async function handleSaveCosting() {
    if (!job) return;
    try {
      setSaving(true);
      setNotice(null);
      const res = await updateProductionJobCosting(job.id, {
        execution_mode: costingForm.execution_mode,
        vendor: costingForm.execution_mode === "VENDOR_OUTSOURCE" && costingForm.vendor ? Number(costingForm.vendor) : null,
        vendor_challan_no: costingForm.vendor_challan_no.trim(),
        vendor_bill_amount: costingForm.vendor_bill_amount || "0.00",
        vendor_transport_cost: costingForm.vendor_transport_cost || "0.00",
        vendor_purchase_bill: costingForm.vendor_purchase_bill.trim() ? Number(costingForm.vendor_purchase_bill) : null,
        overhead_cost: costingForm.overhead_cost || "0.00",
      });
      setJob(res.job);
      if (jobId) {
        getProductionJobCostSheet(jobId as string).then(setCostSheet).catch(() => setCostSheet(null));
      }
      setNotice("Outsource & overhead costing updated.");
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleComplete() {
    if (!job) return;
    try {
      setSaving(true);
      setNotice(null);
      const response = await completeProductionJob(job.id);
      setJob(response.job);
      setNotice("Production job completed.");
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleCancel() {
    if (!job || !cancelReason.trim()) return;
    try {
      setSaving(true);
      setNotice(null);
      const response = await cancelProductionJob(job.id, cancelReason);
      setJob(response.job);
      setNotice("Production job cancelled.");
      setCancelReason("");
    } catch (err) {
      setErrorState(toErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ERPPageShell
      eyebrow={job?.job_type === "FINISHING" ? "Manufacturing · Finishing Work" : "Manufacturing"}
      title={job?.job_no || "Production Job"}
      subtitle={
        job?.job_type === "FINISHING"
          ? `Finishing job — ${job.finishing_category_display || job.finishing_category || "Post-production work"}. Material consumption and staff labor here capitalize to finished goods through WIP. No new output is produced; only finishing costs are absorbed.`
          : "This job detail keeps BOM reference, raw issue, WIP, finished-goods receipt, scrap, and costing posture in one operational view while inventory and accounting remain separate posted truths."
      }
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Manufacturing", href: ROUTES.admin.manufacturing },
        { label: "Production Jobs", href: ROUTES.admin.manufacturingJobs },
        { label: job?.job_no || "Detail" },
      ]}
      actions={[
        { href: ROUTES.admin.manufacturing, label: "Overview", variant: "secondary" },
        { href: ROUTES.admin.manufacturingBoms, label: "BOM Register", variant: "secondary" },
        { href: ROUTES.admin.manufacturingJobs, label: "Back to Jobs", variant: "secondary" },
      ]}
      stats={[
        { label: "Status", value: job?.status || "—", tone: "info" },
        { label: job?.job_type === "FINISHING" ? "Category" : "Output", value: job?.job_type === "FINISHING" ? (job?.finishing_category_display || "—") : `${job?.completed_output_qty || "0.000"} / ${job?.planned_output_qty || "0.000"}` },
        { label: "WIP", value: formatRupee(job?.wip_cost) },
        { label: "Accounting", value: job?.accounting_status || "—" },
      ]}
      statusBadge={{ label: job?.job_type === "FINISHING" ? `Finishing · ${job?.costing_status || "Job"}` : (job?.costing_status || "Job"), tone: job?.job_type === "FINISHING" ? "warning" : "info" }}
    >
      <div className="space-y-6">
        {loading ? <ERPLoadingState label="Loading production job..." /> : null}
        {!loading && error && !job ? (
          <ERPErrorState title="Unable to load the production job" description={error} onRetry={() => void loadPage()} />
        ) : null}
        {!loading && !error && !job ? (
          <ERPEmptyState title="Job not found" description="The requested production job could not be loaded." />
        ) : null}

        {job ? (
          <>
            {error ? (
              <div className="rounded-xl border border-destructive/35 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {error}
              </div>
            ) : null}
            {notice ? (
              <div className="rounded-xl border border-emerald-600/35 bg-emerald-600/10 px-4 py-3 text-sm text-foreground">
                {notice}
              </div>
            ) : null}

            {job.job_type === "FINISHING" ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-50/60 dark:bg-amber-900/15 px-5 py-4 text-sm">
                <div className="flex flex-wrap items-center gap-3 mb-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-3 py-1 text-xs font-semibold uppercase tracking-widest text-amber-800 dark:text-amber-300">
                    Finishing Job
                  </span>
                  {job.finishing_category_display ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 px-3 py-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                      {job.finishing_category_display}
                    </span>
                  ) : null}
                </div>
                <p className="text-amber-900/80 dark:text-amber-200/80 leading-relaxed">
                  This is a <strong>post-production finishing job</strong> on a finished good — not a new manufacturing run.
                  Materials issued here (polish, sandpaper, fabric, fittings) are absorbed as <strong>WIP cost → Finished Goods</strong>.
                  Staff labor is logged as wage expense and absorbed through the same WIP bridge.
                  The finished good&apos;s inventory is not increased; the cost is capitalized to its existing valuation.
                </p>
                <div className="mt-3 grid grid-cols-1 gap-1.5 text-xs text-amber-800/70 dark:text-amber-300/70 sm:grid-cols-3">
                  <div className="rounded-lg bg-amber-500/10 px-3 py-2">
                    <div className="font-semibold mb-0.5">Material issue</div>
                    <div>Dr WIP Inventory → Cr Inventory Asset</div>
                  </div>
                  <div className="rounded-lg bg-amber-500/10 px-3 py-2">
                    <div className="font-semibold mb-0.5">Staff labor</div>
                    <div>Dr WIP Inventory → Cr Salary Expense</div>
                  </div>
                  <div className="rounded-lg bg-amber-500/10 px-3 py-2">
                    <div className="font-semibold mb-0.5">Job completion</div>
                    <div>Dr Finished Goods → Cr WIP Inventory</div>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="grid gap-6 xl:grid-cols-[0.95fr_1.05fr]">
              <ERPSectionShell
                title="Job Summary"
                description={
                  job.job_type === "FINISHING"
                    ? "Finishing job details — item being finished, work location, and timeline. No BOM is required for finishing work; materials and staff are logged directly against this job."
                    : "The production job tracks WIP and operational progress while stock ledger and accounting bridge entries remain the posted system of record."
                }
                actions={<ERPStatusBadge status={job.status} />}
              >
                <ERPDetailGrid
                  columns={2}
                  items={[
                    { label: job.job_type === "FINISHING" ? "Item being finished" : "Finished good", value: job.finished_good_product_name || job.finished_good_sku || "—" },
                    { label: "BOM", value: job.bom_no || (job.job_type === "FINISHING" ? "Not applicable" : "Manual") },
                    { label: "Location", value: job.stock_location_name || job.stock_location_code || "—" },
                    { label: "Created by", value: job.created_by_username || "—" },
                    { label: "Released at", value: formatDateTime(job.released_at) },
                    { label: "Started at", value: formatDateTime(job.started_at) },
                    { label: "Completed at", value: formatDateTime(job.completed_at) },
                    { label: "Posting notes", value: job.posting_notes || "—" },
                  ]}
                />
                <div className="rounded-xl border border-border bg-card p-4 text-sm text-foreground">
                  <div className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Job notes
                  </div>
                  <div className="mt-2 whitespace-pre-wrap">{job.notes || "No job notes recorded."}</div>
                </div>
              </ERPSectionShell>

              <ERPSectionShell
                title="Cost and WIP"
                description="Issued raw cost, received finished-good cost, and scrap cost stay visible here so operators can close jobs only when WIP is settled."
              >
                <ERPDetailGrid
                  columns={2}
                  items={[
                    { label: "Issued cost", value: formatRupee(job.total_issued_cost) },
                    { label: "Received cost", value: formatRupee(job.total_received_cost) },
                    { label: "Scrap cost", value: formatRupee(job.total_scrap_cost) },
                    { label: "Current WIP", value: formatRupee(job.wip_cost) },
                    { label: "Costing status", value: job.costing_status },
                    { label: "Accounting status", value: job.accounting_status },
                  ]}
                />
              </ERPSectionShell>
            </div>

            <ERPSectionShell
              title="Job Actions"
              description="Release, issue, receive, complete, or cancel the job through explicit production actions only."
            >
              <div className="flex flex-wrap gap-3">
                {job.status === "DRAFT" ? (
                  <button
                    type="button"
                    onClick={() => void handleRelease()}
                    disabled={saving}
                    className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-60"
                  >
                    Release Job
                  </button>
                ) : null}
                {job.status === "RELEASED" || job.status === "IN_PROGRESS" ? (
                  <button
                    type="button"
                    onClick={() => void handleComplete()}
                    disabled={saving}
                    className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-60"
                  >
                    Complete Job
                  </button>
                ) : null}
              </div>

              {job.status === "DRAFT" || job.status === "RELEASED" ? (
                <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto]">
                  <input
                    value={cancelReason}
                    onChange={(event) => setCancelReason(event.target.value)}
                    placeholder="Cancellation reason"
                    className="rounded-xl border border-border bg-background px-3 py-2"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCancel()}
                    disabled={saving || !cancelReason.trim()}
                    className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-60"
                  >
                    Cancel Job
                  </button>
                </div>
              ) : null}
            </ERPSectionShell>

            <div className="grid gap-6 xl:grid-cols-2">
              <ERPSectionShell
                title={job.job_type === "FINISHING" ? "Finishing Material Issue" : "Material Movement"}
                description={
                  job.job_type === "FINISHING"
                    ? "Issue consumables used for this finishing work — polish, lacquer, sandpaper, fabric, fittings, etc. Each issued item reduces inventory stock and adds to WIP cost for this job."
                    : "Post the seeded BOM lines as a batch, or post an explicit issue/return correction line when the production floor needs an adjustment."
                }
              >
                <div className="grid gap-4 md:grid-cols-2">
                  <label htmlFor="f-movement-date-setmaterialform-current-cu" className="grid gap-2 text-sm">
                    <span>Movement Date</span>
                    <input
                      type="date"
                      value={materialForm.movement_date}
                      onChange={(event) =>
                        setMaterialForm((current) => ({ ...current, movement_date: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Batch Kind</span>
                    <select
                      value={materialForm.entry_kind}
                      onChange={(event) =>
                        setMaterialForm((current) => ({ ...current, entry_kind: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    >
                      <option value="ISSUE">Issue (Deduct Stock)</option>
                      <option value="RETURN">Return Leftover (+ Stock)</option>
                    </select>
                  </label>
                  <div className="md:col-span-2">
                    <EntityLookupCombobox
                      label="Raw Material / Accessory"
                      value={materialForm.inventory_item || null}
                      onChange={(value, option) => {
                        const meta = option?.metadata as { standard_unit_cost?: string; purchase_unit_cost?: string } | undefined;
                        const autoCost = meta?.standard_unit_cost || meta?.purchase_unit_cost || "";
                        setMaterialForm((current) => ({
                          ...current,
                          inventory_item: value || "",
                          inventory_item_option: option ?? null,
                          unit_cost_snapshot: autoCost ? String(autoCost) : current.unit_cost_snapshot,
                        }));
                      }}
                      search={searchMaterialOptions}
                      placeholder="Search polish, nails, fevicol, side patti, ply..."
                    />
                  </div>
                  <label className="grid gap-2 text-sm">
                    <span>Unit (Wood / Raw / Acc)</span>
                    <select
                      value={materialForm.unit_of_measure}
                      onChange={(e) => setMaterialForm((c) => ({ ...c, unit_of_measure: e.target.value }))}
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    >
                      {["CFT", "SQFT", "RFT", "SHEET", "PCS", "PAIR", "SET", "LTR", "ML", "KG", "GM", "FT", "MTR", "BUNDLE", "BOX", "PKT"].map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Work Part (opt.)</span>
                    <input
                      placeholder="e.g. Headboard, Side Patti, Lakri"
                      value={materialForm.work_part}
                      onChange={(e) => setMaterialForm((c) => ({ ...c, work_part: e.target.value }))}
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Issued To Staff (opt.)</span>
                    <select
                      value={materialForm.issued_to_employee}
                      onChange={(e) => setMaterialForm((c) => ({ ...c, issued_to_employee: e.target.value }))}
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    >
                      <option value="">-- Store / Unassigned --</option>
                      {employees.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.name} {emp.designation ? `(${emp.designation})` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Quantity (0.001 precision)</span>
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      placeholder="e.g. 0.250 KG / 1.500 LTR"
                      value={materialForm.quantity}
                      onChange={(event) =>
                        setMaterialForm((current) => ({ ...current, quantity: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Unit Cost Snapshot</span>
                    <input
                      value={materialForm.unit_cost_snapshot}
                      onChange={(event) =>
                        setMaterialForm((current) => ({ ...current, unit_cost_snapshot: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm md:col-span-2">
                    <span>Notes</span>
                    <input
                      value={materialForm.notes}
                      onChange={(event) =>
                        setMaterialForm((current) => ({ ...current, notes: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => void handlePostDraftMaterials()}
                    disabled={saving}
                    className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-60"
                  >
                    Post Pending Draft Materials
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePostMaterialBatch()}
                    disabled={saving}
                    className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-60"
                  >
                    Post Material Batch
                  </button>
                </div>
              </ERPSectionShell>

              <ERPSectionShell
                title={job.job_type === "FINISHING" ? "Output and Scrap" : "Output and Scrap"}
                description={
                  job.job_type === "FINISHING"
                    ? "For finishing jobs, output receipt closes WIP to Finished Goods at the absorbed finishing cost. Scrap records wasted consumables. The item count stays at 1 unit (the piece being finished) unless multiple units were processed together."
                    : "Receive finished goods and record scrap explicitly. The job can only complete after WIP clears."
                }
              >
                <div className="grid gap-4 md:grid-cols-2">
                  <label className="grid gap-2 text-sm">
                    <span>Output Date</span>
                    <input
                      type="date"
                      value={outputForm.output_date}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, output_date: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Receipt Quantity</span>
                    <input
                      value={outputForm.receipt_quantity}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, receipt_quantity: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Receipt Unit Cost</span>
                    <input
                      value={outputForm.receipt_unit_cost}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, receipt_unit_cost: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <EntityLookupCombobox
                    label="Scrap Inventory Item (optional)"
                    value={outputForm.scrap_inventory_item || null}
                    onChange={(value, option) =>
                      setOutputForm((current) => ({
                        ...current,
                        scrap_inventory_item: value || "",
                        scrap_inventory_item_option: option ?? null,
                      }))
                    }
                    search={searchMaterialOptions}
                    placeholder="Search item for scrap..."
                  />
                  <label className="grid gap-2 text-sm">
                    <span>Scrap Quantity</span>
                    <input
                      value={outputForm.scrap_quantity}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, scrap_quantity: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Scrap Unit Cost</span>
                    <input
                      value={outputForm.scrap_unit_cost}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, scrap_unit_cost: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm">
                    <span>Scrap Reason</span>
                    <input
                      value={outputForm.scrap_reason}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, scrap_reason: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-2 text-sm md:col-span-2">
                    <span>Batch Notes</span>
                    <input
                      value={outputForm.notes}
                      onChange={(event) =>
                        setOutputForm((current) => ({ ...current, notes: event.target.value }))
                      }
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                </div>
                <div className="mt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={() => void handlePostOutputBatch()}
                    disabled={saving}
                    className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-60"
                  >
                    Post Output Batch
                  </button>
                </div>
              </ERPSectionShell>
            </div>

            <div className="grid gap-6 xl:grid-cols-3">
              <ERPSectionShell
                title={job.job_type === "FINISHING" ? "Consumables Issued" : "Material Lines"}
                description={
                  job.job_type === "FINISHING"
                    ? "Finishing consumables (polish, sandpaper, fabric, fittings) issued against this job. Each line posts Dr WIP / Cr Inventory."
                    : "Issue and return-correction lines keep raw-material consumption explicit."
                }
              >
                <div className="space-y-3">
                  {job.material_issue_lines.length === 0 ? (
                    <ERPEmptyState title="No material lines" description="Release the job or post a material batch to create material movement lines." />
                  ) : (
                    job.material_issue_lines.map((line) => (
                      <div key={line.id} className="rounded-xl border border-border bg-background/70 p-3 text-sm">
                        <div className="font-medium text-foreground">
                          {line.entry_kind} · {line.inventory_item_product_name || line.inventory_item_sku || `Item ${line.inventory_item}`}
                        </div>
                        <div className="text-muted-foreground">
                          Qty {line.quantity} · Cost {formatRupee(line.line_total_cost)} · {line.is_posted ? "Posted" : "Draft"}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </ERPSectionShell>

              <ERPSectionShell
                title="Receipt Lines"
                description="Finished-goods receipt lines increase stock only when posted through the job output action."
              >
                <div className="space-y-3">
                  {job.receipt_lines.length === 0 ? (
                    <ERPEmptyState title="No receipt lines" description="Post an output batch to receive finished goods." />
                  ) : (
                    job.receipt_lines.map((line) => (
                      <div key={line.id} className="rounded-xl border border-border bg-background/70 p-3 text-sm">
                        <div className="font-medium text-foreground">
                          {line.inventory_item_product_name || line.inventory_item_sku || `Item ${line.inventory_item}`}
                        </div>
                        <div className="text-muted-foreground">
                          Qty {line.quantity} · Cost {formatRupee(line.line_total_cost)} · {line.is_posted ? "Posted" : "Draft"}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </ERPSectionShell>

              <ERPSectionShell
                title="Scrap Lines"
                description="Scrap stays explicit at the production job and reduces WIP through controlled posting."
              >
                <div className="space-y-3">
                  {job.scrap_lines.length === 0 ? (
                    <ERPEmptyState title="No scrap lines" description="Record wastage only when it belongs to this job." />
                  ) : (
                    job.scrap_lines.map((line) => (
                      <div key={line.id} className="rounded-xl border border-border bg-background/70 p-3 text-sm">
                        <div className="font-medium text-foreground">{line.reason}</div>
                        <div className="text-muted-foreground">
                          Qty {line.quantity} · Cost {formatRupee(line.line_total_cost)} · {line.is_posted ? "Posted" : "Draft"}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </ERPSectionShell>
            </div>
            
            <div className="grid gap-6 mt-6">
              <ERPSectionShell
                title={job.job_type === "FINISHING" ? "Staff Expense — Finishing Work" : "Labor & Staff"}
                description={
                  job.job_type === "FINISHING"
                    ? `Staff wages for ${job.finishing_category_display || "finishing"} work assigned to this job. Each wage entry is posted as Dr WIP Inventory / Cr Salary Expense and absorbed into the finished good's cost on completion.`
                    : "Manufacturing labor costs assigned to this job that will capitalize to finished goods."
                }
              >
                <div className="space-y-4">
                  {job.status === "IN_PROGRESS" || job.status === "RELEASED" ? (
                    <div className="rounded-xl border border-border bg-background p-4 space-y-4">
                      <div className="font-medium text-foreground">
                        {laborForm.id ? "Update Pending Labor" : "Log Labor Activity"}
                        {laborForm.id && (
                          <button
                            type="button"
                            onClick={() =>
                              setLaborForm({
                                id: undefined,
                                employee: "",
                                activity_name: "",
                                hours_worked: "",
                                piece_count: "1",
                                rate_per_unit: "",
                                wage_amount: "",
                                work_started_date: new Date().toISOString().slice(0, 10),
                                work_completed_date: "",
                              })
                            }
                            className="ml-3 text-xs text-muted-foreground hover:text-foreground underline"
                          >
                            Cancel Edit
                          </button>
                        )}
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-muted-foreground">Staff / Mistri / Polisher</label>
                          <select id="f-movement-date-setmaterialform-current-cu"
                            value={laborForm.employee}
                            onChange={(e) => setLaborForm((prev) => ({ ...prev, employee: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          >
                            <option value="">Select staff</option>
                            {employees.map((emp) => (
                              <option key={emp.id} value={emp.id}>
                                {emp.name} {emp.designation ? `(${emp.designation})` : emp.employee_code ? `(${emp.employee_code})` : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="f-activity" className="text-xs font-medium text-muted-foreground">Activity</label>
                          <input id="f-activity"
                            type="text"
                            placeholder={job.job_type === "FINISHING" ? `e.g. ${job.finishing_category_display || "Finishing work"}` : "e.g. Bed Carpentry / Polish"}
                            value={laborForm.activity_name}
                            onChange={(e) => setLaborForm((prev) => ({ ...prev, activity_name: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="f-pieces" className="text-xs font-medium text-muted-foreground">Pieces</label>
                          <input id="f-pieces"
                            type="number"
                            min="1"
                            step="1"
                            placeholder="Piece count"
                            value={laborForm.piece_count}
                            onChange={(e) => {
                              const pcs = e.target.value;
                              setLaborForm((prev) => ({
                                ...prev,
                                piece_count: pcs,
                                wage_amount:
                                  prev.rate_per_unit && Number(pcs || 0) > 0
                                    ? (Number(pcs) * Number(prev.rate_per_unit)).toFixed(2)
                                    : prev.wage_amount,
                              }));
                            }}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-muted-foreground">Rate / Piece (₹)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="Auto-calc wage"
                            value={laborForm.rate_per_unit}
                            onChange={(e) => {
                              const r = e.target.value;
                              setLaborForm((prev) => ({
                                ...prev,
                                rate_per_unit: r,
                                wage_amount:
                                  r && Number(prev.piece_count || 0) > 0
                                    ? (Number(prev.piece_count) * Number(r)).toFixed(2)
                                    : prev.wage_amount,
                              }));
                            }}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="f-hours" className="text-xs font-medium text-muted-foreground">Hours (optional)</label>
                          <input id="f-hours"
                            type="number"
                            min="0"
                            step="0.5"
                            placeholder="Hours worked"
                            value={laborForm.hours_worked}
                            onChange={(e) => setLaborForm((prev) => ({ ...prev, hours_worked: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-muted-foreground">Work Started</label>
                          <input
                            type="date"
                            value={laborForm.work_started_date}
                            onChange={(e) => setLaborForm((prev) => ({ ...prev, work_started_date: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-muted-foreground">Work Completed</label>
                          <input
                            type="date"
                            value={laborForm.work_completed_date}
                            onChange={(e) => setLaborForm((prev) => ({ ...prev, work_completed_date: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="f-wage-amount" className="text-xs font-medium text-muted-foreground">Total Wage (₹)</label>
                          <input id="f-wage-amount"
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="₹"
                            value={laborForm.wage_amount}
                            onChange={(e) => setLaborForm((prev) => ({ ...prev, wage_amount: e.target.value }))}
                            className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handlePostLabor()}
                          disabled={saving || !laborForm.employee.trim() || !laborForm.wage_amount.trim()}
                          className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-60"
                        >
                          {laborForm.id ? "Update Line" : "Absorb Labor"}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {job.labor_lines.length === 0 ? (
                    <ERPEmptyState title="No labor lines" description="Record labor against this job." />
                  ) : (
                    job.labor_lines.map((line) => (
                      <div 
                        key={line.id} 
                        className={`rounded-xl border border-border p-3 text-sm ${!line.is_posted ? 'bg-amber-50/50 dark:bg-amber-900/10 cursor-pointer hover:border-primary/50 transition-colors' : 'bg-background/70'}`}
                        onClick={() => {
                          if (!line.is_posted) {
                            setLaborForm({
                              id: line.id,
                              employee: line.employee ? String(line.employee) : "",
                              activity_name: line.activity_name,
                              hours_worked: line.hours_worked || "",
                              piece_count: line.piece_count || "1",
                              rate_per_unit: "",
                              wage_amount: line.wage_amount || "",
                              work_started_date: line.work_started_date || new Date().toISOString().slice(0, 10),
                              work_completed_date: line.work_completed_date || "",
                            });
                          }
                        }}
                      >
                        <div className="font-medium text-foreground flex flex-wrap justify-between items-center gap-2">
                          <span>{line.employee_name || line.employee_code || (line.employee ? `Staff ${line.employee}` : "Unassigned Staff")} · {line.activity_name}{line.work_part ? ` (${line.work_part})` : ""}</span>
                          <div className="flex items-center gap-1.5">
                            {line.is_paid ? (
                              <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">
                                Paid ({line.payment_mode || "DIRECT"})
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    setPayModal({
                                      line,
                                      finance_account_id: financeAccounts[0]?.id ? String(financeAccounts[0].id) : "",
                                      payment_date: new Date().toISOString().slice(0, 10),
                                      reference_no: "",
                                      advance_adjust_amount: "0.00",
                                      work_completed_date: new Date().toISOString().slice(0, 10),
                                    });
                                  }}
                                  className="rounded-lg bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-emerald-700"
                                >
                                  Pay (Cash/UPI)
                                </button>
                                {!line.is_posted && <span className="text-[10px] bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full dark:bg-amber-900/30 dark:text-amber-300 font-semibold uppercase tracking-wider">Pending</span>}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="text-muted-foreground mt-1">
                          {line.hours_worked || 0}h · {line.piece_count || 0}pcs · Wage {formatRupee(line.wage_amount || "0")}
                          {line.days_taken != null ? ` · ${line.days_taken}d` : ""}
                          {line.is_paid && Number(line.advance_adjusted_amount || 0) > 0
                            ? ` · Adv Adj ${formatRupee(line.advance_adjusted_amount || "0")} · Net ${formatRupee(line.net_paid_amount || "0")}`
                            : ""}
                          {line.is_posted ? " · Posted" : " · Click to update & post"}
                        </div>
                      </div>
                    ))
                  )}
                  {job.labor_lines.some((l) => !l.is_posted) && (
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => void handlePostLabor()}
                        disabled={saving}
                        className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-60"
                      >
                        Post Pending Labor
                      </button>
                    </div>
                  )}
                </div>
              </ERPSectionShell>
            </div>

            {job.status !== "COMPLETED" && job.status !== "CANCELLED" && (
              <ERPSectionShell
                title="Vendor Outsource & Overhead Costing"
                description="Switch between In-House and Vendor Outsource, record direct vendor bill + transport + optional Purchase Bill link, and update overhead cost."
              >
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                  <label className="grid gap-2 text-sm">
                    <span>Execution Mode</span>
                    <select
                      value={costingForm.execution_mode}
                      onChange={(e) =>
                        setCostingForm((c) => ({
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
                    <span>Overhead Cost (₹)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={costingForm.overhead_cost}
                      onChange={(e) => setCostingForm((c) => ({ ...c, overhead_cost: e.target.value }))}
                      className="rounded-xl border border-border bg-background px-3 py-2"
                    />
                  </label>
                  {costingForm.execution_mode === "VENDOR_OUTSOURCE" && (
                    <>
                      <EntityLookupCombobox
                        label="Outsource Vendor"
                        value={costingForm.vendor || null}
                        onChange={(value, option) =>
                          setCostingForm((c) => ({ ...c, vendor: value || "", vendor_option: option ?? null }))
                        }
                        search={searchVendorOptions}
                        placeholder="Search vendor..."
                      />
                      <label className="grid gap-2 text-sm">
                        <span>Vendor Challan No</span>
                        <input
                          value={costingForm.vendor_challan_no}
                          onChange={(e) => setCostingForm((c) => ({ ...c, vendor_challan_no: e.target.value }))}
                          className="rounded-xl border border-border bg-background px-3 py-2"
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span>Vendor Bill Amount (₹)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={costingForm.vendor_bill_amount}
                          onChange={(e) => setCostingForm((c) => ({ ...c, vendor_bill_amount: e.target.value }))}
                          className="rounded-xl border border-border bg-background px-3 py-2"
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span>Transport Cost (₹)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={costingForm.vendor_transport_cost}
                          onChange={(e) => setCostingForm((c) => ({ ...c, vendor_transport_cost: e.target.value }))}
                          className="rounded-xl border border-border bg-background px-3 py-2"
                        />
                      </label>
                      <label className="grid gap-2 text-sm">
                        <span>Purchase Bill ID (optional)</span>
                        <input
                          type="number"
                          min="1"
                          value={costingForm.vendor_purchase_bill}
                          onChange={(e) => setCostingForm((c) => ({ ...c, vendor_purchase_bill: e.target.value }))}
                          placeholder="Vendor Ledger link"
                          className="rounded-xl border border-border bg-background px-3 py-2"
                        />
                      </label>
                    </>
                  )}
                </div>
                <div className="mt-4">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveCosting()}
                    className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60"
                  >
                    Save Outsource &amp; Overhead Costing
                  </button>
                </div>
              </ERPSectionShell>
            )}

            {costSheet && (
              <ERPSectionShell
                title="Planned vs Actual Cost Sheet & BOM Revision"
                description="Full per-bed manufacturing cost (Wood/Lakri + Headboard/Footboard + Raw Materials + Labor + Overhead + Vendor Outsource) with printable PDFs & Rev+1 BOM versioning."
              >
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`rounded-full px-3 py-1 text-xs font-bold ${costSheet.stock_neutral_finishing ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200" : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"}`}>
                      {costSheet.stock_neutral_finishing
                        ? "Stock-Neutral Finishing (No +1 Duplicate Stock)"
                        : "Manufacturing Mode (+Output Qty on Receipt)"}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void openProductionDocumentPdf(job.id, "CHALLAN").catch((e) => setErrorState(toErrorMessage(e)))}
                        className="rounded-xl border border-border bg-background px-3 py-1.5 text-xs font-bold hover:bg-muted"
                      >
                        Gate Challan PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => void openProductionDocumentPdf(job.id, "COST_SHEET").catch((e) => setErrorState(toErrorMessage(e)))}
                        className="rounded-xl border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary hover:bg-primary/20"
                      >
                        Cost Sheet PDF
                      </button>
                    </div>
                  </div>
                  {costSheet.labor_summary && costSheet.labor_summary.by_worker.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200/70 bg-indigo-50/40 px-3 py-2 text-xs dark:border-indigo-900 dark:bg-indigo-950/20">
                      <span className="font-bold text-indigo-700 dark:text-indigo-300">Worker Payables:</span>
                      {costSheet.labor_summary.by_worker.map((w) => (
                        <span key={w.key} className="rounded-full bg-background border border-indigo-200 px-2.5 py-0.5 font-semibold">
                          {w.name}: {formatRupee(w.total_wage)}
                          {Number(w.paid_wage) > 0 ? ` · Paid ${formatRupee(w.paid_wage)}` : ""}
                          {Number(w.advance_outstanding) > 0 ? ` · Adv Due ${formatRupee(w.advance_outstanding)}` : ""}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-border bg-background p-3">
                      <div className="text-[11px] font-semibold uppercase text-muted-foreground">Execution Mode</div>
                      <div className="mt-1 text-sm font-bold">{costSheet.execution_mode === "VENDOR_OUTSOURCE" ? "Vendor Outsource" : "In-House"}</div>
                      {costSheet.vendor_name && <div className="text-xs text-muted-foreground">{costSheet.vendor_name} {costSheet.vendor_challan_no ? `· ${costSheet.vendor_challan_no}` : ""}</div>}
                    </div>
                    <div className="rounded-xl border border-border bg-background p-3">
                      <div className="text-[11px] font-semibold uppercase text-muted-foreground">Total Job Cost</div>
                      <div className="mt-1 text-lg font-bold tabular-nums">{formatRupee(costSheet.totals.total_production_cost)}</div>
                      <div className="text-[11px] text-muted-foreground">Raw {formatRupee(costSheet.totals.raw_material_cost)} · Lab {formatRupee(costSheet.totals.labor_cost)}</div>
                    </div>
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 dark:border-emerald-900 dark:bg-emerald-950/20">
                      <div className="text-[11px] font-semibold uppercase text-emerald-700 dark:text-emerald-300">Cost / Finished Unit</div>
                      <div className="mt-1 text-lg font-bold tabular-nums text-emerald-800 dark:text-emerald-200">{formatRupee(costSheet.totals.cost_per_finished_unit)}</div>
                      <div className="text-[11px] text-muted-foreground">Basis qty: {costSheet.output_basis_qty}</div>
                    </div>
                    <div className="rounded-xl border border-border bg-background p-3">
                      <div className="text-[11px] font-semibold uppercase text-muted-foreground">Outsource / Bill / Days</div>
                      <div className="mt-1 text-sm font-bold tabular-nums">
                        {Number(costSheet.totals.vendor_bill_amount) > 0 ? formatRupee(costSheet.totals.vendor_bill_amount) : "—"}
                        {costSheet.completion_days != null ? ` · ${costSheet.completion_days}d` : ""}
                      </div>
                      {costSheet.vendor_purchase_bill_no && <div className="text-[11px] text-muted-foreground">Bill: {costSheet.vendor_purchase_bill_no}</div>}
                    </div>
                  </div>

                  {costSheet.materials.length > 0 && (
                    <div className="overflow-x-auto rounded-xl border border-border">
                      <table className="min-w-full text-xs">
                        <thead className="bg-muted/60 text-left text-[11px] font-semibold uppercase text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2">Material</th>
                            <th className="px-3 py-2 text-right">Planned</th>
                            <th className="px-3 py-2 text-right">Issued</th>
                            <th className="px-3 py-2 text-right">Returned</th>
                            <th className="px-3 py-2 text-right">Net Used</th>
                            <th className="px-3 py-2 text-right">Variance</th>
                            <th className="px-3 py-2 text-right">Actual / Unit</th>
                            <th className="px-3 py-2 text-right">Godown Stock</th>
                            <th className="px-3 py-2 text-right">Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {costSheet.materials.map((m) => (
                            <tr key={m.inventory_item_id}>
                              <td className="px-3 py-2 font-medium">{m.name} <span className="text-muted-foreground">({m.unit_of_measure})</span></td>
                              <td className="px-3 py-2 text-right tabular-nums">{m.planned_qty}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{m.issued_qty}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{m.returned_qty}</td>
                              <td className="px-3 py-2 text-right font-semibold tabular-nums">{m.net_used_qty}</td>
                              <td className={`px-3 py-2 text-right font-bold tabular-nums ${m.status === "EXCESS" ? "text-rose-700" : m.status === "SAVED" ? "text-emerald-700" : "text-muted-foreground"}`}>
                                {m.variance_qty}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">{m.actual_per_unit}</td>
                              <td className="px-3 py-2 text-right font-semibold text-sky-700 tabular-nums">{m.live_stock_remaining ?? "—"}</td>
                              <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatRupee(m.actual_cost)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      Purana Active BOM kabhi change nahi hota. Actual usage se nayi Revision (Rev+1) banegi taaki costing aur audit 100% accurate rahe.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={saving || costSheet.materials.length === 0}
                        onClick={async () => {
                          if (!job) return;
                          try {
                            setSaving(true);
                            setNotice(null);
                            const res = await createBomRevisionFromJob(job.id, { activate: false, set_default: false });
                            setNotice(`Draft BOM ${res.bom.bom_no} (Rev ${res.bom.revision_no}) created from actual usage.`);
                            await loadPage();
                          } catch (err) {
                            setErrorState(toErrorMessage(err));
                          } finally {
                            setSaving(false);
                          }
                        }}
                        className="rounded-xl border border-primary bg-primary/10 px-3.5 py-2 text-xs font-bold text-primary hover:bg-primary/20 disabled:opacity-60"
                      >
                        + Save Draft Rev+1
                      </button>
                      <button
                        type="button"
                        disabled={saving || costSheet.materials.length === 0}
                        onClick={async () => {
                          if (!job) return;
                          try {
                            setSaving(true);
                            setNotice(null);
                            const res = await createBomRevisionFromJob(job.id, { activate: true, set_default: true });
                            setNotice(`Activated BOM ${res.bom.bom_no} (Rev ${res.bom.revision_no}) as new Default.`);
                            await loadPage();
                          } catch (err) {
                            setErrorState(toErrorMessage(err));
                          } finally {
                            setSaving(false);
                          }
                        }}
                        className="rounded-xl bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground hover:opacity-90 disabled:opacity-60"
                      >
                        + Activate Rev+1 (Set Default)
                      </button>
                    </div>
                  </div>
                </div>
              </ERPSectionShell>
            )}
          </>
        ) : null}
      </div>
      {payModal && job && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl space-y-3">
            <h3 className="text-base font-bold text-foreground">Pay Production Worker (Cash / UPI)</h3>
            <p className="text-xs text-muted-foreground">
              <strong>{payModal.line.employee_name || "Worker"}</strong> · {payModal.line.activity_name} · Wage{" "}
              <strong>{formatRupee(payModal.line.wage_amount || "0")}</strong>
            </p>
            {(() => {
              const wb = costSheet?.labor_summary?.by_worker.find(
                (w) => w.employee_id && w.employee_id === payModal.line.employee
              );
              const advDue = Number(wb?.advance_outstanding || 0);
              const net = Math.max(0, Number(payModal.line.wage_amount || 0) - Number(payModal.advance_adjust_amount || 0));
              return (
                <div className="space-y-2.5 text-xs">
                  {advDue > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      Open Staff Advance Balance: <strong>{formatRupee(String(advDue))}</strong>
                    </div>
                  )}
                  <label className="block">
                    <span className="mb-1 block font-semibold text-muted-foreground">Payment Account (Cash / UPI / Bank)</span>
                    <select
                      className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs"
                      value={payModal.finance_account_id}
                      onChange={(e) => setPayModal((p) => (p ? { ...p, finance_account_id: e.target.value } : null))}
                    >
                      <option value="">-- Select Account --</option>
                      {financeAccounts.map((fa) => (
                        <option key={fa.id} value={fa.id}>
                          {fa.name} ({fa.kind})
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">Payment Date</span>
                      <input type="date" className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs" value={payModal.payment_date} onChange={(e) => setPayModal((p) => (p ? { ...p, payment_date: e.target.value } : null))} />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">Work Completed</span>
                      <input type="date" className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs" value={payModal.work_completed_date} onChange={(e) => setPayModal((p) => (p ? { ...p, work_completed_date: e.target.value } : null))} />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">Adjust Advance (₹)</span>
                      <input type="number" step="0.01" min="0" max={payModal.line.wage_amount} className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs" value={payModal.advance_adjust_amount} onChange={(e) => setPayModal((p) => (p ? { ...p, advance_adjust_amount: e.target.value } : null))} />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-semibold text-muted-foreground">UTR / Ref No</span>
                      <input className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs" placeholder="Optional ref" value={payModal.reference_no} onChange={(e) => setPayModal((p) => (p ? { ...p, reference_no: e.target.value } : null))} />
                    </label>
                  </div>
                  <div className="rounded-lg bg-emerald-50 px-3 py-2 font-semibold text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                    Net Cash/UPI Payable Now: {formatRupee(String(net))}
                  </div>
                </div>
              );
            })()}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayModal(null)} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted">
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  try {
                    setSaving(true);
                    const res = await payProductionLaborLine(job.id, payModal.line.id, {
                      finance_account_id: payModal.finance_account_id ? Number(payModal.finance_account_id) : null,
                      payment_date: payModal.payment_date,
                      reference_no: payModal.reference_no,
                      advance_adjust_amount: payModal.advance_adjust_amount,
                      work_completed_date: payModal.work_completed_date,
                    });
                    setJob(res.job);
                    setPayModal(null);
                    setNotice("Production worker payout saved and advance adjusted.");
                    if (jobId) {
                      getProductionJobCostSheet(jobId as string).then(setCostSheet).catch(() => setCostSheet(null));
                    }
                  } catch (err) {
                    setErrorState(toErrorMessage(err));
                  } finally {
                    setSaving(false);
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
