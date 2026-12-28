"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";
import {
  Search,
  Plus,
  ArrowRight,
  Clock,
  CheckCircle,
  AlertCircle,
  ChevronRight,
  UserCheck,
  Phone,
  MessageCircle,
  PackageSearch,
} from "lucide-react";

import ERPPageShell from "@/components/erp/ERPPageShell";
import { apiFetch, toArray } from "@/lib/api";
import { ROUTES } from "@/lib/routes";
import { cn } from "@/lib/utils";
import EmptyState from "@/components/feedback/EmptyState";
import CustomerPostureToggle from "@/components/customers/CustomerPostureToggle";
import {
  createInternalLead,
  getInternalCrmLeads,
  promotePublicLeadToCrm,
  reconcileLead,
  reconcileAllLeads,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  LEAD_STAGES,
  type InternalLeadRow,
  type LeadPlanType,
  type LeadStage,
} from "@/services/crm-module";

function formatDt(value?: string | null) {
  if (!value) return "—";
  try { return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }); } catch { return value; }
}

const PLAN_TYPES: { value: LeadPlanType; label: string }[] = [
  { value: "LUCKY_PLAN", label: "SFEMI" },
  { value: "DIRECT_SALE", label: "Direct Sale" },
  { value: "RENT", label: "Rent" },
  { value: "LEASE", label: "Lease" },
];

const STAGE_BADGE: Record<string, string> = {
  NEW: "bg-blue-100 text-blue-800 border-blue-200",
  CONTACTED: "bg-purple-100 text-purple-800 border-purple-200",
  INTERESTED: "bg-yellow-100 text-yellow-800 border-yellow-200",
  KYC_PENDING: "bg-orange-100 text-orange-800 border-orange-200",
  READY_TO_CONVERT: "bg-teal-100 text-teal-800 border-teal-200",
  CONVERTED: "bg-green-100 text-green-800 border-green-200",
  LOST: "bg-gray-100 text-muted-foreground border-gray-200",
};

const SOURCES = Object.entries(LEAD_SOURCE_LABELS).map(([value, label]) => ({ value, label }));

type AddLeadForm = {
  name: string;
  phone: string;
  email: string;
  source: string;
  interested_plan_type: LeadPlanType;
  interested_product: string;
  notes: string;
  next_follow_up_at: string;
  log_non_stock: boolean;
  non_stock_item_name: string;
  non_stock_qty: string;
  non_stock_budget: string;
  non_stock_type: "PRICE_ASK" | "WANT_TO_ORDER";
};
const EMPTY_FORM: AddLeadForm = {
  name: "",
  phone: "",
  email: "",
  source: "WALK_IN",
  interested_plan_type: "LUCKY_PLAN",
  interested_product: "",
  notes: "",
  next_follow_up_at: "",
  log_non_stock: false,
  non_stock_item_name: "",
  non_stock_qty: "1",
  non_stock_budget: "",
  non_stock_type: "PRICE_ASK",
};

type CatalogProductOption = {
  id: number;
  name: string;
  product_code?: string;
};

type BuyingSignal = "STOCK_NOW" | "TRIAL_1_PC" | "WATCH_PREORDER";
type NotifyLang = "bn" | "hi" | "en";

type NonStockGroupedRow = {
  item_name: string;
  enquiry_count: number;
  ready_to_order_count?: number;
  price_ask_count?: number;
  open_count: number;
  total_qty: string;
  customers: string[];
  customer_contacts?: Array<{ name: string; phone: string }>;
  latest_budget: string;
  avg_budget?: string | null;
  min_budget?: string | null;
  max_budget?: string | null;
  buying_signal?: BuyingSignal;
  buying_signal_reason?: string;
  latest_note: string;
  last_requested_at: string | null;
};

const BUYING_SIGNAL_META: Record<BuyingSignal, { label: string; badge: string }> = {
  STOCK_NOW: {
    label: "STOCK NOW",
    badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  },
  TRIAL_1_PC: {
    label: "TRIAL 1 PC",
    badge: "bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/30",
  },
  WATCH_PREORDER: {
    label: "WATCH / PRE-ORDER",
    badge: "bg-muted text-muted-foreground border-border",
  },
};

