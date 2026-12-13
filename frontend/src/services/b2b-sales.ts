import { apiFetch } from "@/lib/api";

export type B2BTransactionKind = "WHOLESALE_SALE" | "VENDOR_TRANSFER";
export type B2BBuyerType = "REGISTERED_VENDOR" | "WALKIN_UNREGISTERED";
export type B2BPartyMode = "EXISTING" | "NEW" | "WALK_IN";
export type B2BVendorSaleStatus = "DRAFT" | "CONFIRMED" | "POSTED" | "CANCELLED";
export type B2BTaxMode = "GST" | "NON_GST";
export type B2BTaxCalculationMode = "NON_GST" | "GST_EXCLUSIVE" | "GST_INCLUSIVE";
export type B2BPaymentKind = "RECEIPT" | "PAYABLE_OFFSET";

export interface B2BChannelLedgerAccount {
  channel: string;
  label: string;
  purpose: string | null;
  chart_account_id: number | null;
  code: string;
  name: string;
  account_type: string;
}

export interface B2BStockMovementRow {
  id: number;
  movement_date: string;
  movement_type: string;
  quantity_in: string;
  quantity_out: string;
  sku: string;
  product_name: string;
  stock_location_name: string;
  reference_model: string;
  notes: string;
}

export interface B2BVendorSaleLine {
  id: number;
  product: number;
  inventory_item: number | null;
  item_type_snapshot: string;
  product_code_snapshot: string;
  sku_snapshot: string;
  unit_of_measure_snapshot: string;
  hsn_sac_code: string;
  description: string;
  quantity: string;
  retail_price_snapshot: string;
  wholesale_price_snapshot: string;
  cost_price_snapshot?: string;
  cost_source?: string;
  unit_price: string;
  discount_amount: string;
  taxable_value: string;
  gst_rate: string | null;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  line_total: string;
  cogs_total?: string;
  gross_profit?: string;
}

