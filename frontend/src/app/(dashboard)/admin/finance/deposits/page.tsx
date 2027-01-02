"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import EmptyState from "@/components/feedback/EmptyState";
import ErrorState from "@/components/feedback/ErrorState";
import LoadingBlock from "@/components/feedback/LoadingBlock";
import ERPPageShell from "@/components/erp/ERPPageShell";
import DepositSettlementStatement from "@/components/finance/DepositSettlementStatement";
import ReturnedAssetReleaseButton from "@/components/customer-intelligence/ReturnedAssetReleaseButton";
import StatusBadge from "@/components/ui/status-badge";
import { DataTableShell, MobileSafeTable } from "@/components/ui/operations";
import { WorkspaceSection } from "@/components/ui/workspace";
import { ROUTES } from "@/lib/routes";
import { formatRupee } from "@/lib/utils/currency";
import { ApiError } from "@/lib/api";
import { getAccountingSetupReadiness } from "@/services/accounting-setup";
import {
  approveAdminDepositRefund,
  createAdminDepositDeduction,
  ensureAdminRentLeasePremadeAccountingSetup,
  getAdminRentLeaseAccountMapping,
  listAdminDepositRegister,
  recordAdminDepositRefund,
  saveAdminRentLeaseAccountMapping,
  type AdminDepositRow,
} from "@/services/phase4-finance";

const SOURCE_NOTE = "Collect, deduct and refund rent/lease security deposits. Every receipt, deduction and refund is kept as its own deposit transaction.";
const HISTORY_NOTE = "Refund actions do not rewrite historical collection, receipt, journal, settlement, or reconciliation records.";
const DEDUCTION_PRESETS = [
  "Van Fare / Transport",
  "Damage / Repair",
  "Overstay / Late Return",
  "Cleaning / Handling",
  "Other Deduction",
] as const;
const MAPPING_NOTE = "Premade setup creates the required COA, Finance Account, and active rent/lease mapping. Manual override remains available for admin control.";
const READY_NOTE = "Checking rent/lease accounting setup…";
const REQUIRED_MAPPING_TYPES: Record<string, string> = {
  monthly_income_account_id: "INCOME",
  deposit_liability_account_id: "LIABILITY",
  deposit_refund_account_id: "ASSET",
  damage_recovery_income_account_id: "INCOME",
};


