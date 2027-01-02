"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertCircle,
  Building2,
  CheckCircle,
  Edit2,
  ExternalLink,
  FolderCog,
  Layers,
  Package,
  Phone,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  Users,
  Wrench,
  X,
} from "lucide-react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import { ROUTES } from "@/lib/routes";
import { apiFetch } from "@/lib/api";
import {
  createServiceCatalogItem,
  exportServiceCatalogToCSV,
  getServiceCatalogOptions,
  listServiceCatalog,
  SERVICE_TYPE_LABELS,
  syncServiceCatalogWithPim,
  type ServiceCatalogItem,
  type ServiceCatalogMaterialLine,
  type ServiceCatalogOptions,
  type ServiceCatalogStaffLine,
  type ServiceFulfillmentMode,
  type ServiceType,
} from "@/services/inventory";
import { pimService, type PimCategory, type PimProduct } from "@/services/pim";
import CategoryManageWorkbench from "@/components/admin/pim/CategoryManageWorkbench";

// ─── Shared tokens ────────────────────────────────────────────────────────────
const INP =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";
const SEL = INP;
const BTN_PRIMARY =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50 transition";
const BTN_GHOST =
  "inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted/60 disabled:opacity-50 transition";
const BTN_DANGER =
  "inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 transition";

const SERVICE_TYPES: ServiceType[] = [
  "WARRANTY",
  "INSTALLATION",
  "MAINTENANCE",
  "POLISH",
  "DELIVERY",
  "REPAIR",
  "ADDON",
  "OTHER",
];

const TYPE_COLORS: Record<ServiceType, string> = {
  WARRANTY: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
  INSTALLATION: "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300",
  MAINTENANCE: "bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300",
  POLISH: "bg-pink-100 text-pink-700 dark:bg-pink-900/30 dark:text-pink-300",
  DELIVERY: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300",
  REPAIR: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300",
  ADDON: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300",
  OTHER: "bg-muted text-muted-foreground",
};

const STATUS_COLORS: Record<string, string> = {
  ACTIVE: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
  INACTIVE: "bg-muted text-muted-foreground",
};

