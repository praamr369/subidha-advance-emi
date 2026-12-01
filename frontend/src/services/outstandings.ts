import { apiFetch } from "@/lib/api";

export type OutstandingOperation =
  | "advance_emi"
  | "rent"
  | "lease"
  | "direct_sale"
  | "billing_invoice"
  | "legacy_receivable";

export type OutstandingState =
  | "all"
  | "overdue"
  | "due_today"
  | "upcoming"
  | "not_due";

export type OutstandingAgeBucket =
  | "all"
  | "current"
  | "1_7"
  | "8_15"
  | "16_30"
  | "31_60"
  | "60_plus";

export type PenaltyMode = "MANUAL_ONLY" | "FIXED" | "PERCENT" | "DAILY_FIXED";
export type CollectionIntervalUnit = "DAYS" | "MONTHS";

export type DirectSaleCollectionInstallmentItem = {
  id: number;
  installment_no: number;
  due_date: string;
  amount: string;
  paid_amount: string;
  balance_remaining: string;
  status: "PENDING" | "PARTIAL" | "PAID" | "SUPERSEDED" | string;
  paid_at: string | null;
  notes: string;
};

export type DirectSaleCollectionPlan = {
  installments_count: number;
  interval_value: number;
  interval_unit: CollectionIntervalUnit;
  total_installments?: number;
  paid_installments_count: number;
  pending_installments_count: number;
  next_installment_no: number | null;
  next_due_date?: string | null;
  next_due_amount: string | null;
  remaining_scheduled_total?: string;
  schedule_variance?: string;
  installments?: DirectSaleCollectionInstallmentItem[];
};

export type OutstandingPenaltyItem = {
  id: number;
  assessed_date: string | null;
  due_date_snapshot: string | null;
  amount: string;
  paid_amount: string;
  waived_amount: string;
  balance_remaining: string;
  status: string;
  reason: string;
  notes: string;
  waiver_reason: string;
  assessed_by_username: string | null;
  waived_by_username: string | null;
  finance_account_name: string | null;
  paid_at: string | null;
};

export type OutstandingPenaltySummary = {
  source_type: "DIRECT_SALE" | "LEGACY_RECEIVABLE";
  source_id: number;
  outstanding_due_date: string | null;
  effective_due_date: string | null;
  collection_schedule_notes: string;
  principal_balance: string;
  collection_plan?: DirectSaleCollectionPlan | null;
  penalty_config: {
    penalty_enabled: boolean;
    penalty_mode: PenaltyMode;
    penalty_rate_or_amount: string;
    penalty_grace_days: number;
    penalty_notes: string;
  };
  suggestion: {
    overdue_days: number;
    chargeable_days: number;
    grace_end_date: string | null;
    is_past_grace: boolean;
    suggested_amount: string;
  };
  penalty_totals: {
    assessed_total: string;
    paid_total: string;
    waived_total: string;
    outstanding_total: string;
  };
  penalties: OutstandingPenaltyItem[];
};

export type OutstandingRow = {
  id: string;
  operation_type: OutstandingOperation;
  source_type: string;
  source_id: number;
  customer_id: number | null;
  customer_name: string;
  customer_phone: string;
  contract_reference: string;
  document_no: string;
  product_summary: string;
  batch_code: string | null;
  lucky_number: string | null;
  due_date: string | null;
  scheduled_due_date?: string | null;
  is_due_date_scheduled?: boolean;
  collection_plan?: DirectSaleCollectionPlan | null;
  collection_schedule_notes?: string;
  penalty_enabled?: boolean;
  penalty_mode?: PenaltyMode;
  penalty_rate_or_amount?: string;
  penalty_grace_days?: number;
  penalty_notes?: string;
  penalty_assessed?: string;
  penalty_outstanding?: string;
  suggested_penalty_amount?: string;
  total_with_penalty?: string;
  original_amount: string;
  paid_amount: string;
  waived_amount: string;
  outstanding_amount: string;
  overdue_days: number;
  age_bucket: OutstandingAgeBucket;
  status: string;
  collection_allowed: boolean;
  detail_url: string;
  customer_url: string;
  payment_url: string;
  risk_flags: string[];
};

