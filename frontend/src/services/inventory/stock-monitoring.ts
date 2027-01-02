import { apiFetch } from "@/lib/api";


// ============================================================================
// Types for Lot Tracking
// ============================================================================

export type LotTrackingKPIS = {
  total_lots: number;
  active_lots: number;
  depleted_lots: number;
  quarantined_lots: number;
  expired_lots: number;
  total_quantity: string;
  critical_shortage_count: number;
};

export type LotTrackingResult = {
  id: number;
  lot_code: string;
  product_id: number | null;
  product_name: string;
  product_code: string;
  sku: string;
  item_type?: string;
  item_type_display?: string;
  barcode: string;
  qr_code?: string;
  quantity_on_hand: string;
  quantity_received?: string;
  unit_cost?: string;
  source_type?: string;
  source_type_display?: string;
  vendor_id?: number | null;
  vendor_name?: string;
  status: string;
  source_model: string;
  source_id: string;
  location_name: string;
  location_code: string;
  received_date: string | null;
  expiry_date: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type AvailableLotOption = {
  id: number;
  lot_code: string;
  inventory_item: number;
  inventory_item_sku?: string;
  quantity_on_hand: string;
  quantity_received?: string;
  unit_cost?: string;
  source_type?: string;
  source_type_display?: string;
  vendor?: number | null;
  vendor_name?: string | null;
  received_date?: string | null;
  status: string;
};

export type LotTrackingListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: LotTrackingKPIS;
  results: LotTrackingResult[];
};

// ============================================================================
// Lot Tracking API Functions
// ============================================================================

export interface ListLotsParams {
  search?: string;
  status?: string;
  source_model?: string;
  source_type?: string;
  item_type?: string;
  vendor_id?: number;
  page?: number;
  page_size?: number;
}

/**
 * List lots with pagination, search, and filters
 * GET /api/v1/admin/inventory/lots/
 */
export function listLots(params: ListLotsParams = {}): Promise<LotTrackingListResponse> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.status) queryParams.append("status", params.status);
  if (params.source_model) queryParams.append("source_model", params.source_model);
  if (params.source_type) queryParams.append("source_type", params.source_type);
  if (params.item_type) queryParams.append("item_type", params.item_type);
  if (params.vendor_id) queryParams.append("vendor_id", String(params.vendor_id));
  if (params.page) queryParams.append("page", String(params.page));
  if (params.page_size) queryParams.append("page_size", String(params.page_size));

  const queryString = queryParams.toString();
  const url = queryString ? `/admin/inventory/lots/?${queryString}` : "/admin/inventory/lots/";

  return apiFetch<LotTrackingListResponse>(url, { method: "GET" });
}

/**
 * List active lots with available stock for a specific InventoryItem (SKU)
 * Used at selling time (Direct Sale / Invoice) to pick Vendor 1 vs Vendor 2 vs Manufactured lot.
 */
export async function listAvailableLotsForItem(inventoryItemId: number): Promise<AvailableLotOption[]> {
  const resp = await apiFetch<{ results?: AvailableLotOption[] } | AvailableLotOption[]>(
    `/inventory/lots/?inventory_item=${inventoryItemId}&available_only=true&page_size=100`,
    { method: "GET" },
  );
  return Array.isArray(resp) ? resp : (resp?.results ?? []);
}

export type VerifiedLotDetail = {
  id: number;
  lot_code: string;
  qr_code: string;
  barcode: string;
  inventory_item_id: number | null;
  item_type: string;
  item_type_display: string;
  sku: string;
  product_id: number | null;
  product_name: string;
  product_code: string;
  unit_of_measure: string;
  source_type: string;
  source_type_display: string;
  vendor_id: number | null;
  vendor_name: string;
  vendor_phone: string;
  source_model: string;
  source_id: string;
  unit_cost: string;
  quantity_received: string;
  quantity_on_hand: string;
  status: string;
  location_name: string;
  location_code: string;
  received_date: string | null;
  expiry_date: string | null;
  notes: string;
};

export type VerifiedLotMovement = {
  id: number;
  lot_code: string;
  movement_type: string;
  movement_type_display: string;
  movement_date: string | null;
  quantity_in: string;
  quantity_out: string;
  reference_model: string;
  reference_id: string;
  warehouse_name: string;
  notes: string;
  posted_by_username: string;
};

