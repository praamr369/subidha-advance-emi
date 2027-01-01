/**
 * Phase 3 Contract Lifecycle API client.
 * Covers approve/activate/cancel/close, amendments, possession, and return inspection.
 * All calls target the /api/v1/admin/contracts/* namespace.
 */

import { apiFetch } from "@/lib/api";

// ---------- shared types ----------

export type ContractStatus =
  | "DRAFT"
  | "REQUESTED"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "ACTIVE"
  | "PAYMENT_PENDING"
  | "DELIVERY_PENDING"
  | "DELIVERED"
  | "HANDED_OVER"
  | "COMPLETED"
  | "CANCELLED"
  | "DEFAULTED"
  | "RETURN_PENDING"
  | "RETURNED"
  | "CLOSED";

export type ContractLifecycleResult = {
  id: number;
  status: ContractStatus;
  subscription_number: string | null;
  terms_locked_at: string | null;
};

// ---------- lifecycle ----------

export async function approveContract(subscriptionId: number): Promise<ContractLifecycleResult> {
  return apiFetch<ContractLifecycleResult>(`/admin/contracts/${subscriptionId}/approve/`, {
    method: "POST",
    body: "{}",
  });
}

export async function activateContract(subscriptionId: number): Promise<ContractLifecycleResult> {
  return apiFetch<ContractLifecycleResult>(`/admin/contracts/${subscriptionId}/activate/`, {
    method: "POST",
    body: "{}",
  });
}

