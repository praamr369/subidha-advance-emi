"use client";

import { useCallback, useEffect, useState } from "react";

import ERPEmptyState from "@/components/erp/ERPEmptyState";
import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPSectionShell from "@/components/erp/ERPSectionShell";
import { ROUTES } from "@/lib/routes";
import {
  bulkEscalateRecoveryCases,
  createRecoveryCase,
  listDefaulters,
  listRecoveryCases,
  sendLegalNotice,
  sendSettlementOffer,
  updateRecoveryCase,
  type DefaulterRow,
  type RecoveryCase,
} from "@/services/gstr-recovery";

type Bucket = "" | "0-30" | "31-60" | "61-90" | "91-120" | "120+";

const BUCKETS: { label: string; value: Bucket; color: string }[] = [
  { label: "All", value: "", color: "bg-gray-100 text-muted-foreground" },
  { label: "0–30 days", value: "0-30", color: "bg-green-100 text-green-700" },
  { label: "31–60 days", value: "31-60", color: "bg-yellow-100 text-yellow-700" },
  { label: "61–90 days", value: "61-90", color: "bg-orange-100 text-orange-700" },
  { label: "91–120 days", value: "91-120", color: "bg-red-100 text-red-700" },
  { label: "120+ days", value: "120+", color: "bg-red-200 text-red-800" },
];

const STAGES = ["IDENTIFIED", "NOTICE_SENT", "FIELD_VISIT", "LEGAL", "SETTLED", "WRITTEN_OFF"];
const STAGE_LABELS: Record<string, string> = {
  IDENTIFIED: "Identified",
  NOTICE_SENT: "Notice Sent",
  FIELD_VISIT: "Field Visit",
  LEGAL: "Legal",
  SETTLED: "Settled",
  WRITTEN_OFF: "Written Off",
};
const STAGE_COLORS: Record<string, string> = {
  IDENTIFIED: "bg-blue-100 text-blue-700",
  NOTICE_SENT: "bg-yellow-100 text-yellow-700",
  FIELD_VISIT: "bg-orange-100 text-orange-700",
  LEGAL: "bg-red-100 text-red-700",
  SETTLED: "bg-green-100 text-green-700",
  WRITTEN_OFF: "bg-gray-100 text-muted-foreground",
};