export type VerifiedLotSaleTrace = {
  id: number;
  sale_id: number;
  sale_no: string;
  sale_date: string | null;
  customer_name: string;
  lot_code: string;
  quantity: string;
  line_total: string;
};

export type StockQrVerifyResponse = {
  matched_by: string;
  query: string;
  lot: VerifiedLotDetail | null;
  lots: VerifiedLotDetail[];
  item?: {
    id: number;
    sku: string;
    item_type: string;
    item_type_display: string;
    product_id: number | null;
    product_name: string;
    product_code: string;
    lot_tracking_enabled: boolean;
    current_stock_quantity: string;
  };
  movements: VerifiedLotMovement[];
  sales_trace: VerifiedLotSaleTrace[];
};

/**
 * Scan/verify any Lot QR code, lot code, barcode, SKU, or product code
 * across Finished Goods, Raw Materials, and Accessories.
 * GET /api/v1/inventory/lots/verify-qr/?code=...
 */
export function verifyStockQr(code: string): Promise<StockQrVerifyResponse> {
  const qs = new URLSearchParams({ code: code.trim() }).toString();
  return apiFetch<StockQrVerifyResponse>(`/inventory/lots/verify-qr/?${qs}`, { method: "GET" });
}

/**
 * Export lots to CSV
 * GET /api/v1/admin/inventory/lots/?format=csv
 */
export function exportLotsCSV(params: ListLotsParams = {}): Promise<Blob> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.status) queryParams.append("status", params.status);
  if (params.source_model) queryParams.append("source_model", params.source_model);
  if (params.source_type) queryParams.append("source_type", params.source_type);
  if (params.item_type) queryParams.append("item_type", params.item_type);
  if (params.vendor_id) queryParams.append("vendor_id", String(params.vendor_id));
  queryParams.append("format", "csv");

  return fetch(`/admin/inventory/lots/?${queryParams.toString()}`, { method: "GET" })
    .then((res) => {
      if (!res.ok) throw new Error(`CSV export failed: ${res.statusText}`);
      return res.blob();
    });
}

/**
 * Download CSV file
 * Utility function to trigger browser download
 */
export function downloadCSV(blob: Blob, filename: string = "lots.csv"): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ============================================================================
// Lot Code Generation
// ============================================================================

/**
 * Generate lot code: LOT-PRODUCTCODE-XXXX
 */
export function generateLotCode(productCode: string, sequence: number = 1): string {
  const code = productCode.toUpperCase().trim();
  const seq = String(sequence).padStart(4, "0");
  return `LOT-${code}-${seq}`;
}

// ============================================================================
// Types for Stock on Hand
// ============================================================================

export type StockOnHandKPIS = {
  total_physical_qty: string;
  total_reserved_qty: string;
  total_available_qty: string;
  critical_shortage_count: number;
  total_value: string;
};

export type StockLocationBreakdown = {
  location_id: number | null;
  location_code: string;
  location_name: string;
  location_type: string;
  on_hand_qty: string;
};

export type CriticalShortage = {
  inventory_item_id?: number;
  product_id: number;
  pim_product_id?: number | null;
  pim_variant_id?: number | null;
  product_code: string;
  product_name: string;
  thumbnail_url?: string | null;
  image_url?: string | null;
  brand?: string;
  sku: string;
  barcode?: string;
  qr_code?: string;
  item_type?: string;
  item_type_display?: string;
  category?: string;
  subcategory?: string;
  unit_of_measure?: string;
  attributes?: Array<{ name: string; value: string }>;
  attributes_map?: Record<string, string>;
  physical_qty: string;
  reserved_qty: string;
  available_qty?: string;
  reorder_point: string;
  shortage_qty: string;
  standard_cost?: string;
  selling_price?: string;
  margin_percent?: string | null;
  valuation_total?: string;
  valuation_method?: string;
  stock_status?: "HEALTHY" | "LOW_STOCK" | "OUT_OF_STOCK" | string;
  stock_tracking_enabled?: boolean;
  stock_tracking_status?: string;
  lot_tracking_enabled?: boolean;
  default_location_name?: string | null;
  location_breakdown?: StockLocationBreakdown[];
  variant_group_name?: string | null;
  variant_label?: string;
  accessory_count?: number;
  service_count?: number;
  bom_count?: number;
  bom_usage_count?: number;
  linked_fg_count?: number;
  is_active?: boolean;
};

export type StockOnHandItem = CriticalShortage;

