import { apiFetch } from "@/lib/api";

type PaginatedResponse<T> = {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
};

type QueryValue = string | number | undefined | null;

function buildQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export type BillingInvoiceLine = {
  id?: number;
  product?: number | null;
  product_code?: string;
  inventory_item?: number | null;
  inventory_item_sku?: string;
  /** Resolved SKU / product code for display (additive API field). */
  display_sku?: string;
  /** Inventory tracking state separate from SKU (additive API field). */
  stock_tracking_label?: string;
  description: string;
  quantity: string;
  unit_price: string;
  discount_amount: string;
  taxable_value: string;
  gst_rate?: string | null;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  line_total: string;
  hsn_sac_code?: string;
  tax_profile_snapshot?: Record<string, unknown> | null;
};

export type DirectSaleLine = {
  id?: number;
  product: number;
  product_code?: string;
  inventory_item?: number | null;
  inventory_item_sku?: string;
  inventory_lot?: number | null;
  inventory_lot_code?: string;
  inventory_lot_vendor_name?: string;
  lot_code_snapshot?: string;
  lot_source_vendor_name?: string;
  description: string;
  quantity: string;
  unit_price: string;
  discount_amount: string;
  taxable_value: string;
  gst_rate?: string | null;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  line_total: string;
  product_code_snapshot?: string;
  sku_snapshot?: string;
  unit_of_measure_snapshot?: string;
  hsn_sac_code?: string;
  serial_number?: string;
  warranty_months?: number;
  warranty_card_number?: string;
  is_accessory?: boolean;
  parent_line?: number | null;
  parent_line_index?: number | null;
  create_purchase_requirement?: boolean;
  requirement_quantity?: string | null;
  requirement_note?: string;
  bundled_items?: Array<{
    id: number;
    name: string;
    code: string;
    type: string;
    quantity: string;
    is_price_included_in_parent: boolean;
    current_stock_qty?: string;
  }>;
};

export type DirectSale = {
  id: number;
  sale_no?: string | null;
  sale_date: string;
  financial_year: string;
  customer?: number | null;
  customer_name?: string | null;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  cash_counter?: number | null;
  cash_counter_code?: string | null;
  cash_counter_name?: string | null;
  status:
    | "DRAFT"
    | "CONFIRMED"
    | "DELIVERED"
    | "INVOICED"
    | "CANCELLED"
    | "CANCELLED_PRE_INVOICE"
    | "CANCELLED_AFTER_DELIVERY"
    | "REVERSED_POST_INVOICE"
    | "RETURNED"
    | "EXCHANGED_CLOSED"
    | "ARCHIVED"
    | string;
  tax_mode: "GST" | "NON_GST";
  tax_calculation_mode?: "NON_GST" | "GST_INCLUSIVE" | "GST_EXCLUSIVE";
  customer_gst_type?: "UNREGISTERED_CONSUMER" | "REGISTERED_BUSINESS";
  finance_account?: number | null;
  finance_account_name?: string | null;
  delivery_required: boolean;
  delivery_reference?: string;
  delivered_at?: string | null;
  confirmed_by?: number | null;
  confirmed_by_username?: string | null;
  confirmed_at?: string | null;
  invoiced_at?: string | null;
  subtotal: string;
  discount_total: string;
  taxable_total: string;
  tax_total: string;
  grand_total: string;
  received_total: string;
  balance_total: string;
  is_operationally_active?: boolean;
  is_collectible?: boolean;
  is_outstanding_visible?: boolean;
  is_dashboard_visible?: boolean;
  is_archived?: boolean;
  active_outstanding_amount?: string;
  historical_amount?: string;
  is_actionable?: boolean;
  is_history_only?: boolean;
  blocking_reason?: string | null;
  action_label?: string;
  customer_name_snapshot?: string;
  customer_phone_snapshot?: string;
  customer_snapshot_email?: string;
  customer_snapshot_billing_address_line1?: string;
  customer_snapshot_billing_address_line2?: string;
  customer_snapshot_city?: string;
  customer_snapshot_district?: string;
  customer_snapshot_state?: string;
  customer_snapshot_pincode?: string;
  customer_gstin?: string | null;
  customer_snapshot_place_of_supply?: string;
  delivery_snapshot_address_line1?: string;
  delivery_snapshot_address_line2?: string;
  delivery_snapshot_city?: string;
  delivery_snapshot_district?: string;
  delivery_snapshot_state?: string;
  delivery_snapshot_pincode?: string;
  van_number?: string;
  transport_boy_name?: string;
  transport_boy_phone?: string;
  van_fare?: string;
  transport_notes?: string;
  outstanding_due_date?: string | null;
  effective_due_date?: string | null;
  collection_installments_count?: number;
  collection_interval_value?: number;
  collection_interval_unit?: "DAYS" | "MONTHS";
  collection_schedule_notes?: string;
  penalty_enabled?: boolean;
  penalty_mode?: "MANUAL_ONLY" | "FIXED" | "PERCENT" | "DAILY_FIXED";
  penalty_rate_or_amount?: string;
  penalty_grace_days?: number;
  penalty_notes?: string;
  penalty_summary?: import("@/services/outstandings").OutstandingPenaltySummary;
  notes?: string;
  terms?: string;
  billing_invoice_id?: number | null;
  billing_invoice_no?: string | null;
  billing_invoice_status?: string | null;
  delivery_status?: string;
  delivery_display?: string;
  delivery_request_id?: number | null;
  requirement_count?: number;
  operational_state?: string;
  next_actions?: string[];
  blocking_reasons?: string[];
  payment_state?: string;
  inventory_state?: string;
  collection_state?: string;
  active_receipt_total?: string;
  void_receipt_total?: string;
  receipt_status?: string;
  authorized_signature?: string | null;
  payment_method_display?: string | null;
  payment_reference_display?: string | null;
  can_add_post_delivery_item?: boolean;
  authorized_signed_at?: string | null;
  customer_signature?: string | null;
  customer_signed_at?: string | null;
  signature_metadata?: Record<string, any>;
  lines: DirectSaleLine[];
};

