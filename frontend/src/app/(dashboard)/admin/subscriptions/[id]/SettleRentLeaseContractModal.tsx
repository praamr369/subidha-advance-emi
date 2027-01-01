"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Modal from "@/components/ui/modal";
import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";
import { listFinanceAccounts, type FinanceAccount } from "@/services/accounting";
import { processUnifiedCollection } from "@/services/collections";
import {
  getContractSettlementPreview,
  settleContract,
  type ContractSettleAction,
  type ContractSettlementPreview,
} from "@/services/contracts";
import { getAdminRentLeaseAccountMapping } from "@/services/phase4-finance";
import { ApiError } from "@/lib/api";
import {
  isOnlinePaymentMethod,
  referenceFieldLabel,
  referenceFieldPlaceholder,
} from "@/lib/payment-methods";

const inputClass =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function rupee(value: string | number | undefined | null): string {
  const n = Number(value ?? 0);
  return `₹${(Number.isFinite(n) ? n : 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function errorText(err: unknown): string {
  if (err instanceof ApiError && Object.keys(err.fieldErrors).length > 0) {
    return Object.values(err.fieldErrors).flat().join(" ");
  }
  return err instanceof Error ? err.message : "Settlement failed.";
}

function isPayoutAccount(account: Record<string, unknown>): boolean {
  if (account.is_active === false || account.diagnostic_only === true || account.system_posting_profile === true) return false;
  if (account.selectable_for_collection !== undefined) return Boolean(account.selectable_for_collection);
  if (account.is_selectable_collection_account !== undefined) return Boolean(account.is_selectable_collection_account);
  return true;
}

export function SettleRentLeaseContractModal({
  subscriptionId,
  open,
  onOpenChange,
  onSettled,
}: {
  subscriptionId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSettled: () => void;
}) {
  const [preview, setPreview] = useState<ContractSettlementPreview | null>(null);
  const [accounts, setAccounts] = useState<Array<Record<string, unknown>>>([]);
  const [collectionAccounts, setCollectionAccounts] = useState<FinanceAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [showCollectForm, setShowCollectForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [collectForm, setCollectForm] = useState({
    amount: "",
    finance_account_id: "",
    payment_method: "UPI" as "CASH" | "UPI" | "TRANSFER" | "CARD" | "CHEQUE",
    payment_date: new Date().toISOString().slice(0, 10),
    reference_no: "",
    note: "",
  });
  const [form, setForm] = useState({
    action: "" as ContractSettleAction | "",
    reason: "",
    waive_unpaid_rent: false,
    deduction_amount: "",
    deduction_reason: "",
    finance_account_id: "",
    payment_method: "CASH",
    payment_date: new Date().toISOString().slice(0, 10),
    reference_no: "",
  });

  const loadSettlementData = useCallback(async () => {
    setLoading(true);
    try {
      const [nextPreview, mapping, colRes] = await Promise.all([
        getContractSettlementPreview(subscriptionId),
        getAdminRentLeaseAccountMapping().catch(() => null),
        listFinanceAccounts({ is_active: 1, page_size: 100, for_payment_collection: "true" }).catch(() => null),
      ]);
      setPreview(nextPreview);
      const payout = (mapping?.finance_accounts ?? []).filter(isPayoutAccount);
      setAccounts(payout);
      const rawCol = Array.isArray(colRes) ? colRes : colRes?.results ?? [];
      setCollectionAccounts(rawCol);
      const settlementId = String(mapping?.mapping?.settlement_finance_account_id ?? "");
      setForm((current) => ({
        ...current,
        action: nextPreview.recommended_action ?? current.action ?? "",
        finance_account_id:
          current.finance_account_id || settlementId || String(payout[0]?.id ?? ""),
      }));
      const firstUnpaid = Number(nextPreview.unpaid_rent_amount ?? 0);
      const suggestedCol = firstUnpaid > 0 ? firstUnpaid : Number(nextPreview.customer_shortfall ?? 0);
      setCollectForm((current) => ({
        ...current,
        amount: suggestedCol > 0 ? suggestedCol.toFixed(2) : "",
        finance_account_id:
          current.finance_account_id || String(rawCol.find((a) => a.kind === "UPI" || a.kind === "CASH")?.id ?? rawCol[0]?.id ?? ""),
        note: current.note || `Closing balance collection for ${nextPreview.contract_number || `SUB-${subscriptionId}`}`,
      }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [subscriptionId]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setMessage(null);
    setShowCollectForm(false);
    void loadSettlementData();
  }, [open, loadSettlementData]);

  const refundable = Number(preview?.deposit_refundable ?? 0);
  const deduction = Math.max(Number(form.deduction_amount || 0), 0);
  const refundNow = Math.max(refundable - deduction, 0);
  const unpaid = Number(preview?.unpaid_rent_amount ?? 0);
  const shortfall = Number(preview?.customer_shortfall ?? 0);
  const depositDeductions = preview?.deposit_settlement?.deductions ?? [];
  const planToken = (preview?.plan_type || "RENT").toUpperCase() === "LEASE" ? "LEASE" : "RENT";
  const contractRef = preview?.contract_number || `SUB-${subscriptionId}`;
  const allowed = preview?.allowed_actions ?? [];
  const blockers = preview?.blockers ?? [];

  const selectedCollectAccount = useMemo(
    () => collectionAccounts.find((acc) => String(acc.id) === collectForm.finance_account_id) ?? null,
    [collectionAccounts, collectForm.finance_account_id]
  );

  function buildDeductionReasonSummary(): string {
    const parts: string[] = [];
    for (const d of depositDeductions) {
      const label = (d.type || "DEDUCTION").replaceAll("_", " ");
      parts.push(`${label} ₹${d.amount}${d.date ? ` (${d.date})` : ""}: ${d.reason || "—"}`);
    }
    if (deduction > 0) {
      parts.push(
        `Closing deduction ₹${deduction.toFixed(2)}: ${form.deduction_reason.trim() || "damage / adjustment"}`
      );
    }
    return parts.join("; ");
  }

  function handleOpenClosingShare() {
    const dep = preview?.deposit_settlement;
    const depositHeld = dep?.received ?? refundable.toFixed(2);
    const totalDeducted = Number(dep?.deducted ?? 0) + deduction;
    const dueBalance = shortfall > 0 ? shortfall : unpaid > 0 ? unpaid : 0;
    const closingStatus = message ? "CLOSED" : preview?.status || "RETURNED";
    const modeLabel =
      refundNow > 0
        ? form.payment_method
        : dueBalance > 0
          ? "UPI / QR / Bank / Cash"
          : "Settled";

    openWhatsAppDirectModal({
      partyType: "CUSTOMER",
      isRegistered: Boolean(preview?.customer_id),
      customerId: preview?.customer_id ?? null,
      subscriptionId,
      phone: preview?.customer_phone || "",
      email: preview?.customer_email || "",
      name: preview?.customer_name || "Customer",
      eventType: "DEPOSIT_SETTLEMENT",
      ref: contractRef,
      amount: String(depositHeld),
      deductionAmount: totalDeducted.toFixed(2),
      netAmount: refundNow.toFixed(2),
      balance: dueBalance.toFixed(2),
      reason: buildDeductionReasonSummary(),
      paymentMode: modeLabel,
      receipt: form.reference_no.trim() || contractRef,
      planLabel: planToken,
      status: closingStatus,
      pdfApiPath:
        planToken === "LEASE"
          ? `/admin/lease-contracts/${subscriptionId}/pdf/`
          : `/admin/rent-contracts/${subscriptionId}/pdf/`,
      pdfFilename: `contract-${contractRef.replace(/\//g, "-")}.pdf`,
      sourceModel: "Subscription",
      sourceId: String(subscriptionId),
    });
  }

  function handleOpenBalanceQr() {
    const qrAmount = unpaid > 0 ? unpaid : shortfall;
    openDynamicUpiQrModal({
      title: `Collect ${planToken} Closing Balance`,
      subtitle: `Contract ${contractRef} · Pay via UPI / QR and enter UTR reference`,
      referenceNo: contractRef,
      customerName: preview?.customer_name || "Customer",
      customerPhone: preview?.customer_phone || "",
      customerId: preview?.customer_id ?? null,
      defaultAmount: qrAmount > 0 ? qrAmount.toFixed(2) : undefined,
      sourceType: planToken,
      sourceId: subscriptionId,
    });
  }

  async function handleCollectBalance() {
    const amt = Number(collectForm.amount || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError("Enter a valid collection amount greater than zero.");
      return;
    }
    if (!collectForm.finance_account_id) {
      setError("Select the Cash / Bank / UPI account receiving the payment.");
      return;
    }
    if (
      isOnlinePaymentMethod(collectForm.payment_method, selectedCollectAccount?.kind) &&
      !collectForm.reference_no.trim()
    ) {
      setError("QR / UPI / Bank UTR reference number is required for online collection.");
      return;
    }
    try {
      setCollecting(true);
      setError(null);
      const res = await processUnifiedCollection({
        source_type: planToken,
        source_id: subscriptionId,
        amount: amt.toFixed(2),
        payment_method: collectForm.payment_method,
        finance_account_id: Number(collectForm.finance_account_id),
        reference_no: collectForm.reference_no.trim() || undefined,
        payment_date: collectForm.payment_date,
        receipt_date: collectForm.payment_date,
        note: collectForm.note.trim() || undefined,
        notes: collectForm.note.trim() || undefined,
        idempotency_key: `CLOSE-COL-${subscriptionId}-${Date.now()}`,
      });
      setMessage(res.message || `Collected ${rupee(amt)} (${collectForm.payment_method}).`);
      setShowCollectForm(false);
      setCollectForm((c) => ({ ...c, reference_no: "" }));
      await loadSettlementData();
      onSettled();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setCollecting(false);
    }
  }

  const selectedAccount = useMemo(
    () => accounts.find((acc) => String(acc.id) === form.finance_account_id) ?? null,
    [accounts, form.finance_account_id]
  );
  const selectedAccountKind = typeof selectedAccount?.kind === "string" ? selectedAccount.kind : undefined;

  const problems = useMemo(() => {
    const list: string[] = [];
    if (!form.action) list.push("Choose close or cancel.");
    if (form.action === "CANCEL" && !form.reason.trim()) list.push("Give a cancellation reason.");
    if (deduction > refundable) list.push("Deduction is more than the refundable deposit.");
    if (deduction > 0 && !form.deduction_reason.trim()) list.push("Say why the deposit is deducted.");
    if (refundNow > 0 && !form.finance_account_id) list.push("Pick the account the refund is paid from.");
    if (refundNow > 0 && isOnlinePaymentMethod(form.payment_method, selectedAccountKind) && !form.reference_no.trim()) {
      list.push("UTR / Transaction Reference No. is required for online deposit refunds.");
    }
    if (unpaid > 0 && !form.waive_unpaid_rent) list.push("Collect the unpaid rent first, or tick waive.");
    return list;
  }, [form, deduction, refundable, refundNow, unpaid, selectedAccountKind]);

  async function handleSubmit() {
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    try {
      setSaving(true);
      setError(null);
      const result = await settleContract(subscriptionId, {
        action: form.action as ContractSettleAction,
        reason: form.reason.trim(),
        waive_unpaid_rent: form.waive_unpaid_rent,
        deduction_amount: deduction > 0 ? deduction.toFixed(2) : undefined,
        deduction_reason: form.deduction_reason.trim(),
        finance_account_id: form.finance_account_id ? Number(form.finance_account_id) : undefined,
        payment_method: form.payment_method,
        payment_date: form.payment_date,
        reference_no: form.reference_no.trim(),
      });
      setMessage(
        `Contract ${result.status}. Deposit refunded ${rupee(result.deposit_refunded)}` +
          (result.refund_reference ? ` (${result.refund_reference})` : "") +
          `. Nothing left to collect.`
      );
      onSettled();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const done = Boolean(message);

  return (
    <Modal title="Settle contract — refund deposit & close" open={open} onClose={() => onOpenChange(false)}>
      <div className="space-y-4">
        {loading ? <p className="text-sm text-muted-foreground">Loading settlement…</p> : null}

        {preview && !preview.applicable ? (
          <p className="text-sm text-muted-foreground">{preview.reason}</p>
        ) : null}

        {blockers.length > 0 ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {blockers.map((b) => (
              <p key={b}>{b}</p>
            ))}
          </div>
        ) : null}

        {preview?.applicable && allowed.length > 0 && !done ? (
          <>
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">What happens to the contract</legend>
              {allowed.map((action) => (
                <label key={action} className="flex items-start gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                  <input
                    type="radio"
                    name="settle_action"
                    className="mt-1"
                    checked={form.action === action}
                    onChange={() => setForm((c) => ({ ...c, action }))}
                  />
                  <span>
                    <span className="font-semibold">{action === "CLOSE" ? "Close contract" : "Cancel contract"}</span>
                    <span className="block text-xs text-muted-foreground">
                      {action === "CLOSE"
                        ? "Goods are back. Finish the contract normally."
                        : "End the contract early. Goods never went out, or are already back."}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>

            <label className="grid gap-1 text-sm">
              <span className="font-medium">Reason {form.action === "CANCEL" ? "(required)" : "(optional)"}</span>
              <textarea
                className={`${inputClass} h-16`}
                value={form.reason}
                onChange={(e) => setForm((c) => ({ ...c, reason: e.target.value }))}
              />
            </label>

            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <div className="font-medium">Rent</div>
              {preview.minimum_one_month_applied ? (
                <div className="mt-1 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs text-sky-900">
                  Short-term rental ({preview.rental_days_used} day{preview.rental_days_used === 1 ? "" : "s"}): Minimum 1-month rental policy applies — full Month 1 rent ({rupee(preview.monthly_rent_amount)}) is owed even for 1-day, 2-day, or 1-week rentals.
                </div>
              ) : null}
              <p className="mt-1 text-xs text-muted-foreground">
                Contract tenure: {preview.contract_tenure_months ?? "—"} mo · Billed months: {preview.months_billed_count ?? 0} · {preview.months_to_cancel ?? 0} unused future month(s) ({rupee(preview.months_to_cancel_amount)}) will be cancelled.
              </p>
              {unpaid > 0 ? (
                <div className="mt-2 space-y-2">
                  <label className="flex items-start gap-2 text-amber-900">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={form.waive_unpaid_rent}
                      onChange={(e) => setForm((c) => ({ ...c, waive_unpaid_rent: e.target.checked }))}
                    />
                    <span>
                      {rupee(unpaid)} rent is unpaid for months already used ({preview.unpaid_rent_months?.length ?? 0}).
                      Collect via QR / UPI / Bank / Cash below, or tick to waive it.
                    </span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleOpenBalanceQr}
                      className="inline-flex h-8 items-center rounded-md border border-indigo-300 bg-indigo-50 px-3 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
                    >
                      Send Payment QR (UPI)
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCollectForm((v) => !v)}
                      className="inline-flex h-8 items-center rounded-md border border-emerald-300 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      {showCollectForm ? "Hide Collect Form" : "Collect Balance (QR Ref / UPI / Bank / Cash)"}
                    </button>
                  </div>
                  {showCollectForm ? (
                    <div className="rounded-md border border-emerald-200 bg-emerald-50/50 p-2.5 grid gap-2 sm:grid-cols-2">
                      <label className="grid gap-1 text-xs">
                        <span>Amount to collect</span>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          className={inputClass}
                          value={collectForm.amount}
                          onChange={(e) => setCollectForm((c) => ({ ...c, amount: e.target.value }))}
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span>Payment Method</span>
                        <select
                          className={inputClass}
                          value={collectForm.payment_method}
                          onChange={(e) =>
                            setCollectForm((c) => ({
                              ...c,
                              payment_method: e.target.value as "CASH" | "UPI" | "TRANSFER" | "CARD" | "CHEQUE",
                            }))
                          }
                        >
                          <option value="UPI">UPI / QR Code</option>
                          <option value="TRANSFER">Bank Transfer (NEFT/IMPS/RTGS)</option>
                          <option value="CASH">Cash</option>
                          <option value="CARD">Card</option>
                          <option value="CHEQUE">Cheque</option>
                        </select>
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span>Receiving Account</span>
                        <select
                          className={inputClass}
                          value={collectForm.finance_account_id}
                          onChange={(e) => setCollectForm((c) => ({ ...c, finance_account_id: e.target.value }))}
                        >
                          <option value="">Select account</option>
                          {collectionAccounts.map((acc) => (
                            <option key={String(acc.id)} value={String(acc.id)}>
                              {String(acc.name ?? acc.id)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span>{referenceFieldLabel(collectForm.payment_method, selectedCollectAccount?.kind)}</span>
                        <input
                          className={inputClass}
                          placeholder={referenceFieldPlaceholder(collectForm.payment_method, selectedCollectAccount?.kind)}
                          value={collectForm.reference_no}
                          onChange={(e) => setCollectForm((c) => ({ ...c, reference_no: e.target.value }))}
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span>Collection Date</span>
                        <input
                          type="date"
                          className={inputClass}
                          value={collectForm.payment_date}
                          onChange={(e) => setCollectForm((c) => ({ ...c, payment_date: e.target.value }))}
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        <span>Note / QR Ref Note</span>
                        <input
                          className={inputClass}
                          value={collectForm.note}
                          onChange={(e) => setCollectForm((c) => ({ ...c, note: e.target.value }))}
                        />
                      </label>
                      <div className="sm:col-span-2 flex justify-end">
                        <button
                          type="button"
                          disabled={collecting}
                          onClick={() => void handleCollectBalance()}
                          className="inline-flex h-8 items-center rounded-md bg-emerald-700 px-3 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          {collecting ? "Recording…" : `Record ${rupee(collectForm.amount)} Collection`}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-emerald-700">No unpaid rent.</p>
              )}
            </div>

            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <div className="font-medium">Security deposit</div>
              <p className="text-xs text-muted-foreground">
                Received: {rupee(preview.deposit_settlement?.received ?? 0)} · Total deducted:{" "}
                {rupee(preview.deposit_settlement?.deducted ?? 0)} · Refundable now: {rupee(refundable)}
              </p>
              {depositDeductions.length > 0 ? (
                <div className="mt-2 overflow-x-auto rounded-md border border-border bg-background">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-muted/60 text-[11px] uppercase text-muted-foreground">
                      <tr>
                        <th className="px-2 py-1.5">Voucher</th>
                        <th className="px-2 py-1.5">Date</th>
                        <th className="px-2 py-1.5">Type</th>
                        <th className="px-2 py-1.5 text-right">Amount</th>
                        <th className="px-2 py-1.5">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {depositDeductions.map((d) => (
                        <tr key={d.transaction_number}>
                          <td className="px-2 py-1.5 font-mono text-[11px]">{d.transaction_number}</td>
                          <td className="px-2 py-1.5 whitespace-nowrap">{d.date || "—"}</td>
                          <td className="px-2 py-1.5 whitespace-nowrap">{(d.type || "DEDUCTION").replaceAll("_", " ")}</td>
                          <td className="px-2 py-1.5 text-right font-semibold text-red-700">{rupee(d.amount)}</td>
                          <td className="px-2 py-1.5">{d.reason || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {shortfall > 0 ? (
                <div className="mt-2 rounded-md border border-red-300 bg-red-50 px-2.5 py-2 text-xs text-red-900">
                  <strong>Customer shortfall beyond deposit: {rupee(shortfall)}.</strong>{" "}
                  Collect via Payment QR (UPI), Bank Transfer, or Cash before closing.
                </div>
              ) : null}
              {preview.overstay && Number(preview.overstay.net_chargeable_amount ?? 0) > 0 ? (
                <div className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-950">
                  <div className="font-semibold">
                    Overstay detected: {preview.overstay.overstay_days} day(s) past{" "}
                    {preview.overstay.contract_end_date} · Uncharged daily yield:{" "}
                    {rupee(preview.overstay.net_chargeable_amount)}
                  </div>
                  <p className="mt-0.5">
                    Review per-item daily yield charges and deduct from the security deposit on the{" "}
                    <a
                      href={`/admin/subscriptions/${subscriptionId}/lifecycle`}
                      className="font-semibold underline"
                    >
                      Contract Lifecycle page
                    </a>{" "}
                    before refunding the remaining deposit.
                  </p>
                </div>
              ) : null}
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <label className="grid gap-1 text-xs">
                  <span>Damage deduction (optional)</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    className={inputClass}
                    value={form.deduction_amount}
                    onChange={(e) => setForm((c) => ({ ...c, deduction_amount: e.target.value }))}
                  />
                </label>
                <label className="grid gap-1 text-xs">
                  <span>Deduction reason</span>
                  <input
                    className={inputClass}
                    value={form.deduction_reason}
                    onChange={(e) => setForm((c) => ({ ...c, deduction_reason: e.target.value }))}
                  />
                </label>
              </div>
              <p className="mt-2 font-semibold">Refund to pay the customer: {rupee(refundNow)}</p>
              {refundNow > 0 ? (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <label className="grid gap-1 text-xs">
                    <span>Paid from account</span>
                    <select
                      className={inputClass}
                      value={form.finance_account_id}
                      onChange={(e) => setForm((c) => ({ ...c, finance_account_id: e.target.value }))}
                    >
                      <option value="">Select account</option>
                      {accounts.map((account) => (
                        <option key={String(account.id)} value={String(account.id)}>
                          {String(account.name ?? account.code ?? account.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs">
                    <span>Method</span>
                    <select
                      className={inputClass}
                      value={form.payment_method}
                      onChange={(e) => setForm((c) => ({ ...c, payment_method: e.target.value }))}
                    >
                      <option value="CASH">Cash</option>
                      <option value="UPI">UPI</option>
                      <option value="BANK_TRANSFER">Bank transfer</option>
                      <option value="CHEQUE">Cheque</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs">
                    <span>Refund date</span>
                    <input
                      type="date"
                      className={inputClass}
                      value={form.payment_date}
                      onChange={(e) => setForm((c) => ({ ...c, payment_date: e.target.value }))}
                    />
                  </label>
                  <label className="grid gap-1 text-xs">
                    <span>{referenceFieldLabel(form.payment_method, selectedAccountKind)}</span>
                    <input
                      className={inputClass}
                      placeholder={referenceFieldPlaceholder(form.payment_method, selectedAccountKind)}
                      value={form.reference_no}
                      onChange={(e) => setForm((c) => ({ ...c, reference_no: e.target.value }))}
                      required={isOnlinePaymentMethod(form.payment_method, selectedAccountKind)}
                    />
                  </label>
                </div>
              ) : null}
            </div>
          </>
        ) : null}

        {error ? (
          <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        ) : null}
        {message ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {message}
          </div>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          {preview?.applicable ? (
            <button
              type="button"
              onClick={handleOpenClosingShare}
              className="inline-flex h-9 items-center justify-center rounded-md border border-blue-300 bg-blue-50 px-4 text-sm font-medium text-blue-800 shadow-sm hover:bg-blue-100"
            >
              Send Closing PDF (WhatsApp + Gmail)
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            disabled={saving}
            className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium shadow-sm hover:bg-muted"
          >
            {done ? "Close" : "Back"}
          </button>
          {!done && allowed.length > 0 ? (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={saving || loading}
              className="inline-flex h-9 items-center justify-center rounded-md bg-sky-700 px-4 text-sm font-medium text-white shadow-sm hover:bg-sky-800 disabled:opacity-50"
            >
              {saving
                ? "Settling…"
                : `${refundNow > 0 ? `Refund ${rupee(refundNow)} & ` : ""}${form.action === "CANCEL" ? "Cancel" : "Close"} contract`}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