export type StockFacetSubcategoryNode = {
  name: string;
  sku_count: number;
  in_stock_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
  physical_qty: string;
  reserved_qty: string;
  available_qty: string;
  valuation_total: string;
};

export type StockFacetCategoryNode = StockFacetSubcategoryNode & {
  subcategories: StockFacetSubcategoryNode[];
};

export type StockAttributeFacet = {
  name: string;
  values: Array<{
    value: string;
    sku_count: number;
    physical_qty: string;
    available_qty: string;
  }>;
};

export type StockOnHandFacets = {
  item_types: Array<{
    code: string;
    label: string;
    count: number;
    physical_qty?: string;
    available_qty?: string;
    valuation_total?: string;
  }>;
  categories: Array<{ name: string; count: number }>;
  subcategories: string[];
  category_tree?: StockFacetCategoryNode[];
  attributes: Record<string, string[]>;
  attribute_facets?: StockAttributeFacet[];
  locations?: Array<{
    id: number;
    code: string;
    name: string;
    location_type: string;
  }>;
};

export type StockOnHandCalculationDetail = {
  inventory_item_id: number;
  product_id?: number;
  pim_product_id?: number | null;
  pim_variant_id?: number | null;
  sku: string;
  product_name: string;
  product_code: string;
  brand?: string;
  barcode?: string;
  qr_code?: string;
  item_type?: string;
  item_type_display?: string;
  category: string;
  subcategory?: string;
  unit_of_measure: string;
  valuation_method?: string;
  standard_cost: string;
  selling_price: string;
  valuation_total: string;
  default_location_name?: string | null;
  location_breakdown?: StockLocationBreakdown[];
  linked_accessories_count?: number;
  linked_services_count?: number;
  bom_count?: number;
  bom_usage_count?: number;
  linked_fg_count?: number;
  attributes: Record<string, string>;
  calculation: {
    opening_stock_qty: string;
    total_inflows: string;
    total_outflows: string;
    physical_qty: string;
    reserved_qty: string;
    available_qty: string;
    reorder_level_qty: string;
    inflows_breakdown: {
      purchases: string;
      production: string;
      returns: string;
      adjustments_in: string;
    };
    outflows_breakdown: {
      direct_sales: string;
      deliveries: string;
      production_consumption: string;
      adjustments_out: string;
    };
  };
  recent_movements: Array<{
    id: number;
    created_at: string;
    movement_type: string;
    movement_type_display: string;
    quantity_in: string;
    quantity_out: string;
    running_balance: string;
    location_name?: string;
    reference_model?: string;
    reference_id?: string;
    notes?: string;
  }>;
};

export type StockOnHandFilterParams = {
  page?: number;
  pageSize?: number;
  search?: string;
  item_type?: string;
  category?: string;
  subcategory?: string;
  attribute_key?: string;
  attribute_value?: string;
  attribute_filters?: Record<string, string>;
  stock_status?: string;
  location_id?: number | null;
  sort_by?: string;
};

export type StockOnHandFilteredSummary = {
  total_skus: number;
  in_stock_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
  total_physical_qty: string;
  total_reserved_qty: string;
  total_available_qty: string;
  total_value: string;
};

export type StockOnHandSummaryResponse = {
  summary: StockOnHandKPIS;
  critical_shortages: CriticalShortage[];
};

export type CriticalShortagesListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  filtered_summary?: StockOnHandFilteredSummary;
  results: CriticalShortage[];
};

// ============================================================================
// Stock on Hand API Functions
// ============================================================================

/**
 * Get stock on hand summary with KPI aggregation
 * GET /api/v1/admin/inventory/stock-on-hand/
 */
export function getStockOnHandSummary(): Promise<StockOnHandSummaryResponse> {
  return apiFetch<StockOnHandSummaryResponse>("/admin/inventory/stock-on-hand/", {
    method: "GET",
  });
}

/**
 * Get critical shortages with pagination
 * GET /api/v1/admin/inventory/stock-on-hand/?filter=critical&page=1&page_size=50
 */
export function getCriticalShortages(
  page: number = 1,
  pageSize: number = 50
): Promise<CriticalShortagesListResponse> {
  const queryParams = new URLSearchParams();
  queryParams.append("filter", "critical");
  queryParams.append("page", String(page));
  queryParams.append("page_size", String(pageSize));

  const url = `/admin/inventory/stock-on-hand/?${queryParams.toString()}`;

  return apiFetch<CriticalShortagesListResponse>(url, {
    method: "GET",
  });
}