export type DirectSalePayload = {
  sale_date: string;
  customer?: number | null;
  branch?: number | null;
  cash_counter?: number | null;
  tax_mode?: "GST" | "NON_GST";
  tax_calculation_mode?: "NON_GST" | "GST_INCLUSIVE" | "GST_EXCLUSIVE";
  customer_gst_type?: "UNREGISTERED_CONSUMER" | "REGISTERED_BUSINESS";
  finance_account?: number | null;
  delivery_required?: boolean;
  delivery_reference?: string;
  subtotal: string;
  discount_total: string;
  taxable_total: string;
  tax_total: string;
  grand_total: string;
  received_total: string;
  balance_total: string;
  customer_name_snapshot?: string;
  customer_phone_snapshot?: string;
  customer_snapshot_email?: string;
  customer_snapshot_billing_address_line1?: string;
  customer_snapshot_billing_address_line2?: string;
  customer_snapshot_city?: string;
  customer_snapshot_district?: string;
  customer_snapshot_state?: string;
  customer_snapshot_pincode?: string;
  customer_gstin?: string | null;
  customer_snapshot_place_of_supply?: string;
  delivery_snapshot_address_line1?: string;
  delivery_snapshot_address_line2?: string;
  delivery_snapshot_city?: string;
  delivery_snapshot_district?: string;
  delivery_snapshot_state?: string;
  delivery_snapshot_pincode?: string;
  customer_mode?: "EXISTING" | "NEW" | "WALK_IN";
  walkin_create_customer_profile?: boolean;
  new_customer_name?: string;
  new_customer_phone?: string;
  new_customer_email?: string;
  new_customer_billing_address_line1?: string;
  new_customer_billing_address_line2?: string;
  new_customer_city?: string;
  new_customer_district?: string;
  new_customer_state?: string;
  new_customer_pincode?: string;
  new_customer_gstin?: string;
  new_customer_type?: "UNREGISTERED_CONSUMER" | "REGISTERED_BUSINESS";
  van_number?: string;
  transport_boy_name?: string;
  transport_boy_phone?: string;
  van_fare?: string;
  transport_notes?: string;
  outstanding_due_date?: string | null;
  effective_due_date?: string | null;
  collection_installments_count?: number;
  collection_interval_value?: number;
  collection_interval_unit?: "DAYS" | "MONTHS";
  collection_schedule_notes?: string;
  penalty_enabled?: boolean;
  penalty_mode?: "MANUAL_ONLY" | "FIXED" | "PERCENT" | "DAILY_FIXED";
  penalty_rate_or_amount?: string;
  penalty_grace_days?: number;
  penalty_notes?: string;
  penalty_summary?: import("@/services/outstandings").OutstandingPenaltySummary;
  notes?: string;
  terms?: string;
  payment_method?: string;
  payment_reference?: string;
  lines: DirectSaleLine[];
};

