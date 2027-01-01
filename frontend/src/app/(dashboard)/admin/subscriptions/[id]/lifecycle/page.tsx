"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import ERPErrorState from "@/components/erp/ERPErrorState";
import ERPLoadingState from "@/components/erp/ERPLoadingState";
import ActionButton from "@/components/ui/ActionButton";
import DownloadPdfButton from "@/components/documents/DownloadPdfButton";
import ERPPageShell from "@/components/erp/ERPPageShell";
import ERPStatusBadge from "@/components/erp/ERPStatusBadge";
import ReturnedAssetReleaseButton from "@/components/customer-intelligence/ReturnedAssetReleaseButton";
import { openDynamicUpiQrModal } from "@/components/payments/dynamic-upi-qr-events";
import { openWhatsAppDirectModal } from "@/components/whatsapp/whatsapp-direct-events";
import { DetailPanel, FormSection } from "@/components/ui/operations";
import { SettleRentLeaseContractModal } from "../SettleRentLeaseContractModal";
import { getSubscription, type SubscriptionRecord } from "@/services/subscriptions";
import {
  approveContract,
  activateContract,
  cancelContract,
  closeContract,
  listContractAmendments,
  getContractPossession,
  createContractPossession,
  recordContractHandover,
  initiateContractReturn,
  amendContractReturnDate,
  getReturnInspection,
  createReturnInspection,
  recordReturnInspection,
  approveReturnInspection,
  getContractDates,
  amendContractDates,
  getContractOverstayPreview,
  chargeContractOverstay,
  getContractSettlementPreview,
  type ContractAmendment,
  type ProductPossession,
  type ReturnInspection,
  type InspectionCondition,
  type InspectionOutcome,
  type ItemInspectionEntry,
  type ContractDatesSnapshot,
  type ContractOverstayPreview,
  type ContractSettlementPreview,
} from "@/services/contracts";

function money(value: string | number | null | undefined): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value ?? 0));
}

function formatDate(value?: string | null): string {
  if (!value) return "—";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    if (err.message.includes("Only whitelisted non-financial customer contact/address corrections")) {
      return "This amendment cannot be implemented from lifecycle. Open amendment detail for review or preview.";
    }
    return err.message;
  }
  return "Action failed.";
}

function addDaysIso(baseIso: string | null | undefined, days: number): string {
  const base = baseIso && !Number.isNaN(Date.parse(baseIso)) ? new Date(baseIso) : new Date();
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  const y = next.getFullYear();
  const m = String(next.getMonth() + 1).padStart(2, "0");
  const d = String(next.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Days from today until `iso` (negative = already past). */
function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return null;
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((startOfDay(target) - startOfDay(new Date())) / 86_400_000);
}

function ReturnDueHint({
  expected,
  actualReturn,
}: {
  expected: string | null | undefined;
  actualReturn: string | null | undefined;
}) {
  if (!expected || actualReturn) return null;
  const days = daysUntil(expected);
  if (days === null) return null;
  if (days < 0) {
    return (
      <span className="ml-2 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive">
        {Math.abs(days)} day{Math.abs(days) === 1 ? "" : "s"} overdue
      </span>
    );
  }
  if (days <= 30) {
    return (
      <span className="ml-2 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
        due in {days} day{days === 1 ? "" : "s"}
      </span>
    );
  }
  return (
    <span className="ml-2 text-[11px] text-muted-foreground">
      in {days} days
    </span>
  );
}

function FieldRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-2 py-1.5">
      <div className="w-40 shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="text-sm text-foreground">{value ?? "—"}</div>
    </div>
  );
}

function hasFinancialProductChangeSemantics(amendment: ContractAmendment): boolean {
  if (amendment.amendment_type === "PRODUCT_UPGRADE") return true;
  if (amendment.amendment_type !== "PRODUCT_CHANGE") return false;
  const previousTotal = amendment.previous_values?.total_amount;
  const nextTotal = amendment.new_values?.total_amount;
  if (previousTotal != null && nextTotal != null && String(previousTotal) !== String(nextTotal)) return true;
  const financialKeys = [
    "new_total_amount",
    "total_amount",
    "monthly_amount",
    "emi_amount",
    "tenure_months",
    "price_difference",
    "extra_amount",
    "refund_amount",
    "adjustment_amount",
  ];
  return financialKeys.some((key) => Object.prototype.hasOwnProperty.call(amendment.new_values || {}, key));
}

function ConfirmInput({
  label,
  value,
  onChange,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <div>
      <label htmlFor="f-label-required" className="text-xs font-medium text-muted-foreground">
        {label}
        {required && <span className="ml-0.5 text-red-500">*</span>}
      </label>
      <textarea id="f-label-required"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={2}
        className="mt-1 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none transition focus:border-ring"
      />
    </div>
  );
}

