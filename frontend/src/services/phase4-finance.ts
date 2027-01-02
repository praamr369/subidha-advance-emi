import { apiFetch } from "@/lib/api";
import { prepareRentLeaseAccountingMapping } from "@/services/rent-lease-mapping-setup";

type Money = string;

export type FinanceFilter = {
  dateFrom?: string;
  dateTo?: string;
  paymentMethod?: string;
  contractType?: string;
  status?: string;
  branch?: number | string;
  customerId?: number | string;
  subscriptionId?: number | string;
};

function toQuery(params?: FinanceFilter): string {
  if (!params) return "";
  const search = new URLSearchParams();
  if (params.dateFrom) search.set("date_from", params.dateFrom);
  if (params.dateTo) search.set("date_to", params.dateTo);
  if (params.paymentMethod) search.set("payment_method", params.paymentMethod);
  if (params.contractType) search.set("contract_type", params.contractType);
  if (params.status) search.set("status", params.status);
  if (params.branch !== undefined && params.branch !== null && params.branch !== "") {
    search.set("branch", String(params.branch));
  }
  if (params.customerId !== undefined && params.customerId !== null && params.customerId !== "") search.set("customer_id", String(params.customerId));
  if (params.subscriptionId !== undefined && params.subscriptionId !== null && params.subscriptionId !== "") search.set("subscription_id", String(params.subscriptionId));
  const query = search.toString();
  return query ? `?${query}` : "";
}

export type AdminFinanceDashboardResponse = {
  filters_applied: Record<string, unknown>;
  cards: {
    today_total_collection: Money;
    today_cash_collection: Money;
    today_upi_collection: Money;
    today_bank_collection: Money;
    pending_dues: Money;
    overdue_payments: Money;
    advance_emi_collection: Money;
    rent_lease_monthly_collection: Money;
    rent_monthly_invoices_pending?: number;
    lease_monthly_invoices_pending?: number;
    rent_lease_overdue?: number;
    deposits_held?: Money;
    deposit_refunds_pending?: Money;
    deposit_deductions?: Money;
    rent_lease_income?: Money;
    upcoming_rent_lease_due_dates?: number;
    contracts_nearing_return_date?: number;
    return_inspections_pending?: number;
    waiver_loss_exposure: Money;
    direct_sale_revenue: Money;
    direct_sale_outstanding: Money;
    unreconciled_transactions: number;
    receipts_generated_today: number;
    invoices_pending: number;
  };
  payment_method_split_today: Array<{ payment_method: string; count: number; amount: Money }>;
  payment_method_split_range: Array<{ payment_method: string; count: number; amount: Money }>;
  overdue_aging: Array<{ bucket: string; count: number; amount: Money }>;
};

export type FinanceInvoiceRow = {
  id: number | string;
  invoice_no: string | null;
  invoice_date: string;
  status: string;
  document_type?: string;
  customer_id?: number | null;
  customer_name?: string;
  subscription_id?: number | null;
  subscription_number?: string | null;
  direct_sale_id?: number | null;
  direct_sale_no?: string | null;
  product_id?: number | null;
  product_name?: string | null;
  product_image?: string | null;
  line_items?: Array<{
    product_id?: number | null;
    product_name?: string | null;
    product_image?: string | null;
    description?: string;
    quantity?: string | number;
  }>;
  grand_total: Money;
  received_total: Money;
  balance_total: Money;
  billing_channel?: string;
  plan_type?: string;
  billing_period_start?: string;
  billing_period_end?: string;
  due_date?: string;
  demand_type?: string;
};

export type FinanceReceiptRow = {
  id: number | string;
  receipt_no: string | null;
  receipt_date: string;
  status: string;
  receipt_type?: string;
  amount: Money;
  customer_id: number | null;
  customer_name: string;
  subscription_id: number | null;
  subscription_number: string | null;
  plan_type?: string | null;
  invoice_id: number | null;
  invoice_no: string | null;
  direct_sale_id: number | null;
  direct_sale_no: string | null;
  payment_id: number | null;
  payment_method: string | null;
  reference_no: string;
  receipt_key?: string;
  pdf_url?: string | null;
};

export type AdminRentLeaseReceiptRow = {
  receipt_key: string;
  kind: string;
  number: string;
  amount: string;
  payment_date: string | null;
  payment_method: string;
  status: string;
  reference_no: string;
  subscription_id: number | null;
  subscription_number: string | null;
  customer_id: number | null;
  customer_name: string;
};