export type DirectSaleCollectionPayload = {
  amount: string;
  receipt_date?: string;
  payment_method?: string;
  finance_account_id?: number;
  branch_id?: number;
  cash_counter_id?: number;
  reference_no?: string;
  notes?: string;
};

export type PostDeliveryItemPayload = {
  product_id: number;
  quantity: string | number;
  unit_price?: string | null;
  discount_amount?: string;
  description?: string;
  is_accessory?: boolean | null;
  parent_line_id?: number | null;
  deduct_stock?: boolean;
  reason?: string;
  add_date?: string;
  idempotency_key?: string;
};

export type PostDeliveryItemResponse = {
  updated: boolean;
  direct_sale: DirectSale | null;
  invoice: BillingInvoice | null;
  debit_note: unknown;
  stock_created_count: number;
  message: string;
};

export type DirectSaleCollectionResponse = {
  created: boolean;
  direct_sale: DirectSale;
  invoice: BillingInvoice;
  receipt: ReceiptDocument;
  outstanding_before: string;
  outstanding_after: string;
};

export type OperationalCancellationPayload = {
  reason: string;
  internal_note?: string;
  confirm: boolean;
  reversal_policy?: "NONE" | "REVERSE_RECEIPTS" | "CREATE_CREDIT_NOTE" | "MANUAL_SETTLEMENT";
  force_after_activation?: boolean;
};

export type OperationalCancellationResponse<T> = {
  updated: boolean;
  result: {
    source_type: string;
    source_id: number;
    previous_status: string;
    new_status: string;
    cancellation_id?: number | null;
    reversal_reference?: string | null;
    blocked_reason?: string;
    next_required_action?: string;
  };
} & T;

export type BillingInvoice = {
  id: number;
  document_no?: string | null;
  invoice_date: string;
  financial_year: string;
  document_type?: "INVOICE" | "PROFORMA" | "DEMAND_NOTE";
  customer?: number | null;
  customer_name?: string | null;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  subscription?: number | null;
  direct_sale?: number | null;
  direct_sale_no?: string | null;
  billing_channel: string;
  source_type?: string;
  source_reference?: string;
  tax_mode: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED" | "VOID" | "REVERSED" | "CREDITED_FULLY" | string;
  finance_account?: number | null;
  finance_account_name?: string | null;
  subtotal: string;
  discount_total: string;
  taxable_total: string;
  tax_total: string;
  grand_total: string;
  received_total: string;
  balance_total: string;
  customer_name_snapshot?: string;
  customer_phone_snapshot?: string;
  customer_gstin?: string | null;
  notes?: string;
  terms?: string;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  operational_state?: string | null;
  next_actions?: string[];
  blocking_reasons?: string[];
  active_receipt_total?: string;
  void_receipt_total?: string;
  delivery_summary?: InvoiceDeliverySummary | null;
  authorized_signature?: string | null;
  authorized_signed_at?: string | null;
  customer_signature?: string | null;
  customer_signed_at?: string | null;
  payment_method_display?: string | null;
  payment_reference?: string | null;
  can_add_post_delivery_item?: boolean;
  lines: BillingInvoiceLine[];
};

export type InvoiceDeliveryStatus =
  | "NOT_REQUIRED"
  | "PENDING_DELIVERY"
  | "PARTIALLY_DELIVERED"
  | "DELIVERED"
  | "RETURNED"
  | "CANCELLED"
  | "BLOCKED";

export type InvoiceDeliverySummary = {
  delivery_status: InvoiceDeliveryStatus;
  delivery_display?: string | null;
  delivery_required?: boolean;
  delivery_id?: number | null;
  stock_status?: string | null;
  blockers: string[];
  can_create_delivery?: boolean;
  can_confirm_delivery?: boolean;
  delivery_workflow?: string;
  source_type?: string;
};

