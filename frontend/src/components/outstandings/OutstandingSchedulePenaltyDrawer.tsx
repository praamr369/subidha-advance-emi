"use client";

import { useCallback, useEffect, useState } from "react";
import { BellRing, CalendarClock, CheckCircle2, Gavel, ShieldAlert, X } from "lucide-react";

import { formatRupee } from "@/lib/utils/currency";
import { lookupSettlementFinanceAccounts } from "@/services/settlement-lookups";
type FinanceAccountLookupOption = Awaited<ReturnType<typeof lookupSettlementFinanceAccounts>>[number];
import {
  assessOutstandingPenalty,
  collectOutstandingPenalty,
  getOutstandingPenaltySetup,
  saveOutstandingSchedulePenalty,
  triggerOutstandingReminder,
  waiveOutstandingPenalty,
  type OutstandingPenaltyItem,
  type OutstandingPenaltySummary,
  type PenaltyMode,
} from "@/services/outstandings";

type Props = {
  open: boolean;
  sourceType: "DIRECT_SALE" | "LEGACY_RECEIVABLE";
  sourceId: number | null;
  titleLabel?: string;
  customerLabel?: string;
  onClose: () => void;
  onUpdated?: () => void;
};

function errMsg(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === "object" && err !== null && "readableMessage" in err) {
    return String((err as { readableMessage: unknown }).readableMessage);
  }
  return fallback;
}

