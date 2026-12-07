"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Building2,
  CheckCircle2,
  ExternalLink,
  FileText,
  Hammer,
  IndianRupee,
  KeyRound,
  Package,
  Pencil,
  Phone,
  Plus,
  Printer,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  Wrench,
  X,
} from "lucide-react";

import ERPPageShell from "@/components/erp/ERPPageShell";
import CustomerPostureToggle from "@/components/customers/CustomerPostureToggle";
import { apiFetch } from "@/lib/api";
import { apiPaths } from "@/lib/api-paths";
import { serviceDeskCustomerLookup, type CustomerLookupResult } from "@/services/service-desk";
import {
  applyAdminServiceCatalogDefaults,
  assignAdminServiceTechnician,
  createAdminServiceTechnician,
  createAdminServiceWarrantyRequest,
  getAdminServiceWarrantyLedger,
  getAdminServiceWarrantyRequest,
  getServiceWarrantyOptions,
  listAdminServiceTechnicians,
  listAdminServiceWarrantyRequests,
  openAuthenticatedBillFile,
  openServiceDocumentPdf,
  settleAdminServiceLedger,
  syncAdminServiceWorkerAccounts,
  updateAdminServiceEstimateVariance,
  updateAdminServiceRequestStatus,
  updateAdminServicesAndMaterials,
  updateAdminServiceTechnician,
  uploadAdminWarrantyBill,
  verifyAdminWarrantyBill,
  type ServiceTechnician,
  type ServiceWarrantyLedgerResponse,
  type ServiceWarrantyListResponse,
  type ServiceWarrantyMaterialLine,
  type ServiceWarrantyOptions,
  type ServiceWarrantyRequest,
  type ServiceWarrantyServiceLine,
} from "@/services/service-warranty";

type LegacyClaim = {
  id: number;
  customer_id?: number | null;
  product_name: string;
  defect_description: string;
  defect_classification: string;
  claim_status: string;
  claim_submitted_at: string;
  recommended_remedy: string;
  total_cost: string;
};

const INP =
  "w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/30";
const SEL = INP;
const BTN_PRIMARY =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50 transition";
const BTN_GHOST =
  "inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50 transition";

const STATUS_BADGE: Record<string, string> = {
  SUBMITTED: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
  BILL_VERIFICATION_PENDING: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  WARRANTY_APPROVED_FREE: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  WARRANTY_REJECTED: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  ESTIMATED: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-200",
  TECHNICIAN_ASSIGNED: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
  IN_PROGRESS: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
  COMPLETED: "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200",
  SETTLED_ON_LEDGER: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200",
  CANCELLED: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
};