export type InvoiceDeliveryReadiness = InvoiceDeliverySummary & {
  invoice_id: number;
  invoice_no?: string | null;
  invoice_status?: string;
  source_id?: number | null;
  source_reference?: string | null;
  stock_location?: string | null;
  linked_delivery?: {
    kind: string;
    id: number;
    reference?: string | null;
    service_desk_status?: string | null;
    status: InvoiceDeliveryStatus;
  } | null;
  already_delivered_quantity?: string;
  remaining_quantity?: string;
  created?: boolean;
  confirmed?: boolean;
};

export type CreateInvoiceDeliveryPayload = {
  delivery_reference?: string;
  scheduled_date?: string;
  receiver_name?: string;
  receiver_phone?: string;
  delivery_address_snapshot?: string;
  notes?: string;
};

export type BillingNoteLine = {
  id?: number;
  inventory_item?: number | null;
  inventory_item_sku?: string;
  inventory_lot?: number | null;
  inventory_lot_code?: string;
  inventory_lot_vendor_name?: string;
  lot_code_snapshot?: string;
  lot_source_vendor_name?: string;
  description: string;
  quantity: string;
  taxable_value: string;
  tax_amount: string;
  line_total: string;
};

export type BillingCreditNote = {
  id: number;
  note_no?: string | null;
  note_date: string;
  original_invoice: number;
  original_invoice_no?: string | null;
  // Customer via the original invoice (debit notes send it; credit notes may not yet).
  customer_id?: number | null;
  reason?: string;
  stock_effect: boolean;
  taxable_adjustment: string;
  tax_adjustment: string;
  total_adjustment: string;
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED" | "VOID";
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  lines: BillingNoteLine[];
};

export type BillingDebitNote = BillingCreditNote;

export type ReceiptDocument = {
  id: number;
  receipt_no?: string | null;
  receipt_type: "RETAIL_RECEIPT" | "EMI_PAYMENT_RECEIPT";
  status: "DRAFT" | "APPROVED" | "POSTED" | "CANCELLED" | "VOID";
  receipt_date: string;
  branch?: number | null;
  branch_code?: string | null;
  branch_name?: string | null;
  cash_counter?: number | null;
  cash_counter_code?: string | null;
  cash_counter_name?: string | null;
  finance_account?: number | null;
  finance_account_name?: string | null;
  billing_invoice?: number | null;
  direct_sale?: number | null;
  direct_sale_no?: string | null;
  customer?: number | null;
  subscription?: number | null;
  payment?: number | null;
  source_type?: string;
  source_reference?: string;
  amount: string;
  customer_name_snapshot?: string;
  customer_phone_snapshot?: string;
  notes?: string;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
};

export type BillingInstallmentMirror = {
  id: number;
  billing_profile: number;
  subscription_id: number;
  customer_id: number;
  product_id: number;
  emi: number;
  month_no: number;
  due_date: string;
  amount: string;
  status_snapshot: string;
  paid_amount_snapshot: string;
  waived_amount_snapshot: string;
  outstanding_amount_snapshot: string;
  payment_count_snapshot: number;
  last_payment_date?: string | null;
};

