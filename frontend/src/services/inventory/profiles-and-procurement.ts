import { apiFetch } from "@/lib/api";
import type { PaginatedResponse } from "./types";
import type { InventoryProfileListRow, InventoryProfileDetail, InventoryProfileStockByLocation, InventoryProfileManufacturingCost } from "./catalog-and-operations";

export async function listInventoryProfiles(params?: {
  page?: number;
  page_size?: number;
  search?: string;
  stock_tracking_enabled?: boolean;
}): Promise<{ count: number; page: number; page_size: number; num_pages: number; summary: Record<string, unknown>; results: InventoryProfileListRow[] }> {
  const query = new URLSearchParams();
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  if (params?.search) query.append("search", params.search);
  if (params?.stock_tracking_enabled !== undefined) query.append("stock_tracking_enabled", String(params.stock_tracking_enabled));
  const qs = query.toString();
  return apiFetch(`/admin/inventory/profiles/${qs ? `?${qs}` : ""}`);
}

export async function getInventoryProfile(id: number): Promise<InventoryProfileDetail> {
  return apiFetch<InventoryProfileDetail>(`/admin/inventory/profiles/${id}/`);
}

export async function getInventoryProfileStockByLocation(id: number): Promise<InventoryProfileStockByLocation> {
  return apiFetch<InventoryProfileStockByLocation>(`/admin/inventory/profiles/${id}/stock-by-location/`);
}

export async function getInventoryProfileManufacturingCost(id: number): Promise<InventoryProfileManufacturingCost> {
  return apiFetch<InventoryProfileManufacturingCost>(`/admin/inventory/profiles/${id}/manufacturing-cost/`);
}