function fmtMoney(v: string | number | undefined | null): string {
  const num = Number(v || 0);
  if (!Number.isFinite(num)) return "₹0.00";
  return `₹${num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ServiceWarrantyWorkbench() {
  const searchParams = useSearchParams();
  const initialRequestParam = searchParams.get("request");
  const initialRequestId =
    initialRequestParam && Number.isFinite(Number(initialRequestParam))
      ? Number(initialRequestParam)
      : undefined;

  const [activeTab, setActiveTab] = useState<"requests" | "technicians" | "ledger" | "legacy">("requests");
  const [options, setOptions] = useState<ServiceWarrantyOptions | null>(null);
  const [listData, setListData] = useState<ServiceWarrantyListResponse | null>(null);
  const [selectedReq, setSelectedReq] = useState<ServiceWarrantyRequest | null>(null);
  const [technicians, setTechnicians] = useState<ServiceTechnician[]>([]);
  const [ledgerData, setLedgerData] = useState<ServiceWarrantyLedgerResponse | null>(null);
  const [legacyClaims, setLegacyClaims] = useState<LegacyClaim[]>([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchQ, setSearchQ] = useState("");
  const [modeFilter, setModeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");

  // Register New Request Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [customerMode, setCustomerMode] = useState<"registered" | "walkin">("walkin");
  const [phoneLookup, setPhoneLookup] = useState("");
  const [lookupResult, setLookupResult] = useState<CustomerLookupResult | null>(null);
  const [createForm, setCreateForm] = useState({
    customer_id: "",
    customer_name: "",
    customer_phone: "",
    customer_address: "",
    service_mode: "ADDON_AFTER_WARRANTY",
    service_category: "REPAIR",
    product_id: "",
    product_name: "",
    subscription_id: "",
    direct_sale_id: "",
    invoice_number_input: "",
    serial_number: "",
    preferred_date: "",
    issue_title: "",
    issue_description: "",
    auto_approve_warranty: false,
  });
  const [createBillFile, setCreateBillFile] = useState<File | null>(null);
  const [createCatalogServiceId, setCreateCatalogServiceId] = useState("");

  // Inspector sub-forms for selected request
  const [verifyNotes, setVerifyNotes] = useState("");
  const [assignForm, setAssignForm] = useState({
    fulfillment_mode: "IN_HOUSE_STAFF" as "IN_HOUSE_STAFF" | "THIRD_PARTY",
    employee_id: "",
    technician_id: "",
    third_party_vendor_id: "",
    third_party_provider_name: "",
    third_party_provider_phone: "",
    third_party_provider_details: "",
    assigned_person_name: "",
    assigned_person_phone: "",
    assigned_person_role: "TECHNICIAN",
    engagement_type: "CONTRACTOR",
    assigned_person_labour_details: "",
    technician_labour_cost: "0.00",
    scheduled_date: "",
    save_to_directory: false,
  });
  const [serviceLines, setServiceLines] = useState<ServiceWarrantyServiceLine[]>([]);
  const [materialLines, setMaterialLines] = useState<ServiceWarrantyMaterialLine[]>([]);
  const [otherExpenseCost, setOtherExpenseCost] = useState("0.00");
  const [estimateForm, setEstimateForm] = useState({
    estimated_customer_charge: "0.00",
    estimated_labour_cost: "0.00",
    estimated_material_cost: "0.00",
    estimated_other_cost: "0.00",
    estimate_locked: false,
    estimate_variance_reason: "",
    actual_labour_cost: "0.00",
    actual_other_cost: "0.00",
  });

  // Settlement / Ledger form
  const [settleForm, setSettleForm] = useState({
    customer_paid_now: "0.00",
    customer_finance_account_id: "",
    customer_payment_method: "CASH",
    labour_paid_now: "0.00",
    labour_finance_account_id: "",
    deduct_material_stock: true,
    post_to_ledger: true,
  });

  // Worker / Technician creation & edit state
  const [techFilter, setTechFilter] = useState("ALL");
  const [editingTechId, setEditingTechId] = useState<number | null>(null);
  const [newTechForm, setNewTechForm] = useState({
    employee_id: "",
    vendor_id: "",
    name: "",
    phone: "",
    alternate_phone: "",
    role: "CARPENTER",
    engagement_type: "MONTHLY_LABOUR",
    default_labour_rate: "0.00",
    hourly_rate: "0.00",
    daily_rate: "0.00",
    monthly_salary: "0.00",
    project_rate: "0.00",
    create_employee_profile: true,
    create_staff_login: false,
    username: "",
    temporary_password: "",
    address: "",
    notes: "",
  });

  function resetTechForm() {
    setEditingTechId(null);
    setNewTechForm({
      employee_id: "",
      vendor_id: "",
      name: "",
      phone: "",
      alternate_phone: "",
      role: "CARPENTER",
      engagement_type: "MONTHLY_LABOUR",
      default_labour_rate: "0.00",
      hourly_rate: "0.00",
      daily_rate: "0.00",
      monthly_salary: "0.00",
      project_rate: "0.00",
      create_employee_profile: true,
      create_staff_login: false,
      username: "",
      temporary_password: "",
      address: "",
      notes: "",
    });
  }

  function inferTechRoleFromDesignation(designation?: string | null) {
    const d = (designation || "").trim().toUpperCase();
    if (d.includes("CARPENTER")) return "CARPENTER";
    if (d.includes("POLISH")) return "POLISH_MAN";
    if (d.includes("UPHOLSTER") || d.includes("CUSHION")) return "UPHOLSTERER";
    if (d.includes("ENGINEER")) return "ENGINEER";
    if (d.includes("INSTALL") || d.includes("DELIVERY") || d.includes("ASSEMBL")) return "INSTALLER";
    if (d.includes("ELECTRIC")) return "ELECTRICIAN";
    if (d.includes("TECHNICIAN") || d.includes("FITTER") || d.includes("REPAIR")) return "TECHNICIAN";
    return "OTHER";
  }

  function startEditTechnician(t: ServiceTechnician) {
    setEditingTechId(t.id);
    setNewTechForm({
      employee_id: t.employee_id ? String(t.employee_id) : "",
      vendor_id: t.vendor_id ? String(t.vendor_id) : "",
      name: t.name,
      phone: t.phone,
      alternate_phone: t.alternate_phone || "",
      role: t.role,
      engagement_type: t.engagement_type,
      default_labour_rate: t.default_labour_rate || "0.00",
      hourly_rate: t.hourly_rate || "0.00",
      daily_rate: t.daily_rate || "0.00",
      monthly_salary: t.monthly_salary || "0.00",
      project_rate: t.project_rate || "0.00",
      create_employee_profile: t.engagement_type !== "VENDOR_PARTNER",
      create_staff_login: false,
      username: t.staff_username || "",
      temporary_password: "",
      address: t.address || "",
      notes: t.notes || "",
    });
  }

  const filteredTechnicians = useMemo(() => {
    if (techFilter === "ALL") return technicians;
    if (techFilter === "STAFF_LOGIN") return technicians.filter((t) => Boolean(t.has_staff_login));
    if (techFilter === "MONTHLY") {
      return technicians.filter((t) => t.engagement_type === "MONTHLY_LABOUR" || t.engagement_type === "IN_HOUSE");
    }
    if (techFilter === "FREELANCE") {
      return technicians.filter((t) => t.engagement_type === "FREELANCE" || t.engagement_type === "CONTRACTOR");
    }
    return technicians.filter((t) => t.engagement_type === techFilter);
  }, [technicians, techFilter]);

  const syncInspectorFromRequest = useCallback(
    (req: ServiceWarrantyRequest, opts?: ServiceWarrantyOptions | null) => {
      setSelectedReq(req);
      setVerifyNotes(req.warranty_verification_notes || "");
      setAssignForm({
        fulfillment_mode: req.fulfillment_mode || "IN_HOUSE_STAFF",
        employee_id: req.assigned_employee_id ? String(req.assigned_employee_id) : "",
        technician_id: req.technician_id ? String(req.technician_id) : "",
        third_party_vendor_id: req.third_party_vendor_id ? String(req.third_party_vendor_id) : "",
        third_party_provider_name: req.third_party_provider_name || "",
        third_party_provider_phone: req.third_party_provider_phone || "",
        third_party_provider_details: req.third_party_provider_details || "",
        assigned_person_name: req.assigned_person_name || "",
        assigned_person_phone: req.assigned_person_phone || "",
        assigned_person_role: req.assigned_person_role || "TECHNICIAN",
        engagement_type: req.assigned_employee_id ? "IN_HOUSE" : "CONTRACTOR",
        assigned_person_labour_details: req.assigned_person_labour_details || "",
        technician_labour_cost: req.technician_labour_cost || "0.00",
        scheduled_date: req.scheduled_date || "",
        save_to_directory: false,
      });
      setServiceLines(req.service_lines ? [...req.service_lines] : []);
      setMaterialLines(req.material_lines ? [...req.material_lines] : []);
      setOtherExpenseCost(req.other_expense_cost || "0.00");
      setEstimateForm({
        estimated_customer_charge: req.estimated_customer_charge || "0.00",
        estimated_labour_cost: req.estimated_labour_cost || "0.00",
        estimated_material_cost: req.estimated_material_cost || "0.00",
        estimated_other_cost: req.estimated_other_cost || "0.00",
        estimate_locked: Boolean(req.estimate_locked),
        estimate_variance_reason: req.estimate_variance_reason || "",
        actual_labour_cost: req.technician_labour_cost || "0.00",
        actual_other_cost: req.other_expense_cost || "0.00",
      });

      const defaultFaId = opts?.finance_accounts?.[0]?.id
        ? String(opts.finance_accounts[0].id)
        : "";
      const remainingCust = Math.max(
        0,
        Number(req.total_service_charge || 0) - Number(req.customer_paid_amount || 0)
      ).toFixed(2);
      const remainingLab = Math.max(
        0,
        Number(req.technician_labour_cost || 0) - Number(req.labour_paid_amount || 0)
      ).toFixed(2);

      setSettleForm({
        customer_paid_now: req.is_free_warranty_service ? "0.00" : remainingCust,
        customer_finance_account_id: req.customer_finance_account_id
          ? String(req.customer_finance_account_id)
          : defaultFaId,
        customer_payment_method: req.customer_payment_method || "CASH",
        labour_paid_now: remainingLab,
        labour_finance_account_id: req.labour_finance_account_id
          ? String(req.labour_finance_account_id)
          : defaultFaId,
        deduct_material_stock: true,
        post_to_ledger: true,
      });
    },
    []
  );

  const loadAll = useCallback(
    async (keepSelectedId?: number) => {
      setLoading(true);
      setError(null);
      try {
        const [opts, listRes, techRes, legRes, legacyRes] = await Promise.all([
          getServiceWarrantyOptions(),
          listAdminServiceWarrantyRequests({
            q: searchQ.trim() || undefined,
            service_mode: modeFilter,
            status: statusFilter,
          }),
          listAdminServiceTechnicians(),
          getAdminServiceWarrantyLedger(),
          apiFetch(apiPaths.warranty.adminClaims).catch(() => ({ results: [] })),
        ]);
        setOptions(opts);
        setListData(listRes);
        setTechnicians(techRes.results || []);
        setLedgerData(legRes);
        const legRows = Array.isArray(legacyRes)
          ? (legacyRes as LegacyClaim[])
          : ((legacyRes as { results?: LegacyClaim[] })?.results ?? []);
        setLegacyClaims(legRows);

        const targetId = keepSelectedId ?? selectedReq?.id ?? initialRequestId;
        if (targetId) {
          const match = listRes.results.find((r) => r.id === targetId);
          if (match) {
            syncInspectorFromRequest(match, opts);
          } else if (listRes.results[0]) {
            syncInspectorFromRequest(listRes.results[0], opts);
          } else {
            setSelectedReq(null);
          }
        } else if (listRes.results[0]) {
          syncInspectorFromRequest(listRes.results[0], opts);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load Service & Warranty Center.");
      } finally {
        setLoading(false);
      }
    },
    [initialRequestId, modeFilter, searchQ, selectedReq?.id, statusFilter, syncInspectorFromRequest]
  );

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeFilter, statusFilter]);

  async function refreshSelected(id: number) {
    const fresh = await getAdminServiceWarrantyRequest(id);
    syncInspectorFromRequest(fresh, options);
    const [listRes, legRes] = await Promise.all([
      listAdminServiceWarrantyRequests({
        q: searchQ.trim() || undefined,
        service_mode: modeFilter,
        status: statusFilter,
      }),
      getAdminServiceWarrantyLedger(),
    ]);
    setListData(listRes);
    setLedgerData(legRes);
  }

  // Live financial preview in inspector
  const liveTotals = useMemo(() => {
    const isFree = selectedReq?.is_free_warranty_service ?? false;
    const svcCharge = isFree
      ? 0
      : serviceLines.reduce(
          (acc, l) => acc + Number(l.quantity || 1) * Number(l.unit_charge || 0),
          0
        );
    const svcTax = isFree
      ? 0
      : serviceLines.reduce((acc, l) => {
          const base = Number(l.quantity || 1) * Number(l.unit_charge || 0);
          return acc + (base * Number(l.tax_rate_percent || 0)) / 100;
        }, 0);
    const matBillable = isFree
      ? 0
      : materialLines.reduce(
          (acc, m) =>
            acc + (m.is_billable_to_customer ? Number(m.customer_charge_amount || 0) : 0),
          0
        );
    const totalCharge = svcCharge + svcTax + matBillable;
    const labourCost = Number(assignForm.technician_labour_cost || selectedReq?.technician_labour_cost || 0);
    const matCost = materialLines.reduce(
      (acc, m) => acc + Number(m.quantity || 1) * Number(m.unit_cost || 0),
      0
    );
    const otherCost = Number(otherExpenseCost || 0);
    const profit = totalCharge - labourCost - matCost - otherCost;
    return { totalCharge, labourCost, matCost, otherCost, profit };
  }, [assignForm.technician_labour_cost, materialLines, otherExpenseCost, selectedReq, serviceLines]);

  async function handleCustomerLookup() {
    if (phoneLookup.trim().length < 3) return;
    try {
      const res = await serviceDeskCustomerLookup(phoneLookup.trim());
      setLookupResult(res);
      if (res.found && res.customer) {
        setCreateForm((prev) => ({
          ...prev,
          customer_id: String(res.customer!.id),
          customer_name: res.customer!.name,
          customer_phone: res.customer!.phone,
          customer_address: res.customer!.address || "",
        }));
      }
    } catch {
      setLookupResult(null);
    }
  }

  async function handleCreateRequest(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!createForm.issue_title.trim()) {
      setError("Issue / service title is required.");
      return;
    }
    if (!createForm.customer_name.trim() || !createForm.customer_phone.trim()) {
      setError("Customer name and phone number are required.");
      return;
    }
    const fd = new FormData();
    if (customerMode === "registered" && createForm.customer_id) {
      fd.append("customer_id", createForm.customer_id);
    }
    fd.append("customer_name", createForm.customer_name.trim());
    fd.append("customer_phone", createForm.customer_phone.trim());
    fd.append("customer_address", createForm.customer_address.trim());
    fd.append("service_mode", createForm.service_mode);
    fd.append("service_category", createForm.service_category);
    if (createForm.product_id) fd.append("product_id", createForm.product_id);
    if (createForm.product_name.trim()) fd.append("product_name", createForm.product_name.trim());
    if (customerMode === "registered" && createForm.subscription_id) {
      fd.append("subscription_id", createForm.subscription_id);
    }
    if (customerMode === "registered" && createForm.direct_sale_id) {
      fd.append("direct_sale_id", createForm.direct_sale_id);
    }
    if (createForm.invoice_number_input.trim()) fd.append("invoice_number_input", createForm.invoice_number_input.trim());
    if (createForm.serial_number.trim()) fd.append("serial_number", createForm.serial_number.trim());
    if (createForm.preferred_date) fd.append("preferred_date", createForm.preferred_date);
    fd.append("issue_title", createForm.issue_title.trim());
    fd.append("issue_description", createForm.issue_description.trim());
    fd.append("auto_approve_warranty", String(createForm.auto_approve_warranty));
    if (createBillFile) fd.append("warranty_bill_file", createBillFile);

    setBusy(true);
    try {
      const created = await createAdminServiceWarrantyRequest(fd);
      let finalReq = created;
      if (createCatalogServiceId) {
        try {
          finalReq = await applyAdminServiceCatalogDefaults(created.id, {
            service_catalog_item_id: Number(createCatalogServiceId),
            replace_existing: true,
          });
        } catch {
          // Request created even if optional template defaults fail
        }
      }
      setShowCreateModal(false);
      setCreateBillFile(null);
      setCreateCatalogServiceId("");
      setCreateForm({
        customer_id: "",
        customer_name: "",
        customer_phone: "",
        customer_address: "",
        service_mode: "ADDON_AFTER_WARRANTY",
        service_category: "REPAIR",
        product_id: "",
        product_name: "",
        subscription_id: "",
        direct_sale_id: "",
        invoice_number_input: "",
        serial_number: "",
        preferred_date: "",
        issue_title: "",
        issue_description: "",
        auto_approve_warranty: false,
      });
      setNotice(`Created ${finalReq.request_no} for ${finalReq.customer_name}.`);
      await loadAll(finalReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not register service request.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyWarranty(decision: "APPROVE_FREE" | "REJECT_CONVERT_PAID" | "REJECT_CLOSE") {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await verifyAdminWarrantyBill(selectedReq.id, { decision, notes: verifyNotes });
      setNotice(`Warranty verification updated (${decision.replace(/_/g, " ")}).`);
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Warranty verification failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadBill(file: File) {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await uploadAdminWarrantyBill(selectedReq.id, file);
      setNotice("Warranty bill uploaded.");
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bill upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignTechnician() {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await assignAdminServiceTechnician(selectedReq.id, {
        fulfillment_mode: assignForm.fulfillment_mode,
        employee_id:
          assignForm.fulfillment_mode === "IN_HOUSE_STAFF" && assignForm.employee_id
            ? Number(assignForm.employee_id)
            : null,
        technician_id:
          assignForm.fulfillment_mode === "IN_HOUSE_STAFF" && assignForm.technician_id
            ? Number(assignForm.technician_id)
            : null,
        third_party_vendor_id:
          assignForm.fulfillment_mode === "THIRD_PARTY" && assignForm.third_party_vendor_id
            ? Number(assignForm.third_party_vendor_id)
            : null,
        third_party_provider_name: assignForm.third_party_provider_name,
        third_party_provider_phone: assignForm.third_party_provider_phone,
        third_party_provider_details: assignForm.third_party_provider_details,
        assigned_person_name: assignForm.assigned_person_name,
        assigned_person_phone: assignForm.assigned_person_phone,
        assigned_person_role: assignForm.assigned_person_role,
        engagement_type: assignForm.engagement_type,
        assigned_person_labour_details: assignForm.assigned_person_labour_details,
        technician_labour_cost: assignForm.technician_labour_cost,
        scheduled_date: assignForm.scheduled_date || null,
        save_to_directory: assignForm.save_to_directory,
      });
      setNotice(
        assignForm.fulfillment_mode === "THIRD_PARTY"
          ? "3rd-party service provider assigned and cost updated."
          : "Staff / specialist assigned and labour fee updated."
      );
      await refreshSelected(selectedReq.id);
      if (assignForm.save_to_directory) {
        const techRes = await listAdminServiceTechnicians();
        setTechnicians(techRes.results || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to assign technician / provider.");
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyCatalogDefaults(catalogItemId: number) {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await applyAdminServiceCatalogDefaults(selectedReq.id, {
        service_catalog_item_id: catalogItemId,
        replace_existing: false,
      });
      setNotice("Applied catalog service, raw materials, workforce & initial estimate.");
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not apply catalog service defaults.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEstimateVariance() {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await updateAdminServiceEstimateVariance(selectedReq.id, estimateForm);
      setNotice("Estimate & Over/Under-Estimate variance analysis saved.");
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save estimate / variance.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveServicesAndMaterials(deductStock: boolean) {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await updateAdminServicesAndMaterials(selectedReq.id, {
        service_lines: serviceLines,
        material_lines: materialLines,
        technician_labour_cost: assignForm.technician_labour_cost,
        other_expense_cost: otherExpenseCost,
        deduct_material_stock: deductStock,
      });
      setNotice(
        deductStock
          ? "Services, raw materials saved & inventory stock deducted."
          : "Services, raw materials & profit summary saved."
      );
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save services/materials.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSettleAndPostLedger() {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await settleAdminServiceLedger(selectedReq.id, {
        customer_paid_now: settleForm.customer_paid_now,
        customer_finance_account_id: settleForm.customer_finance_account_id
          ? Number(settleForm.customer_finance_account_id)
          : null,
        customer_payment_method: settleForm.customer_payment_method,
        labour_paid_now: settleForm.labour_paid_now,
        labour_finance_account_id: settleForm.labour_finance_account_id
          ? Number(settleForm.labour_finance_account_id)
          : null,
        deduct_material_stock: settleForm.deduct_material_stock,
        post_to_ledger: settleForm.post_to_ledger,
      });
      setNotice("Service & Warranty settled and posted to Accounting Ledger.");
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post to ledger.");
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusTransition(nextStatus: string) {
    if (!selectedReq) return;
    setBusy(true);
    setError(null);
    try {
      await updateAdminServiceRequestStatus(selectedReq.id, { status: nextStatus });
      setNotice(`Status updated to ${nextStatus.replace(/_/g, " ")}.`);
      await refreshSelected(selectedReq.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTechnician(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = {
        employee_id: newTechForm.employee_id ? Number(newTechForm.employee_id) : null,
        vendor_id: newTechForm.vendor_id ? Number(newTechForm.vendor_id) : null,
        name: newTechForm.name,
        phone: newTechForm.phone,
        alternate_phone: newTechForm.alternate_phone,
        role: newTechForm.role,
        engagement_type: newTechForm.engagement_type,
        default_labour_rate: newTechForm.default_labour_rate,
        hourly_rate: newTechForm.hourly_rate,
        daily_rate: newTechForm.daily_rate,
        monthly_salary: newTechForm.monthly_salary,
        project_rate: newTechForm.project_rate,
        is_worker_staff: newTechForm.engagement_type !== "VENDOR_PARTNER",
        create_employee_profile:
          newTechForm.engagement_type !== "VENDOR_PARTNER" && newTechForm.create_employee_profile,
        create_staff_login:
          newTechForm.engagement_type !== "VENDOR_PARTNER" && newTechForm.create_staff_login,
        username: newTechForm.username,
        temporary_password: newTechForm.temporary_password,
        address: newTechForm.address,
        notes: newTechForm.notes,
      };
      const saved =
        editingTechId !== null
          ? await updateAdminServiceTechnician(editingTechId, payload)
          : await createAdminServiceTechnician(payload);
      const wasEditing = editingTechId !== null;
      resetTechForm();
      await loadAll();
      setNotice(
        saved.temporary_password
          ? `${wasEditing ? "Worker updated" : "Worker added"} & Staff Login ready! Username: @${saved.staff_username} · Temporary Password: ${saved.temporary_password}`
          : saved.staff_username
            ? `${wasEditing ? "Updated" : "Added"} worker connected with Staff Login (@${saved.staff_username}).`
            : wasEditing
              ? "Worker profile updated."
              : "Worker / Labour specialist added to directory."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save worker.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncWorkers() {
    setBusy(true);
    setError(null);
    try {
      const res = await syncAdminServiceWorkerAccounts();
      await loadAll();
      setNotice(
        `Synced ${res.total_workers} worker staff account(s): ${res.created} added, ${res.updated} updated.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sync worker staff accounts.");
    } finally {
      setBusy(false);
    }
  }

  async function handleQuickCreateStaffLogin(tech: ServiceTechnician) {
    setBusy(true);
    setError(null);
    try {
      const updated = await updateAdminServiceTechnician(tech.id, {
        create_employee_profile: true,
        create_staff_login: true,
      });
      await loadAll();
      setNotice(
        updated.temporary_password
          ? `Staff login created for ${updated.name}! Username: @${updated.staff_username} · Password: ${updated.temporary_password}`
          : `Connected Staff Login @${updated.staff_username} for ${updated.name}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create staff login.");
    } finally {
      setBusy(false);
    }
  }

  async function handleLegacyApprove(claimId: number) {
    setBusy(true);
    try {
      await apiFetch(apiPaths.warranty.approveClaim(claimId), {
        method: "POST",
        body: JSON.stringify({ remedy: "FREE_REPAIR", cost_labor: 0, cost_parts: 0, cost_travel: 0 }),
      });
      setNotice(`Legacy warranty claim #${claimId} approved.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve legacy claim.");
    } finally {
      setBusy(false);
    }
  }

  const summary = listData?.summary;

  return (
    <ERPPageShell
      eyebrow="Global Service & Warranty"
      title="Warranty & Add-On Service Control Center"
      subtitle="Verify warranty bills for free service, register walk-in or customer requests, hire engineers/technicians/carpenters/polish men, allocate raw materials, and post service profit to the accounting ledger."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Service Desk", href: "/admin/service-desk" },
        { label: "Warranty & Add-On Services" },
      ]}
      actions={[
        { href: "/admin/maintenance", label: "Stock & Asset Maintenance", variant: "secondary" },
        { href: "/admin/warranty/service-schedule", label: "Service Schedule", variant: "secondary" },
        { href: "/admin/inventory/service-catalog", label: "Service Catalog", variant: "secondary" },
      ]}
      headerMode="erp"
    >
      <div className="space-y-5">
        {/* Global KPI Strip */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="text-[11px] font-semibold uppercase text-muted-foreground">Total Requests</div>
            <div className="mt-1 text-xl font-bold">{summary?.total_requests ?? 0}</div>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 dark:border-amber-900 dark:bg-amber-950/20">
            <div className="text-[11px] font-semibold uppercase text-amber-700 dark:text-amber-300">
              Bill Verify Pending
            </div>
            <div className="mt-1 text-xl font-bold text-amber-800 dark:text-amber-200">
              {summary?.pending_verification ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3.5 dark:border-blue-900 dark:bg-blue-950/20">
            <div className="text-[11px] font-semibold uppercase text-blue-700 dark:text-blue-300">Active Jobs</div>
            <div className="mt-1 text-xl font-bold text-blue-800 dark:text-blue-200">
              {summary?.active_jobs ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="text-[11px] font-semibold uppercase text-muted-foreground">Service Revenue</div>
            <div className="mt-1 text-xl font-bold tabular-nums">{fmtMoney(summary?.total_service_charge)}</div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5">
            <div className="text-[11px] font-semibold uppercase text-muted-foreground">
              Labour + Materials
            </div>
            <div className="mt-1 text-xl font-bold tabular-nums text-rose-600">
              {fmtMoney(
                Number(summary?.total_labour_cost || 0) + Number(summary?.total_material_cost || 0)
              )}
            </div>
          </div>
          <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-3.5 dark:border-emerald-800 dark:bg-emerald-950/20">
            <div className="text-[11px] font-semibold uppercase text-emerald-700 dark:text-emerald-300">
              Net Service Profit
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
              {fmtMoney(summary?.total_net_profit)}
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

        {/* Tab Bar + Primary CTA */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex flex-wrap gap-2">
            {[
              { key: "requests", label: "Service & Warranty Requests", icon: Wrench },
              { key: "technicians", label: `Workers & Labour Staff (${technicians.length})`, icon: Users },
              { key: "ledger", label: "Service Ledger & Profit", icon: IndianRupee },
              { key: "legacy", label: `Subscription Claims (${legacyClaims.length})`, icon: ShieldCheck },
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
                      : "border border-border bg-card text-foreground hover:bg-muted"
                  }`}
                >
                  <Icon className="size-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void loadAll()} className={BTN_GHOST} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
            <button type="button" onClick={() => setShowCreateModal(true)} className={BTN_PRIMARY}>
              <Plus className="size-3.5" /> Register Service Request
            </button>
          </div>
        </div>

        {/* TAB 1: REQUESTS WORKBENCH */}
        {activeTab === "requests" ? (
          <div className="space-y-4">
            {/* Search & Filters */}
            <div className="grid gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-4">
              <div className="sm:col-span-2 flex items-center gap-2">
                <input
                  className={INP}
                  placeholder="Search SRV #, customer name, phone, product, technician..."
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void loadAll();
                  }}
                />
                <button type="button" onClick={() => void loadAll()} className={BTN_GHOST}>
                  <Search className="size-3.5" /> Search
                </button>
              </div>
              <select className={SEL} value={modeFilter} onChange={(e) => setModeFilter(e.target.value)}>
                <option value="ALL">All Service Modes</option>
                <option value="WARRANTY_FREE">In-Warranty (Free)</option>
                <option value="ADDON_AFTER_WARRANTY">Add-On (After Warranty)</option>
                <option value="OUT_OF_WARRANTY_PAID">Without Warranty (Paid)</option>
              </select>
              <select className={SEL} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="ALL">All Statuses</option>
                <option value="BILL_VERIFICATION_PENDING">Bill Verification Pending</option>
                <option value="WARRANTY_APPROVED_FREE">Warranty Approved (Free)</option>
                <option value="SUBMITTED">Submitted</option>
                <option value="ESTIMATED">Estimated</option>
                <option value="TECHNICIAN_ASSIGNED">Technician Assigned</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="COMPLETED">Completed</option>
                <option value="SETTLED_ON_LEDGER">Settled on Ledger</option>
              </select>
            </div>

            <div className="grid gap-4 lg:grid-cols-12">
              {/* Left List */}
              <div className="lg:col-span-5 space-y-2 max-h-[820px] overflow-y-auto pr-1">
                {loading && !listData ? (
                  <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
                    Loading service requests...
                  </div>
                ) : (listData?.results?.length ?? 0) === 0 ? (
                  <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
                    No service or warranty requests found. Click &ldquo;Register Service Request&rdquo; to create one.
                  </div>
                ) : (
                  listData!.results.map((req) => {
                    const isSelected = selectedReq?.id === req.id;
                    return (
                      <button
                        key={req.id}
                        type="button"
                        onClick={() => syncInspectorFromRequest(req, options)}
                        className={`w-full rounded-xl border p-3.5 text-left transition ${
                          isSelected
                            ? "border-primary bg-primary/5 ring-2 ring-primary/20"
                            : "border-border bg-card hover:border-primary/40"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-primary">{req.request_no}</span>
                              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium">
                                {req.is_registered_customer ? "Registered" : "Walk-In"}
                              </span>
                              {req.is_free_warranty_service ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                                  FREE WARRANTY
                                </span>
                              ) : (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                  CHARGEABLE
                                </span>
                              )}
                            </div>
                            <div className="mt-1 truncate text-sm font-bold text-foreground">
                              {req.issue_title}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {req.customer_name} · {req.customer_phone}
                              {req.product_name ? ` · ${req.product_name}` : ""}
                            </div>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              STATUS_BADGE[req.status] || "bg-muted text-muted-foreground"
                            }`}
                          >
                            {req.status.replace(/_/g, " ")}
                          </span>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs">
                          <span className="text-muted-foreground">
                            {req.assigned_person_name
                              ? `${req.assigned_person_role?.replace(/_/g, " ")}: ${req.assigned_person_name}`
                              : "Unassigned"}
                          </span>
                          <div className="flex items-center gap-3 tabular-nums">
                            <span>Chg: {fmtMoney(req.total_service_charge)}</span>
                            <span
                              className={`font-bold ${
                                Number(req.net_service_profit || 0) >= 0
                                  ? "text-emerald-700"
                                  : "text-rose-600"
                              }`}
                            >
                              Profit: {fmtMoney(req.net_service_profit)}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Right Workbench Inspector */}
              <div className="lg:col-span-7">
                {!selectedReq ? (
                  <div className="rounded-xl border border-dashed border-border bg-card p-12 text-center text-sm text-muted-foreground">
                    Select a service or warranty request on the left to inspect bill, assign technician/carpenter/polish man, add services &amp; raw materials, and post to ledger.
                  </div>
                ) : (
                  <div className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs">
                    {/* Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-extrabold text-primary">
                            {selectedReq.request_no}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              STATUS_BADGE[selectedReq.status] || "bg-muted"
                            }`}
                          >
                            {selectedReq.status_label}
                          </span>
                          {selectedReq.ledger_posted ? (
                            <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                              LEDGER POSTED {selectedReq.journal_entry_no ? `(${selectedReq.journal_entry_no})` : ""}
                            </span>
                          ) : null}
                        </div>
                        <h3 className="mt-1 text-base font-bold text-foreground">{selectedReq.issue_title}</h3>
                        <p className="text-xs text-muted-foreground">
                          {selectedReq.customer_name} · {selectedReq.customer_phone}
                          {selectedReq.customer_address ? ` · ${selectedReq.customer_address}` : ""}
                        </p>
                        {selectedReq.product_name ? (
                          <p className="mt-0.5 text-xs text-foreground">
                            Product: <strong>{selectedReq.product_name}</strong>
                            {selectedReq.invoice_number_input ? ` · Bill #: ${selectedReq.invoice_number_input}` : ""}
                            {selectedReq.serial_number ? ` · Serial: ${selectedReq.serial_number}` : ""}
                          </p>
                        ) : null}
                        {selectedReq.issue_description ? (
                          <p className="mt-2 rounded-lg bg-muted/40 p-2.5 text-xs text-foreground whitespace-pre-wrap">
                            {selectedReq.issue_description}
                          </p>
                        ) : null}
                        <CustomerPostureToggle customerId={selectedReq.customer_id} />
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openServiceDocumentPdf(selectedReq.id, "PROFORMA")}
                          className={BTN_GHOST}
                          title="Generate / Print Service Proforma (Customer Estimate)"
                        >
                          <FileText className="size-3.5 text-indigo-600" /> Service Proforma
                        </button>
                        <button
                          type="button"
                          onClick={() => void openServiceDocumentPdf(selectedReq.id, "INVOICE")}
                          className={BTN_GHOST}
                          title="Generate / Print Service Invoice for Customer"
                        >
                          <Printer className="size-3.5 text-emerald-600" /> Service Invoice
                        </button>
                        <button
                          type="button"
                          onClick={() => void openServiceDocumentPdf(selectedReq.id, "BUSINESS_SHEET")}
                          className={BTN_GHOST}
                          title="Internal Business Sheet (Workforce Labour, Raw Materials Cost & Variance)"
                        >
                          <Scale className="size-3.5 text-amber-600" /> Business Sheet
                        </button>
                        {selectedReq.status !== "IN_PROGRESS" &&
                        selectedReq.status !== "COMPLETED" &&
                        selectedReq.status !== "SETTLED_ON_LEDGER" &&
                        selectedReq.status !== "CANCELLED" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleStatusTransition("IN_PROGRESS")}
                            className={BTN_GHOST}
                          >
                            Start Work
                          </button>
                        ) : null}
                        {selectedReq.status !== "COMPLETED" &&
                        selectedReq.status !== "SETTLED_ON_LEDGER" &&
                        selectedReq.status !== "CANCELLED" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleStatusTransition("COMPLETED")}
                            className={BTN_GHOST}
                          >
                            <CheckCircle2 className="size-3.5 text-emerald-600" /> Mark Completed
                          </button>
                        ) : null}
                        {!selectedReq.ledger_posted &&
                        Number(selectedReq.customer_paid_amount || 0) === 0 &&
                        Number(selectedReq.labour_paid_amount || 0) === 0 &&
                        selectedReq.status !== "CANCELLED" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleStatusTransition("CANCELLED")}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {/* 1. Warranty Bill Verification */}
                    <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
                          <ShieldCheck className="size-4 text-emerald-600" /> Warranty Bill &amp; Free Service Verification
                        </div>
                        <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] font-semibold">
                          {selectedReq.warranty_verification_status_label || selectedReq.warranty_verification_status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {selectedReq.has_warranty_bill ? (
                          <button
                            type="button"
                            onClick={() =>
                              void openAuthenticatedBillFile(
                                apiPaths.warranty.adminServiceWarrantyBill(selectedReq.id),
                                selectedReq.warranty_bill_name || "warranty-bill"
                              )
                            }
                            className={BTN_GHOST}
                          >
                            <ExternalLink className="size-3.5" /> Inspect Bill ({selectedReq.warranty_bill_name || "View"})
                          </button>
                        ) : (
                          <span className="text-xs text-muted-foreground">No bill uploaded yet.</span>
                        )}

                        <label className={`${BTN_GHOST} cursor-pointer`}>
                          Upload / Replace Bill
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadBill(f);
                            }}
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <input
                          className={`${INP} w-full flex-1 min-w-0 sm:min-w-[200px]`}
                          placeholder="Verification note (e.g. Verified Invoice #104, within 12-month warranty)"
                          value={verifyNotes}
                          onChange={(e) => setVerifyNotes(e.target.value)}
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleVerifyWarranty("APPROVE_FREE")}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Verify &amp; Approve Free Service
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleVerifyWarranty("REJECT_CONVERT_PAID")}
                          className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                        >
                          Make Chargeable
                        </button>
                      </div>
                    </div>

                    {/* 2. Assign Staff / Technician OR 3rd-Party Service Provider */}
                    <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
                          <Hammer className="size-4 text-primary" /> Workforce Staff / Specialist OR 3rd-Party Provider
                        </div>
                        <div className="flex gap-1 rounded-lg border border-border bg-background p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setAssignForm((p) => ({ ...p, fulfillment_mode: "IN_HOUSE_STAFF" }))}
                            className={`rounded px-2.5 py-1 font-semibold transition ${
                              assignForm.fulfillment_mode === "IN_HOUSE_STAFF"
                                ? "bg-primary text-primary-foreground"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            Worker / Labour Staff
                          </button>
                          <button
                            type="button"
                            onClick={() => setAssignForm((p) => ({ ...p, fulfillment_mode: "THIRD_PARTY" }))}
                            className={`rounded px-2.5 py-1 font-semibold transition ${
                              assignForm.fulfillment_mode === "THIRD_PARTY"
                                ? "bg-amber-600 text-white"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            3rd-Party Service (No Staff Needed)
                          </button>
                        </div>
                      </div>

                      {assignForm.fulfillment_mode === "THIRD_PARTY" ? (
                        <div className="space-y-2.5 rounded-lg border border-amber-200 bg-amber-50/40 dark:border-amber-900 dark:bg-amber-950/20 p-3">
                          <div className="text-[11px] font-medium text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                            <Building2 className="size-3.5" /> 3rd-Party Service: No internal staff attached needed — enter 3rd-party provider details only.
                          </div>
                          <div className="grid gap-2.5 sm:grid-cols-3">
                            <div>
                              <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                                Link Vendor (Optional)
                              </label>
                              <select
                                className={SEL}
                                value={assignForm.third_party_vendor_id}
                                onChange={(e) => {
                                  const vid = e.target.value;
                                  const v = (options?.vendors || []).find((x) => String(x.id) === vid);
                                  setAssignForm((p) => ({
                                    ...p,
                                    third_party_vendor_id: vid,
                                    third_party_provider_name: v ? v.name : p.third_party_provider_name,
                                    third_party_provider_phone: v ? v.phone : p.third_party_provider_phone,
                                    third_party_provider_details:
                                      v && !p.third_party_provider_details ? v.address : p.third_party_provider_details,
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
                              <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                                3rd-Party Provider Name *
                              </label>
                              <input
                                className={INP}
                                placeholder="e.g. Maa Kali Service Agency"
                                value={assignForm.third_party_provider_name}
                                onChange={(e) =>
                                  setAssignForm((p) => ({ ...p, third_party_provider_name: e.target.value }))
                                }
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                                3rd-Party Phone *
                              </label>
                              <input
                                className={INP}
                                placeholder="10-digit mobile"
                                value={assignForm.third_party_provider_phone}
                                onChange={(e) =>
                                  setAssignForm((p) => ({ ...p, third_party_provider_phone: e.target.value }))
                                }
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                                Scheduled Visit Date
                              </label>
                              <input
                                type="date"
                                className={INP}
                                value={assignForm.scheduled_date}
                                onChange={(e) =>
                                  setAssignForm((p) => ({ ...p, scheduled_date: e.target.value }))
                                }
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                                3rd-Party Provider Charge (₹)
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                className={INP}
                                value={assignForm.technician_labour_cost}
                                onChange={(e) =>
                                  setAssignForm((p) => ({ ...p, technician_labour_cost: e.target.value }))
                                }
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                                Provider Details / Notes
                              </label>
                              <input
                                className={INP}
                                placeholder="Agency contact / service terms"
                                value={assignForm.third_party_provider_details}
                                onChange={(e) =>
                                  setAssignForm((p) => ({ ...p, third_party_provider_details: e.target.value }))
                                }
                              />
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="grid gap-2.5 sm:grid-cols-3">
                          <div className="sm:col-span-2">
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Pick Worker / Labour Staff Account or Specialist
                            </label>
                            <select
                              className={SEL}
                              value={
                                assignForm.employee_id
                                  ? `emp:${assignForm.employee_id}`
                                  : assignForm.technician_id
                                    ? `tech:${assignForm.technician_id}`
                                    : ""
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val.startsWith("emp:")) {
                                  const eid = val.slice(4);
                                  const emp = (options?.employees || []).find((x) => String(x.id) === eid);
                                  const empRate =
                                    emp && Number(emp.piece_rate_amount || emp.daily_wage_rate || emp.hourly_wage_rate || 0) > 0
                                      ? String(emp.piece_rate_amount || emp.daily_wage_rate || emp.hourly_wage_rate)
                                      : assignForm.technician_labour_cost;
                                  const empEng =
                                    emp?.employment_type === "HOURLY"
                                      ? "HOURLY_WAGE"
                                      : emp?.employment_type === "DAILY_WAGE"
                                        ? "DAILY_WAGE"
                                        : emp?.employment_type === "PIECE_RATE"
                                          ? "PROJECT_WORK"
                                          : emp?.employment_type === "TEMPORARY"
                                            ? "FREELANCE"
                                            : "MONTHLY_LABOUR";
                                  setAssignForm((prev) => ({
                                    ...prev,
                                    employee_id: eid,
                                    technician_id: "",
                                    assigned_person_name: emp ? emp.name : prev.assigned_person_name,
                                    assigned_person_phone: emp ? emp.phone : prev.assigned_person_phone,
                                    assigned_person_role: emp?.designation || "TECHNICIAN",
                                    engagement_type: empEng,
                                    technician_labour_cost:
                                      Number(prev.technician_labour_cost) === 0 ? empRate : prev.technician_labour_cost,
                                  }));
                                } else if (val.startsWith("tech:")) {
                                  const tid = val.slice(5);
                                  const t = technicians.find((x) => String(x.id) === tid);
                                  setAssignForm((prev) => ({
                                    ...prev,
                                    employee_id: "",
                                    technician_id: tid,
                                    assigned_person_name: t ? t.name : prev.assigned_person_name,
                                    assigned_person_phone: t ? t.phone : prev.assigned_person_phone,
                                    assigned_person_role: t ? t.role : prev.assigned_person_role,
                                    engagement_type: t ? t.engagement_type : prev.engagement_type,
                                    technician_labour_cost:
                                      t && Number(prev.technician_labour_cost) === 0
                                        ? t.default_labour_rate
                                        : prev.technician_labour_cost,
                                  }));
                                } else {
                                  setAssignForm((prev) => ({ ...prev, employee_id: "", technician_id: "" }));
                                }
                              }}
                            >
                              <option value="">-- Enter Worker Manually / Hire External --</option>
                              {(options?.employees || []).length > 0 ? (
                                <optgroup label="Worker &amp; Labour Staff Accounts">
                                  {(options?.employees || []).map((emp) => (
                                    <option key={`emp-${emp.id}`} value={`emp:${emp.id}`}>
                                      [{emp.employment_type_label || "Worker"}] {emp.name} ({emp.designation || emp.employee_code}) · {emp.phone || "No Phone"}{emp.staff_username ? ` · @${emp.staff_username}` : ""}
                                    </option>
                                  ))}
                                </optgroup>
                              ) : null}
                              <optgroup label="Service Workers &amp; Freelance Specialists">
                                {technicians.map((t) => (
                                  <option key={`tech-${t.id}`} value={`tech:${t.id}`}>
                                    {t.name} ({t.role_label} · {t.engagement_type_label}) · {t.phone}{t.staff_username ? ` · @${t.staff_username}` : ""} · Std ₹{t.default_labour_rate}
                                  </option>
                                ))}
                              </optgroup>
                            </select>
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Scheduled Visit Date
                            </label>
                            <input
                              type="date"
                              className={INP}
                              value={assignForm.scheduled_date}
                              onChange={(e) =>
                                setAssignForm((p) => ({ ...p, scheduled_date: e.target.value }))
                              }
                            />
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Person Name *
                            </label>
                            <input
                              className={INP}
                              placeholder="e.g. Ramesh Mistri"
                              value={assignForm.assigned_person_name}
                              onChange={(e) =>
                                setAssignForm((p) => ({ ...p, assigned_person_name: e.target.value }))
                              }
                            />
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Labour / Phone Number *
                            </label>
                            <input
                              className={INP}
                              placeholder="10-digit mobile"
                              value={assignForm.assigned_person_phone}
                              onChange={(e) =>
                                setAssignForm((p) => ({ ...p, assigned_person_phone: e.target.value }))
                              }
                            />
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Role / Trade *
                            </label>
                            <select
                              className={SEL}
                              value={assignForm.assigned_person_role}
                              onChange={(e) =>
                                setAssignForm((p) => ({ ...p, assigned_person_role: e.target.value }))
                              }
                            >
                              {(options?.roles || []).map((r) => (
                                <option key={r.value} value={r.value}>
                                  {r.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Workforce / Labour Cost (₹)
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className={INP}
                              value={assignForm.technician_labour_cost}
                              onChange={(e) =>
                                setAssignForm((p) => ({ ...p, technician_labour_cost: e.target.value }))
                              }
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Labour Details / Contract Notes
                            </label>
                            <input
                              className={INP}
                              placeholder="ID / skill / agreed labour terms / visit instructions"
                              value={assignForm.assigned_person_labour_details}
                              onChange={(e) =>
                                setAssignForm((p) => ({
                                  ...p,
                                  assigned_person_labour_details: e.target.value,
                                }))
                              }
                            />
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {assignForm.fulfillment_mode === "IN_HOUSE_STAFF" &&
                        !assignForm.technician_id &&
                        !assignForm.employee_id ? (
                          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                            <input
                              type="checkbox"
                              checked={assignForm.save_to_directory}
                              onChange={(e) =>
                                setAssignForm((p) => ({ ...p, save_to_directory: e.target.checked }))
                              }
                            />
                            Save this person to Specialist Directory
                          </label>
                        ) : (
                          <span />
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleAssignTechnician()}
                          className={BTN_PRIMARY}
                        >
                          <UserPlus className="size-3.5" />
                          {assignForm.fulfillment_mode === "THIRD_PARTY"
                            ? "Assign 3rd-Party Provider & Charge"
                            : "Assign Staff / Specialist & Labour Cost"}
                        </button>
                      </div>
                    </div>

                    {/* 3. Services & Charges + Raw Materials */}
                    <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
                          <Wrench className="size-4 text-primary" /> Services &amp; Charges
                          {selectedReq.is_free_warranty_service ? (
                            <span className="ml-1 rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                              FREE UNDER WARRANTY (₹0 Customer Charge)
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={selectedReq.ledger_posted}
                          onClick={() =>
                            setServiceLines((prev) => [
                              ...prev,
                              {
                                service_catalog_item_id: null,
                                service_name: "",
                                service_type: "REPAIR",
                                quantity: "1.000",
                                unit_charge: selectedReq.is_free_warranty_service ? "0.00" : "500.00",
                              },
                            ])
                          }
                          className={BTN_GHOST}
                        >
                          <Plus className="size-3.5" /> Add Service
                        </button>
                      </div>

                      {serviceLines.map((line, idx) => (
                        <div key={idx} className="grid gap-2 rounded-lg border border-border bg-card p-2.5 sm:grid-cols-12 items-center">
                          <div className="sm:col-span-4">
                            <select
                              className={SEL}
                              disabled={selectedReq.ledger_posted}
                              value={line.service_catalog_item_id ? String(line.service_catalog_item_id) : ""}
                              onChange={(e) => {
                                const cid = e.target.value ? Number(e.target.value) : null;
                                const cat = options?.service_catalog.find((c) => c.id === cid);
                                setServiceLines((prev) =>
                                  prev.map((row, i) =>
                                    i === idx
                                      ? {
                                          ...row,
                                          service_catalog_item_id: cid,
                                          service_name: cat ? cat.name : row.service_name,
                                          service_type: cat ? cat.service_type : row.service_type,
                                          unit_charge: selectedReq.is_free_warranty_service
                                            ? "0.00"
                                            : cat
                                              ? cat.standard_price
                                              : row.unit_charge,
                                          tax_rate_percent: selectedReq.is_free_warranty_service
                                            ? "0.00"
                                            : cat
                                              ? cat.tax_rate_percent
                                              : row.tax_rate_percent,
                                        }
                                      : row
                                  )
                                );
                                if (cat?.default_materials && cat.default_materials.length > 0) {
                                  setMaterialLines((prev) => {
                                    const existingNames = new Set(
                                      prev.map((m) => m.material_name.trim().toLowerCase())
                                    );
                                    const additions = cat.default_materials!
                                      .filter((dm) => !existingNames.has(dm.material_name.trim().toLowerCase()))
                                      .map((dm) => ({
                                        inventory_item_id: dm.inventory_item_id ?? null,
                                        material_name: dm.material_name,
                                        unit_of_measure: dm.unit_of_measure || "PCS",
                                        quantity: dm.default_quantity || "1.000",
                                        unit_cost: dm.estimated_unit_cost || "0.00",
                                        stock_location_id: options?.stock_locations?.[0]?.id ?? null,
                                        is_billable_to_customer:
                                          Boolean(dm.is_billable_to_customer) &&
                                          !selectedReq.is_free_warranty_service,
                                        customer_charge_amount: selectedReq.is_free_warranty_service
                                          ? "0.00"
                                          : dm.customer_charge_amount || "0.00",
                                      }));
                                    return additions.length > 0 ? [...prev, ...additions] : prev;
                                  });
                                }
                              }}
                            >
                              <option value="">Custom Service</option>
                              {(options?.service_catalog || []).map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name} (₹{c.standard_price})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-4">
                            <input
                              className={INP}
                              disabled={selectedReq.ledger_posted}
                              placeholder="Service description (e.g. Teak Polish)"
                              value={line.service_name}
                              onChange={(e) =>
                                setServiceLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, service_name: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-1">
                            <input
                              type="number"
                              min="0.001"
                              step="0.01"
                              disabled={selectedReq.ledger_posted}
                              className={INP}
                              value={line.quantity}
                              onChange={(e) =>
                                setServiceLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              disabled={selectedReq.ledger_posted || selectedReq.is_free_warranty_service}
                              className={INP}
                              value={selectedReq.is_free_warranty_service ? "0.00" : line.unit_charge}
                              onChange={(e) =>
                                setServiceLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, unit_charge: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-1 text-right">
                            <button
                              type="button"
                              disabled={selectedReq.ledger_posted}
                              onClick={() => setServiceLines((prev) => prev.filter((_, i) => i !== idx))}
                              className="p-1 text-red-600 hover:bg-red-50 rounded"
                              title="Remove service"
                            >
                              <Trash2 className="size-4" />
                            </button>
                          </div>
                        </div>
                      ))}

                      {/* Raw Materials Needed */}
                      <div className="flex items-center justify-between pt-2 border-t border-border">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
                          <Package className="size-4 text-amber-600" /> Raw Materials &amp; Hardware Needed
                        </div>
                        <button
                          type="button"
                          disabled={selectedReq.ledger_posted}
                          onClick={() =>
                            setMaterialLines((prev) => [
                              ...prev,
                              {
                                inventory_item_id: null,
                                material_name: "",
                                unit_of_measure: "PCS",
                                quantity: "1.000",
                                unit_cost: "0.00",
                                stock_location_id: options?.stock_locations?.[0]?.id ?? null,
                                is_billable_to_customer: false,
                                customer_charge_amount: "0.00",
                              },
                            ])
                          }
                          className={BTN_GHOST}
                        >
                          <Plus className="size-3.5" /> Add Raw Material
                        </button>
                      </div>

                      {materialLines.map((mat, idx) => (
                        <div key={idx} className="grid gap-2 rounded-lg border border-border bg-card p-2.5 sm:grid-cols-12 items-center">
                          <div className="sm:col-span-4">
                            <select
                              className={SEL}
                              disabled={mat.stock_deducted || selectedReq.ledger_posted}
                              value={mat.inventory_item_id ? String(mat.inventory_item_id) : ""}
                              onChange={(e) => {
                                const iid = e.target.value ? Number(e.target.value) : null;
                                const inv = options?.raw_materials.find((x) => x.id === iid);
                                setMaterialLines((prev) =>
                                  prev.map((row, i) =>
                                    i === idx
                                      ? {
                                          ...row,
                                          inventory_item_id: iid,
                                          material_name: inv ? inv.name : row.material_name,
                                          unit_of_measure: inv ? inv.unit_of_measure : row.unit_of_measure,
                                          unit_cost: inv ? inv.unit_cost : row.unit_cost,
                                          stock_location_id:
                                            inv?.default_stock_location_id ??
                                            options?.stock_locations?.[0]?.id ??
                                            null,
                                        }
                                      : row
                                  )
                                );
                              }}
                            >
                              <option value="">Custom Material (Non-Stock)</option>
                              {(options?.raw_materials || []).map((rm) => (
                                <option key={rm.id} value={rm.id}>
                                  [{rm.stock_item_type}] {rm.name} (Stock: {rm.current_stock} {rm.unit_of_measure})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-3">
                            <input
                              className={INP}
                              disabled={mat.stock_deducted || selectedReq.ledger_posted}
                              placeholder="Material name (Polish, Wood, Hinge)"
                              value={mat.material_name}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, material_name: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <input
                              type="number"
                              min="0.001"
                              step="0.01"
                              disabled={mat.stock_deducted || selectedReq.ledger_posted}
                              className={INP}
                              placeholder="Qty"
                              value={mat.quantity}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              disabled={mat.stock_deducted || selectedReq.ledger_posted}
                              className={INP}
                              placeholder="Unit Cost"
                              value={mat.unit_cost}
                              onChange={(e) =>
                                setMaterialLines((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, unit_cost: e.target.value } : r))
                                )
                              }
                            />
                          </div>
                          <div className="sm:col-span-1 text-right">
                            {mat.stock_deducted ? (
                              <span className="text-[10px] font-bold text-emerald-700">Stock Out</span>
                            ) : (
                              <button
                                type="button"
                                disabled={selectedReq.ledger_posted}
                                onClick={() => setMaterialLines((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1 text-red-600 hover:bg-red-50 rounded"
                              >
                                <Trash2 className="size-4" />
                              </button>
                            )}
                          </div>
                          <div className="sm:col-span-12 flex flex-wrap items-center gap-3 border-t border-border/50 pt-2 text-xs">
                            {mat.inventory_item_id ? (
                              <label className="flex items-center gap-1.5 text-muted-foreground">
                                <span>Store/Location:</span>
                                <select
                                  className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                                  disabled={mat.stock_deducted || selectedReq.ledger_posted}
                                  value={mat.stock_location_id ? String(mat.stock_location_id) : ""}
                                  onChange={(e) => {
                                    const lid = e.target.value ? Number(e.target.value) : null;
                                    setMaterialLines((prev) =>
                                      prev.map((r, i) => (i === idx ? { ...r, stock_location_id: lid } : r))
                                    );
                                  }}
                                >
                                  {(options?.stock_locations || []).map((loc) => (
                                    <option key={loc.id} value={loc.id}>
                                      {loc.name} ({loc.code})
                                    </option>
                                  ))}
                                </select>
                              </label>
                            ) : null}
                            {!selectedReq.is_free_warranty_service ? (
                              <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                                <input
                                  type="checkbox"
                                  disabled={selectedReq.ledger_posted}
                                  checked={Boolean(mat.is_billable_to_customer)}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setMaterialLines((prev) =>
                                      prev.map((r, i) =>
                                        i === idx
                                          ? {
                                              ...r,
                                              is_billable_to_customer: checked,
                                              customer_charge_amount: checked
                                                ? r.customer_charge_amount && Number(r.customer_charge_amount) > 0
                                                  ? r.customer_charge_amount
                                                  : (
                                                      Number(r.quantity || 1) * Number(r.unit_cost || 0)
                                                    ).toFixed(2)
                                                : "0.00",
                                            }
                                          : r
                                      )
                                    );
                                  }}
                                />
                                <span>Bill Material to Customer?</span>
                              </label>
                            ) : null}
                            {mat.is_billable_to_customer && !selectedReq.is_free_warranty_service ? (
                              <label className="flex items-center gap-1.5 text-muted-foreground">
                                <span>Customer Charge (₹):</span>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  disabled={selectedReq.ledger_posted}
                                  className="w-24 rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                                  value={mat.customer_charge_amount || "0.00"}
                                  onChange={(e) =>
                                    setMaterialLines((prev) =>
                                      prev.map((r, i) =>
                                        i === idx ? { ...r, customer_charge_amount: e.target.value } : r
                                      )
                                    )
                                  }
                                />
                              </label>
                            ) : null}
                          </div>
                        </div>
                      ))}

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-muted-foreground">Other Expense (₹):</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={selectedReq.ledger_posted}
                            className="w-28 rounded-lg border border-border bg-background px-2 py-1 text-xs"
                            value={otherExpenseCost}
                            onChange={(e) => setOtherExpenseCost(e.target.value)}
                          />
                        </div>
                        {!selectedReq.ledger_posted ? (
                          <div className="flex flex-wrap gap-2">
                            {serviceLines.some((l) => l.service_catalog_item_id) ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  const firstCatId = serviceLines.find((l) => l.service_catalog_item_id)?.service_catalog_item_id;
                                  if (firstCatId) void handleApplyCatalogDefaults(firstCatId);
                                }}
                                className={BTN_GHOST}
                                title="Pull attached raw materials, workforce & initial estimate from the selected Service Catalog item"
                              >
                                Apply Catalog Defaults
                              </button>
                            ) : null}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleSaveServicesAndMaterials(false)}
                              className={BTN_GHOST}
                            >
                              Save Services &amp; Materials
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleSaveServicesAndMaterials(true)}
                              className={BTN_PRIMARY}
                            >
                              Save &amp; Deduct Stock
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {/* 3B. Estimate Cost Setup & Over/Under-Estimate Variance Management */}
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5 dark:border-indigo-900 dark:bg-indigo-950/20 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-indigo-950 dark:text-indigo-200">
                          <Scale className="size-4 text-indigo-600" /> Estimate Setup &amp; Over / Under-Estimate Variance
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                              selectedReq.estimate_variance_status === "UNDER_ESTIMATED"
                                ? "bg-rose-100 text-rose-800"
                                : selectedReq.estimate_variance_status === "OVER_ESTIMATED"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : selectedReq.estimate_variance_status === "ON_ESTIMATE"
                                    ? "bg-blue-100 text-blue-800"
                                    : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {selectedReq.estimate_variance_status_label || "Not Estimated"}
                            {selectedReq.estimate_variance_status &&
                            selectedReq.estimate_variance_status !== "NOT_ESTIMATED"
                              ? ` (${Number(selectedReq.estimate_variance_amount || 0) >= 0 ? "+" : ""}${fmtMoney(selectedReq.estimate_variance_amount)})`
                              : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setEstimateForm((p) => ({
                                ...p,
                                estimated_customer_charge: liveTotals.totalCharge.toFixed(2),
                                estimated_labour_cost: liveTotals.labourCost.toFixed(2),
                                estimated_material_cost: liveTotals.matCost.toFixed(2),
                                estimated_other_cost: liveTotals.otherCost.toFixed(2),
                              }))
                            }
                            className={BTN_GHOST}
                          >
                            Copy Current as Estimate
                          </button>
                        </div>
                      </div>

                      <div className="grid gap-2.5 sm:grid-cols-4 text-xs">
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                            Est. Customer Charge (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={estimateForm.estimate_locked}
                            className={INP}
                            value={estimateForm.estimated_customer_charge}
                            onChange={(e) =>
                              setEstimateForm((p) => ({ ...p, estimated_customer_charge: e.target.value }))
                            }
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                            Est. Workforce Labour (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={estimateForm.estimate_locked}
                            className={INP}
                            value={estimateForm.estimated_labour_cost}
                            onChange={(e) =>
                              setEstimateForm((p) => ({ ...p, estimated_labour_cost: e.target.value }))
                            }
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                            Est. Raw Materials (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={estimateForm.estimate_locked}
                            className={INP}
                            value={estimateForm.estimated_material_cost}
                            onChange={(e) =>
                              setEstimateForm((p) => ({ ...p, estimated_material_cost: e.target.value }))
                            }
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                            Est. Other Expense (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            disabled={estimateForm.estimate_locked}
                            className={INP}
                            value={estimateForm.estimated_other_cost}
                            onChange={(e) =>
                              setEstimateForm((p) => ({ ...p, estimated_other_cost: e.target.value }))
                            }
                          />
                        </div>
                      </div>

                      {/* Side-by-side Est vs Actual summary */}
                      <div className="overflow-x-auto rounded-lg border border-border bg-card">
                        <table className="min-w-full divide-y divide-border text-xs">
                          <thead className="bg-muted/40 text-left text-[11px] uppercase text-muted-foreground">
                            <tr>
                              <th className="px-3 py-2">Cost Head</th>
                              <th className="px-3 py-2 text-right">Estimated</th>
                              <th className="px-3 py-2 text-right">Actual</th>
                              <th className="px-3 py-2 text-right">Variance (Act - Est)</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border tabular-nums">
                            {[
                              {
                                label: "Workforce / 3rd-Party Labour",
                                est: Number(estimateForm.estimated_labour_cost || 0),
                                act: Number(estimateForm.actual_labour_cost || liveTotals.labourCost),
                              },
                              {
                                label: "Raw Materials Cost",
                                est: Number(estimateForm.estimated_material_cost || 0),
                                act: liveTotals.matCost,
                              },
                              {
                                label: "Other Expense",
                                est: Number(estimateForm.estimated_other_cost || 0),
                                act: Number(estimateForm.actual_other_cost || liveTotals.otherCost),
                              },
                            ].map((r) => {
                              const diff = r.act - r.est;
                              return (
                                <tr key={r.label}>
                                  <td className="px-3 py-1.5 font-medium">{r.label}</td>
                                  <td className="px-3 py-1.5 text-right">{fmtMoney(r.est)}</td>
                                  <td className="px-3 py-1.5 text-right">{fmtMoney(r.act)}</td>
                                  <td
                                    className={`px-3 py-1.5 text-right font-semibold ${
                                      diff > 0 ? "text-rose-600" : diff < 0 ? "text-emerald-700" : ""
                                    }`}
                                  >
                                    {diff > 0 ? `+${fmtMoney(diff)} (Under-est)` : diff < 0 ? `${fmtMoney(diff)} (Over-est)` : "₹0.00"}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {!selectedReq.ledger_posted ? (
                        <div className="grid gap-2.5 sm:grid-cols-2 text-xs">
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Post-Service Actual Workforce / Labour Charge (₹)
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className={INP}
                              value={estimateForm.actual_labour_cost}
                              onChange={(e) =>
                                setEstimateForm((p) => ({ ...p, actual_labour_cost: e.target.value }))
                              }
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                              Post-Service Actual Other Expense (₹)
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className={INP}
                              value={estimateForm.actual_other_cost}
                              onChange={(e) =>
                                setEstimateForm((p) => ({ ...p, actual_other_cost: e.target.value }))
                              }
                            />
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          className={`${INP} w-full flex-1 min-w-0 sm:min-w-[220px]`}
                          placeholder="Reason for over-estimate or under-estimate (e.g. extra polish coat, overtime labour)…"
                          value={estimateForm.estimate_variance_reason}
                          onChange={(e) =>
                            setEstimateForm((p) => ({ ...p, estimate_variance_reason: e.target.value }))
                          }
                        />
                        <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={estimateForm.estimate_locked}
                            onChange={(e) =>
                              setEstimateForm((p) => ({ ...p, estimate_locked: e.target.checked }))
                            }
                          />
                          Lock Baseline Estimate
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSaveEstimateVariance()}
                          className={BTN_PRIMARY}
                        >
                          Save Estimate / Variance
                        </button>
                      </div>
                    </div>

                    {/* 4. Cost, Profit & Accounting Ledger Posting */}
                    <div className="rounded-xl border border-emerald-300 bg-emerald-50/40 p-4 dark:border-emerald-900 dark:bg-emerald-950/20 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-200">
                          Service Cost, Profit &amp; Accounting Ledger
                        </span>
                        <span className="text-sm font-extrabold tabular-nums text-emerald-800 dark:text-emerald-200">
                          Net Profit: {fmtMoney(liveTotals.profit)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
                        <div className="rounded-lg bg-card p-2.5 border border-border">
                          <div className="text-muted-foreground">Customer Charge</div>
                          <div className="font-bold text-foreground tabular-nums">
                            {selectedReq.is_free_warranty_service
                              ? "₹0.00 (FREE)"
                              : fmtMoney(liveTotals.totalCharge)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-card p-2.5 border border-border">
                          <div className="text-muted-foreground">Labour / Tech Fee</div>
                          <div className="font-bold text-rose-600 tabular-nums">
                            - {fmtMoney(liveTotals.labourCost)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-card p-2.5 border border-border">
                          <div className="text-muted-foreground">Raw Materials</div>
                          <div className="font-bold text-rose-600 tabular-nums">
                            - {fmtMoney(liveTotals.matCost)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-card p-2.5 border border-border">
                          <div className="text-muted-foreground">Our Service Profit</div>
                          <div
                            className={`font-extrabold tabular-nums ${
                              liveTotals.profit >= 0 ? "text-emerald-700" : "text-rose-600"
                            }`}
                          >
                            {fmtMoney(liveTotals.profit)}
                          </div>
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2 pt-1">
                        {!selectedReq.is_free_warranty_service ? (
                          <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                            <div className="text-xs font-bold text-foreground">
                              Customer Collection (Paid: {fmtMoney(selectedReq.customer_paid_amount)} /{" "}
                              {fmtMoney(selectedReq.total_service_charge)})
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                className={INP}
                                placeholder="Collect ₹ now"
                                value={settleForm.customer_paid_now}
                                onChange={(e) =>
                                  setSettleForm((p) => ({ ...p, customer_paid_now: e.target.value }))
                                }
                              />
                              <select
                                className={SEL}
                                value={settleForm.customer_finance_account_id}
                                onChange={(e) =>
                                  setSettleForm((p) => ({
                                    ...p,
                                    customer_finance_account_id: e.target.value,
                                  }))
                                }
                              >
                                <option value="">Select Account</option>
                                {(options?.finance_accounts || []).map((fa) => (
                                  <option key={fa.id} value={fa.id}>
                                    {fa.name} ({fa.kind})
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        ) : null}

                        <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                          <div className="text-xs font-bold text-foreground">
                            Technician / Labour Payout (Paid: {fmtMoney(selectedReq.labour_paid_amount)} /{" "}
                            {fmtMoney(selectedReq.technician_labour_cost)})
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              className={INP}
                              placeholder="Pay labour ₹ now"
                              value={settleForm.labour_paid_now}
                              onChange={(e) =>
                                setSettleForm((p) => ({ ...p, labour_paid_now: e.target.value }))
                              }
                            />
                            <select
                              className={SEL}
                              value={settleForm.labour_finance_account_id}
                              onChange={(e) =>
                                setSettleForm((p) => ({
                                  ...p,
                                  labour_finance_account_id: e.target.value,
                                }))
                              }
                            >
                              <option value="">Select Account</option>
                              {(options?.finance_accounts || []).map((fa) => (
                                <option key={fa.id} value={fa.id}>
                                  {fa.name} ({fa.kind})
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          {selectedReq.ledger_posted
                            ? `Posted to Journal ${selectedReq.journal_entry_no || "#" + selectedReq.journal_entry_id}. Additional collections/payouts post incremental entries.`
                            : "Posts double-entry journal for Service Revenue, Labour Expense/Payable & Material Cost."}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSettleAndPostLedger()}
                          className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          {selectedReq.ledger_posted ? "Record Settlement Entry" : "Post to Accounting Ledger"}
                        </button>
                      </div>
                    </div>

                    {/* 5. Timeline */}
                    {selectedReq.events && selectedReq.events.length > 0 ? (
                      <div className="space-y-1.5 pt-2">
                        <div className="text-xs font-bold uppercase text-muted-foreground">Audit Timeline</div>
                        <div className="max-h-40 overflow-y-auto space-y-1 text-xs">
                          {selectedReq.events.map((ev) => (
                            <div key={ev.id} className="flex items-start justify-between gap-2 rounded border border-border/70 px-2.5 py-1.5">
                              <div>
                                <span className="font-semibold text-foreground">{ev.event_type}</span>
                                <span className="ml-2 text-muted-foreground">{ev.note}</span>
                              </div>
                              <span className="shrink-0 text-[11px] text-muted-foreground">
                                {ev.created_at ? new Date(ev.created_at).toLocaleString("en-IN") : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB 2: TECHNICIANS & PROVIDERS DIRECTORY */}
        {activeTab === "technicians" ? (
          <div className="grid gap-4 lg:grid-cols-12">
            <form
              onSubmit={(e) => void handleCreateTechnician(e)}
              className="lg:col-span-4 space-y-3 rounded-xl border border-border bg-card p-4 h-fit"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-foreground">
                    {editingTechId !== null
                      ? `Edit Worker: ${newTechForm.name}`
                      : "Add Worker / Labour Staff / Freelance Specialist"}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">
                    Worker profiles only (Monthly Labour, Freelance, Hourly, Daily, Project/Work-Oriented). No HR/office staff.
                  </p>
                </div>
                {editingTechId !== null ? (
                  <button
                    type="button"
                    onClick={resetTechForm}
                    className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                ) : null}
              </div>

              {(options?.employees || []).length > 0 && newTechForm.engagement_type !== "VENDOR_PARTNER" ? (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                    Link Existing Worker Profile (Optional)
                  </label>
                  <select
                    className={SEL}
                    value={newTechForm.employee_id}
                    onChange={(e) => {
                      const eid = e.target.value;
                      const emp = (options?.employees || []).find((x) => String(x.id) === eid);
                      if (!emp) {
                        setNewTechForm((p) => ({ ...p, employee_id: "" }));
                        return;
                      }
                      const empEng =
                        emp.employment_type === "HOURLY"
                          ? "HOURLY_WAGE"
                          : emp.employment_type === "DAILY_WAGE"
                            ? "DAILY_WAGE"
                            : emp.employment_type === "PIECE_RATE"
                              ? "PROJECT_WORK"
                              : emp.employment_type === "TEMPORARY"
                                ? "FREELANCE"
                                : "MONTHLY_LABOUR";
                      setNewTechForm((p) => ({
                        ...p,
                        employee_id: eid,
                        vendor_id: "",
                        name: emp.name,
                        phone: emp.phone,
                        role: inferTechRoleFromDesignation(emp.designation),
                        engagement_type: empEng,
                        hourly_rate: emp.hourly_wage_rate || "0.00",
                        daily_rate: emp.daily_wage_rate || "0.00",
                        monthly_salary: emp.base_salary || "0.00",
                        project_rate: emp.piece_rate_amount || "0.00",
                        default_labour_rate:
                          Number(emp.piece_rate_amount || emp.daily_wage_rate || emp.hourly_wage_rate || 0) > 0
                            ? String(emp.piece_rate_amount || emp.daily_wage_rate || emp.hourly_wage_rate)
                            : p.default_labour_rate,
                      }));
                    }}
                  >
                    <option value="">-- Create New Worker Profile --</option>
                    {(options?.employees || []).map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.name} · {emp.employment_type_label || "Worker"} · {emp.phone}
                        {emp.staff_username ? ` (@${emp.staff_username})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <input
                className={INP}
                placeholder="Full Name *"
                required
                value={newTechForm.name}
                onChange={(e) => setNewTechForm((p) => ({ ...p, name: e.target.value }))}
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  className={INP}
                  placeholder="Phone Number *"
                  required
                  value={newTechForm.phone}
                  onChange={(e) => setNewTechForm((p) => ({ ...p, phone: e.target.value }))}
                />
                <input
                  className={INP}
                  placeholder="Alternate Phone"
                  value={newTechForm.alternate_phone}
                  onChange={(e) => setNewTechForm((p) => ({ ...p, alternate_phone: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  className={SEL}
                  value={newTechForm.role}
                  onChange={(e) => setNewTechForm((p) => ({ ...p, role: e.target.value }))}
                >
                  {(options?.roles || []).map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <select
                  className={SEL}
                  value={newTechForm.engagement_type}
                  onChange={(e) => {
                    const nextEng = e.target.value;
                    setNewTechForm((p) => ({
                      ...p,
                      engagement_type: nextEng,
                      employee_id: nextEng === "VENDOR_PARTNER" ? "" : p.employee_id,
                      vendor_id: nextEng === "VENDOR_PARTNER" ? p.vendor_id : "",
                      create_employee_profile: nextEng === "VENDOR_PARTNER" ? false : p.create_employee_profile,
                      create_staff_login: nextEng === "VENDOR_PARTNER" ? false : p.create_staff_login,
                    }));
                  }}
                >
                  <option value="MONTHLY_LABOUR">Monthly Labour Staff</option>
                  <option value="FREELANCE">Freelance Worker</option>
                  <option value="CONTRACTOR">External Contractor</option>
                  <option value="HOURLY_WAGE">Hourly Wage Worker</option>
                  <option value="DAILY_WAGE">Daily Wage Worker</option>
                  <option value="PROJECT_WORK">Project / Work-Oriented Staff</option>
                  <option value="VENDOR_PARTNER">3rd-Party Vendor / Partner</option>
                </select>
              </div>

              {newTechForm.engagement_type === "VENDOR_PARTNER" && (options?.vendors || []).length > 0 ? (
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                    Link 3rd-Party Vendor Master (Optional)
                  </label>
                  <select
                    className={SEL}
                    value={newTechForm.vendor_id}
                    onChange={(e) => {
                      const vid = e.target.value;
                      const v = (options?.vendors || []).find((x) => String(x.id) === vid);
                      setNewTechForm((p) => ({
                        ...p,
                        vendor_id: vid,
                        name: v ? v.name : p.name,
                        phone: v && v.phone ? v.phone : p.phone,
                        address: v && v.address ? v.address : p.address,
                      }));
                    }}
                  >
                    <option value="">-- Unlinked / Custom 3rd-Party Provider --</option>
                    {(options?.vendors || []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name} ({v.vendor_code}) · {v.phone || "No Phone"}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                    Per-Job Std Rate (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={INP}
                    value={newTechForm.default_labour_rate}
                    onChange={(e) => setNewTechForm((p) => ({ ...p, default_labour_rate: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                    Monthly Salary (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={INP}
                    value={newTechForm.monthly_salary}
                    onChange={(e) => setNewTechForm((p) => ({ ...p, monthly_salary: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                    Hourly Wage (₹/hr)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={INP}
                    value={newTechForm.hourly_rate}
                    onChange={(e) => setNewTechForm((p) => ({ ...p, hourly_rate: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                    Daily Wage (₹/day)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={INP}
                    value={newTechForm.daily_rate}
                    onChange={(e) => setNewTechForm((p) => ({ ...p, daily_rate: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[10px] font-semibold text-muted-foreground">
                  Project / Piece-Work Rate (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className={INP}
                  value={newTechForm.project_rate}
                  onChange={(e) => setNewTechForm((p) => ({ ...p, project_rate: e.target.value }))}
                />
              </div>

              <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5">
                <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newTechForm.create_employee_profile}
                    disabled={newTechForm.engagement_type === "VENDOR_PARTNER"}
                    onChange={(e) =>
                      setNewTechForm((p) => ({ ...p, create_employee_profile: e.target.checked }))
                    }
                  />
                  Maintain interconnected Worker Profile for payroll/attendance
                </label>
                <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newTechForm.create_staff_login}
                    disabled={newTechForm.engagement_type === "VENDOR_PARTNER"}
                    onChange={(e) =>
                      setNewTechForm((p) => ({ ...p, create_staff_login: e.target.checked }))
                    }
                  />
                  Create Staff Portal Login Account (Worker sees assigned jobs)
                </label>
                {newTechForm.create_staff_login ? (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <input
                      className={INP}
                      placeholder="Username (auto if blank)"
                      value={newTechForm.username}
                      onChange={(e) => setNewTechForm((p) => ({ ...p, username: e.target.value }))}
                    />
                    <input
                      className={INP}
                      placeholder="Temp Password (auto if blank)"
                      value={newTechForm.temporary_password}
                      onChange={(e) =>
                        setNewTechForm((p) => ({ ...p, temporary_password: e.target.value }))
                      }
                    />
                  </div>
                ) : null}
              </div>

              <textarea
                rows={2}
                className={INP}
                placeholder="Address / Area & Skill Notes"
                value={newTechForm.notes}
                onChange={(e) => setNewTechForm((p) => ({ ...p, notes: e.target.value }))}
              />
              <button type="submit" disabled={busy} className={`${BTN_PRIMARY} w-full justify-center`}>
                {editingTechId !== null ? (
                  <>
                    <CheckCircle2 className="size-3.5" /> Update Worker Mapping
                  </>
                ) : (
                  <>
                    <Plus className="size-3.5" /> Add Worker &amp; Save Mapping
                  </>
                )}
              </button>
            </form>

            <div className="lg:col-span-8 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {[
                    { key: "ALL", label: "All Workers" },
                    { key: "MONTHLY", label: "Monthly Labour" },
                    { key: "FREELANCE", label: "Freelance" },
                    { key: "HOURLY_WAGE", label: "Hourly Wage" },
                    { key: "DAILY_WAGE", label: "Daily Wage" },
                    { key: "PROJECT_WORK", label: "Project / Work" },
                    { key: "STAFF_LOGIN", label: "Staff Login Connected" },
                  ].map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={() => setTechFilter(pill.key)}
                      className={`rounded-full px-2.5 py-1 font-semibold transition ${
                        techFilter === pill.key
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSyncWorkers()}
                  className={BTN_GHOST}
                  title="Import & sync worker EmployeeProfiles and Staff Accounts (excludes HR/office staff)"
                >
                  <RefreshCw className="size-3.5" /> Sync Worker Staff Accounts
                </button>
              </div>

              <div className="overflow-x-auto rounded-xl border border-border bg-card">
                <table className="min-w-full divide-y divide-border text-sm">
                  <thead className="bg-muted/50 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3">Worker Name</th>
                      <th className="px-4 py-3">Trade / Role</th>
                      <th className="px-4 py-3">Phone</th>
                      <th className="px-4 py-3">Pay Model</th>
                      <th className="px-4 py-3">Staff Account</th>
                      <th className="px-4 py-3">Rates</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredTechnicians.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-xs text-muted-foreground">
                          No workers mapped yet. Add a worker on the left or click &ldquo;Sync Worker Staff Accounts&rdquo; to connect existing workshop/labour staff.
                        </td>
                      </tr>
                    ) : (
                      filteredTechnicians.map((t) => (
                        <tr key={t.id}>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-foreground">{t.name}</div>
                            {t.employee_code ? (
                              <div className="text-[11px] font-mono text-muted-foreground">
                                {t.employee_code}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 text-xs">{t.role_label}</td>
                          <td className="px-4 py-3 text-xs font-mono">
                            <span className="inline-flex items-center gap-1">
                              <Phone className="size-3 text-primary" /> {t.phone}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium">
                              {t.engagement_type_label}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {t.has_staff_login && t.staff_username ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200">
                                <KeyRound className="size-3" /> @{t.staff_username}
                              </span>
                            ) : t.engagement_type !== "VENDOR_PARTNER" ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleQuickCreateStaffLogin(t)}
                                className="inline-flex items-center gap-1 rounded border border-border px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-muted"
                              >
                                <UserPlus className="size-3" /> + Staff Login
                              </button>
                            ) : (
                              <span className="text-muted-foreground">3rd-Party</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs tabular-nums space-y-0.5">
                            <div>Std {fmtMoney(t.default_labour_rate)}</div>
                            {Number(t.monthly_salary || 0) > 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                {fmtMoney(t.monthly_salary)}/mo
                              </div>
                            ) : null}
                            {Number(t.hourly_rate || 0) > 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                {fmtMoney(t.hourly_rate)}/hr
                              </div>
                            ) : null}
                            {Number(t.daily_rate || 0) > 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                {fmtMoney(t.daily_rate)}/day
                              </div>
                            ) : null}
                            {Number(t.project_rate || 0) > 0 ? (
                              <div className="text-[11px] text-muted-foreground">
                                {fmtMoney(t.project_rate)}/job
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void updateAdminServiceTechnician(t.id, { is_active: !t.is_active }).then(() =>
                                    loadAll()
                                  )
                                }
                                className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                                  t.is_active
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-zinc-200 text-zinc-600"
                                }`}
                              >
                                {t.is_active ? "Active" : "Inactive"}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEditTechnician(t)}
                                className="rounded border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                title="Edit worker, pay rates, or linked staff profile"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}

        {/* TAB 3: SERVICE LEDGER & PROFIT */}
        {activeTab === "ledger" ? (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-5">
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Total Billed</div>
                <div className="text-lg font-bold">{fmtMoney(ledgerData?.totals.total_revenue)}</div>
              </div>
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Collected</div>
                <div className="text-lg font-bold text-blue-700">{fmtMoney(ledgerData?.totals.total_collected)}</div>
              </div>
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Labour Cost</div>
                <div className="text-lg font-bold text-rose-600">{fmtMoney(ledgerData?.totals.total_labour)}</div>
              </div>
              <div className="rounded-xl border border-border bg-card p-3.5">
                <div className="text-[11px] uppercase text-muted-foreground">Raw Materials</div>
                <div className="text-lg font-bold text-rose-600">{fmtMoney(ledgerData?.totals.total_materials)}</div>
              </div>
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 dark:bg-emerald-950/20">
                <div className="text-[11px] uppercase text-emerald-700">Net Profit</div>
                <div className="text-lg font-extrabold text-emerald-700">{fmtMoney(ledgerData?.totals.total_profit)}</div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="min-w-full divide-y divide-border text-xs">
                <thead className="bg-muted/50 text-left uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2.5">Request #</th>
                    <th className="px-3 py-2.5">Customer</th>
                    <th className="px-3 py-2.5">Mode</th>
                    <th className="px-3 py-2.5">Specialist &amp; Phone</th>
                    <th className="px-3 py-2.5 text-right">Service Charge</th>
                    <th className="px-3 py-2.5 text-right">Labour Cost</th>
                    <th className="px-3 py-2.5 text-right">Materials</th>
                    <th className="px-3 py-2.5 text-right">Net Profit</th>
                    <th className="px-3 py-2.5">Journal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {(ledgerData?.results || []).map((row) => (
                    <tr
                      key={row.id}
                      className="hover:bg-muted/30 cursor-pointer"
                      onClick={() => {
                        const found = listData?.results.find((r) => r.id === row.id);
                        if (found) {
                          syncInspectorFromRequest(found, options);
                          setActiveTab("requests");
                        }
                      }}
                    >
                      <td className="px-3 py-2.5 font-mono font-bold text-primary">{row.request_no}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold">{row.customer_name}</div>
                        <div className="text-muted-foreground">{row.customer_phone}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        {row.is_free_warranty_service ? "Warranty (Free)" : "Chargeable"}
                      </td>
                      <td className="px-3 py-2.5">
                        {row.assigned_person_name ? (
                          <div>
                            <div className="font-medium">{row.assigned_person_name}</div>
                            <div className="text-muted-foreground">{row.assigned_person_phone}</div>
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtMoney(row.total_service_charge)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-rose-600">
                        {fmtMoney(row.technician_labour_cost)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-rose-600">
                        {fmtMoney(row.raw_material_cost)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-bold tabular-nums ${
                          Number(row.net_service_profit) >= 0 ? "text-emerald-700" : "text-rose-600"
                        }`}
                      >
                        {fmtMoney(row.net_service_profit)}
                      </td>
                      <td className="px-3 py-2.5 font-mono">
                        {row.ledger_posted ? row.journal_entry_no || "POSTED" : "Pending"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {/* TAB 4: LEGACY SUBSCRIPTION WARRANTY CLAIMS */}
        {activeTab === "legacy" ? (
          <div className="space-y-3">
            {legacyClaims.length === 0 ? (
              <div className="rounded-xl border border-border bg-card p-10 text-center text-sm text-muted-foreground">
                No subscription warranty claims in the legacy queue.
              </div>
            ) : (
              legacyClaims.map((c) => (
                <div key={c.id} className="rounded-xl border border-border bg-card p-4 space-y-2">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="font-semibold">
                        Claim #{c.id} — {c.product_name}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {c.defect_classification?.replace(/_/g, " ")} ·{" "}
                        {new Date(c.claim_submitted_at).toLocaleDateString("en-IN")}
                      </div>
                      <p className="mt-1 text-sm">{c.defect_description}</p>
                    </div>
                    <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold">
                      {c.claim_status}
                    </span>
                  </div>
                  <CustomerPostureToggle customerId={c.customer_id} />
                  {c.claim_status === "SUBMITTED" || c.claim_status === "UNDER_ASSESSMENT" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleLegacyApprove(c.id)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      Approve Free Repair
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        ) : null}
      </div>

      {/* REGISTER SERVICE REQUEST MODAL (REGISTERED OR WALK-IN WITHOUT USER ACCOUNT) */}
      {showCreateModal ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:p-4 overflow-y-auto">
          <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-2xl border border-border bg-card p-4 sm:p-5 shadow-xl space-y-4 my-auto">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h2 className="text-base font-bold text-foreground">Register Service / Warranty Request</h2>
                <p className="text-xs text-muted-foreground">
                  Register for an existing webapp customer OR an unregistered walk-in customer without user registration.
                </p>
              </div>
              <button type="button" onClick={() => setShowCreateModal(false)} className="p-1 rounded hover:bg-muted">
                <X className="size-4" />
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setCustomerMode("walkin")}
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-bold ${
                  customerMode === "walkin" ? "border-primary bg-primary/10 text-primary" : "border-border"
                }`}
              >
                Unregistered / Walk-In Customer (No Account Needed)
              </button>
              <button
                type="button"
                onClick={() => setCustomerMode("registered")}
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-bold ${
                  customerMode === "registered" ? "border-primary bg-primary/10 text-primary" : "border-border"
                }`}
              >
                Lookup Registered Customer
              </button>
            </div>

            {customerMode === "registered" ? (
              <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
                <div className="flex gap-2">
                  <input
                    className={INP}
                    placeholder="Enter registered customer phone number..."
                    value={phoneLookup}
                    onChange={(e) => setPhoneLookup(e.target.value)}
                  />
                  <button type="button" onClick={() => void handleCustomerLookup()} className={BTN_GHOST}>
                    Find Customer
                  </button>
                </div>
                {lookupResult && !lookupResult.found ? (
                  <p className="text-xs text-amber-700">
                    No registered customer found with this phone. You can still register them below without an account!
                  </p>
                ) : null}
                {lookupResult && lookupResult.found ? (
                  <div className="grid gap-2 sm:grid-cols-2 pt-1">
                    {lookupResult.subscriptions.length > 0 ? (
                      <select
                        className={SEL}
                        value={createForm.subscription_id}
                        onChange={(e) =>
                          setCreateForm((p) => ({ ...p, subscription_id: e.target.value }))
                        }
                      >
                        <option value="">Link Subscription (optional)</option>
                        {lookupResult.subscriptions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.subscription_no} ({s.status})
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {lookupResult.direct_sales.length > 0 ? (
                      <select
                        className={SEL}
                        value={createForm.direct_sale_id}
                        onChange={(e) =>
                          setCreateForm((p) => ({ ...p, direct_sale_id: e.target.value }))
                        }
                      >
                        <option value="">Link Direct Sale (optional)</option>
                        {lookupResult.direct_sales.map((ds) => (
                          <option key={ds.id} value={ds.id}>
                            {ds.sale_no} ({ds.sale_date})
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <form onSubmit={(e) => void handleCreateRequest(e)} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Customer Name *</label>
                  <input
                    className={INP}
                    required
                    value={createForm.customer_name}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Customer Phone *</label>
                  <input
                    className={INP}
                    required
                    value={createForm.customer_phone}
                    onChange={(e) => setCreateForm((p) => ({ ...p, customer_phone: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">Customer Address</label>
                <input
                  className={INP}
                  value={createForm.customer_address}
                  onChange={(e) => setCreateForm((p) => ({ ...p, customer_address: e.target.value }))}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Service Mode *</label>
                  <select
                    className={SEL}
                    value={createForm.service_mode}
                    onChange={(e) => setCreateForm((p) => ({ ...p, service_mode: e.target.value }))}
                  >
                    {(options?.modes || []).map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Category *</label>
                  <select
                    className={SEL}
                    value={createForm.service_category}
                    onChange={(e) => setCreateForm((p) => ({ ...p, service_category: e.target.value }))}
                  >
                    {(options?.categories || []).map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Catalog Product (Optional)</label>
                  <select
                    className={SEL}
                    value={createForm.product_id}
                    onChange={(e) => {
                      const pid = e.target.value;
                      const prod = options?.products.find((x) => String(x.id) === pid);
                      setCreateForm((p) => ({
                        ...p,
                        product_id: pid,
                        product_name: prod ? prod.name : p.product_name,
                      }));
                    }}
                  >
                    <option value="">Other / Non-Catalog Furniture</option>
                    {(options?.products || []).map((prod) => (
                      <option key={prod.id} value={prod.id}>
                        {prod.name} ({prod.product_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-muted-foreground">Product Name</label>
                  <input
                    className={INP}
                    placeholder="e.g. Sheesham Dining Table"
                    value={createForm.product_name}
                    onChange={(e) => setCreateForm((p) => ({ ...p, product_name: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                  Service Catalog Template (Optional — auto-attaches raw materials, staff/3rd-party &amp; estimate)
                </label>
                <select
                  className={SEL}
                  value={createCatalogServiceId}
                  onChange={(e) => {
                    const cid = e.target.value;
                    setCreateCatalogServiceId(cid);
                    const cat = options?.service_catalog.find((c) => String(c.id) === cid);
                    if (cat && !createForm.issue_title.trim()) {
                      setCreateForm((p) => ({ ...p, issue_title: cat.name }));
                    }
                  }}
                >
                  <option value="">-- Custom / Choose Service Later --</option>
                  {(options?.service_catalog || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      [{c.code}] {c.name} · ₹{c.standard_price}
                      {c.fulfillment_mode === "THIRD_PARTY" ? " (3rd-Party)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">Issue / Service Title *</label>
                <input
                  className={INP}
                  required
                  placeholder="e.g. Wardrobe polish & hinge replacement"
                  value={createForm.issue_title}
                  onChange={(e) => setCreateForm((p) => ({ ...p, issue_title: e.target.value }))}
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">Details</label>
                <textarea
                  rows={2}
                  className={INP}
                  value={createForm.issue_description}
                  onChange={(e) => setCreateForm((p) => ({ ...p, issue_description: e.target.value }))}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <input
                  className={INP}
                  placeholder="Bill / Invoice #"
                  value={createForm.invoice_number_input}
                  onChange={(e) => setCreateForm((p) => ({ ...p, invoice_number_input: e.target.value }))}
                />
                <input
                  className={INP}
                  placeholder="Serial #"
                  value={createForm.serial_number}
                  onChange={(e) => setCreateForm((p) => ({ ...p, serial_number: e.target.value }))}
                />
                <input
                  type="date"
                  className={INP}
                  value={createForm.preferred_date}
                  onChange={(e) => setCreateForm((p) => ({ ...p, preferred_date: e.target.value }))}
                />
              </div>

              <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-2">
                <label className="block text-xs font-semibold text-foreground">
                  Upload Warranty Bill (PDF / Image)
                </label>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => setCreateBillFile(e.target.files?.[0] ?? null)}
                  className="text-xs"
                />
                {createForm.service_mode === "WARRANTY_FREE" ? (
                  <label className="flex items-center gap-2 text-xs text-emerald-700 font-semibold">
                    <input
                      type="checkbox"
                      checked={createForm.auto_approve_warranty}
                      onChange={(e) =>
                        setCreateForm((p) => ({ ...p, auto_approve_warranty: e.target.checked }))
                      }
                    />
                    Verify &amp; Approve Free Warranty Immediately
                  </label>
                ) : null}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCreateModal(false)} className={BTN_GHOST}>
                  Cancel
                </button>
                <button type="submit" disabled={busy} className={BTN_PRIMARY}>
                  {busy ? "Registering..." : "Register Request"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </ERPPageShell>
  );
}