export type BillingSyncEvent = {
  id: number;
  billing_profile: number;
  source_model: string;
  source_id: string;
  event_type: string;
  status: "SYNCED" | "SKIPPED" | "FAILED";
  idempotency_key?: string | null;
  payload: Record<string, unknown>;
  synced_at: string;
  performed_by?: number | null;
  performed_by_username?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type BillingProfile = {
  id: number;
  subscription: number;
  customer: number;
  customer_name?: string;
  product: number;
  product_name?: string;
  product_code?: string;
  activation_state: "PENDING_DELIVERY" | "READY" | "ACTIVE" | "RETURN_HOLD" | "COMPLETED" | "CANCELLED";
  activation_state_label?: string;
  delivery_gate_required: boolean;
  delivery_gate_status: string;
  invoice_eligible: boolean;
  contract_reference_snapshot?: string;
  contract_start_date: string;
  tenure_months: number;
  contract_total: string;
  monthly_amount: string;
  paid_amount_snapshot: string;
  waived_amount_snapshot: string;
  remaining_amount_snapshot: string;
  next_due_date?: string | null;
  next_due_amount: string;
  product_code_snapshot?: string;
  product_name_snapshot?: string;
  activated_at?: string | null;
  last_synced_at: string;
  last_synced_event?: string;
  latest_sync_event?: BillingSyncEvent | null;
  installments: BillingInstallmentMirror[];
};

export type BillingDailyBookRow = {
  invoice_id: number;
  document_no?: string | null;
  invoice_date: string;
  customer_name?: string | null;
  billing_channel: string;
  tax_mode: string;
  grand_total: string;
  tax_total: string;
  journal_entry_id: number;
  journal_entry_no: string;
};

export type BillingCashBookRow = {
  finance_account_id: number;
  finance_account_name: string;
  kind: string;
  journal_entry_id: number;
  entry_no: string;
  entry_date: string;
  memo?: string | null;
  source_model?: string | null;
  source_id?: string | null;
  description?: string | null;
  debit_amount: string;
  credit_amount: string;
};

export type BillingDailyBookReport = {
  start_date: string | null;
  end_date: string | null;
  rows: BillingDailyBookRow[];
};

export type BillingCashBookReport = {
  start_date: string | null;
  end_date: string | null;
  finance_account_kinds: string[];
  rows: BillingCashBookRow[];
};

export function listBillingInvoices(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<BillingInvoice>>(`/billing/invoices/${buildQuery(params)}`);
}

export function getBillingInvoice(id: number | string) {
  return apiFetch<BillingInvoice>(`/billing/invoices/${id}/`);
}

export function getInvoiceDeliveryReadiness(id: number | string) {
  return apiFetch<InvoiceDeliveryReadiness>(`/billing/invoices/${id}/delivery-readiness/`);
}

export function createDeliveryFromInvoice(
  id: number | string,
  payload: CreateInvoiceDeliveryPayload = {}
) {
  return apiFetch<InvoiceDeliveryReadiness>(`/billing/invoices/${id}/create-delivery/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function confirmInvoiceDelivery(id: number | string) {
  return apiFetch<InvoiceDeliveryReadiness>(`/billing/invoices/${id}/confirm-delivery/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function listDirectSales(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<DirectSale>>(`/billing/direct-sales/${buildQuery(params)}`);
}

export function getDirectSale(id: number | string) {
  return apiFetch<DirectSale>(`/billing/direct-sales/${id}/`);
}

export function createDirectSale(payload: DirectSalePayload, options: { idempotencyKey?: string } = {}) {
  return apiFetch<DirectSale>("/billing/direct-sales/", {
    method: "POST",
    headers: options.idempotencyKey
      ? { "Idempotency-Key": options.idempotencyKey }
      : undefined,
    body: JSON.stringify(payload),
  });
}

export function updateDirectSale(id: number, payload: Partial<DirectSalePayload>) {
  return apiFetch<DirectSale>(`/billing/direct-sales/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function confirmDirectSale(id: number) {
  return apiFetch<{ updated: boolean; direct_sale: DirectSale }>(
    `/billing/direct-sales/${id}/confirm/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function markDirectSaleDelivered(id: number, delivery_reference = "") {
  return apiFetch<{ updated: boolean; direct_sale: DirectSale }>(
    `/billing/direct-sales/${id}/mark-delivered/`,
    {
      method: "POST",
      body: JSON.stringify({ delivery_reference }),
    }
  );
}

export function finalizeDirectSaleInvoice(id: number) {
  return apiFetch<{ updated: boolean; direct_sale: DirectSale }>(`/billing/direct-sales/${id}/finalize-invoice/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function adminFinalizeDirectSaleInvoice(id: number) {
  return apiFetch<{
    updated: boolean;
    sale_id: number;
    sale_number?: string | null;
    invoice_id?: number | null;
    invoice_number?: string | null;
    status?: string;
    balance_total?: string;
    operational_state?: string;
    next_actions?: string[];
    blocking_reasons?: string[];
    delivery_display?: string;
    requirement_count?: number;
    direct_sale: DirectSale;
  }>(
    `/admin/billing/direct-sales/${id}/finalize-invoice/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function collectDirectSalePayment(
  id: number,
  payload: DirectSaleCollectionPayload
) {
  return apiFetch<DirectSaleCollectionResponse>(`/billing/direct-sales/${id}/collect/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function cancelDirectSale(id: number, payload: OperationalCancellationPayload) {
  return apiFetch<OperationalCancellationResponse<{ direct_sale: DirectSale }>>(
    `/billing/direct-sales/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function approveBillingInvoice(id: number) {
  return apiFetch<{ updated: boolean; invoice: BillingInvoice }>(
    `/billing/invoices/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postBillingInvoice(id: number) {
  return apiFetch<{ updated: boolean; invoice: BillingInvoice }>(
    `/billing/invoices/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function cancelBillingInvoice(id: number, payload: OperationalCancellationPayload) {
  return apiFetch<OperationalCancellationResponse<{ invoice: BillingInvoice }>>(
    `/billing/invoices/${id}/cancel/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function addPostDeliveryItemToDirectSale(id: number, payload: PostDeliveryItemPayload) {
  return apiFetch<PostDeliveryItemResponse>(
    `/billing/direct-sales/${id}/add-post-delivery-item/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function addPostDeliveryItemToInvoice(id: number, payload: PostDeliveryItemPayload) {
  return apiFetch<PostDeliveryItemResponse>(
    `/billing/invoices/${id}/add-post-delivery-item/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function listBillingCreditNotes(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<BillingCreditNote>>(
    `/billing/credit-notes/${buildQuery(params)}`
  );
}

export function approveBillingCreditNote(id: number) {
  return apiFetch<{ updated: boolean; credit_note: BillingCreditNote }>(
    `/billing/credit-notes/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postBillingCreditNote(id: number) {
  return apiFetch<{ updated: boolean; credit_note: BillingCreditNote }>(
    `/billing/credit-notes/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export type CreditNoteApplicationResult = {
  message: string;
  application: {
    id: number;
    credit_note_id: number;
    credit_note_no: string | null;
    invoice_id: number;
    invoice_no: string | null;
    amount: string;
    applied_date: string;
    journal_entry_id: number | null;
  };
};

export type CreditNoteAvailableBalance = {
  credit_note_id: number;
  available_balance: string;
  applications: Array<{
    id: number;
    invoice_id: number;
    invoice_no: string | null;
    amount: string;
    applied_date: string;
    applied_by: string | null;
  }>;
};

export type ApplicableCreditNote = {
  id: number;
  note_no: string | null;
  note_date: string;
  total_adjustment: string;
  available_balance: string;
  original_invoice_no: string | null;
};

export type InvoiceApplicableCreditNotes = {
  invoice_id: number;
  outstanding: string;
  credit_notes: ApplicableCreditNote[];
};

export function applyCreditNoteToInvoice(payload: {
  credit_note_id: number;
  invoice_id: number;
  amount: string | number;
  notes?: string;
}) {
  return apiFetch<CreditNoteApplicationResult>(
    `/billing/credit-note-applications/apply/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export function getCreditNoteAvailableBalance(id: number) {
  return apiFetch<CreditNoteAvailableBalance>(
    `/billing/credit-notes/${id}/available-balance/`
  );
}

export function getInvoiceApplicableCreditNotes(invoiceId: number) {
  return apiFetch<InvoiceApplicableCreditNotes>(
    `/billing/invoices/${invoiceId}/applicable-credit-notes/`
  );
}

export function listBillingDebitNotes(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<BillingDebitNote>>(
    `/billing/debit-notes/${buildQuery(params)}`
  );
}

export function approveBillingDebitNote(id: number) {
  return apiFetch<{ updated: boolean; debit_note: BillingDebitNote }>(
    `/billing/debit-notes/${id}/approve/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function postBillingDebitNote(id: number) {
  return apiFetch<{ updated: boolean; debit_note: BillingDebitNote }>(
    `/billing/debit-notes/${id}/post/`,
    {
      method: "POST",
      body: JSON.stringify({}),
    }
  );
}

export function listReceiptDocuments(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<ReceiptDocument>>(`/billing/receipts/${buildQuery(params)}`);
}

export function listBillingProfiles(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<BillingProfile>>(`/billing/profiles/${buildQuery(params)}`);
}

export function listBillingInstallments(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<BillingInstallmentMirror>>(
    `/billing/installments/${buildQuery(params)}`
  );
}

export function listBillingSyncEvents(params: Record<string, QueryValue> = {}) {
  return apiFetch<PaginatedResponse<BillingSyncEvent>>(`/billing/sync-events/${buildQuery(params)}`);
}

export function syncBillingProfile(id: number) {
  return apiFetch<{
    updated: boolean;
    event_created: boolean;
    billing_profile: BillingProfile;
    billing_sync_event_id: number;
  }>(`/billing/profiles/${id}/sync/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function syncBillingPayment(paymentId: number) {
  return apiFetch<{
    created: boolean;
    billing_profile: BillingProfile;
    billing_sync_event_id: number;
  }>(`/billing/payments/${paymentId}/sync/`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function generateEmiReceipt(paymentId: number, financeAccountId: number) {
  return apiFetch<{ created: boolean; receipt: ReceiptDocument }>(
    `/billing/receipts/emi-payment/${paymentId}/generate/`,
    {
      method: "POST",
      body: JSON.stringify({ finance_account_id: financeAccountId }),
    }
  );
}

export function voidReceiptDocument(id: number, reason: string) {
  return apiFetch<{ updated: boolean; receipt: ReceiptDocument }>(`/billing/receipts/${id}/void/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export function reverseReceiptDocument(id: number, payload: { reason: string }) {
  return apiFetch<{ updated: boolean; receipt: ReceiptDocument }>(`/billing/receipts/${id}/reverse/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getBillingDailyBook(params: Record<string, QueryValue> = {}) {
  return apiFetch<BillingDailyBookReport>(`/billing/dailybook/${buildQuery(params)}`);
}

export function getBillingCashBook(params: Record<string, QueryValue> = {}) {
  return apiFetch<BillingCashBookReport>(`/billing/cashbook/${buildQuery(params)}`);
}

export type DirectSaleSigningPayload = {
  success: boolean;
  direct_sale_id: number;
  sale_no: string;
  billing_invoice_no: string;
  sale_date: string;
  customer_name: string;
  customer_phone?: string;
  tax_mode?: string;
  grand_total: string;
  received_total: string;
  balance_total: string;
  token: string;
  signing_path: string;
  signing_url?: string;
  customer_signing_path?: string;
  customer_signing_url?: string;
  authorized_signing_path?: string;
  authorized_signing_url?: string;
  can_recall?: boolean;
  signature_history?: Array<{
    index: number;
    signer_type: string;
    signer_name: string;
    signed_at: string;
    file_url?: string;
    has_data?: boolean;
  }>;
  has_signature: boolean;
  authorized_signed: boolean;
  authorized_signed_at?: string | null;
  customer_signed: boolean;
  customer_signed_at?: string | null;
  authorized_signature?: string | null;
  customer_signature?: string | null;
  lines?: Array<{
    id?: number;
    description: string;
    quantity: string;
    unit_price: string;
    line_total: string;
  }>;
};

export async function getDirectSaleSigningLink(saleId: number | string): Promise<DirectSaleSigningPayload> {
  return apiFetch<DirectSaleSigningPayload>(`/billing/direct-sales/${saleId}/signing-link/`);
}

export async function signDirectSale(
  saleId: number | string,
  payload: {
    signature_data?: string;
    signer_type?: "AUTHORIZED" | "CUSTOMER" | "BOTH";
    signer_name?: string;
  }
): Promise<DirectSaleSigningPayload> {
  return apiFetch<DirectSaleSigningPayload>(`/billing/direct-sales/${saleId}/sign/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function recallDirectSaleSignature(
  saleId: number | string,
  payload: {
    action: "assign_to_customer" | "copy_to_customer" | "swap" | "restore_from_history";
    history_index?: number;
    target_role?: "CUSTOMER" | "AUTHORIZED";
  }
): Promise<DirectSaleSigningPayload> {
  return apiFetch<DirectSaleSigningPayload>(`/billing/direct-sales/${saleId}/recall-signature/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getPublicDirectSaleSigningSummary(token: string): Promise<DirectSaleSigningPayload> {
  return apiFetch<DirectSaleSigningPayload>(`/public/direct-sales/sign/${encodeURIComponent(token)}/`);
}

export async function submitPublicDirectSaleSignature(
  token: string,
  payload: {
    signature_data?: string;
    signer_type?: "AUTHORIZED" | "CUSTOMER" | "BOTH";
    signer_name?: string;
  }
): Promise<{ success: boolean; message: string; details?: any }> {
  return apiFetch<{ success: boolean; message: string; details?: any }>(
    `/public/direct-sales/sign/${encodeURIComponent(token)}/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