export async function bulkPrepareProfiles(payload: {
  item_ids: number[];
  default_location_id?: number | null;
  reorder_level_qty?: string;
  stock_item_type?: string;
}): Promise<{ success: boolean; updated_count: number; results: Array<{ id: number; success: boolean; error: string | null }> }> {
  return apiFetch("/admin/inventory/profiles/bulk-prepare/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function exportInventoryProfilesToCSV(params?: {
  search?: string;
  stock_tracking_enabled?: boolean;
}): Promise<Blob> {
  const data = await listInventoryProfiles({ ...params, page_size: 500 });
  const headers = ["ID", "Product Code", "Product Name", "SKU", "Type", "Tracking Enabled", "Unit of Measure", "Default Location", "Reorder Level", "Valuation Method", "Active"];
  const rows = data.results.map((r) => [
    r.id, r.product_code, r.product_name, r.sku, r.stock_item_type,
    r.stock_tracking_enabled ? "Yes" : "No", r.unit_of_measure,
    r.default_location_name ?? "", r.reorder_level_qty, r.valuation_method,
    r.is_active ? "Yes" : "No",
  ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
  const csv = [headers.join(","), ...rows].join("\n");
  return new Blob([csv], { type: "text/csv;charset=utf-8;" });
}

// ============================================================================
// VENDOR TYPES
// ============================================================================
export interface VendorLite {
  id: number;
  name: string;
  phone: string;
  email: string;
  gstin: string | null;
  state_code: string | null;
  state_name: string | null;
  is_active: boolean;
}

// ============================================================================
// PURCHASE ORDER TYPES
// ============================================================================
export type PurchaseOrderStatus =
  | "DRAFT"
  | "SENT"
  | "PARTIALLY_RECEIVED"
  | "RECEIVED"
  | "BILLED"
  | "CANCELLED";

export interface PurchaseOrderLine {
  id?: number;
  inventory_item: number;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  description?: string;
  quantity: string;
  unit_cost: string;
  tax_amount?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PurchaseOrder {
  id: number;
  po_no: string;
  po_date: string;
  vendor: number;
  vendor_name?: string;
  status: PurchaseOrderStatus;
  expected_date?: string | null;
  branch?: number | null;
  stock_location?: number | null;
  stock_location_name?: string | null;
  notes?: string;
  lines: PurchaseOrderLine[];
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderPayload {
  vendor: number;
  po_date: string;
  expected_date?: string | null;
  notes?: string;
  stock_location?: number | null;
  lines: {
    inventory_item: number;
    description?: string;
    quantity: string;
    unit_cost: string;
    tax_amount?: string;
  }[];
}

// ============================================================================
// PURCHASE REQUEST TYPES
// ============================================================================
export type PurchaseRequestStatus =
  | "DRAFT"
  | "APPROVED"
  | "PARTIALLY_ORDERED"
  | "ORDERED"
  | "CANCELLED";

export interface PurchaseRequestLine {
  id?: number;
  inventory_item: number;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  quantity_requested: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PurchaseRequest {
  id: number;
  request_no: string;
  request_date: string;
  requested_by?: number | null;
  requested_by_username?: string | null;
  status: PurchaseRequestStatus;
  branch?: number | null;
  stock_location?: number | null;
  stock_location_name?: string | null;
  vendor?: number | null;
  vendor_name?: string | null;
  source_purchase_need?: number | null;
  notes?: string;
  lines: PurchaseRequestLine[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// GOODS RECEIPT TYPES
// ============================================================================
export type GoodsReceiptStatus = "DRAFT" | "RECEIVED" | "CANCELLED";

export interface GoodsReceiptLine {
  id?: number;
  purchase_order_line?: number | null;
  inventory_item: number;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  quantity_received: string;
  unit_cost?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface GoodsReceipt {
  id: number;
  receipt_no: string;
  receipt_date: string;
  purchase_order: number;
  purchase_order_no?: string | null;
  vendor_name?: string | null;
  status: GoodsReceiptStatus;
  branch?: number | null;
  stock_location?: number | null;
  stock_location_name?: string | null;
  notes?: string;
  allow_over_receive?: boolean;
  over_receive_reason?: string;
  posted_at?: string | null;
  posted_by?: number | null;
  posted_by_username?: string | null;
  lines: GoodsReceiptLine[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// VENDOR BILL TYPES
// ============================================================================
export type VendorBillStatus = "DRAFT" | "POSTED" | "CANCELLED";

export interface VendorBillLine {
  id?: number;
  line_type?: "GOODS" | "SERVICE";
  inventory_item?: number | null;
  inventory_item_sku?: string;
  inventory_item_product_name?: string;
  description?: string;
  quantity: string;
  unit_cost: string;
  taxable_value?: string;
  tax_amount?: string;
  line_total?: string;
  created_at?: string;
  updated_at?: string;
}

export interface VendorBill {
  id: number;
  bill_no: string;
  bill_date: string;
  vendor?: number | null;
  vendor_name?: string | null;
  purchase_order?: number | null;
  purchase_order_no?: string | null;
  goods_receipt?: number | null;
  goods_receipt_no?: string | null;
  finance_account?: number | null;
  finance_account_name?: string | null;
  status: VendorBillStatus;
  subtotal?: string;
  tax_total?: string;
  grand_total?: string;
  posted_paid_amount?: string;
  outstanding_amount?: string;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  notes?: string;
  lines: VendorBillLine[];
  created_at: string;
  updated_at: string;
}

// ============================================================================
// PURCHASE PIPELINE SUMMARY
// ============================================================================
export interface PurchasePipelineSummary {
  purchase_requests: {
    total: number;
    open: number;
  };
  purchase_orders: {
    total: number;
    draft: number;
    sent: number;
    partially_received: number;
    received: number;
    billed: number;
    awaiting_receipt: number;
    open_value: string;
  };
  goods_receipts: {
    received: number;
    unbilled: number;
  };
  vendor_bills: {
    draft: number;
    posted: number;
    posted_value: string;
  };
  vendor_payments: {
    paid_value: string;
    outstanding_payable: string;
  };
}

// ============================================================================
// VENDOR AGREEMENT TYPES
// ============================================================================
export type VendorAgreementStatus = "DRAFT" | "ACTIVE" | "EXPIRED" | "TERMINATED";

export interface VendorAgreement {
  id: number;
  agreement_no: string;
  vendor: number;
  vendor_name?: string;
  effective_from: string;
  effective_to?: string | null;
  status: VendorAgreementStatus;
  payment_terms?: string;
  credit_period_days?: number;
  notes?: string;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// OPENING STOCK TYPES (stubs — used by opening-stock pages)
// ============================================================================
export interface OpeningStockEntryRow {
  id: number;
  inventory_item: number;
  stock_location: number;
  quantity: string;
  effective_date: string;
  unit_cost_snapshot?: string | null;
  status: string;
}

export interface OpeningStockEntriesRow {
  id: number;
  inventory_item_id?: number;
  inventory_item_sku?: string;
  product_name?: string;
  product_code?: string;
  stock_location_id: number;
  stock_location_name?: string;
  opening_qty: string;
  unit_cost_snapshot?: string | null;
  effective_date?: string;
  status: string;
}

export interface OpeningStockEntriesPayload {
  results: OpeningStockEntriesRow[];
  count: number;
  num_pages: number;
  draft_count: number;
  posted_count: number;
}

export interface OpeningStockBulkPreviewRow {
  row: number;
  sku?: string;
  product_code?: string;
  quantity?: string;
  unit_cost?: string;
  update_mode?: string;
  action: string;
  message?: string;
}

export interface OpeningStockBulkPreview {
  ready_rows: number;
  error_rows: number;
  warning_rows: number;
  total_quantity_preview: string | number;
  total_valuation_preview: string | number;
  batch_key: string;
  rows?: OpeningStockBulkPreviewRow[];
}

export interface OpeningStockPreview {
  ready_rows: number;
  error_rows: number;
}

export interface OpeningStockBatch {
  batch_key: string;
  original_filename?: string;
  created_at: string;
  created_by_username?: string;
}

export interface OpeningStockBatchListResponse {
  results: OpeningStockBatch[];
}

export interface OpeningStockBulkApplyResult {
  batch_key: string;
  created: number;
  updated: number;
  posted: number;
  corrections_created: number;
  skipped: number;
  failed: number;
  dry_run: boolean;
}

export interface OpeningStockEntryPayload {
  inventory_item: number;
  stock_location: number;
  quantity: string;
  effective_date: string;
  note?: string;
  unit_cost_snapshot?: string | null;
}

// ============================================================================
// BILLING OPTION TYPES (stubs — used by billing pages)
// ============================================================================
export type BillingAccessoryVariant = {
  id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  variant_label: string;
  sku: string;
  unit_of_measure: string;
  base_price: string;
  standard_unit_cost: string;
  purchase_unit_cost?: string;
  available_stock?: string;
  physical_stock?: string;
};

export type ParentVariantOption = {
  inventory_item_id: number;
  product_id: number;
  product_code: string;
  name: string;
  variant_label: string;
  sku: string;
  base_price: string;
  standard_unit_cost: string;
  purchase_unit_cost: string;
  available_stock: string;
  attributes?: Record<string, string>;
  is_current?: boolean;
  is_emi_enabled?: boolean;
  is_rent_enabled?: boolean;
  is_lease_enabled?: boolean;
  is_direct_sale_enabled?: boolean;
};

export type BillingAccessoryOption = {
  link_id: number;
  link_type: "group" | "single";
  group_id: number | null;
  group_name: string | null;
  group_code: string | null;
  group_category: string;
  group_subcategory: string;
  is_required: boolean;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  is_default_included: boolean;
  quantity?: string;
  sourcing_type?: "SUPPLIED_WITH_PARENT" | "OUTSOURCED_SEPARATE" | "INTERNAL_STOCK";
  sourcing_type_display?: string;
  sourcing_vendor_id?: number | null;
  sourcing_vendor_name?: string;
  is_supplied_with_parent?: boolean;
  isolation_mode?: "SHARED_POOL" | "DEDICATED_KIT";
  isolation_mode_display?: string;
  low_stock_warning?: boolean;
  stock_alert_message?: string;
  available_stock?: string;
  accessory_inventory_item_id?: number;
  accessory_product_id?: number;
  accessory_name?: string;
  accessory_code?: string;
  accessory_sku?: string;
  notes: string;
  sort_order: number;
  variants: BillingAccessoryVariant[];
  selected_variant_id: number | null;
};

export type BillingServiceOption = {
  link_id: number;
  service_id: number;
  service_product_id?: number | null;
  service_code: string;
  service_name: string;
  service_category: string;
  charge_mode: "FREE" | "CHARGEABLE";
  sale_price: string;
  standard_price: string;
  tax_rate_percent: string;
  hsn_sac_code: string;
  is_default_included: boolean;
  notes: string;
  sort_order: number;
};

export type BillingAccessoryOptionsResponse = {
  product_id?: number;
  inventory_item_id?: number;
  product_name?: string;
  parent_variants?: ParentVariantOption[];
  accessory_options: BillingAccessoryOption[];
  service_options: BillingServiceOption[];
  has_options: boolean;
};

// ============================================================================
// VENDOR FUNCTIONS
// ============================================================================
export async function listVendorsLite(params?: {
  page_size?: number;
  is_active?: boolean;
}): Promise<PaginatedResponse<VendorLite>> {
  const q = new URLSearchParams();
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.is_active !== undefined) q.set("is_active", String(params.is_active));
  const url = q.toString() ? `/inventory/vendors/?${q}` : "/inventory/vendors/";
  return apiFetch<PaginatedResponse<VendorLite>>(url);
}

// ============================================================================
// PURCHASE ORDER FUNCTIONS
// ============================================================================
export async function listPurchaseOrders(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<PurchaseOrder>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/purchase-orders/?${q}` : "/inventory/purchase-orders/";
  return apiFetch<PaginatedResponse<PurchaseOrder>>(url);
}

export async function createPurchaseOrder(payload: PurchaseOrderPayload): Promise<PurchaseOrder> {
  return apiFetch<PurchaseOrder>("/inventory/purchase-orders/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelPurchaseOrder(id: number): Promise<{ updated: boolean; purchase_order: PurchaseOrder }> {
  return apiFetch<{ updated: boolean; purchase_order: PurchaseOrder }>(
    `/inventory/purchase-orders/${id}/cancel/`,
    { method: "POST" }
  );
}

// ============================================================================
// PURCHASE REQUEST FUNCTIONS
// ============================================================================
export async function listPurchaseRequests(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<PurchaseRequest>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/purchase-requests/?${q}` : "/inventory/purchase-requests/";
  return apiFetch<PaginatedResponse<PurchaseRequest>>(url);
}

export interface PurchaseRequestCreatePayload {
  request_date: string;
  vendor?: number | null;
  notes?: string;
  lines: {
    inventory_item: number;
    quantity_requested: string;
    notes?: string;
  }[];
}

export async function createPurchaseRequest(payload: PurchaseRequestCreatePayload): Promise<PurchaseRequest> {
  return apiFetch<PurchaseRequest>("/inventory/purchase-requests/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function approvePurchaseRequest(id: number): Promise<{ updated: boolean; purchase_request: PurchaseRequest }> {
  return apiFetch<{ updated: boolean; purchase_request: PurchaseRequest }>(
    `/inventory/purchase-requests/${id}/approve/`,
    { method: "POST" }
  );
}

export async function convertPurchaseRequestToPO(
  id: number,
  payload?: { po_date?: string; expected_date?: string }
): Promise<{ purchase_order: PurchaseOrder; purchase_request: PurchaseRequest }> {
  return apiFetch<{ purchase_order: PurchaseOrder; purchase_request: PurchaseRequest }>(
    `/inventory/purchase-requests/${id}/convert-to-po/`,
    { method: "POST", body: (payload ?? {}) as Record<string, unknown> }
  );
}

// ============================================================================
// GOODS RECEIPT FUNCTIONS
// ============================================================================
export async function listGoodsReceipts(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<GoodsReceipt>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/goods-receipts/?${q}` : "/inventory/goods-receipts/";
  return apiFetch<PaginatedResponse<GoodsReceipt>>(url);
}

export interface GoodsReceiptCreatePayload {
  purchase_order: number;
  receipt_date: string;
  notes?: string;
  lines: {
    purchase_order_line?: number;
    inventory_item: number;
    quantity_received: string;
    unit_cost?: string;
    notes?: string;
  }[];
}

export async function createGoodsReceipt(payload: GoodsReceiptCreatePayload): Promise<GoodsReceipt> {
  return apiFetch<GoodsReceipt>("/inventory/goods-receipts/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function postGoodsReceipt(id: number): Promise<{ updated: boolean; goods_receipt: GoodsReceipt }> {
  return apiFetch<{ updated: boolean; goods_receipt: GoodsReceipt }>(
    `/inventory/goods-receipts/${id}/post/`,
    { method: "POST" }
  );
}

// ============================================================================
// VENDOR BILL FUNCTIONS
// ============================================================================
export async function listVendorBills(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
  vendor?: number;
}): Promise<PaginatedResponse<VendorBill>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  if (params?.vendor) q.set("vendor", String(params.vendor));
  const url = q.toString() ? `/inventory/vendor-bills/?${q}` : "/inventory/vendor-bills/";
  return apiFetch<PaginatedResponse<VendorBill>>(url);
}

export interface VendorBillCreatePayload {
  bill_no?: string;
  bill_date: string;
  vendor: number;
  stock_location?: number | null;
  goods_receipt?: number | null;
  notes?: string;
  lines: {
    line_type?: "GOODS" | "SERVICE";
    inventory_item?: number | null;
    description?: string;
    quantity: string;
    unit_cost: string;
    tax_amount?: string;
  }[];
}

export async function createVendorBill(payload: VendorBillCreatePayload): Promise<VendorBill> {
  return apiFetch<VendorBill>("/inventory/vendor-bills/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function postVendorBill(id: number): Promise<{ updated: boolean; vendor_bill: VendorBill }> {
  return apiFetch<{ updated: boolean; vendor_bill: VendorBill }>(
    `/inventory/vendor-bills/${id}/post/`,
    { method: "POST" }
  );
}

// ============================================================================
// PURCHASE PIPELINE SUMMARY
// ============================================================================
export async function getPurchasePipelineSummary(): Promise<PurchasePipelineSummary> {
  return apiFetch<PurchasePipelineSummary>("/inventory/purchase-pipeline-summary/");
}

// ============================================================================
// VENDOR AGREEMENT FUNCTIONS
// ============================================================================
export async function listVendorAgreements(params?: {
  vendor?: number;
  page?: number;
}): Promise<PaginatedResponse<VendorAgreement>> {
  const q = new URLSearchParams();
  if (params?.vendor) q.set("vendor", String(params.vendor));
  if (params?.page) q.set("page", String(params.page));
  const url = q.toString() ? `/inventory/vendor-agreements/?${q}` : "/inventory/vendor-agreements/";
  return apiFetch<PaginatedResponse<VendorAgreement>>(url);
}

export interface VendorAgreementPayload {
  vendor: number;
  effective_from: string;
  effective_to?: string | null;
  status?: VendorAgreementStatus;
  payment_terms?: string;
  credit_period_days?: number;
  notes?: string;
}

export async function createVendorAgreement(payload: VendorAgreementPayload): Promise<VendorAgreement> {
  return apiFetch<VendorAgreement>("/inventory/vendor-agreements/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateVendorAgreement(id: number, payload: VendorAgreementPayload): Promise<VendorAgreement> {
  return apiFetch<VendorAgreement>(`/inventory/vendor-agreements/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

// ============================================================================
// ============================================================================
// VENDOR PAYMENT TYPES + FUNCTIONS
// ============================================================================
export type VendorPaymentStatus = "DRAFT" | "POSTED" | "CANCELLED";

export interface VendorPayment {
  id: number;
  payment_no: string;
  payment_date: string;
  vendor: number;
  vendor_name?: string;
  vendor_bill?: number | null;
  vendor_bill_no?: string | null;
  amount: string;
  finance_account: number;
  finance_account_name?: string;
  status: VendorPaymentStatus;
  posted_journal_entry?: number | null;
  posted_journal_entry_no?: string | null;
  reference_no?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface VendorPaymentPayload {
  vendor: number;
  payment_date: string;
  vendor_bill?: number | null;
  amount: string;
  finance_account: number;
  reference_no?: string;
  notes?: string;
}

export async function listVendorPayments(params?: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<PaginatedResponse<VendorPayment>> {
  const q = new URLSearchParams();
  if (params?.page) q.set("page", String(params.page));
  if (params?.page_size) q.set("page_size", String(params.page_size));
  if (params?.status) q.set("status", params.status);
  if (params?.search) q.set("search", params.search);
  const url = q.toString() ? `/inventory/vendor-payments/?${q}` : "/inventory/vendor-payments/";
  return apiFetch<PaginatedResponse<VendorPayment>>(url);
}

export async function createVendorPayment(payload: VendorPaymentPayload): Promise<VendorPayment> {
  return apiFetch<VendorPayment>("/inventory/vendor-payments/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function postVendorPayment(id: number): Promise<{ updated: boolean; vendor_payment: VendorPayment }> {
  return apiFetch<{ updated: boolean; vendor_payment: VendorPayment }>(
    `/inventory/vendor-payments/${id}/post/`,
    { method: "POST" }
  );
}

// OPENING STOCK
// ============================================================================
export async function listAdminOpeningStockEntries(params: {
  page?: number;
  page_size?: number;
  status?: string;
  search?: string;
}): Promise<OpeningStockEntriesPayload> {
  const query = new URLSearchParams();
  if (params.page) query.append("page", String(params.page));
  if (params.page_size) query.append("page_size", String(params.page_size));
  if (params.status) query.append("status", params.status);
  if (params.search) query.append("search", params.search);
  const qs = query.toString();
  return apiFetch<OpeningStockEntriesPayload>(
    qs ? `/admin/inventory/opening-stock/?${qs}` : "/admin/inventory/opening-stock/",
    { method: "GET" }
  );
}

export async function createAdminOpeningStockEntry(
  payload: OpeningStockEntryPayload
): Promise<OpeningStockEntriesRow> {
  return apiFetch<OpeningStockEntriesRow>("/admin/inventory/opening-stock/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function patchAdminOpeningStockEntry(
  id: number,
  payload: Partial<OpeningStockEntryPayload>
): Promise<OpeningStockEntriesRow> {
  return apiFetch<OpeningStockEntriesRow>(`/admin/inventory/opening-stock/${id}/`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function postAdminOpeningStockEntry(id: number): Promise<OpeningStockEntriesRow> {
  return apiFetch<OpeningStockEntriesRow>(`/admin/inventory/opening-stock/${id}/post/`, {
    method: "POST",
  });
}

export async function correctionAdminOpeningStockEntry(
  id: number,
  payload: { reason: string; quantity_delta: string }
): Promise<void> {
  await apiFetch(`/admin/inventory/opening-stock/${id}/correction/`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function listAdminOpeningStockBatches(): Promise<OpeningStockBatchListResponse> {
  return apiFetch<OpeningStockBatchListResponse>("/admin/inventory/opening-stock/batches/", {
    method: "GET",
  });
}

export async function fetchOpeningStockCsvTemplateText(): Promise<string> {
  return apiFetch<string>("/admin/inventory/opening-stock/template/", { method: "GET" });
}

export async function previewAdminOpeningStockBulkCsv(
  file: File,
  defaultDate: string
): Promise<OpeningStockBulkPreview> {
  const form = new FormData();
  form.append("file", file);
  if (defaultDate) form.append("default_effective_date", defaultDate);
  return apiFetch<OpeningStockBulkPreview>("/admin/inventory/opening-stock/import/preview/", {
    method: "POST",
    body: form,
  });
}

export async function applyAdminOpeningStockBulkCsv(
  file: File,
  opts: { dry_run: boolean; auto_post: boolean; default_effective_date: string }
): Promise<OpeningStockBulkApplyResult> {
  const form = new FormData();
  form.append("file", file);
  form.append("dry_run", String(Boolean(opts.dry_run)));
  form.append("auto_post", String(Boolean(opts.auto_post)));
  if (opts.default_effective_date) {
    form.append("default_effective_date", opts.default_effective_date);
  }
  return apiFetch<OpeningStockBulkApplyResult>("/admin/inventory/opening-stock/import/apply/", {
    method: "POST",
    body: form,
  });
}

export async function previewOpeningStockImport(file: File): Promise<OpeningStockPreview> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch<OpeningStockPreview>("/inventory/opening-stock/preview/", {
    method: "POST",
    body: form,
  });
}

export async function postOpeningStockImport(file: File, date: string): Promise<void> {
  const form = new FormData();
  form.append("file", file);
  if (date) form.append("as_of_date", date);
  await apiFetch("/inventory/opening-stock/post/", { method: "POST", body: form });
}

// ============================================================================
export async function fetchBillingAccessoryOptions(productId: number, options?: { itemId?: number }): Promise<BillingAccessoryOptionsResponse> {
  const query = options?.itemId ? `?item_id=${options.itemId}` : "";
  return apiFetch<BillingAccessoryOptionsResponse>(`/admin/inventory/finished-goods/${productId || 0}/billing-accessories/${query}`, { method: "GET" });
}

export type ReturnableStockRow = {
  key: string;
  subscription_id: number;
  contract_no: string;
  plan_type: string;
  status: string;
  customer_id: number | null;
  customer_name: string;
  customer_phone: string;
  product_id: number;
  product_name: string;
  product_code: string;
  is_accessory: boolean;
  item_type_label: "FINISHED_GOOD" | "ACCESSORY";
  quantity: number;
  start_date: string | null;
  tenure_months: number;
  expected_return_date: string | null;
  days_until_return: number | null;
  return_bucket: "OVERDUE" | "DUE_30" | "DUE_90" | "LATER";
};

export type ReturnableForecastRow = {
  product_id: number;
  product_name: string;
  product_code: string;
  item_type_label: "FINISHED_GOOD" | "ACCESSORY";
  on_hand_now: string;
  out_on_rent_lease: number;
  overdue_qty: number;
  returning_30d: number;
  returning_90d: number;
  returning_later: number;
  projected_stock_30d: string;
  projected_stock_90d: string;
  projected_total_stock: string;
};

export type ReturnableStockPayload = {
  as_of: string;
  summary: {
    active_contracts_count: number;
    total_out_qty: number;
    finished_goods_out_qty: number;
    accessories_out_qty: number;
    overdue_return_qty: number;
    due_30_days_qty: number;
    due_90_days_qty: number;
    due_later_qty: number;
    rental_assets: {
      available: number;
      handed_over: number;
      under_repair: number;
      reserved: number;
    };
  };
  product_forecast: ReturnableForecastRow[];
  rows: ReturnableStockRow[];
};

export async function getStockReturnables(): Promise<ReturnableStockPayload> {
  return apiFetch<ReturnableStockPayload>("/admin/inventory/stock-on-hand/returnables/");
}