export interface B2BVendorSalePayment {
  id: number;
  receipt_no: string;
  b2b_sale: number;
  vendor: number | null;
  payment_date: string;
  payment_kind: B2BPaymentKind;
  finance_account: number | null;
  finance_account_name: string | null;
  payment_method: string;
  reference_no: string;
  amount: string;
  status: "POSTED" | "VOID";
  notes: string;
  posted_journal_entry: number | null;
  journal_entry_no: string | null;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

export interface B2BVendorSale {
  id: number;
  bill_no: string | null;
  sale_date: string;
  due_date: string | null;
  financial_year: string;
  vendor: number | null;
  buyer_type: B2BBuyerType;
  branch: number | null;
  branch_name: string | null;
  stock_location: number | null;
  stock_location_name: string | null;
  transaction_kind: B2BTransactionKind;
  status: B2BVendorSaleStatus;
  tax_mode: B2BTaxMode;
  tax_calculation_mode: B2BTaxCalculationMode;
  subtotal: string;
  discount_total: string;
  taxable_total: string;
  cgst_total: string;
  sgst_total: string;
  igst_total: string;
  tax_total: string;
  grand_total: string;
  cogs_total?: string;
  gross_profit?: string;
  received_total: string;
  balance_total: string;
  vendor_name_snapshot: string;
  vendor_code_snapshot: string;
  vendor_phone_snapshot: string;
  vendor_gstin_snapshot: string;
  vendor_address_snapshot: string;
  vendor_state_code_snapshot: string;
  place_of_supply_state_code: string;
  tax_profile_snapshot: Record<string, unknown> | null;
  reference_no: string;
  notes: string;
  terms: string;
  posted_journal_entry: number | null;
  journal_entry_no: string | null;
  cogs_journal_entry?: number | null;
  cogs_journal_entry_no?: string | null;
  revenue_account?: { code: string; name: string } | null;
  stock_movements?: B2BStockMovementRow[];
  posted_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string;
  created_at: string;
  updated_at: string;
  lines: B2BVendorSaleLine[];
  payments: B2BVendorSalePayment[];
}

export interface B2BVendorSaleListResponse {
  count?: number;
  results?: B2BVendorSale[];
}

export interface B2BVendorSaleSummary {
  total_count: number;
  draft_count: number;
  posted_count: number;
  gst_count: number;
  non_gst_count: number;
  wholesale_sale_count: number;
  vendor_transfer_count: number;
  registered_count?: number;
  walkin_count?: number;
  total_billed: string;
  total_taxable: string;
  total_tax: string;
  total_cogs?: string;
  total_profit?: string;
  total_received: string;
  total_balance: string;
  channel_ledger_accounts?: B2BChannelLedgerAccount[];
}

export interface B2BVendorSaleLineInput {
  product_id: number;
  description?: string;
  quantity: string | number;
  unit_price?: string | number;
  discount_amount?: string | number;
  gst_rate?: string | number | null;
  hsn_sac_code?: string;
}

export interface B2BVendorSaleCreatePayload {
  party_mode?: B2BPartyMode;
  buyer_type?: B2BBuyerType;
  vendor_id?: number | null;
  walkin_create_vendor_profile?: boolean;
  buyer_name?: string;
  buyer_phone?: string;
  buyer_gstin?: string;
  buyer_address?: string;
  buyer_state_code?: string;
  new_vendor_name?: string;
  new_vendor_phone?: string;
  new_vendor_email?: string;
  new_vendor_gstin?: string;
  new_vendor_address?: string;
  new_vendor_state_code?: string;
  new_vendor_state_name?: string;
  sale_date: string;
  due_date?: string | null;
  stock_location?: number | null;
  transaction_kind: B2BTransactionKind;
  tax_mode: B2BTaxMode;
  tax_calculation_mode: B2BTaxCalculationMode;
  place_of_supply_state_code?: string;
  reference_no?: string;
  notes?: string;
  terms?: string;
  auto_post?: boolean;
  allow_negative_stock?: boolean;
  initial_payment?: {
    amount: string | number;
    payment_date?: string;
    payment_kind?: B2BPaymentKind;
    finance_account_id?: number | null;
    payment_method?: string;
    reference_no?: string;
    notes?: string;
  } | null;
  lines: B2BVendorSaleLineInput[];
}

export async function listB2bVendorSales(params?: {
  vendor?: number | string;
  buyer_type?: string;
  status?: string;
  tax_mode?: string;
  transaction_kind?: string;
  search?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}): Promise<B2BVendorSaleListResponse | B2BVendorSale[]> {
  const qs = new URLSearchParams();
  if (params?.vendor) qs.set("vendor", String(params.vendor));
  if (params?.buyer_type) qs.set("buyer_type", params.buyer_type);
  if (params?.status) qs.set("status", params.status);
  if (params?.tax_mode) qs.set("tax_mode", params.tax_mode);
  if (params?.transaction_kind) qs.set("transaction_kind", params.transaction_kind);
  if (params?.search) qs.set("search", params.search);
  if (params?.date_from) qs.set("date_from", params.date_from);
  if (params?.date_to) qs.set("date_to", params.date_to);
  if (params?.page) qs.set("page", String(params.page));
  if (params?.page_size) qs.set("page_size", String(params.page_size));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<B2BVendorSaleListResponse | B2BVendorSale[]>(`/billing/b2b-sales/${suffix}`);
}

export async function getB2bVendorSale(id: number | string): Promise<B2BVendorSale> {
  return apiFetch<B2BVendorSale>(`/billing/b2b-sales/${id}/`);
}

export async function getB2bVendorSalesSummary(): Promise<B2BVendorSaleSummary> {
  return apiFetch<B2BVendorSaleSummary>("/billing/b2b-sales/summary/");
}

export async function createB2bVendorSale(payload: B2BVendorSaleCreatePayload): Promise<B2BVendorSale> {
  return apiFetch<B2BVendorSale>("/billing/b2b-sales/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateB2bVendorSale(
  id: number | string,
  payload: Partial<B2BVendorSaleCreatePayload>
): Promise<B2BVendorSale> {
  return apiFetch<B2BVendorSale>(`/billing/b2b-sales/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function postB2bVendorSale(
  id: number | string,
  opts?: { allow_negative_stock?: boolean }
): Promise<{ updated: boolean; b2b_sale: B2BVendorSale }> {
  return apiFetch<{ updated: boolean; b2b_sale: B2BVendorSale }>(`/billing/b2b-sales/${id}/post/`, {
    method: "POST",
    body: JSON.stringify(opts || {}),
  });
}

export async function recordB2bVendorPayment(
  id: number | string,
  payload: {
    payment_date?: string;
    amount: string | number;
    payment_kind: B2BPaymentKind;
    finance_account_id?: number | null;
    payment_method?: string;
    reference_no?: string;
    notes?: string;
  }
): Promise<{ payment: B2BVendorSalePayment; b2b_sale: B2BVendorSale }> {
  return apiFetch<{ payment: B2BVendorSalePayment; b2b_sale: B2BVendorSale }>(
    `/billing/b2b-sales/${id}/record-payment/`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function cancelB2bVendorSale(
  id: number | string,
  reason: string
): Promise<{ updated: boolean; b2b_sale: B2BVendorSale }> {
  return apiFetch<{ updated: boolean; b2b_sale: B2BVendorSale }>(`/billing/b2b-sales/${id}/cancel/`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export interface B2BQuickStockInResponse {
  product_id: number;
  inventory_item_id: number;
  stock_adjustment_id: number;
  adjustment_no: string;
  stock_location_id: number;
  stock_location_name: string;
  added_quantity: string;
  unit_cost: string;
  new_on_hand: string;
  new_available: string;
}

export async function quickB2bStockIn(payload: {
  product_id: number;
  quantity: string | number;
  unit_cost?: string | number | null;
  stock_location_id?: number | null;
  notes?: string;
}): Promise<B2BQuickStockInResponse> {
  return apiFetch<B2BQuickStockInResponse>("/billing/b2b-sales/quick-stock-in/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