function isPositive(value: string): boolean {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function posture(row: AdminDepositRow): string {
  if (row.can_collect) return "COLLECTIBLE";
  if (row.can_record_refund) return "REFUND_READY";
  if (row.can_approve_refund) return "REFUND_APPROVAL";
  if (row.can_deduct) return "DEDUCTIBLE";
  return "VIEW_ONLY";
}

function accountType(account: Record<string, unknown> | undefined): string {
  return String(account?.account_type ?? account?.type ?? "").trim().toUpperCase();
}

function financeAccountChartType(account: Record<string, unknown> | undefined): string {
  const nested = account?.chart_account;
  if (nested && typeof nested === "object") {
    return accountType(nested as Record<string, unknown>);
  }
  return String(account?.chart_account_type ?? "").trim().toUpperCase();
}

function isSelectableSettlementFinanceAccount(account: Record<string, unknown>): boolean {
  if (account.is_active === false || account.chart_account_is_active === false) return false;
  if (account.is_real_settlement_account === false || account.diagnostic_only === true || account.system_posting_profile === true) return false;
  if (account.selectable_for_collection !== undefined) return Boolean(account.selectable_for_collection);
  if (account.is_selectable_collection_account !== undefined) return Boolean(account.is_selectable_collection_account);
  if (account.collection_ready !== undefined) return Boolean(account.collection_ready);
  return financeAccountChartType(account) === "ASSET";
}

function matchesPaymentMethod(account: Record<string, unknown>, paymentMethod: string): boolean {
  const kind = String(account.kind ?? "").trim().toUpperCase();
  const method = paymentMethod.trim().toUpperCase();
  if (method === "CASH") return kind === "CASH";
  return kind === "UPI" || kind === "BANK";
}

function refundReferenceHint(paymentMethod: string): string {
  const method = paymentMethod.trim().toUpperCase();
  if (method === "CASH") return "Cash voucher / receipt no. (required to prevent duplicate refund).";
  if (method === "UPI") return "UPI UTR / transaction reference no. (required to prevent duplicate refund).";
  return "Bank UTR / IMPS / NEFT reference no. (required to prevent duplicate refund).";
}

function formatApiError(err: unknown, fallback: string): string {
  if (err instanceof ApiError && Object.keys(err.fieldErrors).length > 0) {
    return Object.entries(err.fieldErrors)
      .map(([field, messages]) => `${field}: ${messages.join(" ")}`)
      .join(" ");
  }
  return err instanceof Error ? err.message : fallback;
}

export default function AdminFinanceDepositsPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rows, setRows] = useState<AdminDepositRow[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [mapping, setMapping] = useState<Record<string, unknown> | null>(null);
  const [mappingNote, setMappingNote] = useState(READY_NOTE);
  const [postingMode, setPostingMode] = useState("AUDIT_DEFERRED");
  const [depositAutoPosting, setDepositAutoPosting] = useState<{ receipts: boolean; refunds: boolean } | null>(null);
  const [postingOperatorAction, setPostingOperatorAction] = useState<string | null>(null);
  const [mappingSetupError, setMappingSetupError] = useState<string | null>(null);
  const [backendMappingFieldErrors, setBackendMappingFieldErrors] = useState<Record<string, string[]>>({});
  const [chartAccounts, setChartAccounts] = useState<Array<Record<string, unknown>>>([]);
  const [financeAccounts, setFinanceAccounts] = useState<Array<Record<string, unknown>>>([]);
  const [form, setForm] = useState({
    amount: "",
    deduction_preset: "",
    reason: "",
    approval_transaction_id: "",
    finance_account_id: "",
    payment_method: "CASH",
    payment_date: new Date().toISOString().slice(0, 10),
    reference_no: "",
  });
  const [mappingForm, setMappingForm] = useState({
    monthly_income_account_id: "",
    deposit_liability_account_id: "",
    deposit_refund_account_id: "",
    damage_recovery_income_account_id: "",
    settlement_finance_account_id: "",
    notes: "",
  });
  // Deposit register workbench controls (search / filter / pagination).
  const [search, setSearch] = useState("");
  const [planFilter, setPlanFilter] = useState<"ALL" | "RENT" | "LEASE">("ALL");
  const [bridgeFilter, setBridgeFilter] = useState<"ALL" | "POSTED" | "DEFERRED">("ALL");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 10;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [registerPayload, mappingResult] = await Promise.all([
        listAdminDepositRegister(),
        getAdminRentLeaseAccountMapping()
          .then((payload) => ({ ok: true as const, payload }))
          .catch((err) => ({ ok: false as const, err })),
      ]);
      const nextRows = registerPayload.results ?? [];
      setRows(nextRows);
      setSelectedId((current) =>
        current && nextRows.some((row) => row.demand_id === current)
          ? current
          : nextRows[0]?.demand_id ?? null,
      );
      if (mappingResult.ok) {
        const mappingPayload = mappingResult.payload;
        setMapping(mappingPayload.mapping ?? null);
        setMappingNote(mappingPayload.readiness?.message || mappingPayload.posting_boundary_note || READY_NOTE);
        setPostingMode(String(mappingPayload.readiness?.posting_mode ?? "AUDIT_DEFERRED"));
        setDepositAutoPosting(mappingPayload.deposit_auto_posting ?? null);
        setPostingOperatorAction(mappingPayload.readiness?.operator_action ?? null);
        const readinessStatus = String(mappingPayload.readiness?.status ?? "").toUpperCase();
        const readinessReason = readinessStatus && readinessStatus !== "READY" ? mappingPayload.readiness?.reason : "";
        setMappingSetupError(String(mappingPayload.setup_error ?? readinessReason ?? "").trim() || null);
        setBackendMappingFieldErrors(mappingPayload.readiness?.field_errors ?? {});
        setChartAccounts(mappingPayload.chart_accounts ?? []);
        setFinanceAccounts(mappingPayload.finance_accounts ?? []);
        setMappingForm({
          monthly_income_account_id: String(mappingPayload.mapping?.monthly_income_account_id ?? ""),
          deposit_liability_account_id: String(mappingPayload.mapping?.deposit_liability_account_id ?? ""),
          deposit_refund_account_id: String(mappingPayload.mapping?.deposit_refund_account_id ?? ""),
          damage_recovery_income_account_id: String(mappingPayload.mapping?.damage_recovery_income_account_id ?? ""),
          settlement_finance_account_id: String(mappingPayload.mapping?.settlement_finance_account_id ?? ""),
          notes: String(mappingPayload.mapping?.notes ?? ""),
        });
      } else {
        setMapping(null);
        setBackendMappingFieldErrors({});
        setMappingSetupError(formatApiError(mappingResult.err, "Rent/lease mapping requires repair."));
        setMappingNote("Rent/lease mapping could not be loaded. Review the notice below or run premade setup to repair COA/FA/mapping.");
        setPostingMode("AUDIT_DEFERRED");
        setPostingOperatorAction(null);
        try {
          const readiness = await getAccountingSetupReadiness();
          setChartAccounts((readiness.chart_accounts ?? []) as Array<Record<string, unknown>>);
          setFinanceAccounts((readiness.finance_accounts ?? []) as Array<Record<string, unknown>>);
        } catch {
          setChartAccounts([]);
          setFinanceAccounts([]);
        }
      }
      setError(null);
    } catch (err) {
      setError(formatApiError(err, "Failed to load deposit finance workspace."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = useMemo(() => rows.find((row) => row.demand_id === selectedId) ?? null, [rows, selectedId]);
  const pendingApprovals = useMemo(
    () => selected?.settlement?.pending_refund_approvals ?? [],
    [selected],
  );

  useEffect(() => {
    if (!selected) return;
    const latestApproval = selected.settlement?.pending_refund_approvals?.[selected.settlement.pending_refund_approvals.length - 1];
    if (!latestApproval) return;
    setForm((current) => {
      if (current.approval_transaction_id) return current;
      return { ...current, approval_transaction_id: String(latestApproval.id) };
    });
  }, [selected]);
  const kpis = useMemo(() => {
    const sum = (field: keyof AdminDepositRow) => rows.reduce((total, row) => total + Number(row[field] ?? 0), 0);
    return {
      count: rows.length,
      collected: sum("collected_amount"),
      held: sum("held_amount"),
      refundable: sum("refundable_amount"),
      deducted: sum("deducted_amount"),
      pendingRefunds: rows.filter((row) => row.can_approve_refund || row.can_record_refund).length,
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (planFilter !== "ALL" && String(row.plan_type).toUpperCase() !== planFilter) return false;
      if (bridgeFilter !== "ALL") {
        const posted = Boolean(row.latest_transaction?.bridge_posted);
        if (bridgeFilter === "POSTED" && !posted) return false;
        if (bridgeFilter === "DEFERRED" && (posted || !row.latest_transaction?.transaction_id)) return false;
      }
      if (!q) return true;
      return [
        row.subscription_number,
        `SUB-${row.subscription_id}`,
        `Demand #${row.demand_id}`,
        row.customer_name,
        row.customer_phone,
        row.plan_type,
      ]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q));
    });
  }, [rows, search, planFilter, bridgeFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredRows, currentPage],
  );
  useEffect(() => {
    setPage(1);
  }, [search, planFilter, bridgeFilter]);

  const selectableFinanceAccounts = useMemo(
    () => financeAccounts.filter(isSelectableSettlementFinanceAccount),
    [financeAccounts],
  );
  const matchingRefundAccounts = useMemo(
    () => selectableFinanceAccounts.filter((acc) => matchesPaymentMethod(acc, form.payment_method)),
    [selectableFinanceAccounts, form.payment_method],
  );

  useEffect(() => {
    setForm((current) => {
      const stillValid = matchingRefundAccounts.some((acc) => String(acc.id) === current.finance_account_id);
      if (stillValid) return current;
      const autoId = matchingRefundAccounts.length === 1 ? String(matchingRefundAccounts[0].id) : "";
      if (current.finance_account_id === autoId) return current;
      return { ...current, finance_account_id: autoId };
    });
  }, [matchingRefundAccounts]);

  const parsedAmount = Number(form.amount);
  const refundableNum = Number(selected?.refundable_amount ?? 0);
  const validAmount = isPositive(form.amount);
  const exceedsRefundable = Boolean(selected && validAmount && parsedAmount > refundableNum + 0.0001);
  const hasReference = form.reference_no.trim().length > 0;
  const effectiveDeductionReason = useMemo(() => {
    const preset = form.deduction_preset.trim();
    const note = form.reason.trim();
    if (preset && note) return note.toLowerCase().startsWith(preset.toLowerCase()) ? note : `${preset}: ${note}`;
    return preset || note;
  }, [form.deduction_preset, form.reason]);
  const hasMatchingAccount = Boolean(
    form.finance_account_id && matchingRefundAccounts.some((acc) => String(acc.id) === form.finance_account_id),
  );
  const canDeduct = Boolean(!actionBusy && selected?.can_deduct && validAmount && !exceedsRefundable && effectiveDeductionReason);
  const canApprove = Boolean(!actionBusy && selected?.can_approve_refund && validAmount && !exceedsRefundable);
  const canRecord = Boolean(
    !actionBusy && selected?.can_record_refund && validAmount && !exceedsRefundable && hasMatchingAccount && hasReference,
  );
  const accountById = useMemo(() => {
    const out = new Map<string, Record<string, unknown>>();
    chartAccounts.forEach((account) => out.set(String(account.id), account));
    return out;
  }, [chartAccounts]);

  const mappingFieldErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    for (const [field, expectedType] of Object.entries(REQUIRED_MAPPING_TYPES)) {
      const selectedValue = mappingForm[field as keyof typeof mappingForm];
      if (!selectedValue) {
        errors[field] = `${expectedType} account is required.`;
        continue;
      }
      const selectedAccount = accountById.get(selectedValue);
      if (accountType(selectedAccount) !== expectedType) {
        errors[field] = `Select an active ${expectedType} chart account.`;
      }
    }
    const selectedSettlement = mappingForm.settlement_finance_account_id
      ? financeAccounts.find((account) => String(account.id) === mappingForm.settlement_finance_account_id)
      : undefined;
    if (mappingForm.settlement_finance_account_id && (!selectedSettlement || !isSelectableSettlementFinanceAccount(selectedSettlement))) {
      errors.settlement_finance_account_id = "Select an active collection-ready settlement finance account mapped to an ASSET chart account.";
    }
    return errors;
  }, [accountById, financeAccounts, mappingForm]);

  const canSaveMapping = Object.keys(mappingFieldErrors).length === 0;

  async function runAction(kind: "deduct" | "approve" | "record") {
    if (!selected || actionBusy) return;
    setActionBusy(true);
    try {
      if (kind === "deduct") {
        await createAdminDepositDeduction({
          subscription_id: selected.subscription_id,
          amount: form.amount,
          reason: effectiveDeductionReason,
        });
        setNotice(`Deposit deduction recorded (${effectiveDeductionReason}) and accounting bridge evaluated.`);
        setForm((current) => ({ ...current, amount: "", deduction_preset: "", reason: "" }));
      }
      if (kind === "approve") {
        const response = await approveAdminDepositRefund({ subscription_id: selected.subscription_id, amount: form.amount });
        setForm((current) => ({ ...current, approval_transaction_id: String(response.transaction_id ?? "") }));
        setNotice("Deposit refund approved.");
      }
      if (kind === "record") {
        const cleanRef = form.reference_no.trim();
        await recordAdminDepositRefund({
          subscription_id: selected.subscription_id,
          amount: form.amount,
          approval_transaction_id: form.approval_transaction_id ? Number(form.approval_transaction_id) : undefined,
          finance_account_id: Number(form.finance_account_id),
          payment_method: form.payment_method,
          payment_date: form.payment_date,
          reference_no: cleanRef,
          idempotency_key: `DEPOSIT-REFUND:${cleanRef.toUpperCase()}`,
        });
        setNotice("Deposit refund recorded and accounting bridge evaluated.");
        setForm((current) => ({ ...current, amount: "", reference_no: "", approval_transaction_id: "" }));
      }
      await load();
    } catch (err) {
      setError(formatApiError(err, "Deposit action failed."));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleEnsurePremade() {
    try {
      const response = await ensureAdminRentLeasePremadeAccountingSetup();
      setNotice(response.detail || "Premade rent/lease accounting setup is ready.");
      await load();
    } catch (err) {
      setError(formatApiError(err, "Failed to ensure premade rent/lease accounting setup."));
    }
  }

  async function handleSaveMapping() {
    if (!canSaveMapping) return;
    try {
      await saveAdminRentLeaseAccountMapping({
        monthly_income_account_id: Number(mappingForm.monthly_income_account_id),
        deposit_liability_account_id: Number(mappingForm.deposit_liability_account_id),
        deposit_refund_account_id: Number(mappingForm.deposit_refund_account_id),
        damage_recovery_income_account_id: Number(mappingForm.damage_recovery_income_account_id),
        settlement_finance_account_id: mappingForm.settlement_finance_account_id ? Number(mappingForm.settlement_finance_account_id) : null,
        notes: mappingForm.notes,
      });
      setBackendMappingFieldErrors({});
      setNotice("Rent/lease accounting mapping saved. Posting mode follows the backend bridge approval state.");
      await load();
    } catch (err) {
      if (err instanceof ApiError) setBackendMappingFieldErrors(err.fieldErrors);
      setError(formatApiError(err, "Failed to save account mapping."));
    }
  }

  return (
    <ERPPageShell
      eyebrow="Finance"
      title="Rent/Lease Deposit Operations"
      subtitle={SOURCE_NOTE}
      breadcrumbs={[{ label: "Admin", href: "/admin" }, { label: "Finance", href: "/admin/finance" }, { label: "Deposits" }]}
      statusBadge={{ label: "Admin Only", tone: "info" as const }}
    >
      {loading ? <LoadingBlock label="Loading deposit operations..." /> : null}
      {error ? <ErrorState title="Unable to load deposit workspace" message={error} onRetry={() => void load()} /> : null}
      {notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div> : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        {[
          ["Total deposit demands", kpis.count],
          ["Total collected", formatRupee(kpis.collected)],
          ["Total held", formatRupee(kpis.held)],
          ["Refundable amount", formatRupee(kpis.refundable)],
          ["Deducted amount", formatRupee(kpis.deducted)],
          ["Pending refund count", kpis.pendingRefunds],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-xl border bg-card p-4 shadow-sm">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
            <div className="mt-2 text-xl font-semibold">{value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <Link href={ROUTES.admin.rentLease} className="rounded-xl border px-3 py-2 text-sm font-semibold">Rent/Lease Workspace</Link>
        <Link href={`${ROUTES.admin.financeCollect}?workflow=unified`} className="rounded-xl border px-3 py-2 text-sm font-semibold">Unified Collection</Link>
        <Link href={ROUTES.admin.accountingSetup} className="rounded-xl border px-3 py-2 text-sm font-semibold">Accounting Setup</Link>
        <Link href={ROUTES.admin.accountingBridgeReconciliation} className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-900/20 px-3 py-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
          Bridge Reconciliation →
        </Link>
      </div>

      <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-900/20 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
        <span className="font-semibold">Accounting bridge: </span>
        Deposit deduction and refund transactions create source records. Journal entries (DR/CR ledger postings) are audit-deferred and must be posted manually via{" "}
        <Link href={ROUTES.admin.accountingBridgeReconciliation} className="underline font-medium">Bridge Reconciliation</Link>.
        Rows marked <span className="font-semibold">Bridge: Deferred</span> below have no journal entry yet.
      </div>

      <WorkspaceSection title="Deposit Register" description="Live rent/lease security deposit ledger with latest concrete source evidence.">
        {rows.length === 0 ? <EmptyState title="No deposit rows" description="No rent/lease security deposit demands are available yet." /> : (
          <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search contract, customer, phone..."
              className="h-9 w-64 max-w-full rounded-xl border border-border bg-background px-3 text-sm"
              aria-label="Search deposits"
            />
            <select value={planFilter} onChange={(e) => setPlanFilter(e.target.value as typeof planFilter)} className="h-9 rounded-xl border border-border bg-background px-2 text-sm" aria-label="Filter by plan">
              <option value="ALL">All plans</option>
              <option value="RENT">Rent</option>
              <option value="LEASE">Lease</option>
            </select>
            <select value={bridgeFilter} onChange={(e) => setBridgeFilter(e.target.value as typeof bridgeFilter)} className="h-9 rounded-xl border border-border bg-background px-2 text-sm" aria-label="Filter by bridge status">
              <option value="ALL">All bridge</option>
              <option value="POSTED">Posted</option>
              <option value="DEFERRED">Deferred</option>
            </select>
            <span className="ml-auto text-xs text-muted-foreground">{filteredRows.length} of {rows.length} deposit{rows.length === 1 ? "" : "s"}</span>
          </div>
          {filteredRows.length === 0 ? <EmptyState title="No matching deposits" description="No deposit rows match the current search or filters." /> : (
          <DataTableShell>
            <MobileSafeTable className="border-none bg-transparent">
              <table className="min-w-full text-sm">
                <thead className="bg-muted/40 text-left">
                  <tr>
                    <th className="px-3 py-2">Contract</th>
                    <th className="px-3 py-2">Customer</th>
                    <th className="px-3 py-2">Plan</th>
                    <th className="px-3 py-2 text-right">Collected</th>
                    <th className="px-3 py-2 text-right">Held</th>
                    <th className="px-3 py-2 text-right">Refundable</th>
                    <th className="px-3 py-2 text-right">Deducted</th>
                    <th className="px-3 py-2">Posture</th>
                    <th className="px-3 py-2">Bridge</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedRows.map((row) => {
                    const hasTx = Boolean(row.latest_transaction?.transaction_id);
                    return (
                    <tr
                      key={row.demand_id}
                      tabIndex={0}
                      role="button"
                      onClick={() => {
                        setSelectedId(row.demand_id);
                        setForm((current) => ({
                          ...current,
                          amount: "",
                          deduction_preset: "",
                          reason: "",
                          approval_transaction_id: "",
                          reference_no: "",
                        }));
                      }}
                      className={`cursor-pointer border-t ${selectedId === row.demand_id ? "bg-muted/60" : "hover:bg-muted/40"}`}
                    >
                      <td className="px-3 py-2">
                        <div className="font-medium">{row.subscription_number || `SUB-${row.subscription_id}`}</div>
                        <div className="text-xs text-muted-foreground">Demand #{row.demand_id}</div>
                      </td>
                      <td className="px-3 py-2">
                        <div>{row.customer_name}</div>
                        {row.customer_phone ? <div className="text-xs text-muted-foreground">{row.customer_phone}</div> : null}
                      </td>
                      <td className="px-3 py-2">{row.plan_type}</td>
                      <td className="px-3 py-2 text-right font-medium">{formatRupee(row.collected_amount)}</td>
                      <td className="px-3 py-2 text-right">{formatRupee(row.held_amount)}</td>
                      <td className="px-3 py-2 text-right">{formatRupee(row.refundable_amount)}</td>
                      <td className="px-3 py-2 text-right">{formatRupee(row.deducted_amount)}</td>
                      <td className="px-3 py-2">
                        <StatusBadge status={posture(row)} />
                        {row.disabled_reason ? <div className="mt-1 max-w-[12rem] text-xs text-muted-foreground">{row.disabled_reason}</div> : null}
                      </td>
                      <td className="px-3 py-2">
                        {hasTx ? (
                          row.latest_transaction?.bridge_posted ? (
                            <span className="inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300" title={row.latest_transaction?.posted_journal_entry_id ? `Journal #${row.latest_transaction.posted_journal_entry_id}` : undefined}>
                              Posted
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                              Deferred
                            </span>
                          )
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </MobileSafeTable>
          </DataTableShell>
          )}
          {totalPages > 1 ? (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-xs text-muted-foreground">Page {currentPage} of {totalPages}</span>
              <div className="flex gap-2">
                <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={currentPage <= 1} className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium disabled:opacity-40">Prev</button>
                <button type="button" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={currentPage >= totalPages} className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium disabled:opacity-40">Next</button>
              </div>
            </div>
          ) : null}
          </div>
        )}
      </WorkspaceSection>

      <WorkspaceSection title="Selected Deposit Action Panel" description="Select a register row first. No manual subscription ID entry is required.">
        {selected ? (
          <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
            <div className="rounded-xl border bg-card p-4">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Selected contract</div>
              <div className="mt-2 text-lg font-semibold">{selected.subscription_number || `SUB-${selected.subscription_id}`}</div>
              <div className="mt-1 text-sm text-muted-foreground">{selected.customer_name} · {selected.plan_type}</div>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-muted-foreground">Collected</dt><dd className="font-semibold">{formatRupee(selected.collected_amount)}</dd></div>
                <div><dt className="text-muted-foreground">Held</dt><dd className="font-semibold">{formatRupee(selected.held_amount)}</dd></div>
                <div><dt className="text-muted-foreground">Refundable</dt><dd className="font-semibold">{formatRupee(selected.refundable_amount)}</dd></div>
                <div><dt className="text-muted-foreground">Deducted</dt><dd className="font-semibold">{formatRupee(selected.deducted_amount)}</dd></div>
                <div><dt className="text-muted-foreground">Source ref</dt><dd className="font-semibold">{selected.latest_transaction?.source_reference || selected.latest_transaction?.transaction_number || "-"}</dd></div>
                <div><dt className="text-muted-foreground">Source type</dt><dd className="font-semibold">{selected.latest_transaction?.transaction_type || "-"}</dd></div>
                <div><dt className="text-muted-foreground">Method</dt><dd className="font-semibold">{selected.latest_transaction?.payment_method || "-"}</dd></div>
                <div><dt className="text-muted-foreground">Finance account</dt><dd className="font-semibold">{selected.latest_transaction?.finance_account_name || selected.latest_transaction?.finance_account_id || "-"}</dd></div>
              </dl>
              {selected.settlement ? <DepositSettlementStatement settlement={selected.settlement} /> : null}
              {/* The unit that came back on this contract — hidden when nothing is waiting */}
              {selected.subscription_id ? (
                <ReturnedAssetReleaseButton subscriptionId={selected.subscription_id} />
              ) : null}
            </div>
            <div className="rounded-xl border bg-card p-4">
              <div className="rounded-xl border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">{HISTORY_NOTE}</div>
              {selected.disabled_reason ? <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{selected.disabled_reason}</div> : null}
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  <span>Amount (₹) *</span>
                  <input
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                    placeholder="e.g. 500 or 4000"
                    value={form.amount}
                    onChange={(e) => setForm((c) => ({ ...c, amount: e.target.value }))}
                  />
                </label>

                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  <span>Refund Approval ID <span className="font-normal">(optional — auto-filled)</span></span>
                  <input
                    className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                    placeholder="Click Approve Refund first (auto-fills)"
                    value={form.approval_transaction_id}
                    onChange={(e) => setForm((c) => ({ ...c, approval_transaction_id: e.target.value }))}
                  />
                </label>

                <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs text-sky-900 md:col-span-2 dark:border-sky-900/40 dark:bg-sky-950/20 dark:text-sky-200">
                  <div>
                    <strong>What is Refund Approval ID?</strong> Step 1: Click <strong>Approve Refund</strong> to create an approval record (its ID auto-fills here). Step 2: Enter Cash voucher / UPI UTR ref and click <strong>Record Refund</strong>. Leaving it blank is also allowed if you skip the approval marker.
                  </div>
                  {pendingApprovals.length > 0 ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">Pending approval(s) for this contract:</span>
                      {pendingApprovals.map((ap) => {
                        const isPicked = form.approval_transaction_id === String(ap.id);
                        return (
                          <button
                            key={ap.id}
                            type="button"
                            onClick={() =>
                              setForm((c) => ({
                                ...c,
                                approval_transaction_id: String(ap.id),
                                amount: c.amount || ap.amount,
                              }))
                            }
                            className={`rounded-lg border px-2 py-0.5 font-mono text-[11px] font-semibold transition ${
                              isPicked
                                ? "border-sky-600 bg-sky-600 text-white"
                                : "border-sky-300 bg-white text-sky-900 hover:bg-sky-100"
                            }`}
                          >
                            Use Approval #{ap.id} · {formatRupee(ap.amount)} ({ap.date || ap.transaction_number})
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  <span>Refund Method</span>
                  <select className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground" value={form.payment_method} onChange={(e) => setForm((c) => ({ ...c, payment_method: e.target.value }))}>
                    <option value="CASH">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="BANK">Bank</option>
                  </select>
                </label>

                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  <span>Paid From Account</span>
                  <select className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground" value={form.finance_account_id} onChange={(e) => setForm((c) => ({ ...c, finance_account_id: e.target.value }))}>
                    <option value="">
                      {matchingRefundAccounts.length === 0
                        ? `No active ${form.payment_method === "CASH" ? "CASH" : "UPI/BANK"} finance account`
                        : `Select ${form.payment_method === "CASH" ? "CASH" : "UPI/BANK"} finance account`}
                    </option>
                    {matchingRefundAccounts.map((acc) => (
                      <option key={String(acc.id)} value={String(acc.id)}>
                        {String(acc.name)} ({String(acc.kind)})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  <span>Refund Date</span>
                  <input className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground" type="date" value={form.payment_date} onChange={(e) => setForm((c) => ({ ...c, payment_date: e.target.value }))} />
                </label>

                <label className="grid gap-1 text-xs font-medium text-muted-foreground">
                  <span>{form.payment_method === "CASH" ? "Cash Voucher Ref No. *" : "UPI / Bank UTR Ref No. *"}</span>
                  <div className="flex gap-2">
                    <input
                      className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                      placeholder={form.payment_method === "CASH" ? "Cash voucher ref no. *" : "UPI / Bank UTR ref no. *"}
                      value={form.reference_no}
                      onChange={(e) => setForm((c) => ({ ...c, reference_no: e.target.value }))}
                    />
                    <button
                      type="button"
                      className="shrink-0 rounded-xl border bg-muted/40 px-2.5 py-2 text-xs font-semibold text-foreground hover:bg-muted"
                      onClick={() => {
                        const compactDate = (form.payment_date || new Date().toISOString().slice(0, 10)).replaceAll("-", "");
                        const prefix = form.payment_method.toUpperCase();
                        setForm((c) => ({ ...c, reference_no: `${prefix}-SUB${selected.subscription_id}-${compactDate}` }));
                      }}
                    >
                      Generate Ref
                    </button>
                  </div>
                </label>

                <div className="text-xs text-muted-foreground md:col-span-2">
                  {refundReferenceHint(form.payment_method)}
                  {exceedsRefundable ? (
                    <span className="ml-2 font-semibold text-red-700">
                      Amount exceeds refundable deposit ({formatRupee(selected.refundable_amount)}).
                    </span>
                  ) : null}
                  {selected.can_record_refund && validAmount && !exceedsRefundable && !hasReference ? (
                    <span className="ml-2 font-medium text-amber-800">
                      Enter or generate a reference no. to enable Record Refund.
                    </span>
                  ) : null}
                </div>

                <div className="space-y-2 rounded-xl border border-amber-200/80 bg-amber-50/50 p-3 md:col-span-2 dark:border-amber-900/40 dark:bg-amber-950/20">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                      Deduct Deposit Reason (Van Fare / Transport, Damage, Overstay, etc.)
                    </span>
                    {form.deduction_preset ? (
                      <button
                        type="button"
                        onClick={() => setForm((c) => ({ ...c, deduction_preset: "" }))}
                        className="text-[11px] font-medium text-amber-800 underline dark:text-amber-300"
                      >
                        Clear preset
                      </button>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DEDUCTION_PRESETS.map((preset) => {
                      const active = form.deduction_preset === preset;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setForm((c) => ({ ...c, deduction_preset: active ? "" : preset }))}
                          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                            active
                              ? "border-amber-700 bg-amber-700 text-white"
                              : "border-amber-300 bg-white text-amber-950 hover:bg-amber-100 dark:border-amber-800 dark:bg-background dark:text-amber-200"
                          }`}
                        >
                          {preset}
                        </button>
                      );
                    })}
                  </div>
                  <input
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground"
                    placeholder={
                      form.deduction_preset
                        ? `Optional note for ${form.deduction_preset} (e.g. pickup trip / invoice detail)`
                        : "Pick a reason above (e.g. Van Fare / Transport) or type custom reason"
                    }
                    value={form.reason}
                    onChange={(e) => setForm((c) => ({ ...c, reason: e.target.value }))}
                  />
                  {effectiveDeductionReason ? (
                    <div className="text-[11px] text-amber-900 dark:text-amber-200">
                      Will save deduction reason as: <strong>{effectiveDeductionReason}</strong>
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link href={`${ROUTES.admin.financeCollect}?workflow=unified&subscription=${selected.subscription_id}`} aria-disabled={!selected.can_collect} className={`rounded-xl border px-3 py-2 text-sm font-semibold ${selected.can_collect ? "" : "pointer-events-none opacity-50"}`}>Collect Deposit</Link>
                <button type="button" disabled={!canDeduct} className="rounded-xl border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50" onClick={() => void runAction("deduct")}>Record Deduction</button>
                <button type="button" disabled={!canApprove} className="rounded-xl border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50" onClick={() => void runAction("approve")}>Approve Refund</button>
                <button type="button" disabled={!canRecord} className="rounded-xl border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50" onClick={() => void runAction("record")}>Record Refund</button>
              </div>
            </div>
          </div>
        ) : <EmptyState title="Select a deposit" description="Choose a deposit register row to open controlled actions." />}
      </WorkspaceSection>

      <WorkspaceSection title="Accounting Mapping Panel" description={MAPPING_NOTE}>
        <div id="accounting-mapping" className="rounded-xl border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">{mappingNote}</div>
        <div className="mt-2 rounded-xl border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
          Rent/lease posting:{" "}
          <span className="font-semibold text-foreground">
            {postingMode === "POSTING_ENABLED"
              ? "Enabled"
              : postingMode === "AUDIT_DEFERRED"
                ? "Waiting for approval"
                : postingMode.replace(/_/g, " ").toLowerCase()}
          </span>
          {postingOperatorAction ? <span className="ml-2">Action: {postingOperatorAction}</span> : null}
          {depositAutoPosting ? (
            <div className="mt-1">
              Deposit receipts:{" "}
              <span className="font-semibold text-foreground">
                {depositAutoPosting.receipts ? "post to the journal automatically" : "not posted until approved"}
              </span>
              {" · "}Deposit refunds:{" "}
              <span className="font-semibold text-foreground">
                {depositAutoPosting.refunds ? "post to the journal automatically" : "not posted until approved"}
              </span>
            </div>
          ) : null}
        </div>
        {mappingSetupError ? <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Repair required: {mappingSetupError}</div> : null}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="rounded-xl border px-3 py-2 text-sm font-semibold" onClick={() => void handleEnsurePremade()}>
            Ensure Premade COA + FA + Mapping
          </button>
          {mapping ? <div className="text-xs text-muted-foreground">Active mapping ID: {String(mapping.id)}</div> : null}
        </div>
        {mapping ? (
          <div className="mt-3 grid gap-2 rounded-xl border bg-card p-3 text-xs text-muted-foreground md:grid-cols-2">
            <div>Monthly income: {String(mapping.monthly_income_account_code ?? "-")}</div>
            <div>Deposit liability: {String(mapping.deposit_liability_account_code ?? "-")}</div>
            <div>Deposit refund: {String(mapping.deposit_refund_account_code ?? "-")}</div>
            <div>Damage recovery: {String(mapping.damage_recovery_income_account_code ?? "-")}</div>
            <div className="md:col-span-2">Settlement FA: {String(mapping.settlement_finance_account_name ?? mapping.settlement_finance_account_id ?? "-")}</div>
          </div>
        ) : null}
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {[
            ["monthly_income_account_id", "Monthly income account", "INCOME"],
            ["deposit_liability_account_id", "Deposit liability account", "LIABILITY"],
            ["deposit_refund_account_id", "Deposit refund account", "ASSET"],
            ["damage_recovery_income_account_id", "Damage recovery income account", "INCOME"],
          ].map(([key, label, expectedType]) => (
            <label htmlFor="f-label-expectedtype-setmappingform-c-c-ke" key={key} className="text-sm">
              <div className="mb-1 text-xs text-muted-foreground">{label} ({expectedType})</div>
              <select className="w-full rounded-xl border px-3 py-2 text-sm" value={mappingForm[key as keyof typeof mappingForm]} onChange={(e) => setMappingForm((c) => ({ ...c, [key]: e.target.value }))}>
                <option value="">Select account</option>
                {chartAccounts
                  .filter((acc) => accountType(acc) === expectedType)
                  .map((acc) => <option key={String(acc.id)} value={String(acc.id)}>{String(acc.code)} - {String(acc.name)} ({String(acc.account_type ?? acc.type)})</option>)}
              </select>
              {mappingFieldErrors[key] ? <div className="mt-1 text-xs text-red-700">{mappingFieldErrors[key]}</div> : null}
              {backendMappingFieldErrors[key]?.length ? <div className="mt-1 text-xs text-red-700">{backendMappingFieldErrors[key].join(" ")}</div> : null}
            </label>
          ))}
          <label className="text-sm">
            <div className="mb-1 text-xs text-muted-foreground">Settlement finance account</div>
            <select className="w-full rounded-xl border px-3 py-2 text-sm" value={mappingForm.settlement_finance_account_id} onChange={(e) => setMappingForm((c) => ({ ...c, settlement_finance_account_id: e.target.value }))}>
              <option value="">Use premade/default</option>
              {financeAccounts
                .filter(isSelectableSettlementFinanceAccount)
                .map((acc) => <option key={String(acc.id)} value={String(acc.id)}>{String(acc.name)} ({String(acc.kind)})</option>)}
            </select>
            {mappingFieldErrors.settlement_finance_account_id ? <div className="mt-1 text-xs text-red-700">{mappingFieldErrors.settlement_finance_account_id}</div> : null}
            {backendMappingFieldErrors.settlement_finance_account?.length ? <div className="mt-1 text-xs text-red-700">{backendMappingFieldErrors.settlement_finance_account.join(" ")}</div> : null}
          </label>
          <textarea id="f-label-expectedtype-setmappingform-c-c-ke" className="rounded-xl border px-3 py-2 text-sm md:col-span-2" rows={3} placeholder="Notes" value={mappingForm.notes} onChange={(e) => setMappingForm((c) => ({ ...c, notes: e.target.value }))} />
        </div>
        <button type="button" disabled={!canSaveMapping} className="mt-3 rounded-xl border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50" onClick={() => void handleSaveMapping()}>Save Manual Mapping</button>
      </WorkspaceSection>
    </ERPPageShell>
  );
}