function buildBackInStockWaUrl(itemName: string, customerName: string, phone: string, lang: NotifyLang): string {
  const digits = (phone || "").replace(/\D/g, "");
  const waNum = digits.length === 10 ? `91${digits}` : digits.length >= 11 ? digits : "";
  const greeting = customerName && customerName !== "Walk-in" ? customerName : "";
  const text =
    lang === "bn"
      ? `নমস্কার ${greeting}! Subidha Furniture (South Dhadka, Asansol) থেকে বলছি। আপনি যে "${itemName}" খুঁজেছিলেন, তা এখন পাওয়া যাচ্ছে (Direct Sale ও সহজ মাসিক SFEMI অপশনে)। আজই শোরুমে দেখে যান বা রিপ্লাই করুন! WhatsApp: +91 94764 90946`
      : lang === "hi"
        ? `नमस्ते ${greeting}! Subidha Furniture (South Dhadka, Asansol) से। आपने जिस "${itemName}" के बारे में पूछा था, वह अब उपलब्ध है (Direct Sale और आसान मासिक SFEMI प्लान में)। आज ही शोरूम आएँ या रिप्लाई करें! WhatsApp: +91 94764 90946`
        : `Hello ${greeting}! Update from Subidha Furniture (South Dhadka, Asansol): "${itemName}" that you enquired about is now available (Direct Sale & easy monthly SFEMI). Reply here or visit our showroom today! WhatsApp: +91 94764 90946`;
  return waNum
    ? `https://wa.me/${waNum}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

type NonStockEntryRow = {
  id: number;
  need_no: string;
  item_name: string;
  quantity: string;
  shortage_quantity: string;
  status: string;
  priority: string;
  customer_name: string;
  customer_phone: string;
  asked_price_or_budget: string;
  crm_lead_id: number | null;
  enquiry_type: string;
  note: string;
  created_at: string | null;
};

type NonStockDemandPayload = {
  total_entries: number;
  unique_items: number;
  open_entries: number;
  signal_counts?: Record<BuyingSignal, number>;
  grouped_by_item: NonStockGroupedRow[];
  results: NonStockEntryRow[];
};

function buildLeadWhatsAppUrl(row: InternalLeadRow): string {
  const digits = (row.phone || "").replace(/\D/g, "");
  const waNum = digits.length === 10 ? `91${digits}` : digits.length >= 11 ? digits : "";
  const planLbl =
    row.interested_plan_type === "LUCKY_PLAN"
      ? "SFEMI"
      : row.interested_plan_type.replace("_", " ");
  const itemPart = row.product_name ? ` (${row.product_name})` : "";
  const text = `নমস্কার ${row.name}, Subidha Furniture (Asansol) থেকে বলছি। আপনার ${planLbl} enquiry${itemPart} নিয়ে ফলো-আপ করছি — কোনো সাহায্য বা দামের ডিটেইলস লাগলে জানান! WhatsApp: +91 94764 90946`;
  return waNum
    ? `https://wa.me/${waNum}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}

type PublicLeadRow = {
  id: number;
  name: string;
  phone: string;
  email?: string;
  status: string;
  source?: string;
  // QUOTATION / ESTIMATE / DIRECT_SALE … — what the visitor asked for.
  intent?: string;
  // Set when the enquiry belongs to an existing customer.
  converted_customer_id?: number | null;
  created_at: string;
  crm_pipeline_lead?: Array<{ id: number; stage: string }>;
};

const ENQUIRY_INTENT_LABELS: Record<string, string> = {
  ESTIMATE: "Estimate",
  QUOTATION: "Quotation",
};

type ActiveTab = "pipeline" | "enquiries" | "demand";

export default function AdminCrmLeadRegisterPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("pipeline");

  // Pipeline state
  const [rows, setRows] = useState<InternalLeadRow[]>([]);
  const [stageCounts, setStageCounts] = useState<Record<string, number>>({});
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  const [filterStage, setFilterStage] = useState<LeadStage | "">("");
  const [search, setSearch] = useState("");
  
  const [showAddForm, setShowAddForm] = useState(false);
  const [form, setForm] = useState<AddLeadForm>(EMPTY_FORM);
  const [addError, setAddError] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);

  // Public leads state
  const [publicLeads, setPublicLeads] = useState<PublicLeadRow[]>([]);
  const [publicLoading, setPublicLoading] = useState(false);
  const [promotingId, setPromotingId] = useState<number | null>(null);

  // Catalog product options for quick suggestion on walk-in leads
  const [catalogProducts, setCatalogProducts] = useState<CatalogProductOption[]>([]);

  // Non-stock customer demand DB state
  const [demandData, setDemandData] = useState<NonStockDemandPayload | null>(null);
  const [demandLoading, setDemandLoading] = useState(false);
  const [demandSearch, setDemandSearch] = useState("");
  const [signalFilter, setSignalFilter] = useState<"" | BuyingSignal>("");
  const [notifyLang, setNotifyLang] = useState<NotifyLang>("bn");
  const [quickDemandForm, setQuickDemandForm] = useState({
    item_name: "",
    quantity: "1",
    customer_name: "",
    customer_phone: "",
    asked_price_or_budget: "",
    enquiry_type: "PRICE_ASK",
    note: "",
  });
  const [quickDemandBusy, setQuickDemandBusy] = useState(false);
  const [demandNotice, setDemandNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getInternalCrmLeads({
        q: search || undefined,
        stage: filterStage || undefined,
        page,
        page_size: 50,
      });
      setRows(data.results);
      setStageCounts(data.stage_counts);
      setTotalCount(data.count);
      setTotalPages(data.total_pages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load leads.");
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [search, filterStage, page]);

  useEffect(() => { void load(); }, [load]);

  const [reconcilingId, setReconcilingId] = useState<number | null>(null);
  const [reconcileAllBusy, setReconcileAllBusy] = useState(false);

  const handleReconcile = useCallback(async (id: number) => {
    setReconcilingId(id);
    try {
      await reconcileLead(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reconcile failed.");
    } finally {
      setReconcilingId(null);
    }
  }, [load]);

  const handleReconcileAll = useCallback(async () => {
    setReconcileAllBusy(true);
    try {
      const res = await reconcileAllLeads();
      await load();
      setError(res.reconciled > 0 ? null : "No leads needed reconciling.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reconcile-all failed.");
    } finally {
      setReconcileAllBusy(false);
    }
  }, [load]);

  const loadPublicLeads = useCallback(async () => {
    if (publicLeads.length > 0) return;
    setPublicLoading(true);
    try {
      const data = await apiFetch<{ results: PublicLeadRow[] }>("/admin/leads/");
      setPublicLeads(Array.isArray(data?.results) ? data.results : []);
    } catch (err) {
      console.error("Unable to load online enquiries.", err);
    } finally {
      setPublicLoading(false);
    }
  }, [publicLeads.length]);

  useEffect(() => {
    if (activeTab === "enquiries") void loadPublicLeads();
  }, [activeTab, loadPublicLeads]);

  const loadDemand = useCallback(async (q?: string) => {
    setDemandLoading(true);
    try {
      const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
      const res = await apiFetch<NonStockDemandPayload>(`/admin/crm/internal/leads/non-stock-demand/${qs}`);
      setDemandData(res);
    } catch (err) {
      console.error("Unable to load non-stock item demand DB.", err);
    } finally {
      setDemandLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDemand(activeTab === "demand" ? demandSearch : undefined);
  }, [activeTab, demandSearch, loadDemand]);

  useEffect(() => {
    if (!showAddForm || catalogProducts.length > 0) return;
    void (async () => {
      try {
        const res = await apiFetch("/public/products/?page_size=100");
        const arr = toArray<{ id?: number; name?: string; product_code?: string }>(res);
        setCatalogProducts(
          arr
            .filter((p) => typeof p.id === "number" && Boolean(p.name))
            .map((p) => ({
              id: p.id as number,
              name: String(p.name),
              product_code: p.product_code ? String(p.product_code) : undefined,
            }))
        );
      } catch {
        /* optional helper dropdown */
      }
    })();
  }, [showAddForm, catalogProducts.length]);

  const handleQuickDemandSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickDemandForm.item_name.trim()) return;
    setQuickDemandBusy(true);
    setDemandNotice(null);
    try {
      const res = await apiFetch<{ need_no: string; item_name: string }>(
        "/admin/crm/internal/leads/non-stock-demand/",
        {
          method: "POST",
          body: JSON.stringify(quickDemandForm),
        }
      );
      setDemandNotice(`Saved to Demand DB & Purchase Needs: ${res.need_no} (${res.item_name})`);
      setQuickDemandForm({
        item_name: "",
        quantity: "1",
        customer_name: "",
        customer_phone: "",
        asked_price_or_budget: "",
        enquiry_type: "PRICE_ASK",
        note: "",
      });
      await loadDemand(demandSearch);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not log non-stock enquiry.");
    } finally {
      setQuickDemandBusy(false);
    }
  };

  const handleAdd = async () => {
    if (!form.name.trim() || !form.phone.trim()) { setAddError("Name and phone are required."); return; }
    if (form.log_non_stock && !form.non_stock_item_name.trim()) {
      setAddError("Enter the missing / non-stock item name or uncheck the box.");
      return;
    }
    setAddBusy(true);
    setAddError(null);
    try {
      const created = await createInternalLead({
        name: form.name.trim(),
        phone: form.phone.trim(),
        email: form.email.trim() || undefined,
        source: form.source,
        interested_product: form.interested_product ? Number(form.interested_product) : null,
        interested_plan_type: form.interested_plan_type,
        notes: form.notes.trim() || undefined,
        next_follow_up_at: form.next_follow_up_at ? new Date(form.next_follow_up_at).toISOString() : undefined,
      });
      if (form.log_non_stock && form.non_stock_item_name.trim()) {
        await apiFetch("/admin/crm/internal/leads/non-stock-demand/", {
          method: "POST",
          body: JSON.stringify({
            item_name: form.non_stock_item_name.trim(),
            quantity: form.non_stock_qty || "1",
            customer_name: form.name.trim(),
            customer_phone: form.phone.trim(),
            asked_price_or_budget: form.non_stock_budget.trim(),
            enquiry_type: form.non_stock_type,
            crm_lead_id: created.id,
            note: form.notes.trim(),
          }),
        });
        await loadDemand();
      }
      setShowAddForm(false);
      setForm(EMPTY_FORM);
      setPage(1);
      await load();
    } catch (err: unknown) {
      const e = err as { status?: number; body?: { existing_lead_id?: number } };
      if (e?.status === 409 && e?.body?.existing_lead_id) {
        setAddError(`Duplicate phone: lead #${e.body.existing_lead_id} already exists.`);
      } else {
        setAddError(err instanceof Error ? err.message : "Failed to create lead.");
      }
    } finally {
      setAddBusy(false);
    }
  };

  const handlePromote = async (publicLeadId: number) => {
    setPromotingId(publicLeadId);
    try {
      const result = await promotePublicLeadToCrm(publicLeadId);
      window.location.href = `${ROUTES.admin.crmLeads}/${result.crm_lead.id}`;
    } catch (err: unknown) {
      const e = err as { status?: number; body?: { crm_lead_id?: number } };
      if (e?.status === 409 && e?.body?.crm_lead_id) {
        window.location.href = `${ROUTES.admin.crmLeads}/${e.body.crm_lead_id}`;
      } else {
        alert(err instanceof Error ? err.message : "Promotion failed.");
      }
    } finally {
      setPromotingId(null);
    }
  };

  const totalActive = Object.entries(stageCounts)
    .filter(([s]) => s !== "CONVERTED" && s !== "LOST")
    .reduce((sum, [, c]) => sum + c, 0);

  const unreviewedPublicLeads = publicLeads.filter((pl) => !pl.crm_pipeline_lead?.length);

  const overdueFollowUps = rows.filter(
    (r) =>
      r.stage !== "CONVERTED" &&
      r.stage !== "LOST" &&
      r.next_follow_up_at &&
      new Date(r.next_follow_up_at) <= new Date()
  ).length;

  return (
    <ERPPageShell
      eyebrow="CRM"
      title="Leads, Walk-In Enquiries & Missing Item Demand"
      subtitle="Track walk-in & online visitors, suggest in-stock items, follow up on WhatsApp, and record non-stock product enquiries into the Purchase Needs demand database."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "CRM", href: ROUTES.admin.crm },
        { label: "Leads" },
      ]}
      actions={[
        { href: "/admin/inventory/purchase-needs", label: "Purchase Needs (PO)", variant: "secondary" },
        { href: ROUTES.admin.crmAnalytics, label: "Pipeline Board", variant: "secondary" },
      ]}
    >
      {/* Modern KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-6">
        <div className="bg-card border border-border rounded-xl p-4 flex flex-col justify-between shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Total Leads</p>
          <span className="text-2xl font-bold text-foreground mt-1.5">{totalCount}</span>
        </div>
        <div className="bg-blue-500/5 border border-blue-500/20 rounded-xl p-4 flex flex-col justify-between shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">Active Pipeline</p>
          <div className="flex items-center gap-2 mt-1.5">
            <span className="text-2xl font-bold text-blue-800 dark:text-blue-200">{totalActive}</span>
            <Activity className="w-4 h-4 text-blue-500 ml-auto opacity-60" />
          </div>
        </div>
        <div className="bg-rose-500/5 border border-rose-500/20 rounded-xl p-4 flex flex-col justify-between shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-rose-700 dark:text-rose-300">Due / Overdue</p>
          <div className="flex items-center gap-2 mt-1.5">
            <span className="text-2xl font-bold text-rose-800 dark:text-rose-200">{overdueFollowUps}</span>
            <Clock className="w-4 h-4 text-rose-500 ml-auto opacity-60" />
          </div>
        </div>
        <div className="bg-emerald-500/5 border border-emerald-500/20 rounded-xl p-4 flex flex-col justify-between shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">Converted</p>
          <div className="flex items-center gap-2 mt-1.5">
            <span className="text-2xl font-bold text-emerald-800 dark:text-emerald-200">{stageCounts["CONVERTED"] || 0}</span>
            <CheckCircle className="w-4 h-4 text-emerald-500 ml-auto opacity-60" />
          </div>
        </div>
        <button
          type="button"
          onClick={() => setActiveTab("demand")}
          className="text-left bg-amber-500/5 border border-amber-500/30 rounded-xl p-4 flex flex-col justify-between shadow-sm hover:bg-amber-500/10 transition-colors"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">Non-Stock Demand</p>
          <div className="flex items-center gap-2 mt-1.5 w-full">
            <span className="text-2xl font-bold text-amber-800 dark:text-amber-200">{demandData?.open_entries ?? 0}</span>
            <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 ml-auto">
              {demandData?.unique_items ?? 0} items →
            </span>
          </div>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border mb-6">
        <button
          className={cn("px-4 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-2", activeTab === "pipeline" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          onClick={() => setActiveTab("pipeline")}
        >
          Pipeline Leads
        </button>
        <button
          className={cn("px-4 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-2", activeTab === "enquiries" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          onClick={() => setActiveTab("enquiries")}
        >
          Online Enquiries
          {unreviewedPublicLeads.length > 0 && (
            <span className="bg-orange-500 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
              {unreviewedPublicLeads.length}
            </span>
          )}
        </button>
        <button
          className={cn("px-4 py-3 text-sm font-medium border-b-2 transition-colors flex items-center gap-2", activeTab === "demand" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          onClick={() => setActiveTab("demand")}
        >
          <PackageSearch className="w-4 h-4 text-amber-600" />
          Non-Stock Item Demand (DB)
          {(demandData?.open_entries ?? 0) > 0 && (
            <span className="bg-amber-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
              {demandData?.open_entries}
            </span>
          )}
        </button>
      </div>

      {/* -- Pipeline Tab ------------------------------------ */}
      {activeTab === "pipeline" && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
            <div className="flex items-center gap-3 w-full sm:w-auto">
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
                <input
                  type="text"
                  placeholder="Search name or phone..."
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                  onKeyDown={(e) => e.key === "Enter" && void load()}
                  className="w-full h-9 pl-9 pr-3 rounded-lg border border-border bg-background text-sm focus:ring-1 focus:ring-primary"
                />
              </div>
              <select
                value={filterStage}
                onChange={(e) => { setFilterStage(e.target.value as LeadStage | ""); setPage(1); }}
                className="h-9 rounded-lg border border-border bg-background px-3 text-sm focus:ring-1 focus:ring-primary"
              >
                <option value="">All Stages</option>
                {LEAD_STAGES.map((s) => (
                  <option key={s} value={s}>{LEAD_STAGE_LABELS[s]} ({stageCounts[s] || 0})</option>
                ))}
              </select>
            </div>
            
            <button
              onClick={() => void handleReconcileAll()}
              disabled={reconcileAllBusy}
              title="Sweep and reconcile every lead whose stage drifted from customer truth."
              className="flex items-center gap-2 h-9 rounded-lg border border-amber-300 bg-amber-50 px-4 text-sm font-semibold text-amber-800 hover:bg-amber-100 w-full sm:w-auto justify-center transition-colors disabled:opacity-50"
            >
              <AlertCircle className="w-4 h-4" /> {reconcileAllBusy ? "Reconciling…" : "Reconcile all"}
            </button>

            <button
              onClick={() => { setShowAddForm((v) => !v); setAddError(null); }}
              className="flex items-center gap-2 h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90 w-full sm:w-auto justify-center transition-opacity"
            >
              <Plus className="w-4 h-4" /> Add Lead
            </button>
          </div>

          {/* Add Lead Form */}
          {showAddForm && (
            <div className="rounded-xl border border-border bg-card p-6 shadow-sm animate-in fade-in slide-in-from-top-2">
              <h3 className="text-lg font-semibold mb-4">Register New Lead</h3>
              {addError && <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-600 border border-red-200">{addError}</div>}
              
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                <div className="space-y-1.5">
                  <label htmlFor="f-full-name" className="text-xs font-medium text-muted-foreground">Full Name *</label>
                  <input id="f-full-name" type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="f-phone" className="text-xs font-medium text-muted-foreground">Phone *</label>
                  <input id="f-phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="f-email" className="text-xs font-medium text-muted-foreground">Email</label>
                  <input id="f-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="f-lead-source" className="text-xs font-medium text-muted-foreground">Lead Source</label>
                  <select id="f-lead-source" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary">
                    {SOURCES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="f-plan-interest" className="text-xs font-medium text-muted-foreground">Plan Interest</label>
                  <select id="f-plan-interest" value={form.interested_plan_type} onChange={(e) => setForm({ ...form, interested_plan_type: e.target.value as LeadPlanType })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary">
                    {PLAN_TYPES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="f-first-follow-up-date" className="text-xs font-medium text-muted-foreground">First Follow-up Date</label>
                  <input id="f-first-follow-up-date" type="datetime-local" value={form.next_follow_up_at} onChange={(e) => setForm({ ...form, next_follow_up_at: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary" />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <label htmlFor="f-suggested-product" className="text-xs font-medium text-muted-foreground">Interested / Suggested In-Stock Product (optional)</label>
                  <select id="f-suggested-product" value={form.interested_product} onChange={(e) => setForm({ ...form, interested_product: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary">
                    <option value="">Select catalog product to suggest...</option>
                    {catalogProducts.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.product_code ? ` (${p.product_code})` : ""}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="f-notes" className="text-xs font-medium text-muted-foreground">Enquiry Notes</label>
                  <input id="f-notes" type="text" placeholder="Color, size, budget, area..." value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:ring-1 focus:ring-primary" />
                </div>
              </div>

              <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.log_non_stock}
                    onChange={(e) => setForm({ ...form, log_non_stock: e.target.checked })}
                    className="rounded border-amber-500"
                  />
                  Requested item is NOT in stock (also save to Non-Stock Demand DB &amp; Purchase Needs)
                </label>
                {form.log_non_stock ? (
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <input
                      type="text"
                      placeholder="Missing item name / brand *"
                      value={form.non_stock_item_name}
                      onChange={(e) => setForm({ ...form, non_stock_item_name: e.target.value })}
                      className="md:col-span-2 h-9 rounded-md border border-input bg-background px-3 text-xs"
                    />
                    <input
                      type="number"
                      min="1"
                      placeholder="Qty"
                      value={form.non_stock_qty}
                      onChange={(e) => setForm({ ...form, non_stock_qty: e.target.value })}
                      className="h-9 rounded-md border border-input bg-background px-3 text-xs"
                    />
                    <input
                      type="text"
                      placeholder="Budget / Asked ₹"
                      value={form.non_stock_budget}
                      onChange={(e) => setForm({ ...form, non_stock_budget: e.target.value })}
                      className="h-9 rounded-md border border-input bg-background px-3 text-xs"
                    />
                  </div>
                ) : null}
              </div>
              
              <div className="mt-6 flex justify-end gap-3 border-t border-border pt-4">
                <button onClick={() => setShowAddForm(false)} className="px-4 py-2 text-sm font-medium hover:bg-muted rounded-md transition-colors">
                  Cancel
                </button>
                <button disabled={addBusy} onClick={() => void handleAdd()} className="px-6 py-2 text-sm font-medium bg-primary text-primary-foreground rounded-md hover:opacity-90 disabled:opacity-50 transition-opacity">
                  {addBusy ? "Saving..." : "Create Lead"}
                </button>
              </div>
            </div>
          )}

          {/* Table */}
          <div className="bg-card border border-border rounded-xl min-h-[400px] overflow-hidden">
            {loading ? (
              <div className="flex justify-center items-center h-[400px] text-muted-foreground text-sm animate-pulse">Loading leads...</div>
            ) : error ? (
              <div className="p-12 text-center text-red-600 text-sm">{error}</div>
            ) : rows.length === 0 ? (
              <div className="p-12">
                <EmptyState title="No leads found" description="Adjust your filters or create a new lead." tone="default" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead className="bg-muted/50 text-muted-foreground text-xs uppercase tracking-wider text-left border-b border-border">
                    <tr>
                      <th className="px-6 py-4 font-medium">Lead Info</th>
                      <th className="px-6 py-4 font-medium">Interest &amp; Product</th>
                      <th className="px-6 py-4 font-medium">Stage</th>
                      <th className="px-6 py-4 font-medium">Assigned To</th>
                      <th className="px-6 py-4 font-medium">Follow-up / Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((row) => {
                      const overdue = row.next_follow_up_at && new Date(row.next_follow_up_at) <= new Date();
                      return (
                        <tr
                          key={row.id}
                          onClick={() => (window.location.href = `${ROUTES.admin.crmLeads}/${row.id}`)}
                          className="hover:bg-muted/30 transition-colors cursor-pointer group"
                        >
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-foreground group-hover:text-primary transition-colors">{row.name}</span>
                              <span className="text-[10px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded">#{row.id}</span>
                              {row.registered_customer ? (
                                <Link
                                  href={`/admin/customers/${row.registered_customer.id}`}
                                  onClick={(e) => e.stopPropagation()}
                                  title={row.registered_customer.matched_by === "converted"
                                    ? "Converted to a registered customer — open customer 360"
                                    : "Existing registered customer with this phone — open customer 360"}
                                  className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100"
                                >
                                  <UserCheck className="w-3 h-3" /> Registered
                                </Link>
                              ) : null}
                              {row.registered_customer && row.stage !== "CONVERTED" ? (
                                <button
                                  type="button"
                                  disabled={reconcilingId === row.id}
                                  onClick={(e) => { e.stopPropagation(); void handleReconcile(row.id); }}
                                  title={row.registered_customer.matched_by === "converted"
                                    ? "Linked to a registered customer but stage isn't Converted. Click to reconcile (advances the stage)."
                                    : "Matches a registered customer by phone. Click to reconcile (links the customer and converts)."}
                                  className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 hover:bg-amber-100 disabled:opacity-50"
                                >
                                  <AlertCircle className="w-3 h-3" /> {reconcilingId === row.id ? "Reconciling…" : "Reconcile"}
                                </button>
                              ) : null}
                            </div>
                            <div className="text-xs text-muted-foreground mt-1 flex flex-col gap-0.5">
                              <span>{row.phone}</span>
                              <span className="opacity-75">{LEAD_SOURCE_LABELS[row.source] || row.source}</span>
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <span className="inline-flex items-center px-2 py-1 rounded text-xs font-medium bg-muted">
                              {row.interested_plan_type === "LUCKY_PLAN"
                                ? "SFEMI"
                                : row.interested_plan_type?.replace("_", " ") || "Not specified"}
                            </span>
                            {row.product_name ? (
                              <div className="mt-1 text-xs font-medium text-foreground">{row.product_name}</div>
                            ) : null}
                            {row.notes ? (
                              <div className="mt-0.5 line-clamp-1 max-w-[220px] text-[11px] text-muted-foreground">{row.notes}</div>
                            ) : null}
                          </td>
                          <td className="px-6 py-4">
                            <span className={cn("inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border", STAGE_BADGE[row.stage] || "bg-gray-100 text-muted-foreground border-gray-200")}>
                              {LEAD_STAGE_LABELS[row.stage] || row.stage}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-2">
                              {row.assigned_to_full_name || row.assigned_to_username ? (
                                <span className="text-sm font-medium">{row.assigned_to_full_name || row.assigned_to_username}</span>
                              ) : (
                                <span className="text-xs text-muted-foreground italic">Unassigned</span>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            {row.next_follow_up_at ? (
                              <div className={cn("flex items-center gap-1.5 text-xs font-medium", overdue ? "text-rose-600" : "text-muted-foreground")}>
                                <Clock className="w-3.5 h-3.5" />
                                {formatDt(row.next_follow_up_at)}
                              </div>
                            ) : (
                              <span className="text-muted-foreground text-xs">No follow-up set</span>
                            )}
                            <div className="mt-2 flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                              {row.phone ? (
                                <a
                                  href={`tel:${row.phone}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium hover:bg-muted"
                                >
                                  <Phone className="w-3 h-3" /> Call
                                </a>
                              ) : null}
                              <a
                                href={buildLeadWhatsAppUrl(row)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                              >
                                <MessageCircle className="w-3 h-3" /> WhatsApp
                              </a>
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
          
          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-4">
              <span className="text-sm text-muted-foreground">Showing page {page} of {totalPages}</span>
              <div className="flex gap-2">
                <button disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="px-4 py-2 text-sm font-medium rounded-lg border border-border hover:bg-muted disabled:opacity-50 transition-colors">Previous</button>
                <button disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} className="px-4 py-2 text-sm font-medium rounded-lg border border-border hover:bg-muted disabled:opacity-50 transition-colors">Next</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* -- Online Enquiries Tab ------------------------------ */}
      {activeTab === "enquiries" && (
        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
          <div className="bg-card border border-border rounded-xl min-h-[400px] overflow-hidden">
            {publicLoading ? (
              <div className="flex justify-center items-center h-[400px] text-muted-foreground text-sm animate-pulse">Loading online enquiries...</div>
            ) : publicLeads.length === 0 ? (
              <div className="p-12">
                <EmptyState title="No new enquiries" description="The public website enquiry inbox is empty." tone="info" />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead className="bg-muted/50 text-muted-foreground text-xs uppercase tracking-wider text-left border-b border-border">
                    <tr>
                      <th className="px-6 py-4 font-medium">Visitor details</th>
                      <th className="px-6 py-4 font-medium">Source / Time</th>
                      <th className="px-6 py-4 font-medium">Pipeline Status</th>
                      <th className="px-6 py-4 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {publicLeads.map((pl) => {
                      const promoted = (pl.crm_pipeline_lead?.length ?? 0) > 0;
                      const crmLead = pl.crm_pipeline_lead?.[0];
                      return (
                        <Fragment key={pl.id}>
                        <tr className="hover:bg-muted/30 transition-colors">
                          <td className="px-6 py-4">
                            <div className="font-semibold text-foreground">{pl.name}</div>
                            <div className="text-xs text-muted-foreground mt-1 flex gap-2">
                              <span>{pl.phone}</span>
                              {pl.email && <span>· {pl.email}</span>}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-blue-50 text-blue-700 border border-blue-200">
                              {pl.source || "WEBSITE"}
                            </span>
                            {pl.intent && ENQUIRY_INTENT_LABELS[pl.intent] ? (
                              <span className="ml-1 inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-violet-50 text-violet-700 border border-violet-200">
                                {ENQUIRY_INTENT_LABELS[pl.intent]}
                              </span>
                            ) : null}
                            <div className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {formatDt(pl.created_at)}
                            </div>
                          </td>
                          <td className="px-6 py-4">
                            {promoted && crmLead ? (
                              <div className="flex items-center gap-2">
                                <CheckCircle className="w-4 h-4 text-green-500" />
                                <div className="text-xs font-medium text-green-700">In Pipeline</div>
                                <span className="mx-1 text-muted-foreground">·</span>
                                <span className="text-xs text-muted-foreground">{LEAD_STAGE_LABELS[crmLead.stage as LeadStage] || crmLead.stage}</span>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 text-orange-500" />
                                <span className="text-xs font-medium text-orange-700">Awaiting Review</span>
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4 text-right">
                            {promoted && crmLead ? (
                              <Link
                                href={`${ROUTES.admin.crmLeads}/${crmLead.id}`}
                                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md border border-border bg-background hover:bg-muted transition-colors"
                              >
                                View Lead <ChevronRight className="w-3 h-3" />
                              </Link>
                            ) : (
                              <button
                                disabled={promotingId === pl.id}
                                onClick={() => void handlePromote(pl.id)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors shadow-sm"
                              >
                                {promotingId === pl.id ? "Promoting..." : (
                                  <>Convert to Lead <ArrowRight className="w-3.5 h-3.5" /></>
                                )}
                              </button>
                            )}
                          </td>
                        </tr>
                        {pl.converted_customer_id ? (
                          // Existing customer's estimate/quotation enquiry: their
                          // per-product position, on demand, across the full row.
                          <tr>
                            <td colSpan={4} className="px-6 pb-4 pt-0">
                              <CustomerPostureToggle customerId={pl.converted_customer_id} />
                            </td>
                          </tr>
                        ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
      {/* -- Non-Stock Item Demand (Customer Database) Tab ----- */}
      {activeTab === "demand" && (
        <div className="space-y-5">
          {demandNotice ? (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-800 dark:text-emerald-200">
              {demandNotice}
            </div>
          ) : null}

          <form
            onSubmit={(e) => void handleQuickDemandSubmit(e)}
            className="rounded-xl border border-amber-500/30 bg-card p-5 shadow-sm space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-foreground">Quick Log Non-Stock Item Enquiry / Price Ask</h3>
                <p className="text-xs text-muted-foreground">
                  Walk-in বা ফোন কাস্টমার যে জিনিসটা স্টোরে নেই বা দাম জানতে চেয়েছে, ১০ সেকেন্ডে এখানে সেভ করুন — সরাসরি Purchase Needs-এ চলে যাবে।
                </p>
              </div>
              <Link
                href="/admin/inventory/purchase-needs"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold hover:bg-muted"
              >
                Open Purchase Needs (PO) <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-6 gap-2.5">
              <input
                type="text"
                required
                placeholder="Missing item name / size / brand *"
                value={quickDemandForm.item_name}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, item_name: e.target.value })}
                className="md:col-span-2 h-9 rounded-md border border-input bg-background px-3 text-xs"
              />
              <input
                type="number"
                min="1"
                placeholder="Qty"
                value={quickDemandForm.quantity}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, quantity: e.target.value })}
                className="h-9 rounded-md border border-input bg-background px-3 text-xs"
              />
              <input
                type="text"
                placeholder="Customer name"
                value={quickDemandForm.customer_name}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, customer_name: e.target.value })}
                className="h-9 rounded-md border border-input bg-background px-3 text-xs"
              />
              <input
                type="tel"
                placeholder="Phone (optional)"
                value={quickDemandForm.customer_phone}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, customer_phone: e.target.value })}
                className="h-9 rounded-md border border-input bg-background px-3 text-xs"
              />
              <input
                type="text"
                placeholder="Budget / Asked ₹"
                value={quickDemandForm.asked_price_or_budget}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, asked_price_or_budget: e.target.value })}
                className="h-9 rounded-md border border-input bg-background px-3 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={quickDemandForm.enquiry_type}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, enquiry_type: e.target.value })}
                className="h-9 rounded-md border border-input bg-background px-3 text-xs"
              >
                <option value="PRICE_ASK">Price Ask Only</option>
                <option value="WANT_TO_ORDER">Ready to Order (Bring Stock)</option>
              </select>
              <input
                type="text"
                placeholder="Color / brand / area / note..."
                value={quickDemandForm.note}
                onChange={(e) => setQuickDemandForm({ ...quickDemandForm, note: e.target.value })}
                className="flex-1 min-w-[200px] h-9 rounded-md border border-input bg-background px-3 text-xs"
              />
              <button
                type="submit"
                disabled={quickDemandBusy}
                className="h-9 rounded-md bg-amber-600 px-4 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {quickDemandBusy ? "Saving..." : "+ Log Missing Item"}
              </button>
            </div>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full max-w-sm">
              <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search missing item, customer or phone..."
                value={demandSearch}
                onChange={(e) => setDemandSearch(e.target.value)}
                className="w-full h-9 pl-9 pr-3 rounded-lg border border-border bg-background text-sm"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px] font-bold">
                {([
                  ["bn", "বাংলা WA"],
                  ["hi", "हिन्दी WA"],
                  ["en", "EN WA"],
                ] as Array<[NotifyLang, string]>).map(([code, lbl]) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setNotifyLang(code)}
                    className={`rounded-md px-2.5 py-1 transition ${
                      notifyLang === code
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <span className="text-xs text-muted-foreground">
                {demandData?.unique_items ?? 0} unique item(s) · {demandData?.total_entries ?? 0} enquiries
              </span>
            </div>
          </div>

          {/* Buying Signal Filter Pills */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSignalFilter("")}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                signalFilter === ""
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:bg-muted"
              }`}
            >
              All ({demandData?.unique_items ?? 0})
            </button>
            {(["STOCK_NOW", "TRIAL_1_PC", "WATCH_PREORDER"] as BuyingSignal[]).map((sig) => (
              <button
                key={sig}
                type="button"
                onClick={() => setSignalFilter(signalFilter === sig ? "" : sig)}
                className={`rounded-full border px-3 py-1 text-xs font-bold transition ${
                  signalFilter === sig
                    ? "border-primary bg-primary text-primary-foreground"
                    : BUYING_SIGNAL_META[sig].badge
                }`}
              >
                {BUYING_SIGNAL_META[sig].label} ({demandData?.signal_counts?.[sig] ?? 0})
              </button>
            ))}
          </div>

          <div className="bg-card border border-border rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b border-border bg-muted/40 text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Most Requested Non-Stock Products (Stock Intelligence &amp; Back-in-Stock Recall)
            </div>
            {demandLoading ? (
              <div className="p-10 text-center text-sm text-muted-foreground animate-pulse">Loading demand database...</div>
            ) : !demandData || demandData.grouped_by_item.length === 0 ? (
              <div className="p-10">
                <EmptyState
                  title="No non-stock enquiries logged yet"
                  description="Use the quick form above whenever a walk-in or phone visitor asks for a product you do not carry in stock."
                  tone="info"
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead className="bg-muted/30 text-muted-foreground text-xs uppercase tracking-wider text-left border-b border-border">
                    <tr>
                      <th className="px-5 py-3 font-medium">Requested Product</th>
                      <th className="px-5 py-3 font-medium">Buying Signal</th>
                      <th className="px-5 py-3 font-medium">Demand</th>
                      <th className="px-5 py-3 font-medium">Price Band (Asked ₹)</th>
                      <th className="px-5 py-3 font-medium">Back-in-Stock Recall (WhatsApp)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {demandData.grouped_by_item
                      .filter((g) => !signalFilter || (g.buying_signal ?? "WATCH_PREORDER") === signalFilter)
                      .map((g) => {
                        const sig = g.buying_signal ?? "WATCH_PREORDER";
                        const meta = BUYING_SIGNAL_META[sig];
                        const contacts = g.customer_contacts ?? [];
                        const priceBand = g.avg_budget
                          ? g.min_budget && g.max_budget && g.min_budget !== g.max_budget
                            ? `Avg ₹${Number(g.avg_budget).toLocaleString("en-IN")} (₹${Number(g.min_budget).toLocaleString("en-IN")}–₹${Number(g.max_budget).toLocaleString("en-IN")})`
                            : `Avg ₹${Number(g.avg_budget).toLocaleString("en-IN")}`
                          : g.latest_budget || "—";
                        return (
                          <tr key={g.item_name} className="hover:bg-muted/20 align-top">
                            <td className="px-5 py-3">
                              <div className="font-semibold text-foreground">{g.item_name}</div>
                              {g.buying_signal_reason ? (
                                <div className="mt-0.5 text-[11px] text-muted-foreground">{g.buying_signal_reason}</div>
                              ) : null}
                            </td>
                            <td className="px-5 py-3">
                              <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${meta.badge}`}>
                                {meta.label}
                              </span>
                            </td>
                            <td className="px-5 py-3 text-xs">
                              <div className="font-bold text-foreground">
                                {g.enquiry_count} ask(s) · Qty {parseFloat(g.total_qty).toLocaleString("en-IN")}
                              </div>
                              <div className="text-muted-foreground">
                                {g.ready_to_order_count ?? 0} order · {g.price_ask_count ?? 0} price ask
                              </div>
                            </td>
                            <td className="px-5 py-3 text-xs font-medium text-foreground">{priceBand}</td>
                            <td className="px-5 py-3">
                              {contacts.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {contacts.slice(0, 4).map((c, idx) =>
                                    c.phone ? (
                                      <a
                                        key={`${c.phone}-${idx}`}
                                        href={buildBackInStockWaUrl(g.item_name, c.name, c.phone, notifyLang)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                      >
                                        <MessageCircle className="w-3 h-3" /> {c.name}
                                      </a>
                                    ) : (
                                      <span key={`${c.name}-${idx}`} className="rounded bg-muted px-2 py-1 text-[11px] text-muted-foreground">
                                        {c.name}
                                      </span>
                                    )
                                  )}
                                  {contacts.length > 4 ? (
                                    <span className="self-center text-[11px] text-muted-foreground">+{contacts.length - 4} more</span>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">Walk-in (no phone)</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {demandData && demandData.results.length > 0 ? (
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <div className="px-5 py-3 border-b border-border bg-muted/40 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Individual Customer Enquiry Log
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead className="bg-muted/20 text-muted-foreground uppercase text-left border-b border-border">
                    <tr>
                      <th className="px-4 py-2.5">Need No</th>
                      <th className="px-4 py-2.5">Item</th>
                      <th className="px-4 py-2.5">Qty</th>
                      <th className="px-4 py-2.5">Customer / Phone</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {demandData.results.map((r) => (
                      <tr key={r.id} className="hover:bg-muted/20">
                        <td className="px-4 py-2.5 font-mono">{r.need_no}</td>
                        <td className="px-4 py-2.5 font-semibold text-foreground">{r.item_name}</td>
                        <td className="px-4 py-2.5">{parseFloat(r.quantity)}</td>
                        <td className="px-4 py-2.5">
                          <div>{r.customer_name || "Walk-in"}</div>
                          {r.customer_phone ? (
                            <div className="mt-0.5 flex items-center gap-2">
                              <a href={`tel:${r.customer_phone}`} className="text-primary hover:underline">{r.customer_phone}</a>
                              <a
                                href={buildBackInStockWaUrl(r.item_name, r.customer_name, r.customer_phone, notifyLang)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline dark:text-emerald-300"
                              >
                                <MessageCircle className="w-3 h-3" /> Notify
                              </a>
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="rounded bg-muted px-2 py-0.5 font-semibold">{r.status}</span>
                        </td>
                        <td className="px-4 py-2.5 max-w-[260px] truncate text-muted-foreground" title={r.note}>
                          {r.asked_price_or_budget ? `[₹${r.asked_price_or_budget}] ` : ""}{r.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </ERPPageShell>
  );
}

const Activity = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
);