export type FinanceDocumentRow = {
  id: number;
  subscription_id: number;
  subscription_number: string | null;
  document_type: string;
  document_version: number;
  verification_status: string;
  generated_by: string | null;
  uploaded_by: string | null;
  generated_at: string;
  regeneration_reason: string;
  file_name: string;
  file_url: string | null;
};

export async function getAdminFinanceDashboard(params?: FinanceFilter) {
  return apiFetch<AdminFinanceDashboardResponse>(`/admin/finance/dashboard/${toQuery(params)}`);
}

export async function listAdminFinanceInvoices(params?: FinanceFilter) {
  return apiFetch<{ count: number; results: FinanceInvoiceRow[] }>(`/admin/invoices/${toQuery(params)}`);
}

export async function listAdminFinanceReceipts(params?: FinanceFilter) {
  return apiFetch<{ count: number; results: FinanceReceiptRow[] }>(`/admin/receipts/${toQuery(params)}`);
}

export async function listAdminFinanceDocuments(subscriptionId?: number | string) {
  const query = subscriptionId ? `?subscription=${subscriptionId}` : "";
  return apiFetch<{ count: number; results: FinanceDocumentRow[] }>(`/admin/documents/${query}`);
}

export type AdminDepositActionPosture = {
  can_collect?: boolean;
  can_deduct?: boolean;
  can_approve_refund?: boolean;
  can_record_refund?: boolean;
  disabled_reason?: string | null;
};

export type AdminDepositLatestTransaction = {
  transaction_id?: number;
  transaction_number?: string;
  source_reference?: string;
  transaction_type?: string;
  amount?: Money;
  reason?: string;
  reference_no?: string;
  payment_method?: string;
  payment_date?: string | null;
  finance_account_id?: number | null;
  finance_account_name?: string | null;
  status?: string;
  created_at?: string | null;
  bridge_posted?: boolean;
  posted_journal_entry_id?: number | null;
};

export type AdminDepositRow = AdminDepositActionPosture & {
  demand_id: number;
  reference_key: string;
  subscription_id: number;
  subscription_number: string | null;
  plan_type: string;
  customer_name: string;
  customer_phone?: string;
  product_name: string;
  deposit_amount: Money;
  collected_amount: Money;
  held_amount: Money;
  refundable_amount: Money;
  deducted_amount: Money;
  refunded_amount?: Money;
  refund_status?: string;
  status: string;
  due_date: string;
  latest_transaction?: AdminDepositLatestTransaction | null;
  settlement?: DepositSettlement | null;
};

/** Plain deposit statement: received − deductions = refund due; paid; still payable. */
export type DepositSettlement = {
  received: Money;
  deducted: Money;
  deductions: Array<{ transaction_number: string; amount: Money; reason: string; date: string | null }>;
  pending_refund_approvals?: Array<{ id: number; transaction_number: string; amount: Money; date: string | null }>;
  refund_due: Money;
  refund_approved: Money;
  refund_paid: Money;
  refund_balance: Money;
  status: "NOT_COLLECTED" | "HELD" | "REFUND_PENDING" | "SETTLED" | string;
};

export async function listAdminDepositRegister(subscriptionId?: number | string) {
  const query = subscriptionId ? `?subscription_id=${subscriptionId}` : "";
  return apiFetch<{ count: number; results: AdminDepositRow[] }>(`/admin/finance/deposits/${query}`);
}