function buildStockOnHandQueryParams(p: StockOnHandFilterParams): URLSearchParams {
  const query = new URLSearchParams({ filter: "all" });
  if (p.page) query.set("page", String(p.page));
  if (p.pageSize) query.set("page_size", String(p.pageSize));
  if (p.search) query.set("search", p.search);
  if (p.item_type && p.item_type !== "ALL") query.set("item_type", p.item_type);
  if (p.category && p.category !== "ALL") query.set("category", p.category);
  if (p.subcategory && p.subcategory !== "ALL") query.set("subcategory", p.subcategory);
  if (p.attribute_key) query.set("attribute_key", p.attribute_key);
  if (p.attribute_value) query.set("attribute_value", p.attribute_value);
  if (p.attribute_filters && Object.keys(p.attribute_filters).length > 0) {
    query.set("attribute_filters", JSON.stringify(p.attribute_filters));
  }
  if (p.stock_status && p.stock_status !== "all") query.set("stock_status", p.stock_status);
  if (p.location_id) query.set("location_id", String(p.location_id));
  if (p.sort_by && p.sort_by !== "code") query.set("sort_by", p.sort_by);
  return query;
}

export function getStockOnHandItems(
  pageOrParams: number | StockOnHandFilterParams = 1,
  pageSize = 50,
  search = ""
): Promise<CriticalShortagesListResponse> {
  let query: URLSearchParams;

  if (typeof pageOrParams === "object") {
    query = buildStockOnHandQueryParams(pageOrParams);
  } else {
    query = new URLSearchParams({ filter: "all" });
    query.set("page", String(pageOrParams));
    query.set("page_size", String(pageSize));
    if (search) query.set("search", search);
  }

  return apiFetch<CriticalShortagesListResponse>(`/admin/inventory/stock-on-hand/?${query.toString()}`);
}

export function getStockOnHandExportPath(params: StockOnHandFilterParams = {}): string {
  const query = buildStockOnHandQueryParams(params);
  query.set("export", "csv");
  return `/admin/inventory/stock-on-hand/?${query.toString()}`;
}

export function getStockOnHandFacets(params?: {
  item_type?: string;
  category?: string;
  subcategory?: string;
  location_id?: number | null;
}): Promise<StockOnHandFacets> {
  const query = new URLSearchParams();
  if (params?.item_type && params.item_type !== "ALL") query.set("item_type", params.item_type);
  if (params?.category && params.category !== "ALL") query.set("category", params.category);
  if (params?.subcategory && params.subcategory !== "ALL") query.set("subcategory", params.subcategory);
  if (params?.location_id) query.set("location_id", String(params.location_id));
  const qs = query.toString();
  return apiFetch<StockOnHandFacets>(`/admin/inventory/stock-on-hand/facets/${qs ? `?${qs}` : ""}`);
}

export function getStockOnHandCalculation(itemId: number | string): Promise<StockOnHandCalculationDetail> {
  return apiFetch<StockOnHandCalculationDetail>(`/admin/inventory/stock-on-hand/${itemId}/calculation/`);
}

// ============================================================================
// Types for Stock Ledger
// ============================================================================

export type StockLedgerKPIS = {
  total_inbound: string;
  total_outbound: string;
  net_change: string;
  period: string;
  page_total_cost?: string;
  page_total_selling?: string;
  page_net_profit?: string;
  page_margin_percent?: string;
};

export type StockLedgerResult = {
  id: number;
  product_id: number | null;
  product_name: string;
  product_code: string;
  sku: string;
  barcode: string;
  movement_type: string;
  quantity_in: string;
  quantity_out: string;
  movement_date: string | null;
  stock_location: string;
  reference_model: string;
  reference_id: number | string | null;
  source_type?: string | null;
  source_label?: string | null;
  source_href?: string | null;
  secondary_label?: string | null;
  secondary_href?: string | null;
  notes: string;
  created_at: string | null;
  product_cost?: string;
  accessories_cost?: string;
  all_accessories_cost?: string;
  total_cost?: string;
  selling_price?: string;
  net_profit?: string;
  profit_margin_percent?: string;
  accessories_count?: number;
  movement_total_cost?: string;
  movement_selling_value?: string;
  movement_net_profit?: string;
};

