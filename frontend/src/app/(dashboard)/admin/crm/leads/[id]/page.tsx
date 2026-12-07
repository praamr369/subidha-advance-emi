"use client";

import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { LeadQualificationPanel } from "@/components/lead/LeadQualification";
import { ROUTES } from "@/lib/routes";
import { apiFetch } from "@/lib/api";
import ProductPostureCard, {
  normalizeProductPosture,
  type ProductPosture,
} from "@/components/customers/ProductPostureCard";
import {
  listAdminCustomerKycDocuments,
  uploadAdminCustomerKycDocument,
  type CustomerKycDocumentRecord,
} from "@/services/customer";
import {
  assignLead,
  cancelFollowUpTask,
  completeFollowUpTask,
  convertLead,
  createLeadTask,
  createOpportunity,
  getCrmStaffList,
  getInternalLeadDetail,
  moveLeadStage,
  updateInternalLead,
  updateOpportunityStage,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  LEAD_STAGES,
  VALID_TRANSITIONS,
  type FollowUpTask,
  type InternalLeadDetail,
  type LeadPlanType,
  type LeadSource,
  type LeadStage,
  type Opportunity,
  type StaffUser,
} from "@/services/crm-module";

function formatDt(value?: string | null) {
  if (!value) return "—";
  try { return new Date(value).toLocaleString("en-IN"); } catch { return value; }
}
function formatDate(value?: string | null) {
  if (!value) return "—";
  try { return new Date(value).toLocaleDateString("en-IN"); } catch { return value; }
}

function StageBadge({ stage }: { stage: LeadStage }) {
  const colors: Record<string, string> = {
    NEW: "bg-blue-100 text-blue-800",
    CONTACTED: "bg-purple-100 text-purple-800",
    INTERESTED: "bg-yellow-100 text-yellow-800",
    KYC_PENDING: "bg-orange-100 text-orange-800",
    READY_TO_CONVERT: "bg-teal-100 text-teal-800",
    CONVERTED: "bg-green-100 text-green-800",
    LOST: "bg-gray-100 text-muted-foreground",
  };
  return (
    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide ${colors[stage] || "bg-gray-100 text-muted-foreground"}`}>
      {LEAD_STAGE_LABELS[stage] || stage}
    </span>
  );
}

function TaskRow({ task, onComplete, onCancel }: {
  task: FollowUpTask;
  onComplete: (id: number) => Promise<void>;
  onCancel: (id: number) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const overdue = task.is_overdue;

  return (
    <tr className="border-t border-border/60">
      <td className="px-4 py-3 text-sm">
        <div className={`font-medium ${overdue ? "text-orange-700" : "text-foreground"}`}>
          {formatDt(task.due_at)}
          {overdue && task.status === "OPEN" ? <span className="ml-2 text-[10px] font-bold text-orange-600 uppercase">Overdue</span> : null}
        </div>
        {task.call_note ? <div className="mt-0.5 text-xs text-muted-foreground">{task.call_note}</div> : null}
      </td>
      <td className="px-4 py-3 text-sm text-muted-foreground">{task.assigned_to_username || "—"}</td>
      <td className="px-4 py-3 text-sm">
        <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
          task.status === "DONE" ? "bg-green-100 text-green-700" :
          task.status === "CANCELLED" ? "bg-gray-100 text-muted-foreground" :
          overdue ? "bg-orange-100 text-orange-700" : "bg-blue-100 text-blue-700"
        }`}>{task.status}</span>
      </td>
      <td className="px-4 py-3">
        {task.status === "OPEN" ? (
          <div className="flex gap-2">
            <button
              disabled={busy}
              onClick={async () => { setBusy(true); try { await onComplete(task.id); } finally { setBusy(false); } }}
              className="rounded-lg border border-green-300 bg-green-50 px-2.5 py-1 text-xs font-medium text-green-700 hover:bg-green-100 disabled:opacity-50"
            >
              {busy ? "…" : "Complete"}
            </button>
            <button
              disabled={busy}
              onClick={async () => { setBusy(true); try { await onCancel(task.id); } finally { setBusy(false); } }}
              className="rounded-lg border border-gray-300 bg-gray-50 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-gray-100 disabled:opacity-50"
            >
              {busy ? "…" : "Cancel"}
            </button>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{formatDt(task.completed_at)}</span>
        )}
      </td>
    </tr>
  );
}