export type OutstandingSummary = {
  total_outstanding_amount: string;
  overdue_amount: string;
  due_today_amount: string;
  upcoming_amount: string;
  advance_emi_outstanding: string;
  rent_outstanding: string;
  lease_outstanding: string;
  direct_sale_outstanding: string;
  billing_invoice_outstanding: string;
  legacy_receivable_outstanding: string;
  total_penalty_outstanding?: string;
  overdue_count: number;
  direct_sale_overdue_count?: number;
  legacy_overdue_count?: number;
  serious_30_plus_count: number;
};

export type OutstandingListResponse = {
  count: number;
  page: number;
  page_size: number;
  results: OutstandingRow[];
  summary: OutstandingSummary;
};

export type OutstandingFilters = {
  state?: OutstandingState;
  operation?: "all" | OutstandingOperation;
  q?: string;
  customer?: string;
  from_date?: string;
  to_date?: string;
  age_bucket?: OutstandingAgeBucket;
  min_amount?: string;
  max_amount?: string;
  ordering?: string;
  page?: number;
  page_size?: number;
};

function buildQuery(params: OutstandingFilters = {}): string {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    search.set(key, String(value));
  });
  const query = search.toString();
  return query ? `?${query}` : "";
}

export function listOutstandings(
  params: OutstandingFilters = {}
): Promise<OutstandingListResponse> {
  return apiFetch(`/admin/outstandings/${buildQuery(params)}`);
}

export function outstandingsExportUrl(params: OutstandingFilters = {}): string {
  return `/api/v1/admin/outstandings/export.csv${buildQuery(params)}`;
}

export function getOutstandingPenaltySetup(
  sourceType: "DIRECT_SALE" | "LEGACY_RECEIVABLE",
  sourceId: number
): Promise<OutstandingPenaltySummary> {
  return apiFetch(`/admin/outstandings/${sourceType}/${sourceId}/penalty-setup/`);
}

export function saveOutstandingSchedulePenalty(
  sourceType: "DIRECT_SALE" | "LEGACY_RECEIVABLE",
  sourceId: number,
  payload: {
    outstanding_due_date?: string | null;
    collection_schedule_notes?: string;
    collection_installments_count?: number;
    collection_interval_value?: number;
    collection_interval_unit?: CollectionIntervalUnit;
    custom_installments?: Array<{ due_date: string; amount: string; notes?: string }>;
    penalty_enabled?: boolean;
    penalty_mode?: PenaltyMode;
    penalty_rate_or_amount?: string;
    penalty_grace_days?: number;
    penalty_notes?: string;
  }
): Promise<OutstandingPenaltySummary> {
  return apiFetch(`/admin/outstandings/${sourceType}/${sourceId}/penalty-setup/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function assessOutstandingPenalty(
  sourceType: "DIRECT_SALE" | "LEGACY_RECEIVABLE",
  sourceId: number,
  payload: {
    amount: string;
    assessed_date?: string;
    reason?: string;
    notes?: string;
    post_to_ledger?: boolean;
  }
): Promise<{ penalty_id: number; summary: OutstandingPenaltySummary }> {
  return apiFetch(`/admin/outstandings/${sourceType}/${sourceId}/assess-penalty/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function collectOutstandingPenalty(
  penaltyId: number,
  payload: {
    amount: string;
    finance_account_id: number;
    receipt_date?: string;
    payment_method?: string;
    reference_no?: string;
    notes?: string;
  }
): Promise<{ penalty_id: number; summary: OutstandingPenaltySummary }> {
  return apiFetch(`/admin/outstandings/penalties/${penaltyId}/collect/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function waiveOutstandingPenalty(
  penaltyId: number,
  payload: {
    amount?: string | null;
    waiver_reason?: string;
  }
): Promise<{ penalty_id: number; summary: OutstandingPenaltySummary }> {
  return apiFetch(`/admin/outstandings/penalties/${penaltyId}/waive/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function triggerOutstandingReminder(
  sourceType: "DIRECT_SALE" | "LEGACY_RECEIVABLE",
  sourceId: number,
  payload: {
    channel?: "INTERNAL" | "EMAIL" | "SMS" | "WHATSAPP";
    scheduled_for?: string | null;
    notes?: string;
  } = {}
): Promise<{ created: boolean; reminder: { id: number; reminder_type: string; status: string } }> {
  return apiFetch(`/admin/outstandings/${sourceType}/${sourceId}/remind/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