export type StockLedgerListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: StockLedgerKPIS;
  results: StockLedgerResult[];
};

// ============================================================================
// Stock Ledger API Functions
// ============================================================================

export interface ListLedgerParams {
  search?: string;
  movement_type?: string;
  reference_model?: string;
  start_date?: string;
  end_date?: string;
  inventory_item_id?: number | string;
  page?: number;
  page_size?: number;
}

/**
 * List stock ledger with pagination, search, and filters
 * GET /api/v1/admin/inventory/ledger/
 */
export function listStockLedger(params: ListLedgerParams = {}): Promise<StockLedgerListResponse> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.movement_type) queryParams.append("movement_type", params.movement_type);
  if (params.reference_model) queryParams.append("reference_model", params.reference_model);
  if (params.start_date) queryParams.append("start_date", params.start_date);
  if (params.end_date) queryParams.append("end_date", params.end_date);
  if (params.inventory_item_id) queryParams.append("inventory_item_id", String(params.inventory_item_id));
  if (params.page) queryParams.append("page", String(params.page));
  if (params.page_size) queryParams.append("page_size", String(params.page_size));

  const queryString = queryParams.toString();
  const url = queryString ? `/admin/inventory/ledger/?${queryString}` : "/admin/inventory/ledger/";

  return apiFetch<StockLedgerListResponse>(url, { method: "GET" });
}

/**
 * Export stock ledger to CSV
 * GET /api/v1/admin/inventory/ledger/?format=csv
 */
export function exportStockLedgerCSV(params: ListLedgerParams = {}): Promise<Blob> {
  const queryParams = new URLSearchParams();

  if (params.search) queryParams.append("search", params.search);
  if (params.movement_type) queryParams.append("movement_type", params.movement_type);
  if (params.reference_model) queryParams.append("reference_model", params.reference_model);
  if (params.start_date) queryParams.append("start_date", params.start_date);
  if (params.end_date) queryParams.append("end_date", params.end_date);
  if (params.inventory_item_id) queryParams.append("inventory_item_id", String(params.inventory_item_id));
  queryParams.append("format", "csv");

  return fetch(`/admin/inventory/ledger/?${queryParams.toString()}`, { method: "GET" })
    .then((response) => {
      if (!response.ok) throw new Error(`CSV export failed: ${response.statusText}`);
      return response.blob();
    });
}

// ============================================================================
// Inventory Movements (StockLedgerViewSet at /inventory/movements/)
// ============================================================================

export type StockLedgerRow = {
  id: number;
  product_id: number | null;
  product_code: string;
  product_name: string;
  sku: string;
  barcode: string;
  movement_type: string;
  quantity_in: string;
  quantity_out: string;
  movement_date: string | null;
  stock_location: string;
  reference_model: string;
  reference_id: number | string | null;
  source_type?: string | null;
  source_label?: string | null;
  source_href?: string | null;
  secondary_label?: string | null;
  secondary_href?: string | null;
  notes: string;
  created_at: string | null;
};

export type StockLedgerSummary = {
  total_inbound: string;
  total_outbound: string;
  net_change: string;
  period: string;
};

export type MovementsListResponse = {
  count: number;
  page: number;
  page_size: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
  range_start: number;
  range_end: number;
  summary: StockLedgerSummary;
  results: StockLedgerRow[];
};

export type StockLedgerMovementsResponse = MovementsListResponse;