export async function modifyPreActivationContract(
  subscriptionId: number,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/admin/contracts/${subscriptionId}/modify/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelContract(subscriptionId: number, reason: string): Promise<ContractLifecycleResult> {
  return apiFetch<ContractLifecycleResult>(`/admin/contracts/${subscriptionId}/cancel/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function closeContract(subscriptionId: number): Promise<ContractLifecycleResult> {
  return apiFetch<ContractLifecycleResult>(`/admin/contracts/${subscriptionId}/close/`, {
    method: "POST",
    body: "{}",
  });
}

// ---------- rent/lease settlement (deposit refund + close/cancel) ----------

export type ContractSettleAction = "CLOSE" | "CANCEL";

export type ContractSettlementPreview = {
  applicable: boolean;
  reason?: string;
  contract_number?: string;
  plan_type?: string;
  customer_id?: number | null;
  customer_name?: string;
  customer_phone?: string;
  customer_email?: string;
  status?: ContractStatus;
  allowed_actions?: ContractSettleAction[];
  recommended_action?: ContractSettleAction | null;
  blockers?: string[];
  goods_with_customer?: boolean;
  goods_went_out?: boolean;
  returned_on?: string | null;
  contract_tenure_months?: number;
  monthly_rent_amount?: string;
  months_billed_count?: number;
  rental_days_used?: number | null;
  minimum_one_month_applied?: boolean;
  months_to_cancel?: number;
  months_to_cancel_amount?: string;
  unpaid_rent_months?: Array<{
    demand_id: number;
    reference_key: string;
    period_start: string | null;
    amount: string;
    collected: string;
    balance: string;
    is_first_month?: boolean;
  }>;
  unpaid_rent_amount?: string;
  net_uncharged_overstay?: string;
  total_charges_due?: string;
  projected_refund_after_overstay?: string;
  customer_shortfall?: string;
  deposit_refundable?: string;
  deposit_held?: string;
  deposit_settlement?: {
    received: string;
    deducted: string;
    deductions: Array<{
      transaction_number: string;
      type?: string;
      amount: string;
      reason: string;
      date: string | null;
    }>;
    refund_due: string;
    refund_approved: string;
    refund_paid: string;
    refund_balance: string;
    status: string;
  } | null;
  overstay?: ContractOverstayPreview;
};

export type ContractSettleInput = {
  action: ContractSettleAction;
  reason?: string;
  waive_unpaid_rent?: boolean;
  deduction_amount?: string;
  deduction_reason?: string;
  finance_account_id?: number;
  payment_method?: string;
  payment_date?: string;
  reference_no?: string;
};

export type ContractSettleResult = {
  action: ContractSettleAction;
  previous_status: ContractStatus;
  status: ContractStatus;
  cancelled_demand_ids: number[];
  waived_demand_ids: number[];
  waived_rent_amount: string;
  deposit_deducted: string;
  deposit_refunded: string;
  refund_reference: string;
};

export async function getContractSettlementPreview(subscriptionId: number): Promise<ContractSettlementPreview> {
  return apiFetch<ContractSettlementPreview>(`/admin/contracts/${subscriptionId}/settle/`, { cache: "no-store" });
}

export async function settleContract(subscriptionId: number, input: ContractSettleInput): Promise<ContractSettleResult> {
  return apiFetch<ContractSettleResult>(`/admin/contracts/${subscriptionId}/settle/`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

// ---------- amendments ----------

export type ContractAmendmentStatus = "REQUESTED" | "UNDER_REVIEW" | "APPROVED" | "REJECTED" | "IMPLEMENTED" | "CANCELLED" | "APPLIED";
export type ContractAmendmentType =
  | "ADDRESS_CHANGE"
  | "CONTACT_CORRECTION"
  | "LEGAL_DOCUMENT_CORRECTION"
  | "TENURE_EXTENSION"
  | "SCHEDULE_CORRECTION"
  | "PRODUCT_CHANGE"
  | "LUCKY_ID_CHANGE"
  | "BATCH_CHANGE"
  | "DEPOSIT_ADJUSTMENT"
  | "EMI_AMOUNT_CHANGE"
  | "CONTRACT_PRICE_CHANGE"
  | "RENT_AMOUNT_CHANGE"
  | "LEASE_TERM_CHANGE"
  | "OTHER"
  | "PRODUCT_UPGRADE";

export type ContractAmendment = {
  id: number;
  subscription: number;
  amendment_type: ContractAmendmentType;
  status: ContractAmendmentStatus;
  previous_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
  reason: string;
  rejection_reason: string | null;
  notes: string;
  requested_by: number | null;
  approved_by: number | null;
  approved_at: string | null;
  applied_at: string | null;
  created_at: string;
};

export async function listContractAmendments(subscriptionId: number): Promise<ContractAmendment[]> {
  const data = await apiFetch<ContractAmendment[] | { results: ContractAmendment[] }>(
    `/admin/contracts/${subscriptionId}/amendments/`
  );
  if (Array.isArray(data)) return data;
  if (data && "results" in data) return data.results;
  return [];
}

export async function createContractAmendment(
  subscriptionId: number,
  payload: {
    amendment_type: ContractAmendmentType;
    previous_values: Record<string, unknown>;
    new_values: Record<string, unknown>;
    reason: string;
    notes?: string;
  }
): Promise<ContractAmendment> {
  return apiFetch<ContractAmendment>(`/admin/contracts/${subscriptionId}/amendments/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function approveAmendment(amendmentId: number): Promise<ContractAmendment> {
  return apiFetch<ContractAmendment>(`/admin/contracts/amendments/${amendmentId}/approve/`, {
    method: "POST",
    body: "{}",
  });
}

export async function rejectAmendment(amendmentId: number, rejection_reason: string): Promise<ContractAmendment> {
  return apiFetch<ContractAmendment>(`/admin/contracts/amendments/${amendmentId}/reject/`, {
    method: "POST",
    body: JSON.stringify({ rejection_reason }),
  });
}

export async function applyAmendment(amendmentId: number): Promise<ContractAmendment> {
  return apiFetch<ContractAmendment>(`/admin/contracts/amendments/${amendmentId}/apply/`, {
    method: "POST",
    body: "{}",
  });
}

// ---------- possession ----------

export type PossessionStatus =
  | "PENDING_HANDOVER"
  | "WITH_CUSTOMER"
  | "RETURN_DUE"
  | "RETURNED"
  | "UNDER_INSPECTION"
  | "MAINTENANCE"
  | "CLOSED";

export type ReturnDateHistoryEntry = {
  at: string | null;
  by: string | null;
  reason: string;
  changes: Record<string, { old: string | null; new: string | null }>;
};

export type ProductPossession = {
  id: number;
  subscription: number;
  product: number;
  customer: number;
  status: PossessionStatus;
  handover_date: string | null;
  expected_return_date: string | null;
  actual_return_date: string | null;
  handover_condition_notes: string;
  return_condition_notes: string;
  serial_number: string;
  handed_over_by: number | null;
  returned_to: number | null;
  created_at: string;
  updated_at: string;
  return_date_history?: ReturnDateHistoryEntry[];
};

export async function getContractPossession(subscriptionId: number): Promise<ProductPossession | null> {
  try {
    return await apiFetch<ProductPossession>(`/admin/contracts/${subscriptionId}/possession/`);
  } catch {
    return null;
  }
}

export async function createContractPossession(
  subscriptionId: number,
  payload?: {
    expected_return_date?: string;
    serial_number?: string;
    handover_condition_notes?: string;
  }
): Promise<ProductPossession> {
  return apiFetch<ProductPossession>(`/admin/contracts/${subscriptionId}/possession/`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function recordContractHandover(
  subscriptionId: number,
  payload?: {
    handover_date?: string;
    handover_condition_notes?: string;
  }
): Promise<ProductPossession> {
  return apiFetch<ProductPossession>(`/admin/contracts/${subscriptionId}/possession/handover/`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function initiateContractReturn(
  subscriptionId: number,
  payload?: {
    actual_return_date?: string;
    return_condition_notes?: string;
  }
): Promise<ProductPossession> {
  return apiFetch<ProductPossession>(`/admin/contracts/${subscriptionId}/possession/return/`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function amendContractReturnDate(
  subscriptionId: number,
  payload: {
    expected_return_date?: string;
    actual_return_date?: string;
    reason: string;
    return_condition_notes?: string;
  }
): Promise<ProductPossession> {
  return apiFetch<ProductPossession>(`/admin/contracts/${subscriptionId}/possession/return-date/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ---------- return inspection ----------

export type InspectionStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "APPROVED";
export type InspectionOutcome = "SELLABLE" | "MAINTENANCE_REQUIRED" | "DAMAGED" | "SCRAPPED";
export type InspectionCondition = "NOT_ASSESSED" | "GOOD" | "FAIR" | "DAMAGED";

export type ItemInspectionEntry = {
  contract_item_id: number;
  product_id?: number;
  product_name: string;
  condition: InspectionCondition;
  outcome: InspectionOutcome;
  damage_amount: string;
  notes?: string;
};

export type ReturnSettlementChecklist = {
  inspection_approved: boolean;
  deposit_collected: string;
  deposit_refundable_remaining: string;
  unpaid_rent_balance: string;
  rent_cleared: boolean;
  refund_paid_total: string;
  refund_settled: boolean;
  stock_routed: boolean;
  repair_order_no: string | null;
  ready_to_close: boolean;
};

export type ReturnInspection = {
  id: number;
  subscription: number;
  status: InspectionStatus;
  outcome: InspectionOutcome | null;
  inspection_date: string | null;
  condition_recorded: InspectionCondition;
  damage_notes: string;
  damage_deduction_amount: string;
  unpaid_rent_deduction_amount?: string;
  late_fee_deduction_amount?: string;
  transport_deduction_amount?: string;
  total_deduction_amount?: string;
  deposit_refund_amount: string;
  deposit_refund_approved: boolean;
  approved_at: string | null;
  stock_routing_notes: string;
  target_stock_location?: number | null;
  target_stock_location_name?: string | null;
  repair_vendor?: number | null;
  repair_vendor_name?: string | null;
  maintenance_order?: number | null;
  maintenance_order_no?: string | null;
  item_inspections?: ItemInspectionEntry[];
  settlement_checklist?: ReturnSettlementChecklist;
  contract_items?: Array<{ id: number; product_id: number; product_name: string; quantity: number }>;
  stock_locations?: Array<{ id: number; code: string; name: string }>;
  vendors?: Array<{ id: number; vendor_code: string; name: string; phone: string }>;
  inspected_by: number | null;
  approved_by: number | null;
  created_at: string;
  updated_at: string;
};

export async function getReturnInspection(subscriptionId: number): Promise<ReturnInspection | null> {
  try {
    return await apiFetch<ReturnInspection>(`/admin/contracts/${subscriptionId}/return-inspection/`);
  } catch {
    return null;
  }
}

export async function createReturnInspection(subscriptionId: number): Promise<ReturnInspection> {
  return apiFetch<ReturnInspection>(`/admin/contracts/${subscriptionId}/return-inspection/`, {
    method: "POST",
    body: "{}",
  });
}

export async function recordReturnInspection(
  subscriptionId: number,
  payload: {
    condition?: InspectionCondition;
    condition_recorded?: InspectionCondition;
    outcome: InspectionOutcome;
    damage_notes?: string;
    damage_deduction_amount?: string;
    unpaid_rent_deduction_amount?: string;
    late_fee_deduction_amount?: string;
    transport_deduction_amount?: string;
    deposit_refund_amount?: string;
    stock_routing_notes?: string;
    target_stock_location?: number | null;
    repair_vendor?: number | null;
    item_inspections?: ItemInspectionEntry[];
    inspection_date?: string;
  }
): Promise<ReturnInspection> {
  return apiFetch<ReturnInspection>(`/admin/contracts/${subscriptionId}/return-inspection/record/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function approveReturnInspection(
  subscriptionId: number,
  payload?: { asset_code?: string }
): Promise<ReturnInspection> {
  return apiFetch<ReturnInspection>(`/admin/contracts/${subscriptionId}/return-inspection/approve/`, {
    method: "POST",
    body: JSON.stringify(payload || {}),
  });
}

// ---------- unified contract dates & amendment ----------

export type ContractDateItemRate = {
  id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  quantity: number;
  returned_quantity: number;
  unit_base_price: string;
  total_base_price: string;
  monthly_yield_percent: string;
  overstay_daily_yield_percent: string | null;
  effective_daily_yield_percent: string;
  daily_rate_line: string;
  is_accessory: boolean;
  charge_mode: string;
  status: string;
};

export type ContractDateAmendmentHistoryEntry = {
  event: string;
  at: string | null;
  by: string | null;
  reason: string;
  changes: Record<string, unknown>;
  updated_demands?: number | null;
  skipped_collected_demands?: number | null;
};

export type ContractDatesSnapshot = {
  subscription_id: number;
  plan_type: string;
  status: ContractStatus;
  rent_start_date: string | null;
  collection_start_date: string | null;
  security_deposit_date: string | null;
  security_deposit_due_date: string | null;
  security_deposit_paid_date: string | null;
  handover_date: string | null;
  expected_return_date: string | null;
  contract_end_date: string | null;
  actual_return_date: string | null;
  possession_status: PossessionStatus | null;
  inspection_status: InspectionStatus | null;
  overstay_days_basis: number;
  overstay_days: number;
  is_overstay: boolean;
  has_collected_rent: boolean;
  deposit_collected: boolean;
  can_amend_dates: boolean;
  can_amend_actual_return_date: boolean;
  items: ContractDateItemRate[];
  date_amendment_history: ContractDateAmendmentHistoryEntry[];
  updated_demands?: number;
  skipped_collected_demands?: number;
};

export async function getContractDates(subscriptionId: number): Promise<ContractDatesSnapshot> {
  return apiFetch<ContractDatesSnapshot>(`/admin/contracts/${subscriptionId}/dates/`, { cache: "no-store" });
}

export async function amendContractDates(
  subscriptionId: number,
  payload: {
    rent_start_date?: string | null;
    collection_start_date?: string | null;
    security_deposit_date?: string | null;
    handover_date?: string | null;
    expected_return_date?: string | null;
    actual_return_date?: string | null;
    overstay_days_basis?: number;
    item_overstay_rates?: Array<{
      contract_item_id: number;
      overstay_daily_yield_percent: string | null;
    }>;
    reason: string;
    notes?: string;
  }
): Promise<ContractDatesSnapshot> {
  return apiFetch<ContractDatesSnapshot>(`/admin/contracts/${subscriptionId}/dates/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

// ---------- overstay / holdover per-item daily yield charge ----------

export type OverstayItemBreakdown = {
  contract_item_id: number | null;
  product_id: number;
  product_name: string;
  product_code: string;
  is_accessory: boolean;
  charge_mode: string;
  quantity: number;
  returned_quantity: number;
  billable_quantity: number;
  unit_base_price: string;
  total_base_price: string;
  monthly_yield_percent: string;
  monthly_amount: string;
  overstay_daily_yield_percent: string | null;
  daily_yield_percent: string;
  rate_source: "OVERRIDE" | "ITEM_DAILY_RATE" | "MONTHLY_YIELD_DERIVED";
  daily_rate_per_unit: string;
  daily_rate_line: string;
  item_effective_end_date: string | null;
  returned_part_days: number;
  overstay_days: number;
  overstay_amount: string;
};

export type OverstayChargeHistoryEntry = {
  id: number;
  transaction_number: string;
  amount: string;
  as_of_date: string | null;
  overstay_days: number | null;
  reason: string;
  transaction_date: string;
};

export type ContractOverstayPreview = {
  applicable: boolean;
  reason?: string;
  subscription_id?: number;
  plan_type?: string;
  status?: ContractStatus;
  contract_end_date?: string | null;
  effective_return_date?: string | null;
  as_of_source?: "EXPLICIT" | "ACTUAL_RETURN_DATE" | "TODAY";
  days_basis?: number;
  overstay_days?: number;
  is_overstay?: boolean;
  items?: OverstayItemBreakdown[];
  gross_overstay_amount?: string;
  already_charged_amount?: string;
  already_charged_through_date?: string | null;
  already_charged_transactions?: OverstayChargeHistoryEntry[];
  net_chargeable_amount?: string;
  deposit_collected?: string;
  deposit_deducted?: string;
  deposit_refundable_remaining?: string;
  suggested_deposit_deduction?: string;
  customer_shortfall?: string;
  projected_deposit_after?: string;
  can_charge?: boolean;
  blockers?: string[];
};

export type ChargeOverstayResult = {
  created: boolean;
  transaction_id: number;
  transaction_number: string;
  deducted_amount: string;
  shortfall_amount: string;
  bridge_result: {
    status: string;
    journal_entry_id?: number | null;
    entry_no?: string | null;
    reason?: string;
  };
  deposit_after: {
    collected_amount: string;
    deducted_amount: string;
    held_amount: string;
    refundable_amount: string;
  };
  preview: ContractOverstayPreview;
};

export async function getContractOverstayPreview(
  subscriptionId: number,
  params?: { as_of_date?: string; days_basis?: number }
): Promise<ContractOverstayPreview> {
  const qs = new URLSearchParams();
  if (params?.as_of_date) qs.set("as_of_date", params.as_of_date);
  if (params?.days_basis) qs.set("days_basis", String(params.days_basis));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<ContractOverstayPreview>(`/admin/contracts/${subscriptionId}/overstay/${suffix}`, {
    cache: "no-store",
  });
}

export async function chargeContractOverstay(
  subscriptionId: number,
  payload: {
    as_of_date?: string;
    days_basis?: number;
    item_rate_overrides?: Array<{
      contract_item_id: number;
      overstay_daily_yield_percent: string;
    }>;
    charge_amount?: string;
    reason?: string;
    idempotency_key?: string;
  }
): Promise<ChargeOverstayResult> {
  return apiFetch<ChargeOverstayResult>(`/admin/contracts/${subscriptionId}/overstay/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