function OppRow({ opp, onStageChange }: {
  opp: Opportunity;
  onStageChange: (id: number, stage: "OPEN" | "WON" | "LOST") => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  // An opportunity can be tied to an existing customer (even before the lead
  // converts, or to a different customer), so it gets its own on-demand view
  // of that customer's per-product position.
  const [postureOpen, setPostureOpen] = useState(false);
  const [posture, setPosture] = useState<ProductPosture | null>(null);
  const [postureState, setPostureState] = useState<"idle" | "loading" | "error">("idle");

  const togglePosture = () => {
    const next = !postureOpen;
    setPostureOpen(next);
    if (!next || !opp.customer || posture || postureState === "loading") return;
    setPostureState("loading");
    apiFetch<unknown>(`/admin/customers/${opp.customer}/product-posture/`, { cache: "no-store" })
      .then((data) => {
        setPosture(normalizeProductPosture(data));
        setPostureState("idle");
      })
      .catch(() => {
        setPosture(null);
        setPostureState("error");
      });
  };

  return (
    <>
    <tr className="border-t border-border/60">
      <td className="px-4 py-3 text-sm font-medium text-foreground">{opp.title}</td>
      <td className="px-4 py-3 text-sm text-muted-foreground">₹{Number(opp.estimated_value).toLocaleString("en-IN")}</td>
      <td className="px-4 py-3 text-sm">
        <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
          opp.stage === "WON" ? "bg-green-100 text-green-700" :
          opp.stage === "LOST" ? "bg-gray-100 text-muted-foreground" : "bg-blue-100 text-blue-700"
        }`}>{opp.stage}</span>
      </td>
      <td className="px-4 py-3 text-sm text-muted-foreground">{formatDate(opp.expected_close_date)}</td>
      <td className="px-4 py-3">
        {opp.stage === "OPEN" ? (
          <div className="flex gap-2">
            {(["WON", "LOST"] as const).map((s) => (
              <button
                key={s}
                disabled={busy}
                onClick={async () => { setBusy(true); try { await onStageChange(opp.id, s); } finally { setBusy(false); } }}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
                  s === "WON" ? "border-green-300 bg-green-50 text-green-700 hover:bg-green-100" :
                  "border-gray-300 bg-gray-50 text-muted-foreground hover:bg-gray-100"
                }`}
              >
                {busy ? "…" : s}
              </button>
            ))}
          </div>
        ) : null}
        {opp.customer ? (
          <button
            type="button"
            onClick={togglePosture}
            aria-expanded={postureOpen}
            className="mt-2 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted"
          >
            {postureOpen ? "Hide customer position" : "Customer position"}
          </button>
        ) : null}
      </td>
    </tr>
    {postureOpen && opp.customer ? (
      <tr className="border-t border-border/40 bg-muted/20">
        <td colSpan={5} className="px-4 py-3">
          {postureState === "loading" ? (
            <p className="text-sm text-muted-foreground">Loading customer position…</p>
          ) : postureState === "error" ? (
            <p className="text-sm text-muted-foreground">Customer position is unavailable right now.</p>
          ) : posture ? (
            <ProductPostureCard posture={posture} title="Customer position by product" />
          ) : null}
        </td>
      </tr>
    ) : null}
    </>
  );
}

const PLAN_TYPES: { value: LeadPlanType; label: string }[] = [
  { value: "LUCKY_PLAN", label: "SFEMI" },
  { value: "DIRECT_SALE", label: "Direct Sale" },
  { value: "RENT", label: "Rent" },
  { value: "LEASE", label: "Lease" },
];
const SOURCES = Object.entries(LEAD_SOURCE_LABELS).map(([value, label]) => ({ value, label }));

const KYC_DOC_TYPES: { value: string; label: string }[] = [
  { value: "AADHAAR", label: "Aadhaar Card" },
  { value: "PAN", label: "PAN Card" },
  { value: "PASSPORT", label: "Passport" },
  { value: "DRIVING_LICENSE", label: "Driving License" },
  { value: "VOTER_ID", label: "Voter ID" },
  { value: "OTHER", label: "Other" },
];