export async function listInventoryMovements(params?: {
  movement_type?: string;
  reference_model?: string;
  reference_search?: string;
  item_id?: number;
  location_id?: number;
  branch?: number | string;
  start_date?: string;
  end_date?: string;
  search?: string;
  page?: number;
  page_size?: number;
}): Promise<MovementsListResponse> {
  const query = new URLSearchParams();
  if (params?.movement_type) query.append("movement_type", params.movement_type);
  if (params?.reference_model) query.append("reference_model", params.reference_model);
  if (params?.reference_search) query.append("reference_search", params.reference_search);
  if (params?.item_id) query.append("item_id", String(params.item_id));
  if (params?.location_id) query.append("location_id", String(params.location_id));
  if (params?.branch) query.append("branch", String(params.branch));
  if (params?.start_date) query.append("start_date", params.start_date);
  if (params?.end_date) query.append("end_date", params.end_date);
  if (params?.search) query.append("search", params.search);
  if (params?.page) query.append("page", String(params.page));
  if (params?.page_size) query.append("page_size", String(params.page_size));
  const qs = query.toString();
  return apiFetch<MovementsListResponse>(`/admin/inventory/ledger/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Inventory Dashboard
// ============================================================================

export type InventoryDashboardShortage = {
  product_code: string;
  product_name: string;
  required_for_orders: number;
};

export type InventoryDashboardMovement = {
  product_code: string;
  product_name?: string;
  quantity_out_30d?: number;
  on_hand_qty?: number;
};

type InventoryDashboardKPICategory = {
  count: number;
  in_stock: number;
  low_stock: number;
  out_of_stock: number;
  value: string | number;
};

export type InventoryDashboardResponse = {
  kpis: {
    total_value: number;
    status_summary: {
      total_skus: number;
      low_stock: number;
      out_of_stock: number;
    };
    by_category: {
      finished_goods: InventoryDashboardKPICategory;
      raw_materials: InventoryDashboardKPICategory;
      accessories: InventoryDashboardKPICategory;
    };
  };
  critical_shortages: InventoryDashboardShortage[];
  movement_velocity: {
    fast_movers: InventoryDashboardMovement[];
    dead_stock: InventoryDashboardMovement[];
  };
};

export async function getInventoryDashboard(params?: {
  location_id?: number;
}): Promise<InventoryDashboardResponse> {
  const query = new URLSearchParams();
  if (params?.location_id) query.append("location_id", String(params.location_id));
  const qs = query.toString();
  return apiFetch<InventoryDashboardResponse>(`/inventory/dashboard/${qs ? `?${qs}` : ""}`);
}

// ============================================================================
// Types for Quick Create
// ============================================================================

export type QuickCreateResult = {
  id?: number;
  product_id?: number;
  product_code: string;
  product_name?: string;
  name?: string;
  inventory_item_id?: number | null;
  stock_item_type?: string | null;
  variant_group?: number | null;
  variant_label?: string;
  base_price?: string;
  status?: string;
};

export interface QuickCreatePayload {
  product_code: string;
  name: string;
  base_price: string;
  unit_of_measure?: string;
  category?: string;
  subcategory?: string;
  description?: string;
  sku?: string;
  standard_unit_cost?: string;
  reorder_level_qty?: string;
  variant_group?: number | null;
  variant_label?: string;
}

// ============================================================================
// Dashboard Stock Summary
// ============================================================================

export type StockSummaryRow = {
  [key: string]: any;
  item_id: number;
  product_code: string;
  product_name: string;
  sku?: string;
  current_qty: number;
  reorder_point: number;
  status: string;
};

export type StockSummaryResponse = {
  results: StockSummaryRow[];
  summary?: {
    total_on_hand_qty: string;
    total_reserved_qty: string;
    total_available_qty: string;
    total_valuation_amount: string;
    in_stock_count: number;
    low_stock_count: number;
    out_of_stock_count: number;
    total_fg_in_qty?: string;
    total_fg_out_qty?: string;
  };
  count: number;
};

export interface StockSummaryParams {
  branch?: number | string;
}

/**
 * Get stock summary for dashboard (low stock items)
 * GET /api/v1/inventory/stock-summary/
 */
export function getStockSummary(
  params?: StockSummaryParams
): Promise<StockSummaryResponse> {
  const queryParams = new URLSearchParams();
  if (params?.branch) queryParams.append("branch", String(params.branch));

  const url = queryParams.toString()
    ? `/inventory/stock-summary/?${queryParams}`
    : "/inventory/stock-summary/";

  return apiFetch<StockSummaryResponse>(url, { method: "GET" });
}

// ============================================================================
// Quick Create API Functions
// ============================================================================

/**
 * Quick create an accessory
 * POST /api/v1/admin/products/
 */
export function quickCreateAccessory(payload: QuickCreatePayload): Promise<QuickCreateResult> {
  return apiFetch<QuickCreateResult>("/admin/inventory/quick-create/accessory/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Quick create a raw material
 * POST /api/v1/admin/inventory/quick-create/raw-material/
 */
export function quickCreateRawMaterial(payload: QuickCreatePayload): Promise<QuickCreateResult> {
  return apiFetch<QuickCreateResult>("/admin/inventory/quick-create/raw-material/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function quickCreateService(payload: QuickCreatePayload): Promise<QuickCreateResult> {
  return apiFetch<QuickCreateResult>("/admin/inventory/quick-create/service/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