function fmtMoney(v: string | number | undefined | null): string {
  const num = Number(v || 0);
  if (!Number.isFinite(num)) return "₹0.00";
  return `₹${num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

type FormState = {
  code: string;
  name: string;
  description: string;
  service_type: ServiceType;
  category: string;
  standard_price: string;
  tax_rate_percent: string;
  hsn_sac_code: string;
  notes: string;
  status: string;
  fulfillment_mode: ServiceFulfillmentMode;
  third_party_vendor_id: string;
  third_party_provider_name: string;
  third_party_provider_phone: string;
  third_party_provider_details: string;
  estimated_labour_cost: string;
  estimated_material_cost: string;
  estimated_other_cost: string;
  estimated_duration_hours: string;
  default_materials: ServiceCatalogMaterialLine[];
  staff_assignments: ServiceCatalogStaffLine[];
};

const BLANK_FORM: FormState = {
  code: "",
  name: "",
  description: "",
  service_type: "OTHER",
  category: "",
  standard_price: "",
  tax_rate_percent: "18",
  hsn_sac_code: "",
  notes: "",
  status: "ACTIVE",
  fulfillment_mode: "IN_HOUSE_STAFF",
  third_party_vendor_id: "",
  third_party_provider_name: "",
  third_party_provider_phone: "",
  third_party_provider_details: "",
  estimated_labour_cost: "0.00",
  estimated_material_cost: "0.00",
  estimated_other_cost: "0.00",
  estimated_duration_hours: "",
  default_materials: [],
  staff_assignments: [],
};

function itemToFormState(svc: ServiceCatalogItem): FormState {
  return {
    code: svc.code ?? "",
    name: svc.name ?? "",
    description: svc.description ?? "",
    service_type: (svc.service_type as ServiceType) ?? "OTHER",
    category: svc.category ?? "",
    standard_price: svc.standard_price ?? "",
    tax_rate_percent: svc.tax_rate_percent ?? "18",
    hsn_sac_code: svc.hsn_sac_code ?? "",
    notes: svc.notes ?? "",
    status: svc.status ?? "ACTIVE",
    fulfillment_mode: svc.fulfillment_mode ?? "IN_HOUSE_STAFF",
    third_party_vendor_id: svc.third_party_vendor_id ? String(svc.third_party_vendor_id) : "",
    third_party_provider_name: svc.third_party_provider_name ?? "",
    third_party_provider_phone: svc.third_party_provider_phone ?? "",
    third_party_provider_details: svc.third_party_provider_details ?? "",
    estimated_labour_cost: svc.estimated_labour_cost ?? "0.00",
    estimated_material_cost: svc.estimated_material_cost ?? "0.00",
    estimated_other_cost: svc.estimated_other_cost ?? "0.00",
    estimated_duration_hours: svc.estimated_duration_hours ?? "",
    default_materials: (svc.default_materials ?? []).map((m) => ({ ...m })),
    staff_assignments: (svc.staff_assignments ?? []).map((s) => ({ ...s })),
  };
}

// ─── Full Service Create / Edit Workbench Drawer ──────────────────────────────
function ServiceForm({
  init,
  options,
  onSave,
  onCancel,
  saving,
  error,
  title,
  serviceCategories,
  onOpenCategoryManager,
}: {
  init: FormState;
  options: ServiceCatalogOptions | null;
  onSave: (f: FormState) => void;
  onCancel: () => void;
  saving: boolean;
  error: string | null;
  title: string;
  serviceCategories: PimCategory[];
  onOpenCategoryManager: () => void;
}) {
  const [f, setF] = useState<FormState>(init);
  const set =
    (k: keyof FormState) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setF((s) => ({ ...s, [k]: e.target.value }));

  const computedMaterialCost = useMemo(() => {
    if (f.default_materials.length === 0) return Number(f.estimated_material_cost || 0);
    return f.default_materials.reduce(
      (sum, m) => sum + Number(m.default_quantity || 1) * Number(m.estimated_unit_cost || 0),
      0
    );
  }, [f.default_materials, f.estimated_material_cost]);

  const computedLabourCost = useMemo(() => {
    if (f.fulfillment_mode === "IN_HOUSE_STAFF" && f.staff_assignments.length > 0) {
      return f.staff_assignments.reduce((sum, s) => sum + Number(s.labour_charge || 0), 0);
    }
    return Number(f.estimated_labour_cost || 0);
  }, [f.fulfillment_mode, f.staff_assignments, f.estimated_labour_cost]);

  const otherCost = Number(f.estimated_other_cost || 0);
  const totalEstimatedCost = computedLabourCost + computedMaterialCost + otherCost;
  const sellingPrice = Number(f.standard_price || 0);
  const estimatedMargin = sellingPrice - totalEstimatedCost;

  return (
    <div className="rounded-xl border border-primary/30 bg-card p-5 space-y-5 shadow-sm">
      <div className="flex items-center justify-between border-b border-border pb-3">
        <div className="text-sm font-bold text-primary">{title}</div>
        <button type="button" onClick={onCancel} className="p-1 rounded hover:bg-muted">
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 1. Core Identity & Pricing */}
      <div className="grid gap-4 sm:grid-cols-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">
            Code * <span className="font-normal">(auto-uppercased)</span>
          </label>
          <input
            value={f.code}
            onChange={set("code")}
            onBlur={() => setF((s) => ({ ...s, code: s.code.trim().toUpperCase() }))}
            placeholder="SVC-POLISH-BED"
            maxLength={40}
            className={`${INP} font-mono`}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Service Type *</label>
          <select value={f.service_type} onChange={set("service_type")} className={SEL}>
            {SERVICE_TYPES.map((t) => (
              <option key={t} value={t}>
                {SERVICE_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Service Name *</label>
          <input
            value={f.name}
            onChange={set("name")}
            placeholder="e.g. Teak Bed Full Melamine Polishing"
            maxLength={160}
            className={INP}
          />
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-muted-foreground">Category (Services)</label>
            <button
              type="button"
              onClick={onOpenCategoryManager}
              className="text-[11px] font-medium text-primary hover:underline"
            >
              + Manage
            </button>
          </div>
          <select value={f.category} onChange={set("category")} className={SEL}>
            <option value="">
              {serviceCategories.length > 0 ? "— Select Service Category —" : "— No Service Categories yet —"}
            </option>
            {serviceCategories.map((c) => (
              <option key={c.id} value={c.name}>
                {c.icon ? `${c.icon} ` : ""}{c.name}
              </option>
            ))}
            {f.category &&
              !serviceCategories.some((c) => c.name.trim().toLowerCase() === f.category.trim().toLowerCase()) && (
                <option value={f.category}>{f.category} (Legacy / Unmatched)</option>
              )}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Standard Customer Price (₹) *</label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={f.standard_price}
            onChange={set("standard_price")}
            placeholder="0.00"
            className={INP}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">GST Rate %</label>
          <input
            type="number"
            min="0"
            max="100"
            step="0.01"
            value={f.tax_rate_percent}
            onChange={set("tax_rate_percent")}
            className={INP}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">HSN / SAC Code</label>
          <input
            value={f.hsn_sac_code}
            onChange={set("hsn_sac_code")}
            placeholder="998729"
            maxLength={20}
            className={`${INP} font-mono`}
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Status</label>
          <select value={f.status} onChange={set("status")} className={SEL}>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Est. Duration (Hours)</label>
          <input
            type="number"
            min="0"
            step="0.5"
            value={f.estimated_duration_hours}
            onChange={set("estimated_duration_hours")}
            placeholder="e.g. 3.5"
            className={INP}
          />
        </div>
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Customer Description</label>
          <input
            value={f.description}
            onChange={set("description")}
            placeholder="What is included for the customer (shown on catalog & proforma)"
            className={INP}
          />
        </div>
      </div>

      {/* 2. Raw Materials Needed */}
      <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
              <Package className="h-4 w-4 text-amber-600" /> Raw Materials &amp; Hardware Needed
            </div>
            <p className="text-[11px] text-muted-foreground">
              Attach raw materials or spare parts required for this service. Auto-fills when creating service jobs.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setF((prev) => ({
                ...prev,
                default_materials: [
                  ...prev.default_materials,
                  {
                    inventory_item_id: null,
                    material_name: "",
                    unit_of_measure: "PCS",
                    default_quantity: "1.000",
                    estimated_unit_cost: "0.00",
                    is_billable_to_customer: false,
                    customer_charge_amount: "0.00",
                    notes: "",
                  },
                ],
              }))
            }
            className={BTN_GHOST}
          >
            <Plus className="h-3.5 w-3.5" /> Attach Raw Material
          </button>
        </div>

        {f.default_materials.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-background/50 p-3 text-xs text-muted-foreground">
            No raw materials attached yet. Click &ldquo;Attach Raw Material&rdquo; to select from Inventory or add custom materials.
          </div>
        ) : (
          <div className="space-y-2">
            {f.default_materials.map((mat, idx) => (
              <div
                key={idx}
                className="grid gap-2 rounded-lg border border-border bg-card p-2.5 sm:grid-cols-12 items-center"
              >
                <div className="sm:col-span-4">
                  <select
                    className={SEL}
                    value={mat.inventory_item_id ? String(mat.inventory_item_id) : ""}
                    onChange={(e) => {
                      const iid = e.target.value ? Number(e.target.value) : null;
                      const inv = options?.raw_materials.find((x) => x.id === iid);
                      setF((prev) => ({
                        ...prev,
                        default_materials: prev.default_materials.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                inventory_item_id: iid,
                                material_name: inv ? inv.name : row.material_name,
                                unit_of_measure: inv ? inv.unit_of_measure : row.unit_of_measure,
                                estimated_unit_cost: inv ? inv.unit_cost : row.estimated_unit_cost,
                              }
                            : row
                        ),
                      }));
                    }}
                  >
                    <option value="">Custom Material (Non-Stock)</option>
                    {(options?.raw_materials || []).map((rm) => (
                      <option key={rm.id} value={rm.id}>
                        [{rm.stock_item_type}] {rm.name} (Stock: {rm.current_stock} {rm.unit_of_measure} · ₹{rm.unit_cost})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-3">
                  <input
                    className={INP}
                    placeholder="Material name"
                    value={mat.material_name}
                    onChange={(e) =>
                      setF((prev) => ({
                        ...prev,
                        default_materials: prev.default_materials.map((r, i) =>
                          i === idx ? { ...r, material_name: e.target.value } : r
                        ),
                      }))
                    }
                  />
                </div>
                <div className="sm:col-span-1">
                  <input
                    type="number"
                    min="0.001"
                    step="0.01"
                    className={INP}
                    placeholder="Qty"
                    value={mat.default_quantity}
                    onChange={(e) =>
                      setF((prev) => ({
                        ...prev,
                        default_materials: prev.default_materials.map((r, i) =>
                          i === idx ? { ...r, default_quantity: e.target.value } : r
                        ),
                      }))
                    }
                  />
                </div>
                <div className="sm:col-span-1">
                  <input
                    className={INP}
                    placeholder="UOM"
                    value={mat.unit_of_measure}
                    onChange={(e) =>
                      setF((prev) => ({
                        ...prev,
                        default_materials: prev.default_materials.map((r, i) =>
                          i === idx ? { ...r, unit_of_measure: e.target.value } : r
                        ),
                      }))
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={INP}
                    placeholder="Est Unit Cost ₹"
                    value={mat.estimated_unit_cost}
                    onChange={(e) =>
                      setF((prev) => ({
                        ...prev,
                        default_materials: prev.default_materials.map((r, i) =>
                          i === idx ? { ...r, estimated_unit_cost: e.target.value } : r
                        ),
                      }))
                    }
                  />
                </div>
                <div className="sm:col-span-1 text-right">
                  <button
                    type="button"
                    onClick={() =>
                      setF((prev) => ({
                        ...prev,
                        default_materials: prev.default_materials.filter((_, i) => i !== idx),
                      }))
                    }
                    className="p-1.5 text-destructive hover:bg-destructive/10 rounded"
                    title="Remove material"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <div className="sm:col-span-12 flex flex-wrap items-center gap-3 border-t border-border/50 pt-2 text-xs">
                  <span className="font-medium text-muted-foreground">
                    Line Est Cost: {fmtMoney(Number(mat.default_quantity || 1) * Number(mat.estimated_unit_cost || 0))}
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={Boolean(mat.is_billable_to_customer)}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setF((prev) => ({
                          ...prev,
                          default_materials: prev.default_materials.map((r, i) =>
                            i === idx
                              ? {
                                  ...r,
                                  is_billable_to_customer: checked,
                                  customer_charge_amount: checked
                                    ? r.customer_charge_amount && Number(r.customer_charge_amount) > 0
                                      ? r.customer_charge_amount
                                      : (Number(r.default_quantity || 1) * Number(r.estimated_unit_cost || 0)).toFixed(2)
                                    : "0.00",
                                }
                              : r
                          ),
                        }));
                      }}
                    />
                    <span>Bill separately to customer?</span>
                  </label>
                  {mat.is_billable_to_customer ? (
                    <label className="flex items-center gap-1.5 text-muted-foreground">
                      <span>Customer Charge (₹):</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        className="w-24 rounded border border-border bg-background px-2 py-1 text-xs"
                        value={mat.customer_charge_amount || "0.00"}
                        onChange={(e) =>
                          setF((prev) => ({
                            ...prev,
                            default_materials: prev.default_materials.map((r, i) =>
                              i === idx ? { ...r, customer_charge_amount: e.target.value } : r
                            ),
                          }))
                        }
                      />
                    </label>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Workforce / Staff Assignment OR 3rd-Party Service Provider */}
      <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
              <Users className="h-4 w-4 text-primary" /> Workforce / Staff or 3rd-Party Service Fulfillment
            </div>
            <p className="text-[11px] text-muted-foreground">
              Attach worker/labour staff (Monthly Labour, Hourly, Daily, Project, Freelance) with charges, OR switch to 3rd-Party Service (no staff attachment needed — provider name &amp; phone only).
            </p>
          </div>
          <div className="flex gap-1.5 rounded-lg border border-border bg-background p-1 text-xs">
            <button
              type="button"
              onClick={() => setF((p) => ({ ...p, fulfillment_mode: "IN_HOUSE_STAFF" }))}
              className={`rounded-md px-3 py-1 font-semibold transition ${
                f.fulfillment_mode === "IN_HOUSE_STAFF"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Worker / Labour Staff
            </button>
            <button
              type="button"
              onClick={() => setF((p) => ({ ...p, fulfillment_mode: "THIRD_PARTY" }))}
              className={`rounded-md px-3 py-1 font-semibold transition ${
                f.fulfillment_mode === "THIRD_PARTY"
                  ? "bg-amber-600 text-white"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              3rd-Party Service (No Staff Needed)
            </button>
          </div>
        </div>

        {f.fulfillment_mode === "THIRD_PARTY" ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50/50 dark:border-amber-900 dark:bg-amber-950/20 p-3.5 space-y-3">
            <div className="text-xs font-medium text-amber-800 dark:text-amber-300">
              3rd-Party Outsourced Service: No internal staff attachment needed. Enter 3rd-party provider details &amp; charge.
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Link Existing Vendor (Optional)
                </label>
                <select
                  className={SEL}
                  value={f.third_party_vendor_id}
                  onChange={(e) => {
                    const vid = e.target.value;
                    const v = options?.vendors.find((x) => String(x.id) === vid);
                    setF((p) => ({
                      ...p,
                      third_party_vendor_id: vid,
                      third_party_provider_name: v ? v.name : p.third_party_provider_name,
                      third_party_provider_phone: v ? v.phone : p.third_party_provider_phone,
                      third_party_provider_details: v && !p.third_party_provider_details ? v.address : p.third_party_provider_details,
                    }));
                  }}
                >
                  <option value="">-- Direct 3rd-Party Provider --</option>
                  {(options?.vendors || []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.phone || v.vendor_code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  3rd-Party Provider Name *
                </label>
                <input
                  className={INP}
                  placeholder="e.g. Maa Kali Polish Agency"
                  value={f.third_party_provider_name}
                  onChange={set("third_party_provider_name")}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  3rd-Party Provider Phone *
                </label>
                <input
                  className={INP}
                  placeholder="10-digit mobile"
                  value={f.third_party_provider_phone}
                  onChange={set("third_party_provider_phone")}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  Provider Details / SLA / Notes
                </label>
                <input
                  className={INP}
                  placeholder="Agency address, contact person, rate terms…"
                  value={f.third_party_provider_details}
                  onChange={set("third_party_provider_details")}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  3rd-Party Estimated Cost (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className={INP}
                  value={f.estimated_labour_cost}
                  onChange={set("estimated_labour_cost")}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() =>
                  setF((prev) => ({
                    ...prev,
                    staff_assignments: [
                      ...prev.staff_assignments,
                      {
                        employee_id: null,
                        technician_id: null,
                        staff_name: "",
                        staff_phone: "",
                        role_label: "TECHNICIAN",
                        labour_charge: "0.00",
                        is_primary: prev.staff_assignments.length === 0,
                      },
                    ],
                  }))
                }
                className={BTN_GHOST}
              >
                <Plus className="h-3.5 w-3.5" /> Attach Staff / Labour
              </button>
            </div>

            {f.staff_assignments.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border bg-background/50 p-3 text-xs text-muted-foreground">
                No worker / labour attached yet. Click &ldquo;Attach Staff / Labour&rdquo; to pick from Worker Staff Accounts or Service Workers, or enter an estimated labour cost below.
              </div>
            ) : (
              f.staff_assignments.map((st, idx) => (
                <div
                  key={idx}
                  className="grid gap-2 rounded-lg border border-border bg-card p-2.5 sm:grid-cols-12 items-center"
                >
                  <div className="sm:col-span-4">
                    <select
                      className={SEL}
                      value={
                        st.employee_id
                          ? `emp:${st.employee_id}`
                          : st.technician_id
                            ? `tech:${st.technician_id}`
                            : ""
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val.startsWith("emp:")) {
                          const eid = Number(val.slice(4));
                          const emp = options?.employees.find((x) => x.id === eid);
                          setF((prev) => ({
                            ...prev,
                            staff_assignments: prev.staff_assignments.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    employee_id: eid,
                                    technician_id: null,
                                    staff_name: emp?.name ?? r.staff_name,
                                    staff_phone: emp?.phone ?? r.staff_phone,
                                    role_label: emp?.designation || "STAFF",
                                    labour_charge:
                                      emp && Number(emp.piece_rate_amount || emp.daily_wage_rate || 0) > 0
                                        ? String(emp.piece_rate_amount || emp.daily_wage_rate)
                                        : r.labour_charge,
                                  }
                                : r
                            ),
                          }));
                        } else if (val.startsWith("tech:")) {
                          const tid = Number(val.slice(5));
                          const tech = options?.technicians.find((x) => x.id === tid);
                          setF((prev) => ({
                            ...prev,
                            staff_assignments: prev.staff_assignments.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    employee_id: null,
                                    technician_id: tid,
                                    staff_name: tech?.name ?? r.staff_name,
                                    staff_phone: tech?.phone ?? r.staff_phone,
                                    role_label: tech?.role || "TECHNICIAN",
                                    labour_charge: tech?.default_labour_rate || r.labour_charge,
                                  }
                                : r
                            ),
                          }));
                        } else {
                          setF((prev) => ({
                            ...prev,
                            staff_assignments: prev.staff_assignments.map((r, i) =>
                              i === idx ? { ...r, employee_id: null, technician_id: null } : r
                            ),
                          }));
                        }
                      }}
                    >
                      <option value="">-- Custom / Manual Worker --</option>
                      {(options?.employees || []).length > 0 ? (
                        <optgroup label="Worker &amp; Labour Staff Accounts">
                          {options!.employees.map((e) => (
                            <option key={`emp-${e.id}`} value={`emp:${e.id}`}>
                              [{e.employment_type_label || "Worker"}] {e.name} ({e.designation || e.employee_code}) · {e.phone || "No Phone"}{e.staff_username ? ` · @${e.staff_username}` : ""}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                      {(options?.technicians || []).length > 0 ? (
                        <optgroup label="Service Workers &amp; Freelance Specialists">
                          {options!.technicians.map((t) => (
                            <option key={`tech-${t.id}`} value={`tech:${t.id}`}>
                              [{t.role_label} · {t.engagement_type_label || t.engagement_type}] {t.name} · {t.phone}{t.staff_username ? ` · @${t.staff_username}` : ""} · ₹{t.default_labour_rate}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      className={INP}
                      placeholder="Staff / Labour Name"
                      value={st.staff_name}
                      onChange={(e) =>
                        setF((prev) => ({
                          ...prev,
                          staff_assignments: prev.staff_assignments.map((r, i) =>
                            i === idx ? { ...r, staff_name: e.target.value } : r
                          ),
                        }))
                      }
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      className={INP}
                      placeholder="Phone"
                      value={st.staff_phone}
                      onChange={(e) =>
                        setF((prev) => ({
                          ...prev,
                          staff_assignments: prev.staff_assignments.map((r, i) =>
                            i === idx ? { ...r, staff_phone: e.target.value } : r
                          ),
                        }))
                      }
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className={INP}
                      placeholder="Labour ₹"
                      value={st.labour_charge}
                      onChange={(e) =>
                        setF((prev) => ({
                          ...prev,
                          staff_assignments: prev.staff_assignments.map((r, i) =>
                            i === idx ? { ...r, labour_charge: e.target.value } : r
                          ),
                        }))
                      }
                    />
                  </div>
                  <div className="sm:col-span-1 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setF((prev) => ({
                          ...prev,
                          staff_assignments: prev.staff_assignments.filter((_, i) => i !== idx),
                        }))
                      }
                      className="p-1.5 text-destructive hover:bg-destructive/10 rounded"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* 4. Estimated Cost Setup & Margin */}
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 dark:border-emerald-900 dark:bg-emerald-950/20 p-4 space-y-3">
        <div className="text-xs font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-200">
          Estimated Cost Setup &amp; Margin Preview
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Est. Workforce / 3rd-Party (₹)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              disabled={f.fulfillment_mode === "IN_HOUSE_STAFF" && f.staff_assignments.length > 0}
              value={
                f.fulfillment_mode === "IN_HOUSE_STAFF" && f.staff_assignments.length > 0
                  ? computedLabourCost.toFixed(2)
                  : f.estimated_labour_cost
              }
              onChange={set("estimated_labour_cost")}
              className={INP}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Est. Raw Materials Cost (₹)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              disabled={f.default_materials.length > 0}
              value={f.default_materials.length > 0 ? computedMaterialCost.toFixed(2) : f.estimated_material_cost}
              onChange={set("estimated_material_cost")}
              className={INP}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Est. Other / Travel Expense (₹)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={f.estimated_other_cost}
              onChange={set("estimated_other_cost")}
              className={INP}
            />
          </div>
          <div className="rounded-lg border border-border bg-card p-2.5">
            <div className="text-[11px] text-muted-foreground">Total Est. Cost / Margin</div>
            <div className="text-sm font-bold tabular-nums">{fmtMoney(totalEstimatedCost)}</div>
            <div
              className={`text-xs font-bold tabular-nums ${
                estimatedMargin >= 0 ? "text-emerald-700" : "text-rose-600"
              }`}
            >
              Est. Profit: {fmtMoney(estimatedMargin)}
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Internal Notes</label>
          <textarea
            value={f.notes}
            onChange={set("notes")}
            rows={2}
            placeholder="Optional notes on tools, crew size, or warranty coverage"
            className={INP}
          />
        </div>
      </div>

      {error ? (
        <div className="rounded-lg bg-destructive/10 border border-destructive/30 px-3 py-2 text-sm text-destructive flex gap-2 items-start">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          {error}
        </div>
      ) : null}

      <div className="flex gap-2">
        <button type="button" onClick={() => onSave(f)} disabled={saving} className={BTN_PRIMARY}>
          <CheckCircle className="h-3.5 w-3.5" />
          {saving ? "Saving…" : "Save Service & Sync PIM"}
        </button>
        <button type="button" onClick={onCancel} className={BTN_GHOST}>
          <X className="h-3.5 w-3.5" />
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function ServiceCatalogPage() {
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<"catalog" | "pim-services">("catalog");

  const [rows, setRows] = useState<ServiceCatalogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [syncingPim, setSyncingPim] = useState(false);

  const [options, setOptions] = useState<ServiceCatalogOptions | null>(null);

  // PIM Service List tab state
  const [pimServices, setPimServices] = useState<PimProduct[]>([]);
  const [pimLoading, setPimLoading] = useState(false);
  const [serviceCategories, setServiceCategories] = useState<PimCategory[]>([]);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);

  const loadServiceCategories = useCallback(async () => {
    try {
      const catRes = await pimService
        .getCategories({ product_type: "SERVICE", strict: true })
        .catch(() => [] as PimCategory[]);
      setServiceCategories(catRes.filter((c) => c.product_type === "SERVICE"));
    } catch {
      setServiceCategories([]);
    }
  }, []);

  useEffect(() => {
    void loadServiceCategories();
  }, [loadServiceCategories]);

  // Filters
  const [search, setSearch] = useState(() => searchParams.get("q") || "");
  const [filterType, setFilterType] = useState("");
  const [filterFulfillment, setFilterFulfillment] = useState("");
  const [filterStatus, setFilterStatus] = useState("ACTIVE");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 50;

  // Summary counts
  const [counts, setCounts] = useState({
    active: 0,
    inactive: 0,
    total: 0,
    inHouse: 0,
    thirdParty: 0,
  });

  // Create form
  const [showCreate, setShowCreate] = useState(false);
  const [createSaving, setCreateSaving] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);

  // Edit inline
  const [editId, setEditId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<FormState>(BLANK_FORM);
  const [editSaving, setEditSaving] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);

  // Delete confirm
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  useEffect(() => {
    getServiceCatalogOptions().then(setOptions).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listServiceCatalog({
        page,
        page_size: PAGE_SIZE,
        q: search || undefined,
        service_type: filterType || undefined,
        fulfillment_mode: filterFulfillment || undefined,
        status: filterStatus || undefined,
      });
      setRows(res.results ?? []);
      setTotal(res.count ?? 0);
      if (res.summary) {
        setCounts({
          active: res.summary.active_count ?? 0,
          inactive: res.summary.inactive_count ?? 0,
          total: res.summary.total_services ?? 0,
          inHouse: res.summary.in_house_count ?? 0,
          thirdParty: res.summary.third_party_count ?? 0,
        });
      }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [page, search, filterType, filterFulfillment, filterStatus]);

  const loadPimServices = useCallback(async () => {
    setPimLoading(true);
    try {
      const res = await pimService.getProducts({
        product_type: "SERVICE",
        roots_only: true,
        search: search || undefined,
        page_size: 100,
      });
      setPimServices(res.results || []);
    } catch {
      setPimServices([]);
    } finally {
      setPimLoading(false);
    }
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (activeTab === "pim-services") {
      void loadPimServices();
    }
  }, [activeTab, loadPimServices]);

  useEffect(() => {
    setPage(1);
  }, [search, filterType, filterFulfillment, filterStatus]);

  function buildPayload(f: FormState) {
    return {
      code: f.code.trim().toUpperCase(),
      name: f.name.trim(),
      description: f.description.trim(),
      service_type: f.service_type,
      category: f.category.trim(),
      standard_price: f.standard_price || "0.00",
      tax_rate_percent: f.tax_rate_percent || "0.00",
      hsn_sac_code: f.hsn_sac_code.trim(),
      notes: f.notes.trim(),
      status: f.status,
      fulfillment_mode: f.fulfillment_mode,
      third_party_vendor: f.third_party_vendor_id ? Number(f.third_party_vendor_id) : null,
      third_party_provider_name: f.third_party_provider_name.trim(),
      third_party_provider_phone: f.third_party_provider_phone.trim(),
      third_party_provider_details: f.third_party_provider_details.trim(),
      estimated_labour_cost: f.estimated_labour_cost || "0.00",
      estimated_material_cost: f.estimated_material_cost || "0.00",
      estimated_other_cost: f.estimated_other_cost || "0.00",
      estimated_duration_hours: f.estimated_duration_hours ? f.estimated_duration_hours : null,
      default_materials: f.default_materials,
      staff_assignments: f.fulfillment_mode === "THIRD_PARTY" ? [] : f.staff_assignments,
    };
  }

  async function handleCreate(f: FormState) {
    if (!f.code.trim() || !f.name.trim() || f.standard_price === "") {
      setCreateErr("Code, Name and Standard Price are required.");
      return;
    }
    if (
      f.fulfillment_mode === "THIRD_PARTY" &&
      (!f.third_party_provider_name.trim() || !f.third_party_provider_phone.trim())
    ) {
      setCreateErr("3rd-party service requires provider name and phone number.");
      return;
    }
    setCreateSaving(true);
    setCreateErr(null);
    try {
      await createServiceCatalogItem(buildPayload(f));
      setShowCreate(false);
      setNotice(`Created service '${f.name.trim()}' and synced to PIM.`);
      await load();
    } catch (e) {
      setCreateErr(e instanceof Error ? e.message : "Failed to create.");
    } finally {
      setCreateSaving(false);
    }
  }

  async function handleEdit(f: FormState) {
    if (!editId) return;
    if (!f.code.trim() || !f.name.trim() || f.standard_price === "") {
      setEditErr("Code, Name and Standard Price are required.");
      return;
    }
    if (
      f.fulfillment_mode === "THIRD_PARTY" &&
      (!f.third_party_provider_name.trim() || !f.third_party_provider_phone.trim())
    ) {
      setEditErr("3rd-party service requires provider name and phone number.");
      return;
    }
    setEditSaving(true);
    setEditErr(null);
    try {
      await apiFetch(`/admin/inventory/service-catalog/${editId}/`, {
        method: "PATCH",
        body: JSON.stringify(buildPayload(f)),
      });
      setEditId(null);
      setNotice(`Updated service '${f.name.trim()}' and synced to PIM.`);
      await load();
    } catch (e) {
      setEditErr(e instanceof Error ? e.message : "Failed to update.");
    } finally {
      setEditSaving(false);
    }
  }

  async function handleDelete(id: number) {
    setDeleting(true);
    setDeleteErr(null);
    try {
      await apiFetch(`/admin/inventory/service-catalog/${id}/`, { method: "DELETE" });
      setDeleteId(null);
      await load();
    } catch (e) {
      setDeleteErr(e instanceof Error ? e.message : "Cannot delete — may be linked to finished goods.");
    } finally {
      setDeleting(false);
    }
  }

  async function handleToggleStatus(svc: ServiceCatalogItem) {
    const newStatus = svc.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    try {
      await apiFetch(`/admin/inventory/service-catalog/${svc.id}/`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update status.");
    }
  }

  async function handleSyncPim() {
    setSyncingPim(true);
    setError(null);
    try {
      const res = await syncServiceCatalogWithPim();
      setNotice(
        `Synced PIM & Catalog: ${res.synced_to_pim} catalog services mirrored to PIM, ${res.synced_from_pim} PIM services synced.`
      );
      await load();
      if (activeTab === "pim-services") await loadPimServices();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to sync with PIM.");
    } finally {
      setSyncingPim(false);
    }
  }

  const numPages = Math.ceil(total / PAGE_SIZE);

  return (
    <ERPPageShell
      eyebrow="Inventory & PIM Services"
      title="Service Catalog & PIM Services"
      subtitle="Create and manage all services with attached raw materials, in-house staff/labour or 3rd-party service providers, estimated cost setup, and full PIM synchronization."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Inventory", href: ROUTES.admin.inventory },
        { label: "Service Catalog" },
      ]}
      actions={[
        { href: "/admin/warranty/claims", label: "Service & Warranty Desk", variant: "secondary" },
        { href: "/admin/products?type=SERVICE&tab=pim", label: "Open PIM Services", variant: "secondary" },
      ]}
      statusBadge={{ label: "PIM Interconnected", tone: "info" as const }}
      stats={[
        { label: "Total Services", value: counts.total || total, tone: "default" },
        { label: "Active", value: counts.active, tone: "success" },
        { label: "Worker / Labour Staff", value: counts.inHouse, tone: "info" },
        { label: "3rd-Party", value: counts.thirdParty, tone: "warning" },
      ]}
    >
      <div className="space-y-5">
        {notice ? (
          <div className="flex items-center justify-between rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-xs underline">
              Dismiss
            </button>
          </div>
        ) : null}

        {/* Tab Switcher + Primary Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("catalog")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                activeTab === "catalog"
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "border border-border bg-card text-foreground hover:bg-muted"
              }`}
            >
              <Wrench className="h-3.5 w-3.5" /> Service Catalog ({counts.total || total})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("pim-services")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                activeTab === "pim-services"
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "border border-border bg-card text-foreground hover:bg-muted"
              }`}
            >
              <Layers className="h-3.5 w-3.5" /> PIM Service List
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSyncPim()}
              disabled={syncingPim}
              className={BTN_GHOST}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingPim ? "animate-spin" : ""}`} />
              {syncingPim ? "Syncing…" : "Sync PIM ↔ Catalog"}
            </button>
            {activeTab === "catalog" && !showCreate ? (
              <>
                <button type="button" onClick={() => setShowCreate(true)} className={BTN_PRIMARY}>
                  <Plus className="h-4 w-4" /> New Service
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setExporting(true);
                    try {
                      await exportServiceCatalogToCSV({
                        q: search,
                        service_type: filterType,
                        status: filterStatus,
                      });
                    } finally {
                      setExporting(false);
                    }
                  }}
                  disabled={exporting || rows.length === 0}
                  className={BTN_GHOST}
                >
                  {exporting ? "Exporting…" : "Export CSV"}
                </button>
              </>
            ) : null}
          </div>
        </div>

        {/* ── TAB 1: SERVICE CATALOG ─────────────────────────────────────────── */}
        {activeTab === "catalog" ? (
          <>
            {showCreate ? (
              <ServiceForm
                init={BLANK_FORM}
                options={options}
                title="Create New Service (Materials, Staff / 3rd-Party & Cost Setup)"
                onSave={handleCreate}
                onCancel={() => {
                  setShowCreate(false);
                  setCreateErr(null);
                }}
                saving={createSaving}
                error={createErr}
                serviceCategories={serviceCategories}
                onOpenCategoryManager={() => setCategoryManagerOpen(true)}
              />
            ) : null}

            {/* Filters */}
            <div className="flex flex-wrap gap-3 rounded-xl border border-border bg-muted/20 px-4 py-3">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by code, name, category, or 3rd-party provider…"
                className="w-full min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring sm:w-auto sm:min-w-[220px]"
              />
              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">All Service Types</option>
                {SERVICE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {SERVICE_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
              <select
                value={filterFulfillment}
                onChange={(e) => setFilterFulfillment(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">All Fulfillment Modes</option>
                <option value="IN_HOUSE_STAFF">Worker / Labour Staff</option>
                <option value="THIRD_PARTY">3rd-Party Provider</option>
              </select>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
              </select>
              {(search || filterType || filterFulfillment || filterStatus !== "ACTIVE") && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setFilterType("");
                    setFilterFulfillment("");
                    setFilterStatus("ACTIVE");
                  }}
                  className={BTN_GHOST}
                >
                  <X className="h-3.5 w-3.5" /> Clear
                </button>
              )}
              <span className="self-center text-xs text-muted-foreground">
                {total} service{total === 1 ? "" : "s"}
              </span>
            </div>

            {loading ? (
              <ERPLoadingState label="Loading service catalog…" />
            ) : error ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive flex gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                {error}
              </div>
            ) : rows.length === 0 ? (
              <ERPEmptyState
                title="No services yet"
                description={
                  search || filterType || filterFulfillment
                    ? "No services match your filters. Try clearing them."
                    : "Click 'New Service' to add your first service with raw materials, staff/3rd-party assignment, and estimated costs."
                }
              />
            ) : (
              <div className="space-y-2.5">
                {rows.map((svc) => {
                  const isEditing = editId === svc.id;
                  const isDeleting = deleteId === svc.id;
                  const typeColor = TYPE_COLORS[svc.service_type as ServiceType] ?? TYPE_COLORS.OTHER;
                  const mats = svc.default_materials ?? [];
                  const staff = svc.staff_assignments ?? [];
                  const isThirdParty = svc.fulfillment_mode === "THIRD_PARTY";

                  return (
                    <div key={svc.id} className="rounded-xl border border-border bg-card overflow-hidden">
                      <div className="flex flex-wrap items-start gap-3 px-4 py-3.5">
                        <div className="flex items-center gap-2.5 mt-0.5">
                          <Star className="h-4 w-4 shrink-0 text-purple-500" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-sm text-foreground">{svc.name}</span>
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${typeColor}`}>
                              {SERVICE_TYPE_LABELS[svc.service_type as ServiceType] ?? svc.service_type}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                STATUS_COLORS[svc.status ?? "INACTIVE"] ?? STATUS_COLORS.INACTIVE
                              }`}
                            >
                              {svc.status}
                            </span>
                            {isThirdParty ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                <Building2 className="h-3 w-3" /> 3rd-Party Service
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-800 dark:bg-sky-900/40 dark:text-sky-300">
                                <Users className="h-3 w-3" /> Worker / Labour ({staff.length})
                              </span>
                            )}
                            {svc.category ? (
                              <span className="text-[10px] text-muted-foreground bg-muted rounded-full px-2 py-0.5">
                                {svc.category}
                              </span>
                            ) : null}
                            {svc.pim_product_id ? (
                              <Link
                                href={`/admin/pim/products/${svc.pim_product_id}/edit`}
                                className="inline-flex items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800 hover:bg-teal-100 dark:border-teal-800 dark:bg-teal-950/30 dark:text-teal-300"
                              >
                                <Layers className="h-2.5 w-2.5" /> PIM Linked
                              </Link>
                            ) : null}
                          </div>

                          <div className="text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                            <span className="font-mono font-semibold text-foreground">{svc.code}</span>
                            <span>
                              Customer Price: <strong className="text-foreground">{fmtMoney(svc.standard_price)}</strong>
                            </span>
                            <span>Est. Cost: {fmtMoney(svc.total_estimated_cost)}</span>
                            <span
                              className={`font-semibold ${
                                Number(svc.estimated_margin || 0) >= 0 ? "text-emerald-700" : "text-rose-600"
                              }`}
                            >
                              Est. Margin: {fmtMoney(svc.estimated_margin)}
                            </span>
                            {Number(svc.tax_rate_percent) > 0 ? <span>GST {svc.tax_rate_percent}%</span> : null}
                            {svc.hsn_sac_code ? <span>SAC {svc.hsn_sac_code}</span> : null}
                          </div>

                          {/* Attached Raw Materials + Staff / 3rd-Party pills */}
                          <div className="flex flex-wrap gap-2 pt-0.5 text-[11px]">
                            {isThirdParty && svc.third_party_provider_name ? (
                              <span className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50/60 px-2 py-0.5 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                                <Phone className="h-3 w-3" />
                                Provider: {svc.third_party_provider_name} ({svc.third_party_provider_phone}) · Cost{" "}
                                {fmtMoney(svc.estimated_labour_cost)}
                              </span>
                            ) : null}

                            {!isThirdParty && staff.length > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50/60 px-2 py-0.5 text-sky-900 dark:border-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
                                <Users className="h-3 w-3" />
                                Staff: {staff.map((s) => `${s.staff_name} (₹${s.labour_charge})`).join(", ")}
                              </span>
                            ) : null}

                            {mats.length > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-foreground">
                                <Package className="h-3 w-3 text-amber-600" />
                                Materials ({mats.length}):{" "}
                                {mats
                                  .slice(0, 3)
                                  .map((m) => `${m.material_name} ×${Number(m.default_quantity)}`)
                                  .join(", ")}
                                {mats.length > 3 ? ` +${mats.length - 3} more` : ""}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex shrink-0 flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(svc)}
                            className={BTN_GHOST}
                          >
                            {svc.status === "ACTIVE" ? "Deactivate" : "Activate"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditId(null);
                                return;
                              }
                              setEditId(svc.id);
                              setEditForm(itemToFormState(svc));
                              setEditErr(null);
                              setDeleteId(null);
                            }}
                            className={BTN_GHOST}
                          >
                            <Edit2 className="h-3.5 w-3.5" />
                            {isEditing ? "Close" : "Configure / Edit"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteId(isDeleting ? null : svc.id);
                              setDeleteErr(null);
                              setEditId(null);
                            }}
                            className={BTN_DANGER}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {isDeleting ? "Cancel" : "Delete"}
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div className="border-t border-border px-4 pb-5 pt-3">
                          <ServiceForm
                            init={editForm}
                            options={options}
                            title={`Configure Service: ${svc.name}`}
                            onSave={handleEdit}
                            onCancel={() => setEditId(null)}
                            saving={editSaving}
                            error={editErr}
                            serviceCategories={serviceCategories}
                            onOpenCategoryManager={() => setCategoryManagerOpen(true)}
                          />
                        </div>
                      ) : null}

                      {isDeleting ? (
                        <div className="border-t border-destructive/20 bg-destructive/5 px-4 py-3 flex flex-wrap items-center gap-3">
                          <AlertCircle className="h-4 w-4 shrink-0 text-destructive" />
                          <span className="text-sm text-destructive flex-1">
                            Delete <strong>{svc.name}</strong>? If linked to finished goods, deletion will be blocked.
                          </span>
                          {deleteErr ? <span className="text-xs text-destructive">{deleteErr}</span> : null}
                          <button
                            type="button"
                            onClick={() => handleDelete(svc.id)}
                            disabled={deleting}
                            className="rounded-lg bg-destructive px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 transition"
                          >
                            {deleting ? "Deleting…" : "Confirm Delete"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            {numPages > 1 ? (
              <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
                <span className="text-xs text-muted-foreground">
                  {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
                </span>
                <div className="flex gap-1">
                  <button type="button" disabled={page === 1} onClick={() => setPage(1)} className={BTN_GHOST}>
                    First
                  </button>
                  <button type="button" disabled={page === 1} onClick={() => setPage((p) => p - 1)} className={BTN_GHOST}>
                    Prev
                  </button>
                  <span className="self-center px-3 text-xs">
                    {page} / {numPages}
                  </span>
                  <button
                    type="button"
                    disabled={page === numPages}
                    onClick={() => setPage((p) => p + 1)}
                    className={BTN_GHOST}
                  >
                    Next
                  </button>
                  <button
                    type="button"
                    disabled={page === numPages}
                    onClick={() => setPage(numPages)}
                    className={BTN_GHOST}
                  >
                    Last
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {/* ── TAB 2: PIM SERVICE LIST ────────────────────────────────────────── */}
        {activeTab === "pim-services" ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3.5">
              <div className="text-xs text-muted-foreground">
                Showing all <strong>PIM Services (product_type=SERVICE)</strong>. Every service here is interconnected with the Service Catalog.
              </div>
              <div className="flex gap-2">
                <Link href="/admin/products/services/new" className={BTN_PRIMARY}>
                  <Plus className="h-3.5 w-3.5" /> + New PIM Service
                </Link>
                <Link href="/admin/products?type=SERVICE&tab=pim" className={BTN_GHOST}>
                  <ExternalLink className="h-3.5 w-3.5" /> Open Full Products PIM
                </Link>
              </div>
            </div>

            {pimLoading ? (
              <ERPLoadingState label="Loading PIM services…" />
            ) : pimServices.length === 0 ? (
              <ERPEmptyState
                title="No PIM Services found"
                description="Create a service in Service Catalog or click 'Sync PIM ↔ Catalog' to synchronize existing services."
              />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border bg-card">
                <table className="min-w-full divide-y divide-border text-sm">
                  <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3">Code</th>
                      <th className="px-4 py-3">PIM Service Name</th>
                      <th className="px-4 py-3">Category</th>
                      <th className="px-4 py-3">Fulfillment / Staff / 3rd-Party</th>
                      <th className="px-4 py-3 text-right">Price</th>
                      <th className="px-4 py-3 text-right">Est. Cost</th>
                      <th className="px-4 py-3">Materials</th>
                      <th className="px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {pimServices.map((p) => {
                      const summ = p.service_catalog_summary;
                      return (
                        <tr key={p.id} className="hover:bg-muted/20">
                          <td className="px-4 py-3 font-mono text-xs font-semibold">{p.code}</td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-foreground">{p.name}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {p.is_published ? "Published" : "Draft"} · {p.is_active ? "Active" : "Inactive"}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs">{p.category_name || "—"}</td>
                          <td className="px-4 py-3 text-xs">
                            {summ ? (
                              summ.fulfillment_mode === "THIRD_PARTY" ? (
                                <span className="text-amber-700 font-medium">
                                  3rd-Party: {summ.third_party_provider_name || "Unset"}{" "}
                                  {summ.third_party_provider_phone ? `(${summ.third_party_provider_phone})` : ""}
                                </span>
                              ) : (
                                <span className="text-sky-700 font-medium">
                                  Worker Staff ({summ.staff_count})
                                  {summ.staff_names && summ.staff_names.length > 0
                                    ? `: ${summ.staff_names.join(", ")}`
                                    : ""}
                                </span>
                              )
                            ) : (
                              <span className="text-muted-foreground">Not synced yet</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">
                            {fmtMoney(p.base_price)}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-xs">
                            {summ ? fmtMoney(summ.total_estimated_cost) : "—"}
                          </td>
                          <td className="px-4 py-3 text-xs">{summ ? `${summ.materials_count} items` : "—"}</td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSearch(p.code);
                                  setFilterStatus("");
                                  setActiveTab("catalog");
                                }}
                                className={BTN_GHOST}
                              >
                                Configure
                              </button>
                              <Link href={`/admin/pim/products/${p.id}/edit`} className={BTN_GHOST}>
                                PIM Edit
                              </Link>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {categoryManagerOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-sm p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:p-6 overflow-y-auto">
          <div className="relative w-full max-w-5xl rounded-2xl border border-border bg-card shadow-2xl overflow-hidden max-h-[min(92dvh,calc(100vh-1rem))] flex flex-col my-auto">
            <div className="flex items-center justify-between gap-2 border-b px-4 py-3 sm:px-6 sm:py-4 bg-muted/40 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="rounded-lg bg-primary/10 p-2 text-primary">
                  <FolderCog className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-semibold text-base text-foreground">Service Categories &amp; Subcategories Manager</h3>
                  <p className="text-xs text-muted-foreground">Manage your dedicated Service taxonomy without leaving this page</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCategoryManagerOpen(false);
                  void loadServiceCategories();
                }}
                className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                title="Close manager"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-6">
              <CategoryManageWorkbench
                initialTypeFilter="SERVICE"
                onDataChanged={() => {
                  void loadServiceCategories();
                }}
              />
            </div>
          </div>
        </div>
      )}
    </ERPPageShell>
  );
}