export default function OutstandingSchedulePenaltyDrawer({
  open,
  sourceType,
  sourceId,
  titleLabel,
  customerLabel,
  onClose,
  onUpdated,
}: Props) {
  const [summary, setSummary] = useState<OutstandingPenaltySummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [assessing, setAssessing] = useState(false);
  const [actingPenaltyId, setActingPenaltyId] = useState<number | null>(null);
  const [reminding, setReminding] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Schedule + manual penalty config state
  const [dueDate, setDueDate] = useState("");
  const [scheduleNotes, setScheduleNotes] = useState("");
  const [penaltyEnabled, setPenaltyEnabled] = useState(false);
  const [penaltyMode, setPenaltyMode] = useState<PenaltyMode>("MANUAL_ONLY");
  const [penaltyRate, setPenaltyRate] = useState("0.00");
  const [graceDays, setGraceDays] = useState("0");
  const [penaltyNotes, setPenaltyNotes] = useState("");

  // Manual assess form
  const [assessAmount, setAssessAmount] = useState("");
  const [assessReason, setAssessReason] = useState("");
  const [assessPostLedger, setAssessPostLedger] = useState(true);

  // Collect penalty form state
  const [collectingItem, setCollectingItem] = useState<OutstandingPenaltyItem | null>(null);
  const [collectAmount, setCollectAmount] = useState("");
  const [collectAccountId, setCollectAccountId] = useState("");
  const [collectRef, setCollectRef] = useState("");
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccountLookupOption[]>([]);

  // Reminder channel
  const [reminderChannel, setReminderChannel] = useState<"INTERNAL" | "WHATSAPP" | "EMAIL" | "SMS">("INTERNAL");

  const applySummary = useCallback((data: OutstandingPenaltySummary) => {
    setSummary(data);
    setDueDate(data.outstanding_due_date ?? "");
    setScheduleNotes(data.collection_schedule_notes ?? "");
    setPenaltyEnabled(Boolean(data.penalty_config.penalty_enabled));
    setPenaltyMode(data.penalty_config.penalty_mode || "MANUAL_ONLY");
    setPenaltyRate(data.penalty_config.penalty_rate_or_amount || "0.00");
    setGraceDays(String(data.penalty_config.penalty_grace_days ?? 0));
    setPenaltyNotes(data.penalty_config.penalty_notes || "");
    if (Number(data.suggestion.suggested_amount) > 0) {
      setAssessAmount(data.suggestion.suggested_amount);
    }
  }, []);

  const loadData = useCallback(async () => {
    if (!open || !sourceId) return;
    setLoading(true);
    setError(null);
    try {
      const [setupRes, accounts] = await Promise.all([
        getOutstandingPenaltySetup(sourceType, sourceId),
        lookupSettlementFinanceAccounts({ query: "" }),
      ]);
      applySummary(setupRes);
      setFinanceAccounts(accounts);
      if (accounts.length > 0 && !collectAccountId) {
        setCollectAccountId(String(accounts[0].id));
      }
    } catch (err) {
      setError(errMsg(err, "Failed to load schedule & penalty configuration."));
    } finally {
      setLoading(false);
    }
  }, [open, sourceType, sourceId, applySummary, collectAccountId]);

  useEffect(() => {
    if (open && sourceId) {
      setNotice(null);
      setCollectingItem(null);
      void loadData();
    }
  }, [open, sourceId, loadData]);

  if (!open || !sourceId) return null;

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceId) return;
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await saveOutstandingSchedulePenalty(sourceType, sourceId, {
        outstanding_due_date: dueDate.trim() ? dueDate.trim() : null,
        collection_schedule_notes: scheduleNotes,
        penalty_enabled: penaltyEnabled,
        penalty_mode: penaltyMode,
        penalty_rate_or_amount: penaltyRate || "0.00",
        penalty_grace_days: Number(graceDays || 0),
        penalty_notes: penaltyNotes,
      });
      applySummary(updated);
      setNotice("Scheduled collection date & manual penalty setup saved.");
      onUpdated?.();
    } catch (err) {
      setError(errMsg(err, "Could not save schedule & penalty setup."));
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleAssessPenalty(e: React.FormEvent) {
    e.preventDefault();
    if (!sourceId) return;
    if (!assessAmount || Number(assessAmount) <= 0) {
      setError("Enter a valid positive penalty amount.");
      return;
    }
    setAssessing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await assessOutstandingPenalty(sourceType, sourceId, {
        amount: assessAmount,
        reason: assessReason.trim() || "Manual overdue collection penalty",
        post_to_ledger: assessPostLedger,
      });
      applySummary(res.summary);
      setAssessReason("");
      setNotice(`Assessed manual penalty of ${formatRupee(assessAmount)}.`);
      onUpdated?.();
    } catch (err) {
      setError(errMsg(err, "Failed to assess manual penalty."));
    } finally {
      setAssessing(false);
    }
  }

  async function handleCollectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!collectingItem) return;
    if (!collectAccountId) {
      setError("Select a settlement finance account for penalty collection.");
      return;
    }
    setActingPenaltyId(collectingItem.id);
    setError(null);
    setNotice(null);
    try {
      const res = await collectOutstandingPenalty(collectingItem.id, {
        amount: collectAmount,
        finance_account_id: Number(collectAccountId),
        reference_no: collectRef.trim(),
      });
      applySummary(res.summary);
      setCollectingItem(null);
      setCollectRef("");
      setNotice(`Collected ${formatRupee(collectAmount)} toward penalty #${collectingItem.id}.`);
      onUpdated?.();
    } catch (err) {
      setError(errMsg(err, "Failed to collect penalty."));
    } finally {
      setActingPenaltyId(null);
    }
  }

  async function handleWaive(item: OutstandingPenaltyItem) {
    const reason = window.prompt(
      `Enter waiver reason for Penalty #${item.id} (${formatRupee(item.balance_remaining)} remaining):`,
      "Customer settled principal on negotiation"
    );
    if (reason === null) return;
    setActingPenaltyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const res = await waiveOutstandingPenalty(item.id, {
        waiver_reason: reason.trim() || "Manual admin waiver",
      });
      applySummary(res.summary);
      setNotice(`Waived remaining balance on penalty #${item.id}.`);
      onUpdated?.();
    } catch (err) {
      setError(errMsg(err, "Failed to waive penalty."));
    } finally {
      setActingPenaltyId(null);
    }
  }

  async function handleTriggerReminder() {
    if (!sourceId) return;
    setReminding(true);
    setError(null);
    setNotice(null);
    try {
      const res = await triggerOutstandingReminder(sourceType, sourceId, {
        channel: reminderChannel,
      });
      setNotice(
        `Created strict reminder #${res.reminder.id} (${res.reminder.reminder_type}) in ${reminderChannel} queue.`
      );
      onUpdated?.();
    } catch (err) {
      setError(errMsg(err, "Failed to queue strict reminder."));
    } finally {
      setReminding(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-2xl flex-col bg-background shadow-2xl border-l border-border">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4 bg-muted/30">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-primary">
              <CalendarClock className="h-4 w-4" />
              {sourceType === "DIRECT_SALE"
                ? "Direct Sale Schedule & Strict Penalty"
                : "Legacy Receivable Schedule & Penalty"}
            </div>
            <h2 className="mt-1 text-lg font-semibold text-foreground">
              {titleLabel || `${sourceType} #${sourceId}`}
            </h2>
            {customerLabel ? (
              <p className="text-xs text-muted-foreground">{customerLabel}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Close drawer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {error ? (
            <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              {error}
            </div>
          ) : null}
          {notice ? (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{notice}</span>
            </div>
          ) : null}

          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Loading collection schedule and penalty register...
            </div>
          ) : summary ? (
            <>
              {/* Live Summary Cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-border bg-card p-3">
                  <div className="text-[11px] uppercase text-muted-foreground">Principal Due</div>
                  <div className="mt-1 text-base font-semibold text-foreground">
                    {formatRupee(summary.principal_balance)}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3">
                  <div className="text-[11px] uppercase text-muted-foreground">Effective Due</div>
                  <div className="mt-1 text-sm font-semibold text-foreground">
                    {summary.effective_due_date || "—"}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {summary.outstanding_due_date ? "Manually scheduled" : "Default sale/entry date"}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3">
                  <div className="text-[11px] uppercase text-muted-foreground">Overdue Age</div>
                  <div
                    className={`mt-1 text-base font-semibold ${
                      summary.suggestion.overdue_days > 0 ? "text-red-600" : "text-emerald-600"
                    }`}
                  >
                    {summary.suggestion.overdue_days}d
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    Chargeable: {summary.suggestion.chargeable_days}d
                  </div>
                </div>
                <div className="rounded-xl border border-amber-300/70 bg-amber-50/70 p-3 dark:bg-amber-950/20">
                  <div className="text-[11px] uppercase text-amber-800 dark:text-amber-300">
                    Unpaid Penalty
                  </div>
                  <div className="mt-1 text-base font-semibold text-amber-900 dark:text-amber-200">
                    {formatRupee(summary.penalty_totals.outstanding_total)}
                  </div>
                </div>
              </div>

              {/* Section 1: Scheduled Date & Manual Penalty Setup */}
              <form
                onSubmit={handleSaveConfig}
                className="rounded-xl border border-border bg-card p-4 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">
                      1. Collection Schedule Date & Manual Penalty Rule
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Set the exact agreed collection date (appears on Calendar & Strict Reminders). Penalty rule only computes suggestions — charges are always assessed manually.
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs font-medium text-foreground">
                    <span>Scheduled Collection Due Date</span>
                    <input
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                    />
                  </label>
                  <label className="grid gap-1 text-xs font-medium text-foreground">
                    <span>Grace Days After Due Date</span>
                    <input
                      type="number"
                      min={0}
                      value={graceDays}
                      onChange={(e) => setGraceDays(e.target.value)}
                      className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                    />
                  </label>
                </div>

                <label className="grid gap-1 text-xs font-medium text-foreground">
                  <span>Collection Commitment Notes</span>
                  <input
                    type="text"
                    value={scheduleNotes}
                    onChange={(e) => setScheduleNotes(e.target.value)}
                    placeholder="e.g. Customer promised full settlement via UPI on scheduled date"
                    className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                  />
                </label>

                <div className="border-t border-border pt-3 space-y-3">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={penaltyEnabled}
                      onChange={(e) => setPenaltyEnabled(e.target.checked)}
                      className="h-4 w-4 rounded border-border"
                    />
                    Enable Manual Penalty Calculation Template on Overdue Failure
                  </label>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-1 text-xs font-medium text-foreground">
                      <span>Penalty Mode</span>
                      <select
                        value={penaltyMode}
                        onChange={(e) => setPenaltyMode(e.target.value as PenaltyMode)}
                        className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                      >
                        <option value="MANUAL_ONLY">Manual Entry Only</option>
                        <option value="FIXED">Fixed Flat Amount (₹)</option>
                        <option value="PERCENT">Percentage of Principal Balance (%)</option>
                        <option value="DAILY_FIXED">Per-Day Fixed Fine (₹ / day)</option>
                      </select>
                    </label>
                    <label className="grid gap-1 text-xs font-medium text-foreground">
                      <span>
                        {penaltyMode === "PERCENT"
                          ? "Penalty Percentage (%)"
                          : penaltyMode === "DAILY_FIXED"
                          ? "Daily Fine Rate (₹)"
                          : "Fixed / Default Amount (₹)"}
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={penaltyRate}
                        onChange={(e) => setPenaltyRate(e.target.value)}
                        className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                      />
                    </label>
                  </div>

                  <label className="grid gap-1 text-xs font-medium text-foreground">
                    <span>Penalty Terms Note</span>
                    <input
                      type="text"
                      value={penaltyNotes}
                      onChange={(e) => setPenaltyNotes(e.target.value)}
                      placeholder="Optional internal note about penalty agreement"
                      className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                    />
                  </label>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {savingConfig ? "Saving..." : "Save Schedule & Penalty Config"}
                  </button>
                </div>
              </form>

              {/* Section 2: Strict Reminder Dispatch */}
              <div className="rounded-xl border border-border bg-card p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <BellRing className="h-4 w-4 text-amber-600" />
                    Strict Payment Reminder Queue
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Queue an immediate {sourceType === "DIRECT_SALE" ? "strict Direct Sale" : "Legacy"} reminder including due date & unpaid penalty balance.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={reminderChannel}
                    onChange={(e) =>
                      setReminderChannel(e.target.value as "INTERNAL" | "WHATSAPP" | "EMAIL" | "SMS")
                    }
                    className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
                  >
                    <option value="INTERNAL">Internal Queue</option>
                    <option value="WHATSAPP">WhatsApp</option>
                    <option value="EMAIL">Email</option>
                    <option value="SMS">SMS</option>
                  </select>
                  <button
                    type="button"
                    disabled={
                      reminding ||
                      Number(summary.principal_balance) +
                        Number(summary.penalty_totals.outstanding_total) <=
                        0
                    }
                    onClick={handleTriggerReminder}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-500/25 disabled:opacity-50 dark:text-amber-300"
                  >
                    {reminding ? "Queuing..." : "Create Strict Reminder"}
                  </button>
                </div>
              </div>

              {/* Section 3: Manually Assess Penalty */}
              <form
                onSubmit={handleAssessPenalty}
                className="rounded-xl border border-border bg-card p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <Gavel className="h-4 w-4 text-red-600" />
                    2. Manually Assess Overdue Penalty
                  </div>
                  {Number(summary.suggestion.suggested_amount) > 0 ? (
                    <button
                      type="button"
                      onClick={() => setAssessAmount(summary.suggestion.suggested_amount)}
                      className="rounded-md bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-200"
                    >
                      Use Suggested: {formatRupee(summary.suggestion.suggested_amount)}
                    </button>
                  ) : null}
                </div>

                {summary.suggestion.is_past_grace ? (
                  <div className="rounded-lg border border-red-200 bg-red-50/70 px-3 py-2 text-xs text-red-800 flex items-center gap-2 dark:bg-red-950/30 dark:border-red-900 dark:text-red-300">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      Customer failed scheduled date ({summary.effective_due_date}) + grace ({summary.penalty_config.penalty_grace_days}d). Eligible for manual penalty charge.
                    </span>
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs font-medium text-foreground">
                    <span>Manual Penalty Amount (₹)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={assessAmount}
                      onChange={(e) => setAssessAmount(e.target.value)}
                      placeholder="Enter rupee amount"
                      className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                    />
                  </label>
                  <label className="grid gap-1 text-xs font-medium text-foreground">
                    <span>Reason / Justification</span>
                    <input
                      type="text"
                      value={assessReason}
                      onChange={(e) => setAssessReason(e.target.value)}
                      placeholder="e.g. Missed scheduled promise date"
                      className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={assessPostLedger}
                      onChange={(e) => setAssessPostLedger(e.target.checked)}
                      className="h-4 w-4 rounded border-border"
                    />
                    Post AR &amp; Penalty Income Journal Entry immediately
                  </label>
                  <button
                    type="submit"
                    disabled={assessing || Number(summary.principal_balance) <= 0}
                    className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {assessing ? "Assessing..." : "Assess Penalty Manually"}
                  </button>
                </div>
              </form>

              {/* Section 4: Assessed Penalty Ledger (Append-Only) */}
              <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">
                  3. Penalty History ({summary.penalties.length})
                </h3>

                {collectingItem ? (
                  <form
                    onSubmit={handleCollectSubmit}
                    className="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-3"
                  >
                    <div className="text-xs font-semibold text-foreground">
                      Collect Payment for Penalty #{collectingItem.id} (Remaining:{" "}
                      {formatRupee(collectingItem.balance_remaining)})
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        max={collectingItem.balance_remaining}
                        value={collectAmount}
                        onChange={(e) => setCollectAmount(e.target.value)}
                        placeholder="Amount"
                        className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
                      />
                      <select
                        value={collectAccountId}
                        onChange={(e) => setCollectAccountId(e.target.value)}
                        className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
                      >
                        {financeAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={collectRef}
                        onChange={(e) => setCollectRef(e.target.value)}
                        placeholder="UTR / Reference (opt)"
                        className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setCollectingItem(null)}
                        className="rounded-md border border-border px-3 py-1.5 text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={actingPenaltyId === collectingItem.id}
                        className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {actingPenaltyId === collectingItem.id ? "Posting..." : "Confirm Penalty Receipt"}
                      </button>
                    </div>
                  </form>
                ) : null}

                {summary.penalties.length === 0 ? (
                  <p className="text-xs text-muted-foreground py-3">
                    No manual penalties have been assessed on this receivable yet.
                  </p>
                ) : (
                  <div className="divide-y divide-border">
                    {summary.penalties.map((pen) => (
                      <div key={pen.id} className="py-3 flex flex-wrap items-start justify-between gap-3 text-xs">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-foreground">
                              #{pen.id} · {formatRupee(pen.amount)}
                            </span>
                            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-semibold">
                              {pen.status}
                            </span>
                          </div>
                          <div className="text-muted-foreground">
                            Assessed {pen.assessed_date} · Remaining:{" "}
                            <span className="font-semibold text-foreground">
                              {formatRupee(pen.balance_remaining)}
                            </span>{" "}
                            · Paid: {formatRupee(pen.paid_amount)} · Waived: {formatRupee(pen.waived_amount)}
                          </div>
                          {pen.reason ? <div className="text-muted-foreground">Reason: {pen.reason}</div> : null}
                          {pen.waiver_reason ? (
                            <div className="text-emerald-700">Waiver note: {pen.waiver_reason}</div>
                          ) : null}
                        </div>
                        {Number(pen.balance_remaining) > 0 ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setCollectingItem(pen);
                                setCollectAmount(pen.balance_remaining);
                              }}
                              className="rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground hover:opacity-90"
                            >
                              Collect
                            </button>
                            <button
                              type="button"
                              disabled={actingPenaltyId === pen.id}
                              onClick={() => handleWaive(pen)}
                              className="rounded-md border border-border px-2.5 py-1 text-[11px] font-semibold text-muted-foreground hover:bg-muted"
                            >
                              Waive
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