export async function createAdminDepositDeduction(input: {
  subscription_id: number;
  amount: string | number;
  reason: string;
}) {
  return apiFetch<{ detail: string }>(`/admin/finance/deposits/deduct/`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function approveAdminDepositRefund(input: {
  subscription_id: number;
  amount: string | number;
}) {
  return apiFetch<{ detail: string; transaction_id: number }>(`/admin/finance/deposits/refund-approve/`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function recordAdminDepositRefund(input: {
  subscription_id: number;
  amount: string | number;
  approval_transaction_id?: number;
  finance_account_id?: number;
  payment_method?: string;
  payment_date?: string;
  reference_no?: string;
  idempotency_key?: string;
}) {
  return apiFetch<{
    detail: string;
    deposit_source_transaction_id?: number | null;
    deposit_source_reference?: string;
    deposit_source_type?: string;
  }>(`/admin/finance/deposits/refund/`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export type AdminRentLeaseAccountMappingPayload = {
  mapping: Record<string, unknown> | null;
  readiness?: {
    status?: string;
    reason?: string;
    collection_ready?: boolean;
    mapping_ready?: boolean;
    posting_bridge_ready?: boolean;
    posting_bridge_approved?: boolean;
    posting_mode?: string;
    message?: string | null;
    operator_action?: string | null;
    blockers?: string[];
    field_errors?: Record<string, string[]>;
    accounts?: Record<string, unknown>;
  };
  chart_accounts: Array<Record<string, unknown>>;
  finance_accounts: Array<Record<string, unknown>>;
  posting_boundary_note?: string;
  premade_setup_enabled?: boolean;
  setup_error?: string | null;
  /** True when every receipt / refund event is approved to journal automatically. */
  deposit_auto_posting?: { receipts: boolean; refunds: boolean };
};

export async function getAdminRentLeaseAccountMapping() {
  return apiFetch<AdminRentLeaseAccountMappingPayload>(`/admin/finance/account-mapping/`);
}

export async function saveAdminRentLeaseAccountMapping(input: Record<string, unknown>) {
  return apiFetch<{ detail: string; mapping_id: number } & AdminRentLeaseAccountMappingPayload>(`/admin/finance/account-mapping/`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function ensureAdminRentLeasePremadeAccountingSetup() {
  return prepareRentLeaseAccountingMapping();
}

export async function regenerateAdminDocument(documentId: number, reason = "") {
  return apiFetch<{
    detail: string;
    document: {
      id: number;
      document_type: string;
      document_version: number;
      file_url: string | null;
      regeneration_reason: string;
    };
  }>(`/admin/documents/${documentId}/regenerate/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function getAdminCustomerStatement(customerId: number | string, params?: FinanceFilter) {
  return apiFetch<{
    summary: Record<string, Money>;
    payments: Array<Record<string, unknown>>;
    receipts: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
  }>(`/admin/customer/${customerId}/statement/${toQuery(params)}`);
}

export async function getCustomerFinanceSummary() {
  return apiFetch<{
    customer_id: number;
    summary: Record<string, unknown>;
    payment_method_split: Array<{ payment_method: string; count: number; amount: Money }>;
    deposit_summary?: Array<Record<string, unknown>>;
  }>("/customer/finance/summary/");
}

export async function listCustomerInvoices() {
  return apiFetch<{ count: number; results: FinanceInvoiceRow[] }>("/customer/invoices/");
}

export async function listCustomerReceipts() {
  return apiFetch<{ count: number; results: FinanceReceiptRow[] }>("/customer/receipts/");
}

export async function listAdminRentLeaseReceipts(params?: { customerId?: number | string; subscriptionId?: number | string }) {
  const query = new URLSearchParams();
  if (params?.customerId) query.set("customer", String(params.customerId));
  if (params?.subscriptionId) query.set("subscription", String(params.subscriptionId));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return apiFetch<{ count?: number; results: AdminRentLeaseReceiptRow[] }>(`/admin/subscriptions/rent-lease-receipts/${suffix}`);
}

export async function listCustomerDocuments() {
  return apiFetch<{ count: number; results: FinanceDocumentRow[] }>("/customer/documents/");
}

export async function getCustomerAccountStatement() {
  return apiFetch<{
    summary: Record<string, Money>;
    payments: Array<Record<string, unknown>>;
    receipts: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
  }>("/customer/account-statement/");
}

export async function getCustomerPaymentSchedule() {
  return apiFetch<{ count?: number; results: Array<Record<string, unknown>> }>("/customer/payment-schedule/");
}

export async function getPartnerFinanceSummary() {
  return apiFetch<{ partner_id?: number; summary: Record<string, unknown> }>("/partner/finance/summary/");
}

export async function listPartnerLinkedCustomerPayments() {
  return apiFetch<{ count?: number; results: Array<Record<string, unknown>> }>("/partner/linked-customer-payments/");
}

export async function listPartnerReceipts() {
  return apiFetch<{ count?: number; results: Array<Record<string, unknown>> }>("/partner/receipts/");
}

export async function downloadInvoicePdf(invoiceId: number | string): Promise<void> {
  const { downloadAuthenticatedFile } = await import("@/lib/export/auth-download");
  await downloadAuthenticatedFile(
    `/customer/invoices/${invoiceId}/pdf/`,
    `Invoice-${invoiceId}.pdf`,
  );
}