export default function ContractLifecyclePage() {
  const params = useParams<{ id: string }>();
  const subscriptionId = Number(params?.id);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionRecord | null>(null);
  const [amendments, setAmendments] = useState<ContractAmendment[]>([]);
  const [possession, setPossession] = useState<ProductPossession | null>(null);
  const [inspection, setInspection] = useState<ReturnInspection | null>(null);
  const [contractDates, setContractDates] = useState<ContractDatesSnapshot | null>(null);
  const [overstay, setOverstay] = useState<ContractOverstayPreview | null>(null);
  const [settlementPreview, setSettlementPreview] = useState<ContractSettlementPreview | null>(null);
  const [settleModalOpen, setSettleModalOpen] = useState(false);

  // unified contract dates amendment form
  const [showDatesAmendForm, setShowDatesAmendForm] = useState(false);
  const [dRentStart, setDRentStart] = useState("");
  const [dCollectionStart, setDCollectionStart] = useState("");
  const [dDepositDate, setDDepositDate] = useState("");
  const [dHandoverDate, setDHandoverDate] = useState("");
  const [dExpectedReturn, setDExpectedReturn] = useState("");
  const [dActualReturn, setDActualReturn] = useState("");
  const [dOverstayBasis, setDOverstayBasis] = useState("30");
  const [dItemRates, setDItemRates] = useState<Record<number, string>>({});
  const [dReason, setDReason] = useState("");
  const [dNotes, setDNotes] = useState("");

  // overstay charge calculator / execution form
  const [ovAsOfDate, setOvAsOfDate] = useState("");
  const [ovDaysBasis, setOvDaysBasis] = useState("30");
  const [ovItemOverrides, setOvItemOverrides] = useState<Record<number, string>>({});
  const [ovChargeAmount, setOvChargeAmount] = useState("");
  const [ovReason, setOvReason] = useState("");
  const [ovBusy, setOvBusy] = useState(false);

  // action states
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // cancel form
  const [cancelReason, setCancelReason] = useState("");
  const [showCancelForm, setShowCancelForm] = useState(false);

  // possession form
  const [showPossessionForm, setShowPossessionForm] = useState(false);
  const [possessionSerial, setPossessionSerial] = useState("");
  const [possessionReturnDate, setPossessionReturnDate] = useState("");
  const [possessionNotes, setPossessionNotes] = useState("");

  // handover form
  const [showHandoverForm, setShowHandoverForm] = useState(false);
  const [handoverNotes, setHandoverNotes] = useState("");
  const [handoverDate, setHandoverDate] = useState("");

  // return form
  const [showReturnForm, setShowReturnForm] = useState(false);
  const [returnNotes, setReturnNotes] = useState("");
  const [returnDate, setReturnDate] = useState("");

  // amend / delay return date form
  const [showAmendReturnDateForm, setShowAmendReturnDateForm] = useState(false);
  const [amendExpectedDate, setAmendExpectedDate] = useState("");
  const [amendActualDate, setAmendActualDate] = useState("");
  const [amendDateReason, setAmendDateReason] = useState("");
  const [amendDateNotes, setAmendDateNotes] = useState("");

  // inspection record form
  const [showInspectionForm, setShowInspectionForm] = useState(false);
  const [inspCondition, setInspCondition] = useState<InspectionCondition>("NOT_ASSESSED");
  const [inspOutcome, setInspOutcome] = useState<InspectionOutcome>("SELLABLE");
  const [inspDamageNotes, setInspDamageNotes] = useState("");
  const [inspDamageDeduction, setInspDamageDeduction] = useState("0.00");
  const [inspUnpaidRentDeduction, setInspUnpaidRentDeduction] = useState("0.00");
  const [inspLateFeeDeduction, setInspLateFeeDeduction] = useState("0.00");
  const [inspTransportDeduction, setInspTransportDeduction] = useState("0.00");
  const [inspDepositRefund, setInspDepositRefund] = useState("0.00");
  const [inspStockNotes, setInspStockNotes] = useState("");
  const [inspTargetLocationId, setInspTargetLocationId] = useState("");
  const [inspRepairVendorId, setInspRepairVendorId] = useState("");
  const [inspItemRows, setInspItemRows] = useState<ItemInspectionEntry[]>([]);
  const [customAssetTag, setCustomAssetTag] = useState("");

  const isRentOrLease =
    subscription?.plan_type === "RENT" || subscription?.plan_type === "LEASE";

  const loadAll = useCallback(async () => {
    if (!subscriptionId) return;
    setLoading(true);
    try {
      const [sub, amends, poss, insp] = await Promise.all([
        getSubscription(String(subscriptionId)),
        listContractAmendments(subscriptionId),
        (async () => {
          try {
            return await getContractPossession(subscriptionId);
          } catch {
            return null;
          }
        })(),
        (async () => {
          try {
            return await getReturnInspection(subscriptionId);
          } catch {
            return null;
          }
        })(),
      ]);
      setSubscription(sub);
      setAmendments(amends);
      setPossession(poss);
      if (sub.plan_type === "RENT" || sub.plan_type === "LEASE") {
        const [datesData, overstayData, settleData] = await Promise.all([
          getContractDates(subscriptionId).catch(() => null),
          getContractOverstayPreview(subscriptionId).catch(() => null),
          getContractSettlementPreview(subscriptionId).catch(() => null),
        ]);
        setContractDates(datesData);
        setSettlementPreview(settleData);
        if (datesData) {
          setDRentStart(datesData.rent_start_date || "");
          setDCollectionStart(datesData.collection_start_date || "");
          setDDepositDate(datesData.security_deposit_date || "");
          setDHandoverDate(datesData.handover_date || "");
          setDExpectedReturn(datesData.expected_return_date || "");
          setDActualReturn(datesData.actual_return_date || "");
          setDOverstayBasis(String(datesData.overstay_days_basis || 30));
          const rateMap: Record<number, string> = {};
          for (const it of datesData.items || []) {
            rateMap[it.id] = it.overstay_daily_yield_percent || "";
          }
          setDItemRates(rateMap);
        }
        setOverstay(overstayData);
        if (overstayData) {
          setOvAsOfDate(overstayData.effective_return_date || "");
          setOvDaysBasis(String(overstayData.days_basis || 30));
        }
      } else {
        setContractDates(null);
        setOverstay(null);
        setSettlementPreview(null);
      }
      if (poss) {
        setAmendExpectedDate(poss.expected_return_date || "");
        setAmendActualDate(poss.actual_return_date || "");
      }
      setInspection(insp);
      if (insp) {
        setInspCondition(insp.condition_recorded || "NOT_ASSESSED");
        setInspOutcome(insp.outcome || "SELLABLE");
        setInspDamageNotes(insp.damage_notes || "");
        setInspDamageDeduction(insp.damage_deduction_amount || "0.00");
        const savedUnpaid = Number(insp.unpaid_rent_deduction_amount ?? 0);
        const balUnpaid = Number(insp.settlement_checklist?.unpaid_rent_balance ?? 0);
        setInspUnpaidRentDeduction(
          savedUnpaid > 0
            ? (insp.unpaid_rent_deduction_amount ?? "0.00")
            : insp.status === "PENDING" && balUnpaid > 0
              ? balUnpaid.toFixed(2)
              : (insp.unpaid_rent_deduction_amount ?? "0.00")
        );
        setInspLateFeeDeduction(insp.late_fee_deduction_amount || "0.00");
        setInspTransportDeduction(insp.transport_deduction_amount || "0.00");
        setInspDepositRefund(insp.deposit_refund_amount || "0.00");
        setInspStockNotes(insp.stock_routing_notes || "");
        setInspTargetLocationId(insp.target_stock_location ? String(insp.target_stock_location) : "");
        setInspRepairVendorId(insp.repair_vendor ? String(insp.repair_vendor) : "");
        if (Array.isArray(insp.item_inspections) && insp.item_inspections.length > 0) {
          setInspItemRows(
            insp.item_inspections.map((row) => ({
              contract_item_id: row.contract_item_id,
              product_id: row.product_id,
              product_name: row.product_name,
              condition: row.condition || "GOOD",
              outcome: row.outcome || "SELLABLE",
              damage_amount: row.damage_amount || "0.00",
              notes: row.notes || "",
            }))
          );
        } else if (Array.isArray(insp.contract_items) && insp.contract_items.length > 0) {
          setInspItemRows(
            insp.contract_items.map((item) => ({
              contract_item_id: item.id,
              product_id: item.product_id,
              product_name: item.product_name,
              condition: "GOOD",
              outcome: "SELLABLE",
              damage_amount: "0.00",
              notes: "",
            }))
          );
        } else {
          setInspItemRows([]);
        }
      }
      setError(null);
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [subscriptionId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function runAction(fn: () => Promise<void>, successMsg: string) {
    setActionBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await fn();
      setActionSuccess(successMsg);
      await loadAll();
    } catch (err) {
      setActionError(toErrorMessage(err));
    } finally {
      setActionBusy(false);
    }
  }

  // lifecycle actions
  function handleApprove() {
    void runAction(async () => {
      await approveContract(subscriptionId);
    }, "Contract approved and number assigned.");
  }

  function handleActivate() {
    void runAction(async () => {
      await activateContract(subscriptionId);
    }, "Contract activated and financial terms locked.");
  }

  function handleCancel() {
    if (!cancelReason.trim()) {
      setActionError("Cancellation reason is required.");
      return;
    }
    void runAction(async () => {
      await cancelContract(subscriptionId, cancelReason.trim());
      setCancelReason("");
      setShowCancelForm(false);
    }, "Contract cancelled. Historical payment records preserved.");
  }

  function handleClose() {
    void runAction(async () => {
      await closeContract(subscriptionId);
    }, "Contract closed.");
  }

  // possession actions
  function handleCreatePossession() {
    void runAction(async () => {
      const poss = await createContractPossession(subscriptionId, {
        expected_return_date: possessionReturnDate.trim() || undefined,
        serial_number: possessionSerial.trim() || undefined,
        handover_condition_notes: possessionNotes.trim() || undefined,
      });
      setPossession(poss);
      setShowPossessionForm(false);
      setPossessionSerial("");
      setPossessionReturnDate("");
      setPossessionNotes("");
    }, "Possession record created.");
  }

  function handleHandover() {
    void runAction(async () => {
      const poss = await recordContractHandover(subscriptionId, {
        handover_date: handoverDate.trim() || undefined,
        handover_condition_notes: handoverNotes.trim() || undefined,
      });
      setPossession(poss);
      setShowHandoverForm(false);
      setHandoverNotes("");
      setHandoverDate("");
    }, "Product handover recorded. Contract moved to HANDED_OVER.");
  }

  function handleInitiateReturn() {
    void runAction(async () => {
      const poss = await initiateContractReturn(subscriptionId, {
        actual_return_date: returnDate.trim() || undefined,
        return_condition_notes: returnNotes.trim() || undefined,
      });
      setPossession(poss);
      setShowReturnForm(false);
      setReturnNotes("");
      setReturnDate("");
    }, "Return initiated. Contract is RETURN_PENDING and the pickup is queued on the delivery desk.");
  }

  function handleAmendReturnDate() {
    if (!possession) return;
    if (!amendDateReason.trim()) {
      setActionError("Reason is required to amend or delay the return date.");
      return;
    }
    const canAmendActual =
      ["UNDER_INSPECTION", "RETURNED", "MAINTENANCE"].includes(possession.status) &&
      inspection?.status !== "APPROVED";

    const nextExpected = amendExpectedDate.trim();
    const nextActual = amendActualDate.trim();
    const payload: {
      expected_return_date?: string;
      actual_return_date?: string;
      reason: string;
      return_condition_notes?: string;
    } = {
      reason: amendDateReason.trim(),
      return_condition_notes: amendDateNotes.trim() || undefined,
    };

    if (nextExpected && nextExpected !== (possession.expected_return_date || "")) {
      payload.expected_return_date = nextExpected;
    }
    if (canAmendActual && nextActual && nextActual !== (possession.actual_return_date || "")) {
      payload.actual_return_date = nextActual;
    }

    if (!payload.expected_return_date && !payload.actual_return_date) {
      setActionError("Change at least one return date before saving.");
      return;
    }

    void runAction(async () => {
      const updated = await amendContractReturnDate(subscriptionId, payload);
      setPossession(updated);
      setShowAmendReturnDateForm(false);
      setAmendDateReason("");
      setAmendDateNotes("");
    }, "Return date updated and recorded in audit history.");
  }

  // inspection actions
  function handleCreateInspection() {
    void runAction(async () => {
      const insp = await createReturnInspection(subscriptionId);
      setInspection(insp);
    }, "Return inspection record created.");
  }

  // live deposit settlement calculator
  const heldDepositNum = Number(inspection?.settlement_checklist?.deposit_refundable_remaining ?? 0);
  const unpaidRentBalNum = Number(inspection?.settlement_checklist?.unpaid_rent_balance ?? 0);
  const damageDedNum = Math.max(0, Number(inspDamageDeduction) || 0);
  const unpaidRentDedNum = Math.max(0, Number(inspUnpaidRentDeduction) || 0);
  const lateFeeDedNum = Math.max(0, Number(inspLateFeeDeduction) || 0);
  const transportDedNum = Math.max(0, Number(inspTransportDeduction) || 0);
  const totalDeductionNum = damageDedNum + unpaidRentDedNum + lateFeeDedNum + transportDedNum;
  const autoNetRefundNum = Math.max(0, heldDepositNum - totalDeductionNum);
  const customerShortfallNum = Math.max(0, totalDeductionNum - heldDepositNum);

  function handleRecordInspection() {
    void runAction(async () => {
      const insp = await recordReturnInspection(subscriptionId, {
        condition_recorded: inspCondition,
        outcome: inspOutcome,
        damage_notes: inspDamageNotes.trim() || undefined,
        damage_deduction_amount: damageDedNum.toFixed(2),
        unpaid_rent_deduction_amount: unpaidRentDedNum.toFixed(2),
        late_fee_deduction_amount: lateFeeDedNum.toFixed(2),
        transport_deduction_amount: transportDedNum.toFixed(2),
        deposit_refund_amount: inspDepositRefund.trim() ? inspDepositRefund.trim() : autoNetRefundNum.toFixed(2),
        stock_routing_notes: inspStockNotes.trim() || undefined,
        target_stock_location: inspTargetLocationId ? Number(inspTargetLocationId) : null,
        repair_vendor:
          inspOutcome === "MAINTENANCE_REQUIRED" || inspOutcome === "DAMAGED"
            ? (inspRepairVendorId ? Number(inspRepairVendorId) : null)
            : null,
        item_inspections: inspItemRows.length > 0 ? inspItemRows : undefined,
      });
      setInspection(insp);
      setShowInspectionForm(false);
    }, "Inspection recorded with itemized settlement breakdown.");
  }

  function handleApproveInspection() {
    void runAction(async () => {
      const insp = await approveReturnInspection(subscriptionId, {
        asset_code: customAssetTag.trim() || undefined,
      });
      setInspection(insp);
    }, "Inspection approved. Unit back in stock and serialized asset tag routed; contract RETURNED; deposit refund approved.");
  }

  function handleSaveContractDates() {
    if (!dReason.trim()) {
      setActionError("A reason is required to amend contract dates.");
      return;
    }
    const itemRatePayload = (contractDates?.items ?? []).map((it) => ({
      contract_item_id: it.id,
      overstay_daily_yield_percent: dItemRates[it.id]?.trim() ? dItemRates[it.id].trim() : null,
    }));
    void runAction(async () => {
      const updated = await amendContractDates(subscriptionId, {
        rent_start_date: dRentStart || null,
        collection_start_date: dCollectionStart || null,
        security_deposit_date: dDepositDate || null,
        handover_date: dHandoverDate || null,
        expected_return_date: dExpectedReturn || null,
        actual_return_date: contractDates?.can_amend_actual_return_date ? (dActualReturn || null) : undefined,
        overstay_days_basis: Math.min(31, Math.max(1, Number(dOverstayBasis) || 30)),
        item_overstay_rates: itemRatePayload,
        reason: dReason.trim(),
        notes: dNotes.trim() || undefined,
      });
      setContractDates(updated);
      setShowDatesAmendForm(false);
      setDReason("");
      setDNotes("");
    }, "Contract dates updated and recorded in audit history.");
  }

  async function handleRecalculateOverstay() {
    setOvBusy(true);
    setActionError(null);
    try {
      const preview = await getContractOverstayPreview(subscriptionId, {
        as_of_date: ovAsOfDate || undefined,
        days_basis: Math.min(31, Math.max(1, Number(ovDaysBasis) || 30)),
      });
      setOverstay(preview);
    } catch (err) {
      setActionError(toErrorMessage(err));
    } finally {
      setOvBusy(false);
    }
  }

  function handleChargeOverstay() {
    const overrides = Object.entries(ovItemOverrides)
      .filter(([, pct]) => pct.trim() !== "")
      .map(([id, pct]) => ({
        contract_item_id: Number(id),
        overstay_daily_yield_percent: pct.trim(),
      }));
    const idempKey = `OVS-${subscriptionId}-${ovAsOfDate || overstay?.effective_return_date || "today"}-${ovDaysBasis || "30"}-${ovChargeAmount.trim() || "auto"}`;
    void runAction(async () => {
      const res = await chargeContractOverstay(subscriptionId, {
        as_of_date: ovAsOfDate || undefined,
        days_basis: Math.min(31, Math.max(1, Number(ovDaysBasis) || 30)),
        item_rate_overrides: overrides.length > 0 ? overrides : undefined,
        charge_amount: ovChargeAmount.trim() || undefined,
        reason: ovReason.trim() || undefined,
        idempotency_key: idempKey,
      });
      setOverstay(res.preview);
      setOvChargeAmount("");
      setOvReason("");
    }, "Overstay daily yield charge deducted from security deposit.");
  }

  if (loading) return <ERPLoadingState label="Loading contract lifecycle..." />;
  if (error)
    return (
      <ERPErrorState
        title="Unable to load contract"
        description={error}
        onRetry={() => void loadAll()}
      />
    );

  const sub = subscription;
  const contractNo = (sub as Record<string, unknown>)?.subscription_number as string | undefined;
  const termsLocked = Boolean((sub as Record<string, unknown>)?.terms_locked_at);
  const status = sub?.status ?? "—";

  const canApprove = ["DRAFT", "REQUESTED", "PENDING_APPROVAL"].includes(status);
  const canActivate = status === "APPROVED";
  const canCancel = !["CANCELLED", "CLOSED", "COMPLETED"].includes(status);
  const canClose = ["COMPLETED", "RETURNED"].includes(status);
  const contractPdfPath =
    sub?.plan_type === "RENT"
      ? `/admin/rent-contracts/${subscriptionId}/pdf/`
      : sub?.plan_type === "LEASE"
        ? `/admin/lease-contracts/${subscriptionId}/pdf/`
        : null;

  function openClosingContractShare() {
    if (!sub || !contractPdfPath) return;
    const planLabel = String(sub.plan_type || "RENT").toUpperCase();
    const dep = settlementPreview?.deposit_settlement;
    const deds = dep?.deductions ?? [];
    const unpaidAmt = Number(settlementPreview?.unpaid_rent_amount ?? 0);
    const shortfallAmt = Number(settlementPreview?.customer_shortfall ?? 0);
    const isClosing = status === "CLOSED" || status === "RETURNED" || status === "COMPLETED";
    const contractRef = contractNo || `SUB-${subscriptionId}`;
    const itemSummary = inspItemRows
      .map((row) => row.product_name)
      .filter(Boolean)
      .join(", ");

    if (isClosing) {
      const dueBalance = shortfallAmt > 0 ? shortfallAmt : unpaidAmt > 0 ? unpaidAmt : 0;
      const reasonSummary = deds
        .map(
          (d) =>
            `${(d.type || "DEDUCTION").replaceAll("_", " ")} ₹${d.amount}${d.date ? ` (${d.date})` : ""}: ${d.reason || "—"}`
        )
        .join("; ");
      const netRefund = dep?.refund_balance ?? settlementPreview?.deposit_refundable ?? "0.00";
      const depositHeld = dep?.received ?? settlementPreview?.deposit_refundable ?? "0.00";
      const modeLabel =
        Number(netRefund) > 0
          ? "UPI / Bank Transfer"
          : dueBalance > 0
            ? "UPI / QR / Bank / Cash"
            : "Settled";

      openWhatsAppDirectModal({
        partyType: "CUSTOMER",
        isRegistered: Boolean(settlementPreview?.customer_id ?? sub.customer),
        customerId: settlementPreview?.customer_id ?? sub.customer ?? null,
        subscriptionId,
        phone: settlementPreview?.customer_phone || sub.customer_phone || "",
        email: settlementPreview?.customer_email || "",
        name: settlementPreview?.customer_name || sub.customer_name || "Customer",
        eventType: "DEPOSIT_SETTLEMENT",
        ref: contractRef,
        product: itemSummary || undefined,
        amount: String(depositHeld),
        deductionAmount: String(dep?.deducted ?? "0.00"),
        netAmount: String(netRefund),
        balance: dueBalance.toFixed(2),
        reason: reasonSummary,
        paymentMode: modeLabel,
        receipt: contractRef,
        tenure: sub.tenure_months ?? undefined,
        planLabel,
        status,
        pdfApiPath: contractPdfPath,
        pdfFilename: `contract-${String(contractRef).replace(/\//g, "-")}.pdf`,
        sourceModel: "Subscription",
        sourceId: String(subscriptionId),
      });
      return;
    }

    const lines = [
      `${planLabel} Contract Statement — ${contractRef}`,
      `Status: ${status}`,
    ];
    if (dep) {
      lines.push(
        `Security Deposit Received: ₹${dep.received} | Deducted: ₹${dep.deducted} | Refund Due: ₹${dep.refund_due} | Paid: ₹${dep.refund_paid} | Remaining Balance: ₹${dep.refund_balance} (${dep.status})`
      );
      if (deds.length > 0) {
        lines.push("Deductions:");
        for (const d of deds) {
          lines.push(`- ${(d.type || "DEDUCTION").replaceAll("_", " ")} ₹${d.amount} (${d.date || "—"}): ${d.reason || "—"}`);
        }
      }
    }
    if (unpaidAmt > 0) lines.push(`Unpaid Rent Due: ₹${unpaidAmt.toFixed(2)}`);
    if (shortfallAmt > 0) lines.push(`Customer Shortfall Due: ₹${shortfallAmt.toFixed(2)}`);

    openWhatsAppDirectModal({
      partyType: "CUSTOMER",
      isRegistered: Boolean(settlementPreview?.customer_id ?? sub.customer),
      customerId: settlementPreview?.customer_id ?? sub.customer ?? null,
      subscriptionId,
      phone: settlementPreview?.customer_phone || sub.customer_phone || "",
      email: settlementPreview?.customer_email || "",
      name: settlementPreview?.customer_name || sub.customer_name || "Customer",
      eventType: status === "ACTIVE" ? "CONTRACT_ACTIVATED" : "CONTRACT_CREATED",
      ref: contractRef,
      amount: sub.monthly_amount ?? undefined,
      tenure: sub.tenure_months ?? undefined,
      planLabel,
      status,
      pdfApiPath: contractPdfPath,
      pdfFilename: `contract-${String(contractRef).replace(/\//g, "-")}.pdf`,
      text: lines.join("\n"),
      sourceModel: "Subscription",
      sourceId: String(subscriptionId),
    });
  }

  function openClosingBalanceQr() {
    if (!sub || !isRentOrLease) return;
    const planToken = sub.plan_type === "LEASE" ? "LEASE" : "RENT";
    const amt =
      Number(settlementPreview?.unpaid_rent_amount ?? 0) > 0
        ? Number(settlementPreview?.unpaid_rent_amount ?? 0)
        : Number(settlementPreview?.customer_shortfall ?? 0);
    openDynamicUpiQrModal({
      title: `Collect ${planToken} Balance / Shortfall`,
      subtitle: `Contract ${contractNo || `SUB-${subscriptionId}`} · Pay via UPI / QR and record reference`,
      referenceNo: contractNo || `SUB-${subscriptionId}`,
      customerName: settlementPreview?.customer_name || sub.customer_name || "Customer",
      customerPhone: settlementPreview?.customer_phone || sub.customer_phone || "",
      customerId: settlementPreview?.customer_id ?? sub.customer ?? null,
      defaultAmount: amt > 0 ? amt.toFixed(2) : undefined,
      sourceType: planToken,
      sourceId: subscriptionId,
    });
  }

  return (
    <ERPPageShell
      eyebrow="Sales"
      title={`Contract Lifecycle — #${subscriptionId}`}
      subtitle="Manage contract approval, activation, amendments, possession, and return inspection."
      breadcrumbs={[
        { label: "Admin", href: "/admin" },
        { label: "Subscriptions", href: "/admin/subscriptions" },
        { label: `#${subscriptionId}`, href: `/admin/subscriptions/${subscriptionId}` },
        { label: "Lifecycle" },
      ]}
      actions={[
        { href: `/admin/subscriptions/${subscriptionId}`, label: "Subscription Detail", variant: "secondary" },
        { href: "/admin/subscriptions", label: "All Subscriptions", variant: "ghost" },
      ]}
      stats={[
        { label: "Plan Type", value: sub?.plan_type ?? "—" },
        { label: "Status", value: status },
        { label: "Contract No.", value: contractNo ?? "—", tone: contractNo ? "success" : "default" },
        { label: "Terms Locked", value: termsLocked ? "Yes" : "No", tone: termsLocked ? "success" : "warning" },
      ]}
      statusBadge={{ label: "Contract Lifecycle", tone: "info" }}
    >
      <div className="space-y-6">
        {(contractPdfPath || inspection?.id) && (
          <div className="flex flex-wrap gap-2">
            {contractPdfPath ? (
              <DownloadPdfButton
                path={contractPdfPath}
                filename={`contract-${subscriptionId}.pdf`}
                label="Download Contract PDF"
              />
            ) : null}
            {contractPdfPath ? (
              <ActionButton variant="outline" onClick={openClosingContractShare}>
                Send Contract PDF (WhatsApp + Gmail)
              </ActionButton>
            ) : null}
            {isRentOrLease &&
            (Number(settlementPreview?.unpaid_rent_amount ?? 0) > 0 ||
              Number(settlementPreview?.customer_shortfall ?? 0) > 0) ? (
              <ActionButton variant="outline" onClick={openClosingBalanceQr}>
                Send Payment QR (UPI)
              </ActionButton>
            ) : null}
            {inspection?.id ? (
              <DownloadPdfButton
                path={`/admin/returns/${inspection.id}/inspection-pdf/`}
                filename={`inspection-${inspection.id}.pdf`}
                label="Download Inspection PDF"
              />
            ) : null}
          </div>
        )}

        {/* Feedback banners */}
        {actionSuccess && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
            {actionSuccess}
          </div>
        )}
        {actionError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {actionError}
          </div>
        )}

        {/* Contract summary */}
        <DetailPanel
          title="Contract Overview"
          description="Core contract identity and current lifecycle state."
        >
          <div className="grid gap-0 divide-y divide-border rounded-xl border border-border bg-background">
            <FieldRow label="ID" value={`#${subscriptionId}`} />
            <FieldRow label="Contract No." value={contractNo ?? <span className="text-muted-foreground">Not assigned yet</span>} />
            <FieldRow label="Plan Type" value={sub?.plan_type} />
            <FieldRow label="Status" value={<ERPStatusBadge status={status} />} />
            <FieldRow
              label="Terms Locked"
              value={
                termsLocked ? (
                  <span className="inline-flex items-center gap-2">
                    <span>Yes — financial terms are immutable</span>
                    <Link
                      href={`/admin/contract-amendments/new?subscription=${subscriptionId}`}
                      className="text-xs font-medium text-primary underline hover:opacity-80"
                    >
                      Request Amendment →
                    </Link>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <span>No — terms can still be edited before activation</span>
                    <Link
                      href={`/admin/subscriptions/${subscriptionId}/edit`}
                      className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/20"
                    >
                      ✏️ Edit Full Contract
                    </Link>
                  </span>
                )
              }
            />
            <FieldRow label="Total Amount" value={money(sub?.total_amount)} />
            <FieldRow label="Monthly Amount" value={money(sub?.monthly_amount)} />
            <FieldRow label="Tenure" value={sub?.tenure_months ? `${sub.tenure_months} months` : "—"} />
          </div>
        </DetailPanel>

        {/* Lifecycle actions */}
        <FormSection
          title="Lifecycle Actions"
          description="Controlled transitions. Approve → Activate → (operational states) → Close. Cancellation preserves historical payments."
        >
          <div className="flex flex-wrap gap-3">
            {!termsLocked && (
              <ActionButton
                variant="outline"
                href={`/admin/subscriptions/${subscriptionId}/edit`}
              >
                ✏️ Edit Full Contract
              </ActionButton>
            )}

            {canApprove && (
              <ActionButton
                variant="primary"
                loading={actionBusy}
                onClick={handleApprove}
              >
                Approve Contract
              </ActionButton>
            )}

            {canActivate && (
              <ActionButton
                variant="primary"
                loading={actionBusy}
                onClick={handleActivate}
              >
                Activate &amp; Lock Terms
              </ActionButton>
            )}

            {canClose && !isRentOrLease && (
              <ActionButton
                variant="outline"
                loading={actionBusy}
                onClick={handleClose}
              >
                Close Contract
              </ActionButton>
            )}

            {isRentOrLease && (canClose || status === "RETURNED" || status === "COMPLETED") && (
              <ActionButton
                variant="primary"
                onClick={() => setSettleModalOpen(true)}
              >
                Settle, Refund Remaining Deposit &amp; Close
              </ActionButton>
            )}

            {canCancel && !showCancelForm && (
              <ActionButton
                variant="outline"
                onClick={() => setShowCancelForm(true)}
              >
                Cancel Contract
              </ActionButton>
            )}
          </div>

          {showCancelForm && (
            <div className="mt-4 space-y-3 rounded-xl border border-red-200 bg-red-50 p-4">
              <div className="text-sm font-medium text-red-900">
                Confirm cancellation — paid amounts are never deleted
              </div>
              <ConfirmInput
                label="Cancellation reason"
                value={cancelReason}
                onChange={setCancelReason}
                placeholder="Explain why this contract is being cancelled..."
                required
              />
              <div className="flex gap-2">
                <ActionButton variant="primary" loading={actionBusy} onClick={handleCancel}>
                  Confirm Cancel
                </ActionButton>
                <ActionButton variant="outline" onClick={() => { setShowCancelForm(false); setCancelReason(""); }}>
                  Discard
                </ActionButton>
              </div>
            </div>
          )}
        </FormSection>

        {/* Amendments */}
        <FormSection
          title="Contract Amendments"
          description="Read-only lifecycle register. Review decisions, previews, and guarded implementation are handled from amendment detail."
        >
          <div className="grid gap-3">
            {amendments.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-muted/50 px-4 py-5 text-sm text-muted-foreground">
                No amendments have been requested for this contract.
              </div>
            ) : (
              amendments.map((amend) => (
                <div
                  key={amend.id}
                  className="rounded-xl border border-border bg-background px-4 py-4 shadow-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">
                          {amend.amendment_type.replaceAll("_", " ")}
                        </span>
                        <ERPStatusBadge status={amend.status} />
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {amend.reason}
                      </div>
                      {amend.rejection_reason && (
                        <div className="text-xs text-red-700">
                          Rejection: {amend.rejection_reason}
                        </div>
                      )}
                      <div className="text-xs text-muted-foreground">
                        Requested {formatDate(amend.created_at)}
                        {amend.approved_at && ` · Approved ${formatDate(amend.approved_at)}`}
                        {amend.applied_at && ` · Implemented ${formatDate(amend.applied_at)}`}
                      </div>
                      {hasFinancialProductChangeSemantics(amend) ? (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          Financial product upgrade/downgrade requires recontract preview and future approved execution. It is not applied from this lifecycle panel.
                        </div>
                      ) : amend.amendment_type === "PRODUCT_CHANGE" ? (
                        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                          Same-price product reference correction is reviewed from amendment detail. This lifecycle panel remains read-only.
                        </div>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Link
                        href={`/admin/contract-amendments/${amend.id}`}
                        className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition hover:bg-muted"
                      >
                        {amend.status === "REQUESTED" || amend.status === "UNDER_REVIEW" ? "Review amendment" : "Open amendment"}
                      </Link>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </FormSection>

        {/* Possession — only for RENT/LEASE */}
        {isRentOrLease && contractDates && (
          <FormSection
            title="Contract Dates Setup & Amendment"
            description="Actual rent start, monthly collection start, security deposit, product handover, contract end / expected return, and actual return dates — with per-item daily overstay yield rates and full audit trail."
          >
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Rent Start Date</div>
                  <div className="mt-1 text-sm font-semibold text-foreground">{formatDate(contractDates.rent_start_date)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {contractDates.has_collected_rent ? "Locked (rent already collected)" : "Editable (no rent collected yet)"}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Collection Start Date</div>
                  <div className="mt-1 text-sm font-semibold text-foreground">{formatDate(contractDates.collection_start_date)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">1st monthly collection due date</div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Security Deposit Date</div>
                  <div className="mt-1 text-sm font-semibold text-foreground">{formatDate(contractDates.security_deposit_date)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {contractDates.security_deposit_paid_date
                      ? `Paid on ${formatDate(contractDates.security_deposit_paid_date)}`
                      : contractDates.deposit_collected
                        ? "Deposit collected"
                        : "Scheduled / unpaid"}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Product Handover Date</div>
                  <div className="mt-1 text-sm font-semibold text-foreground">{formatDate(contractDates.handover_date)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Possession: {contractDates.possession_status ?? "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Contract End / Return Due</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-sm font-semibold text-foreground">
                    <span>{formatDate(contractDates.expected_return_date)}</span>
                    <ReturnDueHint
                      expected={contractDates.expected_return_date}
                      actualReturn={contractDates.actual_return_date}
                    />
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Overstay starts the day after this date
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Actual Return Date</div>
                  <div className="mt-1 text-sm font-semibold text-foreground">{formatDate(contractDates.actual_return_date)}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    Daily yield basis: {contractDates.overstay_days_basis} days/month
                  </div>
                </div>
              </div>

              {contractDates.can_amend_dates && (
                <div>
                  <ActionButton
                    variant="outline"
                    onClick={() => setShowDatesAmendForm(!showDatesAmendForm)}
                  >
                    {showDatesAmendForm ? "Close Date Amendment Form" : "Amend Contract Dates & Daily Rates"}
                  </ActionButton>
                </div>
              )}

              {showDatesAmendForm && contractDates.can_amend_dates && (
                <div className="space-y-4 rounded-xl border border-sky-200 bg-sky-50/40 p-4">
                  <div>
                    <h4 className="text-sm font-semibold text-foreground">Amend Contract Actual Dates</h4>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Collected rent and deposit receipts are never overwritten. Shifting collection start only updates uncollected future demands. Every change is audit-logged with your reason.
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <label htmlFor="f-cd-rent-start" className="text-xs font-medium text-muted-foreground">
                        Rent Start Date {contractDates.has_collected_rent ? "(Locked)" : ""}
                      </label>
                      <input
                        id="f-cd-rent-start"
                        type="date"
                        disabled={contractDates.has_collected_rent}
                        value={dRentStart}
                        onChange={(e) => setDRentStart(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm disabled:opacity-60"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-coll-start" className="text-xs font-medium text-muted-foreground">
                        Collection Start Date
                      </label>
                      <input
                        id="f-cd-coll-start"
                        type="date"
                        value={dCollectionStart}
                        onChange={(e) => setDCollectionStart(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-deposit-date" className="text-xs font-medium text-muted-foreground">
                        Security Deposit Date
                      </label>
                      <input
                        id="f-cd-deposit-date"
                        type="date"
                        value={dDepositDate}
                        onChange={(e) => setDDepositDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-handover-date" className="text-xs font-medium text-muted-foreground">
                        Product Handover Date
                      </label>
                      <input
                        id="f-cd-handover-date"
                        type="date"
                        value={dHandoverDate}
                        onChange={(e) => setDHandoverDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-expected-return" className="text-xs font-medium text-muted-foreground">
                        Contract End / Return Due Date
                      </label>
                      <input
                        id="f-cd-expected-return"
                        type="date"
                        value={dExpectedReturn}
                        onChange={(e) => setDExpectedReturn(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-actual-return" className="text-xs font-medium text-muted-foreground">
                        Actual Return Date {!contractDates.can_amend_actual_return_date ? "(Locked)" : ""}
                      </label>
                      <input
                        id="f-cd-actual-return"
                        type="date"
                        disabled={!contractDates.can_amend_actual_return_date}
                        value={dActualReturn}
                        onChange={(e) => setDActualReturn(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm disabled:opacity-60"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-basis" className="text-xs font-medium text-muted-foreground">
                        Overstay Days Basis (per month)
                      </label>
                      <input
                        id="f-cd-basis"
                        type="number"
                        min="1"
                        max="31"
                        value={dOverstayBasis}
                        onChange={(e) => setDOverstayBasis(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                  </div>

                  {contractDates.items && contractDates.items.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-border bg-background p-3">
                      <div className="text-xs font-semibold text-foreground">
                        Per-Item Overstay Daily Yield % Override (Optional)
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Leave blank to automatically derive daily yield as Monthly Yield % ÷ {Math.max(1, Number(dOverstayBasis) || 30)} days.
                      </p>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-border text-muted-foreground">
                              <th className="py-1.5 pr-3">Item</th>
                              <th className="py-1.5 pr-3 text-right">Qty</th>
                              <th className="py-1.5 pr-3 text-right">Base Value</th>
                              <th className="py-1.5 pr-3 text-right">Monthly Yield %</th>
                              <th className="py-1.5 pr-3 text-right">Custom Daily Yield %</th>
                              <th className="py-1.5 text-right">Current ₹/day</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border">
                            {contractDates.items.map((it) => (
                              <tr key={it.id}>
                                <td className="py-1.5 pr-3 font-medium text-foreground">{it.product_name}</td>
                                <td className="py-1.5 pr-3 text-right">{it.quantity}</td>
                                <td className="py-1.5 pr-3 text-right">{money(it.total_base_price)}</td>
                                <td className="py-1.5 pr-3 text-right">{it.monthly_yield_percent}%</td>
                                <td className="py-1.5 pr-3 text-right">
                                  <input
                                    type="number"
                                    min="0.0001"
                                    step="0.0001"
                                    placeholder={it.effective_daily_yield_percent}
                                    value={dItemRates[it.id] ?? ""}
                                    onChange={(e) =>
                                      setDItemRates((prev) => ({ ...prev, [it.id]: e.target.value }))
                                    }
                                    className="h-7 w-24 rounded border border-border bg-background px-2 text-right font-mono text-xs"
                                  />
                                </td>
                                <td className="py-1.5 text-right font-semibold">{money(it.daily_rate_line)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="grid gap-3 md:grid-cols-2">
                    <div>
                      <label htmlFor="f-cd-reason" className="text-xs font-medium text-muted-foreground">
                        Amendment Reason <span className="text-red-500">*</span>
                      </label>
                      <textarea
                        id="f-cd-reason"
                        rows={2}
                        value={dReason}
                        onChange={(e) => setDReason(e.target.value)}
                        placeholder="Why are these contract dates being changed?"
                        className="mt-1 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-cd-notes" className="text-xs font-medium text-muted-foreground">
                        Additional Note (optional)
                      </label>
                      <textarea
                        id="f-cd-notes"
                        rows={2}
                        value={dNotes}
                        onChange={(e) => setDNotes(e.target.value)}
                        placeholder="Optional operational note..."
                        className="mt-1 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <ActionButton variant="primary" loading={actionBusy} onClick={handleSaveContractDates}>
                      Save Date Amendment
                    </ActionButton>
                    <ActionButton variant="outline" onClick={() => setShowDatesAmendForm(false)}>
                      Cancel
                    </ActionButton>
                  </div>
                </div>
              )}

              {Array.isArray(contractDates.date_amendment_history) &&
                contractDates.date_amendment_history.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Contract Date Amendment History
                    </h4>
                    <div className="space-y-2">
                      {contractDates.date_amendment_history.map((entry, idx) => (
                        <div
                          key={`${entry.event}-${entry.at ?? idx}-${idx}`}
                          className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-foreground">
                              {entry.event.replaceAll("_", " ")}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {entry.by ? `${entry.by} · ` : ""}
                              {entry.at ? formatDate(entry.at) : "—"}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                            {Object.entries(entry.changes || {}).map(([field, val]) => {
                              if (field === "item_overstay_rates" && Array.isArray(val)) {
                                return (
                                  <span key={field}>
                                    Item daily rates updated ({val.length})
                                  </span>
                                );
                              }
                              const diff = val as { old?: string | number | null; new?: string | number | null };
                              return (
                                <span key={field}>
                                  {field.replaceAll("_", " ")}:{" "}
                                  <span className="line-through">{String(diff?.old ?? "—")}</span> →{" "}
                                  <span className="font-semibold text-foreground">{String(diff?.new ?? "—")}</span>
                                </span>
                              );
                            })}
                          </div>
                          {entry.reason && <p className="mt-1 text-muted-foreground">Reason: {entry.reason}</p>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          </FormSection>
        )}

        {/* Overstay / Holdover Daily Yield Charge from Security Deposit — RENT/LEASE */}
        {isRentOrLease && overstay && overstay.applicable && (
          <FormSection
            title="Overstay / Holdover Charge (Per-Item Daily Yield from Security Deposit)"
            description="Calculate daily overstay charges past the contract end date per item using each item's daily yield rate, and deduct cleanly from the held security deposit."
          >
            <div className="space-y-4">
              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-muted/30 p-3">
                <div>
                  <label htmlFor="f-ov-asof" className="text-xs font-medium text-muted-foreground">
                    Calculate As-Of / Return Date
                  </label>
                  <input
                    id="f-ov-asof"
                    type="date"
                    value={ovAsOfDate}
                    onChange={(e) => setOvAsOfDate(e.target.value)}
                    className="mt-1 h-9 rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="f-ov-basis" className="text-xs font-medium text-muted-foreground">
                    Days Basis / Month
                  </label>
                  <input
                    id="f-ov-basis"
                    type="number"
                    min="1"
                    max="31"
                    value={ovDaysBasis}
                    onChange={(e) => setOvDaysBasis(e.target.value)}
                    className="mt-1 h-9 w-24 rounded-xl border border-border bg-background px-3 text-sm"
                  />
                </div>
                <ActionButton variant="outline" loading={ovBusy} onClick={() => void handleRecalculateOverstay()}>
                  Recalculate
                </ActionButton>
                <div className="ml-auto text-right text-xs text-muted-foreground">
                  <div>Contract End: <strong className="text-foreground">{formatDate(overstay.contract_end_date)}</strong></div>
                  <div>Source: {overstay.as_of_source?.replaceAll("_", " ") ?? "—"}</div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-medium uppercase text-muted-foreground">Overstay Days</div>
                  <div className={`mt-1 text-base font-bold ${(overstay.overstay_days ?? 0) > 0 ? "text-red-700" : "text-emerald-700"}`}>
                    {overstay.overstay_days ?? 0}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-medium uppercase text-muted-foreground">Gross Charge</div>
                  <div className="mt-1 text-base font-bold text-foreground">{money(overstay.gross_overstay_amount)}</div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-medium uppercase text-muted-foreground">Already Charged</div>
                  <div className="mt-1 text-base font-bold text-muted-foreground">{money(overstay.already_charged_amount)}</div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-medium uppercase text-muted-foreground">Net Chargeable</div>
                  <div className="mt-1 text-base font-bold text-amber-700">{money(overstay.net_chargeable_amount)}</div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-medium uppercase text-muted-foreground">Deposit Available</div>
                  <div className="mt-1 text-base font-bold text-emerald-700">{money(overstay.deposit_refundable_remaining)}</div>
                </div>
                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="text-[11px] font-medium uppercase text-muted-foreground">Shortfall</div>
                  <div className={`mt-1 text-base font-bold ${Number(overstay.customer_shortfall ?? 0) > 0 ? "text-red-700" : "text-foreground"}`}>
                    {money(overstay.customer_shortfall)}
                  </div>
                </div>
              </div>

              {Array.isArray(overstay.items) && overstay.items.length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-border bg-background">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                        <th className="px-3 py-2">Product</th>
                        <th className="px-3 py-2 text-right">Qty (Ret.)</th>
                        <th className="px-3 py-2 text-right">Base Value</th>
                        <th className="px-3 py-2 text-right">Mo. Yield %</th>
                        <th className="px-3 py-2 text-right">Daily Yield %</th>
                        <th className="px-3 py-2 text-right">₹ / Day</th>
                        <th className="px-3 py-2 text-right">Days</th>
                        <th className="px-3 py-2 text-right">Override %/d</th>
                        <th className="px-3 py-2 text-right">Line Charge</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {overstay.items.map((it, idx) => (
                        <tr key={`${it.contract_item_id ?? it.product_id}-${idx}`}>
                          <td className="px-3 py-2">
                            <div className="font-medium text-foreground">{it.product_name}</div>
                            {it.is_accessory && it.charge_mode === "FREE" && (
                              <span className="text-[10px] text-muted-foreground">Included Free</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {it.quantity}
                            {it.returned_quantity > 0 ? ` (${it.returned_quantity} ret.)` : ""}
                          </td>
                          <td className="px-3 py-2 text-right font-mono">{money(it.total_base_price)}</td>
                          <td className="px-3 py-2 text-right font-mono">{it.monthly_yield_percent}%</td>
                          <td className="px-3 py-2 text-right font-mono">{it.daily_yield_percent}%</td>
                          <td className="px-3 py-2 text-right font-mono">{money(it.daily_rate_line)}</td>
                          <td className="px-3 py-2 text-right font-semibold">{it.overstay_days}</td>
                          <td className="px-3 py-2 text-right">
                            {it.contract_item_id != null ? (
                              <input
                                type="number"
                                min="0.0001"
                                step="0.0001"
                                placeholder={it.daily_yield_percent}
                                value={ovItemOverrides[it.contract_item_id] ?? ""}
                                onChange={(e) => {
                                  const key = it.contract_item_id!;
                                  setOvItemOverrides((prev) => ({ ...prev, [key]: e.target.value }));
                                }}
                                className="h-7 w-20 rounded border border-border bg-background px-1.5 text-right font-mono text-xs"
                              />
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-semibold text-foreground">
                            {money(it.overstay_amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {overstay.blockers && overstay.blockers.length > 0 && (
                <div className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  {overstay.blockers.join(" ")}
                </div>
              )}

              {overstay.can_charge && (
                <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/50 p-4">
                  <div className="text-sm font-semibold text-amber-950">
                    Deduct Overstay Charge from Security Deposit
                  </div>
                  <p className="text-xs text-amber-900">
                    Suggested deduction: <strong>{money(overstay.suggested_deposit_deduction)}</strong>{" "}
                    (deposit remaining after deduction: <strong>{money(overstay.projected_deposit_after)}</strong>).
                    {Number(overstay.customer_shortfall ?? 0) > 0 && (
                      <> Remaining customer shortfall beyond deposit: <strong className="text-red-700">{money(overstay.customer_shortfall)}</strong>.</>
                    )}
                  </p>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div>
                      <label htmlFor="f-ov-amt" className="text-xs font-medium text-muted-foreground">
                        Custom Deduction Amount (₹) — blank = auto suggested
                      </label>
                      <input
                        id="f-ov-amt"
                        type="number"
                        min="0.01"
                        step="0.01"
                        placeholder={overstay.suggested_deposit_deduction}
                        value={ovChargeAmount}
                        onChange={(e) => setOvChargeAmount(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-ov-reason" className="text-xs font-medium text-muted-foreground">
                        Note / Reason (optional)
                      </label>
                      <input
                        id="f-ov-reason"
                        type="text"
                        placeholder="e.g., Agreed holdover charge past end date"
                        value={ovReason}
                        onChange={(e) => setOvReason(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm"
                      />
                    </div>
                  </div>
                  <ActionButton variant="primary" loading={actionBusy} onClick={handleChargeOverstay}>
                    Deduct {ovChargeAmount.trim() ? money(ovChargeAmount) : money(overstay.suggested_deposit_deduction)} from Security Deposit
                  </ActionButton>
                </div>
              )}

              {Array.isArray(overstay.already_charged_transactions) &&
                overstay.already_charged_transactions.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Recorded Overstay Deductions (Append-Only Ledger)
                    </h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-border text-muted-foreground">
                            <th className="py-1.5 pr-3">Voucher</th>
                            <th className="py-1.5 pr-3">Date</th>
                            <th className="py-1.5 pr-3">As-Of</th>
                            <th className="py-1.5 pr-3 text-right">Days</th>
                            <th className="py-1.5 pr-3 text-right">Deducted</th>
                            <th className="py-1.5">Reason</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {overstay.already_charged_transactions.map((tx) => (
                            <tr key={tx.id}>
                              <td className="py-1.5 pr-3 font-mono text-foreground">{tx.transaction_number}</td>
                              <td className="py-1.5 pr-3">{formatDate(tx.transaction_date)}</td>
                              <td className="py-1.5 pr-3">{formatDate(tx.as_of_date)}</td>
                              <td className="py-1.5 pr-3 text-right">{tx.overstay_days ?? "—"}</td>
                              <td className="py-1.5 pr-3 text-right font-semibold text-foreground">{money(tx.amount)}</td>
                              <td className="py-1.5 text-muted-foreground">{tx.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
            </div>
          </FormSection>
        )}

        {/* Possession — only for RENT/LEASE */}
        {isRentOrLease && (
          <FormSection
            title="Product Possession Tracking"
            description="Track physical product location, handover, and return for rent/lease contracts."
          >
            {possession ? (
              <div className="space-y-4">
                <div className="grid gap-0 divide-y divide-border rounded-xl border border-border bg-background">
                  <FieldRow label="Status" value={<ERPStatusBadge status={possession.status} />} />
                  <FieldRow label="Serial No." value={possession.serial_number || "—"} />
                  <FieldRow label="Handover Date" value={formatDate(possession.handover_date)} />
                  <FieldRow
                    label="Expected Return"
                    value={
                      <span className="inline-flex items-center">
                        {formatDate(possession.expected_return_date)}
                        <ReturnDueHint
                          expected={possession.expected_return_date}
                          actualReturn={possession.actual_return_date}
                        />
                      </span>
                    }
                  />
                  <FieldRow label="Actual Return" value={formatDate(possession.actual_return_date)} />
                  <FieldRow label="Handover Notes" value={possession.handover_condition_notes || "—"} />
                  <FieldRow label="Return Notes" value={possession.return_condition_notes || "—"} />
                </div>

                <div className="flex flex-wrap gap-3">
                  {possession.status === "PENDING_HANDOVER" && (
                    <ActionButton
                      variant="primary"
                      loading={actionBusy}
                      onClick={() => setShowHandoverForm(!showHandoverForm)}
                    >
                      Record Handover
                    </ActionButton>
                  )}
                  {["WITH_CUSTOMER", "RETURN_DUE"].includes(possession.status) && (
                    <ActionButton
                      variant="outline"
                      loading={actionBusy}
                      onClick={() => setShowReturnForm(!showReturnForm)}
                    >
                      Initiate Return
                    </ActionButton>
                  )}
                  {possession.status !== "CLOSED" && (
                    <ActionButton
                      variant="outline"
                      onClick={() => {
                        setAmendExpectedDate(possession.expected_return_date || "");
                        setAmendActualDate(possession.actual_return_date || "");
                        setShowAmendReturnDateForm(!showAmendReturnDateForm);
                      }}
                    >
                      {showAmendReturnDateForm ? "Cancel Date Change" : "Amend / Delay Return Date"}
                    </ActionButton>
                  )}
                </div>

                {showAmendReturnDateForm && possession.status !== "CLOSED" && (
                  <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">Amend or Delay Return Date</h4>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Update the scheduled expected return date or (after pickup is initiated and before inspection approval) the actual return date. Every change is logged with reason.
                      </p>
                    </div>
                    <div className="grid gap-3 md:grid-cols-2">
                      <div>
                        <label htmlFor="f-amend-expected-date" className="text-xs font-medium text-muted-foreground">
                          Expected Return Date
                        </label>
                        <input
                          id="f-amend-expected-date"
                          type="date"
                          value={amendExpectedDate}
                          onChange={(e) => setAmendExpectedDate(e.target.value)}
                          className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                        />
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {[
                            { label: "+7 days", days: 7 },
                            { label: "+15 days", days: 15 },
                            { label: "+1 month", days: 30 },
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() =>
                                setAmendExpectedDate(
                                  addDaysIso(amendExpectedDate || possession.expected_return_date, preset.days)
                                )
                              }
                              className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      {["UNDER_INSPECTION", "RETURNED", "MAINTENANCE"].includes(possession.status) &&
                        inspection?.status !== "APPROVED" && (
                          <div>
                            <label htmlFor="f-amend-actual-date" className="text-xs font-medium text-muted-foreground">
                              Actual Return Date
                            </label>
                            <input
                              id="f-amend-actual-date"
                              type="date"
                              value={amendActualDate}
                              onChange={(e) => setAmendActualDate(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            />
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {[
                                { label: "+2 days", days: 2 },
                                { label: "+7 days", days: 7 },
                                { label: "+15 days", days: 15 },
                              ].map((preset) => (
                                <button
                                  key={preset.label}
                                  type="button"
                                  onClick={() =>
                                    setAmendActualDate(
                                      addDaysIso(amendActualDate || possession.actual_return_date, preset.days)
                                    )
                                  }
                                  className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted"
                                >
                                  {preset.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                    </div>
                    <div>
                      <label htmlFor="f-amend-date-reason" className="text-xs font-medium text-muted-foreground">
                        Reason for Amendment / Delay <span className="text-red-500">*</span>
                      </label>
                      <textarea
                        id="f-amend-date-reason"
                        value={amendDateReason}
                        onChange={(e) => setAmendDateReason(e.target.value)}
                        rows={2}
                        placeholder="e.g., Customer requested 10-day extension / Van rescheduled..."
                        className="mt-1 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none transition focus:border-ring"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-amend-date-notes" className="text-xs font-medium text-muted-foreground">
                        Additional Note (optional)
                      </label>
                      <textarea
                        id="f-amend-date-notes"
                        value={amendDateNotes}
                        onChange={(e) => setAmendDateNotes(e.target.value)}
                        rows={2}
                        placeholder="Optional pickup/slot note to append to return notes..."
                        className="mt-1 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none transition focus:border-ring"
                      />
                    </div>
                    <div className="flex gap-2">
                      <ActionButton variant="primary" loading={actionBusy} onClick={handleAmendReturnDate}>
                        Save Return Date
                      </ActionButton>
                      <ActionButton
                        variant="outline"
                        onClick={() => {
                          setShowAmendReturnDateForm(false);
                          setAmendDateReason("");
                          setAmendDateNotes("");
                        }}
                      >
                        Cancel
                      </ActionButton>
                    </div>
                  </div>
                )}

                {Array.isArray(possession.return_date_history) && possession.return_date_history.length > 0 && (
                  <div className="rounded-xl border border-border bg-muted/30 p-3 space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Return Date Change History
                    </h4>
                    <div className="space-y-2">
                      {possession.return_date_history.map((entry, idx) => (
                        <div
                          key={`${entry.at ?? "entry"}-${idx}`}
                          className="rounded-lg border border-border bg-background px-3 py-2 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-medium text-foreground">
                              {Object.entries(entry.changes || {}).map(([field, diff]) => (
                                <span key={field} className="mr-3 inline-block">
                                  {field === "actual_return_date" ? "Actual Return" : "Expected Return"}:{" "}
                                  <span className="text-muted-foreground line-through">{formatDate(diff.old)}</span>
                                  {" → "}
                                  <span className="font-semibold text-foreground">{formatDate(diff.new)}</span>
                                </span>
                              ))}
                            </div>
                            <span className="text-[11px] text-muted-foreground">
                              {entry.by ? `${entry.by} · ` : ""}
                              {entry.at ? formatDate(entry.at) : "—"}
                            </span>
                          </div>
                          {entry.reason && (
                            <p className="mt-1 text-muted-foreground">Reason: {entry.reason}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {showHandoverForm && (
                  <div className="space-y-3 rounded-xl border border-border bg-background p-4">
                    <div>
                      <label htmlFor="f-handover-date" className="text-xs font-medium text-muted-foreground">Handover Date</label>
                      <input id="f-handover-date"
                        type="date"
                        value={handoverDate}
                        onChange={(e) => setHandoverDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                      />
                    </div>
                    <ConfirmInput
                      label="Condition notes"
                      value={handoverNotes}
                      onChange={setHandoverNotes}
                      placeholder="Condition at handover..."
                    />
                    <div className="flex gap-2">
                      <ActionButton variant="primary" loading={actionBusy} onClick={handleHandover}>
                        Confirm Handover
                      </ActionButton>
                      <ActionButton variant="outline" onClick={() => setShowHandoverForm(false)}>
                        Cancel
                      </ActionButton>
                    </div>
                  </div>
                )}

                {showReturnForm && (
                  <div className="space-y-3 rounded-xl border border-border bg-background p-4">
                    <div>
                      <label htmlFor="f-return-date" className="text-xs font-medium text-muted-foreground">Return Date</label>
                      <input id="f-return-date"
                        type="date"
                        value={returnDate}
                        onChange={(e) => setReturnDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                      />
                    </div>
                    <ConfirmInput
                      label="Return condition notes"
                      value={returnNotes}
                      onChange={setReturnNotes}
                      placeholder="Condition at return..."
                    />
                    <div className="flex gap-2">
                      <ActionButton variant="primary" loading={actionBusy} onClick={handleInitiateReturn}>
                        Confirm Return
                      </ActionButton>
                      <ActionButton variant="outline" onClick={() => setShowReturnForm(false)}>
                        Cancel
                      </ActionButton>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-xl border border-dashed border-border bg-muted/50 px-4 py-5 text-sm text-muted-foreground">
                  No possession record found. Create one after product is ready for delivery.
                </div>
                <ActionButton
                  variant="outline"
                  onClick={() => setShowPossessionForm(!showPossessionForm)}
                >
                  Create Possession Record
                </ActionButton>
                {showPossessionForm && (
                  <div className="space-y-3 rounded-xl border border-border bg-background p-4">
                    <div>
                      <label htmlFor="f-serial-number-optional" className="text-xs font-medium text-muted-foreground">Serial Number (optional)</label>
                      <input id="f-serial-number-optional"
                        type="text"
                        value={possessionSerial}
                        onChange={(e) => setPossessionSerial(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                        placeholder="Product serial / asset tag"
                      />
                    </div>
                    <div>
                      <label htmlFor="f-expected-return-date" className="text-xs font-medium text-muted-foreground">Expected Return Date</label>
                      <input id="f-expected-return-date"
                        type="date"
                        value={possessionReturnDate}
                        onChange={(e) => setPossessionReturnDate(e.target.value)}
                        className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                      />
                    </div>
                    <ConfirmInput
                      label="Initial condition notes"
                      value={possessionNotes}
                      onChange={setPossessionNotes}
                      placeholder="Describe product condition at time of record creation..."
                    />
                    <div className="flex gap-2">
                      <ActionButton variant="primary" loading={actionBusy} onClick={handleCreatePossession}>
                        Create Record
                      </ActionButton>
                      <ActionButton variant="outline" onClick={() => setShowPossessionForm(false)}>
                        Cancel
                      </ActionButton>
                    </div>
                  </div>
                )}
              </div>
            )}
          </FormSection>
        )}

        {/* Return Inspection — only for RENT/LEASE */}
        {isRentOrLease && (
          <FormSection
            title="Return Inspection"
            description="Inspect returned product, record condition, calculate damage deduction, approve deposit refund, and route stock. Product only becomes sellable after SELLABLE inspection pass."
          >
            {!inspection ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-dashed border-border bg-muted/50 px-4 py-5 text-sm text-muted-foreground">
                  No return inspection created yet. Create one when the product has been returned.
                </div>
                <ActionButton variant="outline" loading={actionBusy} onClick={handleCreateInspection}>
                  Create Return Inspection
                </ActionButton>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid gap-0 divide-y divide-border rounded-xl border border-border bg-background">
                  <FieldRow label="Status" value={<ERPStatusBadge status={inspection.status} />} />
                  <FieldRow label="Outcome" value={inspection.outcome ?? <span className="text-muted-foreground">Not yet assessed</span>} />
                  <FieldRow label="Condition" value={inspection.condition_recorded} />
                  <FieldRow label="Inspection Date" value={formatDate(inspection.inspection_date)} />
                  <FieldRow label="Damage Notes" value={inspection.damage_notes || "—"} />
                  <FieldRow label="Damage Deduction" value={money(inspection.damage_deduction_amount)} />
                  <FieldRow label="Unpaid Rent Offset" value={money(inspection.unpaid_rent_deduction_amount ?? 0)} />
                  <FieldRow label="Late Fee Deduction" value={money(inspection.late_fee_deduction_amount ?? 0)} />
                  <FieldRow label="Transport Deduction" value={money(inspection.transport_deduction_amount ?? 0)} />
                  <FieldRow
                    label="Total Deducted"
                    value={
                      <span className="font-semibold text-foreground">
                        {money(
                          inspection.total_deduction_amount ??
                            (Number(inspection.damage_deduction_amount || 0) +
                              Number(inspection.unpaid_rent_deduction_amount || 0) +
                              Number(inspection.late_fee_deduction_amount || 0) +
                              Number(inspection.transport_deduction_amount || 0))
                        )}
                      </span>
                    }
                  />
                  <FieldRow label="Deposit Refund" value={money(inspection.deposit_refund_amount)} />
                  <FieldRow label="Refund Approved" value={inspection.deposit_refund_approved ? "Yes" : "No"} />
                  <FieldRow label="Target Location" value={inspection.target_stock_location_name || "Default location"} />
                  <FieldRow label="Repair Vendor" value={inspection.repair_vendor_name || "Own Warehouse / N/A"} />
                  <FieldRow label="Repair Order" value={inspection.maintenance_order_no || "—"} />
                  <FieldRow label="Stock Routing" value={inspection.stock_routing_notes || "—"} />
                </div>

                {inspection.settlement_checklist && (
                  <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-semibold text-foreground">Final Settlement Checklist</h4>
                        <p className="text-xs text-muted-foreground">
                          All financial, deposit, stock, and repair checks before closing the contract.
                        </p>
                      </div>
                      <ERPStatusBadge
                        status={inspection.settlement_checklist.ready_to_close ? "READY" : "PENDING"}
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2">
                        <span className="text-muted-foreground">Inspection Approved</span>
                        <span className={inspection.settlement_checklist.inspection_approved ? "font-semibold text-emerald-700" : "font-medium text-amber-700"}>
                          {inspection.settlement_checklist.inspection_approved ? "Done" : "Pending"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2">
                        <span className="text-muted-foreground">Deposit Remaining</span>
                        <span className="font-semibold text-foreground">
                          {money(inspection.settlement_checklist.deposit_refundable_remaining)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2">
                        <span className="text-muted-foreground">Unpaid Rent Balance</span>
                        <span className={inspection.settlement_checklist.rent_cleared ? "font-semibold text-emerald-700" : "font-semibold text-red-700"}>
                          {money(inspection.settlement_checklist.unpaid_rent_balance)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2">
                        <span className="text-muted-foreground">Refund Paid</span>
                        <span className={inspection.settlement_checklist.refund_settled ? "font-semibold text-emerald-700" : "font-medium text-amber-700"}>
                          {money(inspection.settlement_checklist.refund_paid_total)} ({inspection.settlement_checklist.refund_settled ? "Settled" : "Pending"})
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2">
                        <span className="text-muted-foreground">Stock Routed</span>
                        <span className={inspection.settlement_checklist.stock_routed ? "font-semibold text-emerald-700" : "font-medium text-amber-700"}>
                          {inspection.settlement_checklist.stock_routed ? "Done" : "Pending"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2">
                        <span className="text-muted-foreground">Repair Order</span>
                        <span className="font-semibold text-foreground">
                          {inspection.settlement_checklist.repair_order_no || "None"}
                        </span>
                      </div>
                    </div>
                    {!inspection.settlement_checklist.refund_settled && Number(inspection.deposit_refund_amount || 0) > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <span>Deposit refund payout is still pending disbursement from Finance.</span>
                        <Link
                          href="/admin/finance/deposits"
                          className="font-semibold underline hover:opacity-80"
                        >
                          Open Security Deposits →
                        </Link>
                      </div>
                    )}
                  </div>
                )}

                {Array.isArray(inspection.item_inspections) && inspection.item_inspections.length > 0 && !showInspectionForm && (
                  <div className="space-y-2 rounded-xl border border-border bg-background p-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Per-Item Inspection Breakdown
                    </h4>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-border text-muted-foreground">
                            <th className="py-1.5 pr-3 font-medium">Item</th>
                            <th className="py-1.5 pr-3 font-medium">Condition</th>
                            <th className="py-1.5 pr-3 font-medium">Outcome</th>
                            <th className="py-1.5 pr-3 font-medium text-right">Damage (₹)</th>
                            <th className="py-1.5 font-medium">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {inspection.item_inspections.map((item) => (
                            <tr key={`${item.contract_item_id}-${item.product_name}`}>
                              <td className="py-2 pr-3 font-medium text-foreground">{item.product_name}</td>
                              <td className="py-2 pr-3">{item.condition.replaceAll("_", " ")}</td>
                              <td className="py-2 pr-3">{item.outcome.replaceAll("_", " ")}</td>
                              <td className="py-2 pr-3 text-right">{money(item.damage_amount)}</td>
                              <td className="py-2 text-muted-foreground">{item.notes || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {["PENDING", "IN_PROGRESS"].includes(inspection.status) && (
                  <div className="space-y-3">
                    <ActionButton
                      variant="outline"
                      onClick={() => setShowInspectionForm(!showInspectionForm)}
                    >
                      {showInspectionForm ? "Cancel" : "Record Inspection"}
                    </ActionButton>
                    {showInspectionForm && (
                      <div className="space-y-4 rounded-xl border border-border bg-background p-4">
                        <div className="rounded-xl border border-border bg-muted/40 p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-foreground">Live Settlement Calculator</span>
                            <div className="flex flex-wrap gap-2">
                              {unpaidRentBalNum > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setInspUnpaidRentDeduction(unpaidRentBalNum.toFixed(2))}
                                  className="rounded-md border border-border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-muted"
                                >
                                  Prefill Unpaid Rent ({money(unpaidRentBalNum)})
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setInspDepositRefund(autoNetRefundNum.toFixed(2))}
                                className="rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 font-medium text-primary hover:bg-primary/20"
                              >
                                Apply Auto Refund ({money(autoNetRefundNum)})
                              </button>
                            </div>
                          </div>
                          <div className="mt-2 grid gap-2 sm:grid-cols-4">
                            <div>
                              <div className="text-muted-foreground">Held Deposit</div>
                              <div className="text-sm font-semibold text-foreground">{money(heldDepositNum)}</div>
                            </div>
                            <div>
                              <div className="text-muted-foreground">Total Deductions</div>
                              <div className="text-sm font-semibold text-amber-700">{money(totalDeductionNum)}</div>
                            </div>
                            <div>
                              <div className="text-muted-foreground">Auto Net Refund</div>
                              <div className="text-sm font-semibold text-emerald-700">{money(autoNetRefundNum)}</div>
                            </div>
                            <div>
                              <div className="text-muted-foreground">Customer Shortfall</div>
                              <div className={`text-sm font-semibold ${customerShortfallNum > 0 ? "text-red-700" : "text-foreground"}`}>
                                {money(customerShortfallNum)}
                              </div>
                            </div>
                          </div>
                          {customerShortfallNum > 0 && (
                            <p className="mt-2 font-medium text-red-700">
                              Total deductions exceed the held security deposit by {money(customerShortfallNum)}. Approval will be blocked until deductions fit within the refundable deposit.
                            </p>
                          )}
                        </div>

                        <div className="grid gap-3 md:grid-cols-2">
                          <div>
                            <label htmlFor="f-condition" className="text-xs font-medium text-muted-foreground">Overall Condition</label>
                            <select id="f-condition"
                              value={inspCondition}
                              onChange={(e) => setInspCondition(e.target.value as InspectionCondition)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            >
                              {(["NOT_ASSESSED", "GOOD", "FAIR", "DAMAGED"] as InspectionCondition[]).map(
                                (c) => <option key={c} value={c}>{c.replaceAll("_", " ")}</option>
                              )}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="f-outcome" className="text-xs font-medium text-muted-foreground">Outcome</label>
                            <select id="f-outcome"
                              value={inspOutcome}
                              onChange={(e) => setInspOutcome(e.target.value as InspectionOutcome)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            >
                              {(["SELLABLE", "MAINTENANCE_REQUIRED", "DAMAGED", "SCRAPPED"] as InspectionOutcome[]).map(
                                (o) => <option key={o} value={o}>{o.replaceAll("_", " ")}</option>
                              )}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="f-damage-deduction" className="text-xs font-medium text-muted-foreground">Damage Deduction (₹)</label>
                            <input id="f-damage-deduction"
                              type="number"
                              min="0"
                              step="0.01"
                              value={inspDamageDeduction}
                              onChange={(e) => setInspDamageDeduction(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            />
                          </div>
                          <div>
                            <label htmlFor="f-unpaid-rent-deduction" className="text-xs font-medium text-muted-foreground">Unpaid Rent Offset (₹)</label>
                            <input id="f-unpaid-rent-deduction"
                              type="number"
                              min="0"
                              step="0.01"
                              value={inspUnpaidRentDeduction}
                              onChange={(e) => setInspUnpaidRentDeduction(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            />
                          </div>
                          <div>
                            <label htmlFor="f-late-fee-deduction" className="text-xs font-medium text-muted-foreground">Late Fee Deduction (₹)</label>
                            <input id="f-late-fee-deduction"
                              type="number"
                              min="0"
                              step="0.01"
                              value={inspLateFeeDeduction}
                              onChange={(e) => setInspLateFeeDeduction(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            />
                          </div>
                          <div>
                            <label htmlFor="f-transport-deduction" className="text-xs font-medium text-muted-foreground">Transport / Pickup Fee (₹)</label>
                            <input id="f-transport-deduction"
                              type="number"
                              min="0"
                              step="0.01"
                              value={inspTransportDeduction}
                              onChange={(e) => setInspTransportDeduction(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            />
                          </div>
                          <div>
                            <label htmlFor="f-deposit-refund" className="text-xs font-medium text-muted-foreground">Deposit Refund (₹)</label>
                            <input id="f-deposit-refund"
                              type="number"
                              min="0"
                              step="0.01"
                              value={inspDepositRefund}
                              onChange={(e) => setInspDepositRefund(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            />
                          </div>
                          <div>
                            <label htmlFor="f-target-stock-location" className="text-xs font-medium text-muted-foreground">Target Stock Location</label>
                            <select
                              id="f-target-stock-location"
                              value={inspTargetLocationId}
                              onChange={(e) => setInspTargetLocationId(e.target.value)}
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                            >
                              <option value="">Default Warehouse / Item Location</option>
                              {(inspection.stock_locations ?? []).map((loc) => (
                                <option key={loc.id} value={String(loc.id)}>
                                  {loc.name} ({loc.code})
                                </option>
                              ))}
                            </select>
                          </div>
                          {(inspOutcome === "MAINTENANCE_REQUIRED" || inspOutcome === "DAMAGED") && (
                            <div className="md:col-span-2">
                              <label htmlFor="f-repair-vendor" className="text-xs font-medium text-muted-foreground">
                                Repair Vendor (Optional — leave blank for Own Warehouse)
                              </label>
                              <select
                                id="f-repair-vendor"
                                value={inspRepairVendorId}
                                onChange={(e) => setInspRepairVendorId(e.target.value)}
                                className="mt-1 h-9 w-full rounded-xl border border-border bg-background px-3 text-sm outline-none focus:border-ring"
                              >
                                <option value="">Own Warehouse / In-house Repair</option>
                                {(inspection.vendors ?? []).map((v) => (
                                  <option key={v.id} value={String(v.id)}>
                                    {v.name} ({v.vendor_code}){v.phone ? ` · ${v.phone}` : ""}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>

                        {inspItemRows.length > 0 && (
                          <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-foreground">Per-Item Condition Breakdown</span>
                              <button
                                type="button"
                                onClick={() => {
                                  const sum = inspItemRows.reduce((acc, r) => acc + Math.max(0, Number(r.damage_amount) || 0), 0);
                                  setInspDamageDeduction(sum.toFixed(2));
                                }}
                                className="rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium text-foreground hover:bg-muted"
                              >
                                Apply Sum to Damage
                              </button>
                            </div>
                            <div className="space-y-2">
                              {inspItemRows.map((row, idx) => (
                                <div key={`${row.contract_item_id}-${idx}`} className="grid gap-2 rounded-lg border border-border bg-background p-2 md:grid-cols-5">
                                  <div className="flex items-center text-xs font-medium text-foreground">
                                    {row.product_name}
                                  </div>
                                  <select
                                    value={row.condition}
                                    onChange={(e) => {
                                      const next = [...inspItemRows];
                                      next[idx] = { ...row, condition: e.target.value as InspectionCondition };
                                      setInspItemRows(next);
                                    }}
                                    className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                                  >
                                    {(["GOOD", "FAIR", "DAMAGED", "NOT_ASSESSED"] as InspectionCondition[]).map((c) => (
                                      <option key={c} value={c}>{c.replaceAll("_", " ")}</option>
                                    ))}
                                  </select>
                                  <select
                                    value={row.outcome}
                                    onChange={(e) => {
                                      const next = [...inspItemRows];
                                      next[idx] = { ...row, outcome: e.target.value as InspectionOutcome };
                                      setInspItemRows(next);
                                    }}
                                    className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                                  >
                                    {(["SELLABLE", "MAINTENANCE_REQUIRED", "DAMAGED", "SCRAPPED"] as InspectionOutcome[]).map((o) => (
                                      <option key={o} value={o}>{o.replaceAll("_", " ")}</option>
                                    ))}
                                  </select>
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={row.damage_amount}
                                    onChange={(e) => {
                                      const next = [...inspItemRows];
                                      next[idx] = { ...row, damage_amount: e.target.value };
                                      setInspItemRows(next);
                                    }}
                                    placeholder="Damage ₹"
                                    className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                                  />
                                  <input
                                    type="text"
                                    value={row.notes ?? ""}
                                    onChange={(e) => {
                                      const next = [...inspItemRows];
                                      next[idx] = { ...row, notes: e.target.value };
                                      setInspItemRows(next);
                                    }}
                                    placeholder="Notes..."
                                    className="h-8 rounded-lg border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                                  />
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <ConfirmInput
                          label="Damage notes"
                          value={inspDamageNotes}
                          onChange={setInspDamageNotes}
                          placeholder="Describe damage or defects found..."
                        />
                        <ConfirmInput
                          label="Stock routing notes"
                          value={inspStockNotes}
                          onChange={setInspStockNotes}
                          placeholder="How should this product be routed after inspection?"
                        />
                        <div className="flex gap-2">
                          <ActionButton variant="primary" loading={actionBusy} onClick={handleRecordInspection}>
                            Save Inspection
                          </ActionButton>
                          <ActionButton variant="outline" onClick={() => setShowInspectionForm(false)}>
                            Cancel
                          </ActionButton>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {inspection.status === "COMPLETED" && (
                  <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                    <div>
                      <h4 className="text-sm font-semibold text-emerald-950">Approve Return &amp; Auto-Tag Unit</h4>
                      <p className="mt-0.5 text-xs text-emerald-800">
                        Approving will route stock based on outcome, approve deposit refund, and automatically serialize/tag fresh inventory into your reusable rental fleet (or keep an existing asset code).
                      </p>
                    </div>
                    <div className="max-w-md">
                      <label htmlFor="f-custom-asset-tag" className="text-xs font-medium text-emerald-900">
                        Asset Tag / Barcode Sticker (Optional)
                      </label>
                      <input
                        id="f-custom-asset-tag"
                        type="text"
                        value={customAssetTag}
                        onChange={(e) => setCustomAssetTag(e.target.value)}
                        placeholder="Leave blank to auto-generate (e.g. RA-SOFA-001)"
                        className="mt-1 h-9 w-full rounded-lg border border-emerald-300 bg-background px-3 text-sm outline-none focus:border-ring"
                      />
                      <span className="text-[11px] text-muted-foreground">
                        If you attached a physical barcode sticker to the furniture, scan or type it here. Otherwise, the next sequential code is generated automatically.
                      </span>
                    </div>
                    <div>
                      <ActionButton variant="primary" loading={actionBusy} onClick={handleApproveInspection}>
                        Approve Inspection &amp; Tag Unit
                      </ActionButton>
                    </div>
                  </div>
                )}

                {/* After approval the unit is back and routed; releasing it is the next step. */}
                {inspection.status === "APPROVED" && (
                  <div className="space-y-2 border-t border-border pt-3">
                    <p className="text-sm text-muted-foreground">
                      Release the returned unit once it is repaired or checked. A maintenance hold from this
                      inspection is lifted at the same time.
                    </p>
                    <ReturnedAssetReleaseButton subscriptionId={subscriptionId} />
                  </div>
                )}
              </div>
            )}
          </FormSection>
        )}

        {/* Closing Settlement · Security Deposit Deductions & Balance Collection — RENT/LEASE */}
        {isRentOrLease && settlementPreview && settlementPreview.applicable && (
          <FormSection
            title="Closing Settlement · Remaining Security Deposit & Balance Collection"
            description="Review all charges deducted from the security deposit (with reasons), collect any unpaid balance or shortfall via QR reference / UPI / Bank / Cash, refund remaining deposit, and send the closing PDF contract."
          >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="text-[11px] font-medium uppercase text-muted-foreground">Deposit Received</div>
                <div className="mt-1 text-base font-bold text-foreground">
                  {money(settlementPreview.deposit_settlement?.received ?? 0)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="text-[11px] font-medium uppercase text-muted-foreground">Total Deducted</div>
                <div className="mt-1 text-base font-bold text-red-700">
                  {money(settlementPreview.deposit_settlement?.deducted ?? 0)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="text-[11px] font-medium uppercase text-muted-foreground">Remaining Refundable</div>
                <div className="mt-1 text-base font-bold text-emerald-700">
                  {money(settlementPreview.deposit_refundable ?? 0)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="text-[11px] font-medium uppercase text-muted-foreground">Unpaid Earned Rent</div>
                <div className="mt-1 text-base font-bold text-amber-700">
                  {money(settlementPreview.unpaid_rent_amount ?? 0)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="text-[11px] font-medium uppercase text-muted-foreground">Uncharged Overstay</div>
                <div className="mt-1 text-base font-bold text-amber-700">
                  {money(settlementPreview.net_uncharged_overstay ?? 0)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="text-[11px] font-medium uppercase text-muted-foreground">Customer Shortfall</div>
                <div className={`mt-1 text-base font-bold ${Number(settlementPreview.customer_shortfall ?? 0) > 0 ? "text-red-700" : "text-foreground"}`}>
                  {money(settlementPreview.customer_shortfall ?? 0)}
                </div>
              </div>
            </div>

            {(settlementPreview.deposit_settlement?.deductions?.length ?? 0) > 0 ? (
              <div className="mt-4 overflow-x-auto rounded-xl border border-border bg-background">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/60 text-[11px] uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Voucher</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Charge Type</th>
                      <th className="px-3 py-2 text-right">Deducted</th>
                      <th className="px-3 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {settlementPreview.deposit_settlement?.deductions.map((d) => (
                      <tr key={d.transaction_number}>
                        <td className="px-3 py-2 font-mono text-[11px]">{d.transaction_number}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDate(d.date)}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{(d.type || "DEDUCTION").replaceAll("_", " ")}</td>
                        <td className="px-3 py-2 text-right font-semibold text-red-700">{money(d.amount)}</td>
                        <td className="px-3 py-2">{d.reason || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-3 text-xs text-muted-foreground">
                No security deposit deductions recorded yet.
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <ActionButton variant="primary" onClick={() => setSettleModalOpen(true)}>
                {status === "CLOSED"
                  ? "View Settlement Details"
                  : "Settle, Collect Balance / Refund Deposit & Close"}
              </ActionButton>
              <ActionButton variant="outline" onClick={openClosingBalanceQr}>
                Send Payment QR (UPI)
              </ActionButton>
              {contractPdfPath ? (
                <ActionButton variant="outline" onClick={openClosingContractShare}>
                  Send Closing PDF (WhatsApp + Gmail)
                </ActionButton>
              ) : null}
            </div>
          </FormSection>
        )}

        {/* Navigation */}
        <div className="flex flex-wrap gap-2 pt-2">
          <Link
            href={`/admin/subscriptions/${subscriptionId}`}
            className="inline-flex h-9 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted"
          >
            Back to Subscription
          </Link>
          <Link
            href="/admin/subscriptions"
            className="inline-flex h-9 items-center justify-center rounded-xl border border-border bg-background px-4 text-sm font-medium text-foreground transition hover:bg-muted"
          >
            All Subscriptions
          </Link>
        </div>
      </div>

      {isRentOrLease ? (
        <SettleRentLeaseContractModal
          subscriptionId={subscriptionId}
          open={settleModalOpen}
          onOpenChange={setSettleModalOpen}
          onSettled={() => void loadAll()}
        />
      ) : null}
    </ERPPageShell>
  );
}