export default function AdminCrmLeadDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = String(params.id);

  const [detail, setDetail] = useState<InternalLeadDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // edit form
  const [showEditForm, setShowEditForm] = useState(false);
  const [editForm, setEditForm] = useState({ name: "", phone: "", email: "", address: "", source: "" as string, interested_plan_type: "LUCKY_PLAN" as LeadPlanType, next_follow_up_at: "", notes: "" });
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // assign form
  const [showAssignForm, setShowAssignForm] = useState(false);
  const [staffList, setStaffList] = useState<StaffUser[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [assignUserId, setAssignUserId] = useState<string>("");
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  // task form
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskDue, setTaskDue] = useState("");
  const [taskNote, setTaskNote] = useState("");
  const [taskBusy, setTaskBusy] = useState(false);

  // opp form
  const [showOppForm, setShowOppForm] = useState(false);
  const [oppTitle, setOppTitle] = useState("");
  const [oppValue, setOppValue] = useState("");
  const [oppDate, setOppDate] = useState("");
  const [oppBusy, setOppBusy] = useState(false);

  const [stageBusy, setStageBusy] = useState(false);
  const [convertBusy, setConvertBusy] = useState(false);

  // stage transition modal
  const [pendingStage, setPendingStage] = useState<LeadStage | null>(null);
  const [stageNote, setStageNote] = useState("");
  const [stageFollowUp, setStageFollowUp] = useState("");
  const [stageError, setStageError] = useState<string | null>(null);

  // KYC (available once a customer is linked at KYC_PENDING)
  const [kycDocs, setKycDocs] = useState<CustomerKycDocumentRecord[]>([]);
  const [kycStatus, setKycStatus] = useState<string>("PENDING");
  const [kycDocType, setKycDocType] = useState("AADHAAR");
  const [kycFile, setKycFile] = useState<File | null>(null);
  const [kycBusy, setKycBusy] = useState(false);
  const [kycError, setKycError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getInternalLeadDetail(id);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load lead detail.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  // Populate edit form when detail loads
  useEffect(() => {
    if (detail?.lead) {
      const l = detail.lead;
      setEditForm({
        name: l.name,
        phone: l.phone,
        email: l.email || "",
        address: l.address || "",
        source: l.source || "WALK_IN",
        interested_plan_type: l.interested_plan_type,
        next_follow_up_at: l.next_follow_up_at ? new Date(l.next_follow_up_at).toISOString().slice(0, 16) : "",
        notes: l.notes || "",
      });
    }
  }, [detail?.lead]);

  const handleOpenAssign = async () => {
    setShowAssignForm(true);
    setAssignError(null);
    if (staffList.length === 0) {
      setStaffLoading(true);
      try {
        const data = await getCrmStaffList();
        setStaffList(data.results);
        setAssignUserId(String(detail?.lead.assigned_to ?? ""));
      } catch {
        setAssignError("Could not load staff list.");
      } finally {
        setStaffLoading(false);
      }
    } else {
      setAssignUserId(String(detail?.lead.assigned_to ?? ""));
    }
  };

  const handleAssign = async () => {
    setAssignBusy(true);
    setAssignError(null);
    try {
      const uid = assignUserId === "" ? null : Number(assignUserId);
      const updated = await assignLead(id, uid);
      setDetail((prev) => prev ? { ...prev, lead: { ...prev.lead, ...updated } } : null);
      setShowAssignForm(false);
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : "Failed to assign lead.");
    } finally {
      setAssignBusy(false);
    }
  };

  const handleEdit = async () => {
    setEditBusy(true);
    setEditError(null);
    try {
      await updateInternalLead(id, {
        name: editForm.name.trim(),
        phone: editForm.phone.trim(),
        email: editForm.email.trim() || undefined,
        address: editForm.address.trim() || undefined,
        source: editForm.source || undefined,
        interested_plan_type: editForm.interested_plan_type,
        next_follow_up_at: editForm.next_follow_up_at ? new Date(editForm.next_follow_up_at).toISOString() : null,
        notes: editForm.notes,
      });
      setShowEditForm(false);
      await load();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to update lead.");
    } finally {
      setEditBusy(false);
    }
  };

  const openStageModal = (stage: LeadStage) => {
    setPendingStage(stage);
    setStageNote("");
    setStageFollowUp("");
    setStageError(null);
  };

  const handleStageMove = async () => {
    if (!detail || !pendingStage) return;
    if (pendingStage === "LOST" && !stageNote.trim()) {
      setStageError("A reason is required when marking a lead as Lost.");
      return;
    }
    setStageBusy(true);
    setStageError(null);
    try {
      await moveLeadStage(id, pendingStage, {
        note: stageNote,
        next_follow_up_at: stageFollowUp ? new Date(stageFollowUp).toISOString() : null,
      });
      setPendingStage(null);
      // Reload so the new timeline activity + follow-up date appear.
      await load();
    } catch (err) {
      setStageError(err instanceof Error ? err.message : "Failed to move stage.");
    } finally {
      setStageBusy(false);
    }
  };

  const handleConvert = async () => {
    if (!detail) return;
    if (!confirm("Convert this lead to a customer? This cannot be undone.")) return;
    setConvertBusy(true);
    try {
      const result = await convertLead(id);
      router.push(`${ROUTES.admin.customers}/${result.customer_id}`);
    } finally {
      setConvertBusy(false);
    }
  };

  const linkedCustomerId = detail?.lead.converted_customer ?? null;

  // Once converted, the lead's customer position across Advance EMI, rent/lease
  // and direct sales — the same breakdown as the customer pages.
  const [customerPosture, setCustomerPosture] = useState<ProductPosture | null>(null);
  const [customerPostureState, setCustomerPostureState] = useState<"idle" | "loading" | "error">("idle");

  useEffect(() => {
    if (!linkedCustomerId) {
      setCustomerPosture(null);
      setCustomerPostureState("idle");
      return;
    }
    let cancelled = false;
    setCustomerPostureState("loading");
    apiFetch<unknown>(`/admin/customers/${linkedCustomerId}/product-posture/`, { cache: "no-store" })
      .then((data) => {
        if (cancelled) return;
        setCustomerPosture(normalizeProductPosture(data));
        setCustomerPostureState("idle");
      })
      .catch(() => {
        if (cancelled) return;
        setCustomerPosture(null);
        setCustomerPostureState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [linkedCustomerId]);

  const loadKyc = useCallback(async (customerId: number) => {
    setKycError(null);
    try {
      const data = await listAdminCustomerKycDocuments(customerId);
      setKycDocs(data.results);
      setKycStatus(data.kyc_status);
    } catch (err) {
      setKycError(err instanceof Error ? err.message : "Could not load KYC documents.");
    }
  }, []);

  useEffect(() => {
    if (linkedCustomerId && (detail?.lead.stage === "KYC_PENDING" || detail?.lead.stage === "READY_TO_CONVERT")) {
      void loadKyc(linkedCustomerId);
    }
  }, [linkedCustomerId, detail?.lead.stage, loadKyc]);

  const handleKycUpload = async () => {
    if (!linkedCustomerId || !kycFile) return;
    setKycBusy(true);
    setKycError(null);
    try {
      await uploadAdminCustomerKycDocument(linkedCustomerId, {
        file: kycFile,
        document_type: kycDocType,
      });
      setKycFile(null);
      await loadKyc(linkedCustomerId);
    } catch (err) {
      setKycError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setKycBusy(false);
    }
  };

  const handleCompleteTask = async (taskId: number) => {
    await completeFollowUpTask(taskId);
    await load();
  };

  const handleCancelTask = async (taskId: number) => {
    await cancelFollowUpTask(taskId);
    await load();
  };

  const handleCreateTask = async () => {
    if (!taskDue) return;
    setTaskBusy(true);
    try {
      await createLeadTask(id, { due_at: new Date(taskDue).toISOString(), call_note: taskNote });
      setShowTaskForm(false);
      setTaskDue("");
      setTaskNote("");
      await load();
    } finally {
      setTaskBusy(false);
    }
  };

  const handleOppStageChange = async (oppId: number, stage: "OPEN" | "WON" | "LOST") => {
    await updateOpportunityStage(oppId, stage);
    await load();
  };

  const handleCreateOpp = async () => {
    if (!oppTitle.trim()) return;
    setOppBusy(true);
    try {
      await createOpportunity(id, {
        title: oppTitle.trim(),
        estimated_value: oppValue || "0",
        expected_close_date: oppDate || undefined,
      });
      setShowOppForm(false);
      setOppTitle("");
      setOppValue("");
      setOppDate("");
      await load();
    } finally {
      setOppBusy(false);
    }
  };

  const lead = detail?.lead;
  const canConvert = lead?.stage === "READY_TO_CONVERT";
  const nextStages = lead ? [...(VALID_TRANSITIONS[lead.stage] ?? [])] : [];
  if (lead?.converted_customer && !nextStages.includes("READY_TO_CONVERT") && lead.stage !== "CONVERTED" && lead.stage !== "LOST") {
    nextStages.push("READY_TO_CONVERT");
  }
  const kycApproved = ["VERIFIED", "APPROVED", "EXCEPTION_APPROVED"].includes(kycStatus);

  return (
    <ERPPageShell
      eyebrow="CRM"
      title={lead ? lead.name : "Lead Detail"}
      subtitle={lead ? `${lead.phone} · ${lead.source ? (LEAD_SOURCE_LABELS[lead.source] || lead.source) : ""}` : ""}
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "CRM", href: ROUTES.admin.crm },
        { label: "Leads", href: ROUTES.admin.crmLeads },
        { label: lead?.name || `Lead #${id}` },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
    >
      {loading ? <ERPLoadingState label="Loading lead…" /> : null}
      {!loading && error ? <ERPErrorState title="Unable to load lead" description={error} /> : null}

      {!loading && !error && detail && lead ? (
        <>
          {/* ── Lead qualification intelligence (score / SLA / readiness / dup) ── */}
          <LeadQualificationPanel qualification={detail.qualification} />

          {/* ── Identity + Stage ─────────────────────────────── */}
          <ERPSectionShell title="Lead profile" description="Contact details and current pipeline stage.">
            <div className="grid gap-6 md:grid-cols-2">
              {/* Info panel */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <StageBadge stage={lead.stage} />
                  <span className="text-xs text-muted-foreground">since {formatDt(lead.created_at)}</span>
                  {lead.public_lead_id ? (
                    <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] text-blue-700 font-medium">
                      From online enquiry #{lead.public_lead_id}
                    </span>
                  ) : null}
                </div>

                {showEditForm ? (
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <div className="text-sm font-semibold text-foreground">Edit Lead</div>
                    {editError ? <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{editError}</div> : null}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor="f-name" className="block text-xs font-medium mb-1">Name</label>
                        <input id="f-name" type="text" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                      </div>
                      <div>
                        <label htmlFor="f-phone" className="block text-xs font-medium mb-1">Phone</label>
                        <input id="f-phone" type="tel" value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                      </div>
                      <div>
                        <label htmlFor="f-email" className="block text-xs font-medium mb-1">Email</label>
                        <input id="f-email" type="email" value={editForm.email} onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                      </div>
                      <div>
                        <label htmlFor="f-address" className="block text-xs font-medium mb-1">Address</label>
                        <input id="f-address" type="text" value={editForm.address} onChange={(e) => setEditForm({ ...editForm, address: e.target.value })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                      </div>
                      <div>
                        <label htmlFor="f-lead-source" className="block text-xs font-medium mb-1">Lead source</label>
                        <select id="f-lead-source" value={editForm.source} onChange={(e) => setEditForm({ ...editForm, source: e.target.value })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm">
                          {SOURCES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="f-plan-interest" className="block text-xs font-medium mb-1">Plan interest</label>
                        <select id="f-plan-interest" value={editForm.interested_plan_type} onChange={(e) => setEditForm({ ...editForm, interested_plan_type: e.target.value as LeadPlanType })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm">
                          {PLAN_TYPES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="f-next-follow-up" className="block text-xs font-medium mb-1">Next follow-up</label>
                        <input id="f-next-follow-up" type="datetime-local" value={editForm.next_follow_up_at} onChange={(e) => setEditForm({ ...editForm, next_follow_up_at: e.target.value })} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor="f-notes" className="block text-xs font-medium mb-1">Notes</label>
                        <textarea id="f-notes" value={editForm.notes} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} rows={3} placeholder="General notes about this lead…" className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm resize-none" />
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button disabled={editBusy} onClick={() => void handleEdit()} className="rounded-xl border border-primary bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
                        {editBusy ? "Saving…" : "Save Changes"}
                      </button>
                      <button onClick={() => { setShowEditForm(false); setEditError(null); }} className="rounded-xl border border-border px-4 py-1.5 text-sm hover:bg-muted">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div><div className="text-xs text-muted-foreground">Name</div><div className="font-medium">{lead.name}</div></div>
                    <div><div className="text-xs text-muted-foreground">Phone</div><div className="font-medium">{lead.phone}</div></div>
                    {lead.email ? <div><div className="text-xs text-muted-foreground">Email</div><div>{lead.email}</div></div> : null}
                    {lead.address ? <div className="col-span-2"><div className="text-xs text-muted-foreground">Address</div><div>{lead.address}</div></div> : null}
                    <div><div className="text-xs text-muted-foreground">Source</div><div>{LEAD_SOURCE_LABELS[lead.source] || lead.source || "—"}</div></div>
                    <div><div className="text-xs text-muted-foreground">Plan interest</div><div>{lead.interested_plan_type?.replace("_", " ") || "—"}</div></div>
                    {lead.product_name ? <div><div className="text-xs text-muted-foreground">Product</div><div>{lead.product_name}</div></div> : null}
                    <div>
                      <div className="text-xs text-muted-foreground">Assigned to</div>
                      <div className="flex items-center gap-2">
                        <span>{lead.assigned_to_full_name || lead.assigned_to_username || "Unassigned"}</span>
                      </div>
                    </div>
                    {lead.next_follow_up_at ? (
                      <div>
                        <div className="text-xs text-muted-foreground">Next follow-up</div>
                        <div className={new Date(lead.next_follow_up_at) <= new Date() ? "text-orange-600 font-medium" : ""}>{formatDt(lead.next_follow_up_at)}</div>
                      </div>
                    ) : null}
                    {lead.converted_customer ? (
                      <div>
                        <div className="text-xs text-muted-foreground">
                          {lead.stage === "CONVERTED" ? "Converted customer" : "Linked customer (KYC)"}
                        </div>
                        <a href={`${ROUTES.admin.customers}/${lead.converted_customer}`} className="text-primary hover:underline underline-offset-4">
                          {lead.converted_customer_name || `Customer #${lead.converted_customer}`}
                        </a>
                      </div>
                    ) : null}
                    {lead.notes ? (
                      <div className="col-span-2">
                        <div className="text-xs text-muted-foreground">Notes</div>
                        <div className="mt-0.5 whitespace-pre-wrap text-sm text-foreground/80">{lead.notes}</div>
                      </div>
                    ) : null}
                    <div className="col-span-2 flex gap-2 pt-1">
                      <button
                        onClick={() => setShowEditForm(true)}
                        className="rounded-xl border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted"
                      >
                        Edit Details
                      </button>
                      <button
                        onClick={() => void handleOpenAssign()}
                        className="rounded-xl border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted"
                      >
                        {lead.assigned_to ? "Reassign" : "Assign"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Gap 5: Assign form */}
                {showAssignForm && !showEditForm ? (
                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="text-sm font-semibold mb-2">Assign Lead</div>
                    {assignError ? <div className="mb-2 text-xs text-red-600">{assignError}</div> : null}
                    {staffLoading ? <div className="text-xs text-muted-foreground">Loading staff…</div> : (
                      <div className="flex gap-2 items-center flex-wrap">
                        <select
                          value={assignUserId}
                          onChange={(e) => setAssignUserId(e.target.value)}
                          className="h-9 rounded-xl border border-border bg-background px-3 text-sm flex-1 min-w-40"
                        >
                          <option value="">— Unassign —</option>
                          {staffList.map((s) => (
                            <option key={s.id} value={String(s.id)}>{s.full_name} ({s.username})</option>
                          ))}
                        </select>
                        <button disabled={assignBusy} onClick={() => void handleAssign()} className="h-9 rounded-xl border border-primary bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
                          {assignBusy ? "…" : "Save"}
                        </button>
                        <button onClick={() => setShowAssignForm(false)} className="h-9 rounded-xl border border-border px-3 text-sm hover:bg-muted">Cancel</button>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {/* Stage actions */}
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Move Stage</div>
                <div className="flex flex-wrap gap-2">
                  {nextStages.filter((s) => s !== "LOST").map((stage) => {
                    const kycBlocked = stage === "READY_TO_CONVERT" && !kycApproved;
                    return (
                      <button
                        key={stage}
                        disabled={stageBusy || kycBlocked}
                        onClick={() => openStageModal(stage)}
                        title={kycBlocked ? "KYC must be approved before Ready to Convert." : undefined}
                        className="rounded-xl border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        → {LEAD_STAGE_LABELS[stage]}
                      </button>
                    );
                  })}
                  {lead.stage !== "LOST" ? (
                    <button
                      disabled={stageBusy}
                      onClick={() => openStageModal("LOST")}
                      className="rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                    >
                      Mark Lost
                    </button>
                  ) : null}
                  {lead.stage === "LOST" ? (
                    <button
                      disabled={stageBusy}
                      onClick={() => openStageModal("NEW")}
                      className="rounded-xl border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50"
                    >
                      Re-open (→ New)
                    </button>
                  ) : null}
                </div>
                {canConvert ? (
                  <button
                    disabled={convertBusy}
                    onClick={() => void handleConvert()}
                    className="mt-3 w-full rounded-xl border border-green-300 bg-green-600 px-4 py-2 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                  >
                    {convertBusy ? "Converting…" : "Convert to Customer"}
                  </button>
                ) : null}

              </div>
            </div>
          </ERPSectionShell>

          {/* ── Customer position (once converted) ──── */}
          {linkedCustomerId ? (
            <ERPSectionShell
              title="Customer Position by Product"
              description="This lead's customer — Advance EMI, rent/lease and direct-sale position, the same breakdown as the customer pages."
            >
              {customerPostureState === "loading" ? (
                <p className="text-sm text-muted-foreground">Loading customer position…</p>
              ) : customerPostureState === "error" ? (
                <p className="text-sm text-muted-foreground">Customer position is unavailable right now.</p>
              ) : customerPosture ? (
                <ProductPostureCard posture={customerPosture} />
              ) : null}
            </ERPSectionShell>
          ) : null}

          {/* ── KYC (during KYC_PENDING / READY_TO_CONVERT) ──── */}
          {(lead.stage === "KYC_PENDING" || lead.stage === "READY_TO_CONVERT") ? (
            <ERPSectionShell
              title="KYC Documents"
              description="Collect and verify identity documents before converting this lead to a customer."
            >
              {!linkedCustomerId ? (
                <div className="rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-800">
                  No customer record is linked yet. Re-enter the KYC stage to create the
                  customer record used to hold these documents.
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Overall KYC status:</span>
                    <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold uppercase ${
                      kycStatus === "APPROVED" ? "bg-green-100 text-green-700"
                        : kycStatus === "REJECTED" ? "bg-red-100 text-red-700"
                        : "bg-orange-100 text-orange-700"
                    }`}>{kycStatus}</span>
                  </div>

                  {kycError ? (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{kycError}</div>
                  ) : null}

                  {/* Upload */}
                  <div className="rounded-xl border border-border bg-card p-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label htmlFor="f-document-type" className="block text-xs font-medium mb-1">Document type</label>
                        <select id="f-document-type"
                          value={kycDocType}
                          onChange={(e) => setKycDocType(e.target.value)}
                          className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm"
                        >
                          {KYC_DOC_TYPES.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label htmlFor="f-file-pdf-image" className="block text-xs font-medium mb-1">File (PDF / image)</label>
                        <input id="f-file-pdf-image"
                          type="file"
                          accept="image/*,application/pdf"
                          onChange={(e) => setKycFile(e.target.files?.[0] ?? null)}
                          className="w-full text-sm file:mr-3 file:rounded-lg file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-sm"
                        />
                      </div>
                    </div>
                    <div className="mt-3">
                      <button
                        disabled={!kycFile || kycBusy}
                        onClick={() => void handleKycUpload()}
                        className="rounded-xl border border-primary bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                      >
                        {kycBusy ? "Uploading…" : "Upload Document"}
                      </button>
                    </div>
                  </div>

                  {/* Existing docs */}
                  {kycDocs.length === 0 ? (
                    <ERPEmptyState title="No documents yet" description="Upload the first KYC document above." />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-border">
                      <table className="min-w-full text-sm">
                        <thead className="bg-muted/50">
                          <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                            <th className="px-4 py-2.5">Type</th>
                            <th className="px-4 py-2.5">File</th>
                            <th className="px-4 py-2.5">Status</th>
                            <th className="px-4 py-2.5">Uploaded</th>
                          </tr>
                        </thead>
                        <tbody>
                          {kycDocs.map((doc) => (
                            <tr key={doc.id} className="border-t border-border/60">
                              <td className="px-4 py-3 font-medium">{doc.document_type}</td>
                              <td className="px-4 py-3 text-muted-foreground">{doc.original_filename}</td>
                              <td className="px-4 py-3">
                                <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  doc.status === "APPROVED" ? "bg-green-100 text-green-700"
                                    : doc.status === "REJECTED" ? "bg-red-100 text-red-700"
                                    : "bg-blue-100 text-blue-700"
                                }`}>{doc.status}</span>
                              </td>
                              <td className="px-4 py-3 text-muted-foreground">{formatDt(doc.created_at)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Review &amp; approval happens in the{" "}
                    <a href={ROUTES.admin.crmKyc} className="text-primary hover:underline underline-offset-4">KYC queue</a>.
                    Once documents are verified, move the lead to <span className="font-medium">Ready to Convert</span>.
                  </p>
                </div>
              )}
            </ERPSectionShell>
          ) : null}

          {/* ── Follow-up tasks ──────────────────────────────── */}
          <ERPSectionShell
            title={`Follow-up Tasks (${detail.open_task_count} open${detail.overdue_task_count > 0 ? `, ${detail.overdue_task_count} overdue` : ""})`}
            description="Scheduled calls and tasks for this lead."
          >
            <div className="mb-3">
              <button
                onClick={() => setShowTaskForm((v) => !v)}
                className="rounded-xl border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted"
              >
                {showTaskForm ? "Cancel" : "+ Add Task"}
              </button>
            </div>

            {showTaskForm ? (
              <div className="mb-4 rounded-xl border border-border bg-card p-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="f-due-date-time" className="block text-xs font-medium mb-1">Due date & time *</label>
                    <input id="f-due-date-time" type="datetime-local" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                  </div>
                  <div>
                    <label htmlFor="f-note" className="block text-xs font-medium mb-1">Note</label>
                    <input id="f-note" type="text" value={taskNote} onChange={(e) => setTaskNote(e.target.value)} placeholder="Call note…" className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button disabled={!taskDue || taskBusy} onClick={() => void handleCreateTask()} className="rounded-xl border border-primary bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
                    {taskBusy ? "Saving…" : "Save Task"}
                  </button>
                  <button onClick={() => setShowTaskForm(false)} className="rounded-xl border border-border px-4 py-1.5 text-sm">Cancel</button>
                </div>
              </div>
            ) : null}

            {detail.follow_up_tasks.length === 0 ? (
              <ERPEmptyState title="No tasks" description="Add the first follow-up task for this lead." />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="min-w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-2.5">Due / Note</th>
                      <th className="px-4 py-2.5">Assigned</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.follow_up_tasks.map((task) => (
                      <TaskRow key={task.id} task={task} onComplete={handleCompleteTask} onCancel={handleCancelTask} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </ERPSectionShell>

          {/* ── Opportunities ────────────────────────────────── */}
          <ERPSectionShell
            title={`Opportunities (${detail.opportunities.length})`}
            description="Deals and estimated values linked to this lead."
          >
            <div className="mb-3">
              <button onClick={() => setShowOppForm((v) => !v)} className="rounded-xl border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted">
                {showOppForm ? "Cancel" : "+ Add Opportunity"}
              </button>
            </div>

            {showOppForm ? (
              <div className="mb-4 rounded-xl border border-border bg-card p-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label htmlFor="f-title" className="block text-xs font-medium mb-1">Title *</label>
                    <input id="f-title" type="text" value={oppTitle} onChange={(e) => setOppTitle(e.target.value)} placeholder="e.g. 3-seater sofa EMI deal" className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                  </div>
                  <div>
                    <label htmlFor="f-estimated-value" className="block text-xs font-medium mb-1">Estimated value (₹)</label>
                    <input id="f-estimated-value" type="number" value={oppValue} onChange={(e) => setOppValue(e.target.value)} placeholder="0" className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                  </div>
                  <div>
                    <label htmlFor="f-expected-close-date" className="block text-xs font-medium mb-1">Expected close date</label>
                    <input id="f-expected-close-date" type="date" value={oppDate} onChange={(e) => setOppDate(e.target.value)} className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm" />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button disabled={!oppTitle.trim() || oppBusy} onClick={() => void handleCreateOpp()} className="rounded-xl border border-primary bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">
                    {oppBusy ? "Saving…" : "Save Opportunity"}
                  </button>
                  <button onClick={() => setShowOppForm(false)} className="rounded-xl border border-border px-4 py-1.5 text-sm">Cancel</button>
                </div>
              </div>
            ) : null}

            {detail.opportunities.length === 0 ? (
              <ERPEmptyState title="No opportunities" description="Track deal values by adding an opportunity." />
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="min-w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-2.5">Title</th>
                      <th className="px-4 py-2.5">Value</th>
                      <th className="px-4 py-2.5">Stage</th>
                      <th className="px-4 py-2.5">Close Date</th>
                      <th className="px-4 py-2.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.opportunities.map((opp) => (
                      <OppRow key={opp.id} opp={opp} onStageChange={handleOppStageChange} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </ERPSectionShell>
        </>
      ) : null}

      {/* ── Stage transition modal ───────────────────────────── */}
      {pendingStage ? (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-2 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:items-center sm:p-4"
          onClick={() => !stageBusy && setPendingStage(null)}
        >
          <div
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-card p-4 sm:p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-base font-semibold text-foreground">
              Move to {LEAD_STAGE_LABELS[pendingStage]}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {pendingStage === "LOST"
                ? "Record why this lead was lost. This is required and kept on the timeline."
                : "Add feedback for this transition. It is saved to the lead activity timeline."}
            </p>

            {stageError ? (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {stageError}
              </div>
            ) : null}

            <div className="mt-4 space-y-3">
              <div>
                <label htmlFor="f-pendingstage-lost-lost-reason-feedback-c" className="block text-xs font-medium mb-1">
                  {pendingStage === "LOST" ? "Lost reason *" : "Feedback / call note"}
                </label>
                <textarea id="f-pendingstage-lost-lost-reason-feedback-c"
                  value={stageNote}
                  onChange={(e) => setStageNote(e.target.value)}
                  rows={3}
                  autoFocus
                  placeholder={
                    pendingStage === "LOST"
                      ? "e.g. Chose a competitor, budget not available…"
                      : "e.g. Spoke with customer, confirmed interest in 3-seater sofa…"
                  }
                  className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm resize-none"
                />
              </div>
              {pendingStage !== "LOST" && pendingStage !== "CONVERTED" ? (
                <div>
                  <label htmlFor="f-next-follow-up-optional" className="block text-xs font-medium mb-1">
                    Next follow-up (optional)
                  </label>
                  <input id="f-next-follow-up-optional"
                    type="datetime-local"
                    value={stageFollowUp}
                    onChange={(e) => setStageFollowUp(e.target.value)}
                    className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
              ) : null}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setPendingStage(null)}
                disabled={stageBusy}
                className="rounded-xl border border-border px-4 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleStageMove()}
                disabled={stageBusy || (pendingStage === "LOST" && !stageNote.trim())}
                className={`rounded-xl px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${
                  pendingStage === "LOST"
                    ? "bg-red-600 hover:bg-red-700"
                    : "bg-primary hover:opacity-90"
                }`}
              >
                {stageBusy
                  ? "Saving…"
                  : pendingStage === "LOST"
                    ? "Mark Lost"
                    : `Move to ${LEAD_STAGE_LABELS[pendingStage]}`}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </ERPPageShell>
  );
}