function fmt(v: string | undefined): string {
  if (!v) return "₹0";
  return `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

function RecoveryDrawer({
  rc,
  onClose,
  onSaved,
}: {
  rc: RecoveryCase;
  onClose: () => void;
  onSaved: (updated: RecoveryCase) => void;
}) {
  const [stage, setStage] = useState(rc.stage);
  const [notes, setNotes] = useState(rc.notes);
  const [settledAmount, setSettledAmount] = useState(rc.settled_amount ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [noticeEmail, setNoticeEmail] = useState("");
  const [noticeBusy, setNoticeBusy] = useState(false);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [offerBusy, setOfferBusy] = useState(false);
  const [offerMsg, setOfferMsg] = useState<string | null>(null);

  async function handleSendLegalNotice() {
    if (!noticeEmail.trim()) { setErr("Enter an email address first."); return; }
    setNoticeBusy(true); setErr(null); setNoticeMsg(null);
    try {
      const result = await sendLegalNotice(rc.id, noticeEmail.trim());
      setNoticeMsg(`Legal notice sent to ${result.to}. Stage: ${result.new_stage}`);
      setStage(result.new_stage);
    } catch (e: unknown) { setErr(e instanceof Error ? e.message : "Failed to send notice."); }
    finally { setNoticeBusy(false); }
  }

  async function handleSendSettlementOffer() {
    if (!noticeEmail.trim()) { setErr("Enter an email address first."); return; }
    setOfferBusy(true); setErr(null); setOfferMsg(null);
    try {
      const result = await sendSettlementOffer(rc.id, noticeEmail.trim());
      setOfferMsg(`Settlement offer sent to ${result.to}.`);
    } catch (e: unknown) { setErr(e instanceof Error ? e.message : "Failed to send offer."); }
    finally { setOfferBusy(false); }
  }

  const overdue = Number(rc.overdue_amount || 0);
  const settled = Number(settledAmount || 0);
  const exceedsOverdue = settled > overdue && overdue > 0;
  const isInvalid = (stage === "SETTLED" && (exceedsOverdue || settled <= 0));

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const payload: Parameters<typeof updateRecoveryCase>[1] = { stage, notes };
      if (stage === "SETTLED" && settledAmount) payload.settled_amount = settledAmount;
      const updated = await updateRecoveryCase(rc.id, payload);
      onSaved(updated);
      onClose();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex bg-black/35" onClick={onClose}>
      <div className="flex-1" />
      <div
        className="w-full max-w-md bg-background border-l border-border h-[100dvh] overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom,0px))] sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-5">
          <div>
            <div className="font-bold text-base text-foreground">{rc.customer_name}</div>
            <div className="text-xs text-muted-foreground">{rc.customer_phone} · {rc.contract_ref}</div>
          </div>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground text-xl">×</button>
        </div>

        <div className="grid grid-cols-2 gap-3 mb-5 text-sm">
          <div className="rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">Overdue Amount</div>
            <div className="font-bold text-red-700">{fmt(rc.overdue_amount)}</div>
          </div>
          <div className="rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">Overdue EMIs</div>
            <div className="font-bold">{rc.overdue_emis}</div>
          </div>
          <div className="rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">First Overdue</div>
            <div className="font-semibold">{rc.first_overdue_date ?? "—"}</div>
          </div>
          <div className="rounded-xl border border-border bg-card px-3 py-2">
            <div className="text-xs text-muted-foreground">Aging</div>
            <div className="font-bold text-orange-700">{rc.aging_bucket} days</div>
          </div>
        </div>

        {rc.notice_sent_at || rc.field_visit_at || rc.legal_at || rc.settled_at ? (
          <div className="mb-4 space-y-1.5 text-xs text-muted-foreground">
            {rc.notice_sent_at && <div>📬 Notice sent: {new Date(rc.notice_sent_at).toLocaleString("en-IN")}</div>}
            {rc.field_visit_at && <div>🚗 Field visit: {new Date(rc.field_visit_at).toLocaleString("en-IN")}</div>}
            {rc.legal_at && <div>⚖️ Legal: {new Date(rc.legal_at).toLocaleString("en-IN")}</div>}
            {rc.settled_at && (
              <div>
                ✅ Settled: {new Date(rc.settled_at).toLocaleString("en-IN")}
                {rc.settlement_type === "PARTIAL" ? (
                  <span className="ml-1 inline-flex rounded-full bg-amber-100 text-amber-700 px-2 py-0.5 text-xs font-medium">Partial</span>
                ) : rc.settlement_type === "FULL" ? (
                  <span className="ml-1 inline-flex rounded-full bg-green-100 text-green-700 px-2 py-0.5 text-xs font-medium">Full</span>
                ) : null}
                {rc.settled_amount && Number(rc.settled_amount) > 0 ? ` — ${fmt(rc.settled_amount)}` : ""}
              </div>
            )}
          </div>
        ) : null}

        <div className="mb-4">
          <label htmlFor="f-recovery-stage" className="block text-xs font-semibold text-muted-foreground mb-1">Recovery Stage</label>
          <select id="f-recovery-stage"
            value={stage}
            onChange={(e) => setStage(e.target.value)}
            className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm"
          >
            {STAGES.map((s) => (
              <option key={s} value={s}>{STAGE_LABELS[s]}</option>
            ))}
          </select>
        </div>

        {stage === "SETTLED" && (() => {
          const overdue = Number(rc.overdue_amount || 0);
          const settled = Number(settledAmount || 0);
          const isPartial = settled > 0 && settled < overdue;
          const isFull = settled > 0 && settled >= overdue;
          return (
            <div className="mb-4">
              <label htmlFor="f-settled-amount" className="block text-xs font-semibold text-muted-foreground mb-1">Settled Amount (₹) *</label>
              <input id="f-settled-amount"
                type="number"
                min="0"
                step="0.01"
                value={settledAmount}
                onChange={(e) => setSettledAmount(e.target.value)}
                className={`w-full h-9 rounded-xl border bg-background px-3 text-sm ${
                  exceedsOverdue ? "border-red-400" : "border-border"
                }`}
                placeholder="Amount actually recovered/settled"
              />
              {exceedsOverdue ? (
                <p className="mt-1 text-xs text-red-600">
                  Settled amount exceeds overdue amount ({fmt(rc.overdue_amount)}). This will be rejected.
                </p>
              ) : isPartial ? (
                <p className="mt-1 text-xs text-amber-600">
                  Partial settlement: {fmt(String(settled))} of {fmt(rc.overdue_amount)} ({Math.round((settled / overdue) * 100)}%).
                </p>
              ) : isFull ? (
                <p className="mt-1 text-xs text-green-700">
                  Full settlement: covers the entire overdue amount.
                </p>
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">
                  Enter the actual amount recovered. Overdue: {fmt(rc.overdue_amount)}.
                </p>
              )}
            </div>
          );
        })()}

        <div className="mb-4">
          <label htmlFor="f-notes" className="block text-xs font-semibold text-muted-foreground mb-1">Notes</label>
          <textarea id="f-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm resize-none"
            placeholder="Recovery notes, contact attempts, commitments…"
          />
        </div>

        {err && <div className="mb-3 text-sm text-red-600 rounded-xl border border-red-200 bg-red-50 px-3 py-2">{err}</div>}

        <button
          onClick={() => void save()}
          disabled={busy || isInvalid}
          className="w-full h-10 rounded-xl border border-primary bg-primary text-primary-foreground font-semibold text-sm hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save Changes"}
        </button>

        {!["SETTLED", "WRITTEN_OFF"].includes(rc.stage) && (
          <div className="mt-5 border-t border-border pt-4">
            <div className="text-xs font-semibold text-muted-foreground mb-2">Legal Notices & Settlement</div>
            <input
              type="email"
              value={noticeEmail}
              onChange={(e) => setNoticeEmail(e.target.value)}
              placeholder="Customer email for legal notice"
              className="w-full h-9 rounded-xl border border-border bg-background px-3 text-sm mb-2"
            />
            <div className="flex gap-2">
              <button
                onClick={() => void handleSendLegalNotice()}
                disabled={noticeBusy}
                className="flex-1 h-9 rounded-xl border border-red-300 bg-red-50 text-red-800 text-xs font-semibold hover:bg-red-100 disabled:opacity-50"
              >
                {noticeBusy ? "Sending…" : "Send Legal Notice"}
              </button>
              <button
                onClick={() => void handleSendSettlementOffer()}
                disabled={offerBusy}
                className="flex-1 h-9 rounded-xl border border-amber-300 bg-amber-50 text-amber-800 text-xs font-semibold hover:bg-amber-100 disabled:opacity-50"
              >
                {offerBusy ? "Sending…" : "Settlement Offer"}
              </button>
            </div>
            {noticeMsg && <div className="mt-2 text-xs text-green-700 bg-green-50 rounded-lg px-3 py-2">{noticeMsg}</div>}
            {offerMsg && <div className="mt-2 text-xs text-blue-700 bg-blue-50 rounded-lg px-3 py-2">{offerMsg}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export default function DefaultersPage() {
  const [bucket, setBucket] = useState<Bucket>("");
  const [tab, setTab] = useState<"defaulters" | "recovery">("defaulters");
  const [defaulters, setDefaulters] = useState<DefaulterRow[]>([]);
  const [bucketSummary, setBucketSummary] = useState<Record<string, number>>({});
  const [cases, setCases] = useState<RecoveryCase[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedCase, setSelectedCase] = useState<RecoveryCase | null>(null);
  const [stageFilter, setStageFilter] = useState("");
  const [actionBusy, setActionBusy] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDryRun, setBulkDryRun] = useState<{ count: number; escalated: Array<{ case_id: number; customer: string; to_stage: string; aging_days: number }> } | null>(null);
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);

  const loadDefaulters = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listDefaulters({ bucket: bucket || undefined });
      setDefaulters(data.defaulters);
      setBucketSummary(data.bucket_summary);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [bucket]);

  const loadCases = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listRecoveryCases({ stage: stageFilter || undefined });
      setCases(data.results);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [stageFilter]);

  useEffect(() => {
    if (tab === "defaulters") void loadDefaulters();
    else void loadCases();
  }, [tab, loadDefaulters, loadCases]);

  async function handleOpenCase(subId: number) {
    setActionBusy(subId);
    try {
      await createRecoveryCase(subId);
      setTab("recovery");
    } finally {
      setActionBusy(null);
    }
  }

  async function handleBulkEscalate(dryRun: boolean) {
    setBulkBusy(true);
    setBulkMsg(null);
    setBulkDryRun(null);
    try {
      const res = await bulkEscalateRecoveryCases(dryRun);
      if (dryRun) {
        setBulkDryRun({ count: res.escalated_count, escalated: res.escalated });
      } else {
        setBulkMsg(`Escalated ${res.escalated_count} case${res.escalated_count !== 1 ? "s" : ""}.`);
        void loadCases();
      }
    } catch {
      setBulkMsg("Bulk escalation failed.");
    } finally {
      setBulkBusy(false);
    }
  }

  const bucketColor = (b: string) => {
    if (b === "0-30") return "bg-green-100 text-green-700";
    if (b === "31-60") return "bg-yellow-100 text-yellow-700";
    if (b === "61-90") return "bg-orange-100 text-orange-700";
    if (b === "91-120") return "bg-red-100 text-red-700";
    return "bg-red-200 text-red-800";
  };

  return (
    <ERPPageShell
      eyebrow="Collections"
      title="Defaulter Recovery"
      subtitle="Subscriptions with overdue EMIs, aging buckets, and recovery case management."
      breadcrumbs={[
        { label: "Admin", href: ROUTES.admin.dashboard },
        { label: "Collections", href: ROUTES.admin.collections },
        { label: "Defaulter Recovery" },
      ]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
      stats={[
        { label: "Overdue Subscriptions", value: loading ? "—" : defaulters.length, tone: !loading && defaulters.length > 0 ? "warning" : "success" },
        { label: "Recovery Cases", value: loading ? "—" : cases.length, tone: !loading && cases.length > 0 ? "warning" : "success" },
        { label: "Critical (90+ days)", value: loading ? "—" : (bucketSummary["91-120"] || 0) + (bucketSummary["120+"] || 0), tone: !loading && ((bucketSummary["91-120"] || 0) + (bucketSummary["120+"] || 0)) > 0 ? "warning" : "success" },
        { label: "30–60 day range", value: loading ? "—" : (bucketSummary["31-60"] || 0), tone: "default" },
      ]}
    >
      {/* Bucket summary chips */}
      <div className="flex flex-wrap gap-2 mb-4">
        {BUCKETS.map((b) => (
          <button
            key={b.value}
            onClick={() => { setBucket(b.value); setTab("defaulters"); }}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${bucket === b.value ? "border-primary ring-1 ring-primary" : "border-transparent"} ${b.color}`}
          >
            {b.label}
            {b.value && bucketSummary[b.value] ? ` (${bucketSummary[b.value]})` : ""}
          </button>
        ))}
      </div>

      {/* Tab switcher */}
      <div className="flex gap-1 border-b border-border mb-4">
        {(["defaulters", "recovery"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-semibold border-b-2 transition-colors ${tab === t ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {t === "defaulters" ? `Overdue Subscriptions (${defaulters.length})` : `Recovery Cases (${cases.length})`}
          </button>
        ))}
        {tab === "recovery" && (
          <div className="ml-auto flex items-center gap-2 pb-1">
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="h-8 rounded-xl border border-border bg-background px-2 text-xs"
            >
              <option value="">All Stages</option>
              {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
            </select>
          </div>
        )}
      </div>

      {loading ? <ERPLoadingState label="Loading…" /> : null}
      {!loading && error ? <ERPErrorState title="Error" description={error} /> : null}

      {/* Defaulters tab */}
      {!loading && !error && tab === "defaulters" ? (
        defaulters.length === 0 ? (
          <ERPEmptyState title="No defaulters" description="No overdue EMIs in this bucket." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Contract</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3 text-right">Overdue EMIs</th>
                  <th className="px-4 py-3 text-right">Overdue Amount</th>
                  <th className="px-4 py-3">Aging</th>
                  <th className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {defaulters.map((r) => (
                  <tr key={r.subscription_id} className="border-t border-border/60">
                    <td className="px-4 py-3">
                      <div className="font-medium text-foreground">{r.customer_name}</div>
                      <div className="text-xs text-muted-foreground">{r.customer_phone}</div>
                    </td>
                    <td className="px-4 py-3 text-xs font-mono">{r.contract_ref}</td>
                    <td className="px-4 py-3 text-xs max-w-[130px] truncate">{r.product_name}</td>
                    <td className="px-4 py-3 text-right font-semibold text-red-700">{r.overdue_emis}</td>
                    <td className="px-4 py-3 text-right font-semibold text-red-700">{fmt(r.overdue_amount)}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${bucketColor(r.aging_bucket)}`}>
                        {r.aging_bucket}d
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => void handleOpenCase(r.subscription_id)}
                        disabled={actionBusy === r.subscription_id}
                        className="text-xs font-semibold text-primary hover:underline disabled:opacity-50"
                      >
                        {actionBusy === r.subscription_id ? "Opening…" : "Open Case"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {/* Bulk escalate panel */}
      {!loading && !error && tab === "recovery" && (
        <div className="mb-4 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="text-sm font-semibold">Auto-Escalate Cases</div>
              <div className="text-xs text-muted-foreground mt-0.5">Advances stages based on aging: IDENTIFIED→NOTICE at 30d, NOTICE→FIELD at 60d, FIELD→LEGAL at 90d</div>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                onClick={() => void handleBulkEscalate(true)}
                disabled={bulkBusy}
                className="h-8 px-3 rounded-xl border border-border text-xs font-semibold hover:bg-muted/40 disabled:opacity-50"
              >
                Dry Run
              </button>
              <button
                onClick={() => void handleBulkEscalate(false)}
                disabled={bulkBusy}
                className="h-8 px-3 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50"
              >
                {bulkBusy ? "Escalating…" : "Run Escalation"}
              </button>
            </div>
          </div>
          {bulkMsg && <div className="mt-2 text-xs text-green-700 bg-green-50 rounded-lg px-3 py-2">{bulkMsg}</div>}
          {bulkDryRun && (
            <div className="mt-3">
              <div className="text-xs font-semibold text-muted-foreground mb-2">Dry Run Preview — {bulkDryRun.count} case{bulkDryRun.count !== 1 ? "s" : ""} would be escalated</div>
              {bulkDryRun.escalated.length > 0 && (
                <div className="ops-table-scroll max-w-full rounded-xl border border-border overflow-x-auto text-xs">
                  <table className="w-full">
                    <thead className="bg-muted/40 text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2 text-left">Case ID</th>
                        <th className="px-3 py-2 text-left">Customer</th>
                        <th className="px-3 py-2 text-left">To Stage</th>
                        <th className="px-3 py-2 text-right">Aging</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bulkDryRun.escalated.map(e => (
                        <tr key={e.case_id} className="border-t border-border">
                          <td className="px-3 py-2">{e.case_id}</td>
                          <td className="px-3 py-2">{e.customer}</td>
                          <td className="px-3 py-2 font-medium">{STAGE_LABELS[e.to_stage] ?? e.to_stage}</td>
                          <td className="px-3 py-2 text-right">{e.aging_days}d</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {bulkDryRun.count === 0 && <div className="text-xs text-muted-foreground">No cases eligible for escalation right now.</div>}
            </div>
          )}
        </div>
      )}

      {/* Recovery cases tab */}
      {!loading && !error && tab === "recovery" ? (
        cases.length === 0 ? (
          <ERPEmptyState title="No recovery cases" description="Open a case from the Overdue Subscriptions tab." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Contract</th>
                  <th className="px-4 py-3">Stage</th>
                  <th className="px-4 py-3 text-right">Overdue</th>
                  <th className="px-4 py-3">Aging</th>
                  <th className="px-4 py-3">Assigned To</th>
                  <th className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((rc) => (
                  <tr key={rc.id} className="border-t border-border/60">
                    <td className="px-4 py-3">
                      <div className="font-medium">{rc.customer_name}</div>
                      <div className="text-xs text-muted-foreground">{rc.customer_phone}</div>
                    </td>
                    <td className="px-4 py-3 text-xs font-mono">{rc.contract_ref}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STAGE_COLORS[rc.stage] ?? "bg-gray-100 text-muted-foreground"}`}>
                        {STAGE_LABELS[rc.stage] ?? rc.stage}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-red-700">{fmt(rc.overdue_amount)}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${bucketColor(rc.aging_bucket)}`}>
                        {rc.aging_bucket}d
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs">{rc.assigned_to ?? <span className="text-muted-foreground">Unassigned</span>}</td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => setSelectedCase(rc)}
                        className="text-xs font-semibold text-primary hover:underline"
                      >
                        Manage
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {selectedCase && (
        <RecoveryDrawer
          rc={selectedCase}
          onClose={() => setSelectedCase(null)}
          onSaved={(updated) => {
            setCases((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            setSelectedCase(null);
          }}
        />
      )}
    </ERPPageShell>
  );
}
